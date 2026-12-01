/**
 * The document viewer's data refresh, with the real component and the real
 * `@mcpview/view/refresh` engine. Needs the UI npm packages: run through
 * `deno task test:buy-evidence-app` (excluded from the root `deno test`).
 */
import { assert, assertEquals } from "@std/assert";
import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { ToolResultPayload } from "../../shared/refresh.ts";
import { ViewerAppContext } from "../../shared/viewer-app.ts";
import { DocViewer } from "./DocViewer.tsx";

declare global {
  // Defined by the Vite build. Set here so the viewer takes the fake App.
  var __ERP_DECLARED_HOST__: boolean;
}

const GET_TOOL = "erpnext_task_get";
const SUBMIT_TOOL = "erpnext_doc_submit";
const ARGS = { name: "TASK-1" };
/** The viewer's pause before it reads a write back. */
const READBACK_DELAY_MS = 1_500;

function payload(overrides: Record<string, unknown> = {}, subject = "First") {
  return {
    data: {
      doctype: "Task",
      name: "TASK-1",
      subject,
      status: "Open",
      docstatus: 0,
    },
    refreshRequest: { toolName: GET_TOOL, arguments: ARGS },
    _availableTools: [GET_TOOL, SUBMIT_TOOL],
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

/** The one DocType whose lost submit answer leaves the outcome unknown. */
const purchaseInvoice = () => ({
  ...payload(),
  data: {
    doctype: "Purchase Invoice",
    name: "PINV-1",
    status: "Draft",
    docstatus: 0,
  },
  refreshRequest: { toolName: GET_TOOL, arguments: { name: "PINV-1" } },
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
        h(DocViewer, {}),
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
    reads: () => of(GET_TOOL),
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
    /** Submit through the confirmation sheet, up to the call of the tool. */
    async submit() {
      await click(buttonBy(
        (button) => button.getAttribute("aria-label") === "Submit document",
        "Submit document",
      ));
      await click(buttonBy(
        (button) => button.textContent?.trim() === "Submit the document",
        "Submit the document",
      ));
    },
    /** Cancel through the confirmation sheet, up to the call of the tool. */
    async cancel() {
      await click(buttonBy(
        (button) => button.getAttribute("aria-label") === "Cancel document",
        "Cancel document",
      ));
      await click(buttonBy(
        (button) => button.textContent?.trim() === "Cancel the document",
        "Cancel the document",
      ));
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
  Deno.test(`doc refresh: ${name}`, async () => {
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

const submitted = (value = payload({}, "Written back")) => {
  value.data.docstatus = 1;
  return data(value);
};

test("nothing is read before a document", async (viewer) => {
  await viewer.focus();
  await viewer.visibility("visible");
  await viewer.host({ isError: true });
  await viewer.focus();
  assertEquals(viewer.calls, []);
});

withDoc(
  "focus reads the document's own request, bounded to 10 s",
  async (viewer) => {
    await viewer.focus();
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, ARGS);
    assertEquals(viewer.reads()[0].timeout, 10_000);
  },
);

withDoc("a request naming another tool is never called", async (viewer) => {
  const other = payload({
    refreshRequest: { toolName: "erpnext_doc_list", arguments: {} },
  });
  other.data.name = "TASK-2";
  await viewer.host(data(other));
  await viewer.focus();
  assertEquals(viewer.calls, []);
  assertEquals(
    viewer.root.querySelector('button[aria-label="Refresh"]'),
    null,
    "no refresh button without an accepted request",
  );
});

withDoc("nothing reads while the document is hidden", async (viewer) => {
  await viewer.visibility("hidden");
  await viewer.focus();
  assertEquals(viewer.reads().length, 0);
  await viewer.visibility("visible");
  assertEquals(viewer.reads().length, 1);
});

withDoc("the refresh button reads once, not forced", async (viewer) => {
  await viewer.clickRefresh();
  assertEquals(viewer.reads().length, 1);
  await viewer.answer(viewer.reads()[0], data(payload({}, "Reloaded")));
  assert(viewer.root.textContent?.includes("Reloaded"));
});

withDoc(
  "a failed focus read keeps the document and says nothing",
  async (viewer) => {
    await viewer.focus();
    await viewer.perform(() => viewer.reads()[0].fail(new Error("Timed out")));
    assert(!viewer.root.textContent?.includes("Refresh"));
    assert(viewer.root.textContent?.includes("First"));
  },
);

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

withDoc("a submit waits, then awaits the forced reread", async (viewer) => {
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL).length, 1);
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
  assertEquals(viewer.pauses(), 1, "the read-back pause");
  assertEquals(viewer.reads().length, 0);
  await viewer.elapse();
  assertEquals(viewer.reads().length, 1);
  assertEquals(viewer.reads()[0].arguments, ARGS);
  // No feedback until the read that includes the write is on screen.
  assert(!viewer.root.textContent?.includes("Submitted"));
  await viewer.answer(viewer.reads()[0], submitted());
  assert(viewer.root.textContent?.includes("Submitted"));
  assert(!viewer.root.textContent?.includes("refresh is still pending"));
  // The new document locked the buttons: the committed submit is on screen.
  assertEquals(
    viewer.root.querySelector('button[aria-label="Submit document"]'),
    null,
  );
});

withDoc(
  "a read in flight before the submit never answers for it",
  async (viewer) => {
    await viewer.focus();
    await viewer.submit();
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.answer(
      viewer.reads()[0],
      data(payload({}, "Before the write")),
    );
    assert(!viewer.root.textContent?.includes("Before the write"));
    await viewer.elapse();
    assertEquals(viewer.reads().length, 2);
    await viewer.answer(viewer.reads()[1], submitted());
    assert(viewer.root.textContent?.includes("Submitted"));
  },
);

withDoc("a failed readback says the change is committed", async (viewer) => {
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
  await viewer.elapse();
  await viewer.perform(() => viewer.reads()[0].fail(new Error("down")));
  assert(viewer.root.textContent?.includes("refresh is still pending"));
  assert(viewer.root.textContent?.includes("Refresh failed"));
});

withDoc(
  "a readback while hidden waits for the next visible read",
  async (viewer) => {
    await viewer.submit();
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.visibility("hidden");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 0);
    assert(viewer.root.textContent?.includes("refresh is still pending"));
    await viewer.visibility("visible");
    assertEquals(viewer.reads().length, 1);
    await viewer.answer(viewer.reads()[0], submitted());
    // The passive read put the committed document on screen and unlocked it.
    assert(viewer.root.textContent?.includes("Written back"));
    assertEquals(
      viewer.root.querySelector('button[aria-label="Submit document"]'),
      null,
    );
  },
);

withDoc(
  "a host result during the readback is ignored: the read decides",
  async (viewer) => {
    await viewer.submit();
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.host(submitted(payload({}, "Pushed")));
    assert(!viewer.root.textContent?.includes("Pushed"));
    assert(!viewer.root.textContent?.includes("Submitted"));
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.root.textContent?.includes("Submitted"));
    assert(!viewer.root.textContent?.includes("refresh is still pending"));
  },
);

const FILE_TOOLS = [
  GET_TOOL,
  SUBMIT_TOOL,
  "erpnext_file_list",
  "erpnext_file_upload",
];
const emptyFileList = data({ data: [] });

/** A document with attachments, its first list answered, one file uploaded. */
async function uploaded(viewer: Viewer) {
  await viewer.host(data(payload({ _availableTools: FILE_TOOLS })));
  await viewer.answer(viewer.of("erpnext_file_list")[0], emptyFileList);
  await viewer.attach();
  await viewer.answer(viewer.of("erpnext_file_upload")[0], data({ ok: true }));
}

test("an attachment holds every read until its delayed reread", async (viewer) => {
  await uploaded(viewer);
  assertEquals(viewer.pauses(), 1);
  await viewer.focus();
  await viewer.visibility("hidden");
  await viewer.visibility("visible");
  assertEquals(viewer.reads().length, 0, "held across the delay");
  await viewer.elapse();
  assertEquals(viewer.reads().length, 1, "one reread, once the hold is gone");
  await viewer.answer(
    viewer.reads()[0],
    data(payload({ _availableTools: FILE_TOOLS }, "Reread")),
  );
  assert(viewer.root.textContent?.includes("Reread"));
  await viewer.focus();
  assertEquals(viewer.reads().length, 2, "reads resume");
});

test("a failed delayed reread reports itself", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  await viewer.perform(() => viewer.reads()[0].fail(new Error("down")));
  assert(viewer.root.textContent?.includes("Refresh failed"));
});

test("another document drops the delayed reread and its hold", async (viewer) => {
  await uploaded(viewer);
  const other = payload({ _availableTools: FILE_TOOLS });
  other.data.name = "TASK-2";
  other.refreshRequest.arguments = { name: "TASK-2" };
  await viewer.host(data(other));
  assertEquals(viewer.pauses(), 0, "the timer is cleared");
  await viewer.focus();
  assertEquals(viewer.reads().length, 1, "no hold left behind");
  assertEquals(viewer.reads()[0].arguments, { name: "TASK-2" });
});

withDoc(
  "a host error during the readback is not a confirmed submit",
  async (viewer) => {
    await viewer.submit();
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.host({
      isError: true,
      content: [{ type: "text", text: "host failed" }],
    });
    // Nothing newer is on screen: the document still shows its old state, and
    // the readback it dropped is asked again.
    assert(!viewer.root.textContent?.includes("Submitted"));
    assert(viewer.root.textContent?.includes("host failed"));
    assertEquals(viewer.reads().length, 2);
    await viewer.fail(viewer.reads()[1], new Error("down"));
    assert(viewer.root.textContent?.includes("refresh is still pending"));
  },
);

test("an upload ending during the submit's readback does not claim it", async (viewer) => {
  await viewer.host(data(payload({ _availableTools: FILE_TOOLS })));
  await viewer.answer(viewer.of("erpnext_file_list")[0], emptyFileList);
  await viewer.attach();
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
  await viewer.elapse();
  assertEquals(viewer.reads().length, 1, "the submit's readback is in flight");
  await viewer.answer(viewer.of("erpnext_file_upload")[0], data({ ok: true }));
  // The upload dropped the readback; the document on screen is still the old one.
  assert(!viewer.root.textContent?.includes("Submitted"));
  assert(viewer.root.textContent?.includes("refresh is still pending"));
  // The upload's own delayed reread then puts the committed document on screen.
  await viewer.elapse();
  await viewer.answer(
    viewer.reads()[viewer.reads().length - 1],
    submitted(payload({ _availableTools: FILE_TOOLS }, "Written back")),
  );
  assert(viewer.root.textContent?.includes("Written back"));
});

withDoc(
  "a payload without a manifest is never read again",
  async (viewer) => {
    await viewer.host(data(payload({ _availableTools: undefined })));
    await viewer.focus();
    assertEquals(viewer.calls, []);
    assertEquals(
      viewer.root.querySelector('button[aria-label="Refresh"]'),
      null,
    );
  },
);

/* ── A host result older than the write ──────────────────────────────────── */

const submitAccepted = async (viewer: Viewer) => {
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
};
const submitDocumentButton = (viewer: Viewer) =>
  viewer.root.querySelector('button[aria-label="Submit document"]');
/** The host's get captured the draft before the submit. */
const olderDraft = () => data(payload({}, "Older draft"));

withDoc(
  "a draft older than the submit does not stand in for its readback",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.host(olderDraft());
    assert(!viewer.root.textContent?.includes("Older draft"), "not shown");
    assert(!viewer.root.textContent?.includes("Submitted"));
    assert(!submitDocumentButton(viewer), "still locked");
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    assertEquals(viewer.reads().length, 1, "the readback stays on its way");
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.root.textContent?.includes("Submitted"));
    assert(viewer.root.textContent?.includes("Written back"));
    assert(!viewer.root.textContent?.includes("refresh is still pending"));
  },
);

withDoc(
  "a draft older than the submit, during the pause, keeps the lock",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(olderDraft());
    assert(!submitDocumentButton(viewer), "still locked");
    await viewer.elapse();
    await viewer.fail(viewer.reads()[0], new Error("down"));
    assert(viewer.root.textContent?.includes("refresh is still pending"));
    assert(!submitDocumentButton(viewer), "still locked");
  },
);

withDoc(
  "the viewer's own read of a draft unlocks after an uncertain submit",
  async (viewer) => {
    await viewer.host(data(purchaseInvoice()));
    await viewer.submit();
    await viewer.fail(viewer.of(SUBMIT_TOOL)[0], new Error("Timed out"));
    await viewer.host(data(purchaseInvoice()));
    assert(!submitDocumentButton(viewer), "a host draft may be old");
    await viewer.elapse();
    await viewer.answer(viewer.reads()[0], data(purchaseInvoice()));
    assert(
      submitDocumentButton(viewer),
      "read after the submit: still a draft",
    );
  },
);

withDoc(
  "a version older than the cancel does not stand in for its readback",
  async (viewer) => {
    const posted = (docstatus: number) => {
      const value = payload({
        _availableTools: [GET_TOOL, "erpnext_doc_cancel"],
      });
      value.data.docstatus = docstatus;
      value.data.status = docstatus === 1 ? "Submitted" : "Cancelled";
      return data(value);
    };
    await viewer.host(posted(1));
    await viewer.cancel();
    await viewer.answer(viewer.of("erpnext_doc_cancel")[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.host(posted(1));
    assert(!viewer.root.textContent?.includes("Cancelled"));
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    assertEquals(viewer.reads().length, 1);
    await viewer.answer(viewer.reads()[0], posted(2));
    assert(viewer.root.textContent?.includes("Cancelled"));
  },
);

/* ── A reread that shows nothing ─────────────────────────────────────────── */

const fileDoc = (subject = "First") =>
  data(payload({ _availableTools: FILE_TOOLS }, subject));

test("an empty host result during the delayed reread asks it again", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  await viewer.host({ content: [] });
  assertEquals(viewer.reads().length, 2);
  assert(!viewer.root.textContent?.includes("Refresh failed"));
  await viewer.fail(viewer.reads()[1], new Error("down"));
  assert(viewer.root.textContent?.includes("Refresh failed"));
});

test("a timed out delayed reread keeps its own message", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  await viewer.fail(viewer.reads()[0], new Error("Timed out"));
  assert(viewer.root.textContent?.includes("Refresh timed out"));
});

test("a host error during the delayed reread keeps its own message", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  await viewer.host({
    isError: true,
    content: [{ type: "text", text: "host failed" }],
  });
  assert(viewer.root.textContent?.includes("host failed"));
  assert(!viewer.root.textContent?.includes("Refresh failed"));
});

test("a later change replacing the delayed reread reports nothing", async (viewer) => {
  await uploaded(viewer);
  await viewer.answer(viewer.of("erpnext_file_list")[1], emptyFileList);
  await viewer.elapse();
  await viewer.attach();
  await viewer.answer(viewer.of("erpnext_file_upload")[1], data({ ok: true }));
  assertEquals(viewer.reads()[0].signal?.aborted, true);
  assert(!viewer.root.textContent?.includes("Refresh failed"));
  await viewer.elapse();
  await viewer.answer(viewer.reads()[1], fileDoc("Reread"));
  assert(viewer.root.textContent?.includes("Reread"));
});

withDoc(
  "an empty host result after an uncertain submit asks the readback again",
  async (viewer) => {
    await viewer.host(data(purchaseInvoice()));
    await viewer.submit();
    await viewer.fail(viewer.of(SUBMIT_TOOL)[0], new Error("Timed out"));
    await viewer.elapse();
    await viewer.host({ content: [] });
    assertEquals(viewer.reads().length, 2);
    await viewer.fail(viewer.reads()[1], new Error("down"));
    assert(viewer.root.textContent?.includes("Refresh failed"));
  },
);

/* ── An older result keeps the readback ──────────────────────────────────── */

/** A write tool's own answer names no read. */
const olderDraftWithoutRequest = () =>
  data(payload({ refreshRequest: undefined }, "Older draft"));

withDoc(
  "an older draft without a request keeps the readback and its target",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.host(olderDraftWithoutRequest());
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    await viewer.fail(viewer.reads()[0], new Error("down"));
    assert(!submitDocumentButton(viewer), "still locked");
    await viewer.focus();
    assertEquals(viewer.reads().length, 2);
    assertEquals(viewer.reads()[1].arguments, ARGS);
    await viewer.answer(viewer.reads()[1], submitted());
    assert(viewer.root.textContent?.includes("Written back"));
  },
);

withDoc(
  "an older draft without a request during the pause leaves the readback to run",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(olderDraftWithoutRequest());
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, ARGS);
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.root.textContent?.includes("Submitted"));
  },
);

withDoc(
  "an older draft leaves the message of a failed readback on screen",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.fail(viewer.reads()[0], new Error("down"));
    await viewer.host(olderDraft());
    assert(viewer.root.textContent?.includes("Refresh failed"));
    assert(!viewer.root.textContent?.includes("Older draft"));
    assert(!submitDocumentButton(viewer), "still locked");
  },
);

/* ── An older result from another get tool ───────────────────────────────── */

const OTHER_GET = "erpnext_doc_get";

/** The same document read by another tool: its manifest lacks the read in use. */
const fromOtherGet = (
  value: { data: { doctype: string; name: string } },
  action: string,
) =>
  data({
    ...value,
    refreshRequest: {
      toolName: OTHER_GET,
      arguments: { doctype: value.data.doctype, name: value.data.name },
    },
    _availableTools: [OTHER_GET, action],
  });

withDoc(
  "after a submit, an older draft from another get tool is ignored",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.host(
      fromOtherGet(payload({}, "Older draft"), SUBMIT_TOOL),
    );
    assert(!viewer.root.textContent?.includes("Older draft"), "not shown");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1, "the readback runs");
    assertEquals(viewer.reads()[0].arguments, ARGS);
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.root.textContent?.includes("Submitted"));
    assert(!viewer.root.textContent?.includes("refresh is still pending"));
    assert(viewer.refreshButton());
  },
);

withDoc(
  "after an unconfirmed submit, only the viewer's own read of a draft unlocks",
  async (viewer) => {
    await viewer.host(data(purchaseInvoice()));
    await viewer.submit();
    await viewer.answer(
      viewer.of(SUBMIT_TOOL)[0],
      data({ data: { name: "PINV-1", docstatus: 0 } }),
    );
    await viewer.host(fromOtherGet(purchaseInvoice(), SUBMIT_TOOL));
    assert(!submitDocumentButton(viewer), "a host draft may be old");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1, "the readback runs");
    assertEquals(viewer.reads()[0].arguments, { name: "PINV-1" });
    await viewer.answer(viewer.reads()[0], data(purchaseInvoice()));
    assert(submitDocumentButton(viewer), "read after the submit: a draft");
    assert(!viewer.refreshButton().hasAttribute("disabled"));
  },
);

withDoc(
  "after a cancel, an older submitted result from another get tool is ignored",
  async (viewer) => {
    const posted = (docstatus: number, subject: string) => {
      const value = payload({
        _availableTools: [GET_TOOL, "erpnext_doc_cancel"],
      }, subject);
      value.data.docstatus = docstatus;
      value.data.status = docstatus === 1 ? "Submitted" : "Cancelled";
      return value;
    };
    await viewer.host(data(posted(1, "Posted")));
    await viewer.cancel();
    await viewer.answer(viewer.of("erpnext_doc_cancel")[0], data({ ok: true }));
    await viewer.host(
      fromOtherGet(posted(1, "Older version"), "erpnext_doc_cancel"),
    );
    assert(!viewer.root.textContent?.includes("Older version"), "not shown");
    await viewer.elapse();
    assertEquals(viewer.reads().length, 1, "the readback runs");
    assertEquals(viewer.reads()[0].arguments, ARGS);
    await viewer.answer(viewer.reads()[0], data(posted(2, "Written back")));
    assert(viewer.root.textContent?.includes("Cancelled"));
    assert(!viewer.root.textContent?.includes("refresh is still pending"));
    assert(viewer.refreshButton());
  },
);

/* ── The same name, recreated ────────────────────────────────────────────── */

withDoc(
  "a document recreated under its old name is shown and can be submitted",
  async (viewer) => {
    const cancelled = payload({}, "Cancelled one");
    cancelled.data.docstatus = 2;
    cancelled.data.status = "Cancelled";
    await viewer.host(data(cancelled));
    assert(!submitDocumentButton(viewer));
    // Deleted, then created again: a new draft under the same name.
    await viewer.host(data(payload({}, "Recreated")));
    assert(viewer.root.textContent?.includes("Recreated"));
    assert(submitDocumentButton(viewer), "the new draft can be submitted");
  },
);

withDoc(
  "a later state pushed during the readback is left to the read",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    const cancelled = payload({}, "Cancelled elsewhere");
    cancelled.data.docstatus = 2;
    cancelled.data.status = "Cancelled";
    await viewer.host(data(cancelled));
    // No state is compared: the read, sent after the write, decides.
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    assert(!viewer.root.textContent?.includes("Cancelled elsewhere"));
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.root.textContent?.includes("Written back"));
    assert(!viewer.root.textContent?.includes("Cancelled elsewhere"));
  },
);

/* ── Host results and writes: three rules ────────────────────────────────── */

/** A Purchase Invoice in the given state; `request: false` names no reread. */
const pinv = (docstatus: number, request = true, status?: string) => {
  const value = purchaseInvoice() as Record<string, unknown> & {
    data: Record<string, unknown>;
  };
  value.data.docstatus = docstatus;
  value.data.status = status ?? (docstatus ? "Unpaid" : "Draft");
  if (!request) delete value.refreshRequest;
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
      await viewer.answer(call, pinv(docstatus));
    }
  }
}

/** The server state is on screen and nothing is held, locked or ignored. */
async function endsOnServerState(viewer: Viewer, docstatus: number) {
  await drain(viewer, docstatus);
  const submittedOnScreen = docstatus > 0;
  assertEquals(
    viewer.root.textContent?.includes("Unpaid"),
    submittedOnScreen,
    "the server state is on screen",
  );
  assertEquals(
    !!submitDocumentButton(viewer),
    !submittedOnScreen,
    "a draft offers its submit again: no stuck lock",
  );
  assert(!viewer.refreshButton().hasAttribute("disabled"));
  assertEquals(viewer.pauses(), 0);
  const before = viewer.reads().length;
  await viewer.focus();
  assertEquals(viewer.reads().length, before + 1, "reads are not held");
  await drain(viewer, docstatus);
  await viewer.host(pinv(docstatus, true, "Overdue"));
  assert(
    viewer.root.textContent?.includes("Overdue"),
    "host results are not ignored any more",
  );
}

const submitPinv = async (viewer: Viewer) => {
  await viewer.submit();
  await viewer.answer(
    viewer.of(SUBMIT_TOOL)[0],
    data({
      data: { doctype: "Purchase Invoice", name: "PINV-1", docstatus: 1 },
    }),
  );
};

function withPinv(name: string, run: (viewer: Viewer) => Promise<void>) {
  test(name, async (viewer) => {
    await viewer.host(pinv(0));
    await run(viewer);
  });
}

withPinv("G0 a draft pushed after the readback was asked", async (viewer) => {
  await submitPinv(viewer);
  await viewer.host(pinv(1));
  await viewer.elapse();
  await viewer.host(pinv(0));
  await endsOnServerState(viewer, 1);
});

withPinv(
  "G1 a focus read, the readback, then an older draft",
  async (viewer) => {
    await submitPinv(viewer);
    await viewer.host(pinv(1));
    await viewer.focus();
    await viewer.elapse();
    await viewer.host(pinv(0));
    await endsOnServerState(viewer, 1);
  },
);

withPinv(
  "G2 two focus reads, the readback, then an older draft",
  async (viewer) => {
    await submitPinv(viewer);
    await viewer.focus();
    await drain(viewer, 1);
    await viewer.focus();
    await viewer.elapse();
    await viewer.host(pinv(0));
    await endsOnServerState(viewer, 1);
  },
);

withPinv(
  "G3 a result without a request during a submit that was lost",
  async (viewer) => {
    await viewer.submit();
    await viewer.host(pinv(0, false));
    await viewer.fail(
      viewer.of(SUBMIT_TOOL)[0],
      new Error("Request timed out"),
    );
    await viewer.elapse();
    await drain(viewer, 0);
    await viewer.host(pinv(0));
    await viewer.focus();
    await viewer.visibility("hidden");
    await viewer.visibility("visible");
    await endsOnServerState(viewer, 0);
  },
);

withPinv(
  "G4 a result without a request, then an older one with another request",
  async (viewer) => {
    await viewer.submit();
    await viewer.host(pinv(0, false));
    await viewer.answer(
      viewer.of(SUBMIT_TOOL)[0],
      data({
        data: { doctype: "Purchase Invoice", name: "PINV-1", docstatus: 1 },
      }),
    );
    const other = pinv(0) as { structuredContent: Record<string, unknown> };
    other.structuredContent.refreshRequest = {
      toolName: "erpnext_doc_get",
      arguments: { doctype: "Purchase Invoice", name: "PINV-1" },
    };
    await viewer.host(other);
    await viewer.elapse();
    await viewer.focus();
    await endsOnServerState(viewer, 1);
  },
);

/* Rule 1: a write by this view hides its document from the host. */

withDoc(
  "a host result of the document is ignored from the click on",
  async (viewer) => {
    await viewer.submit();
    await viewer.host(data(payload({}, "Pushed during the call")));
    assert(!viewer.root.textContent?.includes("Pushed during the call"));
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.root.textContent?.includes("Written back"));
    assert(!viewer.root.textContent?.includes("Pushed during the call"));
  },
);

withDoc(
  "no docstatus is compared: a result showing the submit is ignored too",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.host(submitted(payload({}, "Host says submitted")));
    assert(!viewer.root.textContent?.includes("Host says submitted"));
    assertEquals(viewer.reads()[0].signal?.aborted, false);
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.root.textContent?.includes("Written back"));
  },
);

withDoc(
  "a host error during the write call is shown as usual",
  async (viewer) => {
    await viewer.submit();
    await viewer.host({
      isError: true,
      content: [{ type: "text", text: "host failed" }],
    });
    assert(viewer.root.textContent?.includes("host failed"));
  },
);

withDoc(
  "a result of another document is shown, and frees the first",
  async (viewer) => {
    await viewer.submit();
    const other = payload({}, "Second");
    other.data.name = "TASK-2";
    other.refreshRequest.arguments = { name: "TASK-2" };
    await viewer.host(data(other));
    assert(viewer.root.textContent?.includes("Second"));
    await viewer.host(data(payload({}, "Back on the first")));
    assert(viewer.root.textContent?.includes("Back on the first"));
  },
);

withDoc(
  "a read answered during the write call does not end the filter",
  async (viewer) => {
    await viewer.submit();
    await viewer.focus();
    await viewer.answer(viewer.reads()[0], data(payload({}, "Read mid-call")));
    assert(viewer.root.textContent?.includes("Read mid-call"));
    await viewer.host(data(payload({}, "Pushed")));
    assert(!viewer.root.textContent?.includes("Pushed"), "still ignored");
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.answer(viewer.reads()[1], submitted());
    await viewer.host(data(payload({}, "Pushed after")));
    assert(viewer.root.textContent?.includes("Pushed after"));
  },
);

withDoc(
  "a read started before the write never ends the filter",
  async (viewer) => {
    await viewer.focus();
    await submitAccepted(viewer);
    await viewer.answer(
      viewer.reads()[0],
      data(payload({}, "Before the write")),
    );
    assert(!viewer.root.textContent?.includes("Before the write"));
    await viewer.host(data(payload({}, "Pushed")));
    assert(!viewer.root.textContent?.includes("Pushed"), "still ignored");
  },
);

withDoc("a later passive read ends the filter and the lock", async (viewer) => {
  await submitAccepted(viewer);
  await viewer.focus();
  assertEquals(viewer.reads().length, 1, "read during the pause");
  await viewer.answer(viewer.reads()[0], submitted());
  assert(viewer.root.textContent?.includes("Written back"));
  await viewer.host(data(payload({}, "Pushed")));
  assert(viewer.root.textContent?.includes("Pushed"));
});

withDoc("a refused submit leaves nothing ignored", async (viewer) => {
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], {
    isError: true,
    content: [{ type: "text", text: "Refused" }],
  });
  await viewer.host(data(payload({}, "Pushed")));
  assert(viewer.root.textContent?.includes("Pushed"));
});

withDoc(
  "a lost submit of an ordinary document leaves nothing ignored",
  async (viewer) => {
    await viewer.submit();
    await viewer.fail(
      viewer.of(SUBMIT_TOOL)[0],
      new Error("Request timed out"),
    );
    await viewer.host(data(payload({}, "Pushed")));
    assert(viewer.root.textContent?.includes("Pushed"));
  },
);

/* Rule 2: the document on screen keeps its read target. */

withDoc(
  "a result of the same document without a request keeps its target",
  async (viewer) => {
    await viewer.host(data(payload({ refreshRequest: undefined }, "Pushed")));
    assert(viewer.root.textContent?.includes("Pushed"));
    assert(viewer.refreshButton());
    await viewer.focus();
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, ARGS);
  },
);

withDoc(
  "a result of the same document naming another tool keeps its target",
  async (viewer) => {
    await viewer.host(data(payload({
      refreshRequest: { toolName: "erpnext_doc_list", arguments: {} },
    }, "Pushed")));
    await viewer.focus();
    assertEquals(viewer.of("erpnext_doc_list"), []);
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, ARGS);
  },
);

withDoc(
  "another document without a request does not inherit the target",
  async (viewer) => {
    const other = payload({ refreshRequest: undefined }, "Second");
    other.data.name = "TASK-2";
    await viewer.host(data(other));
    assert(viewer.root.textContent?.includes("Second"));
    await viewer.focus();
    assertEquals(viewer.calls, []);
    assertEquals(
      viewer.root.querySelector('button[aria-label="Refresh"]'),
      null,
    );
  },
);

/* ── The viewer updates itself ───────────────────────────────────────────── */

const POLL_MS = 15_000;

withDoc(
  "a visible viewer rereads every 15 s and shows nothing of it",
  async (viewer) => {
    const button = viewer.refreshButton().outerHTML;
    await viewer.advance(POLL_MS - 1);
    assertEquals(viewer.reads().length, 0);
    await viewer.advance(1);
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, ARGS);
    // The button stays what it was: no "…", not disabled.
    assertEquals(viewer.refreshButton().outerHTML, button);
    assert(!viewer.text().includes("Refreshing"));
    await viewer.answer(viewer.reads()[0], data(payload({}, "Later")));
    assert(viewer.text().includes("Later"));
    assertEquals(viewer.refreshButton().outerHTML, button);
    await viewer.advance(POLL_MS);
    assertEquals(viewer.reads().length, 2);
  },
);

withDoc("nothing is polled while the document is hidden", async (viewer) => {
  await viewer.visibility("hidden");
  await viewer.advance(4 * POLL_MS);
  assertEquals(viewer.reads().length, 0);
  await viewer.visibility("visible");
  assertEquals(viewer.reads().length, 1);
});

withDoc("a click during a poll joins it and shows progress", async (viewer) => {
  await viewer.advance(POLL_MS);
  assertEquals(viewer.reads().length, 1);
  assertEquals(viewer.refreshButton().textContent?.trim(), "↻");
  await viewer.clickRefresh();
  assertEquals(viewer.reads().length, 1, "the click joined the read");
  assertEquals(viewer.refreshButton().textContent?.trim(), "…");
  await viewer.answer(viewer.reads()[0], data(payload({}, "Joined")));
  assert(viewer.text().includes("Joined"));
  assertEquals(viewer.refreshButton().textContent?.trim(), "↻");
});

withDoc(
  "a click without a poll still rereads and shows progress",
  async (viewer) => {
    await viewer.clickRefresh();
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.refreshButton().textContent?.trim(), "…");
    await viewer.answer(viewer.reads()[0], data(payload({}, "Clicked")));
    assertEquals(viewer.refreshButton().textContent?.trim(), "↻");
  },
);

withDoc(
  "a failed poll keeps the document and says nothing, the next one applies",
  async (viewer) => {
    await viewer.advance(POLL_MS);
    await viewer.perform(() => viewer.reads()[0].fail(new Error("down")));
    assert(viewer.text().includes("First"), "the values stay");
    assert(!viewer.text().includes("Refresh failed"));
    await viewer.advance(POLL_MS);
    await viewer.answer(viewer.reads()[1], data(payload({}, "Again")));
    assert(viewer.text().includes("Again"));
    assert(!viewer.text().includes("Refresh failed"));
  },
);

withDoc("nothing is polled while the user types in a field", async (viewer) => {
  viewer.typing(true);
  await viewer.advance(2 * POLL_MS);
  await viewer.focus();
  assertEquals(viewer.reads().length, 0);
  viewer.typing(false);
  await viewer.advance(POLL_MS);
  assertEquals(viewer.reads().length, 1);
});

withDoc(
  "nothing is polled while a confirmation waits or a write is under way",
  async (viewer) => {
    await viewer.click(
      viewer.buttons().find((button) =>
        button.getAttribute("aria-label") === "Submit document"
      ) as Element,
    );
    await viewer.advance(2 * POLL_MS);
    assertEquals(viewer.reads().length, 0, "the sheet is open");
    await viewer.click(
      viewer.buttons().find((button) =>
        button.textContent?.trim() === "Submit the document"
      ) as Element,
    );
    await viewer.advance(2 * POLL_MS);
    assertEquals(viewer.reads().length, 0, "the submit is in flight");
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.answer(viewer.reads()[0], submitted());
    await viewer.advance(POLL_MS);
    assertEquals(viewer.reads().length, 2, "polling resumes after the reread");
  },
);

const fileList = (...names: string[]) =>
  data({
    data: names.map((name, index) => ({
      name: `FILE-${index + 1}`,
      file_name: name,
    })),
  });

/** A list answer, then the empty page that confirms it is complete. */
async function answerFileList(
  viewer: Viewer,
  first: number,
  result: ToolResultPayload,
) {
  await viewer.answer(viewer.of("erpnext_file_list")[first], result);
  await viewer.answer(viewer.of("erpnext_file_list")[first + 1], emptyFileList);
}

test("the attachments are polled too, without a skeleton", async (viewer) => {
  await viewer.host(data(payload({ _availableTools: FILE_TOOLS })));
  await answerFileList(viewer, 0, fileList("a.pdf"));
  assert(viewer.text().includes("Attachments1"));
  await viewer.advance(POLL_MS);
  assertEquals(viewer.of("erpnext_file_list").length, 3);
  assertEquals(viewer.reads().length, 1, "the document is polled as well");
  assert(viewer.text().includes("Attachments1"), "the count stays");
  assert(!viewer.text().includes("Loading attachments"));
  await answerFileList(viewer, 2, fileList("a.pdf", "b.pdf"));
  assert(viewer.text().includes("Attachments2"));
  assert(!viewer.text().includes("Loading attachments"));
});

test("a poll in flight while a file is sent is dropped", async (viewer) => {
  await viewer.host(data(payload({ _availableTools: FILE_TOOLS })));
  await answerFileList(viewer, 0, fileList("a.pdf"));
  await viewer.advance(POLL_MS);
  const poll = viewer.of("erpnext_file_list")[2];
  await viewer.attach();
  await viewer.answer(poll, fileList("a.pdf", "old.pdf"));
  assert(viewer.text().includes("Attachments1"), "the old answer is dropped");
  await viewer.advance(2 * POLL_MS);
  assertEquals(
    viewer.of("erpnext_file_list").length,
    3,
    "no poll while the file is being sent",
  );
});

/* ── expected_modified: the version the user was looking at ──────────────── */

const CANCEL_TOOL = "erpnext_doc_cancel";
const SEEN = "2026-08-24 16:42:00.123456";
const NEWER = "2026-08-24 16:47:30.654321";
const CHANGED_TEXT = "changed since it was shown";

/** A document as ERPNext reads it: `modified` and the amount that moved. */
function versioned(
  modified: string | null,
  subject: string,
  docstatus = 0,
  extra: Record<string, unknown> = {},
) {
  const value = payload({
    _availableTools: [GET_TOOL, SUBMIT_TOOL, CANCEL_TOOL],
  }, subject);
  Object.assign(value.data, extra);
  if (modified !== null) Object.assign(value.data, { modified });
  value.data.docstatus = docstatus;
  value.data.status = docstatus === 1 ? "Submitted" : "Open";
  return value;
}

const refusal = (tool: string, current = NEWER) =>
  ({
    isError: true,
    content: [{
      type: "text",
      text: `[${tool}] DOCUMENT_CHANGED: Task TASK-1 changed since you read ` +
        `it (expected_modified "${SEEN}", current modified "${current}"); ` +
        `nothing was sent to ERPNext. Recovery: reread the document, show ` +
        `the user its current values, then retry with expected_modified set ` +
        `to the new modified value.`,
    }],
  }) as ToolResultPayload;

test("a submit sends the modified of the document on screen", async (viewer) => {
  await viewer.host(data(versioned(SEEN, "First")));
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL).length, 1);
  assertEquals(viewer.of(SUBMIT_TOOL)[0].arguments, {
    doctype: "Task",
    name: "TASK-1",
    expected_modified: SEEN,
  });
});

test("a cancel sends the modified of the document on screen", async (viewer) => {
  await viewer.host(data(versioned(SEEN, "Posted", 1)));
  await viewer.cancel();
  assertEquals(viewer.of(CANCEL_TOOL)[0].arguments, {
    doctype: "Task",
    name: "TASK-1",
    expected_modified: SEEN,
  });
});

test("a document with no modified is submitted as before", async (viewer) => {
  await viewer.host(data(versioned(null, "First")));
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL)[0].arguments, {
    doctype: "Task",
    name: "TASK-1",
  });
});

test("a newer version under the open sheet closes it: nothing is sent", async (viewer) => {
  await viewer.host(data(versioned(SEEN, "First")));
  await viewer.click(buttonNamed(viewer, "Submit document"));
  await viewer.host(data(versioned(NEWER, "Edited elsewhere")));
  assert(
    !viewer.buttons().some((b) =>
      b.textContent?.trim() === "Submit the document"
    ),
    "the sheet is closed",
  );
  assertEquals(viewer.of(SUBMIT_TOOL).length, 0);
});

test("the value sent is the one captured when the sheet opened", async (viewer) => {
  await viewer.host(data(versioned(SEEN, "First")));
  await viewer.click(buttonNamed(viewer, "Submit document"));
  // The same version arrives again (a poll): still the one the user saw.
  await viewer.host(data(versioned(SEEN, "First")));
  await viewer.click(buttonBy(viewer, "Submit the document"));
  assertEquals(viewer.of(SUBMIT_TOOL)[0].arguments.expected_modified, SEEN);
});

function buttonNamed(viewer: Viewer, label: string) {
  const found = viewer.buttons().find((b) =>
    b.getAttribute("aria-label") === label
  );
  assert(found, `missing button ${label}`);
  return found;
}

function buttonBy(viewer: Viewer, text: string) {
  const found = viewer.buttons().find((b) => b.textContent?.trim() === text);
  assert(found, `missing button ${text}`);
  return found;
}

/** Nothing is locked, pending or counted as sent. */
function assertFreeAfterRefusal(
  viewer: Viewer,
  success: "Submitted" | "Cancelled" = "Submitted",
) {
  assertEquals(viewer.pauses(), 0, "no read-back pause");
  for (const button of viewer.buttons()) {
    const label = button.getAttribute("aria-label");
    if (label !== "Submit document" && label !== "Cancel document") continue;
    assert(!button.hasAttribute("disabled"), `${label} is not disabled`);
    assertEquals(button.getAttribute("aria-busy"), "false");
    assertEquals(button.textContent?.trim().includes("…"), false);
  }
  assert(!viewer.text().includes(success), "not a success");
  assert(!viewer.text().includes("refresh is still pending"));
  assert(!viewer.text().includes("unconfirmed"), "not an unknown outcome");
}

test("a refused submit says nothing was sent, reads again, and offers the submit again", async (viewer) => {
  await viewer.host(data(versioned(SEEN, "First", 0, { amount: 100 })));
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], refusal(SUBMIT_TOOL));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assert(viewer.text().toLowerCase().includes("nothing was sent"));
  assertFreeAfterRefusal(viewer);
  // The read is immediate: nothing was written, so nothing is waited for.
  assertEquals(viewer.reads().length, 1);
  assertEquals(viewer.reads()[0].arguments, ARGS);
  await viewer.answer(
    viewer.reads()[0],
    data(versioned(NEWER, "Edited elsewhere", 0, { amount: 500 })),
  );
  assert(viewer.text().includes("Edited elsewhere"), "the new version shows");
  assertFreeAfterRefusal(viewer);
  // The action is available again, with the version now on screen.
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL).length, 2);
  assertEquals(viewer.of(SUBMIT_TOOL)[1].arguments.expected_modified, NEWER);
});

test("a poll in flight when the refusal arrives cannot leave the old version on screen", async (viewer) => {
  await viewer.host(data(versioned(SEEN, "First", 0, { amount: 100 })));
  await viewer.advance(POLL_MS);
  assertEquals(viewer.reads().length, 1, "a poll is in flight");
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], refusal(SUBMIT_TOOL));
  // The poll started before the refusal: it is dropped and a new read starts.
  assertEquals(viewer.reads().length, 2, "a reread of its own");
  assert(viewer.reads()[0].signal?.aborted, "the old poll is dropped");
  await viewer.answer(
    viewer.reads()[0],
    data(versioned(SEEN, "First", 0, { amount: 100 })),
  );
  await viewer.answer(
    viewer.reads()[1],
    data(versioned(NEWER, "Edited elsewhere", 0, { amount: 500 })),
  );
  assert(viewer.text().includes("Edited elsewhere"), "the new version shows");
  await viewer.submit();
  assertEquals(viewer.of(SUBMIT_TOOL)[1].arguments.expected_modified, NEWER);
});

test("a refused cancel says nothing was sent, reads again, and offers the cancel again", async (viewer) => {
  await viewer.host(data(versioned(SEEN, "Posted", 1)));
  await viewer.cancel();
  await viewer.answer(viewer.of(CANCEL_TOOL)[0], refusal(CANCEL_TOOL));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assertFreeAfterRefusal(viewer, "Cancelled");
  assertEquals(viewer.reads().length, 1);
  await viewer.answer(
    viewer.reads()[0],
    data(versioned(NEWER, "Posted again", 1)),
  );
  assert(viewer.text().includes("Posted again"));
  await viewer.cancel();
  assertEquals(viewer.of(CANCEL_TOOL).length, 2);
  assertEquals(viewer.of(CANCEL_TOOL)[1].arguments.expected_modified, NEWER);
});

test("a refused Purchase Invoice submit is neither a success nor an unknown outcome", async (viewer) => {
  const pi = (modified: string, subject: string) => {
    const value = purchaseInvoice() as Record<string, unknown> & {
      data: Record<string, unknown>;
    };
    value.data.modified = modified;
    value.data.subject = subject;
    return value;
  };
  await viewer.host(data(pi(SEEN, "PINV first")));
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], refusal(SUBMIT_TOOL));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assertFreeAfterRefusal(viewer);
  assertEquals(viewer.reads().length, 1);
  await viewer.answer(viewer.reads()[0], data(pi(NEWER, "PINV second")));
  assert(viewer.text().includes("PINV second"));
  assert(submitDocumentButton(viewer), "the submit is offered again");
});

test("a refusal then a failed reread keeps the message and the action", async (viewer) => {
  await viewer.host(data(versioned(SEEN, "First")));
  await viewer.submit();
  await viewer.answer(viewer.of(SUBMIT_TOOL)[0], refusal(SUBMIT_TOOL));
  await viewer.fail(viewer.reads()[0], new Error("Timed out"));
  assert(viewer.text().includes(CHANGED_TEXT), viewer.text());
  assertFreeAfterRefusal(viewer);
  assert(submitDocumentButton(viewer), "the submit is offered again");
});
