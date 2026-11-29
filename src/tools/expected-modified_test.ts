/**
 * `expected_modified` on the submit and cancel tools: the caller states the
 * `modified` value of the document it read, and the tool refuses to act on a
 * document that has changed since.
 *
 * @module lib/erpnext/tests/tools/expected-modified_test
 */

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { operationsTools } from "./operations.ts";
import { salesTools } from "./sales.ts";
import { parseToolInputError, ToolInputError } from "./errors.ts";
import { FrappeAPIError, FrappeClient } from "../api/frappe-client.ts";
import { MemoryCache } from "../cache/memory.ts";
import type { ErpNextTool, ErpNextToolContext } from "./types.ts";

// deno-lint-ignore no-explicit-any
type AnyFn = (...args: any[]) => any;

const READ = "2026-01-01 10:00:00.000000";
const CHANGED = "2026-01-01 10:00:07.123456";

interface Case {
  label: string;
  tool: string;
  kind: "submit" | "cancel";
  doctype: string;
  name: string;
  input: Record<string, unknown>;
}

const CASES: Case[] = [
  {
    label: "erpnext_doc_submit",
    tool: "erpnext_doc_submit",
    kind: "submit",
    doctype: "Sales Order",
    name: "SO-001",
    input: { doctype: "Sales Order", name: "SO-001" },
  },
  {
    label: "erpnext_doc_submit (Purchase Invoice)",
    tool: "erpnext_doc_submit",
    kind: "submit",
    doctype: "Purchase Invoice",
    name: "PINV-001",
    input: { doctype: "Purchase Invoice", name: "PINV-001" },
  },
  {
    label: "erpnext_doc_cancel",
    tool: "erpnext_doc_cancel",
    kind: "cancel",
    doctype: "Sales Order",
    name: "SO-001",
    input: { doctype: "Sales Order", name: "SO-001" },
  },
  {
    label: "erpnext_sales_order_submit",
    tool: "erpnext_sales_order_submit",
    kind: "submit",
    doctype: "Sales Order",
    name: "SO-001",
    input: { name: "SO-001" },
  },
  {
    label: "erpnext_sales_order_cancel",
    tool: "erpnext_sales_order_cancel",
    kind: "cancel",
    doctype: "Sales Order",
    name: "SO-001",
    input: { name: "SO-001" },
  },
  {
    label: "erpnext_sales_invoice_submit",
    tool: "erpnext_sales_invoice_submit",
    kind: "submit",
    doctype: "Sales Invoice",
    name: "SINV-001",
    input: { name: "SINV-001" },
  },
];

function getTool(name: string): ErpNextTool {
  const tool = [...operationsTools, ...salesTools].find((t) => t.name === name);
  if (!tool) throw new Error(`Tool not found: ${name}`);
  return tool;
}

interface Recorder {
  client: FrappeClient;
  gets: Array<{ doctype: string; name: string; skipCache?: boolean }>;
  calls: Array<{ method: string; args: Record<string, unknown> }>;
  invalidated: Array<[string, string | undefined]>;
  /** Everything that reached the client, in order. */
  total(): number;
}

function recorder(
  current: Record<string, unknown>,
  overrides: Record<string, AnyFn> = {},
): Recorder {
  const gets: Recorder["gets"] = [];
  const calls: Recorder["calls"] = [];
  const invalidated: Recorder["invalidated"] = [];
  const mock: Record<string, AnyFn> = {
    get: (
      doctype: string,
      name: string,
      opts?: { skipCache?: boolean },
    ) => {
      gets.push({ doctype, name, skipCache: opts?.skipCache });
      return Promise.resolve({ ...current });
    },
    callMethod: (method: string, args: Record<string, unknown>) => {
      calls.push({ method, args });
      return Promise.resolve({ name: current.name, docstatus: 1 });
    },
    invalidate: (doctype: string, name?: string) => {
      invalidated.push([doctype, name]);
    },
    ...overrides,
  };
  return {
    client: mock as unknown as FrappeClient,
    gets,
    calls,
    invalidated,
    total: () => gets.length + calls.length,
  };
}

const ctxOf = (client: FrappeClient): ErpNextToolContext => ({ client });

function docOf(c: Case, extra: Record<string, unknown> = {}) {
  return { name: c.name, modified: READ, ...extra };
}

for (const c of CASES) {
  const run = (rec: Recorder, extra: Record<string, unknown> = {}) =>
    getTool(c.tool).handler({ ...c.input, ...extra }, ctxOf(rec.client));
  const method = c.kind === "submit"
    ? "frappe.client.submit"
    : "frappe.client.cancel";

  Deno.test(`${c.label} - expected_modified that matches proceeds`, async () => {
    const rec = recorder(docOf(c));
    await run(rec, { expected_modified: READ });

    assertEquals(rec.calls.length, 1);
    assertEquals(rec.calls[0].method, method);
    // The read that was compared is never a cached one.
    assertEquals(rec.gets.length, 1);
    assertEquals(rec.gets[0].skipCache, true);
    assertEquals(rec.invalidated, [[c.doctype, c.name]]);
    if (c.kind === "submit") {
      // The very document that was compared is the one submitted.
      assertEquals(
        (rec.calls[0].args.doc as Record<string, unknown>).modified,
        READ,
      );
    } else {
      assertEquals(rec.calls[0].args, { doctype: c.doctype, name: c.name });
    }
  });

  Deno.test(`${c.label} - expected_modified that differs refuses and sends no write`, async () => {
    const rec = recorder(docOf(c, { modified: CHANGED }));
    const error = await assertRejects(
      () => Promise.resolve(run(rec, { expected_modified: READ })),
      ToolInputError,
    );
    assertEquals(error.code, "DOCUMENT_CHANGED");
    assertEquals(error.tool, c.tool);
    assertEquals(error.retryable, false);
    assertEquals(error.context.expected_modified, READ);
    assertEquals(error.context.current_modified, CHANGED);

    const parsed = parseToolInputError(error.message);
    assert(parsed, error.message);
    assertEquals(parsed.tool, c.tool);
    assertEquals(parsed.code, "DOCUMENT_CHANGED");
    assertStringIncludes(parsed.message, c.name);
    assertStringIncludes(parsed.message, READ);
    assertStringIncludes(parsed.message, CHANGED);
    assert(parsed.recovery.length > 0);

    // Not a single mutating request, and nothing to invalidate.
    assertEquals(rec.calls, []);
    assertEquals(rec.invalidated, []);
    assertEquals(rec.gets.length, 1);
    assertEquals(rec.gets[0].skipCache, true);
  });

  Deno.test(`${c.label} - comparison is exact`, async () => {
    for (
      const expected of [
        READ.replace(/\.\d+$/, ""),
        ` ${READ}`,
        `${READ} `,
        READ.toLowerCase().replace(" ", "T"),
      ]
    ) {
      const rec = recorder(docOf(c));
      const error = await assertRejects(
        () => Promise.resolve(run(rec, { expected_modified: expected })),
        ToolInputError,
        undefined,
        expected,
      );
      assertEquals(error.code, "DOCUMENT_CHANGED", expected);
      assertEquals(rec.calls, [], expected);
    }
  });

  Deno.test(`${c.label} - a document without a readable modified is refused`, async () => {
    const rec = recorder({ name: c.name });
    const error = await assertRejects(
      () => Promise.resolve(run(rec, { expected_modified: READ })),
      ToolInputError,
    );
    assertEquals(error.code, "DOCUMENT_CHANGED");
    assertEquals(rec.calls, []);
  });

  Deno.test(`${c.label} - omitted expected_modified keeps the behaviour`, async () => {
    const rec = recorder(docOf(c, { modified: CHANGED }));
    await run(rec);
    assertEquals(rec.calls.length, 1);
    assertEquals(rec.calls[0].method, method);
    if (c.kind === "submit") {
      assertEquals(rec.gets.length, 1);
      assertEquals(rec.gets[0].skipCache, true);
    } else {
      // Cancel reads nothing unless the caller asked for the check.
      assertEquals(rec.gets, []);
      assertEquals(rec.calls[0].args, { doctype: c.doctype, name: c.name });
    }
  });

  Deno.test(`${c.label} - invalid expected_modified is rejected before any ERPNext call`, async () => {
    for (
      const bad of ["", "   ", "\t\n", 0, 1767261600, true, null, {}, [], [
        READ,
      ]]
    ) {
      const rec = recorder(docOf(c));
      const error = await assertRejects(
        () => Promise.resolve(run(rec, { expected_modified: bad })),
        ToolInputError,
        undefined,
        JSON.stringify(bad),
      );
      assertEquals(error.code, "INVALID_INPUT", JSON.stringify(bad));
      assertEquals(error.tool, c.tool);
      assertStringIncludes(error.message, "expected_modified");
      assert(parseToolInputError(error.message));
      assertEquals(rec.total(), 0, JSON.stringify(bad));
      assertEquals(rec.invalidated, []);
    }
  });

  Deno.test(`${c.label} - schema and description document expected_modified`, () => {
    const tool = getTool(c.tool);
    const property = (tool.inputSchema.properties ?? {})
      .expected_modified as { type?: string; description?: string };
    assertEquals(property?.type, "string");
    assertStringIncludes(property.description ?? "", "modified");
    assertStringIncludes(property.description ?? "", "DOCUMENT_CHANGED");
    assertStringIncludes(tool.description, "expected_modified");
    assertEquals(
      (tool.inputSchema.required ?? []).includes("expected_modified"),
      false,
    );
  });
}

// ── Purchase Invoice account hints and rounded-total wrappers ────────────────

Deno.test("erpnext_doc_submit - a stale Purchase Invoice is refused before the hints and the rounded-total fallback apply", async () => {
  const rec = recorder({
    name: "PINV-001",
    modified: CHANGED,
    base_rounded_total: null,
  });
  const error = await assertRejects(
    () =>
      Promise.resolve(
        getTool("erpnext_doc_submit").handler(
          {
            doctype: "Purchase Invoice",
            name: "PINV-001",
            expected_modified: READ,
          },
          ctxOf(rec.client),
        ),
      ),
    ToolInputError,
  );
  assertEquals(error.code, "DOCUMENT_CHANGED");
  assertEquals(rec.calls, []);
});

Deno.test("erpnext_doc_submit - a matching Purchase Invoice keeps the rounded-total fallback and the exact modified", async () => {
  const rec = recorder({
    name: "PINV-001",
    modified: READ,
    base_rounded_total: null,
  });
  const result = await getTool("erpnext_doc_submit").handler(
    {
      doctype: "Purchase Invoice",
      name: "PINV-001",
      expected_modified: READ,
    },
    ctxOf(rec.client),
  ) as Record<string, unknown>;
  const doc = rec.calls[0].args.doc as Record<string, unknown>;
  assertEquals(doc.disable_rounded_total, 1);
  assertEquals(doc.modified, READ);
  assertEquals((result.warnings as string[]).length, 1);
});

Deno.test("erpnext_doc_submit - a matching Purchase Invoice still gets the account hint on a native 417", async () => {
  const native = "Party Account <strong></strong> currency (None) and " +
    "document currency (EUR) should be same";
  const rec = recorder({ name: "PINV-001", modified: READ }, {
    callMethod: () =>
      Promise.reject(
        new FrappeAPIError(native, 417, { message: native }, 800),
      ),
  });
  const error = await assertRejects(
    () =>
      Promise.resolve(
        getTool("erpnext_doc_submit").handler(
          {
            doctype: "Purchase Invoice",
            name: "PINV-001",
            expected_modified: READ,
          },
          ctxOf(rec.client),
        ),
      ),
    FrappeAPIError,
  );
  assertStringIncludes(error.message, "credit_to");
});

Deno.test("erpnext_doc_submit - the stale-document refusal is not rewritten as an account hint", async () => {
  const rec = recorder({ name: "PINV-001", modified: CHANGED });
  const error = await assertRejects(
    () =>
      Promise.resolve(
        getTool("erpnext_doc_submit").handler(
          {
            doctype: "Purchase Invoice",
            name: "PINV-001",
            expected_modified: READ,
          },
          ctxOf(rec.client),
        ),
      ),
    ToolInputError,
  );
  assert(!error.message.includes("credit_to"));
  assert(!error.message.includes("stock_received_but_not_billed"));
});

// ── Real client: cache and wire ──────────────────────────────────────────────

function fakeServer(initial: Record<string, unknown>) {
  const state = { doc: { ...initial } };
  const requests: Array<{ method: string; path: string; body?: string }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    requests.push({
      method,
      path: decodeURIComponent(url.pathname),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const reply = method === "GET"
      ? { data: state.doc }
      : { message: { ...state.doc, docstatus: 1 } };
    return Promise.resolve(
      new Response(JSON.stringify(reply), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  return {
    state,
    requests,
    restore: () => {
      globalThis.fetch = original;
    },
    mutations: () => requests.filter((r) => r.method !== "GET"),
  };
}

function realClient() {
  return new FrappeClient({
    baseUrl: "http://127.0.0.1:8000",
    apiKey: "test-key",
    apiSecret: "test-secret",
    retryBackoffMs: 1,
    cache: new MemoryCache(),
  });
}

for (
  const c of CASES.filter((x) =>
    x.doctype === "Sales Order" || x.tool === "erpnext_sales_invoice_submit"
  )
) {
  Deno.test(`${c.label} - a refusal refreshes the cache, so a reread returns the current document`, async () => {
    const server = fakeServer({
      name: c.name,
      modified: READ,
      grand_total: 100,
    });
    try {
      const client = realClient();
      // The caller read the document earlier: it sits in the cache.
      const cached = await client.get(c.doctype, c.name);
      assertEquals(cached.modified, READ);
      // Someone else changes the draft; the cache does not know.
      server.state.doc = {
        name: c.name,
        modified: CHANGED,
        grand_total: 500,
      };
      assertEquals((await client.get(c.doctype, c.name)).modified, READ);

      const error = await assertRejects(
        () =>
          Promise.resolve(
            getTool(c.tool).handler(
              { ...c.input, expected_modified: READ },
              ctxOf(client),
            ),
          ),
        ToolInputError,
      );
      assertEquals(error.code, "DOCUMENT_CHANGED");
      assertEquals(server.mutations(), []);

      // The next normal read is not served from the stale entry.
      const reread = await client.get(c.doctype, c.name);
      assertEquals(reread.modified, CHANGED);
      assertEquals(reread.grand_total, 500);
    } finally {
      server.restore();
    }
  });
}

Deno.test("erpnext_doc_submit - posts the compared document, with the modified ERPNext checks", async () => {
  const server = fakeServer({
    name: "SO-001",
    modified: READ,
    grand_total: 100,
  });
  try {
    await getTool("erpnext_doc_submit").handler(
      { doctype: "Sales Order", name: "SO-001", expected_modified: READ },
      ctxOf(realClient()),
    );
    const gets = server.requests.filter((r) => r.method === "GET");
    assertEquals(gets.length, 1);
    const posts = server.mutations();
    assertEquals(posts.length, 1);
    assertStringIncludes(posts[0].path, "frappe.client.submit");
    const sent = JSON.parse(posts[0].body ?? "{}").doc;
    assertEquals(sent.modified, READ);
    assertEquals(sent.grand_total, 100);
  } finally {
    server.restore();
  }
});

Deno.test("erpnext_doc_cancel - without expected_modified sends only the cancel request", async () => {
  const server = fakeServer({ name: "SO-001", modified: READ });
  try {
    await getTool("erpnext_doc_cancel").handler(
      { doctype: "Sales Order", name: "SO-001" },
      ctxOf(realClient()),
    );
    assertEquals(server.requests.length, 1);
    assertStringIncludes(server.requests[0].path, "frappe.client.cancel");
  } finally {
    server.restore();
  }
});

Deno.test("the reread that follows a DOCUMENT_CHANGED refusal returns the new document, not the cached one", async () => {
  const server = fakeServer({
    name: "SO-001",
    modified: READ,
    grand_total: 100,
  });
  try {
    const ctx = ctxOf(realClient());
    const args = { doctype: "Sales Order", name: "SO-001" };
    // The agent read the document: it is now cached.
    const first = JSON.parse(
      JSON.stringify(await getTool("erpnext_doc_get").handler(args, ctx)),
    );
    assertEquals(first.data.modified, READ);
    // Someone changes it, then the submit is refused.
    server.state.doc = { name: "SO-001", modified: CHANGED, grand_total: 500 };
    await assertRejects(
      () =>
        Promise.resolve(
          getTool("erpnext_doc_submit").handler(
            { ...args, expected_modified: READ },
            ctx,
          ),
        ),
      ToolInputError,
    );
    // The refusal's own uncached read refreshed the cache: the recovery step
    // ("reread the document") shows the current values.
    const again = JSON.parse(
      JSON.stringify(await getTool("erpnext_doc_get").handler(args, ctx)),
    );
    assertEquals(again.data.modified, CHANGED);
    assertEquals(again.data.grand_total, 500);
    assertEquals(server.mutations(), []);
  } finally {
    server.restore();
  }
});
