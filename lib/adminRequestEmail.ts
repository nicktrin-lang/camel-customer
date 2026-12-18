import { sendEmail } from "@/lib/email";
import { FLEET_CATEGORIES } from "@/app/components/portal/fleetCategories";
import { describeAcquisition, type Acquisition } from "@/lib/acquisition";

// [Admin] email for every new car hire request: who asked, for what, and whether it lands inside
// a live partner's catchment (service_radius_km around base_lat/base_lng). Mirrors the matching
// in app/api/test-booking/requests/route.ts: live = approved + the live-readiness checks, and a
// partner can bid only with an active fleet car in the category that fits the passengers and bags.
// English only (internal audience). Never throws: a mail failure must not fail the request.

type Db = any;
/** Per matched partner: whether their "new request" email went out (from the request route). */
export type Notified = Record<string, { ok: boolean; detail: string }>;

type RequestInfo = {
  id: string;
  job_number: number | string | null;
  customer_name: string;
  customer_email: string | null;
  pickup_address: string;
  pickup_lat: number;
  pickup_lng: number;
  dropoff_address: string;
  pickup_at: string;
  dropoff_at: string | null;
  passengers: number;
  suitcases: number;
  hand_luggage: number;
  vehicle_category_slug: string;
  vehicle_category_name: string;
  acquisition?: Acquisition | null;
};

type LivePartner = {
  user_id: string;
  company: string;
  city: string;
  radiusKm: number;
  distanceKm: number;
  inArea: boolean;
  hasVehicle: boolean;
  categories: string[];
};

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const catName = (slug: string) => FLEET_CATEGORIES.find((c) => c.slug === slug)?.name || slug;
const km = (n: number) => `${Math.round(n)} km`;
const n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const hasText = (v: unknown) => String(v || "").trim().length > 0;

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const r = (v: number) => (v * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Every live partner, with its distance from the pickup and whether it could take this request. */
async function livePartners(db: Db, req: RequestInfo): Promise<LivePartner[]> {
  const { data: fleet } = await db.from("partner_fleet")
    .select("user_id, category_slug, max_passengers, max_suitcases, max_hand_luggage").eq("is_active", true);
  const ids = Array.from(new Set((fleet || []).map((f: any) => String(f.user_id)))) as string[];
  if (!ids.length) return [];
  const [{ data: profiles }, { data: apps }] = await Promise.all([
    db.from("partner_profiles").select("user_id, company_name, role, base_lat, base_lng, base_city, base_address, service_radius_km, default_currency, vat_number").in("user_id", ids),
    db.from("partner_applications").select("user_id, status").in("user_id", ids),
  ]);
  const approved = new Set((apps || []).filter((a: any) => String(a.status).trim().toLowerCase() === "approved").map((a: any) => String(a.user_id)));

  const out: LivePartner[] = [];
  for (const p of profiles || []) {
    const uid = String(p.user_id);
    if (!approved.has(uid) || ["admin", "super_admin"].includes(String(p.role || "partner").trim())) continue;
    const lat = Number(p.base_lat), lng = Number(p.base_lng), radius = Number(p.service_radius_km);
    if (p.base_lat == null || p.base_lng == null || !(radius > 0) || Number.isNaN(lat) || Number.isNaN(lng)) continue;
    if (!hasText(p.base_address) || !hasText(p.default_currency) || !hasText(p.vat_number)) continue;
    const cars = (fleet || []).filter((f: any) => String(f.user_id) === uid);
    const distanceKm = haversineKm(req.pickup_lat, req.pickup_lng, lat, lng);
    out.push({
      user_id: uid,
      company: String(p.company_name || "Unnamed partner"),
      city: String(p.base_city || ""),
      radiusKm: radius,
      distanceKm,
      inArea: distanceKm <= radius,
      hasVehicle: cars.some((f: any) => String(f.category_slug) === req.vehicle_category_slug
        && Number(f.max_passengers || 0) >= req.passengers
        && Number(f.max_suitcases || 0) >= req.suitcases
        && Number(f.max_hand_luggage || 0) >= req.hand_luggage),
      categories: Array.from(new Set(cars.map((f: any) => catName(String(f.category_slug))))),
    });
  }
  return out.sort((a, b) => a.distanceKm - b.distanceKm);
}

/** The catchment verdict: a one-line headline plus the detail rows. */
function verdict(partners: LivePartner[], matchedIds: string[], notified: Notified = {}) {
  const matched = partners.filter((p) => matchedIds.includes(p.user_id));
  const inArea = partners.filter((p) => p.inArea);
  const nearest = partners[0];
  const line = (p: LivePartner) => `${esc(p.company)}${p.city ? ` (${esc(p.city)})` : ""}: ${km(p.distanceKm)} away, covers ${km(p.radiusKm)}`;

  if (matched.length) {
    return {
      headline: `In area: sent to ${matched.length} partner${matched.length === 1 ? "" : "s"}`,
      ok: true,
      rows: matched.map((p) => {
        const n = notified[p.user_id];
        const status = !n ? "" : n.ok
          ? ` <span style="color:#1e8e3e">✓ ${esc(n.detail)}</span>`
          : ` <span style="color:#c0392b;font-weight:700">✗ ${esc(n.detail)}</span>`;
        return line(p) + status;
      }),
    };
  }
  if (inArea.length) {
    return {
      headline: `In area, but no partner has this vehicle`,
      ok: false,
      rows: inArea.map((p) => `${line(p)}. Has: ${esc(p.categories.join(", ") || "no active cars")}`),
    };
  }
  return {
    headline: "Outside every live partner's area: nobody was sent this request",
    ok: false,
    rows: nearest
      ? partners.slice(0, 3).map((p) => `${line(p)} (${km(p.distanceKm - p.radiusKm)} short)`)
      : ["There are no live partners."],
  };
}

/** The email's subject and HTML (no sending), so it can be previewed. */
export async function buildAdminNewRequestEmail(db: Db, req: RequestInfo, matchedIds: string[], notified: Notified = {}) {
    const v = verdict(await livePartners(db, req), matchedIds, notified);
    const when = (iso: string | null) => {
      if (!iso) return "";
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-GB", { timeZone: "Europe/Madrid", dateStyle: "medium", timeStyle: "short" });
    };
    const job = req.job_number ? `#${req.job_number}` : "";
    const subject = `[Admin] New request ${job}: ${req.vehicle_category_name}, ${req.pickup_address.split(",")[0]}. ${v.ok ? "In area" : "No partner"}`;
    const colour = v.ok ? "#1e8e3e" : "#c0392b";
    const html = `
      <div style="font-family:system-ui,sans-serif;color:#222;max-width:600px;">
        <p style="font-size:16px;margin:0 0 12px"><strong>New car hire request ${esc(job)}</strong></p>
        <p style="margin:0 0 16px;padding:10px 12px;border-left:4px solid ${colour};background:#f8f8f8;font-weight:700;color:${colour}">${v.headline}</p>
        <ul style="margin:0 0 16px;padding-left:18px">${v.rows.map((r) => `<li style="margin:4px 0">${r}</li>`).join("")}</ul>
        <p style="margin:0;line-height:1.6">
          <strong>Customer:</strong> ${esc(req.customer_name)}${req.customer_email ? ` (${esc(req.customer_email)})` : ""}<br/>
          <strong>Pickup:</strong> ${esc(req.pickup_address)}<br/>
          <strong>Drop-off:</strong> ${esc(req.dropoff_address)}<br/>
          <strong>When:</strong> ${esc(when(req.pickup_at))}${req.dropoff_at ? ` to ${esc(when(req.dropoff_at))}` : ""} (Madrid time)<br/>
          <strong>Vehicle:</strong> ${esc(req.vehicle_category_name)}, ${n(req.passengers, "passenger")}, ${n(req.suitcases, "suitcase")}, ${req.hand_luggage} hand luggage<br/>
          <strong>Found us via:</strong> ${esc(describeAcquisition(req.acquisition))}
        </p>
        <p style="margin-top:20px">
          <a href="https://portal.camel-global.com/admin/requests/${esc(req.id)}" style="background:#ff7a00;color:#fff;padding:10px 20px;text-decoration:none;font-weight:700;display:inline-block;">View in Admin</a>
        </p>
      </div>`;
    return { subject, html };
}

export async function sendAdminNewRequestEmail(db: Db, req: RequestInfo, matchedIds: string[], notified: Notified = {}) {
  try {
    const to = String(process.env.CAMEL_ADMIN_EMAILS || "").split(",").map((e) => e.trim()).filter(Boolean);
    if (!to.length) return;
    const { subject, html } = await buildAdminNewRequestEmail(db, req, matchedIds, notified);
    await Promise.allSettled(to.map((address) => sendEmail({ to: address, subject, html })));
  } catch (e: any) {
    console.error("Admin new-request email failed:", e?.message);
  }
}
