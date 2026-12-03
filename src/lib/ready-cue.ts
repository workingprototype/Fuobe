"use client";

import { useSyncExternalStore } from "react";

/**
 * "Sound and vibrate when a run is ready": a soft two-note chime made with WebAudio (no sound file) and, on a touch
 * screen, a short buzz. Off until the person turns it on in Settings → Preferences; kept in this browser.
 */
const KEY = "fuobe.readyCue";

const listeners = new Set<() => void>();

export function readyCueOn(): boolean {
  try {
    return localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

export function setReadyCueOn(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, "on");
    else localStorage.removeItem(KEY);
  } catch {}
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => (e.key === KEY || e.key === null) && cb();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

/** The switch, live across this browser's tabs (off on the server). */
export const useReadyCue = () => useSyncExternalStore(subscribe, readyCueOn, () => false);

/** The chime: two soft sine notes, a fifth apart. Times in seconds from the start. */
export const CHIME_NOTES = [
  { freq: 659.25, at: 0, length: 0.5 },
  { freq: 987.77, at: 0.14, length: 0.7 },
] as const;
/** Kept quiet: a nudge, not an alarm. */
export const CHIME_GAIN = 0.07;
/** The phone's buzz: two short taps. */
export const VIBRATE_PATTERN = [40, 70, 40];

type AudioCtor = typeof AudioContext;
let ctx: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor: AudioCtor | undefined = typeof window === "undefined" ? undefined : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext);
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  return ctx;
}

/**
 * Whether this tab can likely sound the chime now: its audio already runs, or the page has had a tap or key press (so
 * the browser lets it start). A tab that can't leaves the chime to one that can.
 */
export function chimeCanPlay(): boolean {
  if (typeof window === "undefined") return false;
  if (ctx?.state === "running") return true;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
  return !!Ctor && !!(navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
}

/**
 * Play the chime. Resolves true once it is playing, false where the browser holds sound back (no tap on the page yet)
 * or has no WebAudio. Never throws.
 */
export async function playChime(): Promise<boolean> {
  const ac = audioContext();
  if (!ac) return false;
  try {
    if (ac.state !== "running") await Promise.race([ac.resume(), new Promise((r) => setTimeout(r, 300))]);
    if (ac.state !== "running") return false;
    const t0 = ac.currentTime + 0.02;
    for (const n of CHIME_NOTES) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.value = n.freq;
      const start = t0 + n.at;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(CHIME_GAIN, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + n.length);
      osc.connect(gain).connect(ac.destination);
      osc.start(start);
      osc.stop(start + n.length + 0.05);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Browsers start sound only after a tap or key press on the page: while the switch is on, the first one wakes the
 * chime's audio (silently), so a run that finishes later can be heard. Returns the clean-up.
 */
export function primeChimeOnGesture(): () => void {
  const wake = () => {
    const ac = audioContext();
    if (!ac) return stop();
    if (ac.state === "running") return stop();
    void ac.resume().then(() => ac.state === "running" && stop(), () => {});
  };
  const stop = () => {
    window.removeEventListener("pointerdown", wake, true);
    window.removeEventListener("keydown", wake, true);
  };
  window.addEventListener("pointerdown", wake, true);
  window.addEventListener("keydown", wake, true);
  return stop;
}

const CLAIMS = "fuobe.readyCue.done";
/** How long a job's cue is remembered across tabs. */
export const CLAIM_MS = 60_000;

/**
 * The jobs cued lately (kept in this browser as "key@time,key@time"): whether `key` may be cued now, and the list to
 * keep. Two Fuobe windows on screen hear one chime.
 */
export function claimFrom(raw: string | null, key: string, now: number): { ok: boolean; next: string } {
  const k = key.replace(/[,@]/g, "");
  const recent = (raw ?? "")
    .split(",")
    .map((s) => {
      const at = s.lastIndexOf("@");
      return { k: s.slice(0, at), t: Number(s.slice(at + 1)) };
    })
    .filter((c) => c.k && Number.isFinite(c.t) && now - c.t < CLAIM_MS && c.t <= now);
  if (recent.some((c) => c.k === k)) return { ok: false, next: recent.map((c) => `${c.k}@${c.t}`).join(",") };
  return { ok: true, next: [...recent.slice(-19), { k, t: now }].map((c) => `${c.k}@${c.t}`).join(",") };
}

/** Take this job's cue for this tab; false when another tab of this browser already played it. */
export function claimCue(key: string, now = Date.now()): boolean {
  try {
    const { ok, next } = claimFrom(localStorage.getItem(CLAIMS), key, now);
    if (ok) localStorage.setItem(CLAIMS, next);
    return ok;
  } catch {
    return true;
  }
}

/** Whether this device has a touch screen as its main pointer (a phone, a tablet). */
export const touchDevice = () => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

/** A short buzz where the browser has it (phones on Android); nothing elsewhere. */
export function vibrateReady(): boolean {
  try {
    return typeof navigator !== "undefined" && typeof navigator.vibrate === "function" && navigator.vibrate(VIBRATE_PATTERN);
  } catch {
    return false;
  }
}
