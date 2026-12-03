import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** Leave these ids out of every cached list under `queryKey` (the list is the `field` of each cached answer). */
export function dropFromLists(qc: QueryClient, queryKey: QueryKey, field: string, ids: readonly string[]): void {
  qc.setQueriesData<Record<string, unknown>>({ queryKey }, (d) => {
    const list = d?.[field];
    if (!d || !Array.isArray(list)) return d;
    return { ...d, [field]: list.filter((t: { id?: unknown }) => !ids.includes(t?.id as string)) };
  });
}
