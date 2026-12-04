"use client";

import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { anotherTabVisible, keepStreamWhileHidden, lastPressHere, leadsStream, useGenerationEvents, useRunningGenerations } from "@/lib/api";
import type { Generation } from "@/lib/catalog/types";
import {
  batchText,
  dueJobs,
  holdForOthers,
  keepListening,
  longestRunning,
  notificationText,
  readyBatch,
  readyCue,
  runningJobs,
  seedWatch,
  SETTLE_MS,
  shouldNotify,
  shouldOffer,
  shouldToast,
  startedHere,
  titleWithCount,
  watchEvent,
  type FinishedJob,
  type WatchState,
} from "@/lib/job-watch";
import { clearFaviconDot, showFaviconDot } from "@/lib/favicon-dot";
import { notificationPermission, notificationsEnabled, useNotificationPrefs } from "@/lib/notification-prefs";
import { chimeCanPlay, claimCue, playChime, primeChimeOnGesture, readyCueOn, touchDevice, useReadyCue, vibrateReady } from "@/lib/ready-cue";
import { failedRunHref, studioHrefFor } from "@/lib/run-trouble";

/**
 * The page a job first seen now was started on: the page on screen, when this tab sent a request from it a moment ago.
 * A run started on another device or in another tab, seen while this page is open, gets none.
 */
const startedHereNow = () => startedHere(lastPressHere(), document.visibilityState === "visible" ? window.location.pathname : null, Date.now());

/** The result viewer is its own chunk: it loads when a notification is clicked. */
const Viewer = dynamic(() => import("@/components/studio/viewer").then((m) => m.Viewer));

/**
 * Jobs in the background, for every page in the app frame: the number running in the tab title
 * ("(2) Library · Fuobe"), a one-time offer to turn on notifications once a job runs a while, a
 * toast with Open when a job finishes on screen but away from the page that shows it, and while
 * the tab is hidden "(1 ready)" in its title and a system notification if nobody is looking at Fuobe. Only the
 * tab that reads the live stream for the browser (its leader) notifies, so tabs don't repeat it;
 * clicking the notification brings that tab forward and opens the result. The decisions are pure
 * (src/lib/job-watch.ts).
 */
export function JobNotifications() {
  const router = useRouter();
  const running = useRunningGenerations();
  const prefs = useNotificationPrefs();
  const [shown, setShown] = useState<Generation | null>(null);
  // The viewer opened from a toast belongs to the page it opened on: another page closes it.
  const pathname = usePathname();
  const [shownOn, setShownOn] = useState(pathname);
  if (shownOn !== pathname) {
    setShownOn(pathname);
    if (shown) setShown(null);
  }
  const watch = useRef<WatchState>({});
  const latest = useRef(prefs);
  useEffect(() => {
    latest.current = prefs;
  });

  // ---- the tab title: "(2) …" while jobs run, "(1 ready) …" for results that finished while the tab was hidden
  const count = runningJobs(running.data ?? []);
  const [ready, setReady] = useState(0);
  useEffect(() => {
    const apply = () => {
      const next = titleWithCount(document.title, count, ready);
      if (next !== document.title) document.title = next;
    };
    apply();
    // Next sets the title again on every navigation: put the count back in front.
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      document.title = titleWithCount(document.title, 0);
    };
  }, [count, ready]);
  // The tab's icon gets a dot while a result is ready and the tab is hidden (again on icons a page change puts back).
  useEffect(() => {
    if (!ready) return;
    void showFaviconDot();
    const observer = new MutationObserver(() => void showFaviconDot());
    observer.observe(document.head, { childList: true });
    return () => {
      observer.disconnect();
      clearFaviconDot();
    };
  }, [ready]);
  // Seen once the tab is shown again.
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && setReady(0);
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // ---- finished jobs → a toast on screen, or a notification (leader tab, nobody looking)
  /** A result opens in the viewer; a failed run opens in its studio, loaded, where its card says why (else the Library). */
  const open = useCallback(
    async (job: FinishedJob) => {
      if (job.outcome === "failed") {
        router.push(failedRunHref(job.generation));
        return;
      }
      try {
        const res = await fetch(`/api/generations/${job.generation.id}`);
        const g = res.ok ? ((await res.json()) as Generation) : null;
        if (g?.outputs.length) setShown(g);
        else router.push("/library");
      } catch {
        router.push("/library");
      }
    },
    [router],
  );

  /** "Your video is ready" with Open; a failed run's reason in an error toast, with Open (its studio, loaded). */
  const toastJob = useCallback(
    (job: FinishedJob) => {
      const { title, body } = notificationText(job);
      const opts = { id: `job-${job.key}`, description: body, action: { label: "Open", onClick: () => void open(job) } };
      if (job.outcome === "failed") toast.error(title, opts);
      else toast.success(title, opts);
    },
    [open],
  );

  /** Several results ready at once: one toast ("3 results are ready") that opens the Library, where they are first. */
  const toastBatch = useCallback(
    (jobs: FinishedJob[]) => {
      const { title, body } = batchText(jobs);
      toast.success(title, { id: "job-batch", description: body, action: { label: "Open Library", onClick: () => router.push("/library") } });
    },
    [router],
  );

  const notifying = useRef(0);
  const notify = useCallback(
    async (note: { title: string; body: string; tag: string; onClick: () => void }) => {
      // Whether this tab heard the job finish as the stream's reader: asked before the wait below.
      const leader = leadsStream();
      if (!notificationsEnabled() || !leader || document.visibilityState !== "hidden") return;
      notifying.current++;
      let otherVisible: boolean;
      try {
        otherVisible = await anotherTabVisible();
      } finally {
        notifying.current--;
      }
      const ok = shouldNotify({
        enabled: notificationsEnabled(),
        permission: notificationPermission(),
        leader,
        hidden: document.visibilityState === "hidden",
        otherVisible,
      });
      if (!ok) return;
      try {
        // The tag replaces rather than repeats one job's notification (and dedupes tabs that each read their own stream).
        const n = new Notification(note.title, { body: note.body, tag: note.tag, icon: "/favicon.ico" });
        n.onclick = () => {
          n.close();
          window.focus();
          note.onClick();
        };
      } catch {
        // Some mobile browsers only notify from a service worker: the tab title still shows it.
      }
    },
    [],
  );
  /** One job's notification: a result opens at once; a failed run first says why, with Open. */
  const notifyJob = useCallback(
    (job: FinishedJob) => void notify({ ...notificationText(job), tag: `fuobe-${job.key}`, onClick: () => (job.outcome === "failed" ? toastJob(job) : void open(job)) }),
    [notify, open, toastJob],
  );

  // Sound and vibrate when a run is ready (Settings → Preferences): the browser lets sound start only after a tap or
  // key press on the page, so the first one wakes it.
  const cueOn = useReadyCue();
  useEffect(() => (cueOn ? primeChimeOnGesture() : undefined), [cueOn]);
  /** The chime (and a buzz on a phone on screen) in the one tab that tells of a ready job. */
  const cue = useCallback(async (job: FinishedJob, visible: boolean) => {
    if (!readyCueOn() || job.outcome !== "ready") return;
    const leader = leadsStream();
    const otherVisible = !visible && leader ? await anotherTabVisible() : false;
    const c = readyCue({ enabled: readyCueOn(), outcome: job.outcome, visible, leader, otherVisible, touch: touchDevice() });
    // Only a tab that can sound it claims the chime, so a tab with no tap yet doesn't silence one that could.
    const sound = c.sound && chimeCanPlay();
    if (!(sound || c.vibrate) || !claimCue(job.key)) return;
    if (sound) void playChime();
    if (c.vibrate) vibrateReady();
  }, []);

  /**
   * Jobs finished together: on screen, a toast unless this page shows the result already; hidden, the title's
   * "(1 ready)" and a notification. Two or more ready ones are told once (readyBatch), with one cue.
   */
  const announce = useCallback(
    (done: FinishedJob[]) => {
      const visible = document.visibilityState === "visible";
      const first = done.find((j) => j.outcome === "ready");
      if (first) void cue(first, visible);
      if (!visible) {
        const ready = done.filter((j) => j.outcome === "ready").length;
        if (ready) setReady((n) => n + ready);
        const { batch, single } = readyBatch(done);
        if (batch) void notify({ ...batchText(batch), tag: "fuobe-ready-batch", onClick: () => router.push("/library") });
        for (const job of single) notifyJob(job);
        return;
      }
      const told = done.filter((job) => shouldToast({ visible, pathname: window.location.pathname, studioHref: studioHrefFor(job.generation), startedOn: job.startedOn }));
      const { batch, single } = readyBatch(told);
      if (batch) toastBatch(batch);
      for (const job of single) toastJob(job);
    },
    [cue, notify, notifyJob, router, toastBatch, toastJob],
  );

  // Jobs due now wait a moment for others that have just finished too, so runs that finish together are told once.
  const held = useRef<{ jobs: FinishedJob[]; since: number | null; timer: ReturnType<typeof setTimeout> | null }>({ jobs: [], since: null, timer: null });
  useEffect(() => () => void (held.current.timer && clearTimeout(held.current.timer)), []);
  // A look again while some wait (the check below, as it is then).
  const checkAgain = useRef(() => {});

  const check = useCallback(() => {
    const now = Date.now();
    const { state, done } = dueJobs(watch.current, now);
    watch.current = state;
    const h = held.current;
    if (done.length) {
      h.jobs.push(...done);
      h.since ??= now;
    }
    if (h.jobs.length) {
      if (h.timer) clearTimeout(h.timer);
      h.timer = null;
      if (!holdForOthers(state, h.since, now)) {
        const jobs = h.jobs;
        held.current = { jobs: [], since: null, timer: null };
        announce(jobs);
      } else h.timer = setTimeout(() => checkAgain.current(), SETTLE_MS + 100);
    }
    const p = latest.current;
    if (shouldOffer({ permission: p.permission, enabled: p.enabled, asked: p.asked, visible: document.visibilityState === "visible", runningFor: longestRunning(state, now) })) {
      p.markAsked();
      toast("Want a heads-up when it’s done?", {
        id: "notify-offer",
        description: "Fuobe can send a notification when a job finishes while you’re in another tab or app.",
        duration: 15_000,
        action: {
          label: "Notify me",
          onClick: () =>
            void p.setEnabled(true).then((on) =>
              on ? toast.success("Notifications are on", { description: "Change it any time in Settings → Preferences." }) : toast("Notifications are blocked in this browser", { description: "Allow them in the site settings, then turn them on in Settings." }),
            ),
        },
        cancel: { label: "Not now", onClick: () => {} },
      });
    }
  }, [announce]);
  useEffect(() => {
    checkAgain.current = check;
  }, [check]);

  useGenerationEvents((ev) => {
    const before = watch.current;
    watch.current = watchEvent(before, ev, Date.now(), startedHereNow());
    // A job just went quiet: look again once it has settled (a timer started now isn't held back much in a background tab).
    if (watch.current !== before && Object.values(watch.current).some((j) => j.quietSince != null && before[j.key]?.quietSince == null)) setTimeout(check, SETTLE_MS + 100);
  });

  // Jobs already running when the page opened are watched too, and runs added to the list later (a run started here
  // lands in it before its stream event does).
  const seeded = useRef(false);
  useEffect(() => {
    if (!running.data) return;
    const at = seeded.current ? startedHereNow() : null;
    seeded.current = true;
    watch.current = seedWatch(watch.current, running.data, Date.now(), at);
  }, [running.data]);

  // While something runs: settle checks and the offer, every couple of seconds.
  const busy = count > 0;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(check, 2000);
    return () => clearInterval(t);
  }, [busy, check]);

  // Hidden for a while, a tab lets go of the stream; with notifications (or the ready sound) on it keeps listening until
  // every job it watches has had its notification (one that just finished is still settling).
  useEffect(() => {
    keepStreamWhileHidden(() => keepListening({ enabled: notificationsEnabled() || readyCueOn(), watched: watch.current, notifying: notifying.current }));
    return () => keepStreamWhileHidden(null);
  }, []);

  // Any close (asked, or a hand-off link followed from it) ends it: this frame stays on every page.
  return shown ? <Viewer generation={shown} index={0} onClose={() => setShown(null)} /> : null;
}
