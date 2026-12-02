"use client";

import { WifiOff } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const subscribe = (onChange: () => void) => {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
};

/** Whether the browser says it is online (the server and the first render say yes, so nothing shifts on load). */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
}

/** "Offline", beside Update available, only while the connection is gone: online it renders nothing. */
export function OfflinePill({ className }: { className?: string }) {
  const online = useOnline();
  if (online) return null;
  return (
    <span
      role="status"
      title="You're offline. Fuobe carries on when the connection is back."
      className={cn("inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-muted px-3 text-[13px] font-medium whitespace-nowrap text-muted-foreground", className)}
    >
      <WifiOff aria-hidden className="size-3.5" />
      Offline
    </span>
  );
}

/** "Back online" once the connection returns after a drop (mounted once, in the app's providers). */
export function BackOnlineNotice() {
  useEffect(() => {
    const onOnline = () => toast.success("Back online", { id: "connection" });
    const onOffline = () => toast.dismiss("connection");
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  return null;
}
