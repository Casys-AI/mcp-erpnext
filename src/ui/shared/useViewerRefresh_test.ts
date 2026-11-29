/**
 * The hook with the real `@mcpview/view/refresh` engine. Needs the UI npm
 * packages: run through `deno task test:buy-evidence-app`, like the other UI
 * runtime tests (excluded from the root `deno test`).
 */
import { assert, assertEquals } from "@std/assert";
import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { ToolResultPayload } from "./refresh.ts";
import {
  useViewerRefresh,
  type UseViewerRefreshOptions,
  type ViewerRefreshHandle,
} from "./useViewerRefresh.ts";

const TOOL = "erpnext_sales_funnel";

interface Payload {
  value: number;
  refreshRequest?: { toolName: string; arguments: Record<string, unknown> };
  _availableTools?: string[];
}

function payload(value: number, args: Record<string, unknown> = {}): Payload {
  return {
    value,
    refreshRequest: { toolName: TOOL, arguments: args },
    _availableTools: [TOOL],
  };
}

interface Call {
  name: string;
  arguments: unknown;
  timeout: number | undefined;
  signal: AbortSignal;
  answer: (result: ToolResultPayload) => void;
  fail: (error: Error) => void;
}

interface Setup {
  serverTools?: boolean;
  enabled?: boolean;
  timeoutMs?: number;
  intervalMs?: number;
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Deno accepts `addEventListener` on a proxy of the global object; a browser
 * throws. Hold the tests to the browser rule.
 */
function strictWindow(): () => void {
  const names = ["addEventListener", "removeEventListener"] as const;
  const originals = names.map((name) => globalThis[name]);
  for (const [index, name] of names.entries()) {
    globalThis[name] = function (
      this: unknown,
      ...args: Parameters<typeof globalThis.addEventListener>
    ) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      originals[index].apply(globalThis, args);
    };
  }
  return () => {
    for (const [index, name] of names.entries()) {
      globalThis[name] = originals[index];
    }
  };
}

async function withViewer(
  setup: Setup,
  run: (viewer: Awaited<ReturnType<typeof mount>>) => Promise<void>,
): Promise<void> {
  const viewer = await mount(setup);
  try {
    await run(viewer);
  } finally {
    await viewer.unmount();
    viewer.restore();
  }
}

async function mount(setup: Setup) {
  const dom = parseHTML("<!doctype html><html><body></body></html>");
  let visibility = "visible";
  Object.defineProperty(dom.document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  const globals = globalThis as unknown as { document?: unknown };
  const previousDocument = globals.document;
  globals.document = dom.document;
  const restoreWindow = strictWindow();
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args) => void warnings.push(args);

  const calls: Call[] = [];
  const errors: string[] = [];
  let onScreen: Payload | null = null;
  let report = (message: string) => void errors.push(message);
  const app = {
    getHostCapabilities: () =>
      (setup.serverTools ?? true) ? { serverTools: {} } : {},
    callServerTool: (
      params: { name: string; arguments?: unknown },
      options: { timeout?: number; signal: AbortSignal },
    ) =>
      new Promise((resolve, reject) => {
        calls.push({
          name: params.name,
          arguments: params.arguments,
          timeout: options.timeout,
          signal: options.signal,
          answer: resolve,
          fail: reject,
        });
      }),
  } as unknown as UseViewerRefreshOptions["app"];

  let handle!: ViewerRefreshHandle;
  let applyResult = (result: ToolResultPayload): Payload | null => {
    const next = result.structuredContent as Payload | undefined;
    if (!next) return null;
    onScreen = next;
    return next;
  };
  function Viewer(_props: { revision: number }) {
    handle = useViewerRefresh({
      app,
      acceptedTools: [TOOL],
      availableTools: () => onScreen?._availableTools,
      onResult: applyResult,
      onError: report,
      timeoutMs: setup.timeoutMs ?? 10_000,
      enabled: setup.enabled,
      intervalMs: setup.intervalMs,
    });
    return null;
  }
  const root = dom.document.createElement("div");
  let revision = 0;
  const paint = () =>
    act(() => {
      render(h(Viewer, { revision: revision++ }), root);
    });
  await paint();

  const settle = async () => {
    await tick();
    await act(() => {});
  };
  return {
    calls,
    errors,
    warnings,
    get handle() {
      return handle;
    },
    get shown() {
      return onScreen?.value;
    },
    settle,
    /** What a viewer's `ontoolresult` does: apply, then forward. */
    async host(next: Payload | null) {
      let check!: ReturnType<ViewerRefreshHandle["hostResult"]>;
      await act(() => {
        if (next) onScreen = next;
        check = handle.hostResult(next);
      });
      await settle();
      return check;
    },
    async focus() {
      globalThis.dispatchEvent(new Event("focus"));
      await settle();
    },
    async visibility(next: "visible" | "hidden") {
      visibility = next;
      dom.document.dispatchEvent(new dom.Event("visibilitychange"));
      await settle();
    },
    async answer(index: number, next: Payload | undefined) {
      calls[index].answer({ structuredContent: next });
      await settle();
    },
    async replaceCallbacks(
      callbacks: {
        onResult?: typeof applyResult;
        onError?: typeof report;
      },
    ) {
      applyResult = callbacks.onResult ?? applyResult;
      report = callbacks.onError ?? report;
      await paint();
    },
    async unmount() {
      await act(() => {
        render(null, root);
      });
    },
    restore() {
      globals.document = previousDocument;
      restoreWindow();
      console.warn = originalWarn;
    },
  };
}

Deno.test("nothing is read before a host result names a target", () =>
  withViewer({}, async (viewer) => {
    await viewer.focus();
    await viewer.visibility("visible");
    assertEquals(viewer.calls.length, 0);
    assertEquals(viewer.handle.canRefresh, false);
    assertEquals(await viewer.handle.manual(), {
      status: "skipped",
      reason: "no-read",
    });
  }));

Deno.test("focus and visibility read at once, without a floor", () =>
  withViewer({ timeoutMs: 10_000 }, async (viewer) => {
    await viewer.host(payload(1, { period: "all" }));
    assertEquals(viewer.handle.canRefresh, true);

    await viewer.focus();
    assertEquals(viewer.calls.length, 1);
    assertEquals(viewer.calls[0].name, TOOL);
    assertEquals(viewer.calls[0].arguments, { period: "all" });
    assertEquals(viewer.calls[0].timeout, 10_000);
    assertEquals(viewer.handle.refreshing, true);
    await viewer.focus();
    assertEquals(viewer.calls.length, 1, "a pending read is not doubled");
    await viewer.answer(0, payload(2));
    assertEquals(viewer.shown, 2);
    assertEquals(viewer.handle.refreshing, false);

    await viewer.focus();
    assertEquals(viewer.calls.length, 2);
    await viewer.answer(1, payload(3));
    await viewer.visibility("visible");
    assertEquals(viewer.calls.length, 3);
    await viewer.answer(2, payload(4));

    await viewer.visibility("hidden");
    await viewer.focus();
    assertEquals(viewer.calls.length, 3, "nothing reads while hidden");
  }));

Deno.test("a host result takes priority over a read on its way", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    await viewer.focus();
    await viewer.host(payload(10));
    assertEquals(viewer.calls[0].signal.aborted, true);
    assertEquals(viewer.handle.refreshing, false);
    await viewer.answer(0, payload(2));
    assertEquals(viewer.shown, 10);
    assertEquals(viewer.errors, []);
  }));

Deno.test("a host payload without an accepted request clears the target", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    assertEquals(
      await viewer.host({ value: 2, _availableTools: [TOOL] }),
      { ok: false, code: "missing" },
    );
    await viewer.focus();
    assertEquals(viewer.calls.length, 0);
    assertEquals(viewer.handle.target, null);
    assertEquals(viewer.handle.canRefresh, false);

    await viewer.host(payload(3));
    assertEquals(
      await viewer.host({
        value: 4,
        refreshRequest: { toolName: "erpnext_doc_delete", arguments: {} },
        _availableTools: ["erpnext_doc_delete"],
      }),
      { ok: false, code: "tool-not-accepted", toolName: "erpnext_doc_delete" },
    );
    await viewer.focus();
    assertEquals(viewer.calls.length, 0);
    assertEquals(viewer.warnings.length, 2, "each cleared target is reported");
  }));

Deno.test("an unreadable host result keeps the target the screen still uses", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(5, { period: "all" }));
    const warned = viewer.warnings.length;
    await viewer.host(null);
    assertEquals(viewer.warnings.length, warned, "nothing was replaced");
    assertEquals(viewer.handle.canRefresh, true);
    await viewer.focus();
    assertEquals(viewer.calls.length, 1, "the old data is still read again");
    assertEquals(viewer.calls[0].arguments, { period: "all" });
    await viewer.answer(0, payload(6));
    assertEquals(viewer.shown, 6);
    const manual = viewer.handle.manual();
    await viewer.settle();
    assertEquals(viewer.calls.length, 2, "Retry reads the kept target");
    await viewer.answer(1, payload(7));
    assertEquals((await manual).status, "fresh");
    assertEquals(viewer.shown, 7);
  }));

Deno.test("an unreadable host result drops the read on its way", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(5));
    await viewer.focus();
    await viewer.host(null);
    assertEquals(viewer.calls[0].signal.aborted, true);
    assertEquals(viewer.handle.refreshing, false);
    // An older answer landing now would clear the error the view just showed.
    await viewer.answer(0, payload(6));
    assertEquals(viewer.shown, 5);
    await viewer.focus();
    assertEquals(viewer.calls.length, 2, "the target stays");
  }));

Deno.test("a read parked by a hold is not sent once the document is hidden", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    const release = viewer.handle.hold();
    const waiting = viewer.handle.afterWrite();
    await viewer.visibility("hidden");
    release();
    await viewer.settle();
    assertEquals(viewer.calls.length, 0);
    assertEquals(await waiting, { status: "skipped", reason: "hidden" });
    assertEquals(viewer.handle.refreshing, false);
    assertEquals(viewer.errors, []);
    await viewer.visibility("visible");
    assertEquals(viewer.calls.length, 1, "the next visibility change reads");
  }));

Deno.test("a read parked by a hold is not sent for a tool no longer offered", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    const release = viewer.handle.hold();
    const waiting = viewer.handle.manual();
    await viewer.host({ ...payload(2), _availableTools: [] });
    release();
    await viewer.settle();
    assertEquals(viewer.calls.length, 0);
    assertEquals(await waiting, { status: "skipped", reason: "unsupported" });
    assertEquals(viewer.handle.refreshing, false);
    assertEquals(viewer.errors, []);
  }));

Deno.test("serverTools and _availableTools gate every read", async () => {
  await withViewer({ serverTools: false }, async (viewer) => {
    await viewer.host(payload(1));
    await viewer.focus();
    assertEquals(await viewer.handle.manual(), {
      status: "skipped",
      reason: "unsupported",
    });
    assertEquals(viewer.calls.length, 0);
    assertEquals(viewer.handle.canRefresh, false);
  });
  await withViewer({}, async (viewer) => {
    await viewer.host({ ...payload(1), _availableTools: [] });
    await viewer.focus();
    assertEquals(viewer.calls.length, 0);
    assertEquals(viewer.handle.canRefresh, false);

    // A 3.0.x payload has no manifest: passive reads stay, no button.
    await viewer.host({ ...payload(1), _availableTools: undefined });
    assertEquals(viewer.handle.canRefresh, false);
    await viewer.focus();
    assertEquals(viewer.calls.length, 1);
  });
});

Deno.test("only a failed read is an error, with the existing messages", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    const cases: Array<[(call: Call) => void, string]> = [
      [(call) => call.answer({ isError: true }), "Refresh failed"],
      [
        (call) => call.fail(new Error("Request timed out")),
        "Refresh timed out",
      ],
      [(call) => call.fail(new Error("boom")), "Refresh failed"],
      [(call) => call.answer({}), "Refresh returned no data"],
    ];
    for (const [index, [respond, message]] of cases.entries()) {
      const outcome = viewer.handle.manual();
      await viewer.settle();
      respond(viewer.calls[index]);
      const result = await outcome;
      await viewer.settle();
      assert(result.status === "failed", message);
      assertEquals(result.message, message);
      assertEquals(viewer.errors.at(-1), message);
      assertEquals(viewer.handle.failure?.message, message);
      assertEquals(viewer.handle.refreshing, false);
      assertEquals(viewer.shown, 1, "the values on screen stay");
    }
    assertEquals(viewer.errors.length, cases.length);

    const outcome = viewer.handle.manual();
    await viewer.settle();
    assertEquals(viewer.handle.failure, null);
    await viewer.answer(cases.length, payload(2));
    assertEquals(await outcome, { status: "fresh" });
  }));

Deno.test("an expired read reports the timeout and aborts the call", () =>
  withViewer({ timeoutMs: 5 }, async (viewer) => {
    await viewer.host(payload(1));
    const outcome = await viewer.handle.manual();
    await viewer.settle();
    assert(outcome.status === "failed");
    assertEquals(outcome.code, "timeout");
    assertEquals(viewer.errors, ["Refresh timed out"]);
    assertEquals(viewer.calls[0].signal.aborted, true);
  }));

Deno.test("a view bug while applying is reported, not hidden", () =>
  withViewer({}, async (viewer) => {
    const logged: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args) => void logged.push(args);
    try {
      await viewer.host(payload(1));
      const bug = new TypeError("render bug");
      await viewer.replaceCallbacks({
        onResult: () => {
          throw bug;
        },
      });
      const outcome = viewer.handle.manual();
      await viewer.settle();
      await viewer.answer(0, payload(2));
      assert((await outcome).status === "failed");
      assertEquals(viewer.errors, ["Refresh failed"]);
      assertEquals(logged[0][1], bug);
    } finally {
      console.error = originalError;
    }
  }));

Deno.test("a confirmed write drops the older read and reads once", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    await viewer.focus();
    viewer.handle.invalidate();
    const first = viewer.handle.afterWrite();
    const second = viewer.handle.afterWrite();
    await viewer.settle();
    assertEquals(viewer.calls.length, 2);
    assertEquals(viewer.calls[0].signal.aborted, true);
    await viewer.answer(0, payload(2));
    assertEquals(viewer.shown, 1, "pre-write data never lands");
    await viewer.answer(1, payload(3));
    assertEquals(await first, { status: "fresh" });
    assertEquals(await second, { status: "fresh" });
    assertEquals(viewer.shown, 3);
  }));

Deno.test("a host result supersedes the reread of a write", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    const reread = viewer.handle.afterWrite();
    await viewer.settle();
    await viewer.host(payload(10));
    assertEquals(await reread, { status: "superseded" });
    assertEquals(viewer.errors, []);
  }));

Deno.test("a hidden document reads nothing, yet a write still drops the older read", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    await viewer.focus();
    await viewer.visibility("hidden");
    assertEquals(await viewer.handle.afterWrite(), {
      status: "skipped",
      reason: "hidden",
    });
    assertEquals(await viewer.handle.manual(), {
      status: "skipped",
      reason: "hidden",
    });
    assertEquals(viewer.calls.length, 1);
    assertEquals(viewer.calls[0].signal.aborted, true);
    await viewer.visibility("visible");
    assertEquals(viewer.calls.length, 2);
  }));

Deno.test("hold blocks reads until release", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    const release = viewer.handle.hold();
    await viewer.focus();
    const waiting = viewer.handle.manual();
    await viewer.settle();
    assertEquals(viewer.calls.length, 0);
    release();
    await viewer.settle();
    assertEquals(viewer.calls.length, 1);
    await viewer.answer(0, payload(2));
    assertEquals(await waiting, { status: "fresh" });
  }));

Deno.test("a re-read may rename the target; without one the target stays", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1, { period: "all" }));
    await viewer.focus();
    await viewer.answer(0, payload(2, { period: "this_year" }));
    await viewer.focus();
    assertEquals(viewer.calls[1].arguments, { period: "this_year" });
    await viewer.answer(1, { value: 3, _availableTools: [TOOL] });
    await viewer.focus();
    assertEquals(viewer.calls[2].arguments, { period: "this_year" });
    assertEquals(viewer.warnings, []);
  }));

Deno.test("callbacks of the latest render are the ones used", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    const later: string[] = [];
    await viewer.replaceCallbacks({
      onError: (message) => void later.push(message),
    });
    const outcome = viewer.handle.manual();
    await viewer.settle();
    viewer.calls[0].answer({ isError: true });
    await outcome;
    assertEquals(later, ["Refresh failed"]);
    assertEquals(viewer.errors, []);
  }));

Deno.test("unmounting removes the triggers and drops the pending read", () =>
  withViewer({}, async (viewer) => {
    await viewer.host(payload(1));
    await viewer.focus();
    await viewer.unmount();
    assertEquals(viewer.calls[0].signal.aborted, true);
    await viewer.focus();
    assertEquals(viewer.calls.length, 1);
  }));

Deno.test("a disabled viewer (fixture) never reads", () =>
  withViewer({ enabled: false }, async (viewer) => {
    await viewer.host(payload(1));
    await viewer.focus();
    assertEquals(viewer.handle.canRefresh, false);
    assertEquals(await viewer.handle.manual(), {
      status: "skipped",
      reason: "unsupported",
    });
    assertEquals(viewer.calls.length, 0);
  }));

Deno.test("a timer tick waits a full interval after any read", async () => {
  let now = 1_000;
  let tickTimer = () => {};
  const originalNow = Date.now;
  const originalInterval = globalThis.setInterval;
  const originalClear = globalThis.clearInterval;
  Date.now = () => now;
  globalThis.setInterval = ((run: () => void) => {
    tickTimer = run;
    return 1;
  }) as typeof globalThis.setInterval;
  globalThis.clearInterval = () => {};
  try {
    await withViewer({ intervalMs: 100 }, async (viewer) => {
      await viewer.host(payload(1));
      const fire = async () => {
        tickTimer();
        await viewer.settle();
      };
      await viewer.focus();
      await viewer.answer(0, payload(2));
      now += 99;
      await fire();
      assertEquals(viewer.calls.length, 1, "the focus read is too recent");
      await viewer.focus();
      assertEquals(viewer.calls.length, 2, "focus itself has no floor");
      await viewer.answer(1, payload(3));
      now += 100;
      await fire();
      assertEquals(viewer.calls.length, 3);
    });
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalInterval;
    globalThis.clearInterval = originalClear;
  }
});

Deno.test("intervalMs adds a timer", () =>
  withViewer({ intervalMs: 5 }, async (viewer) => {
    await viewer.host(payload(1));
    for (let i = 0; i < 200 && viewer.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assertEquals(viewer.calls.length, 1);
  }));
