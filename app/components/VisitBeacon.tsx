"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useLanguage } from "@/lib/i18n/LanguageContext";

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
