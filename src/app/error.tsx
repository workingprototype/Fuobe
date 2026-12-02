"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/empty-state";

/** Catches render errors in pages outside the app frame (shared links, Log in) and in the frame itself. */
export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return <ErrorState error={error} retry={retry} bare />;
}
