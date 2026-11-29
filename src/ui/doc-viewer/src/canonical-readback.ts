import type { ViewerRefreshResult } from "../../shared/viewer-refresh.ts";

/**
 * A root snapshot may only clear its stale marker when it was accepted after
 * the mutation that invalidated it. Failed and pre-mutation reads do not
 * advance the fresh-event clock.
 */
export function canonicalReadbackSupersedesMutation(
  mutationBaseline: number | null,
  rootFreshEvent: number,
): boolean {
  return mutationBaseline !== null && rootFreshEvent > mutationBaseline;
}

/**
 * Whether a write's awaited reread put the canonical document on screen: its
 * own read, or newer data that replaced it. A skipped read (hidden document,
 * no capability) and a failed one did not. `superseded` also means the read
 * was dropped by `invalidate()` (another write, an unreadable host result)
 * with nothing new on screen: it counts only when `newerDataShown`, that is
 * when a document was accepted since the reread was asked.
 */
export function canonicalReadbackShown(
  result: ViewerRefreshResult,
  newerDataShown: boolean,
): boolean {
  return result.status === "fresh" ||
    (result.status === "superseded" && newerDataShown);
}
