import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  canReadRequest,
  canRefresh,
  knownState,
  mapRefreshOutcome,
  olderThanKnown,
  predatesWrite,
  readRefreshRequest,
  refreshFailureMessage,
  RefreshNoDataError,
} from "./viewer-refresh.ts";

const ACCEPTED = ["erpnext_sales_funnel"];
const REQUEST = { toolName: "erpnext_sales_funnel", arguments: {} };

Deno.test("refresh request - a payload without request has no target", () => {
  for (const payload of [null, undefined, "text", [], {}]) {
    assertEquals(readRefreshRequest(payload, ACCEPTED), {
      ok: false,
      code: "missing",
    });
  }
  assertEquals(readRefreshRequest({ refreshRequest: null }, ACCEPTED), {
    ok: false,
    code: "missing",
  });
});

Deno.test("refresh request - malformed requests are refused", () => {
  for (
    const refreshRequest of [
      "erpnext_sales_funnel",
      [],
      {},
      { toolName: 1, arguments: {} },
      { toolName: "erpnext_sales_funnel" },
      { toolName: "erpnext_sales_funnel", arguments: [] },
      { toolName: "erpnext_sales_funnel", arguments: "all" },
    ]
  ) {
    assertEquals(
      readRefreshRequest({ refreshRequest }, ACCEPTED),
      { ok: false, code: "malformed" },
      JSON.stringify(refreshRequest),
    );
  }
});

Deno.test("refresh request - only a tool the view accepts can be read again", () => {
  assertEquals(
    readRefreshRequest({
      refreshRequest: { toolName: "erpnext_doc_delete", arguments: {} },
    }, ACCEPTED),
    {
      ok: false,
      code: "tool-not-accepted",
      toolName: "erpnext_doc_delete",
    },
  );
  assertEquals(readRefreshRequest({ refreshRequest: REQUEST }, []), {
    ok: false,
    code: "tool-not-accepted",
    toolName: "erpnext_sales_funnel",
  });
});

Deno.test("refresh request - an accepted request keeps its name and arguments only", () => {
  assertEquals(
    readRefreshRequest({
      refreshRequest: {
        toolName: "erpnext_sales_funnel",
        arguments: { period: "this_month" },
        extra: true,
      },
    }, ACCEPTED),
    {
      ok: true,
      request: {
        toolName: "erpnext_sales_funnel",
        arguments: { period: "this_month" },
      },
    },
  );
});

Deno.test("canRefresh - needs the host proxy, a target and the exact advertised tool", () => {
  assertEquals(canRefresh({}, ["erpnext_sales_funnel"], REQUEST), true);
  assertEquals(
    canRefresh(undefined, ["erpnext_sales_funnel"], REQUEST),
    false,
  );
  assertEquals(canRefresh({}, ["erpnext_sales_funnel"], null), false);
  assertEquals(canRefresh({}, ["erpnext_lead_list"], REQUEST), false);
  assertEquals(canRefresh({}, [], REQUEST), false);
  assertEquals(canRefresh({}, undefined, REQUEST), false);
});

Deno.test("canReadRequest - keeps reading a payload without manifest, never an empty one", () => {
  assertEquals(canReadRequest({}, undefined, REQUEST), true);
  assertEquals(canReadRequest({}, ["erpnext_sales_funnel"], REQUEST), true);
  assertEquals(canReadRequest({}, [], REQUEST), false);
  assertEquals(canReadRequest({}, ["erpnext_lead_list"], REQUEST), false);
  assertEquals(canReadRequest(undefined, undefined, REQUEST), false);
  assertEquals(canReadRequest({}, undefined, null), false);
});

Deno.test("refresh failures map to the existing messages", () => {
  assertEquals(refreshFailureMessage("timeout"), "Refresh timed out");
  assertEquals(
    refreshFailureMessage("failed", new Error("Request timed out")),
    "Refresh timed out",
  );
  assertEquals(
    refreshFailureMessage("failed", new Error("permission denied")),
    "Refresh failed",
  );
  assertEquals(
    refreshFailureMessage("tool-error", { isError: true }),
    "Refresh failed",
  );
  assertEquals(
    refreshFailureMessage("apply-failed", new RefreshNoDataError()),
    "Refresh returned no data",
  );
  assertEquals(
    refreshFailureMessage("apply-failed", new TypeError("render bug")),
    "Refresh failed",
  );
});

Deno.test("refresh outcomes - only failed is an error", () => {
  assertEquals(mapRefreshOutcome({ status: "applied" }), { status: "fresh" });
  assertEquals(mapRefreshOutcome({ status: "superseded" }), {
    status: "superseded",
  });
  for (
    const reason of [
      "no-read",
      "held",
      "busy",
      "floor",
      "unsupported",
      "disposed",
    ] as const
  ) {
    assertEquals(mapRefreshOutcome({ status: "skipped", reason }), {
      status: "skipped",
      reason,
    });
  }
  assertEquals(mapRefreshOutcome({ status: "failed", code: "timeout" }), {
    status: "failed",
    code: "timeout",
    message: "Refresh timed out",
  });
});

Deno.test("the refresh hook leaves the host handlers to the viewer", async () => {
  const hook = await Deno.readTextFile(
    new URL("./useViewerRefresh.ts", import.meta.url),
  );
  assert(!/\.on[a-z]+\s*=(?!=)/.test(hook), "the hook assigns no app.on…");
  assertStringIncludes(hook, "floorMs: 0");
});

Deno.test("data predates a write only for the written document without its docstatus", () => {
  const write = { doctype: "Task", name: "TASK-1", docstatus: 1 };
  const shown = (docstatus: unknown, name = "TASK-1", doctype = "Task") => ({
    doctype,
    name,
    document: { docstatus },
  });
  assertEquals(predatesWrite(null, shown(0)), false);
  assertEquals(predatesWrite(write, shown(1)), false);
  assertEquals(predatesWrite(write, shown("1")), false);
  // A draft, a later state or no docstatus at all: none of them shows it.
  for (const docstatus of [0, 2, undefined, null]) {
    assertEquals(predatesWrite(write, shown(docstatus)), true);
  }
  // Another document replaces the view: nothing is owed for it.
  assertEquals(predatesWrite(write, shown(0, "TASK-2")), false);
  assertEquals(predatesWrite(write, shown(0, "TASK-1", "Issue")), false);
});

Deno.test("the known state only goes up for one document and drops a lower host result", () => {
  const shown = (docstatus: unknown, name = "TASK-1") => ({
    doctype: "Task",
    name,
    document: { docstatus },
  });
  let known = knownState(null, shown(0));
  assertEquals(known?.docstatus, 0);
  known = knownState(known, shown(1));
  assertEquals(known?.docstatus, 1);
  assertEquals(knownState(known, shown(0)), known, "never goes back");
  assertEquals(knownState(known, shown(undefined)), known);
  assertEquals(knownState(null, shown(undefined)), null);
  assertEquals(knownState(known, shown(0, "TASK-2"))?.name, "TASK-2");
  assertEquals(olderThanKnown(known, shown(0)), true);
  assertEquals(olderThanKnown(known, shown(1)), false);
  assertEquals(olderThanKnown(known, shown(2)), false);
  assertEquals(olderThanKnown(known, shown(undefined)), false);
  assertEquals(olderThanKnown(known, shown(0, "TASK-2")), false);
  assertEquals(olderThanKnown(null, shown(0)), false);
});
