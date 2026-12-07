"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { visitorId } from "@/lib/visits/visitorId";

// Visitor counter beacon (contract v2, lib/visits/visitorCounts.ts). KEEP IDENTICAL in both repos.
//
// Sends one page view to /api/visit (lib/visits/recordVisit.ts) only once the view is ENGAGED:
// the page was visible in the foreground for 2 s in total and a human input happened (scroll,
// pointer move, touch, click or key), or it was visible for 10 s (someone reading). Bots and
// bounces never get there. Skipped for automated browsers, 404 pages and visitors who opted out.

const ENGAGED_MS = 2000;
const READING_MS = 10_000;
const INPUTS = ["scroll", "pointermove", "pointerdown", "touchstart", "keydown", "wheel"] as const;

// Module-level, so two mounted copies of the beacon (or a re-mount) can't both send the same view.
let lastSent = { path: "", at: 0 };
// Set by app/not-found.tsx: a 404 is not a page view (only pages that answered 200 count).
let notFoundPath = "";
export function markNotFound() {
  notFoundPath = window.location.pathname;
}

export default function VisitBeacon() {
  const pathname = usePathname();
  const { locale } = useLanguage();
  const localeRef = useRef(locale);
  localeRef.current = locale;

  useEffect(() => {
    if (!pathname || (navigator as any).webdriver) return;
    let visibleMs = 0;
    let visibleSince = document.visibilityState === "visible" ? performance.now() : 0;
    let input = false;
    let done = false;

    const onInput = () => { input = true; };
    const onVisibility = () => {
      if (document.visibilityState === "visible") visibleSince = performance.now();
      else if (visibleSince) { visibleMs += performance.now() - visibleSince; visibleSince = 0; }
    };
    const shownFor = () => visibleMs + (visibleSince ? performance.now() - visibleSince : 0);

    const send = () => {
      done = true;
      if (notFoundPath === pathname) return;
      if (lastSent.path === pathname && Date.now() - lastSent.at < 5000) return;
      const vid = visitorId();
      if (!vid) return; // opted out, or storage blocked
      lastSent = { path: pathname, at: Date.now() };
      const body = JSON.stringify({ path: pathname, locale: localeRef.current, referrer: document.referrer, vid, engaged: true });
      try {
        if (!navigator.sendBeacon?.("/api/visit", new Blob([body], { type: "text/plain" }))) {
          fetch("/api/visit", { method: "POST", body, keepalive: true }).catch(() => {});
        }
      } catch { /* never break the page */ }
    };

    const timer = setInterval(() => {
      if (done) return;
      const ms = shownFor();
      if ((ms >= ENGAGED_MS && input) || ms >= READING_MS) { send(); cleanup(); }
    }, 500);

    INPUTS.forEach((e) => window.addEventListener(e, onInput, { passive: true, capture: true }));
    document.addEventListener("visibilitychange", onVisibility);
    function cleanup() {
      clearInterval(timer);
      INPUTS.forEach((e) => window.removeEventListener(e, onInput, { capture: true }));
      document.removeEventListener("visibilitychange", onVisibility);
    }
    return cleanup;
    // A new page view per navigation only, not when the language changes on the same page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  return null;
}
