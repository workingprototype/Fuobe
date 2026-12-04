"use client";

import { Eye, EyeOff, Loader2, Lock, LogOut, Sparkles } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OAuthButtons, PROVIDER_LABEL } from "@/components/oauth-buttons";
import { welcomePath } from "@/lib/after-signup";
import { announceAuthChange, rememberViewer, signOut, useHydrated, useStatus, useViewer, type OAuthProviderId } from "@/lib/api";
import { suggestEmail } from "@/lib/email-typo";
import { fetchWithin } from "@/lib/fetch-within";
import { LOGIN_WAIT_MS, loginFailure } from "@/lib/login-failure";
import { safeNext } from "@/lib/safe-redirect";
import { cn } from "@/lib/utils";

/** "signup" and "login" are accounts (public sign-up); "owner" is the install password. */
type Mode = "signup" | "login" | "owner";

/** On a public site the owner's sign-in isn't advertised: production builds open it at /login?owner=1. */
const OWNER_LINK = process.env.NODE_ENV !== "production";

/** Why a sign-in with Google or GitHub came back here (?oauth_error=, src/app/api/auth/oauth/[provider]/callback). */
function oauthMessage(code: string | null, provider: string | null): string | null {
  const name = provider === "google" || provider === "github" ? PROVIDER_LABEL[provider as OAuthProviderId] : "your provider";
  switch (code) {
    case "expired":
      return "That sign-in took a while or started in another browser. Please try again.";
    case "cancelled":
      return `Signing in with ${name} was cancelled. You can try again, or use your email.`;
    case "unverified":
      return `Your ${name} account has no verified email address yet. Verify one with ${name}, or sign up with your email.`;
    case "disabled":
      return "This account can't log in.";
    case "busy":
      return "Lots of sign-ins right now. Please try again in a minute.";
    case "failed":
      return `We couldn't finish signing in with ${name}. Please try again in a moment.`;
    default:
      return null;
  }
}

const COPY: Record<Mode, { title: string; lead: string; button: string }> = {
  signup: { title: "Create your free account", lead: "Just an email and a password. You're in within seconds.", button: "Sign up" },
  login: { title: "Welcome back", lead: "Log in with your email and password.", button: "Log in" },
  owner: { title: "Welcome back", lead: "This Fuobe studio is password protected.", button: "Sign in" },
};

export function LoginForm() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const viewer = useViewer();
  // The server renders the wait: the first render here does too, even when the viewer has already answered.
  const hydrated = useHydrated();
  const me = hydrated ? viewer.data : undefined;
  const status = useStatus();
  const open = !!me?.publicSignup;
  const [chosen, setChosen] = useState<Mode | null>(null);
  const mode: Mode = !open ? "owner" : (chosen ?? (params.get("owner") === "1" ? "owner" : params.get("signup") === "1" ? "signup" : "login"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  // The email is taken (409): offer to log in with it instead.
  const [taken, setTaken] = useState(false);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [caps, setCaps] = useState(false);
  // The password box was left (or the form sent) while too short: only then is the hint shown as a problem.
  const [pwLeft, setPwLeft] = useState(false);
  // "Did you mean name@gmail.com?" after the email box is left with a likely slip in its domain (sign up only).
  const [better, setBetter] = useState<string | null>(null);
  const pressing = useRef(false);
  useEffect(() => {
    const down = () => (pressing.current = true);
    const up = () => (pressing.current = false);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
    };
  }, []);
  const next = safeNext(params.get("next"), typeof window === "undefined" ? "http://localhost" : window.location.origin);
  // Continue with Google or GitHub: only the providers this studio set up, and never on the owner's sign-in.
  const providers = mode === "owner" ? [] : (me?.oauth ?? []);
  // A provider sign-in that came back here, until the visitor does something else.
  const [oauthError, setOauthError] = useState(() => oauthMessage(params.get("oauth_error"), params.get("provider")));

  // Sign up and log in have their own tab title (the page's metadata says "Sign in" for both).
  useEffect(() => {
    if (!viewer.isPending) document.title = `${mode === "signup" ? "Sign up" : mode === "login" ? "Log in" : "Sign in"} · Fuobe`;
  }, [mode, viewer.isPending]);

  /** The other form; the URL says which (?signup=1), so a reload or a shared link opens the same one. */
  const choose = (m: Mode) => {
    setChosen(m);
    setError(null);
    setOauthError(null);
    setTaken(false);
    setPwLeft(false);
    setBetter(null);
    // The focus goes to the new form's first box, not left on the link that switched it.
    requestAnimationFrame(() => document.getElementById(m === "owner" ? "login-password" : "login-email")?.focus());
    if (m === "owner") return;
    const q = new URLSearchParams(params.toString());
    if (m === "signup") q.set("signup", "1");
    else q.delete("signup");
    const s = q.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };

  // Hosted runs (this studio's GPUs take an account's runs): a new account isn't sent to connect a GPU first.
  const hosted = !!status.data?.viewer?.hosted;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === "signup" && password.length < 8) {
      setPwLeft(true);
      document.getElementById("login-password")?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setOauthError(null);
    const url = mode === "signup" ? "/api/auth/signup" : "/api/auth/login";
    const body = mode === "owner" ? { password } : { email, password };
    // A dropped connection or a server that never answers: words and the button back, never a spinner that stays.
    const fail = (outcome: Parameters<typeof loginFailure>[1]) => {
      const f = loginFailure(mode, outcome);
      setError(f.message);
      setTaken(f.taken);
      setBusy(false);
    };
    let res: Response;
    try {
      res = await fetchWithin(url, LOGIN_WAIT_MS, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch (e) {
      return fail({ thrown: e });
    }
    if (res.ok) {
      // Only a page on this site: never bounce to another origin after signing in.
      const after = safeNext(params.get("next"), window.location.origin);
      // A new account connects its GPU first (the welcome page), then goes on to where it was headed. With hosted runs
      // on, a GPU of its own is optional: straight back to where it was.
      const dest = mode === "signup" && !hosted ? welcomePath(after, window.location.origin) : after;
      rememberViewer(mode === "owner" ? "owner" : "account");
      announceAuthChange();
      window.location.assign(dest);
      return;
    }
    fail({ status: res.status, error: ((await res.json().catch(() => ({}))) as { error?: unknown }).error });
  };

  // Back to this page from the next one (the browser's page cache keeps it as it was): the button works again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  if (!hydrated || viewer.isPending) {
    return (
      <div className="grid h-72 w-full max-w-sm place-items-center rounded-2xl border bg-background shadow-soft">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // Already signed in as an account: say so, rather than a form that would sign in again.
  const account = me?.signedIn && !me.owner ? me.account : undefined;
  if (account && params.get("owner") !== "1") {
    return (
      <div className="w-full max-w-sm animate-fade-up rounded-2xl border bg-background p-7 shadow-soft">
        <div className="mb-5 grid size-11 place-items-center rounded-xl bg-primary text-primary-foreground">
          <Sparkles className="size-5" />
        </div>
        <h1 className="font-heading text-[28px] leading-tight">You&apos;re signed in</h1>
        <p className="mt-1 text-[13px] break-words text-muted-foreground">As {account.email}.</p>
        <Button asChild className="mt-5 h-11 w-full">
          <Link href={next}>Continue</Link>
        </Button>
        <Button variant="ghost" className="mt-2 h-10 w-full text-muted-foreground" onClick={() => void signOut()}>
          <LogOut /> Sign out
        </Button>
      </div>
    );
  }

  const copy = COPY[mode];
  // With Google or GitHub on, the lead names them first.
  const names = providers.map((p) => PROVIDER_LABEL[p]).join(" or ");
  const lead = !names ? copy.lead : mode === "signup" ? `Continue with ${names}, or use an email and a password.` : `Log in with ${names}, or with your email and password.`;
  const short = mode === "signup" && password.length > 0 && password.length < 8;
  return (
    <form
      onSubmit={submit}
      // Caps Lock as the keyboard reports it with each key in the form; the note stays put when a box is left, so the
      // centred form never moves under a press.
      onKeyDown={(e) => setCaps(e.getModifierState("CapsLock"))}
      onKeyUp={(e) => setCaps(e.getModifierState("CapsLock"))}
      className="w-full max-w-sm animate-fade-up rounded-2xl border bg-background p-7 shadow-soft"
    >
      <div className="mb-5 grid size-11 place-items-center rounded-xl bg-primary text-primary-foreground">
        {mode === "signup" ? <Sparkles className="size-5" /> : <Lock className="size-5" />}
      </div>
      <h1 className="font-heading text-[28px] leading-tight">{copy.title}</h1>
      <p className="mt-1 text-[13px] text-muted-foreground">{lead}</p>
      {oauthError && !error && (
        <p role="alert" className="mt-4 text-[13px] text-destructive">
          {oauthError}
        </p>
      )}
      {providers.length > 0 && (
        <>
          <OAuthButtons providers={providers} next={next} mode={mode === "signup" ? "signup" : "login"} className="mt-5" />
          <div className="mt-5 flex items-center gap-3 text-[12px] text-muted-foreground" role="separator" aria-label="or">
            <span className="h-px flex-1 bg-border" />
            or
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      )}
      {mode !== "owner" && (
        <Input
          type="email"
          id="login-email"
          name="email"
          aria-label="Email"
          autoFocus
          autoComplete="email"
          placeholder="Email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setBetter(null);
          }}
          onBlur={() => {
            const s = mode === "signup" ? suggestEmail(email) : null;
            // Shown after a press ends, so the line it adds never moves a button out from under the pointer.
            const show = () => document.activeElement?.id !== "login-email" && setBetter(s);
            if (!pressing.current) show();
            else {
              // The press ends (shown then) or is called off (nothing shown, and nothing left listening).
              const end = (e: PointerEvent) => {
                window.removeEventListener("pointerup", end, true);
                window.removeEventListener("pointercancel", end, true);
                if (e.type === "pointerup") setTimeout(show, 0);
              };
              window.addEventListener("pointerup", end, true);
              window.addEventListener("pointercancel", end, true);
            }
          }}
          className={cn(providers.length > 0 ? "mt-4" : "mt-5", "h-11")}
          aria-invalid={!!error}
          aria-describedby={better ? "email-hint" : undefined}
        />
      )}
      <div aria-live="polite">
        {better && mode === "signup" && (
          <p id="email-hint" className="mt-1.5 text-[13px] text-muted-foreground">
            Did you mean{" "}
            <button
              type="button"
              className="font-medium break-all text-foreground underline underline-offset-4"
              onClick={() => {
                setEmail(better);
                setBetter(null);
              }}
            >
              {better}
            </button>
            ?
          </p>
        )}
      </div>
      <div className={cn("relative", mode === "owner" ? "mt-5" : "mt-2.5")}>
        <Input
          type={shown ? "text" : "password"}
          id="login-password"
          name="password"
          aria-label="Password"
          autoFocus={mode === "owner"}
          autoComplete={mode === "signup" ? "new-password" : "current-password"}
          placeholder={mode === "signup" ? "Password (at least 8 characters)" : "Password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onBlur={(e) => {
            // Not when the focus only went to the eye button beside it.
            if (password && e.relatedTarget?.id !== "login-show-password") setPwLeft(true);
          }}
          className="h-11 pr-11"
          aria-invalid={!!error || (short && pwLeft)}
          aria-describedby={cn(short && "pw-hint", caps && "caps-hint") || undefined}
        />
        <button
          type="button"
          id="login-show-password"
          onClick={() => setShown((s) => !s)}
          aria-label={shown ? "Hide password" : "Show password"}
          className="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      {caps && (
        <p id="caps-hint" className="mt-2 text-[13px] text-muted-foreground">
          Caps Lock is on
        </p>
      )}
      {short && (
        <p id="pw-hint" className={cn("mt-2 text-[13px]", pwLeft ? "text-destructive" : "text-muted-foreground")}>
          Use at least 8 characters ({8 - password.length} more)
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[13px] text-destructive">
          {taken ? error.replace(/\s*Log in instead\.?$/, "") : error}
          {taken && (
            <>
              {" "}
              <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={() => choose("login")}>
                Log in instead
              </button>
            </>
          )}
        </p>
      )}
      <Button type="submit" className="mt-4 h-11 w-full" disabled={!password || (mode !== "owner" && !email) || busy}>
        {busy && <Loader2 className="animate-spin" />} {copy.button}
      </Button>
      {mode === "signup" && (
        <p className="mt-3 text-center text-[12px] text-muted-foreground">
          By signing up you agree to our{" "}
          <Link href="/terms" className="underline underline-offset-2 hover:text-foreground">
            Terms
          </Link>{" "}
          and{" "}
          <Link href="/privacy" className="underline underline-offset-2 hover:text-foreground">
            Privacy Policy
          </Link>
          .
        </p>
      )}
      {open && (
        <div className="mt-4 space-y-1.5 text-center text-[13px] text-muted-foreground">
          {mode === "signup" ? (
            <p>
              Have an account?{" "}
              <button type="button" className="font-medium text-foreground underline-offset-4 hover:underline" onClick={() => choose("login")}>
                Log in
              </button>
            </p>
          ) : (
            <p>
              New here?{" "}
              <button type="button" className="font-medium text-foreground underline-offset-4 hover:underline" onClick={() => choose("signup")}>
                Create a free account
              </button>
            </p>
          )}
          <p>
            <Link href={next} className="underline-offset-4 hover:underline">
              Keep browsing as a guest
            </Link>
            {OWNER_LINK && mode !== "owner" && (
              <>
                {" · "}
                <button type="button" className="underline-offset-4 hover:underline" onClick={() => choose("owner")}>
                  Studio owner
                </button>
              </>
            )}
          </p>
        </div>
      )}
    </form>
  );
}
