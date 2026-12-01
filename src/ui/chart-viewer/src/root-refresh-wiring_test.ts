import { assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import type { DocumentChangeEvent } from "../../shared/document-events.ts";
import {
  clearStale,
  createStack,
  pushLevel,
  reportDocumentChange,
} from "../../shared/nav-stack.ts";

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
    assertSharedEngineWiring(name, source);
  }
});

/** The same guarantees, carried by the shared `useViewerRefresh` hook. */
function assertSharedEngineWiring(name: string, source: string): void {
  assertStringIncludes(
    source,
    "const rootRefreshRequest = refresher.target;",
    `${name}: root identity follows the accepted request`,
  );
  assertMatch(
    source,
    /acceptedTools: [A-Z]+_REFRESH_TOOLS,\s*availableTools: \(\) => readAvailableTools\((?:data|board)Ref\.current\),/,
    `${name}: accepted tools and the payload manifest gate the read`,
  );
  assertStringIncludes(
    source,
    "const canRefreshRoot = refresher.canRefresh;",
    `${name}: refresh requires the exact advertised tool`,
  );
  assertMatch(
    source,
    /app\.ontoolresult = \([^)]*\) => \{\s*refresher\.hostResult\(consumeToolResult\(result\), result\);/,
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
  // Kanban also calls tools to write and to read a card's document: there,
  // only the root reread must be absent.
  const ownRead = name === "kanban"
    ? /callServerTool\(\s*\{\s*name: (?:request\.toolName|"erpnext_kanban_get_board")|setInterval\(/
    : /app\.callServerTool\(/;
  assertEquals(
    /addEventListener\("(focus|visibilitychange)"/.test(source) ||
      ownRead.test(source),
    false,
    `${name}: triggers and the root reread live in the shared hook`,
  );
}

Deno.test("kanban counts only canonical board payloads as fresh", async () => {
  const source = await Deno.readTextFile(
    new URL("../../kanban-viewer/src/KanbanViewer.tsx", import.meta.url),
  );
  // The server's request first, else the board's own refresh arguments.
  assertMatch(
    source,
    /refreshRequest: board\.refreshRequest \?\? \{\s*toolName: "erpnext_kanban_get_board",\s*arguments: board\.refreshArguments,/,
  );
  assertMatch(
    source,
    /setRootFreshEvent\(\+\+rootEventRef\.current\);\s*return boardRefreshPayload\(board\);/,
  );
  assertEquals(
    [...source.matchAll(/acceptCanonicalBoard\(parseBoard\(text\)\)/g)].length,
    2,
  );
  assertEquals(source.includes("updateBoard(parseBoard(text))"), false);
});

Deno.test("kanban holds the refresh for a drag and until the move queue drains", async () => {
  const source = await Deno.readTextFile(
    new URL("../../kanban-viewer/src/KanbanViewer.tsx", import.meta.url),
  );
  assertStringIncludes(source, "dragHoldRef.current = refresher.hold();");
  assertStringIncludes(source, "moveHoldRef.current ??= refresher.hold();");
  // The reread is asked while still held, so a drag in progress delays it.
  assertMatch(
    source,
    /void refresher\.afterWrite\(\);\s*\}\s*moveHoldRef\.current\?\.\(\);/,
  );
  assertStringIncludes(source, "onError: () => {},");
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
    /app\.ontoolresult = \([^)]*\) => \{\s*refresher\.hostResult\(consumeToolResult\(result\), result\);/,
    "kpi: a host or code-mode period result supersedes a pending refresh",
  );
});

const POLLING_VIEWERS = [
  "../../chart-viewer/src/ChartViewer.tsx",
  "../../doclist-viewer/src/DoclistViewer.tsx",
  "../../doc-viewer/src/DocViewer.tsx",
  "../../funnel-viewer/src/FunnelViewer.tsx",
  "../../invoice-viewer/src/InvoiceViewer.tsx",
  "../../kanban-viewer/src/KanbanViewer.tsx",
  "../../kpi-viewer/src/KpiViewer.tsx",
  "../../stock-viewer/src/StockViewer.tsx",
];

Deno.test("the eight viewers poll at the shared default, none sets its own interval", async () => {
  for (const path of POLLING_VIEWERS) {
    const source = await Deno.readTextFile(new URL(path, import.meta.url));
    assertStringIncludes(source, "useViewerRefresh({", path);
    assertEquals(/\bintervalMs\s*:/.test(source), false, path);
    assertEquals(source.includes("AUTO_REFRESH_INTERVAL_MS"), false, path);
  }
  const hook = await Deno.readTextFile(
    new URL("../../shared/useViewerRefresh.ts", import.meta.url),
  );
  assertStringIncludes(hook, "intervalMs = VIEWER_POLL_MS");
});

Deno.test("every viewer's drill-down stack polls its open level", async () => {
  const stack = await Deno.readTextFile(
    new URL("../../shared/useNavStack.ts", import.meta.url),
  );
  assertStringIncludes(stack, "usePolledRead");
  const viewerNav = await Deno.readTextFile(
    new URL("../../shared/useViewerNav.ts", import.meta.url),
  );
  assertStringIncludes(viewerNav, "useNavStack(app, root)");
  for (const path of POLLING_VIEWERS) {
    const source = await Deno.readTextFile(new URL(path, import.meta.url));
    assertStringIncludes(source, "useViewerNav(", path);
  }
});
