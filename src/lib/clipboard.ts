import { useSyncExternalStore } from "react";
import { toast } from "sonner";

/**
 * Copy text to the clipboard, also where the Clipboard API is missing: a self-hosted Fuobe opened
 * over plain http on a LAN address is not a secure context, so `navigator.clipboard` is undefined
 * there. Falls back to `document.execCommand("copy")` (see legacyCopy). Resolves to whether the
 * text was copied.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied or not focused: try the fallback.
  }
  return legacyCopy(text);
}

/** Containers that trap the focus (Radix dialogs, sheets, popovers and menus). */
const FOCUS_TRAPS = '[role="dialog"],[role="alertdialog"],[role="menu"]';

/**
 * Where the hidden textarea goes: inside the dialog or menu that holds the focus. Most Copy buttons
 * sit in one (the feed's ⋯ menu, the viewer), and its focus trap pulls the focus straight back out
 * of a textarea on <body>, so the copy would find nothing selected.
 */
function hostFor(active: Element | null): Element {
  if (!active || active === document.body || active === document.documentElement) return document.body;
  return active.closest?.(FOCUS_TRAPS) ?? active.parentElement ?? document.body;
}

/**
 * execCommand("copy") from the click that asked for it. Its copy event carries the text itself
 * (clipboardData), so the copy doesn't depend on a selection surviving; the selected textarea
 * backs that up for a browser without clipboardData. Only says it worked when one of them held:
 * execCommand returns true even when it copied nothing.
 */
function legacyCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement as HTMLElement | null;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.setAttribute("aria-hidden", "true");
  ta.tabIndex = -1;
  // Off-screen but still selectable (display: none can't be selected).
  ta.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0;pointer-events:none";
  let wrote = false;
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    e.clipboardData.setData("text/plain", text);
    e.preventDefault();
    wrote = true;
  };
  hostFor(active).appendChild(ta);
  document.addEventListener("copy", onCopy, true);
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    return ok && (wrote || (document.activeElement === ta && ta.selectionEnd - ta.selectionStart === text.length));
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", onCopy, true);
    ta.remove();
    active?.focus?.({ preventScroll: true });
  }
}

/**
 * Copy and say how it went: `done` ("Prompt copied") when it worked, a hint to copy by hand when
 * the browser refused (the same feedback on every Copy button).
 */
export async function copyWithToast(text: string, done = "Copied"): Promise<boolean> {
  const ok = await copyText(text);
  if (ok) toast(done, { duration: 1500 });
  else toast.error("Couldn’t copy — select the text and copy it instead");
  return ok;
}

/** Whether this browser can put a picture on the clipboard (ClipboardItem and clipboard.write; a secure context). */
export function canCopyImage(): boolean {
  return typeof window !== "undefined" && typeof (window as { ClipboardItem?: unknown }).ClipboardItem === "function" && typeof navigator.clipboard?.write === "function";
}

const noop = () => () => {};

/** canCopyImage after hydration (false on the server and the first client render). */
export function useCanCopyImage(): boolean {
  return useSyncExternalStore(noop, canCopyImage, () => false);
}

/** A picture as a PNG (what every clipboard takes): as it is when it is one, else drawn onto a canvas. */
export async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // An SVG without a size of its own draws at 1024 px wide.
    const w = img.naturalWidth || 1024;
    const h = img.naturalHeight || Math.round(w * 0.75);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(img, 0, 0, w, h);
    return await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("no png"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Copy the picture at `url` as a PNG. The ClipboardItem gets the PNG as a promise, made in the same tick as the click
 * (Safari refuses a write that starts after an await); a browser that wants the blob itself gets it on a second try.
 */
export async function copyImage(url: string): Promise<boolean> {
  if (!canCopyImage()) return false;
  const png = fetch(url)
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.blob();
    })
    .then(asPng);
  png.catch(() => {});
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return true;
  } catch {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": await png })]);
      return true;
    } catch {
      return false;
    }
  }
}

/** copyImage, then a toast that says how it went. */
export async function copyImageWithToast(url: string, done = "Picture copied"): Promise<boolean> {
  const ok = await copyImage(url);
  if (ok) toast(done, { duration: 1500 });
  else toast.error("Couldn’t copy the picture — download it instead");
  return ok;
}
