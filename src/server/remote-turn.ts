import "server-only";
import { getModel } from "@/lib/catalog";
import { OPERATION_LABELS, type GenerationRequest } from "@/lib/catalog/types";
import { CONNECT_GPU_HEADER, OWN_SETUP_HEADER, RUN_SHOWN_HEADER } from "@/lib/guest-access";
import { ownSetupLabel } from "@/lib/own-setup";
import { LINK_HEADER, REMOTE_WORDS, decideRemotePlace, reconnecting, runOnWords, signInTo } from "@/lib/remote-place";
import { ADD_KEY_HEADER } from "@/lib/your-keys";
import { hasAppBearer, validToken, type RequestViewer } from "./auth";
import { BILLING_HEADER } from "./billing";
import { outputKind, previewGeneration } from "./generations";
import { hit } from "./rate";
import { RemoteError, linkView, remotePlaceName } from "./remote-link";
import { cardDetail, catalogTakes, remoteCatalog, remoteCheck, remoteFor, remotePick, setupOf, shownFor, type RemoteRefusal } from "./remote-place";
import { hostFiles, requestFiles, startRemoteRun, withHostFiles } from "./remote-runs";

/**
 * A run, or its check before Run, on an install with a linked Fuobe (POST /api/generations): answered here when it
 * goes there, null when it is the person's own (the route goes on as it always did).
 *
 * The page reads the answers in the shapes it already knows for a place that isn't the person's own: the check's lines
 * beside Run, the run's tile, and the card for a run that wasn't started as asked.
 */

const NO_STORE = { "Cache-Control": "no-store" };
const json = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

/** The request as the linked Fuobe takes it: what the page asked, without what this install added to it. */
function wireBody(req: GenerationRequest): Record<string, unknown> {
  const body: Record<string, unknown> = { ...req };
  for (const k of ["account", "source", "sourceName", "place"]) delete body[k];
  return body;
}

function headerShown(headers: Headers): unknown {
  const raw = headers.get(RUN_SHOWN_HEADER);
  if (!raw || raw.length > 600) return undefined;
  try {
    return (JSON.parse(decodeURIComponent(raw)) as { priceVersion?: unknown } | null)?.priceVersion;
  } catch {
    return undefined;
  }
}

/** A run that runs on the person's own setup, with nothing of their own connected: the label, which opens the setup. */
function setupAnswer(viewer: RequestViewer, refusal: RemoteRefusal): Response | null {
  const setup = setupOf(refusal.needs);
  if (!setup) return refusal.label || refusal.error ? json(409, { error: refusal.label ?? refusal.error, code: "not-here" }) : null;
  const error = refusal.label ?? ownSetupLabel(setup);
  if (setup.need === "key") return json(403, { error, code: "add-key", ownSetup: setup, provider: setup.provider }, { [ADD_KEY_HEADER]: setup.provider });
  return json(viewer.kind === "owner" ? 422 : 403, { error, code: "connect-gpu", ownSetup: setup }, { [CONNECT_GPU_HEADER]: "1", [OWN_SETUP_HEADER]: encodeURIComponent(JSON.stringify(setup)) });
}

export async function remoteTurn(i: {
  request: Request;
  viewer: RequestViewer;
  req: GenerationRequest;
  body: unknown;
  wish: "own" | "pool" | undefined;
  preview: boolean;
  /** Is something of the person's own connected here (asked only when it decides)? */
  own: () => boolean | Promise<boolean>;
  /** Plan the run as this install would (its jobs and outputs, for the page's own lines). */
  planned: <T>(fn: () => T) => T;
}): Promise<Response | null> {
  const at = remoteFor(i.request, i.viewer);
  if (!at) return null;
  const { host, who } = at;
  const link = linkView(who, host);
  if (link.state === "none" && i.wish !== "pool") return null;
  if (i.wish === "own") return null;
  // What the linked Fuobe takes is the open models; a cloud model runs with the person's own key, as always.
  const model = getModel(i.req.modelId);
  if (model && model.engine !== "open") return null;
  const picked = remotePick(who);
  // A run sent with an API token (a script, the CLI, MCP) and no place named stays on the person's own GPU or key
  // unless they picked the linked Fuobe: no page is there to show its lines first. (Nothing is asked of it then.)
  const api = validToken(i.request.headers.get("authorization")) || hasAppBearer(i.request);
  if (api && !i.wish && picked.pick !== "linked") return null;
  const takes = link.state === "linked" ? (catalogTakes(await remoteCatalog(who, host), i.req)?.here ?? null) : null;
  // (Asked only when the answer turns on it.)
  const own = i.wish === "pool" || takes === false ? true : await i.own();
  const decision = decideRemotePlace({ wish: i.wish, state: link.state, takes, own, pick: picked.pick, api });
  if (decision === "own") return null;
  const place = remotePlaceName(host);

  if (i.preview) {
    if (decision === "sign-in") return null;
    let plan: Record<string, unknown> = { modelId: i.req.modelId };
    try {
      const { model: m, ...p } = i.planned(() => previewGeneration(i.req));
      plan = { ...p, modelId: m.id, modelName: m.name, engine: m.engine, kind: outputKind(p.op, m), opLabel: OPERATION_LABELS[p.op] ?? p.op };
    } catch {
      // No plan of its own here: the linked Fuobe's lines are all there is to show.
    }
    const open_ = { ...plan, place: "pool", quote: { allowed: true, amount: 0, priceVersion: "", text: "" } };
    // Waiting for a new sign-in: Run stays on, and the run waits for it.
    if (link.state !== "linked") return json(200, open_);
    if (!hit(`link-check:${who}`, 120, 60_000).ok) return json(200, open_);
    try {
      const body = wireBody(i.req);
      const files = await hostFiles(who, host, requestFiles(body), { send: false });
      const check = await remoteCheck(who, host, files.ok ? withHostFiles(body, files.urls) : body);
      if ("there" in check) return check.there ? json(200, { ...plan, ...check.check }) : null;
      if ("away" in check) return json(200, { ...open_, line: { place: 0, etaSeconds: null, held: "service", paused: true, note: reconnecting(place) } });
      const r = check.refusal;
      if (r.code === "update-app") return json(200, { ...plan, place: "pool", quote: { allowed: false, amount: 0, priceVersion: "", text: REMOTE_WORDS.update } });
      const card = cardDetail(who, host, r.card, { code: r.code || "action-needed", error: r.error, accountUrl: r.accountUrl });
      if (card) return json(200, { ...plan, place: "pool", quote: { allowed: false, amount: 0, priceVersion: "", text: card.title ?? card.error, ...(card.title && card.error && { sub: card.error }), ...(card.action && { action: card.action }), ...(card.offer && { offer: card.offer }) } });
      return json(200, open_);
    } catch (e) {
      if (e instanceof RemoteError) return json(200, open_);
      throw e;
    }
  }

  if (decision === "sign-in") return json(409, { error: signInTo(place), code: "link-sign-in" }, { [LINK_HEADER]: "sign-in" });
  const b = (i.body ?? {}) as { shown?: { priceVersion?: unknown } };
  const shown = shownFor(who, headerShown(i.request.headers)) ?? shownFor(who, b.shown?.priceVersion);
  const started = await startRemoteRun({ who, host, request: i.req, ...(shown !== undefined && { shown }) });
  if (started.kind === "made") {
    const { card } = started;
    const held = card && { reason: "service", card: { ...card, text: card.error || card.title || "" } };
    return json(201, { items: [started.item], ...(held && { held }), ...(started.signIn && { link: "again" }) }, started.signIn ? { [LINK_HEADER]: "again" } : {});
  }
  const r = started.refusal;
  if (r.code === "not-here") {
    // It runs on the person's own setup: there when something is connected, else the label that opens the setup.
    // (A run that named the linked Fuobe isn't moved to their own GPU by itself.)
    if (i.wish !== "pool" && (await i.own())) return null;
    return setupAnswer(i.viewer, r) ?? json(409, { error: r.error || REMOTE_WORDS.update, code: "not-here" });
  }
  const card = cardDetail(who, host, r.card, { code: r.code || "action-needed", error: r.error, accountUrl: r.accountUrl });
  // A run sent with nothing shown (the offer on a failed run): the card is the first showing of its lines, not a change
  // to them, and is headed by where the run would go.
  const first = card?.code === "price-changed" && shown === undefined && !card.title;
  if (card) return json(r.status >= 400 && r.status < 600 ? r.status : 409, { ...card, ...(first && { title: runOnWords(place) }) }, { [BILLING_HEADER]: card.code });
  return json(r.status >= 400 && r.status < 600 ? r.status : 409, { error: r.error || reconnecting(place), ...(r.code && { code: r.code }) }, r.retryAfterS ? { "Retry-After": String(Math.ceil(r.retryAfterS)) } : {});
}
