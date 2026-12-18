// How a customer found us, recorded with each booking request (customer_requests.acquisition,
// CUSTOMER_REQUEST_ACQUISITION_SCHEMA.sql). KEEP IDENTICAL in camel-customer and camel-portal.
//
// The browser keeps the FIRST arrival (where they came from and the page they landed on) and the
// LATEST arrival from outside the site, for 30 days (lib/firstTouch.ts, camel-customer only),
// and sends both with each request. This file cleans that up on the server and turns it into a
// sentence for the admin emails.

export type Touch = {
  ref: string | null;         // referring host, e.g. "google.com"; null = no referrer
  landing: string;            // first page seen on this arrival, e.g. "/gb/guides/..."
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  click?: string | null;      // "gclid" (Google Ads), "fbclid" (Meta), "msclkid" (Microsoft Ads)
  at: string;                 // ISO time of the arrival
};
export type Acquisition = { first: Touch; last: Touch | null };

const clean = (v: unknown, max = 120) => {
  const s = String(v ?? "").trim();
  return s ? s.replace(/[\u0000-\u001f<>]/g, "").slice(0, max) : null;
};

function cleanTouch(t: any): Touch | null {
  if (!t || typeof t !== "object") return null;
  const at = new Date(String(t.at || ""));
  return {
    ref: clean(t.ref, 100)?.toLowerCase().replace(/^www\./, "") ?? null,
    landing: (clean(t.landing, 200) || "/").replace(/[?#].*$/, ""),
    utm_source: clean(t.utm_source, 60),
    utm_medium: clean(t.utm_medium, 60),
    utm_campaign: clean(t.utm_campaign, 80),
    click: ["gclid", "fbclid", "msclkid"].includes(String(t.click)) ? String(t.click) : null,
    at: Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString(),
  };
}

/** Validates what the browser sent. Null when there is nothing usable. */
export function cleanAcquisition(raw: unknown): Acquisition | null {
  const a = raw as any;
  const first = cleanTouch(a?.first);
  if (!first) return null;
  return { first, last: cleanTouch(a?.last) };
}

const SOURCES: [RegExp, string][] = [
  [/(^|\.)google\./, "Google"], [/(^|\.)bing\.com$/, "Bing"], [/(^|\.)duckduckgo\.com$/, "DuckDuckGo"],
  [/(^|\.)yahoo\./, "Yahoo"], [/(^|\.)ecosia\.org$/, "Ecosia"], [/(^|\.)chatgpt\.com$|(^|\.)openai\.com$/, "ChatGPT"],
  [/(^|\.)perplexity\.ai$/, "Perplexity"], [/(^|\.)claude\.ai$/, "Claude"],
  [/(^|\.)facebook\.com$|^fb\.|(^|\.)fb\.com$/, "Facebook"], [/(^|\.)instagram\.com$/, "Instagram"],
  [/^t\.co$|(^|\.)twitter\.com$|(^|\.)x\.com$/, "X / Twitter"], [/(^|\.)linkedin\.com$|^lnkd\.in$/, "LinkedIn"],
  [/(^|\.)reddit\.com$/, "Reddit"], [/(^|\.)tiktok\.com$/, "TikTok"], [/(^|\.)youtube\.com$/, "YouTube"],
];
const SEARCH = new Set(["Google", "Bing", "DuckDuckGo", "Yahoo", "Ecosia"]);

/** "Google search", "Google Ads", "Facebook", "example.com", "utm: x / y / z" or "Direct". */
export function sourceName(t: Touch): string {
  if (t.click === "gclid") return "Google Ads";
  if (t.click === "msclkid") return "Microsoft Ads";
  if (t.click === "fbclid" && !t.ref) return "Facebook / Instagram link";
  const utm = [t.utm_source, t.utm_medium, t.utm_campaign].filter(Boolean).join(" / ");
  if (utm) return `Campaign (${utm})`;
  if (!t.ref) return "Direct (typed, bookmark, app or private link)";
  const named = SOURCES.find(([re]) => re.test(t.ref!))?.[1];
  if (named) return SEARCH.has(named) ? `${named} search` : named;
  return t.ref;
}

/** One line for an email: where they first came from and landed, and any later arrival. */
export function describeAcquisition(a: Acquisition | null | undefined): string {
  if (!a?.first) return "Not recorded";
  const first = `${sourceName(a.first)}, landed on ${a.first.landing}`;
  const last = a.last && (a.last.at !== a.first.at)
    ? `; came back via ${sourceName(a.last)} (${a.last.landing})` : "";
  return first + last;
}
