import { appCommit, appVersion } from "@/server/app-version";

/**
 * What this server runs: its version (package.json), its commit, and its build (next.config.ts
 * NEXT_PUBLIC_FUOBE_BUILD, fixed when it was built). A page loaded from an older build compares its own and offers
 * Update. Open to everyone (src/proxy.ts OPEN): it says nothing else.
 */
export function GET() {
  return Response.json({ build: process.env.NEXT_PUBLIC_FUOBE_BUILD ?? null, version: appVersion(), commit: appCommit() }, { headers: { "Cache-Control": "no-store" } });
}
