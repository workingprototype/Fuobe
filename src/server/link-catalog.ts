import "server-only";
import crypto from "node:crypto";
import { getModel, MODELS, PRESETS } from "@/lib/catalog";
import { onEngine, runsOn } from "@/lib/catalog/engines";
import type { ModelDef } from "@/lib/catalog/types";
import type { V1Catalog, V1CatalogItem, V1CatalogModel } from "@/lib/link-v1";
import { findModels } from "@/lib/model-list";
import { OWN_SETUP_IDS, ownSetupLabel, type OwnSetup } from "@/lib/own-setup";
import { poolOwnSetup, presetOwnSetup, type PoolRules } from "@/lib/pool-rules";
import { poolRulesFor } from "./account-gpu";
import { accountProviders } from "./account-keys";
import { accountGpu, type Account } from "./auth";
import { policy } from "./billing";
import { workersMost } from "./computer/pool";
import { poolOnWorkers, poolReady, poolUploads } from "./hosted";
import { needsOf } from "./link-v1";
import { offeredModels } from "./model-access";
import { placeName } from "./place-name";
import { ownSetupHere } from "./pool-own-setup";

/**
 * The catalog a linked app reads (`GET /api/v1/catalog`): every model, app and option this Fuobe lists, each saying
 * whether this Fuobe's GPUs take it for the account now. What they don't take carries the label this Fuobe's own pages
 * show beside it and what it runs on, so an app shows it as it is instead of sending a run that would be refused.
 *
 * Read from what the pages' own pickers read (the rules GET /api/status sends, own-setup.ts), so the two never differ.
 */

/** How long a catalog, and the rules it is made from, stand before they are worked out again; and how many are kept. */
const KEEP_MS = 5000;
const MAX_KEPT = 200;

/** Any GPU of the person's own. */
const ANY_GPU: OwnSetup = { need: "gpu" };

/** What isn't taken here: its label and what it runs on. */
const elsewhere = (setup: OwnSetup | null): Pick<V1CatalogItem, "label" | "needs"> => (setup ? { label: ownSetupLabel(setup), needs: needsOf(setup) } : {});

/** The person's own key that runs a model with no open route, when one does. */
function keyOf(m: Pick<ModelDef, "routes"> | undefined): OwnSetup | null {
  const provider = m?.routes.map((r) => r.provider).find((p) => p === "fal" || p === "replicate");
  return provider ? { need: "key", provider } : null;
}

/** The largest one job of a model is made at here, where the GPUs have a ceiling. */
function mostOf(m: ModelDef): V1CatalogModel["most"] {
  if (!poolOnWorkers()) return undefined;
  const endpoint = m.routes.find((r) => r.provider === "comfyui" && !r.endpoint.includes("{"))?.endpoint;
  if (!endpoint) return undefined;
  const most = workersMost(endpoint);
  const out = { ...(most.maxMegapixels !== undefined && { megapixels: most.maxMegapixels }), ...(most.maxSeconds !== undefined && { seconds: most.maxSeconds }) };
  return Object.keys(out).length ? out : undefined;
}

/**
 * What an account's catalog is made from: whether this Fuobe's GPUs run for it, their rules and name for it, and the
 * kinds of file it may send. Accounts with the same answers here read the same catalog.
 */
interface CatalogInput {
  hosted: boolean;
  rules?: PoolRules;
  /** Which rules these are: the same text for the same rules. */
  rulesTag?: string;
  placeName?: string;
  uploads: V1Catalog["uploads"];
}

declare global {
  /** The GPUs' rules as last worked out, by what they were worked out from. */
  var __fuobeLinkCatalogRules: Map<string, { at: number; rules: PoolRules | undefined; tag: string }> | undefined;
}

/**
 * The GPUs' rules for an account's answer from this Fuobe, worked out at most every few seconds for each answer
 * (accounts with the same answer share them): working them out is the costly part of a catalog, and a read that
 * changes nothing must cost almost nothing.
 */
function rulesOf(p: Parameters<typeof poolRulesFor>[0]): { rules: PoolRules | undefined; tag: string } {
  const key = JSON.stringify(p);
  const kept = (globalThis.__fuobeLinkCatalogRules ??= new Map());
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit;
  const rules = poolRulesFor(p);
  const made = { at: Date.now(), rules, tag: crypto.createHash("sha256").update(JSON.stringify(rules ?? null)).digest("base64url") };
  kept.delete(key);
  kept.set(key, made);
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  return made;
}

async function inputOf(account: Account): Promise<CatalogInput> {
  const p = poolReady() ? await policy(account.id) : null;
  // The kinds of file the account may send now: any with a GPU or a key of its own, else what a run here may name.
  const own = !!accountGpu(account.id) || accountProviders(account.id).length > 0;
  const uploads = own ? { image: true, video: true, audio: true } : p?.hosted ? poolUploads(p) : { image: false, video: false, audio: false };
  if (!p?.hosted) return { hosted: false, uploads };
  const { rules, tag } = rulesOf(p);
  return { hosted: true, rules, rulesTag: tag, placeName: placeName(p), uploads };
}

function build({ hosted, rules, placeName: name, uploads }: CatalogInput): V1Catalog {
  /** An open item: taken here unless something says where it runs instead. */
  const item = (setup: OwnSetup | null): Pick<V1CatalogItem, "here" | "label" | "needs"> => (hosted && !setup ? { here: true } : { here: false, ...elsewhere(setup ?? ANY_GPU) });

  const models = findModels(offeredModels(MODELS), {}).map((m): V1CatalogModel => {
    const open = runsOn(m, "open");
    const as = open ? onEngine(m, "open") : m;
    const where = open ? item(ownSetupHere(m.id, "open") ?? poolOwnSetup(rules, { id: m.id, kind: m.kind, engine: "open" })) : { here: false, ...elsewhere(keyOf(m)) };
    const most = where.here ? mostOf(as) : undefined;
    return { id: m.id, name: m.name, kind: m.kind, ops: [...new Set(as.routes.map((r) => r.op))], ...where, ...(most && { most }) };
  });

  const apps = PRESETS.map((preset): V1CatalogItem => {
    if (!preset.open) return { id: preset.id, here: false, ...elsewhere(keyOf(preset.cloud ? getModel(preset.cloud.modelId) : undefined)) };
    return { id: preset.id, ...item(presetOwnSetup(rules, preset, "open") ?? ownSetupHere(preset.open.modelId, "open")) };
  });

  // Modes and options with a place of their own (a model's own place is the model's, above).
  const options = OWN_SETUP_IDS.filter((id) => id.includes(":")).map((id): V1CatalogItem => ({ id, ...item(ownSetupHere(id, "open")) }));

  return { ...(name && { placeName: name }), models, apps, options, uploads };
}

/** A catalog as it is sent: its JSON, and the tag that says which catalog it is. */
export interface CatalogAnswer {
  json: string;
  etag: string;
}

declare global {
  var __fuobeLinkCatalogs: Map<string, { at: number; answer: CatalogAnswer }> | undefined;
}

/**
 * The account's catalog now. One catalog is worked out for all the accounts that read the same one (the same rules,
 * name and kinds of file), at most every few seconds however many apps ask: an app whose tag still names it is told
 * so from the kept tag, with neither the rules nor the catalog worked out.
 */
export async function catalogFor(account: Account): Promise<CatalogAnswer> {
  const input = await inputOf(account);
  const key = JSON.stringify([input.hosted, input.rulesTag ?? null, input.placeName ?? null, input.uploads]);
  const kept = (globalThis.__fuobeLinkCatalogs ??= new Map());
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.answer;
  const json = JSON.stringify(build(input));
  const answer = { json, etag: `"${crypto.createHash("sha256").update(json).digest("base64url").slice(0, 22)}"` };
  kept.delete(key);
  kept.set(key, { at: Date.now(), answer });
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  return answer;
}

/** Does an If-None-Match header name this tag? */
export function sameTag(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((t) => {
    const v = t.trim();
    return v === "*" || v === etag || v === `W/${etag}`;
  });
}
