/**
 * The viewers' accepted re-read lists must match what the server can name.
 *
 * Expected list of a viewer: the read-only, model-visible tools that declare it
 * (on their definition or on their result), plus every read-back target named by
 * the results of its tools.
 */
import { assert, assertEquals } from "@std/assert";
import { allTools, getToolByName } from "../../tools/mod.ts";
import * as viewerMeta from "../../tools/viewer-meta.ts";
import * as lists from "./viewer-refresh-tools.ts";

const LISTS: Record<string, readonly string[]> = {
  "ui://mcp-erpnext/chart-viewer": lists.CHART_REFRESH_TOOLS,
  "ui://mcp-erpnext/doc-viewer": lists.DOC_REFRESH_TOOLS,
  "ui://mcp-erpnext/doclist-viewer": lists.DOCLIST_REFRESH_TOOLS,
  "ui://mcp-erpnext/funnel-viewer": lists.FUNNEL_REFRESH_TOOLS,
  "ui://mcp-erpnext/invoice-viewer": lists.INVOICE_REFRESH_TOOLS,
  "ui://mcp-erpnext/kanban-viewer": lists.KANBAN_REFRESH_TOOLS,
  "ui://mcp-erpnext/kpi-viewer": lists.KPI_REFRESH_TOOLS,
  "ui://mcp-erpnext/stock-viewer": lists.STOCK_REFRESH_TOOLS,
};

const TOOLS_DIR = new URL("../../tools/", import.meta.url);
/** These two handle the request generically: they never name a target. */
const GENERIC_FILES = ["model-visible.ts", "ui-refresh.ts"];
const LITERAL_TARGET = /refreshRequest:\s*\{\s*toolName:\s*"([a-z0-9_]+)"/g;

interface ToolSources {
  /** Source block of each tool definition, by tool name. */
  blocks: Map<string, string>;
  mentions: number;
  literalTargets: number;
}

async function toolSources(): Promise<ToolSources> {
  const sources: ToolSources = {
    blocks: new Map(),
    mentions: 0,
    literalTargets: 0,
  };
  for await (const entry of Deno.readDir(TOOLS_DIR)) {
    if (!entry.name.endsWith(".ts") || entry.name.endsWith("_test.ts")) {
      continue;
    }
    const source = await Deno.readTextFile(new URL(entry.name, TOOLS_DIR));
    if (!GENERIC_FILES.includes(entry.name)) {
      sources.mentions += [...source.matchAll(/\brefreshRequest\b/g)].length;
    }
    const starts = [
      ...source.matchAll(/^ {2}\{\n {4}name: "(erpnext_[a-z0-9_]+)"/gm),
    ];
    for (const [index, start] of starts.entries()) {
      const block = source.slice(start.index, starts[index + 1]?.index);
      sources.blocks.set(start[1], block);
      sources.literalTargets += [...block.matchAll(LITERAL_TARGET)].length;
    }
  }
  return sources;
}

/** Viewers a tool binds: on its definition, or on the result it returns. */
function viewersOf(
  definitionUri: string | undefined,
  block: string,
): Set<string> {
  const constants = viewerMeta as Record<
    string,
    { ui?: { resourceUri?: string } }
  >;
  const uris = [
    definitionUri,
    ...[...block.matchAll(/\b([A-Z_]+_META)\b/g)].map(
      (match) => constants[match[1]]?.ui?.resourceUri,
    ),
  ];
  return new Set(uris.filter((uri): uri is string => uri !== undefined));
}

async function expectedLists(): Promise<Map<string, Set<string>>> {
  const { blocks } = await toolSources();
  const expected = new Map<string, Set<string>>();
  const add = (viewer: string, tool: string) =>
    expected.set(viewer, (expected.get(viewer) ?? new Set()).add(tool));

  for (const tool of allTools) {
    const block = blocks.get(tool.name)!;
    // An app-only tool is called by a view; it never opens one.
    const opensViews = tool._meta?.ui?.visibility?.includes("model") ?? true;
    const targets = [...block.matchAll(LITERAL_TARGET)].map((m) => m[1]);
    for (const viewer of viewersOf(tool._meta?.ui?.resourceUri, block)) {
      if (tool.annotations?.readOnlyHint === true && opensViews) {
        add(viewer, tool.name);
      }
      for (const target of targets) add(viewer, target);
    }
  }
  return expected;
}

Deno.test("refresh tool lists - the source scan sees every tool and read-back target", async () => {
  const { blocks, mentions, literalTargets } = await toolSources();
  assertEquals(
    allTools.map((tool) => tool.name).filter((name) => !blocks.has(name)),
    [],
  );
  assert(literalTargets > 0);
  assertEquals(
    literalTargets,
    mentions,
    'write read-back targets as `refreshRequest: { toolName: "…"` inside the tool',
  );
  for (const [name, block] of blocks) {
    if (!LITERAL_TARGET.test(block)) continue;
    LITERAL_TARGET.lastIndex = 0;
    assert(
      viewersOf(getToolByName(name)?._meta?.ui?.resourceUri, block).size > 0,
      `${name}: a read-back target needs a viewer`,
    );
  }
});

Deno.test("refresh tool lists - every viewer bound by a server tool has a list", async () => {
  const expected = await expectedLists();
  assertEquals([...expected.keys()].sort(), Object.keys(LISTS).sort());
});

Deno.test("refresh tool lists - each list matches the server definitions", async () => {
  const expected = await expectedLists();
  for (const [viewer, list] of Object.entries(LISTS)) {
    assertEquals(
      [...list].sort(),
      [...expected.get(viewer) ?? []].sort(),
      `${viewer}: update viewer-refresh-tools.ts`,
    );
    assertEquals(new Set(list).size, list.length, `${viewer}: duplicate`);
  }
});

Deno.test("refresh tool lists - no list can call a write tool", () => {
  for (const [viewer, list] of Object.entries(LISTS)) {
    for (const name of list) {
      assertEquals(
        getToolByName(name)?.annotations?.readOnlyHint,
        true,
        `${viewer}: ${name} is not declared read-only`,
      );
    }
  }
});
