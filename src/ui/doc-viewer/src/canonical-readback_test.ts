import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { DocumentChangeEvent } from "../../shared/document-events.ts";
import {
  clearStale,
  createStack,
  pushLevel,
  reportDocumentChange,
} from "../../shared/nav-stack.ts";
import {
  canonicalReadbackShown,
  canonicalReadbackSupersedesMutation,
} from "./canonical-readback.ts";

Deno.test("child mutation clears root stale only after its canonical readback succeeds", () => {
  let stack = createStack({ title: "Task", kind: "root" });
  stack = pushLevel(stack, { title: "Orders", kind: "list" });

  let rootFreshEvent = 4;

  const mutation: DocumentChangeEvent = {
    doctype: "Sales Order",
    name: "SO-00042",
    mutation: "submit",
    committedAt: "2026-08-24T12:00:00.000Z",
    source: "doclist.inline-detail",
  };
  stack = reportDocumentChange(stack, "20:00", mutation);
  const mutationBaseline = rootFreshEvent;

  // The refresh engine applies neither the read that started before the write
  // nor a failed one (`useViewerRefresh_test.ts`, `refresh_app_test.ts`), so
  // the clock does not move and the root stays stale.
  assertEquals(
    canonicalReadbackSupersedesMutation(mutationBaseline, rootFreshEvent),
    false,
  );
  assert(stack.levels[0].stale);

  // A successful canonical read advances the clock.
  rootFreshEvent += 1;
  if (
    canonicalReadbackSupersedesMutation(mutationBaseline, rootFreshEvent)
  ) {
    stack = clearStale(stack, stack.levels[0].id);
  }

  assertEquals(stack.levels[0].stale, undefined);
  assertEquals(stack.levels[1].stale?.documentChange, mutation);
});

Deno.test("DocViewer wires child mutations into root invalidation and reread", async () => {
  const source = await Deno.readTextFile(
    new URL("./DocViewer.tsx", import.meta.url),
  );
  assertStringIncludes(
    source,
    "onDocumentChanged={nav.reportDocumentChange}",
  );
  assertStringIncludes(
    source,
    "onMutationInvalidate={beginCanonicalReadback}",
  );
  assertStringIncludes(
    source,
    "onMutationRefresh={scheduleCanonicalRefresh}",
  );
  // The reread is the engine's after-write: asked while held, awaited, and
  // judged by the documents accepted meanwhile.
  assertStringIncludes(source, "await refresher.afterWrite()");
  assertStringIncludes(source, "onAfterWrite={afterWrite}");
  assertStringIncludes(source, "await onAfterWrite()");
  assertStringIncludes(
    source,
    "canonicalReadbackSupersedesMutation(mutationBaseline, rootFreshEvent)",
  );
});

Deno.test("DocViewer keeps the context queue above its keyed document", async () => {
  const source = await Deno.readTextFile(
    new URL("./DocViewer.tsx", import.meta.url),
  );
  assertStringIncludes(source, "function DocumentContextBoundary");
  assertStringIncludes(
    source,
    "const activeContext = useActiveContext(app, rootKey)",
  );
  assertStringIncludes(
    source,
    "key={`${props.envelope.doctype}:${props.envelope.name}`}",
  );
  assertEquals(
    [...source.matchAll(/useActiveContext\(app, rootKey\)/g)].length,
    1,
  );
});

Deno.test("DocViewer wires root, child rows, and nested records to one context", async () => {
  const source = await Deno.readTextFile(
    new URL("./DocViewer.tsx", import.meta.url),
  );
  const nested = await Deno.readTextFile(
    new URL("../../shared/levels/LevelBody.tsx", import.meta.url),
  );

  assertStringIncludes(source, "contextTarget={rootContextTarget}");
  assertStringIncludes(source, "renderChildRowActions={renderChildRowActions}");
  assertStringIncludes(
    source,
    "renderChildRowContextTarget={renderChildRowContextTarget}",
  );
  assertStringIncludes(
    source,
    "onActivate: () => void context.toggle(item)",
  );
  assertStringIncludes(source, "context={context}");
  assertStringIncludes(source, "contextView={contextView}");

  assertStringIncludes(
    nested,
    "void reconcileDocument(contextItem.id, candidates)",
  );
  assertStringIncludes(nested, "renderChildRowActions={renderChildRowActions}");
  assertStringIncludes(
    nested,
    "renderChildRowContextTarget={renderChildRowContextTarget}",
  );
  assertStringIncludes(
    nested,
    "onActivate: () => void context.toggle(item)",
  );
});

Deno.test("canonical readback is shown by its own read or by newer data only", () => {
  assertEquals(canonicalReadbackShown({ status: "fresh" }, true), true);
  assertEquals(canonicalReadbackShown({ status: "superseded" }, true), true);
  // Dropped by `invalidate()` with no document accepted since: nothing new.
  assertEquals(canonicalReadbackShown({ status: "superseded" }, false), false);
  assertEquals(
    canonicalReadbackShown({ status: "skipped", reason: "hidden" }, false),
    false,
  );
  assertEquals(
    canonicalReadbackShown({ status: "skipped", reason: "unsupported" }, false),
    false,
  );
  assertEquals(
    canonicalReadbackShown({
      status: "failed",
      code: "timeout",
      message: "Refresh timed out",
    }, false),
    false,
  );
});

Deno.test("DocViewer reads through the shared hook, with no trigger or call of its own", async () => {
  const source = await Deno.readTextFile(
    new URL("./DocViewer.tsx", import.meta.url),
  );
  assertStringIncludes(source, "acceptedTools: DOC_REFRESH_TOOLS");
  assertStringIncludes(
    source,
    "refresher.hostResult(consumeToolResult(result), result);",
  );
  assertStringIncludes(source, "onRefresh={() => void refresher.manual()}");
  assertEquals(
    /addEventListener\("(focus|visibilitychange)"|createUiRefreshSequence|app\.callServerTool\(\{\s*name: request\.toolName/
      .test(source),
    false,
  );
});

Deno.test("DocViewer holds every read across the delayed reread and frees the hold on unmount", async () => {
  const source = await Deno.readTextFile(
    new URL("./DocViewer.tsx", import.meta.url),
  );
  const start = source.indexOf("const scheduleCanonicalRefresh");
  const end = source.indexOf("const reportChange");
  const body = source.slice(start, end);
  const hold = body.indexOf("onHold()");
  const timer = body.indexOf("globalThis.setTimeout");
  const reread = body.indexOf("void onAfterWrite()");
  const release = body.indexOf("release();", reread);
  assertEquals(
    hold > 0 && hold < timer && timer < reread && reread < release,
    true,
  );
  // Rescheduling keeps the one hold; cancelling frees it with the timer.
  assertStringIncludes(body, "pending?.release ?? onHold()");
  assertStringIncludes(source, "pending.release();");
  assertStringIncludes(source, "useEffect(() => cancelDelayedRefresh, []);");
});
