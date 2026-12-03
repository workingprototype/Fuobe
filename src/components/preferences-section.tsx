"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useId } from "react";
import { NotificationSettings } from "@/components/notification-settings";
import { SettingsSection } from "@/components/settings-section";
import { setPreviewsPaused, usePreviewsPaused } from "@/components/preset-preview";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { useHashAnchor } from "@/components/use-hash-anchor";
import { useHydrated } from "@/lib/api";
import { useNotificationPrefs } from "@/lib/notification-prefs";
import { preferencesSummary } from "@/lib/settings-summary";
import { playChime, setReadyCueOn, touchDevice, useReadyCue, vibrateReady } from "@/lib/ready-cue";
import { cn } from "@/lib/utils";

/** The theme choices, in the order they show. */
export const THEME_CHOICES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const;

/** The choice a stored theme shows as: anything unknown (or nothing yet) is System, next-themes' default. */
export function themeChoice(theme: string | undefined): "light" | "dark" | "system" {
  return theme === "light" || theme === "dark" ? theme : "system";
}

const subHeading = "text-[13px] font-medium";

function ThemeChoice() {
  const id = useId();
  const { theme, setTheme } = useTheme();
  return (
    <div className="space-y-2">
      <p id={`${id}-label`} className={subHeading}>
        Theme
      </p>
      <RadioGroup aria-labelledby={`${id}-label`} value={themeChoice(theme)} onValueChange={setTheme} className="flex flex-wrap gap-2">
        {THEME_CHOICES.map(({ value, label, icon: Icon }) => (
          <label
            key={value}
            htmlFor={`${id}-${value}`}
            className={cn(
              "flex h-10 cursor-pointer items-center gap-2.5 rounded-xl border bg-background px-3.5 text-[13px] transition-colors hover:bg-accent [@media(pointer:coarse)]:h-11",
              "has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:font-medium",
            )}
          >
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <Icon aria-hidden className="size-4 text-muted-foreground" />
            {label}
          </label>
        ))}
      </RadioGroup>
      <p className="text-[12px] text-muted-foreground">System follows your device&apos;s light or dark setting.</p>
    </div>
  );
}

function PreviewsChoice() {
  const id = useId();
  const paused = usePreviewsPaused();
  return (
    <div className="flex items-center gap-3">
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="block text-[13px] font-medium">Pause previews</span>
        <span className="block text-[12px] leading-snug text-muted-foreground">
          Preview clips on Home, in the menus and in the galleries play only when you point at or tap one.
        </span>
      </label>
      <Switch id={id} checked={paused} onCheckedChange={setPreviewsPaused} />
    </div>
  );
}

/** The switch's words. */
export const READY_CUE_LABEL = "Sound and vibrate when a run is ready";

function ReadyCueChoice() {
  const id = useId();
  const on = useReadyCue();
  return (
    <div className="flex items-center gap-3">
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="block text-[13px] font-medium">{READY_CUE_LABEL}</span>
        <span className="block text-[12px] leading-snug text-muted-foreground">A soft chime when a run finishes, in one Fuobe tab, and a short buzz on a phone.</span>
      </label>
      <Switch
        id={id}
        checked={on}
        onCheckedChange={(v) => {
          setReadyCueOn(v);
          // Turned on: a taste of it, right away.
          if (!v) return;
          void playChime();
          if (touchDevice()) vibrateReady();
        }}
      />
    </div>
  );
}

/**
 * Settings → Preferences, for everyone (a guest, an account and the owner): the theme, browser notifications, the
 * ready sound and Pause previews. All of it is kept in this browser; nothing is sent to the server. `fold`: the owner's
 * settings form, where it folds like the sections around it.
 */
export function PreferencesSection({ fold }: { fold?: boolean }) {
  const hydrated = useHydrated();
  const { theme } = useTheme();
  const notifications = useNotificationPrefs().enabled;
  const paused = usePreviewsPaused();
  // Links to /settings#preferences, and the older /settings#notifications, land here once the section is drawn.
  useHashAnchor("preferences", hydrated);
  useHashAnchor("notifications", hydrated);
  const controls = hydrated ? (
    <div className="min-w-0 space-y-6">
      <ThemeChoice />
      <div id="notifications" className="scroll-mt-28 space-y-2 md:scroll-mt-20">
        <p className={subHeading}>Notifications</p>
        <NotificationSettings />
      </div>
      <ReadyCueChoice />
      <PreviewsChoice />
    </div>
  ) : (
    <div className="h-56" aria-hidden />
  );
  if (fold)
    return (
      <SettingsSection
        id="preferences"
        title="Preferences"
        description="How Fuobe looks and lets you know when something is done. Saved in this browser."
        summary={hydrated ? { text: preferencesSummary(themeChoice(theme), notifications, paused) } : undefined}
      >
        {controls}
      </SettingsSection>
    );
  return (
    <section
      id="preferences"
      aria-labelledby="preferences-title"
      className="grid scroll-mt-28 grid-cols-[minmax(0,1fr)] gap-6 border-b py-8 md:scroll-mt-20 md:grid-cols-[260px_minmax(0,1fr)]"
    >
      <div className="min-w-0">
        <h2 id="preferences-title" className="text-[15px] font-semibold">
          Preferences
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">How Fuobe looks and lets you know when something is done. Saved in this browser.</p>
      </div>
      {controls}
    </section>
  );
}
