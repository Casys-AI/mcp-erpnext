import { assert, assertEquals, assertThrows } from "@std/assert";
import { describeFault, FakeErp } from "./fake_erp.ts";
import { BenchError } from "./errors.ts";
import { Journal } from "./journal.ts";
import { parseArguments } from "./main.ts";
import {
  buildSeed,
  createClock,
  FAKE_API_KEY,
  FAKE_API_SECRET,
  parseSeedDate,
} from "./seed.ts";
import { toolCallOutcome } from "./bench.ts";
import { composeWorkerDir, sandboxReadGrants } from "./sandbox_access.ts";

const AUTH = { authorization: `token ${FAKE_API_KEY}:${FAKE_API_SECRET}` };

Deno.test("seed: same seed date, same documents", () => {
  const a = buildSeed("2026-06-15", createClock("2026-06-15"));
  const b = buildSeed("2026-06-15", createClock("2026-06-15"));
  assertEquals(a, b);
  const other = buildSeed("2026-07-20", createClock("2026-07-20"));
  assert(JSON.stringify(a) !== JSON.stringify(other));
});

Deno.test("seed: clock is strictly increasing and restarts after reset", () => {
  const clock = createClock("2026-06-15");
  const first = [clock.stamp(), clock.stamp(), clock.stamp()];
  assertEquals([...first].sort(), first);
  clock.reset();
  assertEquals(clock.stamp(), first[0]);
});

Deno.test("seed: invalid dates are rejected", () => {
  assertEquals(parseSeedDate("2026-02-30"), undefined);
  assertEquals(parseSeedDate("15/06/2026"), undefined);
  assert(parseSeedDate("2026-02-28"));
});

Deno.test("arguments: unknown flags and ERP URLs are refused", () => {
  for (
    const bad of [
      "--erp-url=http://example.com",
      "--port=0",
      "--seed-date=x",
      "stray",
    ]
  ) {
    const error = assertThrows(() => parseArguments([bad]), BenchError);
    assertEquals(error.code, "BENCH_BAD_ARGUMENT");
    assert(error.recovery.length > 0);
  }
  assertEquals(parseArguments(["--seed-date=today"]).seedDateSource, "today");
});

Deno.test("fake ERP: auth, filters, stale submit, change, fault", async () => {
  const erp = FakeErp.start({ seedDate: "2026-06-15" });
  try {
    const call = (path: string, init: RequestInit = {}) =>
      fetch(`${erp.url}${path}`, {
        ...init,
        headers: { ...AUTH, ...init.headers },
      });
    assertEquals((await fetch(`${erp.url}/api/resource/Customer`)).status, 401);

    const drafts = await (await call(
      `/api/resource/Sales%20Invoice?filters=${
        encodeURIComponent('[["docstatus","=",0]]')
      }&fields=${encodeURIComponent('["name"]')}`,
    )).json();
    assertEquals(drafts.data.length, 3);

    const doc = erp.document("Sales Invoice", "ACC-SINV-2026-00007")!;
    const read = String(doc.modified);
    erp.change("Sales Invoice", doc.name, { grand_total: 1 });
    const stale = await call("/api/method/frappe.client.submit", {
      method: "POST",
      body: JSON.stringify({ doc: { ...doc, modified: read } }),
    });
    assertEquals(stale.status, 417);
    assertEquals((await stale.json()).exc_type, "TimestampMismatchError");
    assertEquals(doc.docstatus, 0);

    erp.setFault({ mode: "fail", status: 503, delayMs: 0, remaining: 1 });
    assertEquals(describeFault(erp.fault), {
      mode: "fail",
      status: 503,
      method: null,
      pathPrefix: "/api/",
      remaining: 1,
    });
    assertEquals((await call("/api/resource/Customer")).status, 503);
    assertEquals((await call("/api/resource/Customer")).status, 200);
    assertEquals(describeFault(erp.fault)?.remaining, 0);
    assertEquals(describeFault(null), null);
    assertEquals(
      describeFault({ mode: "slow", status: 500, delayMs: 30, method: "get" }),
      {
        mode: "slow",
        delayMs: 30,
        method: "GET",
        pathPrefix: "/api/",
        remaining: null,
      },
    );
    assertEquals(erp.requests.since(0).map((r) => r.fault), [
      null,
      null,
      null,
      "failed",
      null,
    ]);

    assertThrows(
      () => erp.change("Sales Invoice", doc.name, { name: "x" }),
      BenchError,
    );
    erp.reset();
    assertEquals(erp.document("Sales Invoice", doc.name)!.modified, read);
  } finally {
    await erp.close();
  }
});

Deno.test("fake ERP: a taken port is a machine-readable error", async () => {
  const first = FakeErp.start({ seedDate: "2026-06-15" });
  try {
    const error = assertThrows(
      () => FakeErp.start({ seedDate: "2026-06-15", port: first.port }),
      BenchError,
    );
    assertEquals(error.code, "BENCH_PORT_IN_USE");
  } finally {
    await first.close();
  }
});

Deno.test("journal: wait resolves on a push, not on a timer", async () => {
  const journal = new Journal<{ seq: number; v: number }>();
  const waiting = journal.wait(0, 10_000);
  journal.push({ v: 1 });
  assertEquals((await waiting).map((e) => e.v), [1]);
  assertEquals(journal.since(1), []);
});

Deno.test("tool call outcome: error code comes from the rendered error text", () => {
  const outcome = toolCallOutcome({
    jsonrpc: "2.0",
    id: 1,
    result: {
      isError: true,
      content: [{
        type: "text",
        text: "[t] DOCUMENT_CHANGED: it changed. Recovery: reread",
      }],
    },
  });
  assertEquals(outcome.errorCode, "DOCUMENT_CHANGED");
  assertEquals(
    toolCallOutcome({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32601, message: "no" },
    }).errorCode,
    "RPC_-32601",
  );
});

Deno.test("sandbox access: a local Compose grants only the worker's folder, a remote one nothing", () => {
  assertEquals(
    composeWorkerDir("file:///work/compose/src/code-mode/sandbox-worker.ts"),
    "/work/compose/src/code-mode",
  );
  // A built checkout under a user's own `src` folder must not climb to it.
  assertEquals(
    composeWorkerDir(
      "file:///Users/alice/src/compose-built/dist/code-mode/sandbox-worker.js",
    ),
    "/Users/alice/src/compose-built/dist/code-mode",
  );
  assertEquals(
    composeWorkerDir("file:///work/my%20compose/code-mode/sandbox-worker.ts"),
    "/work/my compose/code-mode",
  );
  assertEquals(
    composeWorkerDir("https://jsr.io/@mcpview/compose/0.15.0/src/x.ts"),
    null,
  );
});

Deno.test("sandbox access: the engine file is granted by exact path, a missing install fails fast", async () => {
  const root = Deno.makeTempDirSync();
  try {
    const remote = () => "https://jsr.io/@mcpview/compose/0.15.0/src/x.ts";
    const error = await sandboxReadGrants(root, remote).catch((e) => e);
    assert(error instanceof BenchError);
    assertEquals(error.code, "BENCH_SANDBOX_NOT_FOUND");

    const wasm =
      `${root}/node_modules/.deno/@jitl+quickjs-wasmfile-release-sync@9.9.9/node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm`;
    Deno.mkdirSync(wasm.slice(0, wasm.lastIndexOf("/")), { recursive: true });
    Deno.writeFileSync(wasm, new Uint8Array([0, 97, 115, 109]));
    // Another engine variant is not granted.
    Deno.mkdirSync(
      `${root}/node_modules/.deno/@jitl+quickjs-wasmfile-debug-sync@9.9.9`,
      { recursive: true },
    );
    assertEquals(await sandboxReadGrants(root, remote), [wasm]);
    assertEquals(
      await sandboxReadGrants(
        root,
        () => "file:///work/compose/src/code-mode/sandbox-worker.ts",
      ),
      ["/work/compose/src/code-mode", wasm],
    );
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});
