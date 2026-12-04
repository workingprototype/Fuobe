import type { Generation, OutputFile } from "@/lib/catalog/types";

/** Where an output sits in its generation's list (matched by URL when it is a copy), else the first. */
export function outputIndex(g: Pick<Generation, "outputs">, o?: Pick<OutputFile, "url"> | null): number {
  if (!o) return 0;
  const at = g.outputs.findIndex((x) => x === o || x.url === o.url);
  return at < 0 ? 0 : at;
}
