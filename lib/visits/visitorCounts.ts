// Visitor counting rules, shared by the daily numbers email (portal) and the Pulse endpoint
// (GET /api/pulse/v1/visitors on both sites). KEEP IDENTICAL in camel-portal and camel-customer.
//
// Contract: Pulse docs/handoff/visitor-counter.md, rules v2 (Nick, 7 Dec 2026). A unique visitor
// is one distinct anonymous ID (kept ~13 months in localStorage, see visitorId.ts) with at least one
// ENGAGED view (VisitBeacon: 2 s visible + a human input, or 10 s visible) of an HTML page that
// answered 200. One person counts once over any range. Admins, test accounts and bot user agents
// are left out when the view is recorded; 404 pages never send a view.
//
// v2 rows are the ones whose `visitor` starts with "v2:"; older rows (daily-rotating hash, every
// page load) are never counted.

export const VISITS_TZ = "Europe/Madrid";
export const RULES_VERSION = 2;
/** Counting under rules v2 starts on this Madrid day. Earlier days are never served, never zero. */
export const VISITS_STARTED = "2026-12-08";

// API calls, framework files, /.well-known, and anything with a file extension (IndexNow key
// .txt files, robots.txt, sitemap*.xml, llms.txt, feeds, images, scripts, fonts).
const NON_PAGE = /^\/(api|_next|_vercel|\.well-known|cdn-cgi)(\/|$)|\.[a-z0-9]{1,8}$/i;

/** True for a row recorded under rules v2 on an HTML page: the only rows that count. */
export function isCountedRow(r: { visitor?: unknown; path?: unknown; created_at?: unknown }): boolean {
  return typeof r.visitor === "string" && r.visitor.startsWith("v2:") && isPagePath(r.path)
    && typeof r.created_at === "string" && madridDate(r.created_at) >= VISITS_STARTED;
}

/** True when a recorded path is an HTML page that counts towards visitors. */
export function isPagePath(path: unknown): boolean {
  return typeof path === "string" && path.startsWith("/") && !NON_PAGE.test(path);
}

export function madridDate(at: Date | string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: VISITS_TZ }).format(new Date(at));
}

export function addDaysYmd(ymd: string, n: number) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export type VisitRow = { visitor: string; path: string; country: string | null; mobile: boolean; created_at: string };

/** Reads one site's counted page views between two Madrid dates (inclusive). */
export async function readCountedVisits(db: any, site: "customer" | "portal", from: string, to: string): Promise<VisitRow[]> {
  // A day either side in UTC covers the Madrid offset; rows are then cut to the exact Madrid days.
  const fromIso = `${addDaysYmd(from, -1)}T00:00:00Z`;
  const toIso = `${addDaysYmd(to, 2)}T00:00:00Z`;
  const rows: VisitRow[] = [];
  for (let start = 0; start < 1_000_000; start += 1000) {
    const { data, error } = await db.from("site_visits").select("id, visitor, path, country, mobile, created_at")
      .eq("site", site).like("visitor", "v2:%").gte("created_at", fromIso).lt("created_at", toIso).order("id").range(start, start + 999);
    if (error) throw new Error(`site_visits: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows.filter((r) => isCountedRow(r) && madridDate(r.created_at) >= from && madridDate(r.created_at) <= to);
}

/** The Pulse response body (contract v1, section 3) for already-counted rows. */
export function summariseVisits(siteHost: string, rows: VisitRow[], from: string, to: string, today = madridDate(new Date())) {
  const first = from > VISITS_STARTED ? from : VISITS_STARTED;
  const last = to < today ? to : today;
  const byDay = new Map<string, VisitRow[]>();
  for (const r of rows) {
    const d = madridDate(r.created_at);
    if (d < first || d > last) continue;
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(r);
  }
  const days: { date: string; unique_visitors: number; pageviews: number; mobile: number; countries: Record<string, number> }[] = [];
  for (let d = first; d <= last; d = addDaysYmd(d, 1)) {
    const dayRows = (byDay.get(d) || []).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const firstSeen = new Map<string, VisitRow>();
    const mobile = new Set<string>();
    for (const r of dayRows) {
      if (!firstSeen.has(r.visitor)) firstSeen.set(r.visitor, r);
      if (r.mobile) mobile.add(r.visitor);
    }
    const countries: Record<string, number> = {};
    for (const r of firstSeen.values()) if (r.country) countries[r.country] = (countries[r.country] || 0) + 1;
    days.push({ date: d, unique_visitors: firstSeen.size, pageviews: dayRows.length, mobile: mobile.size, countries });
  }
  const inRange = [...byDay.values()].flat();
  return {
    site: siteHost,
    rules_version: RULES_VERSION,
    timezone: VISITS_TZ,
    counting_started: VISITS_STARTED,
    // Distinct people over the whole range: someone who came on three days counts once.
    range: { from, to, unique_visitors: new Set(inRange.map((r) => r.visitor)).size, pageviews: inRange.length },
    days,
  };
}
