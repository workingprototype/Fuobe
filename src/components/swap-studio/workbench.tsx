"use client";

import { ArrowLeft, ArrowRight, Download, Film, ImagePlus, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Panel, ToolShell } from "@/components/av/tool-shell";
import { setAddressParams } from "@/components/av/remember-input";
import { useStorageClaimed } from "@/components/storage-claim";
import { tabKeys } from "@/components/shorts/ui";
import { EngineSwitch } from "@/components/studio/engine-switch";
import { uploadFile, useAskBeforeUpload } from "@/lib/api";
import { limitMb, useClipLimit } from "@/lib/clip-limit";
import { readKept, saveKept } from "@/lib/kept-draft";
import { postFileWithProgress } from "@/lib/upload";
import { uploads } from "@/lib/upload-progress";
import {
  clipExtension,
  clipNeedsPreview,
  clipProblem,
  cutDraftFor,
  jobState,
  keptCutDrafts,
  MODE_LABELS,
  nextStage,
  pageClip,
  secondsLabel,
  SWAP_STAGES,
  SWAP_STUDIO,
  swapPlace,
  swapPlaceParams,
  withCutDraft,
  type CutDraft,
  type GenSummary,
  type StudioEstimate,
  type SwapClip,
  type SwapProject,
  type SwapShot,
  type SwapStage,
} from "@/lib/catalog/swap-studio";
import { cn } from "@/lib/utils";
import { onAttr, reducedMotion, TAB_PILL, TabRow } from "@/components/ui/tab-row";
import { toastError } from "@/lib/refusals";
import { decisionsHref, useAddClip, usePrepareClip, useSwapEdit, useSwapEstimate, useSwapProject, useWithPendingEdits, type EditInput } from "./hooks";
import { GenChip, JobError, Note, SavedText, usePriceText } from "./parts";
import { AnchorsStage } from "./stage-anchors";
import { AssembleStage, ReviewStage } from "./stage-review";
import { SegmentsStage } from "./stage-segments";
import { ShotsStage } from "./stage-shots";
import { WhoStage } from "./stage-who";
import { WordsStage } from "./stage-words";

/** What every stage gets: the project, the clip and shot it works on, the jobs' states and prices, and the edit call. */
export interface StageProps {
  id: string;
  project: SwapProject;
  clip: SwapClip;
  gens: Record<string, GenSummary>;
  estimate: StudioEstimate | undefined;
  shot: SwapShot | null;
  setShot: (id: string) => void;
  edit: (e: EditInput) => Promise<SwapProject | undefined>;
  /** The clip as the page plays it (your GPU's 24 fps copy, or the cloud's browser copy, once it's made). */
  src: string;
  /** Opens another stage, with the focus on its tab. */
  goStage: (stage: SwapStage) => void;
}

/** What the browser reads of a clip before the server does (a format it can't play just has none of it). */
function browserFacts(file: File): Promise<{ duration?: number; width?: number; height?: number }> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (x: { duration?: number; width?: number; height?: number }) => {
      URL.revokeObjectURL(url);
      resolve(x);
    };
    v.preload = "metadata";
    v.onloadedmetadata = () => done({ duration: Number.isFinite(v.duration) ? v.duration : undefined, width: v.videoWidth || undefined, height: v.videoHeight || undefined });
    v.onerror = () => done({});
    setTimeout(() => done({}), 6000);
    v.src = url;
  });
}

const carriesFiles = (dt: DataTransfer | null) => !!dt && [...dt.types].includes("Files");

/**
 * Where adding a clip lives on the page: the file input, the Clips panel's Add clip, and the one in the middle while
 * there are no clips (Cancel and a removal put the focus back there).
 */
interface ClipUploadRefs {
  input: React.RefObject<HTMLInputElement | null>;
  addButton: React.RefObject<HTMLButtonElement | null>;
  emptyButton: React.RefObject<HTMLButtonElement | null>;
}

/** Adding a clip: the file picker, a dropped file, the upload's progress and its Cancel. */
interface ClipUpload {
  /** The upload under way (`sending` until the server has the file, then it is added to the project). */
  state: { name: string; progress: number; sending: boolean } | null;
  /** Opens the file picker (or first asks whoever the upload would refuse). */
  choose: () => void;
  /** A dropped file (asking first, as choose does). */
  take: (file: File) => void;
  /** The file picker's file. */
  picked: (file: File) => void;
  cancel: () => void;
}

/**
 * One clip upload at a time, as the file itself (the server reads its header when it's added). While it is sent the
 * page asks before it closes (lib/upload-progress `uploads`), and Cancel stops it.
 */
function useClipUpload(id: string, maxBytes: number, { input, addButton, emptyButton }: ClipUploadRefs, onAdded: (clipId: string) => void): ClipUpload {
  const add = useAddClip(id);
  const [state, setState] = useState<ClipUpload["state"]>(null);
  const running = useRef<{ ctl: AbortController; key: string } | null>(null);
  // Whoever the upload would refuse is asked first (a guest signs up, an account without a GPU or key connects one).
  const askFirst = useAskBeforeUpload();

  const pick = async (file: File) => {
    const tooBig = file.size > maxBytes ? `Keep clips under ${limitMb(maxBytes)} MB` : null;
    const problem = !clipExtension(file.name) ? "Add an MP4, MOV, MKV, WebM or AVI clip" : (tooBig ?? clipProblem({ bytes: file.size }));
    if (problem) return toast.error(problem);
    const facts = await browserFacts(file);
    const long = clipProblem({ duration: facts.duration });
    if (long) return toast.error(long);
    // A clip this browser can't play (AVI, or a codec it lacks): the cloud makes a copy the page can play.
    const playable = facts.duration !== undefined && facts.width !== undefined;
    const ctl = new AbortController();
    const key = `swap-clip:${file.name}:${Date.now()}`;
    running.current = { ctl, key };
    const mine = () => running.current?.key === key;
    uploads.set(key, { percent: 0, cancel: () => ctl.abort() });
    setState({ name: file.name, progress: 0, sending: true });
    try {
      const up = await postFileWithProgress(
        file,
        (p) => {
          uploads.progress(key, p);
          if (mine()) setState({ name: file.name, progress: p, sending: true });
        },
        ctl.signal,
      );
      uploads.delete(key);
      if (ctl.signal.aborted) return;
      if (mine()) setState({ name: file.name, progress: 1, sending: false });
      const p = await add.mutateAsync({ url: up.url, name: file.name, bytes: file.size, playable, ...facts });
      onAdded(p.clips.at(-1)!.id);
    } catch (e) {
      if (!ctl.signal.aborted && (e as Error).name !== "AbortError") toastError(e);
    } finally {
      uploads.delete(key);
      if (mine()) {
        running.current = null;
        setState(null);
      }
    }
  };

  return {
    state,
    choose: () => {
      if (!askFirst()) input.current?.click();
    },
    take: (file) => {
      if (!askFirst()) void pick(file);
    },
    picked: (file) => void pick(file),
    cancel: () => {
      const r = running.current;
      if (!r) return;
      r.ctl.abort();
      uploads.delete(r.key);
      running.current = null;
      setState(null);
      requestAnimationFrame(() => (emptyButton.current ?? addButton.current)?.focus());
    },
  };
}

/**
 * Shots' unsaved changes kept in this tab, per person (lib/kept-draft.ts), and read back once the page knows who is
 * here. Only a real change is written, so effects that run twice never write the empty start over a kept one.
 */
function useKeptCutDrafts(id: string, drafts: Record<string, CutDraft>, restore: (d: Record<string, CutDraft>) => void) {
  const key = `fuobe:kept:swap-cuts:${id}`;
  const claimed = useStorageClaimed();
  const json = JSON.stringify(drafts);
  const written = useRef(json);
  const read = useRef(false);
  const latest = useRef(restore);
  useEffect(() => {
    latest.current = restore;
  });
  useEffect(() => {
    if (read.current || !claimed) return;
    read.current = true;
    const kept = readKept(key, keptCutDrafts);
    if (!kept) return;
    written.current = JSON.stringify(kept);
    latest.current(kept);
  }, [key, claimed]);
  useEffect(() => {
    if (!read.current || json === written.current) return;
    written.current = json;
    saveKept(key, json === "{}" ? null : JSON.parse(json));
  }, [key, json]);
}

export function SwapWorkbench({ id }: { id: string }) {
  const q = useSwapProject(id);
  const v = q.data;
  const project = useWithPendingEdits(id, v?.project);
  const estimate = useSwapEstimate(id, project?.revision, project?.engine).data;
  const editMutation = useSwapEdit(id);
  const [clipId, setClipId] = useState<string | null>(null);
  const [stage, setStage] = useState<SwapStage>("shots");
  const [shotId, setShotId] = useState<string | null>(null);
  const [placed, setPlaced] = useState(false);
  // Shots' changes not saved yet, by clip: they stay through other stages and clips, and a reload of this tab.
  const [cutDrafts, setCutDrafts] = useState<Record<string, CutDraft>>({});
  useKeptCutDrafts(id, cutDrafts, setCutDrafts);
  const tabsId = useId();
  // The clip size this viewer may upload: an account's is smaller than the studio's own (src/lib/clip-limit.ts).
  const clipMax = useClipLimit(SWAP_STUDIO.maxBytes);
  const uploadInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const emptyButton = useRef<HTMLButtonElement>(null);
  const upload = useClipUpload(id, clipMax, { input: uploadInput, addButton, emptyButton }, (c) => {
    setClipId(c);
    setShotId(null);
  });

  const clip = project?.clips.find((c) => c.id === clipId) ?? project?.clips[0] ?? null;
  const shot = clip?.shots.find((s) => s.id === shotId) ?? clip?.shots.find((s) => s.mode === "generate") ?? clip?.shots[0] ?? null;
  const loaded = !!project;

  // The stage, clip and shot of the page address (a reload, Back, a link), once the project is in.
  useEffect(() => {
    if (!project || placed) return;
    const search = window.location.search;
    const at = swapPlace(search, project);
    /* eslint-disable react-hooks/set-state-in-effect -- read once after hydration (no Suspense boundary needed) */
    if (at.clipId && new URLSearchParams(search).get("clip") === at.clipId) setClipId(at.clipId);
    setStage(at.stage);
    setShotId(at.shotId);
    setPlaced(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [project, placed]);

  // ...and kept there as it changes (in place: Back still leaves the project).
  const placeClip = clipId && clip?.id === clipId ? clipId : null;
  const placeShot = shotId && shot?.id === shotId ? shotId : null;
  useEffect(() => {
    if (placed && loaded) setAddressParams(swapPlaceParams({ clipId: placeClip, stage, shotId: placeShot }));
  }, [placed, loaded, placeClip, stage, placeShot]);

  const goStage = useCallback(
    (to: SwapStage) => {
      setStage(to);
      const tab = document.getElementById(`${tabsId}-${to}`);
      if (!tab) return;
      tab.focus({ preventScroll: true });
      tab.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
    },
    [tabsId],
  );

  const edit = async (e: EditInput) => {
    try {
      return await editMutation.mutateAsync(e);
    } catch (err) {
      toastError(err);
      return undefined;
    }
  };

  if (q.error) {
    return (
      <ToolShell title="Character Swap Studio" engineSwitch={false}>
        <div className="mx-auto max-w-md pt-16 text-center">
          <h2 className="font-heading text-[28px]">Project not found</h2>
          <p className="mt-2 text-[14px] text-muted-foreground">{(q.error as Error).message}</p>
          <Button asChild className="mt-6 rounded-full">
            <Link href="/character-swap">All projects</Link>
          </Button>
        </div>
      </ToolShell>
    );
  }
  if (!v || !project) {
    return (
      <ToolShell title="Character Swap Studio" engineSwitch={false} wide>
        <div className="mt-4 grid gap-4 lg:grid-cols-[300px_1fr]">
          <Skeleton className="h-80 rounded-2xl" />
          <Skeleton className="h-[480px] rounded-2xl" />
        </div>
      </ToolShell>
    );
  }

  const src = clip ? pageClip(project.engine, clip) : "";
  const props: StageProps | null = clip ? { id, project, clip, gens: v.gens, estimate, shot, setShot: setShotId, edit, src, goStage } : null;
  const clipMb = limitMb(clipMax);
  const cutDraft = clip ? cutDraftFor(cutDrafts, clip) : null;
  const next = nextStage(stage);

  return (
    <ToolShell
      title={project.name}
      engineSwitch={false}
      wide
      header={
        <>
          <Button asChild variant="ghost" size="sm" className="hidden rounded-full sm:inline-flex">
            <a href={decisionsHref(id)} download>
              <Download className="size-4" /> Export decisions
            </a>
          </Button>
          <EngineSwitch value={project.engine} onChange={(engine) => engine !== project.engine && void edit({ type: "engine", engine })} />
        </>
      }
    >
      <Link href="/character-swap" className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> All projects
      </Link>
      <div className="mt-3 grid min-w-0 gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <ProjectPanel project={project} estimate={estimate} edit={edit} />
          <CharacterPanel project={project} edit={edit} />
          <ClipsPanel project={project} gens={v.gens} upload={upload} inputRef={uploadInput} addRef={addButton} emptyRef={emptyButton} selected={clip?.id ?? null} onSelect={(c) => {
              setClipId(c);
              setShotId(null);
            }} edit={edit} />
        </div>

        <div className="min-w-0">
          {!clip || !props ? (
            <EmptyClips upload={upload} addRef={emptyButton} note={`MP4, MOV, MKV, WebM or AVI, up to 149.66 s and ${clipMb} MB. ${project.engine === "open" ? "Your GPU works on a 24 fps copy, made as soon as it's added." : "The cloud reads it as filmed."}`} />
          ) : (
            <section aria-label={`Clip ${clip.name}`} className="min-w-0 space-y-3">
              <ClipHeader {...props} />
              <TabRow role="tablist" aria-label="Stages" onKeyDown={tabKeys} follow>
                {SWAP_STAGES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    id={`${tabsId}-${s.id}`}
                    aria-selected={stage === s.id}
                    aria-controls={`${tabsId}-panel`}
                    tabIndex={stage === s.id ? 0 : -1}
                    onClick={() => setStage(s.id)}
                    className={TAB_PILL}
                    {...onAttr(stage === s.id)}
                  >
                    {s.label}
                    {s.id === "shots" && cutDraft && (
                      <>
                        <span aria-hidden className="ml-1.5 inline-block size-1.5 shrink-0 rounded-full bg-warning align-middle" />
                        <span className="sr-only">, unsaved</span>
                      </>
                    )}
                  </button>
                ))}
              </TabRow>
              {stage !== "shots" && stage !== "words" && stage !== "assemble" && <ShotStrip clip={clip} shot={shot} onPick={setShotId} gens={v.gens} />}
              <div role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${stage}`} className="min-w-0">
                {stage === "shots" && (
                  <ShotsStage
                    key={clip.id}
                    {...props}
                    draft={cutDraft}
                    setDraft={(change) => setCutDrafts((d) => withCutDraft(d, clip, typeof change === "function" ? change(cutDraftFor(d, clip)) : change))}
                  />
                )}
                {stage === "words" && <WordsStage {...props} />}
                {stage === "who" && <WhoStage key={`${clip.id}-${shot?.id}`} {...props} />}
                {stage === "anchors" && <AnchorsStage {...props} />}
                {stage === "segments" && <SegmentsStage key={`${clip.id}-${shot?.id}`} {...props} />}
                {stage === "review" && <ReviewStage {...props} />}
                {stage === "assemble" && <AssembleStage {...props} />}
              </div>
              {next && (stage !== "shots" || (clip.cutsReviewed && !cutDraft)) && (
                <div className="flex justify-end pt-1">
                  <Button variant="outline" size="sm" className="rounded-full" onClick={() => goStage(next.id)}>
                    Next: {next.label} <ArrowRight className="size-3.5" />
                  </Button>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </ToolShell>
  );
}

function ProjectPanel({ project, estimate, edit }: { project: SwapProject; estimate: StudioEstimate | undefined; edit: StageProps["edit"] }) {
  const priceText = usePriceText();
  const nameId = useId();
  return (
    <Panel title="Project">
      <label htmlFor={nameId} className="sr-only">
        Project name
      </label>
      <input
        id={nameId}
        key={project.name}
        defaultValue={project.name}
        maxLength={SWAP_STUDIO.maxNameChars}
        onBlur={(e) => e.currentTarget.value.trim() && e.currentTarget.value !== project.name && void edit({ type: "rename", name: e.currentTarget.value })}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="h-9 w-full rounded-md border bg-background px-2.5 text-[14px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <dl className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
        <div className="rounded-lg bg-muted px-2.5 py-2">
          <dt className="text-muted-foreground">Every shot&apos;s queue</dt>
          <dd className="mt-0.5 font-medium">
            {estimate ? `${estimate.project.segments} segment${estimate.project.segments === 1 ? "" : "s"}` : "…"}
            <span className="block font-mono text-[12px]">{priceText(estimate?.project.costUsd, { demo: estimate?.demo, engine: project.engine })}</span>
          </dd>
        </div>
        <div className="rounded-lg bg-muted px-2.5 py-2">
          <dt className="text-muted-foreground">Engine</dt>
          <dd className="mt-0.5 font-medium">{project.engine === "open" ? "Your GPU (ComfyUI)" : "Cloud (fal)"}</dd>
        </div>
      </dl>
      {estimate?.demo && <Note className="mt-2">Placeholder results: nothing is paid for and the takes are sample clips. Connect {project.engine === "open" ? "ComfyUI" : "fal"} in Settings to run it for real.</Note>}
      <Button asChild variant="outline" size="sm" className="mt-3 w-full rounded-full sm:hidden">
        <a href={decisionsHref(project.id)} download>
          <Download className="size-4" /> Export decisions
        </a>
      </Button>
    </Panel>
  );
}

function CharacterPanel({ project, edit }: { project: SwapProject; edit: StageProps["edit"] }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (file: File) => {
    if (!file.type.startsWith("image/")) return toast.error("Pick an image of your character");
    setBusy(true);
    try {
      const a = await uploadFile(file);
      await edit({ type: "character", image: a.url });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Your character">
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="relative grid size-24 shrink-0 place-items-center overflow-hidden rounded-xl border border-dashed bg-muted text-muted-foreground hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={project.character.image ? "Replace the character picture" : "Add a picture of your character"}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {project.character.image ? <img src={project.character.image} alt="" className="size-full object-cover" /> : <ImagePlus className="size-6" aria-hidden />}
          {busy && (
            <span className="absolute inset-0 grid place-items-center bg-background/70">
              <Loader2 className="size-5 animate-spin" />
            </span>
          )}
        </button>
        <p className="min-w-0 text-[12px] leading-snug text-pretty text-muted-foreground">
          One clear picture of who comes in (<span className="font-medium text-foreground">Picture 1</span>). A new picture un-approves the scene anchors made with the old one.
        </p>
      </div>
      <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
      <div className="mt-3">
        <SavedText
          label="Description"
          value={project.character.description}
          max={SWAP_STUDIO.maxDescriptionChars}
          placeholder="a woman in her thirties, short black hair, yellow raincoat"
          onSave={(description) => void edit({ type: "character", description })}
          hint="in every prompt"
        />
      </div>
    </Panel>
  );
}

/** The clip on its way: its name, how far it has gone, and Cancel while it is sent. */
function UploadRow({ upload, className }: { upload: ClipUpload; className?: string }) {
  const s = upload.state;
  if (!s) return null;
  const percent = Math.round(s.progress * 100);
  return (
    <div className={cn("rounded-lg bg-muted px-2.5 py-2 text-left text-[12px]", className)}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
        {s.sending ? (
          <Button size="sm" variant="ghost" className="-my-1 h-7 shrink-0 rounded-full px-2.5 text-[12px]" onClick={upload.cancel} aria-label={`Cancel the upload of ${s.name}`}>
            Cancel
          </Button>
        ) : (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Adding the clip" />
        )}
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-background" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${s.name}`}>
        <div className="h-full origin-left bg-primary transition-transform duration-(--motion-slow) ease-standard" style={{ transform: `scaleX(${percent / 100})` }} />
      </div>
    </div>
  );
}

/** The middle of a project with no clips: Add clip, or drop one here. */
function EmptyClips({ upload, addRef, note }: { upload: ClipUpload; addRef: React.RefObject<HTMLButtonElement | null>; note: string }) {
  const [over, setOver] = useState(false);
  const busy = !!upload.state;
  return (
    <Panel>
      <div
        onDragOver={(e) => {
          if (!carriesFiles(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = busy ? "none" : "copy";
          if (!busy) setOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(e) => {
          if (!carriesFiles(e.dataTransfer)) return;
          // Taken here: the page's own drop handling leaves it alone.
          e.preventDefault();
          setOver(false);
          const file = e.dataTransfer.files?.[0];
          if (file && !busy) upload.take(file);
        }}
        className={cn("flex flex-col items-center gap-2 rounded-xl px-3 py-12 text-center transition-colors", over && "bg-brand-faint ring-2 ring-primary")}
      >
        <Film className="size-8 text-muted-foreground" aria-hidden />
        <p className="text-[14px] font-medium">Add a clip to start</p>
        <p className="max-w-sm text-[12px] text-muted-foreground">{note}</p>
        {busy ? (
          <UploadRow upload={upload} className="mt-2 w-full max-w-sm" />
        ) : (
          <>
            <Button ref={addRef} size="sm" className="mt-2 rounded-full" onClick={upload.choose}>
              <Plus className="size-3.5" /> Add clip
            </Button>
            <p className="hidden text-[12px] text-muted-foreground pointer-fine:block">or drop it here</p>
          </>
        )}
      </div>
    </Panel>
  );
}

function ClipsPanel({
  project,
  gens,
  upload,
  inputRef,
  addRef,
  emptyRef,
  selected,
  onSelect,
  edit,
}: {
  project: SwapProject;
  gens: Record<string, GenSummary>;
  upload: ClipUpload;
  inputRef: ClipUploadRefs["input"];
  addRef: ClipUploadRefs["addButton"];
  emptyRef: ClipUploadRefs["emptyButton"];
  selected: string | null;
  onSelect: (id: string) => void;
  edit: StageProps["edit"];
}) {
  const [remove, setRemove] = useState<SwapClip | null>(null);
  const list = useRef<HTMLUListElement>(null);
  // After a removal the focus goes to the clip after it (or before it), else to Add clip, once the list has changed.
  const refocus = useRef<{ gone: string; to: string | null } | null>(null);
  useEffect(() => {
    const r = refocus.current;
    if (!r || project.clips.some((c) => c.id === r.gone)) return;
    refocus.current = null;
    const el = r.to ? list.current?.querySelector<HTMLElement>(`[data-clip="${CSS.escape(r.to)}"]`) : null;
    (el ?? emptyRef.current ?? addRef.current)?.focus();
  }, [project.clips, emptyRef, addRef]);

  const removeClip = async (c: SwapClip) => {
    const i = project.clips.findIndex((x) => x.id === c.id);
    refocus.current = { gone: c.id, to: (project.clips[i + 1] ?? project.clips[i - 1])?.id ?? null };
    if (!(await edit({ type: "remove-clip", clipId: c.id }))) refocus.current = null;
  };

  return (
    <Panel
      title={`Clips · ${project.clips.length}`}
      aside={
        <Button ref={addRef} size="sm" variant="outline" className="h-7 rounded-full px-2.5 text-[12px]" onClick={upload.choose} disabled={!!upload.state || project.clips.length >= SWAP_STUDIO.maxClips}>
          <Plus className="size-3.5" /> Add clip
        </Button>
      }
    >
      <input
        ref={inputRef}
        type="file"
        accept={SWAP_STUDIO.accept}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) upload.picked(file);
        }}
      />
      {project.clips.length > 0 && <UploadRow upload={upload} className="mb-2" />}
      {!project.clips.length ? (
        !upload.state && <p className="text-[12px] text-muted-foreground">No clips yet.</p>
      ) : (
        <ul ref={list} className="space-y-1.5">
          {project.clips.map((c) => {
            const norm = project.engine === "open" && !c.normalized?.url ? jobState(c.normalized?.genId, undefined, gens) : null;
            const copy = project.engine === "cloud" && clipNeedsPreview("cloud", c) && !c.preview?.url ? jobState(c.preview?.genId, undefined, gens) : null;
            return (
              <li key={c.id} className="flex min-w-0 items-center gap-1">
                <button
                  type="button"
                  data-clip={c.id}
                  onClick={() => onSelect(c.id)}
                  aria-current={selected === c.id ? "true" : undefined}
                  className={cn(
                    "flex min-w-0 flex-1 flex-col rounded-lg px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected === c.id ? "bg-brand-faint" : "hover:bg-muted",
                  )}
                >
                  <span className="truncate text-[13px] font-medium">{c.name}</span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {secondsLabel(c.frames)} · {c.shots.length} shot{c.shots.length === 1 ? "" : "s"} · {c.shots.filter((s) => s.mode === "generate").length} swapped
                    {c.assembly?.genId ? " · assembled" : ""}
                    {norm ? ` · 24 fps copy: ${norm.status === "succeeded" ? "ready" : norm.status}` : ""}
                    {copy ? ` · browser copy: ${copy.status === "succeeded" ? "ready" : copy.status}` : ""}
                  </span>
                </button>
                <button
                  type="button"
                  data-touch
                  onClick={() => setRemove(c)}
                  aria-label={`Remove ${c.name}`}
                  className="grid size-7 shrink-0 place-items-center pointer-coarse:w-11 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <AlertDialog open={!!remove} onOpenChange={(o) => !o && setRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{remove?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>Its shots, masks, anchors and takes leave the project (an assembled clip stays in the Library).</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove && void removeClip(remove)}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Panel>
  );
}

function ClipHeader({ id, project, clip, gens }: StageProps) {
  const prepare = usePrepareClip(id);
  const norm = jobState(clip.normalized?.genId, undefined, gens);
  const copy = jobState(clip.preview?.genId, undefined, gens);
  const copied = project.engine === "cloud" && clipNeedsPreview("cloud", clip);
  const needsCopy = copied && !clip.preview?.url;
  const s = clip.source;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <h2 className="min-w-0 truncate text-[16px] font-semibold">{clip.name}</h2>
      <span className="text-[12px] text-muted-foreground">
        {secondsLabel(clip.frames)} · {clip.frames} frames at 24 fps{s.fps ? ` (filmed at ${Math.round(s.fps * 100) / 100} fps)` : ""}
        {s.width && s.height ? ` · ${s.width}×${s.height}` : ""} · {s.hasAudio ? "with sound" : "silent"}
      </span>
      {project.engine === "open" && !clip.normalized?.url && (
        <span className="flex items-center gap-2">
          <span className="text-[12px] text-muted-foreground">24 fps copy</span>
          <GenChip genId={clip.normalized?.genId} gens={gens} />
          {(!clip.normalized?.genId || norm.status === "failed" || norm.status === "canceled" || norm.status === "missing") && (
            <Button size="sm" variant="outline" className="h-7 rounded-full px-2.5 text-[12px]" disabled={prepare.isPending} onClick={() => prepare.mutate({ clipId: clip.id }, { onError: (e) => toastError(e) })}>
              <RotateCcw className="size-3.5" /> Prepare at 24 fps
            </Button>
          )}
        </span>
      )}
      {needsCopy && (
        <span className="flex items-center gap-2">
          <span className="text-[12px] text-muted-foreground">Browser copy</span>
          <GenChip genId={clip.preview?.genId} gens={gens} />
          {(!clip.preview?.genId || copy.status === "failed" || copy.status === "canceled" || copy.status === "missing") && (
            <Button size="sm" variant="outline" className="h-7 rounded-full px-2.5 text-[12px]" disabled={prepare.isPending} onClick={() => prepare.mutate({ clipId: clip.id }, { onError: (e) => toastError(e) })}>
              <RotateCcw className="size-3.5" /> Make a browser copy
            </Button>
          )}
        </span>
      )}
      <div className="w-full">
        <JobError genId={clip.normalized?.genId} gens={gens} />
        {project.engine === "cloud" && <JobError genId={clip.preview?.genId} gens={gens} />}
      </div>
      {copied && (
        <Note className="w-full">
          Your browser can&apos;t play this clip ({clipExtension(s.name ?? s.url)?.toUpperCase() ?? "its format"}), so the page shows a copy fal makes as an H.264 MP4 — for finding the edits and clicking who to swap. The jobs read the clip as filmed.
        </Note>
      )}
    </div>
  );
}

/** The clip's shots as a strip (widths by length): pick the shot a stage works on. */
export function ShotStrip({ clip, shot, onPick, gens }: { clip: SwapClip; shot: SwapShot | null; onPick: (id: string) => void; gens: Record<string, GenSummary> }) {
  const busy = useMemo(() => new Set(Object.entries(gens).filter(([, g]) => g.status === "queued" || g.status === "running").map(([k]) => k)), [gens]);
  const current = Math.max(0, clip.shots.findIndex((s) => s.id === shot?.id));
  // A radio group is one tab stop: the arrow keys (and Home / End) move between shots and pick them.
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const n = clip.shots.length;
    const to = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : step ? (current + step + n) % n : -1;
    if (to < 0) return;
    e.preventDefault();
    onPick(clip.shots[to].id);
    (e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[to])?.focus();
  };
  return (
    <div className="flex min-w-0 gap-1 overflow-x-auto pb-1" role="radiogroup" aria-label="Shot" onKeyDown={keys}>
      {clip.shots.map((s, i) => {
        const working = (s.segments ?? []).some((g) => g.takes.some((t) => t.state === "waiting" || (t.genId && busy.has(t.genId))));
        return (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={shot?.id === s.id}
            tabIndex={i === current ? 0 : -1}
            onClick={() => onPick(s.id)}
            title={`${MODE_LABELS[s.mode].label} · ${secondsLabel(s.end - s.start)}`}
            style={{ flexGrow: Math.max(1, s.end - s.start) }}
            className={cn(
              "flex h-12 min-w-[4.5rem] shrink-0 basis-0 flex-col justify-center rounded-lg border px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
              s.mode === "generate" ? "border-brand-text/30 bg-brand-faint" : "bg-muted",
              shot?.id === s.id && "ring-2 ring-foreground",
            )}
          >
            <span className="flex items-center gap-1 text-[12px] font-semibold">
              Shot {i + 1}
              {working && <Loader2 className="size-3 animate-spin text-brand-text" aria-label="making takes" />}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">
              {secondsLabel(s.end - s.start)} · {s.mode === "generate" ? "replace" : "keep"}
            </span>
          </button>
        );
      })}
    </div>
  );
}
