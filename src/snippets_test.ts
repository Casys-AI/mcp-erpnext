import { assert, assertEquals, assertExists } from "@std/assert";
import {
  createSnippetChain,
  readSnippetViews,
  SNIPPET_VIEWS_META_KEY,
  type SnippetProvider,
} from "@mcpview/compose/code-mode";
import { type FetchHandler, McpApp } from "@mcpview/server";
import { type FrappeClient, setFrappeClient } from "./api/frappe-client.ts";
import { SYNTHETIC_MODIFIED } from "./buy/synthetic.ts";
import { allTools, ErpNextToolsClient } from "./client.ts";
import {
  ERPNEXT_SNIPPET_DEFAULT_RESOURCE_URI,
  ERPNEXT_SNIPPET_ENGINE,
  ERPNEXT_SNIPPET_EVENTS,
  ERPNEXT_SNIPPET_EVENTS_META_KEY,
  ERPNEXT_SNIPPET_NAMES,
  ERPNEXT_SNIPPET_READ_ONLY_ANNOTATIONS,
  ERPNEXT_SNIPPET_TOOL_NAMES,
  erpnextSnippetEventPorts,
  registerErpNextSnippets,
  snippetNameFor,
} from "./snippets.ts";
import { UI_VIEWERS } from "./ui/viewers.ts";

const PROTO_VERSION = "2026-07-28";
const PROTO_KEY = "io.modelcontextprotocol/protocolVersion";
const CLIENT_CAPS_KEY = "io.modelcontextprotocol/clientCapabilities";

function mcpPayload(
  method: string,
  params: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      _meta: {
        [PROTO_KEY]: PROTO_VERSION,
        [CLIENT_CAPS_KEY]: {},
      },
      ...params,
    },
  });
}

async function mcpRpc(
  handler: FetchHandler,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json",
    "MCP-Protocol-Version": PROTO_VERSION,
    "Mcp-Method": method,
  };
  if (method === "tools/call" && typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  }
  const res = await handler(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers,
      body: mcpPayload(method, params),
    }),
  );
  assertEquals(res.status, 200, `Expected HTTP 200 for ${method}`);
  const payload = await res.json() as {
    result?: Record<string, unknown>;
    error?: unknown;
  };
  assertEquals(
    payload.error,
    undefined,
    `Unexpected JSON-RPC error: ${JSON.stringify(payload.error)}`,
  );
  assertExists(payload.result);
  return payload.result;
}

/** Direct loopback HTTP/1.1 request bypassing any ambient HTTP_PROXY. */
async function loopbackHttp(
  port: number,
  method: "GET" | "POST",
  path: string,
  headers: Record<string, string> = {},
  body = "",
): Promise<{ status: number; body: string }> {
  const conn = await Deno.connect({ hostname: "127.0.0.1", port });
  try {
    const encodedBody = new TextEncoder().encode(body);
    const lines = [
      `${method} ${path} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      ...(encodedBody.byteLength > 0
        ? [`Content-Length: ${encodedBody.byteLength}`]
        : []),
      "Connection: close",
      "",
      "",
    ];
    await conn.write(new TextEncoder().encode(lines.join("\r\n")));
    if (encodedBody.byteLength > 0) {
      await conn.write(encodedBody);
    }
    const chunks: Uint8Array[] = [];
    const buf = new Uint8Array(8192);
    while (true) {
      const n = await conn.read(buf);
      if (n === null) break;
      chunks.push(buf.slice(0, n));
    }
    const total = chunks.reduce((acc, chunk) => acc + chunk.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const raw = new TextDecoder().decode(merged);
    const sep = raw.indexOf("\r\n\r\n");
    const head = sep >= 0 ? raw.slice(0, sep) : raw;
    const resBody = sep >= 0 ? raw.slice(sep + 4) : "";
    const status = Number(head.split("\r\n")[0].split(" ")[1]);
    return { status, body: resBody };
  } finally {
    try {
      conn.close();
    } catch {
      // Already closed.
    }
  }
}

function buildStandardServer(options?: {
  categories?: string[];
  excludeCategories?: string[];
  excludeTools?: string[];
  registeredViewers?: ReadonlySet<string>;
}): { app: McpApp; snippetNames: readonly string[] } {
  const toolsClient = new ErpNextToolsClient({
    ...(options?.categories ? { categories: options.categories } : {}),
    ...(options?.excludeCategories
      ? { excludeCategories: options.excludeCategories }
      : {}),
    ...(options?.excludeTools ? { excludeTools: options.excludeTools } : {}),
  });
  const app = new McpApp({
    name: "mcp-erpnext-snippets-test",
    version: "0.0.0",
    transport: "stateless",
    validateSchema: true,
  });
  const handlers = toolsClient.buildHandlersMap();
  app.registerTools(toolsClient.toMCPFormat(), handlers);
  const snippetNames = registerErpNextSnippets(app, toolsClient, {
    handlers,
    ...(options?.registeredViewers
      ? { registeredViewers: options.registeredViewers }
      : {}),
  });
  return { app, snippetNames };
}

function withUnsetErpEnv<T>(fn: () => Promise<T>): Promise<T> {
  const keys = [
    "ERPNEXT_URL",
    "ERPNEXT_API_KEY",
    "ERPNEXT_API_SECRET",
  ] as const;
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, Deno.env.get(key));
    Deno.env.delete(key);
  }
  setFrappeClient(null);
  return fn().finally(() => {
    setFrappeClient(null);
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  });
}

function stubFrappeClient(): FrappeClient {
  return {
    normalizedSiteUrl: () => "https://erp.test.example/site-a",
    list: async (doctype: string) => {
      if (doctype === "BOM") {
        return [{
          name: "BOM-FRAME-001",
          item: "FRAME-001",
          item_name: "Quadcopter Frame",
          quantity: 1,
          uom: "Nos",
          is_active: 1,
          is_default: 1,
          total_cost: 42.5,
        }];
      }
      if (doctype === "Bin") {
        return [{
          item_code: "FRAME-001",
          warehouse: "Stores - CO",
          actual_qty: 12,
          reserved_qty: 2,
          projected_qty: 10,
          valuation_rate: 42.5,
          stock_value: 510,
        }];
      }
      return [{ name: `${doctype}-001` }];
    },
    get: async (doctype: string, name: string) => {
      if (doctype === "Item Price") {
        return {
          name,
          modified: SYNTHETIC_MODIFIED,
          item_code: "FRAME-001",
          price_list_rate: "42.50",
          currency: "EUR",
          uom: "Nos",
          buying: 1,
          selling: 0,
        };
      }
      if (doctype === "DocType") {
        return { name, fields: [] };
      }
      return {
        name,
        doctype,
        item: "FRAME-001",
        total_cost: 42.5,
        items: [{ item_code: "M3-BOLT", qty: 8, rate: 0.25 }],
      };
    },
    create: async () => {
      throw new Error("Mutations must never be called by snippets");
    },
    update: async () => {
      throw new Error("Mutations must never be called by snippets");
    },
    callMethod: async () => {
      throw new Error("callMethod must not be called in stub");
    },
  } as unknown as FrappeClient;
}

Deno.test("curated snippet tools all exist and are strictly read-only", () => {
  const byName = new Map(allTools.map((tool) => [tool.name, tool]));
  assertEquals(ERPNEXT_SNIPPET_NAMES.length, ERPNEXT_SNIPPET_TOOL_NAMES.length);
  for (const toolName of ERPNEXT_SNIPPET_TOOL_NAMES) {
    const tool = byName.get(toolName);
    assertExists(tool, `Expected tool ${toolName} to exist`);
    assertEquals(
      tool.annotations?.readOnlyHint,
      true,
      `Snippet tool ${toolName} must be read-only`,
    );
    assert(
      tool.annotations?.destructiveHint !== true,
      `Snippet tool ${toolName} must not be destructive`,
    );
    assertEquals(snippetNameFor(toolName), toolName.replace(/^erpnext_/, ""));
  }
});

Deno.test("list_snippets works without ERPNEXT_URL and advertises schemas and read-only annotations", async () => {
  await withUnsetErpEnv(async () => {
    const { app, snippetNames } = buildStandardServer({
      registeredViewers: new Set(UI_VIEWERS),
    });
    assertEquals(snippetNames, ERPNEXT_SNIPPET_NAMES);

    const handler = await app.getFetchHandler({ cors: false });
    const toolsList = await mcpRpc(handler, "tools/list") as {
      tools: Array<{
        name: string;
        annotations?: Record<string, unknown>;
        _meta?: { ui?: { resourceUri?: string } };
      }>;
    };

    const listTool = toolsList.tools.find((t) => t.name === "list_snippets");
    const runTool = toolsList.tools.find((t) => t.name === "run_snippet");
    assertExists(listTool);
    assertExists(runTool);
    assertEquals(runTool.annotations, ERPNEXT_SNIPPET_READ_ONLY_ANNOTATIONS);
    assertEquals(
      runTool._meta?.ui?.resourceUri,
      ERPNEXT_SNIPPET_DEFAULT_RESOURCE_URI,
    );

    const listed = await mcpRpc(handler, "tools/call", {
      name: "list_snippets",
      arguments: {},
    }) as {
      isError?: boolean;
      structuredContent: {
        snippets: Array<{
          name: string;
          description: string;
          inputSchema: Record<string, unknown>;
        }>;
      };
    };

    assertEquals(listed.isError, undefined);
    assertEquals(
      listed.structuredContent.snippets.map((s) => s.name),
      [...ERPNEXT_SNIPPET_NAMES],
    );
    for (const descriptor of listed.structuredContent.snippets) {
      assert(descriptor.description.length > 0);
      assertEquals(descriptor.inputSchema.type, "object");
    }

    // Without ERPNEXT_URL, run_snippet fails gracefully as UNAVAILABLE.
    const failed = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: { name: "bom_list", input: {} },
    }) as {
      isError?: boolean;
      structuredContent?: { error?: { code?: string; message?: string } };
    };
    assertEquals(failed.isError, true);
    assertEquals(failed.structuredContent?.error?.code, "UNAVAILABLE");
  });
});

Deno.test("run_snippet omits runResourceUri and views when no UI viewers are registered", async () => {
  await withUnsetErpEnv(async () => {
    const { app } = buildStandardServer({
      registeredViewers: new Set(),
    });
    setFrappeClient(stubFrappeClient());

    const handler = await app.getFetchHandler({ cors: false });
    const toolsList = await mcpRpc(handler, "tools/list") as {
      tools: Array<{
        name: string;
        _meta?: { ui?: { resourceUri?: string } };
      }>;
    };
    const runTool = toolsList.tools.find((t) => t.name === "run_snippet");
    assertExists(runTool);
    assertEquals(runTool._meta?.ui?.resourceUri, undefined);

    const result = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: { name: "bom_list", input: {} },
    }) as {
      isError?: boolean;
      structuredContent?: { value?: { doctype?: string } };
      _meta?: Record<string, unknown>;
    };
    assertEquals(result.isError, undefined);
    assertEquals(result.structuredContent?.value?.doctype, "BOM");
    assertEquals(result._meta?.ui, undefined);
    assertEquals(result._meta?.[SNIPPET_VIEWS_META_KEY], undefined);
    assertEquals(
      result._meta?.[ERPNEXT_SNIPPET_EVENTS_META_KEY],
      ERPNEXT_SNIPPET_EVENTS,
    );
  });
});

Deno.test("run_snippet dispatches cleanly with viewer bindings, views, and portSync events", async () => {
  await withUnsetErpEnv(async () => {
    setFrappeClient(stubFrappeClient());
    const { app } = buildStandardServer({
      registeredViewers: new Set(UI_VIEWERS),
    });
    const handler = await app.getFetchHandler({ cors: false });

    // 1. bom_list -> doclist-viewer
    const bomList = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: { name: "bom_list", input: { limit: 5 } },
    }) as {
      isError?: boolean;
      structuredContent: {
        value: { doctype: string; count: number; data: unknown[] };
      };
      _meta: Record<string, unknown>;
    };
    assertEquals(bomList.isError, undefined);
    assertEquals(bomList.structuredContent.value.doctype, "BOM");
    assertEquals(bomList.structuredContent.value.count, 1);
    assertEquals(
      (bomList._meta.ui as { resourceUri: string }).resourceUri,
      "ui://mcp-erpnext/doclist-viewer",
    );
    assertEquals(readSnippetViews(bomList)[0]?.name, "doclist-viewer");
    assertEquals(
      bomList._meta[ERPNEXT_SNIPPET_EVENTS_META_KEY],
      ERPNEXT_SNIPPET_EVENTS,
    );
    assertEquals(bomList._meta["io.casys/engine"], ERPNEXT_SNIPPET_ENGINE);
    assertEquals(bomList._meta["io.casys/tool"], "erpnext_bom_list");

    // 2. bom_get -> doc-viewer
    const bomGet = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: { name: "bom_get", input: { name: "BOM-FRAME-001" } },
    }) as {
      isError?: boolean;
      structuredContent: { value: { data: { name: string; doctype: string } } };
      _meta: Record<string, unknown>;
    };
    assertEquals(bomGet.isError, undefined);
    assertEquals(bomGet.structuredContent.value.data.name, "BOM-FRAME-001");
    assertEquals(
      (bomGet._meta.ui as { resourceUri: string }).resourceUri,
      "ui://mcp-erpnext/doc-viewer",
    );
    assertEquals(readSnippetViews(bomGet)[0]?.name, "doc-viewer");

    // 3. stock_balance -> stock-viewer
    const stock = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: { name: "stock_balance", input: { item_code: "FRAME-001" } },
    }) as {
      isError?: boolean;
      structuredContent: { value: { count: number; data: unknown[] } };
      _meta: Record<string, unknown>;
    };
    assertEquals(stock.isError, undefined);
    assertEquals(stock.structuredContent.value.count, 1);
    assertEquals(
      (stock._meta.ui as { resourceUri: string }).resourceUri,
      "ui://mcp-erpnext/stock-viewer",
    );
    assertEquals(readSnippetViews(stock)[0]?.name, "stock-viewer");

    // 4. buy_capture -> canonical Buy source capture without live viewer binding
    const buyCapture = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: {
        name: "buy_capture",
        input: {
          documents: [{ doctype: "Item Price", name: "ITEM-PRICE-001" }],
        },
      },
    }) as {
      isError?: boolean;
      structuredContent: { value: { fingerprint: string } };
      _meta: Record<string, unknown>;
    };
    assertEquals(buyCapture.isError, undefined);
    assert(
      buyCapture.structuredContent.value.fingerprint.startsWith("sha256:"),
    );
    assertEquals(readSnippetViews(buyCapture), []);
    assertEquals(
      buyCapture._meta[ERPNEXT_SNIPPET_EVENTS_META_KEY],
      ERPNEXT_SNIPPET_EVENTS,
    );

    // 5. Invalid input and unknown snippet fail cleanly
    const badInput = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: { name: "bom_get", input: {} },
    }) as {
      isError?: boolean;
      structuredContent?: { error?: { code?: string } };
    };
    assertEquals(badInput.isError, true);
    assertEquals(badInput.structuredContent?.error?.code, "INVALID_INPUT");

    const unknownSnippet = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: { name: "does_not_exist", input: {} },
    }) as {
      isError?: boolean;
      structuredContent?: { error?: { code?: string } };
    };
    assertEquals(unknownSnippet.isError, true);
    assertEquals(unknownSnippet.structuredContent?.error?.code, "UNAVAILABLE");
  });
});

Deno.test("snippet registration respects --exclude-categories and --categories filters", async () => {
  await withUnsetErpEnv(async () => {
    const { app, snippetNames } = buildStandardServer({
      excludeCategories: ["buy"],
      excludeTools: ["erpnext_bom_list"],
    });
    assert(!snippetNames.includes("buy_capture"));
    assert(!snippetNames.includes("bom_list"));
    assert(snippetNames.includes("bom_get"));

    const handler = await app.getFetchHandler({ cors: false });
    const rejected = await mcpRpc(handler, "tools/call", {
      name: "run_snippet",
      arguments: { name: "bom_list", input: {} },
    }) as {
      isError?: boolean;
      structuredContent?: { error?: { code?: string } };
    };
    assertEquals(rejected.isError, true);
    assertEquals(rejected.structuredContent?.error?.code, "UNAVAILABLE");

    // When no curated tools are selected (e.g. hr only), skip registration.
    const hrOnly = buildStandardServer({ categories: ["hr"] });
    assertEquals(hrOnly.snippetNames, []);
    assert(!hrOnly.app.getToolNames().includes("list_snippets"));
    assert(!hrOnly.app.getToolNames().includes("run_snippet"));
  });
});

Deno.test("federated @mcpview/compose createSnippetChain runs snippets with panel views and portSync", async () => {
  await withUnsetErpEnv(async () => {
    setFrappeClient(stubFrappeClient());
    const { app, snippetNames } = buildStandardServer({
      registeredViewers: new Set(UI_VIEWERS),
    });
    const handler = await app.getFetchHandler({ cors: false });

    const provider: SnippetProvider = {
      names: snippetNames,
      events: erpnextSnippetEventPorts(snippetNames),
      async call(tool, args) {
        return await mcpRpc(handler, "tools/call", {
          name: tool,
          arguments: args,
        }) as unknown as Awaited<ReturnType<SnippetProvider["call"]>>;
      },
    };

    const execute = createSnippetChain(
      new Map([["erpnext", provider]]),
      undefined,
      { isolation: "inline" },
    );

    const result = await execute({
      code: `
        const available = await api.listSnippets("erpnext");
        const boms = await api.runSnippet("erpnext", "bom_list", { limit: 5 });
        const detail = await api.runSnippet("erpnext", "bom_get", { name: boms.value.data[0].name });
        const listPanel = await api.panel(boms.id, { title: "BOMs", view: "doclist-viewer" });
        const detailPanel = await api.panel(detail.id, { title: "BOM Detail", view: "doc-viewer" });
        await api.sync({ from: listPanel, event: "part.selected", to: detailPanel, action: "part.focus" });
        return { snippetCount: available.length, bomName: detail.value.data.name };
      `,
    });

    assertEquals(result.isError, undefined);
    const structured = result.structuredContent as {
      value: { snippetCount: number; bomName: string };
      panels: Array<{ name: string; title: string }>;
    };
    assertEquals(structured.value.snippetCount, ERPNEXT_SNIPPET_NAMES.length);
    assertEquals(structured.value.bomName, "BOM-FRAME-001");
    assertEquals(structured.panels.length, 2);
    const syncRules = (result._meta as Record<string, unknown>)?.[
      "io.mcpview/snippet-sync"
    ] as Array<{ event: string; action: string }>;
    assertEquals(syncRules.length, 1);
    assertEquals(syncRules[0].event, "part.selected");
    assertEquals(syncRules[0].action, "part.focus");
  });
});

Deno.test("server.ts HTTP startup without ERPNEXT_URL serves /health and list_snippets", async () => {
  // Find a free loopback port.
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  listener.close();

  const repoRoot = new URL("..", import.meta.url).pathname;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(Deno.env.toObject())) {
    if (
      k === "ERPNEXT_URL" || k === "ERPNEXT_API_KEY" ||
      k === "ERPNEXT_API_SECRET" || k.startsWith("MCP_")
    ) {
      continue;
    }
    env[k] = v;
  }
  env.MCP_CACHE_ENABLED = "false";

  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--allow-all",
      "server.ts",
      "--http",
      `--port=${port}`,
      "--hostname=127.0.0.1",
    ],
    cwd: repoRoot,
    env,
    clearEnv: true,
    stdout: "null",
    stderr: "piped",
  }).spawn();

  try {
    let healthy = false;
    for (let i = 0; i < 60; i++) {
      try {
        const res = await loopbackHttp(port, "GET", "/health");
        if (res.status === 200) {
          healthy = true;
          break;
        }
      } catch {
        // Server still starting.
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert(
      healthy,
      "Expected server /health to respond 200 without ERPNEXT_URL",
    );

    const res = await loopbackHttp(
      port,
      "POST",
      "/mcp",
      {
        "Content-Type": "application/json",
        Accept: "application/json",
        "MCP-Protocol-Version": PROTO_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "list_snippets",
      },
      mcpPayload("tools/call", { name: "list_snippets", arguments: {} }),
    );
    assertEquals(res.status, 200);
    const body = JSON.parse(res.body) as {
      result?: {
        structuredContent?: { snippets?: Array<{ name: string }> };
      };
    };
    const names = body.result?.structuredContent?.snippets?.map((s) => s.name);
    assertEquals(names, [...ERPNEXT_SNIPPET_NAMES]);
  } finally {
    try {
      child.kill("SIGTERM");
    } catch {
      // Already exited.
    }
    await child.stderr.cancel().catch(() => {});
    await child.status.catch(() => {});
  }
});
