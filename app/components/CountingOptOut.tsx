"use client";

import { useEffect, useState } from "react";
import { isCountingOptedOut, setCountingOptOut } from "@/lib/visits/visitorId";

// Opt-out for the visitor counter (lib/visits/visitorId.ts), shown on the cookie policy page.
// KEEP IDENTICAL in camel-portal and camel-customer; each page passes its own (translated) text.
export default function CountingOptOut(props: { counted: string; optedOut: string; optOut: string; optIn: string }) {
  const [optedOut, setOptedOut] = useState<boolean | null>(null);
  useEffect(() => { setOptedOut(isCountingOptedOut()); }, []);
  if (optedOut === null) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <span className="text-sm font-bold text-black/70">{optedOut ? props.optedOut : props.counted}</span>
      <button
        type="button"
        onClick={() => { setCountingOptOut(!optedOut); setOptedOut(!optedOut); }}
        className="bg-black px-4 py-2 text-xs font-black text-white hover:opacity-80"
      >
        {optedOut ? props.optIn : props.optOut}
      </button>
    </div>
  );
}
