/**
 * The kanban viewer's data refresh, with the real component and the real
 * `@mcpview/view/refresh` engine. Needs the UI npm packages: run through
 * `deno task test:buy-evidence-app` (excluded from the root `deno test`).
 */
import { assert, assertEquals } from "@std/assert";
import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { ToolResultPayload } from "../../shared/refresh.ts";
import { ViewerAppContext } from "../../shared/viewer-app.ts";
import { KanbanViewer } from "./KanbanViewer.tsx";

declare global {
  // Defined by the Vite build. Set here so the viewer takes the fake App.
  var __ERP_DECLARED_HOST__: boolean;
}

const BOARD_TOOL = "erpnext_kanban_get_board";
const MOVE_TOOL = "erpnext_kanban_move_card";
const ARGS = { doctype: "Task", limit: 50 };

function board(overrides: Record<string, unknown> = {}) {
  return {
    boardId: "task-board",
    title: "Task Board",
    doctype: "Task",
    generatedAt: "2026-11-29T00:00:00.000Z",
    moveToolName: MOVE_TOOL,
    refreshArguments: { doctype: "Task", limit: 50, offset: 0 },
    refreshRequest: { toolName: BOARD_TOOL, arguments: ARGS },
    columns: [
      { id: "open", label: "Open", color: "#000", count: 2 },
      { id: "working", label: "Working", color: "#111", count: 0 },
    ],
    cards: [
      { id: "TASK-1", title: "First", columnId: "open" },
      { id: "TASK-2", title: "Second", columnId: "open" },
    ],
    allowedTransitions: [
      { fromColumn: "open", toColumn: "working", allowed: true },
      { fromColumn: "working", toColumn: "open", allowed: true },
    ],
    capabilities: { canMoveCards: true },
    pagination: { limit: 50, offset: 0, loadedCount: 2, hasMore: false },
    _availableTools: [
      BOARD_TOOL,
      MOVE_TOOL,
      "erpnext_doc_assign",
      "erpnext_doc_get",
      "erpnext_doc_list",
      "erpnext_doc_unassign",
      "erpnext_doc_update",
      "erpnext_user_list",
    ],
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

const data = (payload: unknown): ToolResultPayload => ({
  structuredContent: payload,
});
const text = (payload: unknown): ToolResultPayload => ({
  content: [{ type: "text", text: JSON.stringify(payload) }],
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

  // A manual clock for the passive timer: `Date.now` and `setInterval` only.
  let now = 1_000_000;
  const intervals = new Map<
    number,
    { run: () => void; every: number; next: number }
  >();
  let intervalId = 0;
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
    // The detail sheet tests the focused node against these.
    stub(globalThis, "Element", dom.Element),
    stub(globalThis, "HTMLElement", dom.HTMLElement),
    stub(globalThis, "Node", dom.Node),
    stub(Date, "now", () => now),
    stub(globalThis, "setInterval", (run: () => void, every: number) => {
      intervals.set(++intervalId, { run, every, next: now + every });
      return intervalId;
    }),
    stub(globalThis, "clearInterval", (id: number) => intervals.delete(id)),
    stub(console, "warn", () => {}),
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
    getHostContext: () => ({ toolInfo: { tool: { name: BOARD_TOOL } } }),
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
  // Two turns inside `act`: answers settle, and the renders and effects they
  // cause are flushed instead of waiting for Preact's frame fallback.
  const settle = async () => {
    for (let turn = 0; turn < 2; turn++) {
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    }
  };
  await act(() => {
    render(
      h(
        ViewerAppContext.Provider,
        // deno-lint-ignore no-explicit-any
        { value: app as any },
        h(KanbanViewer, {}),
      ),
      root,
    );
  });
  await settle();

  const perform = async (action: () => void) => {
    await act(action);
    await settle();
  };
  const dispatch = (
    element: Element,
    type: string,
    properties: Record<string, unknown> = {},
  ) => {
    const event = new dom.Event(type, { bubbles: true, cancelable: true });
    for (const [name, value] of Object.entries(properties)) {
      Object.defineProperty(event, name, { configurable: true, value });
    }
    element.dispatchEvent(event);
  };
  const find = <T extends Element>(
    selector: string,
    matches: (element: T) => boolean = () => true,
  ): T => {
    const found = ([...root.querySelectorAll(selector)] as unknown as T[])
      .find(matches);
    assert(found, `missing ${selector}`);
    return found;
  };
  const card = (id: string) => find(`[data-visual-item="${id}"]`);
  const columns = () => [...root.querySelectorAll("section")] as Element[];
  const transfer = new Map<string, string>();
  const dataTransfer = {
    effectAllowed: "",
    setData: (type: string, value: string) => void transfer.set(type, value),
    getData: (type: string) => transfer.get(type) ?? "",
  };
  /** The node a drag started from: it keeps its listeners once removed. */
  let source: Element | null = null;
  const of = (name: string) => calls.filter((call) => call.name === name);

  return {
    calls,
    root,
    of,
    reads: () => of(BOARD_TOOL),
    perform,
    dispatch,
    find,
    settle,
    host: (result: ToolResultPayload) =>
      perform(() => app.ontoolresult!(result)),
    toolInput: (args: unknown) =>
      perform(() => app.ontoolinput?.({ arguments: args })),
    focus: () => perform(() => void dispatchEvent(new Event("focus"))),
    visibility: (next: "visible" | "hidden") =>
      perform(() => {
        visibility = next;
        dom.document.dispatchEvent(new dom.Event("visibilitychange"));
      }),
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
    columnOf: (id: string) =>
      columns().findIndex((column) => column.contains(card(id))),
    dragStart: (id: string) =>
      perform(() => {
        source = card(id).parentElement!;
        dispatch(source, "dragstart", { dataTransfer });
      }),
    dragEnd: () => perform(() => dispatch(source!, "dragend")),
    drop: (column: number) =>
      perform(() => dispatch(columns()[column], "drop", { dataTransfer })),
    move: (id: string, label = "Working") =>
      perform(() => {
        const button = [...card(id).querySelectorAll("button")].find((
          candidate,
        ) => candidate.textContent?.trim() === label) as Element | undefined;
        assert(button, `no move button ${label} on ${id}`);
        dispatch(button, "click");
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
  Deno.test(`kanban refresh: ${name}`, async () => {
    const viewer = await mount();
    try {
      await run(viewer);
    } finally {
      await viewer.unmount();
    }
  });
}

/** The same, with a first board on screen. */
function withBoard(
  name: string,
  run: (viewer: Viewer) => Promise<void>,
): void {
  test(name, async (viewer) => {
    await viewer.host(data(board()));
    await run(viewer);
  });
}

test("nothing is read before a board, whatever tool the host announced", async (viewer) => {
  await viewer.toolInput(ARGS);
  await viewer.focus();
  await viewer.visibility("visible");
  await viewer.advance(60_000);
  await viewer.host({ isError: true });
  await viewer.focus();
  assertEquals(viewer.calls, []);
});

withBoard(
  "the board's own request is read, bounded to 10 s",
  async (viewer) => {
    await viewer.focus();
    assertEquals(viewer.reads().length, 1);
    assertEquals(viewer.reads()[0].arguments, ARGS);
    assertEquals(viewer.reads()[0].timeout, 10_000);
  },
);

test("a board without a request is re-read with its refreshArguments", async (viewer) => {
  await viewer.host(data(board({ refreshRequest: undefined })));
  await viewer.focus();
  const expected = { doctype: "Task", limit: 50, offset: 0 };
  assertEquals(viewer.reads()[0].arguments, expected);
  // A re-read answer without a request names its own arguments too.
  await viewer.answer(
    viewer.reads()[0],
    data(board({
      refreshRequest: undefined,
      refreshArguments: { doctype: "Task", limit: 10 },
    })),
  );
  await viewer.focus();
  assertEquals(viewer.reads()[1].arguments, { doctype: "Task", limit: 10 });
});

test("a refresh request naming another tool is never called", async (viewer) => {
  await viewer.host(data(board({
    refreshRequest: { toolName: "erpnext_doc_list", arguments: {} },
  })));
  await viewer.focus();
  await viewer.advance(60_000);
  assertEquals(viewer.calls, []);
});

withBoard("the timer reads after 15 s without a read", async (viewer) => {
  await viewer.advance(14_999);
  assertEquals(viewer.reads().length, 0);
  await viewer.advance(1);
  assertEquals(viewer.reads().length, 1);
});

withBoard(
  "a timer tick right after a focus read is skipped",
  async (viewer) => {
    await viewer.advance(10_000);
    await viewer.focus();
    await viewer.answer(viewer.reads()[0], data(board()));
    await viewer.advance(5_000); // t = 15 s: the focus read is 5 s old.
    assertEquals(viewer.reads().length, 1);
    await viewer.focus(); // Focus itself has no floor.
    assertEquals(viewer.reads().length, 2);
    await viewer.answer(viewer.reads()[1], data(board()));
    await viewer.advance(15_000); // t = 30 s: the last read is 15 s old.
    assertEquals(viewer.reads().length, 3);
  },
);

withBoard("nothing reads while the document is hidden", async (viewer) => {
  await viewer.visibility("hidden");
  await viewer.focus();
  await viewer.advance(60_000);
  assertEquals(viewer.reads().length, 0);
  await viewer.visibility("visible");
  assertEquals(viewer.reads().length, 1);
});

withBoard("a failed reread is silent and keeps the board", async (viewer) => {
  const before = viewer.root.innerHTML;
  const failures: Array<(call: Call) => void> = [
    (call) => call.answer({ isError: true, content: [] }),
    (call) => call.fail(new Error("Request timed out")),
    (call) => call.answer({ content: [] }),
    (call) => call.answer({ content: [{ type: "text", text: "not json" }] }),
  ];
  for (const [index, respond] of failures.entries()) {
    await viewer.focus();
    await viewer.perform(() => respond(viewer.reads()[index]));
    assertEquals(viewer.root.innerHTML, before, `failure ${index}`);
  }
});

withBoard("a host error drops the read on its way", async (viewer) => {
  await viewer.focus();
  await viewer.host({
    isError: true,
    content: [{ type: "text", text: "host failed" }],
  });
  await viewer.answer(
    viewer.reads()[0],
    data(board({ title: "Stale answer" })),
  );
  assert(viewer.root.textContent?.includes("host failed"));
  assert(!viewer.root.textContent?.includes("Stale answer"));
});

withBoard("a dragged card holds every read", async (viewer) => {
  await viewer.focus();
  await viewer.dragStart("TASK-1");
  await viewer.answer(
    viewer.reads()[0],
    data(board({ title: "Swapped mid-drag" })),
  );
  assert(!viewer.root.textContent?.includes("Swapped mid-drag"));
  await viewer.focus();
  await viewer.advance(60_000);
  assertEquals(viewer.reads().length, 1);
  await viewer.dragEnd();
  // A passive read dropped by the drag is not replayed.
  assertEquals(viewer.reads().length, 1);
  await viewer.focus();
  assertEquals(viewer.reads().length, 2);
});

withBoard(
  "moves hold reads; one reread follows the drained queue",
  async (viewer) => {
    await viewer.focus();
    await viewer.move("TASK-1");
    await viewer.move("TASK-2");
    await viewer.answer(
      viewer.reads()[0],
      data(board({ title: "Before the move" })),
    );
    assert(!viewer.root.textContent?.includes("Before the move"));
    assertEquals(viewer.of(MOVE_TOOL).length, 1, "moves are serialised");
    await viewer.focus();
    await viewer.advance(60_000);
    await viewer.answer(viewer.of(MOVE_TOOL)[0], text({ ok: true }));
    assertEquals(viewer.of(MOVE_TOOL).length, 2);
    await viewer.focus();
    assertEquals(viewer.reads().length, 1);
    await viewer.answer(viewer.of(MOVE_TOOL)[1], text({ ok: true }));
    assertEquals(viewer.reads().length, 2, "exactly one reread");
  },
);

withBoard(
  "a drag that starts during a move keeps the reread",
  async (viewer) => {
    await viewer.move("TASK-1");
    await viewer.dragStart("TASK-2");
    await viewer.answer(viewer.of(MOVE_TOOL)[0], text({ ok: true }));
    assertEquals(viewer.reads().length, 0, "not under the pointer");
    await viewer.dragEnd();
    assertEquals(viewer.reads().length, 1);
  },
);

withBoard(
  "a drag during the reread itself repeats it afterwards",
  async (viewer) => {
    await viewer.move("TASK-1");
    await viewer.answer(viewer.of(MOVE_TOOL)[0], text({ ok: true }));
    await viewer.dragStart("TASK-2");
    await viewer.answer(
      viewer.reads()[0],
      data(board({ title: "Swapped mid-drag" })),
    );
    assert(!viewer.root.textContent?.includes("Swapped mid-drag"));
    await viewer.dragEnd();
    assertEquals(viewer.reads().length, 2);
  },
);

withBoard("a drop releases the drag even without dragend", async (viewer) => {
  await viewer.dragStart("TASK-1");
  await viewer.drop(1);
  assertEquals(viewer.columnOf("TASK-1"), 1);
  await viewer.answer(viewer.of(MOVE_TOOL)[0], text({ ok: true }));
  assertEquals(viewer.reads().length, 1);
});

withBoard("a drop then dragend leaves nothing held", async (viewer) => {
  await viewer.dragStart("TASK-1");
  await viewer.drop(1);
  await viewer.dragEnd();
  assertEquals(viewer.reads().length, 0, "the move still holds");
  await viewer.answer(viewer.of(MOVE_TOOL)[0], text({ ok: true }));
  await viewer.answer(viewer.reads()[0], data(board()));
  await viewer.focus();
  assertEquals(viewer.reads().length, 2);
});

withBoard(
  "a rejected move rolls back without a reread, then reads resume",
  async (viewer) => {
    await viewer.move("TASK-1");
    await viewer.answer(viewer.of(MOVE_TOOL)[0], {
      isError: true,
      content: [{ type: "text", text: "Move refused" }],
    });
    assertEquals(viewer.columnOf("TASK-1"), 0);
    assertEquals(viewer.reads().length, 0);
    await viewer.focus();
    assertEquals(viewer.reads().length, 1);
  },
);

/** Open the detail of TASK-1 and answer its document read. */
async function openDetail(
  viewer: Viewer,
  document: Record<string, unknown> = {},
): Promise<void> {
  await viewer.perform(() =>
    viewer.dispatch(
      viewer.find('[data-visual-item="TASK-1"] [data-visual-activate]'),
      "click",
      { detail: 0 },
    )
  );
  await viewer.answer(
    viewer.of("erpnext_doc_get")[0],
    text({
      data: {
        name: "TASK-1",
        subject: "First",
        is_milestone: 0,
        _assign: '["a@example.com"]',
        ...document,
      },
    }),
  );
}

const click = (viewer: Viewer, matches: (button: Element) => boolean) =>
  viewer.perform(() =>
    viewer.dispatch(viewer.find("button", matches), "click")
  );

withBoard(
  "detail save rereads the board once the update is committed",
  async (viewer) => {
    await openDetail(viewer);
    await click(viewer, (b) => !!b.textContent?.includes("◆"));
    await click(viewer, (b) => b.textContent?.trim() === "Save");
    assertEquals(viewer.reads().length, 0);
    await viewer.answer(viewer.of("erpnext_doc_update")[0], text({}));
    await viewer.answer(
      viewer.of("erpnext_doc_get")[1],
      text({ data: { name: "TASK-1", is_milestone: 1 } }),
    );
    assertEquals(viewer.reads().length, 1);
  },
);

withBoard("detail unassign rereads the board", async (viewer) => {
  await openDetail(viewer);
  await click(
    viewer,
    (b) => !!b.getAttribute("aria-label")?.includes("a@example.com"),
  );
  await viewer.answer(
    viewer.of("erpnext_doc_unassign")[0],
    text({ assignment: { remaining: [] } }),
  );
  assertEquals(viewer.reads().length, 1);
});

withBoard("detail assign rereads the board", async (viewer) => {
  await openDetail(viewer, { _assign: "[]" });
  await viewer.answer(
    viewer.of("erpnext_user_list")[0],
    text({ data: [{ name: "b@example.com" }] }),
  );
  // The list is paged until an empty page.
  await viewer.answer(viewer.of("erpnext_user_list")[1], text({ data: [] }));
  await viewer.perform(() => {
    const select = viewer.find<Element>(
      "select",
      (s) => !!s.textContent?.includes("b@example.com"),
    );
    Object.defineProperty(select, "value", {
      configurable: true,
      writable: true,
      value: "b@example.com",
    });
    viewer.dispatch(select, "change");
  });
  await click(viewer, (b) => b.textContent?.trim() === "Assign");
  await viewer.answer(
    viewer.of("erpnext_doc_assign")[0],
    text({ assignment: { assignees: ["b@example.com"] } }),
  );
  assertEquals(viewer.reads().length, 1);
});

withBoard(
  "an accepted reread re-runs the open Task timesheet check",
  async (viewer) => {
    await openDetail(viewer);
    assertEquals(viewer.of("erpnext_doc_list").length, 1);
    await viewer.focus();
    // An answer equal to the board on screen is not applied again.
    await viewer.answer(viewer.reads()[0], data(board()));
    assertEquals(viewer.of("erpnext_doc_list").length, 1);
    await viewer.focus();
    await viewer.answer(
      viewer.reads()[1],
      data(board({
        cards: [{ id: "TASK-1", title: "Renamed", columnId: "open" }],
      })),
    );
    assertEquals(viewer.of("erpnext_doc_list").length, 2);
  },
);

/* ── A reread owed by a move is not lost to a host board ─────────────────── */

test("M1 a focus read, a move, then a board captured before it: the board ends up current", async (viewer) => {
  await viewer.host(data(board()));
  await viewer.focus();
  await viewer.move("TASK-1");
  await viewer.answer(viewer.of(MOVE_TOOL)[0], text({ ok: true }));
  await viewer.host(data(board()));
  const truth = board({
    cards: [
      { id: "TASK-1", title: "First", columnId: "working" },
      { id: "TASK-2", title: "Second", columnId: "open" },
    ],
  });
  const answered = new Set<Call>();
  for (let more = true; more;) {
    more = false;
    for (const call of viewer.reads()) {
      if (answered.has(call) || call.signal?.aborted) continue;
      answered.add(call);
      more = true;
      await viewer.answer(call, data(truth));
    }
  }
  assertEquals(viewer.columnOf("TASK-1"), 1, "the server board is on screen");
});

/* ── The viewer updates itself ───────────────────────────────────────────── */

const POLL_MS = 15_000;
withBoard("the open card is polled and follows the server", async (viewer) => {
  await openDetail(viewer);
  await viewer.advance(POLL_MS);
  assertEquals(viewer.of("erpnext_doc_get").length, 2);
  assertEquals(viewer.of("erpnext_doc_get")[1].arguments, {
    doctype: "Task",
    name: "TASK-1",
  });
  await viewer.answer(
    viewer.of("erpnext_doc_get")[1],
    text({
      data: {
        name: "TASK-1",
        subject: "Renamed on the server",
        is_milestone: 0,
        _assign: '["a@example.com"]',
      },
    }),
  );
  const subjects = [...viewer.root.querySelectorAll("input,textarea")].map(
    (field) => (field as unknown as { value: string }).value,
  );
  assert(subjects.includes("Renamed on the server"));
});

withBoard("nothing is polled while a card is in the air", async (viewer) => {
  await viewer.dragStart("TASK-1");
  await viewer.advance(3 * POLL_MS);
  assertEquals(viewer.reads().length, 0);
  assertEquals(viewer.of("erpnext_doc_get").length, 0);
});
