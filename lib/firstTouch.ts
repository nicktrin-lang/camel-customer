// Browser side of "how they found us" (lib/acquisition.ts). Keeps the first arrival from outside
// the site and the latest one, for 30 days, in localStorage, and hands both to each booking request.
// Skipped when the visitor opted out of counting (lib/visits/visitorId.ts). Never throws.

import { isCountingOptedOut } from "@/lib/visits/visitorId";
import type { Acquisition, Touch } from "@/lib/acquisition";

const KEY = "camel_found_us";
const MAX_AGE_MS = 30 * 86_400_000;
const OWN = /(^|\.)camel-global\.com$/i;

function thisArrival(): Touch | null {
  const url = new URL(window.location.href);
  let ref: string | null = null;
  try { ref = document.referrer ? new URL(document.referrer).hostname : null; } catch { ref = null; }
  if (ref && OWN.test(ref)) ref = null;
  const p = url.searchParams;
  const utm = (k: string) => p.get(k);
  const click = ["gclid", "fbclid", "msclkid"].find((k) => p.has(k)) || null;
  // A page load inside the site (own referrer, no campaign tags) is not a new arrival.
  if (document.referrer && !ref && !utm("utm_source") && !click) return null;
  return { ref, landing: url.pathname, utm_source: utm("utm_source"), utm_medium: utm("utm_medium"), utm_campaign: utm("utm_campaign"), click, at: new Date().toISOString() };
}

/** Call once per full page load. */
export function recordArrival() {
  try {
    if (isCountingOptedOut()) { localStorage.removeItem(KEY); return; }
    const touch = thisArrival();
    if (!touch) return;
    const saved: Acquisition | null = JSON.parse(localStorage.getItem(KEY) || "null");
    const fresh = saved?.first && Date.now() - Date.parse(saved.first.at) < MAX_AGE_MS;
    // A reload of the same direct arrival adds nothing; a new outside source or campaign does.
    const next: Acquisition = fresh ? { first: saved!.first, last: touch } : { first: touch, last: null };
    if (fresh && !touch.ref && !touch.utm_source && !touch.click && saved!.last) next.last = saved!.last;
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch { /* storage blocked */ }
}

/** What to send with a booking request. */
export function foundUs(): Acquisition | null {
  try {
    if (isCountingOptedOut()) return null;
    return JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}
