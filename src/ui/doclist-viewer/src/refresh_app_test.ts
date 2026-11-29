/**
 * The document list viewer's data refresh, with the real component and the real
 * `@mcpview/view/refresh` engine. Needs the UI npm packages: run through
 * `deno task test:buy-evidence-app` (excluded from the root `deno test`).
 */
import { assert, assertEquals } from "@std/assert";
import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { ToolResultPayload } from "../../shared/refresh.ts";
import { ViewerAppContext } from "../../shared/viewer-app.ts";
import { DoclistViewer } from "./DoclistViewer.tsx";

declare global {
  // Defined by the Vite build. Set here so the viewer takes the fake App.
  var __ERP_DECLARED_HOST__: boolean;
}

const LIST_TOOL = "erpnext_sales_invoice_list";
const ARGS = { limit: 20 };
/** The viewer's pause before it reads a write back (held by the harness). */
const READBACK_DELAY_MS = 1_500;

function payload(overrides: Record<string, unknown> = {}, label = "First") {
  return {
    data: [{ name: "SINV-1", customer: label }],
    count: 1,
    _title: "Sales Invoices",
    refreshRequest: { toolName: LIST_TOOL, arguments: ARGS },
    _availableTools: [LIST_TOOL],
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
  // The element the user is typing in, if any.
  let active: unknown = null;
  Object.defineProperty(dom.document, "activeElement", {
    configurable: true,
    get: () => active,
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
    ontoolinput: undefined as
      | ((params: { arguments: unknown }) => void)
      | undefined,
    ontoolresult: undefined as
      | ((result: ToolResultPayload) => void)
      | undefined,
    getHostCapabilities: () => ({ serverTools: {} }),
    getHostContext: () => ({ toolInfo: { tool: { name: LIST_TOOL } } }),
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
        h(DoclistViewer, {}),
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

  return {
    calls,
    root,
    of,
    reads: () => of(LIST_TOOL),
    perform,
    click,
    buttons,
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
    /** The user starts (or stops) typing in a text field. */
    typing: (on: boolean) =>
      void (active = on ? { tagName: "INPUT", type: "text" } : null),
    text: () => root.textContent ?? "",
    host: (result: ToolResultPayload) =>
      perform(() => app.ontoolresult!(result)),
    focus: () => perform(() => void dispatchEvent(new Event("focus"))),
    visibility: (next: "visible" | "hidden") =>
      perform(() => {
        visibility = next;
        dom.document.dispatchEvent(new dom.Event("visibilitychange"));
      }),
    refreshButton: () =>
      buttonBy(
        (button) => button.getAttribute("aria-label") === "Refresh",
        "Refresh",
      ),
    clickRefresh: () =>
      click(buttonBy(
        (button) => button.getAttribute("aria-label") === "Refresh",
        "Refresh",
      )),
    /** The read-back pause ends. */
    elapse: () =>
      perform(() => {
        const due = [...pauses.entries()];
        pauses.clear();
        for (const [, run] of due) run();
      }),
    answer: (call: Call, result: ToolResultPayload) =>
      perform(() => call.answer(result)),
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
  Deno.test(`doclist refresh: ${name}`, async () => {
    const viewer = await mount();
    try {
      await run(viewer);
    } finally {
      await viewer.unmount();
    }
  });
}

/** The same, with a first document on screen. */
function withDoc(
  name: string,
  run: (viewer: Viewer) => Promise<void>,
): void {
  test(name, async (viewer) => {
    await viewer.host(data(payload()));
    await run(viewer);
  });
}

withDoc("focus reads the list's own request", async (viewer) => {
  await viewer.focus();
  assertEquals(viewer.reads().length, 1);
  assertEquals(viewer.reads()[0].arguments, ARGS);
});

withDoc("a host result drops the read on its way", async (viewer) => {
  await viewer.focus();
  await viewer.host(data(payload({}, "Pushed")));
  await viewer.answer(viewer.reads()[0], data(payload({}, "Stale")));
  assert(viewer.root.textContent?.includes("Pushed"));
  assert(!viewer.root.textContent?.includes("Stale"));
});

withDoc("a host error drops the read on its way", async (viewer) => {
  await viewer.focus();
  await viewer.host({
    isError: true,
    content: [{ type: "text", text: "host failed" }],
  });
  await viewer.answer(viewer.reads()[0], data(payload({}, "Stale")));
  assert(viewer.root.textContent?.includes("host failed"));
  assert(!viewer.root.textContent?.includes("Stale"));
});

/* ── A reread owed by a row action is not lost to a host list ────────────── */

const PO_LIST = "erpnext_purchase_order_list";
const PO_GET = "erpnext_purchase_order_get";
const DOC_SUBMIT = "erpnext_doc_submit";

const poList = (status: string) =>
  data({
    doctype: "Purchase Order",
    data: [{ name: "PO-1", status }],
    count: 1,
    _title: "Purchase Orders",
    _rowAction: { toolName: PO_GET, idField: "name", argName: "name" },
    refreshRequest: { toolName: PO_LIST, arguments: { limit: 20 } },
    _availableTools: [PO_LIST, PO_GET],
  });
const poRecord = (docstatus = 0) =>
  data({
    data: {
      doctype: "Purchase Order",
      name: "PO-1",
      status: docstatus ? "To Receive" : "Draft",
      docstatus,
    },
    refreshRequest: { toolName: PO_GET, arguments: { name: "PO-1" } },
    _availableTools: [PO_GET, DOC_SUBMIT],
  });

test("N1 a row submit, then a list captured before it: the list ends up current", async (viewer) => {
  await viewer.host(poList("Draft"));
  const row = viewer.root.querySelector("tbody [data-visual-item]") ??
    viewer.root.querySelector("[data-visual-item]");
  assert(row, "missing row");
  await viewer.click(row);
  if (!viewer.of(PO_GET).length) {
    await viewer.click(row.querySelector("td") as Element);
  }
  await viewer.answer(viewer.of(PO_GET)[0], poRecord());
  const press = (matches: (button: Element) => boolean) => {
    const button = viewer.buttons().find(matches);
    assert(button, "missing button");
    return viewer.click(button);
  };
  await press((b) => b.getAttribute("aria-label") === "Submit document");
  await press((b) => b.textContent?.trim() === "Submit the document");
  await viewer.answer(viewer.of(DOC_SUBMIT)[0], data({ ok: true }));
  await viewer.focus();
  await viewer.elapse();
  await viewer.answer(viewer.of(PO_GET)[1], poRecord(1));
  await viewer.host(poList("Draft"));
  const answered = new Set<Call>();
  for (let more = true; more;) {
    more = false;
    for (const call of viewer.of(PO_LIST)) {
      if (answered.has(call) || call.signal?.aborted) continue;
      answered.add(call);
      more = true;
      await viewer.answer(call, poList("To Receive"));
    }
  }
  const shown = (viewer.root.querySelector("tbody [data-visual-item]") ??
    viewer.root.querySelector("[data-visual-item]"))?.textContent ?? "";
  assert(
    shown.includes("To Receive"),
    `the server list is on screen: ${shown}`,
  );
});

/* ── The viewer updates itself ───────────────────────────────────────────── */

const POLL_MS = 15_000;

async function openRow(viewer: Viewer) {
  const row = viewer.root.querySelector("tbody [data-visual-item]") ??
    viewer.root.querySelector("[data-visual-item]");
  assert(row, "missing row");
  await viewer.click(row);
  if (!viewer.of(PO_GET).length) {
    await viewer.click(row.querySelector("td") as Element);
  }
  await viewer.answer(viewer.of(PO_GET)[0], poRecord());
}

withDoc(
  "the list rereads every 15 s and shows nothing of it",
  async (viewer) => {
    await viewer.advance(POLL_MS - 1);
    assertEquals(viewer.reads().length, 0);
    await viewer.advance(1);
    assertEquals(viewer.reads().length, 1);
    assert(!viewer.text().includes("Refreshing"));
    await viewer.answer(viewer.reads()[0], data(payload({}, "Polled")));
    assert(viewer.text().includes("Polled"));
    await viewer.advance(POLL_MS);
    assertEquals(viewer.reads().length, 2);
  },
);

withDoc("nothing is polled while the document is hidden", async (viewer) => {
  await viewer.visibility("hidden");
  await viewer.advance(4 * POLL_MS);
  assertEquals(viewer.reads().length, 0);
});

test("the open row's detail is polled, and the row stays open", async (viewer) => {
  await viewer.host(poList("Draft"));
  await openRow(viewer);
  assert(viewer.text().includes("Draft"));
  await viewer.advance(POLL_MS);
  assertEquals(viewer.of(PO_LIST).length, 1, "the list is polled");
  assertEquals(viewer.of(PO_GET).length, 2, "and so is the open row");
  assertEquals(viewer.of(PO_GET)[1].arguments, { name: "PO-1" });
  assert(!viewer.text().includes("Loading"), "no skeleton");
  await viewer.answer(viewer.of(PO_GET)[1], poRecord(1));
  assert(viewer.text().includes("To Receive"), "the detail follows the server");
  await viewer.answer(viewer.of(PO_LIST)[0], poList("Draft"));
  assert(viewer.text().includes("To Receive"), "the row is still open");
});

test("a poll of an unchanged detail applies nothing", async (viewer) => {
  await viewer.host(poList("Draft"));
  await openRow(viewer);
  await viewer.advance(POLL_MS);
  const before = viewer.root.innerHTML;
  await viewer.answer(viewer.of(PO_GET)[1], poRecord());
  await viewer.answer(viewer.of(PO_LIST)[0], poList("Draft"));
  assertEquals(viewer.root.innerHTML, before);
  await viewer.advance(POLL_MS);
  assertEquals(viewer.of(PO_GET).length, 3, "it keeps being read");
});

test("the open row is not polled while a submit waits for its answer", async (viewer) => {
  await viewer.host(poList("Draft"));
  await openRow(viewer);
  const press = (matches: (button: Element) => boolean) => {
    const button = viewer.buttons().find(matches);
    assert(button, "missing button");
    return viewer.click(button);
  };
  await press((b) => b.getAttribute("aria-label") === "Submit document");
  await viewer.advance(2 * POLL_MS);
  assertEquals(viewer.of(PO_GET).length, 1, "the sheet is open");
  await press((b) => b.textContent?.trim() === "Submit the document");
  await viewer.advance(2 * POLL_MS);
  assertEquals(viewer.of(PO_GET).length, 1, "the submit is in flight");
  assertEquals(viewer.of(PO_LIST).length, 0);
});

/* ── expected_modified: the version the user was looking at ──────────────── */

const DOC_CANCEL = "erpnext_doc_cancel";
const SEEN = "2026-08-24 16:42:00.123456";
const NEWER = "2026-08-24 16:47:30.654321";
const CHANGED_TEXT = "changed since it was shown";

/** The open row as ERPNext reads it, with the version and an amount. */
const poVersion = (
  modified: string | null,
  docstatus: number,
  grandTotal: number,
) => {
  const value = poRecord(docstatus) as {
    structuredContent: {
      data: Record<string, unknown>;
      _availableTools: string[];
    };
  };
  const body = value.structuredContent;
  body.data.grand_total = grandTotal;
  if (modified !== null) body.data.modified = modified;
  body._availableTools = [PO_GET, DOC_SUBMIT, DOC_CANCEL];
  return data(body);
};

async function openVersioned(
  viewer: Viewer,
  modified: string | null,
  docstatus: number,
  grandTotal = 100,
) {
  await viewer.host(poList(docstatus ? "To Receive" : "Draft"));
  const row = viewer.root.querySelector("tbody [data-visual-item]") ??
    viewer.root.querySelector("[data-visual-item]");
  assert(row, "missing row");
  await viewer.click(row);
  if (!viewer.of(PO_GET).length) {
    await viewer.click(row.querySelector("td") as Element);
  }
  await viewer.answer(
    viewer.of(PO_GET)[0],
    poVersion(modified, docstatus, grandTotal),
  );
}

function press(viewer: Viewer, matches: (button: Element) => boolean) {
  const button = viewer.buttons().find(matches);
  assert(button, "missing button");
  return viewer.click(button);
}

const requestAction = (viewer: Viewer, label: string) =>
  press(viewer, (b) => b.getAttribute("aria-label") === label);
const confirmAction = (viewer: Viewer, text: string) =>
  press(viewer, (b) => b.textContent?.trim() === text);

const refusal = (tool: string) =>
  ({
    isError: true,
    content: [{
      type: "text",
      text: `[${tool}] DOCUMENT_CHANGED: Purchase Order PO-1 changed since ` +
        `you read it (expected_modified "${SEEN}", current modified ` +
        `"${NEWER}"); nothing was sent to ERPNext. Recovery: reread the ` +
        `document, then retry with the new modified value.`,
    }],
  }) as ToolResultPayload;

test("a row submit sends the modified of the row on screen", async (viewer) => {
  await openVersioned(viewer, SEEN, 0);
  await requestAction(viewer, "Submit document");
  await confirmAction(viewer, "Submit the document");
  assertEquals(viewer.of(DOC_SUBMIT)[0].arguments, {
    doctype: "Purchase Order",
    name: "PO-1",
    expected_modified: SEEN,
  });
});

test("a row cancel sends the modified of the row on screen", async (viewer) => {
  await openVersioned(viewer, SEEN, 1);
  await requestAction(viewer, "Cancel document");
  await confirmAction(viewer, "Cancel the document");
  assertEquals(viewer.of(DOC_CANCEL)[0].arguments, {
    doctype: "Purchase Order",
    name: "PO-1",
    expected_modified: SEEN,
  });
});

test("a row with no modified is submitted as before", async (viewer) => {
  await openVersioned(viewer, null, 0);
  await requestAction(viewer, "Submit document");
  await confirmAction(viewer, "Submit the document");
  assertEquals(viewer.of(DOC_SUBMIT)[0].arguments, {
    doctype: "Purchase Order",
    name: "PO-1",
  });
});

test("a refused row submit says nothing was sent, reads the row again, and offers the submit again", async (viewer) => {
  await openVersioned(viewer, SEEN, 0, 100);
  await requestAction(viewer, "Submit document");
  await confirmAction(viewer, "Submit the document");
  await viewer.answer(viewer.of(DOC_SUBMIT)[0], refusal(DOC_SUBMIT));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assert(viewer.text().toLowerCase().includes("nothing was sent"));
  // Read at once: nothing was written, so nothing is waited for.
  assertEquals(viewer.pauses(), 0);
  assertEquals(viewer.of(PO_GET).length, 2, "the row is read again");
  assertEquals(viewer.of(PO_GET)[1].arguments, { name: "PO-1" });
  await viewer.answer(viewer.of(PO_GET)[1], poVersion(NEWER, 0, 500));
  assert(viewer.text().includes("500"), "the new version is on screen");
  assert(!viewer.text().includes("To Receive"), "not a success");
  assert(!viewer.text().includes("refresh is still pending"));
  assert(!viewer.text().includes("unconfirmed"));
  const submit = viewer.buttons().find((b) =>
    b.getAttribute("aria-label") === "Submit document"
  );
  assert(submit, "the submit is offered again");
  assert(!submit.hasAttribute("disabled"), "not locked");
  await requestAction(viewer, "Submit document");
  await confirmAction(viewer, "Submit the document");
  assertEquals(viewer.of(DOC_SUBMIT).length, 2);
  assertEquals(viewer.of(DOC_SUBMIT)[1].arguments.expected_modified, NEWER);
});

test("a refused row cancel says nothing was sent and offers the cancel again", async (viewer) => {
  await openVersioned(viewer, SEEN, 1, 100);
  await requestAction(viewer, "Cancel document");
  await confirmAction(viewer, "Cancel the document");
  await viewer.answer(viewer.of(DOC_CANCEL)[0], refusal(DOC_CANCEL));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assertEquals(viewer.pauses(), 0);
  assertEquals(viewer.of(PO_GET).length, 2, "the row is read again");
  await viewer.answer(viewer.of(PO_GET)[1], poVersion(NEWER, 1, 500));
  assert(viewer.text().includes("500"), "the new version is on screen");
  const cancel = viewer.buttons().find((b) =>
    b.getAttribute("aria-label") === "Cancel document"
  );
  assert(cancel, "the cancel is offered again");
  assert(!cancel.hasAttribute("disabled"), "not locked");
});
