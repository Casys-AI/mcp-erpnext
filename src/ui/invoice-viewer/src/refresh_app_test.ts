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
    reads: () => of(GET_TOOL),
    text: () => root.textContent ?? "",
    pauses: () => pauses.size,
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
    assert(viewer.text().includes("Refreshing…"));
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
  "a failed reread keeps the invoice and says why",
  async (viewer) => {
    await viewer.focus();
    await viewer.fail(viewer.reads()[0], new Error("Timed out"));
    assert(viewer.text().includes("Refresh timed out"));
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
  "a host result during the pause releases the lock",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(submitted("Pushed"));
    await viewer.focus();
    assertEquals(viewer.reads().length, 1, "reads resume at once");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 2, "the canonical reread still runs");
    assertEquals(viewer.reads()[0].signal?.aborted, true);
    await viewer.answer(viewer.reads()[1], submitted());
    assert(!viewer.text().includes("Refresh failed"));
  },
);

withInvoice(
  "newer host data replacing the canonical reread is not an error",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.host(submitted("Pushed"));
    // The dropped read answers late: ignored.
    await viewer.answer(viewer.reads()[0], submitted("Stale"));
    assert(viewer.text().includes("Pushed"));
    assert(!viewer.text().includes("Stale"));
    assert(viewer.text().includes("Submitted"));
    assert(!viewer.text().includes("Refresh failed"));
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

test("an empty host result during the delayed reread is a missed reread", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  // Nothing new on screen: the reread is dropped without data.
  await viewer.host({ content: [] });
  assert(viewer.text().includes("Refresh failed"));
});

withInvoice(
  "an empty host result during a submit's reread is not a confirmed readback",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.host({ content: [] });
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
    assert(!viewer.submitButton(), "still locked");
    assertEquals(viewer.reads().length, 2, "the readback is still owed");
    await viewer.answer(viewer.reads()[1], submitted());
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
  "a draft older than the submit aborting a follow resumes the reread",
  async (viewer) => {
    await rereadPending(viewer);
    await viewer.follow("SINV-2");
    await viewer.host(olderDraft());
    assert(!viewer.submitButton(), "still locked");
    assertEquals(viewer.reads().length, 3);
    assertEquals(viewer.reads()[2].arguments, { name: "SINV-1" });
  },
);

/* ── A draft that arrives after the readback ─────────────────────────────── */

withInvoice(
  "a draft older than the submit arriving after the readback is not shown",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.text().includes("Written back"));
    await viewer.host(olderDraft());
    assert(!viewer.text().includes("Older draft"));
    assert(!viewer.submitButton(), "no second submit offered");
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
