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
