"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useLanguage } from "@/lib/i18n/LanguageContext";

// Module-level, so two mounted copies of the beacon (or a re-mount) can't both send the same view.
let lastSent = { path: "", at: 0 };
// Set by app/not-found.tsx: a 404 is not a page view (only pages that answered 200 count).
let notFoundPath = "";
export function markNotFound() {
  notFoundPath = window.location.pathname;
}

// Sends one cookieless page view per route change to /api/visit (lib/visits/recordVisit.ts).
// Nothing is stored on the device. Skipped for automated browsers.
export default function VisitBeacon() {
  const pathname = usePathname();
  const { locale } = useLanguage();
  const localeRef = useRef(locale);
  localeRef.current = locale;

  useEffect(() => {
    if (!pathname || (navigator as any).webdriver) return;
    // Wait a beat so the language detected on first load is the one recorded.
    const timer = setTimeout(() => {
      if (notFoundPath === pathname) return;
      if (lastSent.path === pathname && Date.now() - lastSent.at < 5000) return;
      lastSent = { path: pathname, at: Date.now() };
      const body = JSON.stringify({ path: pathname, locale: localeRef.current, referrer: document.referrer });
      try {
        if (!navigator.sendBeacon?.("/api/visit", new Blob([body], { type: "text/plain" }))) {
          fetch("/api/visit", { method: "POST", body, keepalive: true }).catch(() => {});
        }
      } catch { /* never break the page */ }
    }, 300);
    return () => clearTimeout(timer);
    // Re-run on navigation only, not when the language changes on the same page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  return null;
}
