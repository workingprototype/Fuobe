"use client";

import { AudioLines, FileVideo, ImagePlus, Library, Loader2, RotateCcw, Upload, X } from "lucide-react";
import { nanoid } from "nanoid";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { signInHref, useAskBeforeUpload, useAssets, useIsGuest, type Asset } from "@/lib/api";
import { plainErrorMessage } from "@/lib/network-error";
import { refusalShown, toastError } from "@/lib/refusals";
import { postFile, postFileWithProgress } from "@/lib/upload";
import { uploads, worthRetrying, type UploadState } from "@/lib/upload-progress";
import { useNewestEmptyBox } from "@/components/use-newest-empty-box";
import { tooBigMessage } from "@/lib/drop-boxes";
import type { MediaKind } from "@/lib/catalog/types";
import { PLACEHOLDER, slotCaption } from "@/lib/composer";
import { dropHeld, holdFile, readHeld } from "@/lib/held-files";
import { newestFirst } from "@/lib/media-order";
import { cn } from "@/lib/utils";
import { kindOfFile } from "@/lib/file-kind";
import { onAttr, TAB_PILL, TabRow } from "@/components/ui/tab-row";
import type { SketchMode, Stroke } from "./sketch-editor";

export interface SlotValue {
  /** Client-side identity for list items (references) and in-flight uploads. */
  id?: string;
  /** What the server receives: an /api/files URL (or any URL). */
  ref: string;
  preview: string;
  kind: MediaKind;
  name?: string;
  uploading?: boolean;
  /**
   * A guest's file kept in this browser until sign-up (hosted runs on; src/lib/held-files.ts), by its kept id: `ref` is a
   * stand-in until it is uploaded as the new account's own.
   */
  held?: string;
  /** Picked from the library: whether it was an upload or a result made here. */
  source?: "upload" | "generation";
  /** Drawings and masks: the strokes they were made from, so the editor reopens them (in image pixels). */
  sketch?: { mode: SketchMode; strokes: Stroke[] };
}

// HEIC, AVIF, AAC, Opus and the like are converted in this browser before they are uploaded (src/lib/av/fit-file.ts).
export const ACCEPT: Record<MediaKind, string> = {
  image: "image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,image/avif,.heic,.heif,.avif",
  video: "video/mp4,video/webm,video/quicktime",
  audio: "audio/mpeg,audio/wav,audio/x-wav,audio/ogg,audio/flac,audio/mp4,audio/webm,audio/x-m4a,audio/aac,audio/opus,audio/aiff,.m4a,.aac,.opus,.aif,.aiff,.caf",
  text: "text/plain,.txt,.srt,.vtt",
  model3d: ".glb,.gltf,model/gltf-binary",
};

/** The largest file a studio takes, as the server does (src/app/api/uploads). */
export const MAX_MB = 200;

export { kindOfFile };

/** "Image only — drop a photo here": a tile was given the wrong kind of file. */
export const wrongKindMessage = (kind: MediaKind) =>
  ({ image: "Image only — drop a photo here", video: "Video only — drop a clip here", audio: "Audio only — drop a sound file here", text: "Text only — drop a .txt or .srt file here", model3d: "3D only — drop a .glb file here" })[kind];

/** The file as it is: the server streams it (src/lib/upload.ts), and its error is the toast. */
const upload = (file: File, signal?: AbortSignal): Promise<Asset> => postFile(file, signal);

/** Over the size limit: said in a toast with what makes it fit. */
function tooBig(file: File, kind: MediaKind): boolean {
  if (file.size <= MAX_MB * 1024 * 1024) return false;
  const m = tooBigMessage(kind, MAX_MB);
  toast(m.title, { description: m.description });
  return true;
}

const FAILED = "That upload didn't finish — please try again.";

/**
 * Upload a File and stream state changes back: a local preview first (`uploading: true`), then the server ref, or null
 * on failure. Its percent, Cancel and (once failed) Try again are in `uploads` under the preview's address, for the box
 * that shows it. Pass a signal to cancel (a removed attachment): an aborted upload calls back nothing more. `keep`: a
 * failed upload keeps its preview (still `uploading`, so nothing runs with it) with Try again, instead of clearing. The
 * preview's object URL is revoked once the upload settles.
 */
export async function fileToSlot(
  file: File,
  onChange: (v: SlotValue | null) => void,
  kind?: MediaKind,
  opts: { signal?: AbortSignal; keep?: boolean } = {},
): Promise<void> {
  const k: MediaKind = kind ?? kindOfFile(file);
  if (tooBig(file, k) || opts.signal?.aborted) return;
  const preview = URL.createObjectURL(file);
  // Give the <img>/<video> a moment to switch to the server URL before the blob goes away.
  const revoke = () => setTimeout(() => URL.revokeObjectURL(preview), 1500);
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  opts.signal?.addEventListener("abort", stop, { once: true });
  const done = () => {
    opts.signal?.removeEventListener("abort", stop);
    uploads.delete(preview);
    revoke();
  };
  /** A new file in its place: this one stops, and the box waits for the new one. */
  const stopIt = () => {
    ctl.abort();
    done();
  };
  /** Cancel, or Remove on a failed one: the box is empty again. */
  const cancel = () => {
    stopIt();
    onChange(null);
  };
  uploads.set(preview, { percent: 0, cancel, stop: stopIt });
  onChange({ ref: "", preview, kind: k, name: file.name, uploading: true });
  try {
    const asset = await postFileWithProgress(file, (p) => uploads.progress(preview, p), ctl.signal);
    if (ctl.signal.aborted) {
      if (uploads.get(preview)) done();
      return;
    }
    done();
    // The server knows best what the file is: a clip uploaded into an image slot doesn't stay there.
    if (kind && asset.kind && asset.kind !== kind) {
      onChange(null);
      toast.error(wrongKindMessage(kind));
      return;
    }
    onChange({ ref: asset.url, preview: asset.url, kind: asset.kind, name: file.name });
  } catch (e) {
    if (ctl.signal.aborted || (e as Error).name === "AbortError") {
      // Stopped from outside (a removed attachment): nothing more is said. Cancel cleared it already.
      if (uploads.get(preview)) done();
      return;
    }
    // Refused with its own card ("Create a free account", "Connect your GPU"): nothing on top of it. Refused for the
    // file itself (its size, its type): the same file again would be too, so nothing is kept. Kept only where a box
    // shows it with Try again: a tool that shows the file itself gets it cleared, with the toast.
    if (!opts.keep || !uploads.shown(preview) || refusalShown(e) || !worthRetrying((e as { status?: number }).status)) {
      done();
      onChange(null);
      toastError(e, FAILED);
      return;
    }
    opts.signal?.removeEventListener("abort", stop);
    uploads.set(preview, {
      percent: 0,
      failed: plainErrorMessage(e, FAILED) ?? FAILED,
      cancel,
      stop: stopIt,
      retry: () => {
        done();
        void fileToSlot(file, onChange, kind, opts);
      },
    });
  }
}

/**
 * A guest's file kept in this browser until sign-up (hosted runs on): its tile at once, with a stand-in ref for the price
 * check, and the file kept under `id` (held-files.ts). Null, said in a toast, for a file over the size limit.
 */
export function heldSlot(file: File, id: string, kind?: MediaKind): SlotValue | null {
  const k: MediaKind = kind ?? kindOfFile(file);
  if (tooBig(file, k)) return null;
  void holdFile(id, file);
  return { id, ref: PLACEHOLDER[k], preview: URL.createObjectURL(file), kind: k, name: file.name, held: id };
}

/**
 * A guest's file kept in a list held in React state (reference photos, a look's pictures): added at the end, or in place
 * of `replace` (whose kept copy goes). Nothing changes for a file over the size limit (said in a toast).
 */
export function holdInList(file: File, setList: (update: (xs: SlotValue[]) => SlotValue[]) => void, kind?: MediaKind, replace?: SlotValue): void {
  const v = heldSlot(file, nanoid(8), kind);
  if (!v) return;
  if (replace?.held) void dropHeld(replace.held);
  setList((xs) => (replace ? xs.map((x) => (x.id === replace.id ? { ...v, id: replace.id } : x)) : [...xs, v]));
}

/** A file added to such a list: kept in this browser with `hold` (a guest, hosted runs on), else uploaded. */
export function fileToListOrHold(file: File, setList: (update: (xs: SlotValue[]) => SlotValue[]) => void, kind: MediaKind | undefined, hold: boolean): void {
  if (hold) holdInList(file, setList, kind);
  else fileToList(file, setList, kind);
}

/**
 * Upload a guest's kept file now that it has an account: the value as the server keeps it, or null when the file is gone
 * or the upload was refused (said in a toast). The kept copy is dropped once it is uploaded.
 */
export async function uploadHeld(v: SlotValue): Promise<SlotValue | null> {
  const file = v.held ? await readHeld(v.held) : null;
  if (!file) {
    toast(`Add ${v.name ? `“${v.name}”` : "your file"} again: it wasn't kept through sign-up.`);
    return null;
  }
  try {
    const asset = await upload(file);
    if (asset.kind && asset.kind !== v.kind) {
      toast.error(wrongKindMessage(v.kind));
      return null;
    }
    void dropHeld(v.held!);
    return { ...(v.sketch && { sketch: v.sketch }), ...(v.id && { id: v.id }), ref: asset.url, preview: asset.url, kind: asset.kind ?? v.kind, name: v.name };
  } catch (e) {
    toastError(e, "That upload didn't finish — please try again.");
    return null;
  }
}

/**
 * Upload into a list kept in React state (reference photos, a storyboard's looks): appended once
 * with its preview, then replaced by id when the upload finishes, or dropped if it fails. A file
 * removed from the list while it uploads stays removed.
 */
export function fileToList(file: File, setList: (update: (xs: SlotValue[]) => SlotValue[]) => void, kind?: MediaKind): void {
  const id = nanoid(8);
  let placed = false;
  void fileToSlot(
    file,
    (v) => {
      const first = !placed;
      placed = true;
      setList((xs) => {
        if (first) return v ? [...xs, { ...v, id }] : xs;
        if (!xs.some((x) => x.id === id)) return xs;
        return v ? xs.map((x) => (x.id === id ? { ...v, id } : x)) : xs.filter((x) => x.id !== id);
      });
    },
    kind,
  );
}

function KindIcon({ kind, className }: { kind: MediaKind; className?: string }) {
  if (kind === "video") return <FileVideo className={className} />;
  if (kind === "audio") return <AudioLines className={className} />;
  return <ImagePlus className={className} />;
}

export function SlotPreview({ value, className }: { value: Pick<SlotValue, "kind" | "preview" | "name">; className?: string }) {
  if (value.kind === "video")
    return <video src={value.preview} muted playsInline loop autoPlay className={cn("size-full object-cover", className)} />;
  if (value.kind === "audio")
    return (
      <div className={cn("grid size-full place-items-center bg-brand-faint text-brand-text", className)}>
        <AudioLines className="size-5" />
      </div>
    );
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={value.preview} alt={value.name ?? ""} className={cn("size-full object-cover", className)} />;
}

/** A filled tile's file, larger: the picture or clip whole on the viewer's dark ground, or the sound with its player. */
export function SlotLightbox({
  value,
  label,
  open,
  onOpenChange,
  back,
}: {
  value: SlotValue;
  label: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Where the focus goes once it closes (the tile that opened it). */
  back?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(94vw,960px)] max-w-none gap-0 overflow-hidden bg-media p-0 text-white sm:max-w-none [&_[data-slot=dialog-close]]:text-white [&_[data-slot=dialog-close]]:hover:bg-white/15 [&_[data-slot=dialog-close]]:hover:text-white" aria-describedby={undefined}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          back?.current?.focus();
        }}
      >
        <DialogTitle className="truncate px-4 pt-3 pr-12 pb-2 text-[14px] font-medium text-white">{value.name ? `${label} · ${value.name}` : label}</DialogTitle>
        <div className="grid min-h-40 place-items-center px-2 pb-2">
          {value.kind === "video" ? (
            <video src={value.preview} controls autoPlay muted playsInline loop className="max-h-[78svh] w-auto max-w-full rounded-lg object-contain" />
          ) : value.kind === "audio" ? (
            <audio src={value.preview} controls className="my-8 w-full max-w-md" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={value.preview} alt={value.name ?? label} className="max-h-[78svh] w-auto max-w-full rounded-lg object-contain" />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The upload behind a box's value (its preview's address): its percent, Cancel and Try again; undefined for none. */
export function useUploadState(value: Pick<SlotValue, "preview" | "uploading"> | null | undefined): UploadState | undefined {
  const key = value?.uploading ? value.preview : undefined;
  // Shown here: a failure waits in this box with Try again (fileToSlot's `keep`).
  useEffect(() => (key ? uploads.show(key) : undefined), [key]);
  return useSyncExternalStore(
    uploads.subscribe,
    () => uploads.get(key),
    () => undefined,
  );
}

/**
 * Grid of your uploads and results of one kind (or several). A guest's is empty, and says how to fill it; an account's
 * empty one offers `onUpload` (the box's own file chooser) right there.
 */
export function LibraryGrid({ kinds, onPick, onUpload }: { kinds: MediaKind[]; onPick: (v: SlotValue) => void; onUpload?: () => void }) {
  const [kind, setKind] = useState<MediaKind>(kinds[0] ?? "image");
  const assets = useAssets(undefined, kind);
  // Newest first: what was just made or uploaded is usually what goes in next.
  const items = useMemo(() => newestFirst(assets.data ?? []), [assets.data]);
  const guest = useIsGuest();
  const here = usePathname();
  return (
    <div className="space-y-2">
      {kinds.length > 1 && (
        <TabRow role="tablist" aria-label="Kind" fade={false} className="w-fit">
          {kinds.map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={k === kind}
              onClick={() => setKind(k)}
              className={cn(TAB_PILL, "capitalize")}
              {...onAttr(k === kind)}
            >
              {k === "image" ? "Images" : k === "video" ? "Videos" : k === "audio" ? "Audio" : k}
            </button>
          ))}
        </TabRow>
      )}
      {assets.isLoading ? (
        <div className="grid h-40 place-items-center">
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        </div>
      ) : items.length ? (
        <div className="grid auto-rows-max max-h-72 grid-cols-4 gap-1.5 overflow-y-auto">
          {items.map((a, i) => (
            <button
              key={a.id}
              className="relative aspect-square overflow-hidden rounded-md bg-muted ring-primary transition outline-none hover:ring-2 focus-visible:ring-2"
              aria-label={`${a.name ?? `${a.kind} from your library`}${i === 0 ? " (latest)" : ""}`}
              onClick={() => onPick({ ref: a.url, preview: a.url, kind: a.kind, name: a.name ?? undefined, source: a.source })}
            >
              <SlotPreview value={{ preview: a.url, kind: a.kind }} />
              {i === 0 && (
                <span aria-hidden className="pointer-events-none absolute top-1 left-1 rounded-[4px] bg-highlight px-1 text-[10px] leading-4 font-semibold text-highlight-foreground">
                  Latest
                </span>
              )}
            </button>
          ))}
        </div>
      ) : guest ? (
        <p className="px-1 py-6 text-center text-sm text-muted-foreground">
          <Link href={signInHref("signup", here)} className="text-brand-text underline underline-offset-2">
            Sign up free
          </Link>{" "}
          to keep your uploads and results here.
        </p>
      ) : (
        <div className="flex flex-col items-center gap-2 px-1 py-6 text-center">
          <p className="text-sm text-muted-foreground">Nothing here yet. Uploads and results show up here.</p>
          {onUpload && (
            <button
              type="button"
              onClick={onUpload}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors hover:bg-muted pointer-coarse:h-11"
            >
              <Upload className="size-3.5" /> Upload
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function LibraryPicker({ kind, onPick, onUpload }: { kind: MediaKind; onPick: (v: SlotValue) => void; onUpload: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          // With no hover (touch), it shows all the time, and its tap area reaches 44 px.
          className="absolute -right-1.5 -bottom-1.5 grid size-5 place-items-center rounded-full border bg-background text-muted-foreground opacity-0 shadow-soft transition-opacity group-hover/slot:opacity-100 after:absolute after:-inset-1.5 hover:text-foreground focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-coarse:after:-inset-3 [@media(hover:none)]:opacity-100"
          aria-label="Choose from library"
          onClick={(e) => e.stopPropagation()}
        >
          <Library className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-2" align="start" collisionPadding={12}>
        <p className="px-1 pb-2 text-[13px] font-medium">From your library</p>
        {open && (
          <LibraryGrid
            kinds={[kind]}
            onPick={(v) => {
              onPick(v);
              setOpen(false);
            }}
            onUpload={() => {
              setOpen(false);
              onUpload();
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A compact attachment tile: empty (dashed, click/drop to upload) or filled (thumbnail + remove). Someone whose upload
 * would be refused (a guest, an account with neither its own GPU nor its own key) is asked first instead of getting the
 * file chooser, unless the tile keeps the file in the browser (`local`).
 */
export function MediaSlot({
  label,
  kind,
  value,
  onChange,
  required,
  size = "md",
  onFile,
  local,
  slotKey,
  caption,
  accept,
  takes,
}: {
  label: string;
  kind: MediaKind;
  value: SlotValue | null;
  onChange: (v: SlotValue | null) => void;
  required?: boolean;
  size?: "md" | "lg";
  /** Take over file handling (e.g. to append to a list with a stable id). */
  onFile?: (f: File) => void;
  /** `onFile` keeps the file in this browser and uploads nothing (Color grading): anyone may pick one. */
  local?: boolean;
  /** Marks the tile so the composer can point at it ("Add a start frame"). */
  slotKey?: string;
  /** Filled, keep the slot's role on the thumbnail ("Target", "Face"), so two photos can be told apart. */
  caption?: boolean;
  /** The file picker's types, when the tile takes more than its kind (a song tool's slot takes a video's sound). */
  accept?: string;
  /** The files the tile takes, when more than its kind (with `onFile`, which turns them into its kind). */
  takes?: (f: File) => boolean;
}) {
  const handleFile = (f: File) => {
    // A tile takes its own kind only (a clip dropped on the Image tile would land as a video there).
    if (!(takes ? takes(f) : kindOfFile(f) === kind)) return void toast(wrongKindMessage(kind));
    if (onFile) return onFile(f);
    // A new file in place of one still on its way: that upload stops.
    up?.stop?.();
    void fileToSlot(f, onChange, kind, { keep: true });
  };
  const askFirst = useAskBeforeUpload();
  /** True when the upload would be refused and its card opened instead. */
  const refused = () => !local && askFirst();
  const choose = () => refused() || input.current?.click();
  const slotEl = useRef<HTMLDivElement>(null);
  // A file pasted on the page, or dropped outside every box, fills the newest empty tile that takes it.
  useNewestEmptyBox({
    empty: !value,
    kinds: [kind],
    accepts: (f) => (takes ? takes(f) : kindOfFile(f) === kind),
    take: (files) => {
      if (files[0] && !refused()) handleFile(files[0]);
    },
    el: slotEl,
  });
  const up = useUploadState(value);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [viewing, setViewing] = useState(false);
  const viewButton = useRef<HTMLButtonElement>(null);
  const dim = size === "lg" ? "size-20" : "size-14";

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            ref={slotEl}
            data-slot-key={slotKey}
            className={cn("group/slot relative shrink-0 rounded-xl", dim)}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f && !refused()) handleFile(f);
            }}
          >
            {value ? (
              <div className="size-full overflow-hidden rounded-xl border bg-muted">
                {/* A tap shows it larger (Esc or Close goes back to the tile). */}
                <button ref={viewButton} type="button" onClick={() => setViewing(true)} aria-label={`View ${label}${value.name ? `: ${value.name}` : ""}`} className="block size-full cursor-zoom-in rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <SlotPreview value={value} />
                </button>
                {caption && (
                  <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 truncate rounded-b-xl bg-black/50 px-1 py-px text-center text-[10px] leading-tight font-medium text-white">
                    {slotCaption(label)}
                  </span>
                )}
                {value.uploading &&
                  (up?.failed ? (
                    <button
                      type="button"
                      onClick={up.retry}
                      title={up.failed}
                      aria-label={`Try again: ${label}`}
                      className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 rounded-xl bg-background/80 text-[10px] leading-tight font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <RotateCcw className="size-3.5" />
                      Try again
                    </button>
                  ) : (
                    <div className="absolute inset-0 grid place-items-center rounded-xl bg-background/60" role="status" aria-label={up ? `Uploading, ${up.percent}%` : "Uploading"}>
                      {up ? <span className="text-[11px] font-semibold tabular-nums">{up.percent}%</span> : <Loader2 className="size-4 animate-spin" />}
                    </div>
                  ))}
                <button
                  onClick={() => (up ? up.cancel() : onChange(null))}
                  className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-foreground text-background shadow-soft after:absolute after:-inset-1.5 pointer-coarse:after:-inset-3"
                  aria-label={up && !up.failed ? `Cancel the upload: ${label}` : `Remove ${label}`}
                >
                  <X className="size-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={choose}
                aria-label={`${label}${required ? " (required)" : ""}: upload`}
                className={cn(
                  "flex size-full flex-col items-center justify-center gap-0.5 rounded-xl border border-dashed border-border-strong text-muted-foreground transition-colors hover:border-primary hover:bg-brand-faint hover:text-brand-text",
                  over && "border-primary bg-brand-faint text-brand-text",
                )}
              >
                {over ? <Upload className="size-4" /> : <KindIcon kind={kind} className="size-4" />}
                <span className="line-clamp-2 max-w-full px-1 text-center text-[10px] leading-[1.1] font-medium">{label}</span>
              </button>
            )}
            {!value && <LibraryPicker kind={kind} onPick={onChange} onUpload={choose} />}
            <input
              ref={input}
              type="file"
              accept={accept ?? ACCEPT[kind]}
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
                e.target.value = "";
              }}
            />
          </div>
        </TooltipTrigger>
        <TooltipContent>
          {label}
          {required ? " (required)" : " (optional)"} — click, drop or paste
        </TooltipContent>
      </Tooltip>
      {/* Beside the tooltip's trigger, not in it: events in the portalled dialog would reach the trigger (its tooltip
          would open over the dialog and take the first Escape), and a file dropped on it would land in the slot. */}
      {value && <SlotLightbox value={value} label={label} open={viewing} onOpenChange={setViewing} back={viewButton} />}
    </>
  );
}
