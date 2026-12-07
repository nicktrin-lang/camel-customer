// Browser side of the visitor counter (contract v2): a random, anonymous ID kept in
// localStorage so one person counts once over any date range, plus the visitor's opt-out.
// KEEP IDENTICAL in camel-portal and camel-customer.
//
// The ID is random (crypto.randomUUID), first-party, used only for counting, and replaced after
// 13 months. It is never sent anywhere but /api/visit, where it is hashed before it is stored.

const ID_KEY = "camel_vid";
const OPT_OUT_KEY = "camel_count_optout";
const MAX_AGE_MS = 395 * 86_400_000; // ~13 months, never extended

export function isCountingOptedOut(): boolean {
  try { return localStorage.getItem(OPT_OUT_KEY) === "1"; } catch { return false; }
}

/** Opting out also forgets the ID, so nothing is left on the device. */
export function setCountingOptOut(optOut: boolean) {
  try {
    if (optOut) { localStorage.setItem(OPT_OUT_KEY, "1"); localStorage.removeItem(ID_KEY); }
    else localStorage.removeItem(OPT_OUT_KEY);
  } catch { /* storage blocked: nothing is stored, so nothing is counted either */ }
}

/** The visitor's ID, created on first use. Null when opted out or storage is blocked (not counted). */
export function visitorId(): string | null {
  if (isCountingOptedOut()) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(ID_KEY) || "null");
    if (saved && typeof saved.id === "string" && Date.now() - Number(saved.created) < MAX_AGE_MS) return saved.id;
    const id = crypto.randomUUID();
    localStorage.setItem(ID_KEY, JSON.stringify({ id, created: Date.now() }));
    return localStorage.getItem(ID_KEY) ? id : null;
  } catch {
    return null;
  }
}
