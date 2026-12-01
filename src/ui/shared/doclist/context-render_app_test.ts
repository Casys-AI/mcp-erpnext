/**
 * Le contour « dans le contexte » des lignes de liste, l'état épinglé exposé aux
 * technologies d'assistance, le mode sélection et les gestes à 0 ms, rendus pour
 * de vrai dans un DOM (linkedom). Besoin des paquets npm de l'UI : à lancer par
 * `deno task test:buy-evidence-app`, comme les autres tests d'App (exclu du
 * `deno test` racine).
 */
import { assert, assertEquals } from "@std/assert";
import { parseHTML } from "linkedom";
import { h, render, type VNode } from "preact";
import { useState } from "preact/hooks";
import { act } from "preact/test-utils";
import type { ActiveContextSelection } from "../active-context.ts";
import { ActiveContextChip } from "../ActiveContextChip.tsx";
import type { ContextInteractionTarget } from "../document/context-interaction.ts";
import { CONTEXT_PINNED_STATUS_ID } from "../document/visual-row-props.ts";
import type { ViewerLayout } from "../useViewerLayout.ts";
import { DoclistTable } from "./DoclistTable.tsx";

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

async function withDom(
  // deno-lint-ignore no-explicit-any
  vnode: () => VNode<any>,
  run: (root: Element, doc: Document) => void | Promise<void>,
  options: { platform?: string } = {},
): Promise<void> {
  const dom = parseHTML("<!doctype html><html><body></body></html>");
  const restores = [
    stub(globalThis, "document", dom.document),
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
    ...(options.platform !== undefined
      ? [stub(globalThis, "navigator", { platform: options.platform })]
      : []),
  ];
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  try {
    await act(() => {
      render(vnode(), root);
    });
    await run(root, dom.document);
  } finally {
    await act(() => {
      render(null, root);
    });
    for (const restore of restores.reverse()) restore();
  }
}

function defineEventProps(
  event: Event,
  props: Record<string, unknown>,
) {
  for (const [key, value] of Object.entries(props)) {
    Object.defineProperty(event, key, {
      configurable: true,
      enumerable: true,
      value,
    });
  }
}

function dispatchPointerEvent(
  doc: Document,
  target: Element,
  type: string,
  overrides: Record<string, unknown> = {},
) {
  const { detail = 1, ...rest } = overrides;
  const event = doc.createEvent("CustomEvent");
  event.initCustomEvent(type, true, true, detail);
  defineEventProps(event, {
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...rest,
  });
  target.dispatchEvent(event);
}

function dispatchKeyEvent(
  doc: Document,
  target: Element,
  type: string,
  overrides: Record<string, unknown> = {},
) {
  const event = doc.createEvent("Event");
  event.initEvent(type, true, true);
  defineEventProps(event, {
    key: "Escape",
    repeat: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...overrides,
  });
  target.dispatchEvent(event);
}

/* ── Lignes de liste ──────────────────────────────────────────────────────── */

const ROWS = [
  { name: "SINV-1", customer: "A" },
  { name: "SINV-2", customer: "B" },
];

interface TableHarnessOptions {
  withDetail: boolean;
  selectionMode?: boolean;
  onActivate?: (id: string) => void;
  onToggle?: (id: string, shiftKey: boolean) => void;
  onExitSelectionMode?: () => void;
}

function table(
  layout: ViewerLayout,
  {
    withDetail,
    selectionMode = false,
    onActivate,
    onToggle,
    onExitSelectionMode,
  }: TableHarnessOptions,
) {
  const pinned = new Set(["SINV-1"]);
  const target = (row: Record<string, unknown>): ContextInteractionTarget => ({
    label: `Open ${row.name}`,
    onActivate: () => onActivate?.(String(row.name)),
  });
  return h(DoclistTable, {
    layout,
    columns: [
      { id: "name", label: "Name", numeric: false },
      { id: "customer", label: "Customer", numeric: false },
    ],
    rows: ROWS,
    rowId: (row: Record<string, unknown>) => String(row.name),
    selectedId: null,
    sortKey: null,
    sortDir: "asc",
    onSort: () => {},
    interactionTarget: withDetail ? target : undefined,
    selectionMode,
    onExitSelectionMode,
    selection: {
      pressedFor: (name: string) => pinned.has(name),
      onToggle: (row, _index, shiftKey) =>
        onToggle?.(String(row.name), shiftKey),
      onAdd: () => {},
    },
  });
}

/** The element that carries the row's context outline marker. */
function outlineOf(root: Element, name: string): Element {
  const found = [...root.querySelectorAll("[data-mcp-view-context-row]")]
    .find((element) => element.textContent?.includes(name));
  assert(found, `missing row ${name}`);
  return found;
}

function buttonOf(root: Element, name: string): Element {
  const found = [...root.querySelectorAll("[role=button]")]
    .find((element) => element.textContent?.includes(name));
  assert(found, `missing button ${name}`);
  return found;
}

function rowItemOf(root: Element, name: string): Element {
  const found = root.querySelector(`[data-visual-item="${name}"]`);
  assert(found, `missing visual item ${name}`);
  return found;
}

for (const layout of ["wide", "mobile", "panel"] as const) {
  for (const withDetail of [true, false]) {
    const what = withDetail ? "opens a detail" : "has no detail";
    Deno.test(`doclist ${layout}: a row that ${what} is outlined only while in the context`, async () => {
      await withDom(() => table(layout, { withDetail }), (root) => {
        assertEquals(
          outlineOf(root, "SINV-1").getAttribute(
            "data-mcp-view-context-row",
          ),
          "selected",
        );
        assertEquals(
          outlineOf(root, "SINV-2").getAttribute(
            "data-mcp-view-context-row",
          ),
          "idle",
        );
      });
    });
  }
}

Deno.test("doclist wide: a row that opens a detail exposes its pin as text, not as aria-pressed", async () => {
  await withDom(() => table("wide", { withDetail: true }), (root) => {
    const pinned = buttonOf(root, "SINV-1");
    assertEquals(pinned.getAttribute("aria-pressed"), null);
    assertEquals(
      pinned.getAttribute("aria-describedby"),
      CONTEXT_PINNED_STATUS_ID,
    );
    const free = buttonOf(root, "SINV-2");
    assertEquals(free.getAttribute("aria-pressed"), null);
    assertEquals(free.getAttribute("aria-describedby"), null);
  });
});

Deno.test("doclist wide: a row with no detail to open is a real toggle button", async () => {
  await withDom(() => table("wide", { withDetail: false }), (root) => {
    assertEquals(buttonOf(root, "SINV-1").getAttribute("aria-pressed"), "true");
    assertEquals(
      buttonOf(root, "SINV-2").getAttribute("aria-pressed"),
      "false",
    );
  });
});

/* ── Panier : texte d'état et bascule du mode sélection ────────────────────── */

const single: ActiveContextSelection = {
  scopeKey: "doclist",
  item: { id: "record:Sales Invoice:SINV-1", view: "List", label: "SINV-1" },
};

function chip(
  selections: readonly ActiveContextSelection[],
  compact: boolean,
  options: {
    selectionMode?: boolean;
    onToggleSelectionMode?: () => void;
  } = {},
) {
  return h(ActiveContextChip, {
    selections,
    compact,
    onClear: () => "cleared",
    selectionMode: options.selectionMode,
    onToggleSelectionMode: options.onToggleSelectionMode,
  });
}

function StatefulSelectionChip(
  { compact, selections }: {
    compact: boolean;
    selections: readonly ActiveContextSelection[];
  },
) {
  const [selectionMode, setSelectionMode] = useState(false);
  return h(ActiveContextChip, {
    selections,
    compact,
    onClear: () => "cleared",
    selectionMode,
    onToggleSelectionMode: () => setSelectionMode((current) => !current),
  });
}

for (const compact of [false, true]) {
  const mode = compact ? "compact" : "wide";
  Deno.test(`context chip (${mode}): selection mode switch transitions off -> on -> off with role=switch and aria-checked`, async () => {
    await withDom(
      () => h(StatefulSelectionChip, { compact, selections: [] }),
      async (root, doc) => {
        const toggle = () =>
          root.querySelector<HTMLButtonElement>(
            "[data-context-selection-toggle]",
          );
        assert(toggle(), "missing selection mode switch");
        assertEquals(toggle()?.getAttribute("role"), "switch");
        assertEquals(toggle()?.getAttribute("aria-checked"), "false");
        assertEquals(toggle()?.textContent?.trim(), "Browse");
        assert(
          toggle()?.querySelector("[data-context-selection-track]"),
          "missing sliding switch track",
        );
        assert(
          toggle()?.querySelector("[data-context-selection-thumb]"),
          "missing sliding switch thumb",
        );

        await act(() => {
          dispatchPointerEvent(doc, toggle()!, "click");
        });
        assertEquals(toggle()?.getAttribute("aria-checked"), "true");
        assertEquals(toggle()?.textContent?.trim(), "Select");

        await act(() => {
          dispatchPointerEvent(doc, toggle()!, "click");
        });
        assertEquals(toggle()?.getAttribute("aria-checked"), "false");
        assertEquals(toggle()?.textContent?.trim(), "Browse");
      },
    );
  });

  Deno.test(`context chip (${mode}): selection mode toggle is absent when unsupported`, async () => {
    await withDom(() => chip([], compact), (root) => {
      assertEquals(
        root.querySelector("[data-context-selection-toggle]"),
        null,
      );
    });
  });

  Deno.test(`context chip (${mode}): the "in the context" status text is always there for pinned items to point at`, async () => {
    for (const selections of [[], [single]]) {
      await withDom(() => chip(selections, compact), (root) => {
        const status = root.querySelector(`#${CONTEXT_PINNED_STATUS_ID}`);
        assert(status, "missing status text");
        assertEquals(status.textContent, "In active context");
        assert(status.getAttribute("class")?.split(" ").includes("sr-only"));
      });
    }
  });
}

/* ── Gestes 0 ms, Cmd/Ctrl+clic et Mode Sélection ─────────────────────────── */

for (const layout of ["wide", "mobile", "panel"] as const) {
  Deno.test(`doclist ${layout}: primary click activates immediately at 0 ms in default mode`, async () => {
    const activated: string[] = [];
    const toggled: Array<{ id: string; shiftKey: boolean }> = [];
    await withDom(
      () =>
        table(layout, {
          withDetail: true,
          selectionMode: false,
          onActivate: (id) => activated.push(id),
          onToggle: (id, shiftKey) => toggled.push({ id, shiftKey }),
        }),
      async (root, doc) => {
        const target = layout === "wide"
          ? buttonOf(root, "SINV-1")
          : rowItemOf(root, "SINV-1");
        await act(() => {
          dispatchPointerEvent(doc, target, "click");
          // Activation must happen synchronously at 0 ms with no wait.
          assertEquals(activated, ["SINV-1"]);
        });
        assertEquals(toggled, []);
      },
    );
  });

  Deno.test(`doclist ${layout}: Cmd+click and Ctrl+click toggle ONCE without activating`, async () => {
    for (const modifier of ["metaKey", "ctrlKey"] as const) {
      const activated: string[] = [];
      const toggled: Array<{ id: string; shiftKey: boolean }> = [];
      await withDom(
        () =>
          table(layout, {
            withDetail: true,
            selectionMode: false,
            onActivate: (id) => activated.push(id),
            onToggle: (id, shiftKey) => toggled.push({ id, shiftKey }),
          }),
        async (root, doc) => {
          const target = layout === "wide"
            ? buttonOf(root, "SINV-2")
            : rowItemOf(root, "SINV-2");
          await act(() => {
            dispatchPointerEvent(doc, target, "click", { [modifier]: true });
          });
          assertEquals(toggled, [{ id: "SINV-2", shiftKey: false }]);
          assertEquals(activated, []);
        },
        { platform: modifier === "metaKey" ? "MacIntel" : "Win32" },
      );
    }
  });

  Deno.test(`doclist ${layout}: Shift+click extends range once without activating`, async () => {
    const activated: string[] = [];
    const toggled: Array<{ id: string; shiftKey: boolean }> = [];
    await withDom(
      () =>
        table(layout, {
          withDetail: true,
          selectionMode: false,
          onActivate: (id) => activated.push(id),
          onToggle: (id, shiftKey) => toggled.push({ id, shiftKey }),
        }),
      async (root, doc) => {
        // Dispatch on the row carrying doclistRowEvents (linkedom binds `this`
        // to `event.target` instead of `event.currentTarget` during bubbling,
        // so Preact's eventProxy on `<tr>` only reads `tr._listeners` when
        // dispatched on the row itself).
        const target = rowItemOf(root, "SINV-2");
        await act(() => {
          dispatchPointerEvent(doc, target, "click", { shiftKey: true });
        });
        assertEquals(toggled, [{ id: "SINV-2", shiftKey: true }]);
        assertEquals(activated, []);
      },
      { platform: "Win32" },
    );
  });

  Deno.test(`doclist ${layout}: selectionMode toggles on single click at 0 ms and exposes aria-pressed`, async () => {
    const activated: string[] = [];
    const toggled: Array<{ id: string; shiftKey: boolean }> = [];
    let exited = 0;
    await withDom(
      () =>
        table(layout, {
          withDetail: true,
          selectionMode: true,
          onActivate: (id) => activated.push(id),
          onToggle: (id, shiftKey) => toggled.push({ id, shiftKey }),
          onExitSelectionMode: () => {
            exited += 1;
          },
        }),
      async (root, doc) => {
        assert(
          root.querySelector('[data-visual-selection-mode="true"]'),
          "missing selection mode root attribute",
        );
        const first = layout === "wide"
          ? buttonOf(root, "SINV-1")
          : rowItemOf(root, "SINV-1");
        const second = layout === "wide"
          ? buttonOf(root, "SINV-2")
          : rowItemOf(root, "SINV-2");
        assertEquals(first.getAttribute("aria-pressed"), "true");
        assertEquals(second.getAttribute("aria-pressed"), "false");

        await act(() => {
          dispatchPointerEvent(doc, second, "click");
          assertEquals(toggled, [{ id: "SINV-2", shiftKey: false }]);
        });
        assertEquals(activated, []);

        await act(() => {
          dispatchKeyEvent(doc, second, "keydown", { key: "Escape" });
        });
        assertEquals(exited, 1);
      },
    );
  });
}

Deno.test("doclist wide: macOS Ctrl+click WebKit echo toggles only ONCE", async () => {
  const activated: string[] = [];
  const toggled: Array<{ id: string; shiftKey: boolean }> = [];
  await withDom(
    () =>
      table("wide", {
        withDetail: true,
        selectionMode: false,
        onActivate: (id) => activated.push(id),
        onToggle: (id, shiftKey) => toggled.push({ id, shiftKey }),
      }),
    async (root, doc) => {
      const target = buttonOf(root, "SINV-2");
      await act(() => {
        dispatchPointerEvent(doc, target, "mousedown", {
          ctrlKey: true,
          button: 0,
        });
        dispatchPointerEvent(doc, target, "contextmenu", {
          ctrlKey: true,
          button: 0,
        });
        // WebKit emits a synthetic Ctrl+click right after contextmenu.
        dispatchPointerEvent(doc, target, "click", {
          ctrlKey: true,
          button: 0,
        });
      });
      assertEquals(toggled, [{ id: "SINV-2", shiftKey: false }]);
      assertEquals(activated, []);
    },
    { platform: "MacIntel" },
  );
});
