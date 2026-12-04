import { createPublicKey, verify } from "crypto";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";
import { readCountedVisits, summariseVisits } from "@/lib/visits/visitorCounts";

// GET /api/pulse/v1/visitors?from=YYYY-MM-DD&to=YYYY-MM-DD for Pulse (contract v1,
// Pulse docs/handoff/visitor-counter.md). KEEP IDENTICAL in camel-portal and camel-customer.
//
// No shared secret: Pulse signs "<t>.GET <path and query>" with Ed25519 and we verify with its
// public key (also served at https://pulse.launchelo.com/.well-known/pulse-keys.json).

const PULSE_KEYS: Record<string, ReturnType<typeof createPublicKey>> = {
  "pulse-f96f778e": createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: "VG1WUF4j6hpRw2B8lIkU5VCo8Da5oJU2VSpDL6-1w20" },
    format: "jwk",
  }),
};
const MAX_SKEW_S = 300;
const MAX_DAYS = 400;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** True when the Pulse-Signature header is valid for this exact request. */
export function verifyPulseSignature(header: string | null, pathAndQuery: string, nowS = Math.floor(Date.now() / 1000)) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => {
    const i = p.indexOf("=");
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
  }));
  const t = Number(parts.t);
  const key = PULSE_KEYS[parts.k];
  if (!key || !parts.sig || !Number.isInteger(t) || Math.abs(nowS - t) > MAX_SKEW_S) return false;
  try {
    return verify(null, Buffer.from(`${parts.t}.GET ${pathAndQuery}`, "utf8"), key, Buffer.from(parts.sig, "base64url"));
  } catch {
    return false;
  }
}

export async function pulseVisitors(req: Request, site: "customer" | "portal", siteHost: string) {
  const url = new URL(req.url);
  if (!verifyPulseSignature(req.headers.get("pulse-signature"), url.pathname + url.search)) {
    return json({ error: "unauthorized" }, 401);
  }
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const valid = (d: string) => YMD.test(d) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
  if (!valid(from) || !valid(to) || from > to) return json({ error: "from and to must be YYYY-MM-DD, from <= to" }, 400);
  const span = (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000 + 1;
  if (span > MAX_DAYS) return json({ error: `at most ${MAX_DAYS} days` }, 400);

  try {
    const rows = await readCountedVisits(createServiceRoleSupabaseClient(), site, from, to);
    return json(summariseVisits(siteHost, rows, from, to));
  } catch (e: any) {
    console.error("pulse visitors:", e?.message);
    return json({ error: "server error" }, 500);
  }
}
