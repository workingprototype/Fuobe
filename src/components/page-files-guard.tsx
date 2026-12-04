"use client";

import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { typesText } from "@/components/nav/search-context";
import { pageTakesMessage } from "@/lib/drop-boxes";
import { kindOfFile } from "@/lib/file-kind";
import { uploads } from "@/lib/upload-progress";
import { pageBoxes, routeFiles } from "./use-newest-empty-box";

const carriesFiles = (dt: DataTransfer | null) => !!dt && [...dt.types].includes("Files");

/**
 * Files on any page: a file dropped anywhere never makes the browser open it and leave the page. One dropped outside every
 * box, or pasted outside a text field, goes to the newest empty box that takes it (use-newest-empty-box.ts); a drop no box
 * takes says what the page takes. While an upload runs, closing or reloading the tab asks first.
 */
export function PageFilesGuard() {
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (!carriesFiles(e.dataTransfer) || e.defaultPrevented) return;
      e.preventDefault();
      // A page with no box shows it takes nothing (and the browser still keeps the file shut).
      if (e.dataTransfer) e.dataTransfer.dropEffect = pageBoxes().length ? "copy" : "none";
    };
    const onDrop = (e: DragEvent) => {
      if (!carriesFiles(e.dataTransfer)) return;
      // A file input takes a drop as its own choice.
      if (e.target instanceof HTMLInputElement && e.target.type === "file") return;
      // A box or a page that took it marked it handled.
      const handled = e.defaultPrevented;
      e.preventDefault();
      if (handled) return;
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length || routeFiles(files)) return;
      const line = pageTakesMessage(pageBoxes(), kindOfFile(files[0]));
      if (line) toast(line, { id: "page-takes" });
    };
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || typesText(e.target)) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length && routeFiles(files)) e.preventDefault();
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
    };
  }, []);

  const busy = useSyncExternalStore(uploads.subscribe, uploads.busy, () => false);
  useEffect(() => {
    if (!busy) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers ask only when this is set.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [busy]);
  return null;
}
