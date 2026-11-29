/**
 * The invoice viewer's data refresh, with the real component and the real
 * `@mcpview/view/refresh` engine. Needs the UI npm packages: run through
 * `deno task test:buy-evidence-app` (excluded from the root `deno test`).
 */
import { assert, assertEquals } from "@std/assert";
import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type {
  InvoiceDocumentRef,
  InvoiceFocusReceiver,
} from "../../shared/document-follow.ts";
import type { ToolResultPayload } from "../../shared/refresh.ts";
import {
  ViewerAppContext,
  ViewerInteractionsContext,
} from "../../shared/viewer-app.ts";
import { InvoiceViewer } from "./InvoiceViewer.tsx";

declare global {
  // Defined by the Vite build. Set here so the viewer takes the fake App.
  var __ERP_DECLARED_HOST__: boolean;
}

const GET_TOOL = "erpnext_sales_invoice_get";
const SUBMIT_TOOL = "erpnext_sales_invoice_submit";
const TOOLS = [GET_TOOL, SUBMIT_TOOL];
/** The viewer's pause before it reads a write back. */
const READBACK_DELAY_MS = 1_500;

function payload(
  name = "SINV-1",
  party = "First",
  overrides: Record<string, unknown> = {},
) {
  return {
    data: {
      doctype: "Sales Invoice",
      name,
      customer: "CUST-1",
      customer_name: party,
      status: "Draft",
      docstatus: 0,
      grand_total: 100,
      items: [],
    },
    refreshRequest: { toolName: GET_TOOL, arguments: { name } },
    _availableTools: TOOLS,
    ...overrides,
  };
}

interface Call {
  name: string;
  arguments: Record<string, unknown>;
  timeout: number | undefined;
  signal: AbortSignal | undefined;
  answer: (result: ToolResultPayload) => void;
  fail: (error: Error) => void;
}

const data = (value: unknown): ToolResultPayload => ({
  structuredContent: value,
});

const submitted = (party = "Written back") => {
  const value = payload("SINV-1", party);
  value.data.docstatus = 1;
  value.data.status = "Unpaid";
  return data(value);
};

/** Swap a global for one test; returns the restore function. */
function stub(target: object, name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, {
    configurable: true,
    writable: true,
    value,
  });
  return () => {
    if (previous) Object.defineProperty(target, name, previous);
    else delete (target as Record<string, unknown>)[name];
  };
}

async function mount() {
  const dom = parseHTML("<!doctype html><html><body></body></html>");
  let visibility = "visible";
  Object.defineProperty(dom.document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });

  // A manual clock for the timer: `Date.now` and `setInterval` only.
  let now = 1_000_000;
  const intervals = new Map<
    number,
    { run: () => void; every: number; next: number }
  >();
  let intervalId = 0;

  // The read-back pause is held by the test; every other timer is real.
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const pauses = new Map<number, () => void>();
  let pauseId = 1_000_000;
  const restores = [
    stub(globalThis, "document", dom.document),
    stub(globalThis, "__ERP_DECLARED_HOST__", true),
    stub(
      globalThis,
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    ),
    stub(globalThis, "getComputedStyle", () => ({ direction: "ltr" })),
    stub(globalThis, "Element", dom.Element),
    stub(globalThis, "HTMLElement", dom.HTMLElement),
    stub(globalThis, "Node", dom.Node),
    stub(
      globalThis,
      "setTimeout",
      (run: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms !== READBACK_DELAY_MS) {
          return realSetTimeout(run, ms, ...rest);
        }
        const id = ++pauseId;
        pauses.set(id, run);
        return id;
      },
    ),
    stub(globalThis, "clearTimeout", (id: number) => {
      if (!pauses.delete(id)) realClearTimeout(id);
    }),
    stub(Date, "now", () => now),
    stub(globalThis, "setInterval", (run: () => void, every: number) => {
      intervals.set(++intervalId, { run, every, next: now + every });
      return intervalId;
    }),
    stub(globalThis, "clearInterval", (id: number) => intervals.delete(id)),
    stub(console, "warn", () => {}),
    stub(console, "error", () => {}),
  ];

  const calls: Call[] = [];
  const app = {
    ontoolinputpartial: undefined as (() => void) | undefined,
    ontoolresult: undefined as
      | ((result: ToolResultPayload) => void)
      | undefined,
    getHostCapabilities: () => ({ serverTools: {} }),
    getHostContext: () => ({ toolInfo: { tool: { name: GET_TOOL } } }),
    connect: () => Promise.resolve(),
    callServerTool: (
      params: { name: string; arguments: Record<string, unknown> },
      options?: { timeout?: number; signal?: AbortSignal },
    ) =>
      new Promise<ToolResultPayload>((resolve, reject) => {
        calls.push({
          name: params.name,
          arguments: params.arguments,
          timeout: options?.timeout,
          signal: options?.signal,
          answer: resolve,
          fail: reject,
        });
      }),
  };

  let receiver: InvoiceFocusReceiver | null = null;
  const interactions = {
    setInvoiceFocus: (next: InvoiceFocusReceiver | null) => {
      receiver = next;
    },
  };

  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const settle = async () => {
    for (let turn = 0; turn < 2; turn++) {
      await act(async () => {
        await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
      });
    }
  };
  await act(() => {
    render(
      h(
        ViewerAppContext.Provider,
        // deno-lint-ignore no-explicit-any
        { value: app as any },
        h(
          ViewerInteractionsContext.Provider,
          { value: interactions },
          h(InvoiceViewer, {}),
        ),
      ),
      root,
    );
  });
  await settle();

  const perform = async (action: () => void) => {
    await act(action);
    await settle();
  };
  const click = (element: Element) =>
    perform(() =>
      void element.dispatchEvent(
        new dom.Event("click", { bubbles: true, cancelable: true }),
      )
    );
  const buttons = () => [...root.querySelectorAll("button")] as Element[];
  const buttonBy = (matches: (button: Element) => boolean, what: string) => {
    const found = buttons().find(matches);
    assert(found, `missing button ${what}`);
    return found;
  };
  const of = (name: string) => calls.filter((call) => call.name === name);
  const submitButton = () =>
    buttons().find((button) =>
      button.getAttribute("title") === "Submit invoice"
    );

  return {
    calls,
    of,
    root: () => root,
    click,
    reads: () => of(GET_TOOL),
    text: () => root.textContent ?? "",
    pauses: () => pauses.size,
    /** Move the clock, firing the interval at each due time. */
    advance: (ms: number) =>
      perform(() => {
        const end = now + ms;
        for (const interval of intervals.values()) {
          while (interval.next <= end) {
            now = interval.next;
            interval.next += interval.every;
            interval.run();
          }
        }
        now = end;
      }),
    submitButton,
    host: (result: ToolResultPayload) =>
      perform(() => app.ontoolresult!(result)),
    focus: () => perform(() => void dispatchEvent(new Event("focus"))),
    visibility: (next: "visible" | "hidden") =>
      perform(() => {
        visibility = next;
        dom.document.dispatchEvent(new dom.Event("visibilitychange"));
      }),
    /** Submit through the confirmation sheet, up to the call of the tool. */
    async submit() {
      const button = submitButton();
      assert(button, "missing button Submit invoice");
      await click(button);
      await click(buttonBy(
        (button) => button.textContent?.trim() === "Submit the invoice",
        "Submit the invoice",
      ));
    },
    /** A linked panel asks this one to show an invoice. */
    async follow(name: string) {
      const target: InvoiceDocumentRef = { doctype: "Sales Invoice", name };
      let accepted: boolean | undefined;
      await perform(() => {
        accepted = receiver?.(target);
      });
      assertEquals(accepted, true, "the focus receiver took the invoice");
    },
    /** Attach a file through the real input, up to the call of the tool. */
    async attach() {
      const restore = stub(
        globalThis,
        "FileReader",
        class {
          result: string | null = null;
          error = null;
          onload: (() => void) | null = null;
          onloadend: (() => void) | null = null;
          readAsDataURL() {
            this.result = "data:application/pdf;base64,QQ==";
            queueMicrotask(() => {
              this.onload?.();
              this.onloadend?.();
            });
          }
        },
      );
      try {
        const input = root.querySelector('input[type="file"]') as Element;
        assert(input, "missing file input");
        Object.defineProperty(input, "files", {
          configurable: true,
          value: [{ name: "plan.pdf" }],
        });
        await perform(() =>
          void input.dispatchEvent(
            new dom.Event("change", { bubbles: true, cancelable: true }),
          )
        );
      } finally {
        restore();
      }
    },
    /** The read-back pause ends. */
    elapse: () =>
      perform(() => {
        const due = [...pauses.entries()];
        pauses.clear();
        for (const [, run] of due) run();
      }),
    answer: (call: Call, result: ToolResultPayload) =>
      perform(() => call.answer(result)),
    fail: (call: Call, error: Error) => perform(() => call.fail(error)),
    async unmount() {
      await act(() => {
        render(null, root);
      });
      for (const restore of restores.reverse()) restore();
    },
  };
}

type Viewer = Awaited<ReturnType<typeof mount>>;

function test(name: string, run: (viewer: Viewer) => Promise<void>): void {
  Deno.test(`invoice refresh: ${name}`, async () => {
    const viewer = await mount();
    try {
      await run(viewer);
    } finally {
      await viewer.unmount();
    }
  });
}

/** The same, with a first invoice on screen. */
function withInvoice(
  name: string,
  run: (viewer: Viewer) => Promise<void>,
): void {
  test(name, async (viewer) => {
    await viewer.host(data(payload()));
    await run(viewer);
  });
}

/** Up to the answer of the submit tool: the read-back pause is running. */
async function submitAccepted(viewer: Viewer) {
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
}

/* ── Triggers and the target ─────────────────────────────────────────────── */

test("nothing is read before an invoice", async (viewer) => {
  await viewer.focus();
  await viewer.visibility("visible");
  await viewer.host({ isError: true });
  await viewer.focus();
  assertEquals(viewer.calls, []);
});

withInvoice(
  "focus reads the invoice's own request, bounded to 10 s",
  async (viewer) => {
    await viewer.focus();
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, { name: "SINV-1" });
    assertEquals(viewer.reads()[0].timeout, 10_000);
    // A focus read is a poll: nothing says it is under way.
    assert(!viewer.text().includes("Refreshing…"));
    await viewer.answer(
      viewer.reads()[0],
      data(payload("SINV-1", "Reloaded")),
    );
    assert(viewer.text().includes("Reloaded"));
    assert(!viewer.text().includes("Refreshing…"));
  },
);

withInvoice("a request naming another tool is never called", async (viewer) => {
  await viewer.host(data(payload("SINV-1", "First", {
    refreshRequest: { toolName: "erpnext_sales_invoice_list", arguments: {} },
    _availableTools: ["erpnext_sales_invoice_list"],
  })));
  await viewer.focus();
  assertEquals(viewer.calls, []);
});

withInvoice("nothing reads while the document is hidden", async (viewer) => {
  await viewer.visibility("hidden");
  await viewer.focus();
  assertEquals(viewer.reads().length, 0);
  await viewer.visibility("visible");
  assertEquals(viewer.reads().length, 1);
});

withInvoice(
  "a failed focus read keeps the invoice and says nothing",
  async (viewer) => {
    await viewer.focus();
    await viewer.fail(viewer.reads()[0], new Error("Timed out"));
    assert(!viewer.text().includes("Refresh"));
    assert(viewer.text().includes("First"));
  },
);

withInvoice("a host result drops the read on its way", async (viewer) => {
  await viewer.focus();
  await viewer.host(data(payload("SINV-1", "Pushed")));
  await viewer.answer(viewer.reads()[0], data(payload("SINV-1", "Stale")));
  assert(viewer.text().includes("Pushed"));
  assert(!viewer.text().includes("Stale"));
});

withInvoice(
  "a host error drops the read on its way and keeps the target",
  async (viewer) => {
    await viewer.focus();
    await viewer.host({
      isError: true,
      content: [{ type: "text", text: "host failed" }],
    });
    await viewer.answer(viewer.reads()[0], data(payload("SINV-1", "Stale")));
    assert(viewer.text().includes("host failed"));
    assert(!viewer.text().includes("Stale"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 2);
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-1" });
  },
);

/* ── Lifecycle writes ────────────────────────────────────────────────────── */

withInvoice(
  "a submit blocks every read until its canonical reread",
  async (viewer) => {
    await submitAccepted(viewer);
    assertEquals(viewer.pauses(), 1, "the read-back pause");
    await viewer.focus();
    await viewer.visibility("visible");
    assertEquals(viewer.reads().length, 0, "blocked during the pause");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1, "one canonical reread");
    assertEquals(viewer.reads()[0].arguments, { name: "SINV-1" });
    await viewer.focus();
    assertEquals(viewer.reads().length, 1, "no read beside it");
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Submitted"));
    assert(!viewer.text().includes("Refresh failed"));
    assertEquals(viewer.submitButton(), undefined);
    await viewer.focus();
    assertEquals(viewer.reads().length, 2, "reads resume");
  },
);

withInvoice(
  "a read in flight before the submit never answers for it",
  async (viewer) => {
    await viewer.focus();
    await submitAccepted(viewer);
    await viewer.answer(
      viewer.reads()[0],
      data(payload("SINV-1", "Before the write")),
    );
    assert(!viewer.text().includes("Before the write"));
    await viewer.elapse();
    assertEquals(viewer.reads().length, 2);
    await viewer.answer(viewer.reads()[1], submitted());
    assert(viewer.text().includes("Written back"));
  },
);

withInvoice(
  "a failed canonical reread says so and keeps the buttons locked",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.fail(viewer.reads()[0], new Error("down"));
    assert(viewer.text().includes("Refresh failed"));
    assertEquals(viewer.submitButton(), undefined, "still locked");
    await viewer.focus();
    assertEquals(viewer.reads().length, 2, "reads resume");
    await viewer.answer(viewer.reads()[1], submitted());
    assert(viewer.text().includes("Written back"));
  },
);

withInvoice(
  "a canonical reread while hidden says so; the next visible read unlocks",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.visibility("hidden");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 0);
    assert(viewer.text().includes("Refresh failed"));
    await viewer.visibility("visible");
    assertEquals(viewer.reads().length, 1);
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
  },
);

withInvoice(
  "a host result of the invoice during the pause is ignored: the read decides",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(submitted("Pushed"));
    assert(!viewer.text().includes("Pushed"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 0, "still blocked by the write");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1, "the canonical reread runs");
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
    assert(!viewer.text().includes("Refresh failed"));
  },
);

withInvoice(
  "another invoice replacing the canonical reread is not an error",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.host(data(payload("SINV-2", "Second")));
    // The dropped read answers late: ignored.
    await viewer.answer(viewer.reads()[0], submitted("Stale"));
    assert(viewer.text().includes("Second"));
    assert(!viewer.text().includes("Stale"));
    assert(!viewer.text().includes("Refresh failed"));
    // The owed read is asked again, for the invoice now on screen.
    assertEquals(viewer.reads().length, 2);
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-2" });
    await viewer.answer(
      viewer.reads()[1],
      data(payload("SINV-2", "Second again")),
    );
    assert(viewer.text().includes("Second again"));
  },
);

withInvoice(
  "reopening the same invoice while a write is pending reads it again",
  async (viewer) => {
    await viewer.submit();
    await viewer.host(data(payload("SINV-2", "Second")));
    await viewer.host(data(payload("SINV-1", "Reopened")));
    // A read that may predate the write is on its way.
    await viewer.focus();
    assertEquals(viewer.reads().length, 1);
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    assertEquals(viewer.reads().length, 2, "forced reread");
    assertEquals(viewer.reads()[0].signal?.aborted, true);
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-1" });
    assertEquals(viewer.pauses(), 0, "the old action stops there");
    await viewer.answer(viewer.reads()[1], submitted());
    assert(viewer.text().includes("Written back"));
  },
);

/* ── Delayed rereads ─────────────────────────────────────────────────────── */

const FILE_TOOLS = [...TOOLS, "erpnext_file_list", "erpnext_file_upload"];
const withFiles = (name = "SINV-1", party = "First") =>
  data(payload(name, party, { _availableTools: FILE_TOOLS }));
const emptyFileList = data({ data: [] });

/** An invoice with attachments, its first list answered, one file uploaded. */
async function uploaded(viewer: Viewer) {
  await viewer.host(withFiles());
  await viewer.answer(viewer.of("erpnext_file_list")[0], emptyFileList);
  await viewer.attach();
  await viewer.answer(viewer.of("erpnext_file_upload")[0], data({ ok: true }));
}

test("an attachment blocks every read until its delayed reread", async (viewer) => {
  await uploaded(viewer);
  assertEquals(viewer.pauses(), 1);
  await viewer.focus();
  await viewer.visibility("hidden");
  await viewer.visibility("visible");
  assertEquals(viewer.reads().length, 0, "blocked across the delay");
  await viewer.elapse();
  assertEquals(viewer.reads().length, 1, "one reread");
  await viewer.answer(viewer.reads()[0], withFiles("SINV-1", "Reread"));
  assert(viewer.text().includes("Reread"));
  assert(!viewer.text().includes("Refresh failed"));
  await viewer.focus();
  assertEquals(viewer.reads().length, 2, "reads resume");
});

test("a failed delayed reread reports it", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  await viewer.fail(viewer.reads()[0], new Error("Timed out"));
  assert(viewer.text().includes("Refresh failed"));
});

test("newer host data replacing the delayed reread is not an error", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  await viewer.host(withFiles("SINV-1", "Pushed"));
  await viewer.answer(viewer.reads()[0], withFiles("SINV-1", "Stale"));
  assert(viewer.text().includes("Pushed"));
  assert(!viewer.text().includes("Stale"));
  assert(!viewer.text().includes("Refresh failed"));
});

test("an empty host result during the delayed reread asks it again", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  // Nothing new on screen: the reread is not dropped, it is asked again.
  await viewer.host({ content: [] });
  assertEquals(viewer.reads().length, 2);
  assertEquals(viewer.reads()[1].signal?.aborted, false);
  assert(!viewer.text().includes("Refresh failed"));
  await viewer.fail(viewer.reads()[1], new Error("down"));
  assert(viewer.text().includes("Refresh failed"));
});

withInvoice(
  "an empty host result during a submit's reread is not a confirmed readback",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.host({ content: [] });
    assert(!viewer.text().includes("Written back"));
    assertEquals(viewer.reads().length, 2, "the reread is asked again");
    await viewer.fail(viewer.reads()[1], new Error("down"));
    assert(viewer.text().includes("Refresh failed"));
    assert(!viewer.text().includes("Written back"));
  },
);

test("following the same invoice during the delayed reread frees the block", async (viewer) => {
  await uploaded(viewer);
  assertEquals(viewer.pauses(), 1);
  await viewer.follow("SINV-1");
  assertEquals(viewer.pauses(), 0, "the delayed reread is dropped");
  await viewer.focus();
  assertEquals(viewer.reads().length, 1, "no block left behind");
});

/* ── Following another invoice ───────────────────────────────────────────── */

withInvoice(
  "following another invoice holds reads and writes until it arrives",
  async (viewer) => {
    await viewer.focus();
    await viewer.follow("SINV-2");
    assertEquals(viewer.reads().length, 2);
    assertEquals(viewer.reads()[0].signal?.aborted, true, "root read dropped");
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-2" });
    assertEquals(viewer.reads()[1].timeout, 10_000);
    assert(viewer.text().includes("Refreshing…"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 2, "no read during the follow");
    await viewer.submit();
    assertEquals(viewer.of(SUBMIT_TOOL).length, 0, "no write during it");
    await viewer.answer(viewer.reads()[0], data(payload("SINV-1", "Stale")));
    assert(!viewer.text().includes("Stale"));
    // The followed invoice is read again by its own name, whatever it says.
    await viewer.answer(
      viewer.reads()[1],
      data(payload("SINV-2", "Second", {
        refreshRequest: { toolName: "erpnext_quotation_get", arguments: {} },
      })),
    );
    assert(viewer.text().includes("Second"));
    assert(!viewer.text().includes("Refreshing…"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 3);
    assertEquals(viewer.reads()[2].arguments, { name: "SINV-2" });
  },
);

for (
  const [title, end, message] of [
    [
      "a follow answering another invoice",
      (viewer: Viewer, call: Call) =>
        viewer.answer(call, data(payload("SINV-3", "Wrong"))),
      "Failed to parse invoice payload",
    ],
    [
      "a failed follow",
      (viewer: Viewer, call: Call) => viewer.fail(call, new Error("down")),
      "Refresh failed",
    ],
    [
      "a follow answered with a tool error",
      (viewer: Viewer, call: Call) =>
        viewer.answer(call, {
          isError: true,
          content: [{ type: "text", text: "no such invoice" }],
        }),
      "no such invoice",
    ],
  ] as const
) {
  withInvoice(`${title} keeps the old target`, async (viewer) => {
    await viewer.follow("SINV-2");
    await end(viewer, viewer.reads()[0]);
    assert(viewer.text().includes(message), message);
    assert(viewer.text().includes("First"));
    assert(!viewer.text().includes("Wrong"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 2, "reads resume");
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-1" });
  });
}

withInvoice("a host result aborts the follow", async (viewer) => {
  await viewer.follow("SINV-2");
  await viewer.host(data(payload("SINV-4", "Pushed")));
  assertEquals(viewer.reads()[0].signal?.aborted, true);
  assert(!viewer.text().includes("Refreshing…"));
  await viewer.answer(viewer.reads()[0], data(payload("SINV-2", "Late")));
  assert(!viewer.text().includes("Late"));
  await viewer.focus();
  assertEquals(viewer.reads().length, 2, "no hold left behind");
  assertEquals(viewer.reads()[1].arguments, { name: "SINV-4" });
});

withInvoice(
  "another follow replaces the first; coming back reads nothing",
  async (viewer) => {
    await viewer.follow("SINV-2");
    await viewer.follow("SINV-3");
    assertEquals(viewer.reads()[0].signal?.aborted, true);
    await viewer.focus();
    assertEquals(viewer.reads().length, 2, "still held by the second");
    await viewer.follow("SINV-1");
    assertEquals(viewer.reads()[1].signal?.aborted, true);
    assertEquals(viewer.reads().length, 2);
    assert(!viewer.text().includes("Refreshing…"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 3, "no hold left behind");
    assertEquals(viewer.reads()[2].arguments, { name: "SINV-1" });
  },
);

withInvoice(
  "a write's reread due during a follow waits for the follow to end",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.follow("SINV-2");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1, "only the follow read");
    assert(!viewer.text().includes("Refresh failed"), "not missed yet");
    await viewer.fail(viewer.reads()[0], new Error("down"));
    assertEquals(viewer.reads().length, 2, "the reread is asked again");
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-1" });
    await viewer.answer(viewer.reads()[1], submitted());
    assert(viewer.text().includes("Written back"));
    assert(!viewer.submitButton(), "locked or submitted");
  },
);

withInvoice(
  "a failed follow during the pause leaves the write's block in place",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.follow("SINV-2");
    await viewer.fail(viewer.reads()[0], new Error("down"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 1, "still blocked by the write");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 2);
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-1" });
  },
);

withInvoice(
  "a follow during the canonical reread drops it without an error",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.follow("SINV-2");
    assertEquals(viewer.reads()[0].signal?.aborted, true);
    await viewer.answer(viewer.reads()[0], submitted("Stale"));
    assert(!viewer.text().includes("Stale"));
    assert(!viewer.text().includes("Refresh failed"));
    await viewer.answer(viewer.reads()[1], data(payload("SINV-2", "Second")));
    assertEquals(viewer.reads().length, 2, "nothing queued behind it");
    assert(viewer.text().includes("Second"));
  },
);

/* ── A follow that ends without the other invoice ────────────────────────── */

/** A submit whose canonical reread is in flight. */
async function rereadPending(viewer: Viewer) {
  await submitAccepted(viewer);
  await viewer.elapse();
  assertEquals(viewer.reads().length, 1);
}

for (
  const [title, end] of [
    [
      "a follow that fails",
      (viewer: Viewer) => viewer.fail(viewer.reads()[1], new Error("down")),
    ],
    [
      "a follow answering a tool error",
      (viewer: Viewer) => viewer.answer(viewer.reads()[1], { isError: true }),
    ],
    [
      "a follow answering another invoice",
      (viewer: Viewer) =>
        viewer.answer(viewer.reads()[1], data(payload("SINV-3", "Wrong"))),
    ],
    ["coming back", (viewer: Viewer) => viewer.follow("SINV-1")],
    [
      "an empty host result",
      (viewer: Viewer) => viewer.host({ content: [] }),
    ],
  ] as const
) {
  withInvoice(`${title} resumes the canonical reread`, async (viewer) => {
    await rereadPending(viewer);
    await viewer.follow("SINV-2");
    assertEquals(viewer.reads()[0].signal?.aborted, true);
    await end(viewer);
    assertEquals(viewer.reads().length, 3, "the reread is asked again");
    assertEquals(viewer.reads()[2].arguments, { name: "SINV-1" });
    await viewer.answer(viewer.reads()[2], submitted());
    assert(viewer.text().includes("Written back"));
    assert(!viewer.submitButton(), "no submit button");
  });
}

withInvoice("a resumed reread that fails says so", async (viewer) => {
  await rereadPending(viewer);
  await viewer.follow("SINV-2");
  await viewer.fail(viewer.reads()[1], new Error("down"));
  await viewer.fail(viewer.reads()[2], new Error("Timed out"));
  assert(viewer.text().includes("Refresh timed out"));
  assert(!viewer.submitButton(), "still locked");
});

test("a follow that fails resumes a delayed attachment reread", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  await viewer.follow("SINV-2");
  await viewer.fail(viewer.reads()[1], new Error("down"));
  assertEquals(viewer.reads().length, 3);
  await viewer.answer(viewer.reads()[2], withFiles("SINV-1", "Reread"));
  assert(viewer.text().includes("Reread"));
});

test("a failed follow leaves a later write's block in place", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  // This reread stays owed: it failed.
  await viewer.fail(viewer.reads()[0], new Error("down"));
  await viewer.answer(viewer.of("erpnext_file_list")[1], emptyFileList);
  await viewer.attach();
  await viewer.answer(viewer.of("erpnext_file_upload")[1], data({ ok: true }));
  await viewer.follow("SINV-2");
  await viewer.fail(viewer.reads()[1], new Error("down"));
  assertEquals(viewer.reads().length, 2, "the new write is still settling");
  await viewer.elapse();
  assertEquals(viewer.reads().length, 3, "its own reread");
});

withInvoice(
  "a failed follow resumes the reread of a reopened invoice",
  async (viewer) => {
    await viewer.submit();
    await viewer.host(data(payload("SINV-2", "Second")));
    await viewer.host(data(payload("SINV-1", "Reopened")));
    await viewer.follow("SINV-3");
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    assertEquals(viewer.reads().length, 1, "only the follow read");
    await viewer.fail(viewer.reads()[0], new Error("down"));
    assertEquals(viewer.reads().length, 2);
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-1" });
  },
);

/* ── A host result older than the write ──────────────────────────────────── */

const olderDraft = () => data(payload("SINV-1", "Older draft"));

withInvoice(
  "a draft older than the submit does not stand in for its readback",
  async (viewer) => {
    await rereadPending(viewer);
    await viewer.host(olderDraft());
    assert(!viewer.text().includes("Older draft"), "not shown");
    assert(!viewer.submitButton(), "still locked");
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    assertEquals(viewer.reads().length, 1, "the readback stays on its way");
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
    assert(!viewer.text().includes("Refresh failed"));
  },
);

withInvoice(
  "a draft older than the submit, during the pause, keeps the lock",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(olderDraft());
    assert(!viewer.submitButton(), "still locked");
    await viewer.focus();
    assertEquals(viewer.reads().length, 0, "still blocked by the write");
    await viewer.elapse();
    await viewer.fail(viewer.reads()[0], new Error("down"));
    assert(viewer.text().includes("Refresh failed"));
    assert(!viewer.submitButton(), "still locked");
  },
);

withInvoice(
  "a draft older than the submit leaves a follow on its way",
  async (viewer) => {
    await rereadPending(viewer);
    await viewer.follow("SINV-2");
    await viewer.host(olderDraft());
    assertEquals(viewer.reads()[1].signal?.aborted, false);
    assertEquals(viewer.reads().length, 2);
    await viewer.answer(viewer.reads()[1], data(payload("SINV-2", "Second")));
    assert(viewer.text().includes("Second"));
    assert(!viewer.text().includes("Older draft"));
  },
);

withInvoice(
  "an older draft whose manifest lacks the read does not block the readback",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(data(payload("SINV-1", "Older draft", {
      _availableTools: [SUBMIT_TOOL],
    })));
    assert(!viewer.text().includes("Older draft"), "not shown");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1, "the readback runs");
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
    assert(!viewer.text().includes("Refresh failed"));
  },
);

/* ── Coming back during the pause of an upload ───────────────────────────── */

test("coming back to the invoice before the other one arrives keeps the upload's reread", async (viewer) => {
  await uploaded(viewer);
  assertEquals(viewer.pauses(), 1);
  await viewer.follow("SINV-2");
  await viewer.follow("SINV-1");
  // The other invoice never arrived: this one is read again, by its name.
  const reads = viewer.reads().filter((call) =>
    call.arguments.name === "SINV-1" && !call.signal?.aborted
  );
  assertEquals(reads.length, 1, "the upload's reread is asked");
  await viewer.answer(reads[0], withFiles("SINV-1", "Reread"));
  assert(viewer.text().includes("Reread"));
  await viewer.focus();
  assertEquals(viewer.pauses(), 0);
});

/* ── An older result keeps the readback ──────────────────────────────────── */

/** A write tool's own answer names no read. */
const olderDraftWithoutRequest = () =>
  data(payload("SINV-1", "Older draft", { refreshRequest: undefined }));

withInvoice(
  "an older draft without a request keeps the readback and its target",
  async (viewer) => {
    await rereadPending(viewer);
    await viewer.host(olderDraftWithoutRequest());
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    await viewer.fail(viewer.reads()[0], new Error("down"));
    assert(!viewer.submitButton(), "still locked");
    await viewer.focus();
    assertEquals(viewer.reads().length, 2);
    assertEquals(viewer.reads()[1].arguments, { name: "SINV-1" });
    await viewer.answer(viewer.reads()[1], submitted());
    assert(viewer.text().includes("Written back"));
  },
);

withInvoice(
  "an older draft without a request during the pause leaves the readback to run",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(olderDraftWithoutRequest());
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, { name: "SINV-1" });
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
    assert(!viewer.text().includes("Refresh failed"));
  },
);

/* ── The same name, recreated ────────────────────────────────────────────── */

withInvoice(
  "an invoice recreated under its old name is shown and can be submitted",
  async (viewer) => {
    const cancelled = payload("SINV-1", "Cancelled one");
    cancelled.data.docstatus = 2;
    cancelled.data.status = "Cancelled";
    await viewer.host(data(cancelled));
    assert(!viewer.submitButton());
    // Deleted, then created again: a new draft under the same name.
    await viewer.host(data(payload("SINV-1", "Recreated")));
    assert(viewer.text().includes("Recreated"));
    assert(viewer.submitButton(), "the new draft can be submitted");
  },
);

withInvoice(
  "a later state pushed during the readback is left to the read",
  async (viewer) => {
    await rereadPending(viewer);
    const cancelled = payload("SINV-1", "Cancelled elsewhere");
    cancelled.data.docstatus = 2;
    cancelled.data.status = "Cancelled";
    await viewer.host(data(cancelled));
    // No state is compared: the read, sent after the write, decides.
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    assert(!viewer.text().includes("Cancelled elsewhere"));
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
    assert(!viewer.text().includes("Cancelled elsewhere"));
  },
);

/* ── Host results and writes: three rules ────────────────────────────────── */

/** `request: false` is a result that names no reread. */
const inv = (docstatus: number, request = true, party?: string) => {
  const value = payload(
    "SINV-1",
    party ?? `Party-S${docstatus}`,
    request ? {} : { refreshRequest: undefined },
  );
  value.data.docstatus = docstatus;
  value.data.status = docstatus === 0 ? "Draft" : "Unpaid";
  return data(value);
};

const answeredReads = new WeakSet<Call>();
/** The server answers every read still open with its state. */
async function drain(viewer: Viewer, docstatus: number) {
  for (let more = true; more;) {
    more = false;
    for (const call of viewer.reads()) {
      if (answeredReads.has(call) || call.signal?.aborted) continue;
      answeredReads.add(call);
      more = true;
      await viewer.answer(call, inv(docstatus));
    }
  }
}

/** The server state is on screen and nothing is held, locked or ignored. */
async function endsOnServerState(viewer: Viewer, docstatus: number) {
  await drain(viewer, docstatus);
  assert(
    viewer.text().includes(`Party-S${docstatus}`),
    "the server state is on screen",
  );
  assertEquals(
    !!viewer.submitButton(),
    docstatus === 0,
    "a draft offers its submit again: no stuck lock",
  );
  assertEquals(viewer.pauses(), 0);
  const before = viewer.reads().length;
  await viewer.focus();
  assertEquals(viewer.reads().length, before + 1, "reads are not held");
  await drain(viewer, docstatus);
  await viewer.host(inv(docstatus, true, "Pushed"));
  assert(
    viewer.text().includes("Pushed"),
    "host results are not ignored any more",
  );
}

withInvoice(
  "H1 a focus read, the readback, then an older draft",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(inv(1));
    await viewer.focus();
    await viewer.elapse();
    await viewer.host(inv(0));
    await endsOnServerState(viewer, 1);
  },
);

withInvoice(
  "H2 a result without a request during the submit call",
  async (viewer) => {
    await viewer.submit();
    await viewer.host(inv(0, false));
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.focus();
    await endsOnServerState(viewer, 1);
  },
);

withInvoice(
  "H3 a result without a request before the submit",
  async (viewer) => {
    await viewer.host(inv(0, false));
    await submitAccepted(viewer);
    await viewer.elapse();
    await endsOnServerState(viewer, 1);
  },
);

/* Rule 1: a write by this view hides its invoice from the host. */

withInvoice(
  "a host result of the invoice is ignored from the click on",
  async (viewer) => {
    await viewer.submit();
    await viewer.host(data(payload("SINV-1", "Pushed during the call")));
    assert(!viewer.text().includes("Pushed during the call"));
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
    assert(!viewer.text().includes("Pushed during the call"));
  },
);

withInvoice(
  "no docstatus is compared: a result showing the submit is ignored too",
  async (viewer) => {
    await rereadPending(viewer);
    await viewer.host(submitted("Host says submitted"));
    assert(!viewer.text().includes("Host says submitted"));
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
  },
);

withInvoice(
  "a host error during the write call is shown as usual",
  async (viewer) => {
    await viewer.submit();
    await viewer.host({
      isError: true,
      content: [{ type: "text", text: "host failed" }],
    });
    assert(viewer.text().includes("host failed"));
  },
);

withInvoice(
  "a result of another invoice is shown, and frees the first",
  async (viewer) => {
    await viewer.submit();
    await viewer.host(data(payload("SINV-2", "Second")));
    assert(viewer.text().includes("Second"));
    await viewer.host(data(payload("SINV-1", "Back on the first")));
    assert(viewer.text().includes("Back on the first"));
  },
);

withInvoice(
  "a read answered during the write call does not end the filter",
  async (viewer) => {
    await viewer.submit();
    await viewer.focus();
    await viewer.answer(
      viewer.reads()[0],
      data(payload("SINV-1", "Read mid-call")),
    );
    assert(viewer.text().includes("Read mid-call"));
    await viewer.host(data(payload("SINV-1", "Pushed")));
    assert(!viewer.text().includes("Pushed"), "still ignored");
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.answer(viewer.reads()[1], submitted());
    await viewer.host(data(payload("SINV-1", "Pushed after")));
    assert(viewer.text().includes("Pushed after"));
  },
);

withInvoice(
  "a read started before the write never ends the filter",
  async (viewer) => {
    await viewer.focus();
    await submitAccepted(viewer);
    await viewer.answer(
      viewer.reads()[0],
      data(payload("SINV-1", "Before the write")),
    );
    assert(!viewer.text().includes("Before the write"));
    await viewer.host(data(payload("SINV-1", "Pushed")));
    assert(!viewer.text().includes("Pushed"), "still ignored");
  },
);

withInvoice("a refused submit leaves nothing ignored", async (viewer) => {
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], {
    isError: true,
    content: [{ type: "text", text: "Refused" }],
  });
  await viewer.host(data(payload("SINV-1", "Pushed")));
  assert(viewer.text().includes("Pushed"));
});

withInvoice("a lost submit leaves nothing ignored", async (viewer) => {
  await viewer.submit();
  await viewer.fail(viewer.of(SUBMIT_TOOL)[0], new Error("Request timed out"));
  await viewer.host(data(payload("SINV-1", "Pushed")));
  assert(viewer.text().includes("Pushed"));
});

/* Rule 2: the invoice on screen keeps its read target. */

withInvoice(
  "a result of the same invoice without a request keeps its target",
  async (viewer) => {
    await viewer.host(inv(0, false, "Pushed"));
    assert(viewer.text().includes("Pushed"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, { name: "SINV-1" });
  },
);

withInvoice(
  "a result of the same invoice naming another tool keeps its target",
  async (viewer) => {
    await viewer.host(data(payload("SINV-1", "Pushed", {
      refreshRequest: { toolName: "erpnext_doc_list", arguments: {} },
    })));
    await viewer.focus();
    assertEquals(viewer.calls.filter((c) => c.name === "erpnext_doc_list"), []);
    assertEquals(viewer.reads().length, 1);
  },
);

withInvoice(
  "another invoice without a request does not inherit the target",
  async (viewer) => {
    await viewer.host(
      data(payload("SINV-2", "Second", { refreshRequest: undefined })),
    );
    assert(viewer.text().includes("Second"));
    await viewer.focus();
    assertEquals(viewer.calls, []);
  },
);

/* ── The viewer updates itself ───────────────────────────────────────────── */

withInvoice(
  "the invoice rereads every 15 s and never says so",
  async (viewer) => {
    await viewer.advance(14_999);
    assertEquals(viewer.reads().length, 0);
    await viewer.advance(1);
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, { name: "SINV-1" });
    assert(!viewer.text().includes("Refreshing…"));
    await viewer.answer(viewer.reads()[0], data(payload("SINV-1", "Polled")));
    assert(viewer.text().includes("Polled"));
    assert(!viewer.text().includes("Refreshing…"));
    await viewer.advance(15_000);
    assertEquals(viewer.reads().length, 2);
  },
);

withInvoice(
  "nothing is polled while the document is hidden",
  async (viewer) => {
    await viewer.visibility("hidden");
    await viewer.advance(60_000);
    assertEquals(viewer.reads().length, 0);
  },
);

withInvoice("a failed poll keeps the invoice on screen", async (viewer) => {
  await viewer.advance(15_000);
  await viewer.fail(viewer.reads()[0], new Error("down"));
  assert(viewer.text().includes("First"));
});

/* ── expected_modified: the version the user was looking at ──────────────── */

const DOC_CANCEL = "erpnext_doc_cancel";
const DOC_SUBMIT = "erpnext_doc_submit";
const SEEN = "2026-08-24 16:42:00.123456";
const NEWER = "2026-08-24 16:47:30.654321";
const CHANGED_TEXT = "changed since it was shown";

/** An invoice as ERPNext reads it: its version, state and total. */
function versioned(
  name: string,
  modified: string | null,
  party: string,
  docstatus = 0,
  grandTotal = 100,
  overrides: Record<string, unknown> = {},
) {
  const value = payload(name, party, {
    _availableTools: [...TOOLS, DOC_SUBMIT, DOC_CANCEL],
    ...overrides,
  });
  Object.assign(value.data, {
    docstatus,
    status: docstatus === 0 ? "Draft" : "Unpaid",
    grand_total: grandTotal,
  });
  if (modified !== null) Object.assign(value.data, { modified });
  return data(value);
}

const refusal = (tool: string, name = "SINV-1") =>
  ({
    isError: true,
    content: [{
      type: "text",
      text: `[${tool}] DOCUMENT_CHANGED: Sales Invoice ${name} changed ` +
        `since you read it (expected_modified "${SEEN}", current modified ` +
        `"${NEWER}"); nothing was sent to ERPNext. Recovery: reread the ` +
        `document, then retry with the new modified value.`,
    }],
  }) as ToolResultPayload;

async function cancelInvoice(viewer: Viewer) {
  const button = viewer.root().querySelectorAll("button");
  const open = [...button].find((b) =>
    b.getAttribute("title") === "Cancel invoice"
  );
  assert(open, "missing button Cancel invoice");
  await viewer.click(open);
  const confirm = [...viewer.root().querySelectorAll("button")].find((b) =>
    b.textContent?.trim() === "Cancel the invoice"
  );
  assert(confirm, "missing button Cancel the invoice");
  await viewer.click(confirm);
}

/** Nothing is locked, pending or counted as sent. */
function assertFreeAfterRefusal(viewer: Viewer, success: string) {
  assertEquals(viewer.pauses(), 0, "no read-back pause");
  assert(!viewer.text().includes("refresh failed"));
  assert(!viewer.text().includes("unconfirmed"), "not an unknown outcome");
  assert(!viewer.text().includes(success), "not a success");
  for (const button of viewer.root().querySelectorAll("button")) {
    const title = button.getAttribute("title");
    if (title !== "Submit invoice" && title !== "Cancel invoice") continue;
    assert(!button.hasAttribute("disabled"), `${title} is not disabled`);
  }
}

test("a submit sends the modified of the invoice on screen", async (viewer) => {
  await viewer.host(versioned("SINV-1", SEEN, "First"));
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL)[0].arguments, {
    name: "SINV-1",
    expected_modified: SEEN,
  });
});

test("a generic submit sends the doctype, the name and the modified", async (viewer) => {
  await viewer.host(versioned("SINV-1", SEEN, "First", 0, 100, {
    _availableTools: [GET_TOOL, DOC_SUBMIT],
  }));
  await viewer.submit();
  assertEquals(viewer.of(DOC_SUBMIT)[0].arguments, {
    doctype: "Sales Invoice",
    name: "SINV-1",
    expected_modified: SEEN,
  });
});

test("a cancel sends the modified of the invoice on screen", async (viewer) => {
  await viewer.host(versioned("SINV-1", SEEN, "Posted", 1));
  await cancelInvoice(viewer);
  assertEquals(viewer.of(DOC_CANCEL)[0].arguments, {
    doctype: "Sales Invoice",
    name: "SINV-1",
    expected_modified: SEEN,
  });
});

test("an invoice with no modified is submitted as before", async (viewer) => {
  await viewer.host(versioned("SINV-1", null, "First"));
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL)[0].arguments, { name: "SINV-1" });
});

test("a followed invoice sends its own modified, not the first one's", async (viewer) => {
  await viewer.host(versioned("SINV-1", SEEN, "First"));
  await viewer.follow("SINV-2");
  await viewer.answer(
    viewer.reads()[0],
    versioned("SINV-2", NEWER, "Second"),
  );
  assert(viewer.text().includes("Second"));
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL)[0].arguments, {
    name: "SINV-2",
    expected_modified: NEWER,
  });
});

test("a refused submit says nothing was sent, reads again, and offers the submit again", async (viewer) => {
  await viewer.host(versioned("SINV-1", SEEN, "First", 0, 100));
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], refusal(SUBMIT_TOOL));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assert(viewer.text().toLowerCase().includes("nothing was sent"));
  assertFreeAfterRefusal(viewer, "Submitted");
  // Read at once: nothing was written, so nothing is waited for.
  assertEquals(viewer.reads().length, 1);
  assertEquals(viewer.reads()[0].arguments, { name: "SINV-1" });
  await viewer.answer(
    viewer.reads()[0],
    versioned("SINV-1", NEWER, "Edited elsewhere", 0, 500),
  );
  assert(viewer.text().includes("Edited elsewhere"), "the new version shows");
  assertFreeAfterRefusal(viewer, "Submitted");
  assert(viewer.submitButton(), "the submit is offered again");
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL).length, 2);
  assertEquals(viewer.of(SUBMIT_TOOL)[1].arguments.expected_modified, NEWER);
});

test("a poll in flight when the refusal arrives cannot leave the old version on screen", async (viewer) => {
  await viewer.host(versioned("SINV-1", SEEN, "First", 0, 100));
  await viewer.advance(15_000);
  assertEquals(viewer.reads().length, 1, "a poll is in flight");
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], refusal(SUBMIT_TOOL));
  // The poll started before the refusal: it is dropped and a new read starts.
  assertEquals(viewer.reads().length, 2, "a reread of its own");
  assert(viewer.reads()[0].signal?.aborted, "the old poll is dropped");
  await viewer.answer(
    viewer.reads()[0],
    versioned("SINV-1", SEEN, "First", 0, 100),
  );
  await viewer.answer(
    viewer.reads()[1],
    versioned("SINV-1", NEWER, "Edited elsewhere", 0, 500),
  );
  assert(viewer.text().includes("Edited elsewhere"), "the new version shows");
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL)[1].arguments.expected_modified, NEWER);
});

test("a refused cancel says nothing was sent, reads again, and offers the cancel again", async (viewer) => {
  await viewer.host(versioned("SINV-1", SEEN, "Posted", 1));
  await cancelInvoice(viewer);
  await viewer.answer(viewer.of(DOC_CANCEL)[0], refusal(DOC_CANCEL));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assertFreeAfterRefusal(viewer, "Cancelled");
  assertEquals(viewer.reads().length, 1);
  await viewer.answer(
    viewer.reads()[0],
    versioned("SINV-1", NEWER, "Posted again", 1),
  );
  assert(viewer.text().includes("Posted again"));
  await cancelInvoice(viewer);
  assertEquals(viewer.of(DOC_CANCEL).length, 2);
  assertEquals(viewer.of(DOC_CANCEL)[1].arguments.expected_modified, NEWER);
});

test("a refusal on a followed invoice reads that invoice again", async (viewer) => {
  await viewer.host(versioned("SINV-1", SEEN, "First"));
  await viewer.follow("SINV-2");
  await viewer.answer(
    viewer.reads()[0],
    versioned("SINV-2", SEEN, "Second"),
  );
  await viewer.submit();
  await viewer.answer(
    viewer.of(SUBMIT_TOOL)[0],
    refusal(SUBMIT_TOOL, "SINV-2"),
  );
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assertEquals(viewer.reads().length, 2);
  assertEquals(viewer.reads()[1].arguments, { name: "SINV-2" });
  await viewer.answer(
    viewer.reads()[1],
    versioned("SINV-2", NEWER, "Second edited"),
  );
  assert(viewer.text().includes("Second edited"));
  assert(viewer.submitButton(), "the submit is offered again");
});

test("a refused Purchase Invoice submit is neither a success nor an unknown outcome", async (viewer) => {
  const pinv = (modified: string, party: string) => {
    const value = versioned("PINV-1", modified, party, 0, 100, {
      refreshRequest: { toolName: GET_TOOL, arguments: { name: "PINV-1" } },
      _availableTools: [GET_TOOL, DOC_SUBMIT],
    });
    const body = value.structuredContent as {
      data: Record<string, unknown>;
    };
    body.data.doctype = "Purchase Invoice";
    delete body.data.customer;
    body.data.supplier = party;
    return value;
  };
  await viewer.host(pinv(SEEN, "Supplier one"));
  await viewer.submit();
  assertEquals(viewer.of(DOC_SUBMIT)[0].arguments, {
    doctype: "Purchase Invoice",
    name: "PINV-1",
    expected_modified: SEEN,
  });
  await viewer.answer(viewer.of(DOC_SUBMIT)[0], refusal(DOC_SUBMIT, "PINV-1"));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assertFreeAfterRefusal(viewer, "Submitted");
  assertEquals(viewer.reads().length, 1);
  await viewer.answer(viewer.reads()[0], pinv(NEWER, "Supplier two"));
  assert(viewer.text().includes("Supplier two"));
  assert(viewer.submitButton(), "the submit is offered again");
});
