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
    pauses: () => pauses.size,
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
  await viewer.host(data(payload({
    refreshRequest: { toolName: "erpnext_doc_list", arguments: {} },
  })));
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

withDoc("a failed reread keeps the document and says why", async (viewer) => {
  await viewer.focus();
  await viewer.perform(() => viewer.reads()[0].fail(new Error("Timed out")));
  assert(viewer.root.textContent?.includes("Refresh timed out"));
  assert(viewer.root.textContent?.includes("First"));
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
  "a host result during the readback counts as newer data",
  async (viewer) => {
    await viewer.submit();
    await viewer.answer(viewer.of(SUBMIT_TOOL)[0], data({ ok: true }));
    await viewer.elapse();
    await viewer.host(submitted());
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
    // Nothing newer is on screen: the document still shows its old state.
    assert(!viewer.root.textContent?.includes("Submitted"));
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
    assert(!viewer.root.textContent?.includes("Submitted"));
    assert(!submitDocumentButton(viewer), "still locked");
    assertEquals(viewer.reads()[0].signal?.aborted, true);
    assertEquals(viewer.reads().length, 2, "the readback is still owed");
    await viewer.answer(viewer.reads()[1], submitted());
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
    assertEquals(viewer.reads().length, 2);
    await viewer.answer(viewer.reads()[1], posted(2));
    assert(viewer.root.textContent?.includes("Cancelled"));
  },
);

/* ── A reread that shows nothing ─────────────────────────────────────────── */

const fileDoc = (subject = "First") =>
  data(payload({ _availableTools: FILE_TOOLS }, subject));

test("an empty host result during the delayed reread is reported", async (viewer) => {
  await uploaded(viewer);
  await viewer.elapse();
  await viewer.host({ content: [] });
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
  "an empty host result after an uncertain submit is reported",
  async (viewer) => {
    await viewer.host(data(purchaseInvoice()));
    await viewer.submit();
    await viewer.fail(viewer.of(SUBMIT_TOOL)[0], new Error("Timed out"));
    await viewer.elapse();
    await viewer.host({ content: [] });
    assert(viewer.root.textContent?.includes("Refresh failed"));
  },
);

/* ── A draft that arrives after the readback ─────────────────────────────── */

withDoc(
  "a draft older than the submit arriving after the readback is not shown",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.elapse();
    await viewer.answer(viewer.reads()[0], submitted());
    assert(viewer.root.textContent?.includes("Submitted"));
    await viewer.host(olderDraft());
    assert(!viewer.root.textContent?.includes("Older draft"));
    assert(!submitDocumentButton(viewer), "no second submit offered");
    assertEquals(viewer.of(SUBMIT_TOOL).length, 1);
  },
);

withDoc(
  "a read at focus during the pause does not let an older draft undo the submit",
  async (viewer) => {
    await submitAccepted(viewer);
    await viewer.focus();
    await viewer.answer(viewer.reads()[0], submitted());
    await viewer.host(olderDraft());
    assert(!viewer.root.textContent?.includes("Older draft"));
    assert(!submitDocumentButton(viewer), "no second submit offered");
    await viewer.elapse();
    assert(!submitDocumentButton(viewer), "still no submit offered");
  },
);
