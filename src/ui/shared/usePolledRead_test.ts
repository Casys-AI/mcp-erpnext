/**
 * The automatic update of what a viewer shows besides its root, with the real
 * `@mcpview/view/refresh` engine. Needs the UI npm packages: run through
 * `deno task test:buy-evidence-app` (excluded from the root `deno test`).
 */
import { assert, assertEquals } from "@std/assert";
import { parseHTML } from "linkedom";
import { h, render, type VNode } from "preact";
import { act } from "preact/test-utils";
import type { ToolResultPayload } from "./refresh.ts";
import type { ToolHost } from "./jumps.ts";
import { currentLevel } from "./nav-stack.ts";
import { useNavStack } from "./useNavStack.ts";
import { type PolledRead, usePolledRead } from "./usePolledRead.ts";
import { pausePolling, VIEWER_POLL_MS } from "./viewer-poll.ts";

interface Call {
  args: unknown;
  signal: AbortSignal | undefined;
  answer: (result: ToolResultPayload) => void;
  fail: (error: Error) => void;
}

const data = (value: unknown): ToolResultPayload => ({
  structuredContent: value,
});
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

/** A manual clock, a captured timer, a document and a recording host. */
async function withWorld(
  run: (world: {
    root: Element;
    calls: Call[];
    host: ToolHost;
    advance: (ms: number) => void;
    fire: () => Promise<void>;
    visibility: (next: "visible" | "hidden") => Promise<void>;
    typing: (on: boolean) => void;
    // deno-lint-ignore no-explicit-any
    mount: (vnode: VNode<any>) => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const dom = parseHTML("<!doctype html><html><body></body></html>");
  let visibility = "visible";
  let active: unknown = null;
  Object.defineProperty(dom.document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  Object.defineProperty(dom.document, "activeElement", {
    configurable: true,
    get: () => active,
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    document: globals.document,
    now: Date.now,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };
  let now = 1_000;
  let timer = () => {};
  globals.document = dom.document;
  Date.now = () => now;
  globalThis.setInterval = ((run: () => void) => {
    timer = run;
    return 1;
  }) as typeof globalThis.setInterval;
  globalThis.clearInterval = () => {};
  const calls: Call[] = [];
  const host: ToolHost = {
    callServerTool: (params, options) =>
      new Promise((resolve, reject) => {
        calls.push({
          args: params.arguments,
          signal: options?.signal,
          answer: resolve,
          fail: reject,
        });
      }),
  };
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  try {
    await run({
      root,
      calls,
      host,
      advance: (ms) => void (now += ms),
      fire: async () => {
        await act(() => timer());
        await settle();
      },
      visibility: async (next) => {
        visibility = next;
        await act(() => {
          dom.document.dispatchEvent(new dom.Event("visibilitychange"));
        });
        await settle();
      },
      typing: (on) =>
        void (active = on ? { tagName: "INPUT", type: "text" } : null),
      mount: async (vnode) => {
        await act(() => {
          render(vnode, root);
        });
        await settle();
      },
    });
  } finally {
    await act(() => {
      render(null, root);
    });
    globals.document = saved.document;
    Date.now = saved.now;
    globalThis.setInterval = saved.setInterval;
    globalThis.clearInterval = saved.clearInterval;
  }
}

/* ── usePolledRead ───────────────────────────────────────────────────────── */

function setup(host: ToolHost) {
  const applied: unknown[] = [];
  let polled!: PolledRead;
  function Probe(props: { id: string; readable: boolean }) {
    polled = usePolledRead<ToolResultPayload>({
      key: props.id,
      read: props.readable
        ? (signal) =>
          host.callServerTool({ name: "t", arguments: { id: props.id } }, {
            signal,
          })
        : undefined,
      onResult: (result) => void applied.push(result.structuredContent),
      fingerprint: (result) => JSON.stringify(result.structuredContent),
    });
    return null;
  }
  return {
    applied,
    probe: (id = "a", readable = true) => h(Probe, { id, readable }),
    get polled() {
      return polled;
    },
  };
}

Deno.test("usePolledRead: reads on the timer, applies news only", () =>
  withWorld(async (world) => {
    const s = setup(world.host);
    await world.mount(s.probe());
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    assertEquals(world.calls.length, 1);
    assert(world.calls[0].signal, "the read can be aborted");
    world.calls[0].answer(data({ v: 1 }));
    await settle();
    assertEquals(s.applied, [{ v: 1 }]);
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[1].answer(data({ v: 1 }));
    await settle();
    assertEquals(s.applied.length, 1, "the same answer is not applied");
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[2].answer(data({ v: 2 }));
    await settle();
    assertEquals(s.applied, [{ v: 1 }, { v: 2 }]);
  }));

Deno.test("usePolledRead: nothing to read, nothing read", () =>
  withWorld(async (world) => {
    const s = setup(world.host);
    await world.mount(s.probe("a", false));
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    await world.visibility("hidden");
    await world.visibility("visible");
    assertEquals(world.calls.length, 0);
  }));

Deno.test("usePolledRead: hidden, typing and a pause hold every read back", () =>
  withWorld(async (world) => {
    const s = setup(world.host);
    await world.mount(s.probe());
    await world.visibility("hidden");
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    assertEquals(world.calls.length, 0, "hidden");
    world.typing(true);
    await world.visibility("visible");
    await world.fire();
    assertEquals(world.calls.length, 0, "typing");
    world.typing(false);
    const release = pausePolling();
    await world.fire();
    assertEquals(world.calls.length, 0, "paused");
    release();
    await world.fire();
    assertEquals(world.calls.length, 1);
  }));

Deno.test("usePolledRead: a failed poll is silent and the next answer is applied", () =>
  withWorld(async (world) => {
    const s = setup(world.host);
    await world.mount(s.probe());
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[0].answer(data({ v: 1 }));
    await settle();
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[1].fail(new Error("down"));
    await settle();
    assertEquals(s.applied, [{ v: 1 }], "what is shown stays");
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[2].answer(data({ v: 1 }));
    await settle();
    assertEquals(s.applied.length, 2, "re-applied after a failure");
  }));

Deno.test("usePolledRead: another key forgets the last answer, a click applies an equal one", () =>
  withWorld(async (world) => {
    const s = setup(world.host);
    await world.mount(s.probe("a"));
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[0].answer(data({ v: 1 }));
    await settle();
    await world.mount(s.probe("b"));
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    assertEquals(world.calls[1].args, { id: "b" });
    world.calls[1].answer(data({ v: 1 }));
    await settle();
    assertEquals(s.applied.length, 2, "another thing, even if it looks alike");
    void s.polled.refresh();
    await settle();
    world.calls[2].answer(data({ v: 1 }));
    await settle();
    assertEquals(s.applied.length, 3, "the user asked");
  }));

/* ── useNavStack: the open level ─────────────────────────────────────────── */

function navSetup(host: ToolHost) {
  let nav!: ReturnType<typeof useNavStack>;
  let renders = 0;
  function Probe() {
    nav = useNavStack(host, { title: "Root", kind: "root" });
    renders++;
    return null;
  }
  return {
    probe: () => h(Probe, {}),
    get nav() {
      return nav;
    },
    get renders() {
      return renders;
    },
    level: () => currentLevel(nav.stack),
  };
}

const listBody = (...names: string[]) =>
  ({
    content: [{
      type: "text",
      text: JSON.stringify({
        data: names.map((name) => ({ name })),
        count: names.length,
      }),
    }],
  }) satisfies ToolResultPayload;

async function openLevel(
  world: Parameters<Parameters<typeof withWorld>[0]>[0],
  s: ReturnType<typeof navSetup>,
) {
  await world.mount(s.probe());
  void s.nav.jump({
    label: "Invoices",
    kind: "list",
    tool: { name: "erpnext_doc_list", args: { doctype: "Invoice" } },
  });
  await settle();
  world.calls[0].answer(listBody("A"));
  await settle();
}

Deno.test("useNavStack: the open level is read again, silently, and keeps its interface", () =>
  withWorld(async (world) => {
    const s = navSetup(world.host);
    await openLevel(world, s);
    s.nav.patchUi({ page: 2 });
    await settle();
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    assertEquals(world.calls.length, 2);
    assertEquals(world.calls[1].args, { doctype: "Invoice" });
    assertEquals(s.level().loading, false, "no loading state");
    world.calls[1].answer(listBody("A", "B"));
    await settle();
    assertEquals(s.level().count, 2);
    assertEquals(s.level().ui.page, 2);
    assertEquals(s.nav.depth, 2, "still on the level");
  }));

Deno.test("useNavStack: an unchanged level answer redraws nothing", () =>
  withWorld(async (world) => {
    const s = navSetup(world.host);
    await openLevel(world, s);
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[1].answer(listBody("A"));
    await settle();
    const before = s.renders;
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[2].answer(listBody("A"));
    await settle();
    assertEquals(s.renders, before);
  }));

Deno.test("useNavStack: a failed level poll keeps the body and shows no error", () =>
  withWorld(async (world) => {
    const s = navSetup(world.host);
    await openLevel(world, s);
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    world.calls[1].fail(new Error("down"));
    await settle();
    assertEquals(s.level().count, 1);
    assertEquals(s.level().error, undefined);
  }));

Deno.test("useNavStack: the refresh button wins over a poll in flight", () =>
  withWorld(async (world) => {
    const s = navSetup(world.host);
    await openLevel(world, s);
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    void s.nav.refreshLevel();
    await settle();
    assertEquals(s.level().loading, true, "the click shows progress");
    world.calls[1].answer(listBody("A", "old"));
    await settle();
    assertEquals(s.level().count, 1, "the older poll answer is dropped");
    world.calls[2].answer(listBody("A", "B", "C"));
    await settle();
    assertEquals(s.level().count, 3);
    assertEquals(s.level().loading, false);
  }));

Deno.test("useNavStack: the root level is not polled by the stack", () =>
  withWorld(async (world) => {
    const s = navSetup(world.host);
    await world.mount(s.probe());
    world.advance(VIEWER_POLL_MS);
    await world.fire();
    assertEquals(world.calls.length, 0);
  }));
