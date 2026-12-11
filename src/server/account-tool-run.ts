import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { ACTIVE_RUNS_CODE, CONNECT_GPU_HEADER, GUEST_HEADER, GUEST_RUN_MESSAGE, ownGpuToolMessage } from "@/lib/guest-access";
import { ANY_ANGLE } from "@/lib/catalog/any-angle";
import { graphLoras as h3GraphLoras } from "@/lib/catalog/character-swap";
import { pikaFlexGraphLoras } from "@/lib/catalog/pika-flex";
import { regenerateGraphLoras } from "@/lib/catalog/regenerate";
import type { GenerationRequest, MediaKind } from "@/lib/catalog/types";
import { missingFilesMessage, type MissingFiles } from "@/lib/missing-files";
import { restoreGraphLoras } from "@/lib/restore-graph";
import { ADD_KEY_HEADER } from "@/lib/your-keys";
import { ACCOUNT_LIMITS, ACCOUNT_MESSAGES, accountTotalBytes, accountUsage, diskHasRoom, filesFullMessage } from "./account-files";
import { accountInputProblem } from "./account-inputs";
import { checkAccountLoras } from "./account-loras";
import { requestViewer, type Account } from "./auth";
import { accountRun, AccountRunError, asAccount, asVisitor, outputKind, previewChained, type AccountRunRefusal } from "./generations";
import { holdsOn, type Quote } from "./billing";
import { queueRelease } from "./billing-outbox";
import { gateGeneration, GPU_SETUP_HEADER } from "./gpu/gate";
import { gpuTargetFor } from "./gpu/target";
import { runOnPool } from "./hosted";
import { decideToolPlace, GUEST_PLAN, lateRefusal, madeRunProblem, moderateRun, policyWait, poolMayTake, poolOutputsCap, readWishes, reservePool, toolPoolQuote, type PlaceWish, type PoolLine, type Refusal, type ReserveFacts, type ReserveWait, type ToolPoolRun } from "./hosted-run";
import { cancelGeneration, captureRun } from "./generations";
import { AdmitRefused, admitRun, clientAddress, closeAdmission, forgetAdmission, openAdmission, ownActiveRuns, poolLimitPlan, type AdmitPlan } from "./pool-limits";
import { heldGuessMs, holdRun, holdShape } from "./pool-holds";
import { hit, unhit } from "./rate";
import { withRunStamp, type RunStamp } from "./run-stamp";
import { once } from "./shorts-schemas";
import { ShortsError } from "./shorts";
import { hostedRunsOn } from "./hosted-switch";
import { warmInputs } from "./storage";
import { answerPress, claimPress, pressTry, releasePress, toolPressKey, toolPressSeen, type Press, type PressAnswer, type PressClaim } from "./run-requests";
import { limitWords } from "@/lib/limit-words";

/**
 * A tool's run for a signed-in account (public sign-up): Genjutsu first, then the other tools that plan a run as a
 * pipeline of ordinary generations (createGenerations / createPipeline). It makes the checks POST /api/generations makes
 * for a studio run, for every step of the tool's plan, before anything is queued:
 *
 * - room on the server and in the account's files, its runs going at once and its runs an hour (one tool run is one run:
 *   its steps share a batch);
 * - only its own files (uploads and results) or Fuobe's published example files (account-inputs.ts);
 * - each step's provider is one the account has: its own ComfyUI ("Your GPU") or its own fal.ai or Replicate key
 *   ("Your keys"); never the install's GPU, keys or AI helper (accountRun: 403 connect-gpu, add-key or own-gpu-tool);
 * - the GPU pre-flight on its own ComfyUI (409 gpu-setup with the guided fix), and the LoRAs a step adds (409
 *   comfy_missing_model);
 * - the moderation service's check, when one is set (hosted-run.ts moderateRun);
 * - a 3D model on the account's own GPU or key (model3dAllowed): its finish runs on this server under its limits. On this
 *   install's GPUs the gate offers one only where a worker finishes it (hosted-run.ts poolGate).
 *
 * Then the tool's own start runs inside asAccount (tenant.ts): every generation it creates is stamped as the account's,
 * reads only its files and goes to its GPU or key. Where a run goes is decided in one place (`placeOf`): with hosted
 * runs off, always the account's own GPU or key. With them on (FUOBE_HOSTED_RUNS=1), placeOf may put the whole run on
 * this install's GPUs instead, through the same gate as a studio run (hosted-run.ts decideToolPlace): the policy's
 * limits, one hold for the whole run priced from every step, and every row stamped for there (runOnPool). The checks of
 * the account's own GPU above (its provider, the pre-flight, its LoRAs) then don't apply.
 *
 * The owner's runs never come here: a route runs them as before.
 */

/** Who is asking: the owner, a signed-in account, or a guest (who signs up first). */
export type ToolViewer = { kind: "owner" } | { kind: "account"; account: Account } | { kind: "guest" };

export const toolViewer = (request: Request): ToolViewer => requestViewer(request) as ToolViewer;

const NO_STORE = { "Cache-Control": "no-store" };

/** A guest's run: the "Create a free account to run this" card (the proxy answers it first; this is the route's own). */
export const guestRun = () => Response.json({ error: GUEST_RUN_MESSAGE }, { status: 401, headers: { [GUEST_HEADER]: "1", ...NO_STORE } });

/** A tool (or a step of one) that doesn't run on an account's own GPU or key: one answer, no sign-up card. */
export const ownGpuTool = () => Response.json({ error: ownGpuToolMessage(hostedRunsOn()), code: "own-gpu-tool" }, { status: 403, headers: NO_STORE });

/**
 * Run `fn` as the viewer's work: the owner's as it is; an account's inside asAccount (its files, its runs, its GPU, its
 * keys and its engine mode). A guest has no work of its own: asVisitor (the open engine, no GPU, no demo).
 */
export function asViewer<T>(v: ToolViewer, fn: () => T): T {
  if (v.kind === "owner") return fn();
  return v.kind === "account" ? asAccount(v.account.id, fn) : asVisitor(null, fn);
}

/**
 * Before a tool's checks or its price: the first bytes and header facts of the files a request names that are kept in
 * S3-compatible storage are fetched now, as the viewer, without holding up the server, so the checks that follow find
 * them in memory (storage.ts warmInputs). A guest's are left to the checks. With every file on this disk it does nothing.
 */
export async function warmFor(v: ToolViewer, inputs: unknown): Promise<void> {
  if (v.kind !== "guest") await asViewer(v, () => warmInputs(inputs));
}

/**
 * A tool's price check as the asker's run would go: the owner's as always; an account's as its own run (its GPU, its
 * keys, so a paid model on its own key is priced too); a guest's on the open engine with no GPU and no demo. Unlike
 * visitor.ts priceAs (a studio's price check for a visitor, always the open engine), an account with its own key prices
 * the cloud engine. A price check never calls a GPU: the planners read files' headers only.
 */
export function priceAsRun<T>(request: Request, fn: () => T): T {
  return asViewer(toolViewer(request), fn);
}

/** A refused run, kept as its parts so a repeat of the same request id gets its own copy of the answer. `held`: refused after its hold was made. */
class Refused {
  constructor(
    readonly answer: PressAnswer,
    readonly held: boolean,
  ) {}
}

const asAnswer = async (r: Response): Promise<PressAnswer> => ({ status: r.status, headers: [...r.headers], text: await r.text() });
const fromAnswer = (a: PressAnswer): Response => new Response(a.text, { status: a.status, headers: a.headers });

/**
 * The press of Run a tool's run belongs to (onceForAccount), with hosted runs on: its account and key (run-requests.ts),
 * and its try once startOnPool has claimed it for a run on this install's GPUs (`tries`). Null key: a run with no id
 * from its page. A run on the account's own GPU or key never claims it, so nothing of it is kept.
 */
const PRESS = new AsyncLocalStorage<{ accountId: string; key: string | null; tries: number | null }>();

/** How long a resend waits for its press to be answered by another server process, before it says it is starting. */
const PRESS_WAIT_MS = 30_000;

/** A resend whose press another server process is still starting, after PRESS_WAIT_MS. */
const STARTING: PressAnswer = {
  status: 409,
  headers: [
    ["content-type", "application/json"],
    ["cache-control", "no-store"],
    ["retry-after", "5"],
  ],
  text: JSON.stringify({ error: "This run is starting. It shows in your runs in a moment.", code: "press-starting" }),
};

/**
 * A press of a tool's Run as another server process left it (run-requests.ts): its answer (waiting for it while that
 * process starts it), STARTING when it is still being started after PRESS_WAIT_MS, or null when there is none to give.
 * `look` reads it, or claims it for this call.
 */
async function awaitPress(look: () => PressClaim | null): Promise<Extract<PressClaim, { kind: "claimed" }> | PressAnswer | null> {
  const until = Date.now() + PRESS_WAIT_MS;
  let seen = look();
  while (seen?.kind === "starting") {
    if (Date.now() > until) return STARTING;
    await new Promise((r) => setTimeout(r, 250));
    seen = look();
  }
  if (!seen) return null;
  return seen.kind === "done" ? seen.answer : seen;
}

/**
 * An account's tool run once per client request id (shorts-schemas.ts once): a repeat of the id (a second click that got
 * through, a retried POST) gets the first run, and never another account's. With hosted runs on, a press whose run goes
 * to this install's GPUs is kept in the database too (run-requests.ts), so a repeat that reaches another server process
 * gets it as well, and the run asks the billing service for one hold however often it is sent. A refusal isn't kept:
 * sent again (after the account connects its GPU, say), the run is checked again; one refused after its hold was made
 * (and given back) is a new try then, with a new hold. A run on the account's own GPU or key keeps nothing, as before.
 * An id given as a PoolPress (poolPress, pressIdOf) is kept for a run on this install's GPUs only: on the account's own
 * GPU or key each send of it makes its run, as it did before the page sent one. `ok` turns the started run into the
 * route's answer.
 */
export async function onceForAccount<T>(
  account: Account,
  scope: string,
  id: string | PoolPress | undefined,
  fn: () => Promise<AccountToolResult<T>>,
  ok: (r: { value: T; gpuWarning?: string }) => Response,
): Promise<Response> {
  const poolOnly = typeof id === "object";
  const sent = poolOnly ? id.poolOnly : id;
  const key = sent && hostedRunsOn() ? toolPressKey(scope, sent) : null;
  const attempt = async (): Promise<PressAnswer> => {
    // A press another server process answered (or is starting) is that answer.
    const before = key ? await awaitPress(() => toolPressSeen(account.id, key)) : null;
    // (Still starting there: said, and never kept as this press's answer here.)
    if (before === STARTING) throw new Refused(STARTING, false);
    if (before) return before as PressAnswer;
    const press = { accountId: account.id, key, tries: null as number | null };
    try {
      const out = await PRESS.run(press, fn);
      const answer = out.ok ? await asAnswer(ok(out)) : null;
      if (key && press.tries !== null) {
        if (answer) answerPress(account.id, key, answer);
        else releasePress(account.id, key, press.tries, !out.ok && !!out.held);
      }
      if (answer) return answer;
      throw new Refused(await asAnswer((out as Extract<AccountToolResult<T>, { ok: false }>).response), !out.ok && !!out.held);
    } catch (e) {
      if (key && press.tries !== null && !(e instanceof Refused)) releasePress(account.id, key, press.tries, false);
      throw e;
    }
  };
  try {
    // (Once per server process for every run: a plain id only. A PoolPress is kept by the database alone, for a run on
    // this install's GPUs.)
    return fromAnswer(await once(`${scope}:acct:${account.id}`, poolOnly ? undefined : sent, attempt));
  } catch (e) {
    if (e instanceof Refused) return fromAnswer(e.answer);
    throw e;
  }
}

/**
 * Claim the tool's press for its run on this install's GPUs (startOnPool), once that is where it goes: its try for the
 * reserve, or the answer another server process gave it (or STARTING). Nothing to claim (no id, hosted runs off): null.
 */
async function claimToolPress(): Promise<{ press: Press } | { answer: PressAnswer } | null> {
  const p = PRESS.getStore();
  if (!p?.key) return null;
  const { accountId, key } = p;
  const got = await awaitPress(() => claimPress(accountId, key));
  if (!got) return null;
  if (!("kind" in got)) return { answer: got };
  p.tries = got.tries;
  return { press: pressTry(accountId, key, got.tries) };
}

/** A page's id for a press of Run, as a tool's body carries it beside its own fields (`requestId`), or none. */
export function requestIdOf(body: unknown): string | undefined {
  const v = (body as { requestId?: unknown } | null)?.requestId;
  return typeof v === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : undefined;
}

/** The header a page sends its id for a press of Run in, for a tool whose body has no field for it. */
export const PRESS_HEADER = "x-request-id";

/**
 * A page's id for a press of Run that keeps the run once on this install's GPUs only (onceForAccount): for a tool whose
 * route made a run for every send before its page sent an id. A run on the account's own GPU or key is made as before.
 */
export type PoolPress = { readonly poolOnly: string | undefined };

/** A press id kept for a run on this install's GPUs only (PoolPress). */
export const poolPress = (id: string | undefined): PoolPress => ({ poolOnly: id });

/** A page's id for a press of Run, from the request's PRESS_HEADER (kept for a run on this install's GPUs only), or none. */
export const pressIdOf = (request: Request): PoolPress => poolPress(requestIdOf({ requestId: request.headers.get(PRESS_HEADER) }));

/**
 * An account's runs going now (queued or running) that the studio's own limit of runs at once counts, counted as runs: a
 * run's jobs and steps share a batch, and a run let in whose rows are still being made counts too. With hosted runs on,
 * its runs on its own GPU or key, and its light work (pool-limits.ts ownActiveRuns).
 */
export const activeAccountRuns = (accountId: string): number => ownActiveRuns(accountId);

/** A request body over what an account's run may weigh (its files are uploaded first): 413 before it is read. */
export function bodyTooBig(request: Request): Response | null {
  return Number(request.headers.get("content-length") ?? 0) > ACCOUNT_LIMITS.runBodyBytes ? refuse(413, ACCOUNT_MESSAGES.bodyTooBig) : null;
}

const refuse = (status: number, error: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  Response.json({ error, ...extra }, { status, headers: { ...NO_STORE, ...headers } });

/** An account's step that can't go where it was planned: Connect your GPU, Add your key (the client opens either). */
export function refusalResponse(r: AccountRunRefusal): Response {
  const headers: Record<string, string> = r.code === "connect-gpu" ? { [CONNECT_GPU_HEADER]: "1" } : r.code === "add-key" && r.provider ? { [ADD_KEY_HEADER]: r.provider } : {};
  return refuse(403, r.error, { code: r.code, ...(r.provider && { provider: r.provider }) }, headers);
}

/** One step of a tool's plan: the request it will create, and how many earlier steps it waits for (their outputs go in). */
export interface ToolStep {
  request: GenerationRequest;
  /** Earlier steps it waits for (createPipeline's `after`): 0 for a step that starts at once. */
  deps?: number;
}

/**
 * Where an account's tool run goes: its own GPU or key ("own", as always), this install's GPUs ("pool", hosted runs: the
 * whole run's decision, policy and price, hosted-run.ts decideToolPlace), or a refusal in the price check's words.
 */
export type ToolPlace = { kind: "own" } | ({ kind: "pool" } & ToolPoolRun) | { kind: "refuse"; refusal: Refusal };

/**
 * Whether a run placed on the account's own GPU or key may make a 3D model: always, finished on this server under the
 * account's own limits (model3d-finish.ts). A run on this install's GPUs never comes here: the gate (hosted-run.ts
 * poolGate) lets a 3D model there only where a worker's CPU slot finishes it.
 */
export const model3dAllowed = (place: Pick<ToolPlace, "kind">): boolean => place.kind === "own";

/**
 * Where this run goes. The one place a tool run's placement is decided, as decidePlace decides a studio run's: with
 * hosted runs off (FUOBE_HOSTED_RUNS unset), or asked for its own GPU, always the account's own GPU or key. On, every
 * step goes through the same gate as a studio run (hosted-run.ts toolGate); runAccountTool then holds the run's price
 * once and starts it inside runOnPool and its stamp.
 */
export async function placeOf(account: Account, steps: ToolStep[], wish?: PlaceWish): Promise<ToolPlace> {
  return decideToolPlace(account, steps, wish);
}

/**
 * A tool's price check (`?preview=1` or its estimate route) on this install's GPUs: `{ place: "pool", quote, line }` to
 * add to the tool's own answer, or null when the run wouldn't go there (the tool prices it as today). `plan` gives the
 * run's steps as the viewer's run plans them; a plan that can't be made prices nothing here (the tool says why).
 */
export async function toolPriceCheck(
  request: Request,
  plan: () => ToolStep[] | Promise<ToolStep[]>,
  wish?: PlaceWish,
): Promise<{ place: "pool"; quote: Quote; line: PoolLine } | null> {
  const v = toolViewer(request);
  if (v.kind === "owner") return null;
  const account = v.kind === "account" ? v.account : null;
  wish ??= headerWishes(request).place;
  if (!poolMayTake(account, wish)) return null;
  let steps: ToolStep[];
  try {
    steps = account ? await planAs(account, plan, wish) : await runOnPool(GUEST_PLAN, plan);
  } catch {
    return null;
  }
  const q = await toolPoolQuote(account, steps, wish, { addr: () => clientAddress(request) });
  return q && { place: "pool", quote: q.quote, line: q.line };
}

/**
 * What a tool's run carries beside the tool's own fields (hosted-run.ts readWishes): the place the client prefers and
 * the price it showed before Run, from its body or, for a tool whose body has no field for them, its headers
 * (RUN_PLACE_HEADER, RUN_SHOWN_HEADER). Read from a copy, before the route reads the body itself.
 */
export async function toolWishes(request: Request): Promise<{ place?: PlaceWish; shown?: { amount: number; priceVersion: string } | null }> {
  const raw = await request
    .clone()
    .json()
    .catch(() => null);
  const { wish, shown } = readWishes(raw, request.headers);
  return { ...(wish && { place: wish }), shown };
}

/**
 * The place and price a run carries in its headers only (RUN_PLACE_HEADER, RUN_SHOWN_HEADER): what runAccountTool and
 * a tool's price check read when the route passed none, so a tool that reads its body itself needs no change for them.
 */
export function headerWishes(request: Request): { place?: PlaceWish; shown: { amount: number; priceVersion: string } | null } {
  const { wish, shown } = readWishes(null, request.headers);
  return { ...(wish && { place: wish }), shown };
}

/**
 * A tool's plan as the account's own run plans it (its GPU, its keys), as always. When that can't be made (no GPU or
 * key of its own to plan it on) and the run could go to this install's GPUs, it is planned as a run there instead; the
 * first plan's refusal stands when neither can be made.
 */
async function planAs(account: Account, plan: () => ToolStep[] | Promise<ToolStep[]>, wish: PlaceWish | undefined): Promise<ToolStep[]> {
  try {
    return await asAccount(account.id, plan);
  } catch (e) {
    if (!poolMayTake(account, wish)) throw e;
    try {
      return await runOnPool(account.id, plan);
    } catch {
      throw e;
    }
  }
}

export interface AccountToolRun<T> {
  /** The tool, for the run limit's key and the logs ("genjutsu"). */
  tool: string;
  /** Every file the request names (its clip, pictures, masks…): only the account's own, or Fuobe's example files. */
  files: (string | null | undefined)[];
  /**
   * The run's steps, planned as the account (inside asAccount): what will be created, for the provider, pre-flight and
   * LoRA checks. Throw a ShortsError (its status) or an Error (422) to refuse with its words.
   */
  plan: () => ToolStep[] | Promise<ToolStep[]>;
  /** Creates the run (inside asAccount, after every check): createGenerations / createPipeline, nothing else. */
  start: () => T | Promise<T>;
  /** `gpuCheck: "skip"` from the request (the pre-flight's "Run anyway"). */
  skipGpuCheck?: boolean;
  /** The place the client prefers (hosted-run.ts readWishes): "own", "pool", or none. */
  place?: PlaceWish;
  /** The price the client showed before Run (hosted-run.ts readWishes). */
  shown?: { amount: number; priceVersion: string } | null;
  /**
   * A run made only on this install's GPUs (hosted runs): wherever else it would go (the account's own GPU or key,
   * hosted runs off), it is refused as a tool that isn't available here, as before.
   */
  poolOnly?: boolean;
  /**
   * The run as it is made on this install's GPUs, for a tool that spreads the outputs a person picks over separate jobs
   * of one output each (the palette lock): no more than `cap` of them, the most a run there makes at once, as a studio
   * run there is cut to it. Planned, placed and priced again as it is cut.
   */
  forPool?: (cap: number) => Pick<AccountToolRun<T>, "plan" | "start">;
}

/** A tool's run: started, or refused (`held`: after its hold on this install's GPUs was made, which goes back). */
export type AccountToolResult<T> = { ok: true; value: T; gpuWarning?: string } | { ok: false; response: Response; held?: boolean };

type Planned = { step: ToolStep; p: ReturnType<typeof previewChained> };

/**
 * The LoRA files the run's ComfyUI steps load that the account's ComfyUI doesn't have (call it inside asAccount): each
 * step's added LoRAs and the ones its graph loads itself, as accountLoraFix reads them for a studio run. Null when
 * nothing is missing, or its list couldn't be read.
 */
async function missingLoras(planned: Planned[]): Promise<MissingFiles | null> {
  const items: MissingFiles["items"] = [];
  let workflowId: string | undefined;
  for (const { step, p } of planned) {
    if (p.route.provider !== "comfyui") continue;
    const extra = step.request.params?.extra;
    const needs = [...p.loras.applied, ...h3GraphLoras(p.route.endpoint, extra), ...restoreGraphLoras(p.route.endpoint, extra), ...regenerateGraphLoras(p.route.endpoint, extra), ...pikaFlexGraphLoras(p.route.endpoint, extra)];
    const f = await checkAccountLoras(needs, p.route.endpoint);
    if (!f) continue;
    workflowId ??= f.workflowId;
    for (const i of f.items) if (!items.some((x) => x.file === i.file)) items.push(i);
  }
  return items.length ? { code: "comfy_missing_model", ...(workflowId && { workflowId }), items } : null;
}

const CLIP = /\.(mp4|mov|webm|mkv|avi)$/i;
const SOUND = /\.(mp3|wav|ogg|flac|m4a)$/i;

/** A run's files by kind (by their stored names), for the moderation service. */
function filesAsInputs(files: string[]): GenerationRequest["inputs"] {
  const videos = files.filter((f) => CLIP.test(f));
  const audios = files.filter((f) => SOUND.test(f));
  const images = files.filter((f) => !videos.includes(f) && !audios.includes(f));
  return { ...(images.length && { images }), ...(videos.length && { videos }), ...(audios.length && { audios }) };
}

/** A user-facing error while planning or starting: its status (ShortsError), the account's refusal, or a 422. */
function errorResponse(e: unknown): Response {
  if (e instanceof AccountRunError) return refusalResponse(e.refusal);
  if (e instanceof ShortsError) return refuse(e.status, e.message);
  return refuse(422, (e as Error).message || "Something went wrong. Please try again.");
}

/**
 * Check and start an account's tool run (see the header). The answer is the tool's own value, or the response that
 * refuses it. Nothing is queued unless every check passed; a refused run doesn't count against the account's hour.
 */
export async function runAccountTool<T>(request: Request, account: Account, asked: AccountToolRun<T>): Promise<AccountToolResult<T>> {
  const id = account.id;
  // The place and price the route didn't pass come from the request's headers (a tool that reads its body itself). A
  // price the route passed as none (toolWishes: the body and the header said two) stays none.
  const sent = headerWishes(request);
  const run: AccountToolRun<T> = { ...asked, place: asked.place ?? sent.place, shown: asked.shown !== undefined ? asked.shown : sent.shown };
  const no = (response: Response): AccountToolResult<T> => ({ ok: false, response });
  // A run made only on this install's GPUs, that can't go there (hosted runs off, its own GPU first): as before.
  if (run.poolOnly && !poolMayTake(account, run.place)) return no(ownGpuTool());
  if (!diskHasRoom()) return no(refuse(503, ACCOUNT_MESSAGES.diskLow));
  if (accountUsage(id).total >= accountTotalBytes(id)) return no(refuse(413, filesFullMessage(id)));
  // The studio's own limits of runs at once and an hour: with hosted runs off, on every run, checked first, as always;
  // with them on, on a run on its own GPU or key only (one on this install's GPUs meets the policy's limits instead),
  // checked once its place is known.
  const ownFirst = !hostedRunsOn();
  let rated = false;
  const ownLimits = (): Response | null => {
    if (activeAccountRuns(id) >= ACCOUNT_LIMITS.activeRuns) return refuse(429, ACCOUNT_MESSAGES.activeRuns, { code: ACTIVE_RUNS_CODE }, { "Retry-After": "30" });
    const rate = hit(`run:${id}`, ACCOUNT_LIMITS.runsPerHour, 60 * 60_000);
    if (!rate.ok) return refuse(429, limitWords("runs", rate.retryAfterS), {}, { "Retry-After": String(rate.retryAfterS) });
    rated = true;
    return null;
  };
  if (ownFirst) {
    const over = ownLimits();
    if (over) return no(over);
  }
  /** A refused run gives its count of the hour back. */
  const unrate = () => {
    if (rated) unhit(`run:${id}`);
    rated = false;
  };
  // From here a refusal gives the run back to the hour.
  const back = (response: Response): AccountToolResult<T> => {
    unrate();
    return no(response);
  };
  // Only files it uploaded here, or its own results (no links, no data: URIs, nobody else's).
  const files = run.files.filter((f): f is string => typeof f === "string" && f.length > 0);
  const problem = files.length ? accountInputProblem({ inputs: { images: files } }, id) : null;
  if (problem) return back(refuse(problem.status, problem.error, { code: problem.code }));
  await warmFor({ kind: "account", account }, files);
  let steps: ToolStep[];
  try {
    steps = await planAs(account, run.plan, run.place);
  } catch (e) {
    return back(errorResponse(e));
  }
  if (!steps.length) return back(refuse(422, "Nothing to run yet."));
  const place = await placeOf(account, steps, run.place);
  if (place.kind === "refuse") return back(refuse(place.refusal.status, place.refusal.body.error, place.refusal.body, place.refusal.headers));
  if (run.poolOnly && place.kind !== "pool") return back(ownGpuTool());
  if (place.kind === "pool" && run.forPool) {
    // Cut to the most a run there makes at once, then planned and placed again as it will be made (there, or refused).
    const cut = run.forPool(poolOutputsCap(place.policy));
    let cutSteps: ToolStep[];
    try {
      cutSteps = await runOnPool(id, cut.plan);
    } catch (e) {
      return back(errorResponse(e));
    }
    if (!cutSteps.length) return back(refuse(422, "Nothing to run yet."));
    const there = await placeOf(account, cutSteps, "pool");
    if (there.kind === "refuse") return back(refuse(there.refusal.status, there.refusal.body.error, there.refusal.body, there.refusal.headers));
    if (there.kind !== "pool") return back(ownGpuTool());
    return startOnPool(request, account, { ...run, ...cut }, cutSteps, files, there, back, { limits: ownLimits, unrate });
  }
  if (place.kind === "pool") return startOnPool(request, account, run, steps, files, place, back, { limits: ownLimits, unrate });
  // On its own GPU or key, with hosted runs on: the studio's own limits, now that its place is known.
  if (!ownFirst) {
    const over = ownLimits();
    if (over) return no(over);
  }
  let gpuWarning: string | undefined;
  let kind: MediaKind = "video";
  let onKey = false;
  try {
    // Each step's provider must be one the account has; a 3D model only where model3dAllowed says.
    const planned: Planned[] = steps.map((s) => ({ step: s, p: asAccount(id, () => previewChained(s.request, s.deps ?? 0)) }));
    for (const provider of new Set(planned.map((x) => x.p.route.provider))) {
      const own = accountRun(id, provider, "submit");
      if ("error" in own) return back(refusalResponse(own));
    }
    if (!model3dAllowed(place) && planned.some(({ p }) => outputKind(p.op, p.model) === "model3d" && p.model.id !== ANY_ANGLE.buildModel)) return back(ownGpuTool());
    // GPU pre-flight on its own ComfyUI: a step sure to fail for something missing stops the run with the plan that
    // fixes it (never when the check is unknown). Each workflow once.
    const target = gpuTargetFor(request, "read");
    const seen = new Set<string>();
    for (const { step, p } of planned) {
      if (p.route.provider !== "comfyui" || seen.has(p.route.endpoint)) continue;
      seen.add(p.route.endpoint);
      const gate = await gateGeneration(target, { request: step.request, route: p.route, op: p.op, modelId: p.model.id, gpu: p.gpu, h3: p.h3, skip: run.skipGpuCheck, actor: id });
      if (!gate.ok) return back(refuse(409, gate.message, { code: "gpu-setup", ref: gate.ref, plan: gate.plan }, { [GPU_SETUP_HEADER]: "1" }));
      gpuWarning ??= gate.warning;
    }
    // The LoRAs its steps load (added to the request, or the graph's own) must be on its own ComfyUI: which to download,
    // before anything is queued. The same check runs again when each step is handed over.
    const fix = await asAccount(id, () => missingLoras(planned));
    if (fix) return back(refuse(409, missingFilesMessage(fix), { code: "comfy_missing_model", fix }));
    const last = planned[planned.length - 1].p;
    kind = outputKind(last.op, last.model);
    onKey = planned.some(({ p }) => p.route.provider !== "comfyui");
  } catch (e) {
    return back(errorResponse(e));
  }
  // The moderation service's check (none set: nothing is checked), on the run's words and its files.
  const mod = await moderateRun(account, checkedRequest(steps, files), null, "own", { kind, place: onKey ? "own-key" : "own-gpu" });
  if (!mod.ok) return back(refuse(mod.refusal.status, mod.refusal.body.error, mod.refusal.body, mod.refusal.headers));
  const stamp: RunStamp | null = mod.checkOutputs ? { checkOutputs: true } : null;
  // Counted again just before the run is stored, with nothing awaited in between.
  if (activeAccountRuns(id) >= ACCOUNT_LIMITS.activeRuns) return back(refuse(429, ACCOUNT_MESSAGES.activeRuns, { code: ACTIVE_RUNS_CODE }, { "Retry-After": "30" }));
  try {
    const value = await asAccount(id, () => (stamp ? withRunStamp(stamp, run.start) : run.start()));
    return { ok: true, value, ...(gpuWarning && { gpuWarning }) };
  } catch (e) {
    return back(errorResponse(e));
  }
}

/** What the moderation service checks of a tool's run: its words (every step's, once each) and its files. */
function checkedRequest(steps: ToolStep[], files: string[]): GenerationRequest {
  const first = steps.find((s) => !s.deps) ?? steps[0];
  const words = steps.map((s) => s.request.prompt?.trim()).filter(Boolean);
  return { ...first.request, prompt: [...new Set(words)].join("\n").slice(0, 8000), inputs: filesAsInputs(files) };
}

const isThenable = (v: unknown): v is PromiseLike<unknown> => !!v && typeof (v as { then?: unknown }).then === "function";

/**
 * A tool run on this install's GPUs (placeOf said "pool"): the policy's limits on runs there (never for light work
 * only), the moderation service's check, one hold for the whole run priced from every step (none for light work: free),
 * then the run made as the account's run there (runOnPool, every row stamped with its place and hold) and counted in
 * the same transaction (admitRun). Every row it makes is checked again before anything is sent (madeRunProblem): against
 * the policy, and against what the run was priced and held for (its jobs, its outputs at once, light work only). A row
 * that doesn't match stops the whole run: its rows are stopped, and their reports close its hold (a run that made no
 * row gives its hold back). Its own GPU's checks (the pre-flight, its LoRAs) don't apply here.
 */
async function startOnPool<T>(
  request: Request,
  account: Account,
  run: AccountToolRun<T>,
  steps: ToolStep[],
  files: string[],
  pool: Extract<ToolPlace, { kind: "pool" }>,
  back: (response: Response) => AccountToolResult<T>,
  own: { limits: () => Response | null; unrate: () => void },
): Promise<AccountToolResult<T>> {
  const id = account.id;
  const pressedAt = Date.now();
  const addr = clientAddress(request);
  // Light work only (free, on this install's CPU) keeps the studio's own limits of runs at once and an hour.
  if (pool.light) {
    const over = own.limits();
    if (over) return back(over);
  }
  // The policy's limits: past one it can wait out, the run is taken and waits to enter the line (when the policy says so);
  // only a press past the cap on runs waiting is refused.
  const plan = pool.light ? null : poolLimitPlan(id, pool.policy, addr);
  if (plan && "refuse" in plan) {
    const over = plan.refuse;
    return back(refuse(over.status, over.error, { code: over.code }, { "Retry-After": String(over.retryAfterS) }));
  }
  const kind = outputKind(pool.main.planned.op, pool.main.planned.model);
  const mod = await moderateRun(account, checkedRequest(steps, files), null, "pool", { kind, place: "pool" });
  // While runs here wait for the services (the policy says so), one the moderation service didn't answer for is taken,
  // and checked before it enters the line (as a studio's run is).
  let unchecked = false;
  if (!mod.ok) {
    if (!pool.light && holdsOn(pool.policy) && mod.refusal.body.code === "paused") unchecked = true;
    else return back(refuse(mod.refusal.status, mod.refusal.body.error, mod.refusal.body, mod.refusal.headers));
  }
  const checkOutputs = mod.ok && mod.checkOutputs;
  // The press of Run, kept from here (run-requests.ts): another server process may have started or answered it meanwhile.
  const claim = await claimToolPress();
  if (claim && "answer" in claim) return back(fromAnswer(claim.answer));
  let stamp: RunStamp;
  // Why the run waits for the billing service, when it does, and what its reserve then sends.
  let wait: ReserveWait | undefined;
  let facts: ReserveFacts | undefined;
  if (pool.light) stamp = { place: "pool", light: true, ...(checkOutputs && { checkOutputs: true }), ...policyWait(pool.policy) };
  else {
    // One hold per try of a press of Run: every send of the try asks for it by the same request id.
    const limit = plan && "hold" in plan ? { reason: plan.hold, ...(plan.startAt !== undefined && { startAt: plan.startAt }) } : undefined;
    const held = await reservePool(account, pool.main.req, pool.main.planned, run.shown ?? null, checkOutputs, pool.steps, claim?.press ?? null, pool.policy, { heldMs: heldGuessMs(limit) });
    if (!held.ok) return back(refuse(held.refusal.status, held.refusal.body.error, held.refusal.body, held.refusal.headers));
    stamp = held.stamp;
    wait = held.wait;
    facts = held.facts;
  }
  const release = () => {
    if (stamp.hold) queueRelease(stamp.hold);
  };
  /** Refused from here on: after its hold was made, when one was (it goes back). */
  const refused = (response: Response): AccountToolResult<T> => ({ ...back(response), ...(stamp.hold && { held: true }) });
  // A step of the run as made that these GPUs don't take: its label, which opens Connect your GPU (lateRefusal).
  const notOffered = (error: string) => {
    const late = lateRefusal(error);
    return refuse(late.status, late.body.error, late.body, late.headers);
  };
  /**
   * What the start made: its capture (its value, and its rows, which keep coming while an awaiting start runs), its open
   * admission, and what the policy's limits decided (whether it waits to enter the line).
   */
  type Made = { cap: ReturnType<typeof captureRun<T | Promise<T>>>; open: string | null; admit: AdmitPlan };
  const now = Date.now();
  let admitted: { ok: true; value: Made } | { ok: false; refusal: { status: number; error: string; code: string; retryAfterS?: number } };
  try {
    admitted = runOnPool(id, () =>
      withRunStamp(stamp, () =>
        admitRun({ accountId: id, pool: pool.light ? null : { policy: pool.policy, addr }, now }, (admit): Made => {
          const cap = captureRun(run.start);
          // A tool that makes its rows as it goes (after an await) is checked once they are all made, below. Until then
          // it counts as a run going (and in line) for every later request, from this same locked step: requests sent
          // together can't all pass the limits while its rows aren't made yet.
          if (isThenable(cap.value)) return { cap, open: openAdmission(id, !pool.light, now), admit };
          const problem = madeRunProblem(pool, cap.ids);
          if (problem) throw new AdmitRefused({ status: 403, error: problem, code: "not-offered" });
          return { cap, open: null, admit };
        }),
      ),
    );
  } catch (e) {
    release();
    return refused(errorResponse(e));
  }
  if (!admitted.ok) {
    release();
    const r = admitted.refusal;
    return refused(r.code === "not-offered" ? notOffered(r.error) : refuse(r.status, r.error, { code: r.code }, { "Retry-After": String(r.retryAfterS ?? 30) }));
  }
  const made = admitted.value;
  const ids = made.cap.ids;
  /**
   * Stop what was made (nothing of it was sent). Each stopped row's report closes the hold (billing-outbox.ts), so the
   * hold goes back by itself only when no row was made.
   */
  const undo = () => {
    made.cap.settle();
    for (const g of ids) void cancelGeneration(g);
    if (!ids.length) release();
  };
  let value: T;
  try {
    value = await made.cap.value;
  } catch (e) {
    undo();
    return refused(errorResponse(e));
  } finally {
    // Its rows exist now and count for themselves (or none will).
    if (made.open) closeAdmission(made.open);
  }
  if (isThenable(made.cap.value)) {
    const problem = madeRunProblem(pool, ids);
    if (problem) {
      undo();
      return refused(notOffered(problem));
    }
  }
  // A start that made nothing (a tool that kept its own error, say): nothing runs, so its hold goes back, and it is not
  // one of the hour's runs.
  if (!ids.length) {
    release();
    if (!pool.light) forgetAdmission(id, now);
    own.unrate();
    return { ok: true, value };
  }
  // Past a limit it can wait out, or while the billing service doesn't answer: its tiles show "In line" now, and it
  // enters the line when its reason clears (pool-holds.ts), nothing sent until then.
  const shape = pool.light ? null : holdShape({ limit: made.admit.hold, wait, unchecked });
  if (shape) {
    holdRun({ accountId: id, rows: made.cap.rows, pressedAt, ...shape, ...(facts && { facts }) });
    made.cap.settle();
  } else made.cap.start();
  return { ok: true, value };
}
