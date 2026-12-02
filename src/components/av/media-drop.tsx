"use client";

import { AudioLines, ClipboardPaste, FileVideo, ImagePlus, Library, Loader2, RefreshCw, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { typesText } from "@/components/nav/search-context";
import { ACCEPT, fileToSlot, kindOfFile, LibraryGrid, wrongKindMessage, type SlotValue } from "@/components/studio/media-slot";
import { useAskBeforeUpload } from "@/lib/api";
import { clipboardFile, filesOfKind, pastedFiles } from "@/lib/media-paste";
import { cn } from "@/lib/utils";
import { realDuration } from "./frame-sampler";

type DropKind = "video" | "image" | "audio";

const WORDS: Record<DropKind, { upload: string; remove: string; Icon: typeof FileVideo }> = {
  video: { upload: "Upload a video", remove: "Remove the video", Icon: FileVideo },
  image: { upload: "Upload a photo", remove: "Remove the photo", Icon: ImagePlus },
  audio: { upload: "Upload audio", remove: "Remove the audio", Icon: AudioLines },
};

/** The empty drops on the page, newest last: only the newest takes a paste (two tools never both fill from one Ctrl+V). */
const pasteOwners: symbol[] = [];

const noop = () => () => {};
/** The Clipboard API can read pictures here (a secure page in a browser that has clipboard.read). */
const canReadClipboard = () => typeof navigator !== "undefined" && typeof navigator.clipboard?.read === "function" && window.isSecureContext;

/**
 * A large drop zone for the one video, photo or sound a tool works on: drop, click, paste or pick from the library; then
 * a preview with Replace / Remove. Reports the clip's length once the browser knows it.
 * Someone whose upload would be refused (a guest, an account with neither its own GPU nor its own key)
 * is asked first instead of getting the file chooser, unless the file stays in the browser (`local`).
 */
export function MediaDrop({
  kind,
  value,
  onChange,
  title,
  hint,
  onDuration,
  onUnreadable,
  onFile,
  className,
  compact,
  player,
  preview = true,
  local,
  multiple,
  onFiles,
}: {
  /** The file stays in this browser (a blob: URL, nothing uploaded): for tools that only read it here (Virality). */
  local?: boolean;
  /** The preview <video>, for tools that drive it (Trim plays the selection in it). */
  player?: React.Ref<HTMLVideoElement>;
  kind: DropKind;
  value: SlotValue | null;
  onChange: (v: SlotValue | null) => void;
  title: string;
  hint?: string;
  onDuration?: (seconds: number) => void;
  /** The browser can't decode the clip (e.g. H.265): tools fall back to typing times. */
  onUnreadable?: () => void;
  /** The file picked or dropped, before its upload starts (Trim reads its header from it, not from the server). */
  onFile?: (f: File) => void;
  className?: string;
  /** A shorter strip once something is attached (editors keep more room for their work). */
  compact?: boolean;
  /** false: once something is attached, just its name with Replace / Remove (the tool shows it itself: Trim's trimmer). */
  preview?: boolean;
  /** Several files at once (picked, dropped or pasted). */
  multiple?: boolean;
  /** With `multiple`: every file of the drop's kind goes here (the tool keeps the list) instead of filling the drop. */
  onFiles?: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [picking, setPicking] = useState(false);
  const askFirst = useAskBeforeUpload();
  /** True when the upload would be refused and its card opened instead. */
  const refused = () => !local && askFirst();
  const choose = () => refused() || input.current?.click();
  const take = (f: File | undefined) => {
    if (!f || refused()) return;
    if (kindOfFile(f) !== kind) return void toast(wrongKindMessage(kind));
    onFile?.(f);
    if (local) {
      const url = URL.createObjectURL(f);
      return void onChange({ ref: url, preview: url, kind, name: f.name });
    }
    void fileToSlot(f, onChange, kind);
  };
  /** Files from a pick, a drop or a paste: all of them to `onFiles` (multiple), else the first. */
  const takeAll = (files: File[]) => {
    if (!files.length) return;
    if (multiple && onFiles) {
      if (refused()) return;
      const fit = filesOfKind(files, kind, kindOfFile);
      if (!fit.length) return void toast(wrongKindMessage(kind));
      fit.forEach((f) => onFile?.(f));
      return onFiles(fit);
    }
    take(files[0]);
  };
  const latest = useRef(takeAll);
  useEffect(() => {
    latest.current = takeAll;
  });

  // Ctrl+V / ⌘V anywhere on the page fills an empty drop, unless the paste goes into a text field.
  const empty = !value;
  useEffect(() => {
    if (!empty) return;
    const me = Symbol("drop");
    pasteOwners.push(me);
    const onPaste = (e: ClipboardEvent) => {
      if (pasteOwners[pasteOwners.length - 1] !== me || e.defaultPrevented || typesText(e.target)) return;
      const files = pastedFiles(e.clipboardData, kind, kindOfFile);
      if (!files.length) return;
      e.preventDefault();
      latest.current(multiple ? files : files.slice(0, 1));
    };
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("paste", onPaste);
      pasteOwners.splice(pasteOwners.indexOf(me), 1);
    };
  }, [empty, kind, multiple]);

  // A Paste button where the browser lets a page read a copied picture.
  const pasteButton = useSyncExternalStore(noop, canReadClipboard, () => false) && kind === "image";
  const pasteNow = async () => {
    try {
      const f = await clipboardFile(await navigator.clipboard.read(), kind);
      if (f) return takeAll([f]);
      toast("Copy a picture first, then press Paste.");
    } catch {
      toast("Press Ctrl+V or ⌘V to paste your picture here.");
    }
  };

  const { upload, remove, Icon } = WORDS[kind];
  const fileInput = (
    <input
      ref={input}
      type="file"
      accept={ACCEPT[kind]}
      multiple={multiple}
      hidden
      onChange={(e) => {
        takeAll([...(e.target.files ?? [])]);
        e.target.value = "";
      }}
    />
  );
  const library = (
    <Popover open={picking} onOpenChange={setPicking}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="rounded-full">
          <Library className="size-3.5" /> From library
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(92vw,360px)] p-2" collisionPadding={12}>
        <p className="px-1 pb-2 text-[13px] font-medium">From your library</p>
        {picking && (
          <LibraryGrid
            kinds={[kind]}
            onPick={(v) => {
              onChange(v);
              setPicking(false);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );

  if (value) {
    const tall = compact ? "max-h-[38vh]" : "max-h-[52vh]";
    return (
      <div className={cn("overflow-hidden rounded-2xl border bg-background shadow-soft", className)}>
        {preview && (
          <div className={cn("relative grid place-items-center bg-media", tall)}>
            {kind === "video" ? (
              <video
                key={value.preview}
                ref={player}
                src={value.preview}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget;
                  if (Number.isFinite(el.duration) && el.duration > 0) return onDuration?.(el.duration);
                  // A recording with no length in its header (MediaRecorder WebM): find it, else fall back to typed times.
                  void realDuration(el).then((d) => (d ? onDuration?.(d) : onUnreadable?.()));
                }}
                onError={() => !value.uploading && onUnreadable?.()}
                className={cn("w-full object-contain", tall)}
              />
            ) : kind === "audio" ? (
              <div className="grid w-full place-items-center gap-3 px-4 py-6">
                <span className="grid size-12 place-items-center rounded-2xl bg-white/10 text-white">
                  <AudioLines className="size-5" />
                </span>
                <audio
                  key={value.preview}
                  src={value.preview}
                  controls
                  preload="metadata"
                  onLoadedMetadata={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) onDuration?.(d);
                  }}
                  onError={() => !value.uploading && onUnreadable?.()}
                  className="w-full max-w-md"
                />
              </div>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={value.preview} alt={value.name ?? title} className={cn("w-full object-contain", tall)} />
            )}
            {value.uploading && (
              <div className="absolute inset-0 grid place-items-center bg-background/50" role="status" aria-label="Uploading">
                <span className="inline-flex items-center gap-2 rounded-full bg-background px-3 py-1.5 text-[13px] font-medium shadow-soft">
                  <Loader2 className="size-3.5 animate-spin" /> Uploading…
                </span>
              </div>
            )}
          </div>
        )}
        <div className="flex min-w-0 items-center gap-1 px-3 py-2">
          {!preview && <Icon className="size-4 shrink-0 text-muted-foreground" />}
          <p className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{value.name ?? title}</p>
          {!preview && value.uploading && (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-muted-foreground" role="status">
              <Loader2 className="size-3 animate-spin" /> Uploading…
            </span>
          )}
          <Button variant="ghost" size="sm" className="rounded-full" onClick={choose}>
            <RefreshCw className="size-3.5" /> Replace
          </Button>
          <Button variant="ghost" size="icon-sm" className="rounded-full" aria-label={remove} onClick={() => onChange(null)}>
            <X className="size-4" />
          </Button>
        </div>
        {fileInput}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-border-strong bg-background px-4 py-10 text-center transition-colors sm:py-14",
        over && "border-primary bg-brand-faint",
        className,
      )}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        takeAll([...(e.dataTransfer.files ?? [])]);
      }}
    >
      <span className="grid size-12 place-items-center rounded-2xl bg-brand-faint text-brand-text">{over ? <Upload className="size-5" /> : <Icon className="size-5" />}</span>
      <div>
        <p className="text-[15px] font-medium">{title}</p>
        {hint && <p className="mt-1 text-[13px] text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <Button size="sm" className="rounded-full" onClick={choose}>
          <Upload className="size-3.5" /> {upload}
        </Button>
        {pasteButton && (
          <Button variant="ghost" size="sm" className="rounded-full" onClick={() => void pasteNow()}>
            <ClipboardPaste className="size-3.5" /> Paste
          </Button>
        )}
        {library}
      </div>
      {fileInput}
    </div>
  );
}
