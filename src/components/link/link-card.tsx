"use client";

import { Check, Link2, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  askedLine,
  CODE_CAUTION,
  CODE_PATH,
  DEFAULT_APP_NAME,
  LIBRARY_LINE,
  LINK_CAUTION,
  LINK_REFUSALS,
  OWN_APP,
  OWN_APP_CAUTION,
  isOwnApp,
  nameLine,
  ownAppLine,
  USER_CODE_ALPHABET,
  USER_CODE_LENGTH,
  showUserCode,
  whereLine,
} from "@/lib/account-apps";
import { announceAuthChange, rememberViewer } from "@/lib/api";

/**
 * The pages where an account lets another app act as it:
 *
 * - /link/allow: the app sent the browser here with its request. Signed out, the visitor signs in or signs up first and
 *   comes back; then the page names the app's address and where it runs, and waits for **Allow** or **Not now**. It
 *   never answers by itself, whatever was allowed before.
 * - /link/code: the app shows a code instead (it has no browser of its own). The signed-in account types it here and
 *   gets the same choice, with when (and from which country, when known) the code was asked for.
 *
 * Both say plainly to allow only an app the person started themselves just now (LINK_CAUTION). An app is never called
 * by this site's name: by its address, or as "the app", with the name it gives itself in quotes when it can be shown.
 */

const CARD = "w-full max-w-sm animate-fade-up rounded-2xl border bg-background p-6 shadow-soft sm:p-7";
const UNREACHED = "Couldn't reach Fuobe just now. Check your connection, then press again.";

type Problem = keyof typeof LINK_REFUSALS;

/** What /link/allow/check answers for the page. */
type Checked =
  | { ok: false; problem: Problem }
  | { ok: true; kind: "app"; email: string; address: string; appName: string; token: string; library: boolean }
  | { ok: true; kind: "code"; email: string };

type Loaded = { state: "loading" } | { state: "unreached" } | { state: "ready"; checked: Checked };

/** The sign-in page, which comes back to this one. */
const signInPath = (next: string) => `/login?next=${encodeURIComponent(next)}`;

/** Ask the server what this page shows. A guest goes to sign in, and comes back to `next`. */
function useChecked(query: () => string): [Loaded, () => void] {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [round, setRound] = useState(0);
  const ask = useRef(query);
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const res = await fetch(`/link/allow/check${ask.current()}`, { cache: "no-store", headers: { Accept: "application/json" } });
        const body = (await res.json().catch(() => null)) as (Checked & { signIn?: boolean; next?: string; error?: string }) | null;
        if (gone) return;
        if (res.status === 401 && body?.signIn && typeof body.next === "string") return window.location.replace(signInPath(body.next));
        if (!body || typeof body.ok !== "boolean") return setLoaded({ state: "unreached" });
        setLoaded({ state: "ready", checked: body });
      } catch {
        if (!gone) setLoaded({ state: "unreached" });
      }
    })();
    return () => {
      gone = true;
    };
  }, [round]);
  return [
    loaded,
    () => {
      setLoaded({ state: "loading" });
      setRound((n) => n + 1);
    },
  ];
}

function Waiting() {
  return (
    <div className="grid h-72 w-full max-w-sm place-items-center rounded-2xl border bg-background shadow-soft" role="status" aria-label="Loading">
      <Loader2 className="size-5 animate-spin text-muted-foreground" />
    </div>
  );
}

function Mark() {
  return (
    <div className="mb-5 grid size-11 place-items-center rounded-xl bg-primary text-primary-foreground">
      <Link2 className="size-5" />
    </div>
  );
}

/**
 * A card that took another card's place (the question after a typed code, then its result): its heading takes the
 * focus, so a keyboard and a screen reader go on from the new card's top.
 */
function useHeadingFocus(on: boolean | undefined) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (on) heading.current?.focus();
  }, [on]);
  return heading;
}

/** A page that can't go on, with its way forward. */
function Notice({ title, text, focus, children }: { title: string; text: string; focus?: boolean; children?: React.ReactNode }) {
  const heading = useHeadingFocus(focus);
  return (
    <div className={CARD}>
      <Mark />
      <h1 ref={heading} tabIndex={-1} className="font-heading text-[26px] leading-tight text-balance outline-none">
        {title}
      </h1>
      <p className="mt-2 text-[14px] leading-relaxed text-pretty text-muted-foreground">{text}</p>
      {children}
    </div>
  );
}

function Unreached({ again }: { again: () => void }) {
  return (
    <Notice title="One more try" text={UNREACHED}>
      <Button className="mt-5 h-11 w-full" onClick={again}>
        Try again
      </Button>
    </Notice>
  );
}

/** Sign out here and sign in as someone else, then come back to this page. */
async function signInAsAnother(): Promise<void> {
  const next = `${window.location.pathname}${window.location.search}`;
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
  rememberViewer("guest");
  announceAuthChange();
  window.location.assign(signInPath(next));
}

/** What the press sends: the app's own request (as this page's address carries it), or the id of a typed code. */
type Subject = { request: Record<string, string> } | { device: string };

interface ChoiceProps {
  /** The line before the large one, and the large one itself: the app's address, or the code that was typed. */
  lead: string;
  exact: string;
  /** The large one is an own app's name (shown in the heading's own type), not an address or a code. */
  named?: boolean;
  /** Lines under the question: where the app runs, how it names itself, when the code was asked for. */
  notes?: (string | undefined)[];
  /** The line beside the choice, when not LINK_CAUTION (an app at this studio's own address). */
  caution?: string;
  email: string;
  token: string;
  subject: () => Subject;
  library: boolean;
  /** The question took another card's place: its heading takes the focus. */
  focus?: boolean;
  /** The press was taken: where the browser goes next, or (a typed code) what was chosen. */
  onAnswer: (answer: { to: string } | { allowed: boolean }) => void;
  /** The code has run out: back to typing one. */
  onEnded?: () => void;
}

/** The question, and its two buttons. Neither is pressed for the visitor. */
function Choice({ lead, exact, named, notes, caution, email, token, subject, library, focus, onAnswer, onEnded }: ChoiceProps) {
  const heading = useHeadingFocus(focus);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<{ text: string; reload?: boolean } | null>(null);

  // Back to this page from the app's (the browser's page cache shows it as it was): the buttons work again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(null);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const press = async (decision: "allow" | "deny") => {
    if (busy) return;
    setBusy(decision);
    setError(null);
    try {
      const res = await fetch("/link/allow/decide", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ decision, token, ...subject() }),
      });
      const body = (await res.json().catch(() => null)) as { to?: unknown; done?: unknown; allowed?: unknown; error?: unknown; code?: unknown } | null;
      if (res.ok && typeof body?.to === "string") return onAnswer({ to: body.to });
      if (res.ok && body?.done === true) return onAnswer({ allowed: body.allowed === true });
      setBusy(null);
      if (body?.code === "sign-in") return window.location.reload();
      if (body?.code === "ended" && onEnded) return onEnded();
      setError({ text: typeof body?.error === "string" ? body.error : UNREACHED, reload: body?.code === "reload" });
    } catch {
      setBusy(null);
      setError({ text: UNREACHED });
    }
  };

  return (
    <div className={CARD}>
      <Mark />
      <h1 ref={heading} tabIndex={-1} className="font-heading text-[22px] leading-snug outline-none">
        {named ? (
          <span className="block break-words">
            {lead}{" "}
            <span data-link-exact className="font-semibold">
              {exact}
            </span>
          </span>
        ) : (
          <>
            <span className="block">{lead}</span>
            <span data-link-exact className="my-1.5 block font-mono text-[19px] leading-snug font-semibold break-all sm:text-[21px]">
              {exact}
            </span>
          </>
        )}
        <span className="block">to run on your account?</span>
      </h1>
      {notes?.filter(Boolean).map((line) => (
        <p key={line} data-link-note className="mt-2 text-[13px] break-words text-muted-foreground">
          {line}
        </p>
      ))}
      <ul className="mt-5 space-y-2 text-[14px]">
        {["Make runs as you", "Open your library"].map((line) => (
          <li key={line} className="flex items-start gap-2.5">
            <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            {line}
          </li>
        ))}
      </ul>
      <p data-link-caution className="mt-5 rounded-lg border bg-muted/50 px-3.5 py-2.5 text-[13px] leading-relaxed text-pretty">
        {caution ?? LINK_CAUTION}
      </p>
      <div aria-live="polite">
        {error && (
          <p role="alert" className="mt-4 text-[13px] text-destructive">
            {error.text}{" "}
            {error.reload && (
              <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={() => window.location.reload()}>
                Reload
              </button>
            )}
          </p>
        )}
      </div>
      <div className="mt-5 grid gap-2">
        <Button className="h-11 w-full" disabled={!!busy} onClick={() => void press("allow")}>
          {busy === "allow" && <Loader2 className="animate-spin" />} Allow
        </Button>
        <Button variant="outline" className="h-11 w-full" disabled={!!busy} onClick={() => void press("deny")}>
          {busy === "deny" && <Loader2 className="animate-spin" />} Not now
        </Button>
      </div>
      {library && <p className="mt-4 text-center text-[13px] text-muted-foreground">{LIBRARY_LINE}</p>}
      <p className="mt-4 text-center text-[12px] break-words text-muted-foreground">
        Signed in as {email}.{" "}
        <button type="button" className="underline underline-offset-2 hover:text-foreground" disabled={!!busy} onClick={() => void signInAsAnother()}>
          Use another account
        </button>
      </p>
    </div>
  );
}

function Refused({ problem }: { problem: Problem }) {
  const words = LINK_REFUSALS[problem] ?? LINK_REFUSALS.request;
  return (
    <Notice title={words.title} text={words.text}>
      {problem === "owner" && (
        <Button className="mt-5 h-11 w-full" onClick={() => window.location.assign(signInPath(`${window.location.pathname}${window.location.search}`))}>
          Sign in with an account
        </Button>
      )}
      {problem === "plain-http" && (
        <Button asChild className="mt-5 h-11 w-full">
          <a href={CODE_PATH}>Type a code</a>
        </Button>
      )}
    </Notice>
  );
}

/** /link/allow: an app asked with a browser. */
export function AllowCard() {
  const [loaded, again] = useChecked(() => window.location.search);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);
  if (loaded.state === "loading") return <Waiting />;
  if (loaded.state === "unreached") return <Unreached again={again} />;
  const { checked } = loaded;
  if (!checked.ok) return <Refused problem={checked.problem} />;
  if (checked.kind !== "app") return <Refused problem="request" />;
  if (leaving) {
    return (
      <div className={CARD} role="status">
        <Mark />
        <h1 className="font-heading text-[24px] leading-tight">Taking you back</h1>
        <p className="mt-2 text-[14px] break-all text-muted-foreground">{checked.address}</p>
        <Button asChild variant="outline" className="mt-5 h-11 w-full">
          <a href={leaving}>Continue</a>
        </Button>
      </div>
    );
  }
  if (declined) return <Notice focus title="Nothing was linked" text="You chose Not now, so your account is as it was. You can close this page." />;
  // An app at this studio's own address is named by the name it gives, as one of the studio's own; any other app by
  // its address, with where it runs and its name in quotes.
  const own = isOwnApp(checked.address, window.location.hostname);
  const named = own && nameLine(checked.appName) !== undefined;
  return (
    <Choice
      lead={named ? "Allow" : "Allow the app at"}
      exact={named ? checked.appName : checked.address}
      named={named}
      notes={named ? [ownAppLine(checked.address)] : own ? [`${OWN_APP}.`] : [whereLine(checked.address), nameLine(checked.appName)]}
      caution={own ? OWN_APP_CAUTION : undefined}
      email={checked.email}
      token={checked.token}
      subject={() => ({ request: Object.fromEntries(new URLSearchParams(window.location.search)) })}
      library={checked.library}
      onAnswer={(answer) => {
        // Not now for an app at a public address: the browser stays here.
        if (!("to" in answer)) return setDeclined(true);
        setLeaving(answer.to);
        window.location.assign(answer.to);
      }}
    />
  );
}

/** A code as it is typed: its letters in upper case, with the dash after the fourth. */
function typedCode(raw: string): string {
  const letters = [...raw.toUpperCase()].filter((c) => /[A-Z]/.test(c)).slice(0, USER_CODE_LENGTH).join("");
  return letters.length > 4 ? showUserCode(letters) : letters;
}

interface Found {
  device: string;
  appName: string;
  token: string;
  code: string;
  /** How long before the code was typed the app asked for it, and from which country (when known). */
  askedAgoS: number;
  country?: string;
}

/** /link/code: the app shows a code, and the signed-in account types it here. */
export function CodeCard() {
  const [loaded, again] = useChecked(() => "?page=code");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [done, setDone] = useState<boolean | null>(null);
  const [fresh, setFresh] = useState(false);

  if (loaded.state === "loading") return <Waiting />;
  if (loaded.state === "unreached") return <Unreached again={again} />;
  const { checked } = loaded;
  if (!checked.ok) return <Refused problem={checked.problem} />;

  // A card with the line that is read out when it takes another's place (its heading takes the focus too).
  const withStatus = (card: React.ReactNode, text: string) => (
    <>
      {card}
      <p role="status" data-link-status className="sr-only">
        {text}
      </p>
    </>
  );

  if (done !== null) {
    return withStatus(
      <Notice
        focus
        title={done ? "Linked" : "Nothing was linked"}
        text={done ? "Go back to the app: it carries on by itself in a few seconds. You can close this page." : "You chose Not now, so your account is as it was. You can close this page, or type another code."}
      >
        {!done && (
          <Button
            variant="outline"
            className="mt-5 h-11 w-full"
            onClick={() => {
              setDone(null);
              setFound(null);
              setCode("");
            }}
          >
            Type another code
          </Button>
        )}
      </Notice>,
      "",
    );
  }

  if (found) {
    return withStatus(
      <Choice
        focus
        lead="Allow the app with the code"
        exact={found.code}
        notes={[nameLine(found.appName), askedLine(found.askedAgoS, found.country)]}
        email={checked.email}
        token={found.token}
        subject={() => ({ device: found.device })}
        library={false}
        onAnswer={(answer) => "allowed" in answer && setDone(answer.allowed)}
        onEnded={() => {
          setFound(null);
          setCode("");
          setFresh(true);
        }}
      />,
      "Code found.",
    );
  }

  // Sent once all 8 letters are there; whether it is a code that waits is the server's answer.
  const letters = code.replace(/-/g, "");
  const whole = letters.length === USER_CODE_LENGTH ? letters : null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !whole) return;
    setBusy(true);
    setError(null);
    setFresh(false);
    try {
      const res = await fetch("/link/code/check", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ code: whole }) });
      const body = (await res.json().catch(() => null)) as {
        ok?: unknown;
        device?: unknown;
        appName?: unknown;
        askedAgoS?: unknown;
        country?: unknown;
        token?: unknown;
        error?: unknown;
        code?: unknown;
      } | null;
      setBusy(false);
      if (res.ok && typeof body?.device === "string" && typeof body.token === "string") {
        return setFound({
          device: body.device,
          token: body.token,
          appName: typeof body.appName === "string" ? body.appName : DEFAULT_APP_NAME,
          code: showUserCode(whole),
          askedAgoS: typeof body.askedAgoS === "number" ? body.askedAgoS : 0,
          ...(typeof body.country === "string" && { country: body.country }),
        });
      }
      if (body?.code === "sign-in") return window.location.reload();
      setError(typeof body?.error === "string" ? body.error : UNREACHED);
    } catch {
      setBusy(false);
      setError(UNREACHED);
    }
  };

  const words = fresh ? LINK_REFUSALS.code : null;
  return withStatus(
    <form onSubmit={submit} className={CARD}>
      <Mark />
      <h1 className="font-heading text-[26px] leading-tight text-balance">{words?.title ?? "Link an app with a code"}</h1>
      <p className="mt-2 text-[14px] leading-relaxed text-pretty text-muted-foreground">{words?.text ?? "Type the code the app shows. It has 8 letters."}</p>
      <p data-link-caution className="mt-3 text-[13px] leading-relaxed text-pretty">
        {CODE_CAUTION}
      </p>
      <Input
        id="link-code"
        name="code"
        aria-label="Code"
        autoFocus
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        inputMode="text"
        placeholder={showUserCode(USER_CODE_ALPHABET.slice(0, USER_CODE_LENGTH))}
        value={code}
        onChange={(e) => {
          setCode(typedCode(e.target.value));
          setError(null);
        }}
        maxLength={USER_CODE_LENGTH + 4}
        className="mt-5 h-12 text-center font-mono text-[20px] tracking-[0.18em] placeholder:text-muted-foreground/40"
        aria-invalid={!!error}
        aria-describedby={error ? "link-code-error" : undefined}
      />
      <div aria-live="polite">
        {error && (
          <p id="link-code-error" role="alert" className="mt-2 text-[13px] text-destructive">
            {error}
          </p>
        )}
      </div>
      <Button type="submit" className="mt-4 h-11 w-full" disabled={!whole || busy}>
        {busy && <Loader2 className="animate-spin" />} Continue
      </Button>
      <p className="mt-4 text-center text-[12px] break-words text-muted-foreground">
        Signed in as {checked.email}.{" "}
        <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => void signInAsAnother()}>
          Use another account
        </button>
      </p>
    </form>,
    words?.title ?? "",
  );
}
