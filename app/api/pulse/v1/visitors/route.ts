import { pulseVisitors } from "@/lib/visits/pulseEndpoint";

// Signed visitor counts for Pulse (lib/visits/pulseEndpoint.ts).
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return pulseVisitors(req, "customer", "camel-global.com");
}
