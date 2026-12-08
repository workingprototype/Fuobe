import type { Metadata } from "next";
import { Suspense } from "react";
import { CodeCard } from "@/components/link/link-card";

export const metadata: Metadata = { title: "Link an app with a code", robots: { index: false, follow: false } };

/** An app without a browser shows a code, and its person types it here (404 while linked apps are off: src/proxy.ts). */
export default function Page() {
  return (
    <main className="grid min-h-svh place-items-center bg-sidebar px-4 py-6">
      <Suspense>
        <CodeCard />
      </Suspense>
    </main>
  );
}
