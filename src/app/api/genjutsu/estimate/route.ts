import { requestViewer } from "@/server/auth";
import { priceAsRun, toolPriceCheck, toolViewer } from "@/server/account-tool-run";
import { estimateGenjutsu, GenjutsuEstimateSchema, genjutsuSteps, planGenjutsuRun } from "@/server/genjutsu";
import { placeOfAccount } from "@/server/place-name";
import { body, handle } from "@/server/shorts-schemas";

/**
 * The price, the model, the pieces and the notes for the current settings, before anything runs. A visitor (public
 * sign-up) gets the price of its run as it would go: an account's on its own GPU or its own key, a guest's on the open
 * engine; never a demo (src/server/account-tool-run.ts priceAsRun). A run that would go to this install's GPUs adds
 * `{ place: "pool", quote, line }` (toolPriceCheck), planned as Generate plans it, and its notes name that place
 * instead of "your GPU".
 */
export async function POST(request: Request) {
  return priceAsRun(request, () =>
    handle(async () => {
      const input = await body(request, GenjutsuEstimateSchema, "Add a clip and pick a mode");
      // A feature that hasn't opened on this studio's GPU is priced as a visitor's own-setup run (src/lib/own-setup.ts).
      const estimate = await estimateGenjutsu(input, { owner: requestViewer(request).kind === "owner", ownSetup: true });
      const pool = await toolPriceCheck(request, async () => genjutsuSteps(await planGenjutsuRun(input, { owner: false, ownSetup: true })));
      if (!pool) return Response.json(estimate);
      const v = toolViewer(request);
      const place = placeOfAccount(v.kind === "account" ? v.account.id : null).text;
      const notes = estimate.notes.map((n) => n.replace(/\bon your GPU\b/g, `on ${place}`));
      return Response.json({ ...estimate, notes, ...pool });
    }),
  );
}
