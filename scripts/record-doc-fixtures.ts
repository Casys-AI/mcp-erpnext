/// <reference lib="deno.ns" />

/**
 * Record the tool results behind the README screenshots.
 *
 * Starts the repository's fake ERPNext (scripts/bench) loaded with the
 * documentation scenario (scripts/doc-seed.ts), runs the real server over
 * stdio in standard mode against it, calls one read-only tool per viewer and
 * writes each answer to docs/fixtures/<view>.json. Nothing here can reach a
 * real ERPNext: the server gets made-up keys and network access to the fake
 * only.
 *
 * Usage: deno task capture:record
 */
import { dirname, fromFileUrl, join } from "@std/path";
import { FakeErp } from "./bench/fake_erp.ts";
import { appsClientMeta, startServer } from "./bench/mcp_server.ts";
import { buildDocSeed, DOC_SEED_DATE } from "./doc-seed.ts";

const root = dirname(dirname(fromFileUrl(import.meta.url)));
const fixtureDirectory = join(root, "docs/fixtures");

interface Scenario {
  /** Fixture file and image name: docs/fixtures/<view>.json. */
  readonly view: string;
  /** Viewer bundle under src/ui/dist/. */
  readonly bundle: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    view: "doclist-viewer",
    bundle: "doclist-viewer",
    tool: "erpnext_sales_invoice_list",
    arguments: { limit: 8 },
  },
  {
    view: "invoice-viewer",
    bundle: "invoice-viewer",
    tool: "erpnext_sales_invoice_get",
    arguments: { name: "ACC-SINV-2026-00036" },
  },
  {
    view: "stock-viewer",
    bundle: "stock-viewer",
    tool: "erpnext_stock_balance",
    arguments: {},
  },
  {
    view: "chart-viewer",
    bundle: "chart-viewer",
    tool: "erpnext_stock_treemap",
    arguments: {},
  },
  {
    view: "kanban-viewer",
    bundle: "kanban-viewer",
    tool: "erpnext_kanban_get_board",
    arguments: { doctype: "Task" },
  },
  {
    view: "funnel-viewer",
    bundle: "funnel-viewer",
    tool: "erpnext_sales_funnel",
    arguments: { period: "all" },
  },
];

if (import.meta.main) {
  const runDir = await Deno.makeTempDir({ prefix: "mcp-erpnext-doc-record-" });
  const erp = FakeErp.start({ seedDate: DOC_SEED_DATE, seed: buildDocSeed });
  const server = await startServer({
    root,
    erpPort: erp.port,
    runDir,
    cache: false,
    mode: "standard",
  });
  try {
    await Deno.mkdir(fixtureDirectory, { recursive: true });
    for (const scenario of SCENARIOS) {
      const response = await server.request("tools/call", {
        name: scenario.tool,
        arguments: scenario.arguments,
        _meta: appsClientMeta(),
      });
      const result = response.result;
      if (response.error || !result || result.isError) {
        throw new Error(
          `RECORD_TOOL_FAILED ${scenario.tool} ${
            JSON.stringify(response.error ?? result)
          }`,
        );
      }
      const fixture = {
        view: scenario.view,
        tool: scenario.tool,
        arguments: scenario.arguments,
        source:
          "real server (standard mode) against the fake ERPNext loaded with scripts/doc-seed.ts",
        result,
      };
      const path = join(fixtureDirectory, `${scenario.view}.json`);
      await Deno.writeTextFile(path, JSON.stringify(fixture, null, 2) + "\n");
      console.log(`[capture:record] ${scenario.tool} -> ${path}`);
    }
  } finally {
    await server.stop();
    await erp.close();
    await Deno.remove(runDir, { recursive: true });
  }
}
