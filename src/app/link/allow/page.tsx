import type { Metadata } from "next";
import { Suspense } from "react";
import { AllowCard } from "@/components/link/link-card";

export const metadata: Metadata = { title: "Link an app", robots: { index: false, follow: false } };

/** An app sent the browser here to be linked to an account (404 while linked apps are off: src/proxy.ts). */
export default function Page() {
  return (
    <main className="grid min-h-svh place-items-center bg-sidebar px-4 py-6">
      <Suspense>
        <AllowCard />
      </Suspense>
    </main>
  );
}
