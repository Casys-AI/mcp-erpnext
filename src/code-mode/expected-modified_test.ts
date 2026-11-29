/**
 * Code Mode: `expected_modified` survives the user's approval, and the check
 * runs when the approved write executes, against a fresh read.
 */

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import type { ToolHandler, ToolHandlerContext } from "@mcpview/server";
import { FrappeClient, setFrappeClient } from "../api/frappe-client.ts";
import { MemoryCache } from "../cache/memory.ts";
import { ErpNextToolsClient } from "../client.ts";
import { registerCodeModeTools } from "./register.ts";

const READ = "2026-01-01 10:00:00.000000";
const CHANGED = "2026-01-01 10:00:07.123456";
const CONFIRM_META = "io.casys/erpnext-write-confirmation";

const ctx: ToolHandlerContext = {
  toolName: "erpnext_doc_submit",
  clientCapabilities: {
    extensions: {
      "io.modelcontextprotocol/ui": {
        mimeTypes: ["text/html;profile=mcp-app"],
      },
    },
  },
} as ToolHandlerContext;

async function withHarness(
  run: (h: {
    propose: (
      tool: string,
      args: Record<string, unknown>,
    ) => Promise<{ ticket: string; arguments: Record<string, unknown> }>;
    approve: (ticket: string) => Promise<unknown>;
    server: { doc: Record<string, unknown> };
    requests: Array<{ method: string; path: string; body?: string }>;
    mutations: () => Array<{ method: string; path: string; body?: string }>;
  }) => Promise<void>,
) {
  const callbacks = new Map<string, ToolHandler>();
  const previous = Object.entries({
    ERPNEXT_URL: "http://127.0.0.1:8000",
    ERPNEXT_API_KEY: "test-key",
  }).map(([name, value]) => {
    const old = Deno.env.get(name);
    Deno.env.set(name, value);
    return [name, old] as const;
  });
  const original = globalThis.fetch;
  const requests: Array<{ method: string; path: string; body?: string }> = [];
  const server = {
    doc: { name: "SO-001", modified: READ, grand_total: 100 } as Record<
      string,
      unknown
    >,
  };
  try {
    registerCodeModeTools(
      {
        registerTool: () => {},
        registerAppOnlyTool: (tool, handler) =>
          callbacks.set(tool.name, handler),
      },
      new ErpNextToolsClient({ categories: ["operations", "sales"] }),
      { resourceUri: "ui://test", mountableResourceUris: [] },
    );
    setFrappeClient(
      new FrappeClient({
        baseUrl: "http://127.0.0.1:8000",
        apiKey: "k",
        apiSecret: "s",
        retryBackoffMs: 1,
        cache: new MemoryCache(),
      }),
    );
    globalThis.fetch = (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      requests.push({
        method,
        path: decodeURIComponent(url.pathname),
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      const reply = method === "GET"
        ? { data: server.doc }
        : { message: { ...server.doc, docstatus: 1 } };
      return Promise.resolve(
        new Response(JSON.stringify(reply), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    await run({
      propose: async (tool, args) => {
        const pending = await callbacks.get(tool)!(args, {
          ...ctx,
          toolName: tool,
        }) as {
          _meta: Record<
            string,
            { ticket: string; arguments: Record<string, unknown> }
          >;
        };
        return pending._meta[CONFIRM_META];
      },
      approve: (ticket) =>
        callbacks.get("erpnext_confirm_write")!(
          { ticket, decision: "approve" },
          { ...ctx, toolName: "erpnext_confirm_write" },
        ) as Promise<unknown>,
      server,
      requests,
      mutations: () => requests.filter((r) => r.method !== "GET"),
    });
  } finally {
    setFrappeClient(null);
    globalThis.fetch = original;
    for (const [name, value] of previous) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

const CASES = [
  {
    tool: "erpnext_doc_submit",
    args: { doctype: "Sales Order", name: "SO-001" },
    endpoint: "frappe.client.submit",
  },
  {
    tool: "erpnext_sales_order_submit",
    args: { name: "SO-001" },
    endpoint: "frappe.client.submit",
  },
  {
    tool: "erpnext_sales_invoice_submit",
    args: { name: "SO-001" },
    endpoint: "frappe.client.submit",
  },
  {
    tool: "erpnext_doc_cancel",
    args: { doctype: "Sales Order", name: "SO-001" },
    endpoint: "frappe.client.cancel",
  },
  {
    tool: "erpnext_sales_order_cancel",
    args: { name: "SO-001" },
    endpoint: "frappe.client.cancel",
  },
];

for (const c of CASES) {
  Deno.test(`${c.tool} - the approved write runs the check against the document as it is then`, async () => {
    await withHarness(async (h) => {
      const args = { ...c.args, expected_modified: READ };
      const gate = await h.propose(c.tool, args);
      // The argument is part of what the user approves, and nothing was read
      // or sent before the approval.
      assertEquals(gate.arguments.expected_modified, READ);
      assertEquals(h.requests, []);

      // The draft changes between the proposal and the approval.
      h.server.doc = { name: "SO-001", modified: CHANGED, grand_total: 500 };
      const error = await assertRejects(() => h.approve(gate.ticket));
      const text = (error as Error).message;
      // The agent gets the tool's own code and recovery, not a generic one.
      assert(
        text.startsWith(`[${c.tool}] DOCUMENT_CHANGED:`),
        text,
      );
      assertStringIncludes(text, "reread the document");
      assert(!text.includes("PROGRAM_FAILED"), text);
      assertStringIncludes(text, "changed since you read it");
      assertStringIncludes(text, "Recovery:");
      // The journal records it as never sent, not as possibly applied.
      assertStringIncludes(
        text,
        `${c.tool} was rejected before reaching ERPNext`,
      );
      assert(!text.includes("may have applied"), text);
      assertEquals(h.mutations(), []);
    });
  });

  Deno.test(`${c.tool} - an approved write whose document is unchanged goes through`, async () => {
    await withHarness(async (h) => {
      const gate = await h.propose(c.tool, {
        ...c.args,
        expected_modified: READ,
      });
      await h.approve(gate.ticket);
      const posts = h.mutations();
      assertEquals(posts.length, 1);
      assertStringIncludes(posts[0].path, c.endpoint);
      if (c.endpoint === "frappe.client.submit") {
        const sent = JSON.parse(posts[0].body ?? "{}").doc;
        assertEquals(sent.modified, READ);
        assertEquals(sent.grand_total, 100);
      }
    });
  });

  Deno.test(`${c.tool} - an invalid expected_modified never reaches ERPNext`, async () => {
    await withHarness(async (h) => {
      for (const bad of ["", "  ", 5, null]) {
        let failure: unknown;
        try {
          const gate = await h.propose(c.tool, {
            ...c.args,
            expected_modified: bad,
          });
          await h.approve(gate.ticket);
        } catch (error) {
          failure = error;
        }
        assert(failure, JSON.stringify(bad));
        assertEquals(h.requests, [], JSON.stringify(bad));
        if (typeof bad === "string") {
          const text = (failure as Error).message;
          assert(text.startsWith(`[${c.tool}] INVALID_INPUT:`), text);
          assertStringIncludes(text, "Recovery: pass the `modified` value");
        }
      }
    });
  });
}
