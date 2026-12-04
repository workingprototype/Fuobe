"use client";

import { AudioLines, ClipboardPaste, FileVideo, ImagePlus, Library, Loader2, RefreshCw, RotateCcw, Upload, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ACCEPT, fileToSlot, kindOfFile, LibraryGrid, useUploadState, wrongKindMessage, type SlotValue } from "@/components/studio/media-slot";
import { useNewestEmptyBox } from "@/components/use-newest-empty-box";
import { useAskBeforeUpload } from "@/lib/api";
import type { MediaKind } from "@/lib/catalog/types";
import { readMediaDrag } from "@/lib/media-drag";
import { droppedResult, wrongKindsMessage } from "@/lib/media-drop";
import { clipboardFile, filesOfKind } from "@/lib/media-paste";
import { cn } from "@/lib/utils";
import { realDuration } from "./frame-sampler";

type DropKind = "video" | "image" | "audio";

const WORDS: Record<DropKind, { upload: string; remove: string; Icon: LucideIcon }> = {
  video: { upload: "Upload a video", remove: "Remove the video", Icon: FileVideo },
  image: { upload: "Upload a photo", remove: "Remove the photo", Icon: ImagePlus },
  audio: { upload: "Upload audio", remove: "Remove the audio", Icon: AudioLines },
};

const noop = () => () => {};
/** The Clipboard API can read pictures here (a secure page in a browser that has clipboard.read). */
const canReadClipboard = () => typeof navigator !== "undefined" && typeof navigator.clipboard?.read === "function" && window.isSecureContext;

/** 44 px buttons on touch screens. */
const TOUCH = "pointer-coarse:h-11";
const TOUCH_ICON = "pointer-coarse:size-11";

/**
 * A large drop zone for the one video, photo or sound a tool works on: drop, click, paste, pick from the library, or drag
 * a finished result in (attached by its address, never uploaded again); then a preview with Replace / Remove. Reports the
 * clip's length once the browser knows it.
 * Someone whose upload would be refused (a guest, an account with neither its own GPU nor its own key)
 * is asked first instead of getting the file chooser, unless the file stays in the browser (`local`).
 * `layout="buttons"`: only the row of buttons (a tool that shows its own picture keeps them beside it); drops still land on it.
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
  icon,
  uploadLabel,
  actions,
  children,
  layout = "drop",
  library = true,
  upload,
  gpuOnly,
  disabled,
  accept,
}: {
  /** The file stays in this browser (a blob: URL, nothing uploaded): for tools that only read it here (Virality). */
  local?: boolean;
  /** The preview <video>, for tools that drive it (Trim plays the selection in it). */
  player?: React.Ref<HTMLVideoElement>;
  /** What it takes: one kind, or several (the first names its button and icon). */
  kind: DropKind | readonly DropKind[];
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
  /** The empty drop's icon (in the buttons layout, its upload button's). */
  icon?: LucideIcon;
  /** The upload button's words. */
  uploadLabel?: string;
  /** More buttons beside Upload (a recorder). */
  actions?: React.ReactNode;
  /** Under the buttons (an example to try); in the buttons layout, more buttons at the end of the row. */
  children?: React.ReactNode;
  layout?: "drop" | "buttons";
  /** false: no From library (a guest's photo that stays in this browser). */
  library?: boolean;
  /** The tool uploads a picked, dropped or pasted file its own way (Split keeps the soundtrack's id through its upload). */
  upload?: (f: File, kind: DropKind) => void;
  /** No key runs this tool: an account with no GPU is asked for one, never for a key. */
  gpuOnly?: boolean;
  disabled?: boolean;
  /** The file chooser's types, when the tool takes fewer than its kind (Watermark: JPG, PNG and WebP only). */
  accept?: string;
}) {
  const kinds: readonly DropKind[] = typeof kind === "string" ? [kind] : kind;
  const main = kinds[0];
  const input = useRef<HTMLInputElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const rootEl = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [picking, setPicking] = useState(false);
  const askFirst = useAskBeforeUpload({ gpuOnly });
  const up = useUploadState(value);
  /** True when the upload would be refused and its card opened instead. */
  const refused = () => !local && askFirst();
  const choose = () => disabled || refused() || input.current?.click();
  const wrongKind = () => void toast(kinds.length > 1 ? wrongKindsMessage(kinds) : wrongKindMessage(main));
  const take = (f: File | undefined) => {
    if (!f || disabled || refused()) return;
    const k = kindOfFile(f);
    if (!(kinds as readonly MediaKind[]).includes(k)) return wrongKind();
    const dk = k as DropKind;
    onFile?.(f);
    if (upload) return upload(f, dk);
    if (local) {
      const url = URL.createObjectURL(f);
      return void onChange({ ref: url, preview: url, kind: dk, name: f.name });
    }
    // A new file in place of one still on its way: that upload stops.
    up?.cancel();
    void fileToSlot(f, onChange, dk, { keep: true });
  };
  /** Files from a pick, a drop or a paste: all of them to `onFiles` (multiple), else the first. */
  const takeAll = (files: File[]) => {
    if (!files.length || disabled) return;
    if (multiple && onFiles) {
      if (refused()) return;
      const fit = filesOfKind(files, kinds, kindOfFile);
      if (fit.length < files.length) wrongKind();
      if (!fit.length) return;
      fit.forEach((f) => onFile?.(f));
      return onFiles(fit);
    }
    take(files[0]);
  };

  // Ctrl+V / ⌘V outside a text field, or a file dropped outside every box, fills the newest empty drop that takes it.
  useNewestEmptyBox({ empty: !value && !disabled, kinds, multiple: multiple && !!onFiles, take: takeAll, el: rootEl });

  // After Remove, the focus goes to Upload (the button that fills it again).
  const refocus = useRef(false);
  useEffect(() => {
    if (value || !refocus.current) return;
    refocus.current = false;
    uploadButton.current?.focus();
  }, [value]);
  const remove = () => {
    refocus.current = true;
    if (up) up.cancel();
    else onChange(null);
  };

  // A Paste button where the browser lets a page read a copied picture.
  const pasteButton = useSyncExternalStore(noop, canReadClipboard, () => false) && kinds.includes("image");
  const pasteNow = async () => {
    try {
      const f = await clipboardFile(await navigator.clipboard.read(), "image");
      if (f) return takeAll([f]);
      toast("Copy a picture first, then press Paste.");
    } catch {
      toast("Press Ctrl+V or ⌘V to paste your picture here.");
    }
  };

  /** A file from this device, or a result dragged from a feed (its address, no upload). */
  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      if (!disabled) setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setOver(false);
      if (disabled) return;
      const result = droppedResult(readMediaDrag(e.dataTransfer, window.location.origin), kinds);
      if (result === "wrong") return wrongKind();
      if (result) return onChange(result);
      takeAll([...(e.dataTransfer.files ?? [])]);
    },
  };

  const buttons = layout === "buttons";
  const Icon = icon ?? WORDS[main].Icon;
  const fileInput = (
    <input
      ref={input}
      type="file"
      accept={accept ?? kinds.map((k) => ACCEPT[k]).join(",")}
      multiple={multiple}
      hidden
      disabled={disabled}
      onChange={(e) => {
        takeAll([...(e.target.files ?? [])]);
        e.target.value = "";
      }}
    />
  );
  const libraryButton = library && (
    <Popover open={picking && !disabled} onOpenChange={setPicking}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className={cn("rounded-full", TOUCH)} disabled={disabled}>
          <Library className="size-3.5" /> From library
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(92vw,360px)] p-2" collisionPadding={12}>
        <p className="px-1 pb-2 text-[13px] font-medium">From your library</p>
        {picking && (
          <LibraryGrid
            kinds={[...kinds]}
            onPick={(v) => {
              onChange(v);
              setPicking(false);
            }}
            onUpload={() => {
              setPicking(false);
              choose();
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
  const row = (
    <>
      <Button ref={uploadButton} size="sm" variant={buttons ? "outline" : "default"} className={cn("rounded-full", TOUCH)} disabled={disabled} onClick={choose}>
        {buttons ? <Icon className="size-3.5" /> : <Upload className="size-3.5" />} {uploadLabel ?? (kinds.length > 1 ? "Upload" : WORDS[main].upload)}
      </Button>
      {pasteButton && (
        <Button variant="ghost" size="sm" className={cn("rounded-full", TOUCH)} disabled={disabled} onClick={() => void pasteNow()}>
          <ClipboardPaste className="size-3.5" /> Paste
        </Button>
      )}
      {actions}
      {libraryButton}
    </>
  );

  if (buttons) {
    return (
      <div ref={rootEl} className={cn("flex flex-wrap items-center gap-1.5 rounded-3xl transition-colors", over && "bg-brand-faint ring-2 ring-primary", className)} {...dropHandlers}>
        {row}
        {children}
        {fileInput}
      </div>
    );
  }

  if (value) {
    const tall = compact ? "max-h-[38vh]" : "max-h-[52vh]";
    const shown = (kinds as readonly MediaKind[]).includes(value.kind) ? (value.kind as DropKind) : main;
    return (
      <div ref={rootEl} className={cn("overflow-hidden rounded-2xl border bg-background shadow-soft", className)}>
        {preview && (
          <div className={cn("relative grid place-items-center bg-media", tall)}>
            {shown === "video" ? (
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
            ) : shown === "audio" ? (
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
              <div className="absolute inset-0 grid place-items-center bg-background/50 p-3">
                {up?.failed ? (
                  <div className="flex max-w-xs flex-col items-center gap-2 rounded-2xl bg-background px-4 py-3 text-center shadow-soft">
                    <p className="text-[13px] font-medium" role="alert">
                      {up.failed}
                    </p>
                    <Button size="sm" className={cn("rounded-full", TOUCH)} onClick={up.retry}>
                      <RotateCcw className="size-3.5" /> Try again
                    </Button>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-background py-1 pr-1 pl-3 text-[13px] font-medium shadow-soft">
                    <span role="status" className="inline-flex items-center gap-2 py-0.5">
                      <Loader2 className="size-3.5 animate-spin" /> Uploading…{up && <span className="tabular-nums">{up.percent}%</span>}
                    </span>
                    {up && (
                      <Button variant="ghost" size="sm" className={cn("h-7 rounded-full", TOUCH)} onClick={remove}>
                        Cancel
                      </Button>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
        <div className="flex min-w-0 items-center gap-1 px-3 py-2">
          {!preview && <Icon className="size-4 shrink-0 text-muted-foreground" />}
          <p className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{value.name ?? title}</p>
          {!preview && value.uploading &&
            (up?.failed ? (
              <Button variant="ghost" size="sm" className={cn("shrink-0 rounded-full", TOUCH)} title={up.failed} onClick={up.retry}>
                <RotateCcw className="size-3.5" /> Try again
              </Button>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-muted-foreground" role="status">
                <Loader2 className="size-3 animate-spin" /> Uploading…{up && <span className="tabular-nums">{up.percent}%</span>}
              </span>
            ))}
          {/* With the preview, Cancel sits on it beside the percentage. */}
          {!preview && up && !up.failed ? (
            <Button variant="ghost" size="sm" className={cn("rounded-full", TOUCH)} onClick={remove}>
              Cancel
            </Button>
          ) : (
            <Button variant="ghost" size="sm" className={cn("rounded-full", TOUCH)} onClick={choose}>
              <RefreshCw className="size-3.5" /> Replace
            </Button>
          )}
          <Button variant="ghost" size="icon-sm" className={cn("rounded-full", TOUCH_ICON)} aria-label={WORDS[shown].remove} onClick={remove}>
            <X className="size-4" />
          </Button>
        </div>
        {fileInput}
      </div>
    );
  }

  return (
    <div
      ref={rootEl}
      aria-disabled={disabled || undefined}
      className={cn(
        "relative flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-border-strong bg-background px-4 py-10 text-center transition-colors sm:py-14",
        over && "border-primary bg-brand-faint",
        className,
      )}
      {...dropHandlers}
    >
      <span className="grid size-12 place-items-center rounded-2xl bg-brand-faint text-brand-text">{over ? <Upload className="size-5" /> : <Icon className="size-5" />}</span>
      <div>
        <p className="text-[15px] font-medium">{title}</p>
        {hint && <p className="mt-1 text-[13px] text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-1.5">{row}</div>
      {children}
      {fileInput}
    </div>
  );
}
