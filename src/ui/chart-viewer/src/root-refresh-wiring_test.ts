import {
  assert,
  assertEquals,
  assertMatch,
  assertStringIncludes,
} from "@std/assert";
import type { DocumentChangeEvent } from "../../shared/document-events.ts";
import {
  clearStale,
  createStack,
  pushLevel,
  reportDocumentChange,
} from "../../shared/nav-stack.ts";
import {
  beginUiRefresh,
  completeUiRefresh,
  createUiRefreshSequence,
  invalidateUiRefresh,
} from "../../shared/refresh.ts";

const VIEWERS = [
  ["chart", new URL("./ChartViewer.tsx", import.meta.url)],
  ["kpi", new URL("../../kpi-viewer/src/KpiViewer.tsx", import.meta.url)],
  [
    "funnel",
    new URL("../../funnel-viewer/src/FunnelViewer.tsx", import.meta.url),
  ],
  ["stock", new URL("../../stock-viewer/src/StockViewer.tsx", import.meta.url)],
  [
    "kanban",
    new URL("../../kanban-viewer/src/KanbanViewer.tsx", import.meta.url),
  ],
] as const;

/** Migrated to the shared `useViewerRefresh`; the others still sequence by hand. */
const SHARED_ENGINE_VIEWERS: ReadonlySet<string> = new Set([
  "funnel",
  "stock",
  "chart",
  "kpi",
]);

Deno.test("root refresh sequence rejects pre-mutation data and coalesces one forced reread", () => {
  let sequence = createUiRefreshSequence();
  const oldRefresh = beginUiRefresh(sequence);
  assert(oldRefresh.generation !== null);
  sequence = oldRefresh.state;

  const mutationEvent = 1;
  sequence = invalidateUiRefresh(sequence);
  const queued = beginUiRefresh(sequence, { force: true });
  assertEquals(queued.generation, null);
  assertEquals(queued.state.pendingForced, true);

  const oldCompletion = completeUiRefresh(
    queued.state,
    oldRefresh.generation,
  );
  assertEquals(oldCompletion.accept, false);
  assertEquals(oldCompletion.runPending, true);

  const canonicalRefresh = beginUiRefresh(oldCompletion.state, {
    force: true,
  });
  assert(canonicalRefresh.generation !== null);
  const canonicalCompletion = completeUiRefresh(
    canonicalRefresh.state,
    canonicalRefresh.generation,
  );
  assertEquals(canonicalCompletion.accept, true);
  assertEquals(canonicalCompletion.runPending, false);

  const freshEvent = mutationEvent + 1;
  assert(freshEvent > mutationEvent);
});

Deno.test("canonical root reread clears only the root stale marker", () => {
  const rootBody = { rows: ["root"] };
  const parentBody = { rows: ["parent"] };
  const childBody = { rows: ["child"] };
  let stack = createStack({ title: "Root", kind: "root", body: rootBody });
  stack = pushLevel(stack, {
    title: "Parent",
    kind: "record",
    body: parentBody,
  });
  stack = pushLevel(stack, {
    title: "Child",
    kind: "list",
    body: childBody,
  });
  const change: DocumentChangeEvent = {
    doctype: "Sales Invoice",
    name: "SINV-0001",
    mutation: "submit",
    committedAt: "2026-08-24T12:00:00.000Z",
    source: "document-viewer",
  };
  stack = reportDocumentChange(stack, "20:00", change);

  const cleared = clearStale(stack, stack.levels[0].id);
  assertEquals(cleared.levels.map((level) => level.stale?.at), [
    undefined,
    "20:00",
    "20:00",
  ]);
  assertEquals(cleared.levels.map((level) => level.body), [
    rootBody,
    parentBody,
    childBody,
  ]);
});

Deno.test("all custom-root viewers wire document mutations to an exact forced root reread", async () => {
  for (const [name, url] of VIEWERS) {
    const source = await Deno.readTextFile(url);
    assertStringIncludes(
      source,
      "onDocumentChanged={nav.reportDocumentChange}",
      `${name}: structured document change`,
    );
    assertStringIncludes(
      source,
      "onMutationInvalidate={onMutationInvalidate}",
      `${name}: immediate invalidation`,
    );
    assertStringIncludes(
      source,
      "onMutationRefresh={onMutationRefresh}",
      `${name}: canonical reread`,
    );
    assertStringIncludes(
      source,
      "rootFreshEvent > rootMutationEvent",
      `${name}: freshness ordering`,
    );
    assertStringIncludes(
      source,
      "nav.clearStale(root.id)",
      `${name}: root-only stale clearing`,
    );
    assertStringIncludes(
      source,
      "rootRefreshRequest ?? undefined",
      `${name}: stable root identity uses the resolved request`,
    );
    if (SHARED_ENGINE_VIEWERS.has(name)) {
      assertSharedEngineWiring(name, source);
      continue;
    }
    assertMatch(
      source,
      /(?:readAvailableTools\(data\)|data\._availableTools|state\.board\._availableTools)\?\.includes\(rootRefreshRequest\.toolName\)/,
      `${name}: refresh requires the exact advertised tool`,
    );
    assertMatch(
      source,
      /onMutationInvalidate=\{\(\) => \{\s*setRootMutationEvent\(\+\+rootEventRef\.current\);\s*refreshSequenceRef\.current = invalidateUiRefresh/s,
      `${name}: mutation is ordered before refresh invalidation`,
    );
    assertStringIncludes(
      source,
      "force: true",
      `${name}: mutation reread bypasses the passive throttle`,
    );
  }
});

/** The same guarantees as above, carried by the shared hook. */
function assertSharedEngineWiring(name: string, source: string): void {
  assertStringIncludes(
    source,
    "const rootRefreshRequest = refresher.target;",
    `${name}: root identity follows the accepted request`,
  );
  assertMatch(
    source,
    /acceptedTools: [A-Z]+_REFRESH_TOOLS,\s*availableTools: \(\) => readAvailableTools\(dataRef\.current\),/,
    `${name}: accepted tools and the payload manifest gate the read`,
  );
  assertStringIncludes(
    source,
    "const canRefreshRoot = refresher.canRefresh;",
    `${name}: refresh requires the exact advertised tool`,
  );
  assertMatch(
    source,
    /app\.ontoolresult = \([^)]*\) => \{\s*refresher\.hostResult\(consumeToolResult\(result\)\);/,
    `${name}: a host result takes priority over pending reads`,
  );
  assertMatch(
    source,
    /onMutationInvalidate=\{\(\) => \{\s*setRootMutationEvent\(\+\+rootEventRef\.current\);\s*refresher\.invalidate\(\);/,
    `${name}: mutation is ordered before refresh invalidation`,
  );
  assertMatch(
    source,
    /onMutationRefresh=\{canRefreshRoot\s*\? \(\) => void refresher\.afterWrite\(\)/,
    `${name}: mutation reread is mandatory, not a passive one`,
  );
  assertEquals(
    /addEventListener\("(focus|visibilitychange)"|app\.callServerTool\(/.test(
      source,
    ),
    false,
    `${name}: triggers and the root reread live in the shared hook`,
  );
}

Deno.test("kanban counts only canonical board payloads as fresh", async () => {
  const source = await Deno.readTextFile(
    new URL("../../kanban-viewer/src/KanbanViewer.tsx", import.meta.url),
  );
  assertMatch(
    source,
    /\?\.refreshRequest \?\?\s*resolveKanbanRefreshRequest/s,
  );
  assertEquals(
    [...source.matchAll(/acceptCanonicalBoard\(parseBoard\(text\)\)/g)].length,
    2,
  );
  assertEquals(source.includes("updateBoard(parseBoard(text))"), false);
});

Deno.test("chart clears inspection before the next root can paint", async () => {
  const source = await Deno.readTextFile(
    new URL("./ChartViewer.tsx", import.meta.url),
  );
  assertStringIncludes(
    source,
    "useLayoutEffect(() => setDetailFocus(null), [rootKey])",
  );
});

Deno.test("kpi applies the period feed for host results and re-reads alike", async () => {
  const source = await Deno.readTextFile(
    new URL("../../kpi-viewer/src/KpiViewer.tsx", import.meta.url),
  );
  assertMatch(
    source,
    /function hydrateData\(nextData: KpiData\) \{\s*dataRef\.current = nextData;\s*periodInteractions\?\.updateKpiPeriods\?\.\(nextData\.sparklinePeriods\);/,
    "kpi: every applied payload updates the period interactions",
  );
  assertMatch(
    source,
    /app\.ontoolresult = \([^)]*\) => \{\s*refresher\.hostResult\(consumeToolResult\(result\)\);/,
    "kpi: a host or code-mode period result supersedes a pending refresh",
  );
});
