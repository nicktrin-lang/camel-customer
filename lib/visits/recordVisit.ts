import { createHmac } from "crypto";
import { createRouteHandlerSupabaseClient, createServiceRoleSupabaseClient } from "@/lib/supabase/server";
import { isPagePath } from "@/lib/visits/visitorCounts";

// First-party page-view counting (SITE_VISITS_SCHEMA.sql), behind POST /api/visit.
// KEEP IDENTICAL in camel-portal and camel-customer (only SITE and HOSTS differ).
//
// Contract v2 (lib/visits/visitorCounts.ts): the browser keeps a random anonymous ID in
// localStorage (lib/visits/visitorId.ts) and reports a view only once it is engaged
// (VisitBeacon). We store `visitor` = "v2:" + an HMAC of that ID, so the stored value can't be
// matched back to the device. No IP, user id or user-agent is stored.

export type VisitSite = "customer" | "portal";

const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|whatsapp|telegram|python|curl|wget|axios|node-fetch|undici|go-http|java\/|okhttp|scrapy|phantom|selenium|puppeteer|playwright|monitor|uptime|vercel/i;
const MOBILE_UA = /mobi|android|iphone|ipad|ipod/i;
const LOCALES = new Set(["en", "es", "fr", "it", "pt", "de"]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** "/bookings/9f1c…/edit?x=1" → "/bookings/[id]/edit". No query strings, ids or long numbers. */
export function cleanPath(raw: unknown) {
  const p = String(raw || "/").split(/[?#]/)[0].replace(UUID, "[id]").replace(/\/\d{4,}(?=\/|$)/g, "/[id]");
  return (p.startsWith("/") ? p : `/${p}`).slice(0, 200);
}

/** Records one page view. Returns why it was skipped, or null when stored. */
export async function recordVisit(req: Request, site: VisitSite, hosts: string[]): Promise<string | null> {
  const host = (req.headers.get("host") || "").toLowerCase();
  if (!hosts.includes(host) && process.env.VISITS_ANY_HOST !== "1") return "host";

  const ua = req.headers.get("user-agent") || "";
  if (!ua || BOT_UA.test(ua)) return "bot";

  const body = await req.text().then((t) => { try { return JSON.parse(t); } catch { return null; } });
  if (!body || typeof body.path !== "string") return "body";
  // v2 beacons only: an engaged view with the visitor's random ID. Older cached pages are ignored.
  if (body.engaged !== true || typeof body.vid !== "string" || !/^[0-9a-f-]{36}$/i.test(body.vid)) return "not-v2";
  const path = cleanPath(body.path);
  // Only HTML pages count (key files, robots.txt, sitemaps and API calls never do), and a
  // 404 page says so in the body (VisitBeacon `markNotFound`).
  if (!isPagePath(path) || body.notFound) return "not-page";
  if (site === "portal" && path.startsWith("/admin")) return "admin";

  // Signed in, and not one of Camel's own admin or test accounts.
  let signedIn = false;
  try {
    const { data } = await (await createRouteHandlerSupabaseClient()).auth.getUser();
    const user = data?.user;
    if (user) {
      signedIn = true;
      if (/nicktrin\+/i.test(user.email || "")) return "own";
      const db = createServiceRoleSupabaseClient();
      const { data: admin } = await db.from("admin_users").select("id").or(`id.eq.${user.id},email.eq.${(user.email || "").toLowerCase()}`).limit(1);
      if (admin?.length) return "own";
    }
  } catch { /* no session */ }

  const secret = process.env.VISIT_HASH_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const visitor = `v2:${createHmac("sha256", secret).update(`vid|${body.vid.toLowerCase()}`).digest("hex").slice(0, 32)}`;

  let referrer: string | null = null;
  try {
    const r = new URL(String(body.referrer || ""));
    if (!/(^|\.)camel-global\.com$/i.test(r.hostname)) referrer = r.hostname.replace(/^www\./, "").slice(0, 100);
  } catch { /* none */ }

  const locale = LOCALES.has(String(body.locale)) ? String(body.locale) : null;
  const country = (req.headers.get("x-vercel-ip-country") || "").toUpperCase().slice(0, 2) || null;
  const mobile = req.headers.get("sec-ch-ua-mobile") === "?1" || MOBILE_UA.test(ua);

  // One view per person, page and moment: a page that mounts twice, or a quick reload, is
  // counted once.
  const db = createServiceRoleSupabaseClient();
  const { data: recent } = await db.from("site_visits").select("id").eq("site", site).eq("visitor", visitor)
    .eq("path", path).gte("created_at", new Date(Date.now() - 10_000).toISOString()).limit(1);
  if (recent?.length) return "duplicate";

  const { error } = await db.from("site_visits")
    .insert({ site, visitor, path, locale, country, mobile, signed_in: signedIn, referrer });
  if (error) { console.error("site_visits insert:", error.message); return "db"; }
  return null;
}
