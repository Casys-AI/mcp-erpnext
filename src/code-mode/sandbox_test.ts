import { assert, assertEquals, assertRejects } from "@std/assert";
import { CodeModeError } from "@mcpview/compose/code-mode/sandbox";
import { runCodeProgram, SuspendCodeMode } from "./sandbox.ts";
import { markNotSent } from "./errors.ts";
import { parseToolInputError } from "../tools/errors.ts";

const receipt = { data: { docs: [{ amount: 120 }] }, reference: "host-only" };
const read = () => Promise.resolve(receipt);

Deno.test("QuickJS preserves the original object across reads and detaches computed copies", async () => {
  assertEquals(
    await runCodeProgram(
      `
    const [first, second] = await Promise.all([erp.call("first", {}), erp.call("next", {})]);
    return first;
  `,
      [],
      (name) => Promise.resolve({ data: { name }, reference: name }),
    ),
    {
      native: { data: { name: "first" }, reference: "first" },
    },
  );
  assertEquals(
    await runCodeProgram(
      `
    const invoice = await erp.call("read",{});
    return { ...invoice, receipt: typeof invoice.reference, total: invoice.docs[0].amount };
  `,
      [],
      read,
    ),
    { value: { docs: [{ amount: 120 }], receipt: "undefined", total: 120 } },
  );
  await assertRejects(() =>
    runCodeProgram(
      'const invoice=await erp.call("read",{}); invoice.docs[0].amount=0; return invoice;',
      [],
      read,
    )
  );
  assertEquals(receipt.data.docs[0].amount, 120);
});

Deno.test("QuickJS isolates each program from system capabilities and other executions", async () => {
  await runCodeProgram("globalThis.previousERP=1; return true", [], read);
  assertEquals(
    await runCodeProgram(
      `
    return [typeof process,typeof Deno,typeof fetch,typeof require,typeof WebSocket,typeof previousERP];
  `,
      [],
      read,
    ),
    { value: Array(6).fill("undefined") },
  );
  let invoked = 0;
  assertEquals(
    await runCodeProgram('erp.call("unused",{}); return 7', [], () => {
      invoked++;
      throw new Error("Unawaited read should have been discarded");
    }),
    { value: 7 },
  );
  assertEquals(invoked, 0);
});

Deno.test("QuickJS bounds computation, pending promises, read count and JSON sizes", async () => {
  await assertRejects(() => runCodeProgram("while (true) {}", [], read), Error);
  await assertRejects(
    () => runCodeProgram("return new Promise(() => {})", [], read),
    Error,
    "GUEST_STALLED: The program is waiting on a promise that nothing will resolve",
  );
  let calls = 0;
  await assertRejects(
    () =>
      runCodeProgram(
        `
    for (let i=0; i<13; i++) await erp.call("read",{});
    return true;
  `,
        [],
        () => {
          calls++;
          return read();
        },
      ),
    Error,
    "12 ERP calls",
  );
  assertEquals(calls, 12);
  await assertRejects(
    () => runCodeProgram("return 'a'.repeat(1024*1024)", [], read),
    Error,
    "RESULT_INVALID: The program must return JSON within 1048576 characters",
  );
  // A forgotten return is told apart from a returned null.
  await assertRejects(
    () => runCodeProgram("return undefined", [], read),
    Error,
    "RESULT_INVALID: The program returned nothing",
  );
  await assertRejects(
    () => runCodeProgram('await erp.call("read", {});', [], read),
    Error,
    "RESULT_INVALID: The program returned nothing",
  );
  assertEquals(await runCodeProgram("return null", [], read), { value: null });
  await assertRejects(
    () => runCodeProgram(" ", [], read),
    Error,
    "function body",
  );
  await assertRejects(
    () =>
      runCodeProgram(
        "return new Uint8Array(64 * 1024 * 1024).length",
        [],
        read,
      ),
    Error,
    "RESOURCE_LIMIT: The program used more than 16777216 bytes of memory",
  );
  assertEquals(await runCodeProgram("return 42", [], read), { value: 42 });
});

Deno.test("a committed write whose result is too large ends the program, which cannot catch it and write again", async () => {
  const calls: string[] = [];
  const error = await assertRejects(
    () =>
      runCodeProgram(
        'try {return await erp.call("write",{});} catch {return erp.call("write",{});}',
        [],
        (name) => {
          calls.push(name);
          return Promise.resolve({ data: "x".repeat(1024 * 1024) });
        },
        new Set(["write"]),
      ),
    CodeModeError,
  );
  // The framework's own rule for a call that cannot be undone: the same code
  // a read gets, but past the program's handlers.
  assertEquals(error.code, "RECEIPT_TOO_LARGE");
  assertEquals(calls, ["write"]);
});

Deno.test("an operation that returns no data gives the program null, a read and a write alike", async () => {
  for (const mutations of [new Set<string>(), new Set(["op"])]) {
    assertEquals(
      await runCodeProgram(
        'return [await erp.call("op", {})];',
        [],
        () => Promise.resolve({ data: undefined }),
        mutations,
      ),
      { value: [null] },
    );
  }
});

Deno.test("a write that was applied never becomes an error the program can catch", async () => {
  const retrying =
    'try { return await erp.call("write", {}); } catch { return await erp.call("write", {}); }';
  // A receipt the host cannot read data from: null, or not an object.
  for (const receipt of [null, "done", undefined]) {
    const calls: string[] = [];
    await assertRejects(
      () =>
        runCodeProgram(
          retrying,
          [],
          (name) => {
            calls.push(name);
            return Promise.resolve(receipt as unknown as { data: unknown });
          },
          new Set(["write"]),
        ),
      SuspendCodeMode,
      "ERPNext completed write",
    );
    assertEquals(calls, ["write"]);
  }
  // A result within the size limit that the program has no memory left to
  // hold. The program first keeps reads until one no longer fits; the result
  // of the write, as large, cannot fit either.
  const wide = { data: Array.from({ length: 250_000 }, () => ({})) };
  const calls: string[] = [];
  const error = await assertRejects(
    () =>
      runCodeProgram(
        `const kept = [];
         try { for (let i = 0; i < 10; i++) kept.push(await erp.call("read", {})); } catch {}
         try { await erp.call("write", {}); return "written"; }
         catch { await erp.call("write", {}); return "written twice"; }`,
        [],
        (name) => {
          calls.push(name);
          return Promise.resolve(wide);
        },
        new Set(["write"]),
      ),
    CodeModeError,
  );
  assertEquals(error.code, "RESOURCE_LIMIT");
  assertEquals(calls.filter((name) => name === "write"), ["write"]);
  // The reads did fill the memory: one of them was refused, and caught.
  assert(calls.length < 11, `${calls.length - 1} reads fitted`);
});

Deno.test("program failures reach the agent as [execute] CODE errors and keep coded ERP errors intact", async () => {
  const codeOf = async (program: string, call = read) => {
    const error = await assertRejects(() => runCodeProgram(program, [], call));
    const parsed = parseToolInputError((error as Error).message);
    return parsed && `${parsed.tool} ${parsed.code}`;
  };
  assertEquals(
    await codeOf('throw new Error("boom")'),
    "execute GUEST_ERROR",
  );
  assertEquals(await codeOf("while (true) {}"), "execute TIME_LIMIT");
  assertEquals(
    await codeOf(
      'for (let i = 0; i < 13; i++) await erp.call("read", {}); return 1',
    ),
    "execute OPERATION_LIMIT",
  );
  assertEquals(
    await codeOf("return new Promise(() => {})"),
    "execute GUEST_STALLED",
  );
  // An ERP tool error the program does not catch keeps its own code and recovery.
  const coded =
    "[erpnext_doc_list] INVALID_FILTER: filters[0] is malformed. Recovery: Send [field, operator, value].";
  await assertRejects(
    () =>
      runCodeProgram(
        'return await erp.call("list", {})',
        [],
        () => Promise.reject(new Error(coded)),
      ),
    Error,
    coded,
  );
  // The guest's own message survives inside GUEST_ERROR.
  await assertRejects(
    () =>
      runCodeProgram('throw new Error("minimum must be a number")', [], read),
    Error,
    "GUEST_ERROR: The program threw Error: minimum must be a number. Recovery:",
  );
});

Deno.test("syntax errors and unserializable results leave the sandbox with a code", async () => {
  for (
    const [program, code] of [
      ["return {", "GUEST_ERROR"],
      ["return 10n", "RESULT_INVALID"],
      ["return { toJSON() { throw new Error('nope'); } }", "RESULT_INVALID"],
    ]
  ) {
    const error = await assertRejects(() => runCodeProgram(program, [], read));
    assertEquals(
      parseToolInputError((error as Error).message)?.code,
      code,
      program,
    );
  }
});

Deno.test("an unawaited write fails with UNAWAITED_OPERATION and never reaches ERPNext; an unawaited read does not", async () => {
  const sent: string[] = [];
  const call = (name: string) => {
    sent.push(name);
    return Promise.resolve({ data: { name } });
  };
  const error = await assertRejects(
    () =>
      runCodeProgram(
        'await erp.call("read", {}); erp.call("submit", {}); return "done"',
        [],
        call,
        new Set(["submit"]),
      ),
    CodeModeError,
  );
  assertEquals(error.code, "UNAWAITED_OPERATION");
  assertEquals(error.context, { count: 1, notSent: ["submit"] });
  assert(
    error.message.includes(
      "The program finished before awaiting submit. These changes were not sent to ERPNext",
    ),
    error.message,
  );
  assertEquals(sent, ["read"]);
  // A dropped read changes nothing, so the program's own result stands.
  assertEquals(
    await runCodeProgram(
      'erp.call("read", {}); return 7',
      [],
      call,
      new Set(["submit"]),
    ),
    { value: 7 },
  );
  assertEquals(sent, ["read"]);
});

Deno.test("a typed ERP error keeps its code inside the program and after it", async () => {
  class TypedFailure extends Error {
    readonly code = "BUY_CAPTURE_MISSING_SOURCE";
    readonly recovery = "Capture the supplier quotation first.";
  }
  const failing = () =>
    Promise.reject(new TypedFailure("No supplier quotation for ITEM-1"));
  // A guest catch reads an Error with code and recovery, not a bare string.
  assertEquals(
    await runCodeProgram(
      'try { await erp.call("erpnext_buy_capture", {}); } catch (e) { return [e instanceof Error, e.code, e.recovery, e.message]; }',
      [],
      failing,
    ),
    {
      value: [
        true,
        "BUY_CAPTURE_MISSING_SOURCE",
        "Capture the supplier quotation first.",
        "[erpnext_buy_capture] BUY_CAPTURE_MISSING_SOURCE: No supplier quotation for ITEM-1. Recovery: Capture the supplier quotation first.",
      ],
    },
  );
  // Uncaught, the agent gets the same coded message.
  await assertRejects(
    () =>
      runCodeProgram(
        'return await erp.call("erpnext_buy_capture", {})',
        [],
        failing,
      ),
    Error,
    "[erpnext_buy_capture] BUY_CAPTURE_MISSING_SOURCE: No supplier quotation for ITEM-1. Recovery:",
  );
});

Deno.test("a write the program never consumes is never sent, even if it awaits other calls afterwards", async () => {
  const sent: string[] = [];
  const call = (name: string) => {
    sent.push(name);
    return Promise.resolve({ data: { name } });
  };
  const writes = new Set(["submit"]);
  const unsent = async (program: string) => {
    sent.length = 0;
    const error = await assertRejects(
      () => runCodeProgram(program, [], call, writes),
      CodeModeError,
    );
    assertEquals(error.code, "UNAWAITED_OPERATION");
    assertEquals(sent.includes("submit"), false, program);
  };
  // Created before an awaited read: a FIFO queue used to send it first.
  await unsent(
    'erp.call("submit", {}); return (await erp.call("read", {})).name',
  );
  // Returning the read's native receipt or selecting panels does not mask it.
  await unsent('erp.call("submit", {}); return await erp.call("read", {})');
  await unsent(
    'erp.call("submit", {}); const r = await erp.call("read", {}); erp.panel(r); return null',
  );
  // A toJSON that starts a write while the result is serialized.
  await unsent(
    'return { toJSON() { erp.call("submit", {}).then(() => {}); return 1; } }',
  );
  // Started with a handler but not waited for, and the loser of a race.
  await unsent('erp.call("submit", {}).then(() => {}); return 1');
  await unsent(
    'return await Promise.race([erp.call("read", {}), erp.call("submit", {})])',
  );
  // A write left behind by a Promise.all that failed on its first call.
  sent.length = 0;
  const abandoned = await assertRejects(
    () =>
      runCodeProgram(
        'try { await Promise.all([erp.call("fail", {}), erp.call("submit", {})]); } catch { return "gave up"; }',
        [],
        (name) =>
          name === "fail" ? Promise.reject(new Error("no")) : call(name),
        writes,
      ),
    CodeModeError,
  );
  assertEquals(abandoned.context.notSent, ["submit"]);
  assertEquals(sent, []);
  // The loser of a race between two reads is dropped without a word.
  sent.length = 0;
  assertEquals(
    await runCodeProgram(
      'return (await Promise.race([erp.call("first", {}), erp.call("second", {})])).name',
      [],
      call,
      writes,
    ),
    { value: "first" },
  );
  assertEquals(sent, ["first"]);

  // Consumed calls run in order: await, then/catch and Promise.all all start them.
  sent.length = 0;
  assertEquals(
    await runCodeProgram(
      `
      const read = erp.call("read", {});
      const submitted = await erp.call("submit", {}).then((r) => r.name);
      const [a, b] = await Promise.all([read, erp.call("read", {})]);
      return [submitted, a.name, b.name];
    `,
      [],
      call,
      writes,
    ),
    { value: ["submit", "read", "read"] },
  );
  assertEquals(sent, ["submit", "read", "read"]);
});

Deno.test("a caught and rethrown ERP error keeps its code despite circular or shadowed properties", async () => {
  const coded =
    "[erpnext_doc_list] INVALID_FILTER: filters[0] is malformed. Recovery: Send [field, operator, value].";
  const failing = () => Promise.reject(new Error(coded));
  await assertRejects(
    () =>
      runCodeProgram(
        'try { await erp.call("list", {}); } catch (e) { e.self = e; throw e; }',
        [],
        failing,
      ),
    Error,
    coded,
  );
  assertEquals(
    await runCodeProgram(
      `Object.defineProperty(Error.prototype, "code", { value: "SHADOW", writable: false });
       try { await erp.call("list", {}); } catch (e) { return e.code; }`,
      [],
      failing,
    ),
    { value: "INVALID_FILTER" },
  );
});

Deno.test("a lazy call sends the arguments it was created with and fails once", async () => {
  const seen: unknown[] = [];
  const call = (_name: string, args: Record<string, unknown>) => {
    seen.push(args);
    return Promise.resolve({ data: { ok: true } });
  };
  // Editing the argument object after creating the call does not change it.
  await runCodeProgram(
    'const args = { status: "Open" }; const pending = erp.call("update", args); args.status = "Closed"; await pending; return 1',
    [],
    call,
    new Set(["update"]),
  );
  assertEquals(seen, [{ status: "Open" }]);
  // Arguments of the wrong shape fail when the call is awaited, and are never sent.
  seen.length = 0;
  await assertRejects(
    () => runCodeProgram('return await erp.call("read", [])', [], call),
    Error,
    'ARGUMENT_INVALID: erp.call("read", args) needs an argument object',
  );
  await assertRejects(
    () => runCodeProgram("return await erp.call(7, {})", [], call),
    Error,
    "ARGUMENT_INVALID: erp.call needs the name of an operation",
  );
  await assertRejects(
    () => runCodeProgram('return await erp.callWithInput("upload")', [], call),
    Error,
    "ARGUMENT_INVALID: erp.callWithInput needs an input object in the execute arguments",
  );
  // The context says which member of erp was misused, and the operation when there is one.
  const shapes = async (program: string, input?: Record<string, unknown>) =>
    (await assertRejects(
      () => runCodeProgram(program, [], call, new Set(), input),
      CodeModeError,
    )).context;
  assertEquals(await shapes('return await erp.call("read", [])'), {
    member: "call",
    operation: "read",
  });
  assertEquals(await shapes("return await erp.call(7, {})"), {
    member: "call",
  });
  assertEquals(await shapes('return await erp.callWithInput("upload")'), {
    member: "callWithInput",
    operation: "upload",
  });
  const unnamed = await assertRejects(
    () =>
      runCodeProgram("return await erp.callWithInput(5)", [], call, new Set(), {
        a: 1,
      }),
    CodeModeError,
  );
  assertEquals(unnamed.context, { member: "callWithInput" });
  assert(
    unnamed.message.includes(
      "erp.callWithInput needs the name of an operation",
    ),
    unnamed.message,
  );
  assertEquals(seen, []);
  // The call budget is spent where calls are created, consumed or not, so a
  // loop cannot pile detached arguments up in the host.
  seen.length = 0;
  assertEquals(
    await runCodeProgram(
      `
      let created = 0;
      try {
        for (;;) { erp.call("read", { blob: "x".repeat(100000) }); created++; }
      } catch (e) {
        return [created, e.code];
      }
    `,
      [],
      call,
    ),
    { value: [12, "OPERATION_LIMIT"] },
  );
  assertEquals(seen.length, 0);
  // Consumed calls share the same budget.
  assertEquals(
    await runCodeProgram(
      `
      for (let i = 0; i < 12; i++) await erp.call("read", {});
      try { erp.call("read", {}); } catch (e) { return e.code; }
    `,
      [],
      call,
    ),
    { value: "OPERATION_LIMIT" },
  );
  assertEquals(seen.length, 12);
});

Deno.test("a program that only starts a write reports it unsent rather than a serialization error", async () => {
  const error = await assertRejects(
    () =>
      runCodeProgram(
        'erp.call("submit", {})',
        [],
        () => Promise.resolve({ data: {} }),
        new Set(["submit"]),
      ),
    CodeModeError,
  );
  assertEquals(error.code, "UNAWAITED_OPERATION");
});

Deno.test("argument serialization cannot spend more declaration slots than the budget", async () => {
  // One slot is left; the outer call takes it before its arguments are read,
  // so the call a toJSON makes meanwhile is the 13th and is refused.
  assertEquals(
    await runCodeProgram(
      `
      for (let i = 0; i < 11; i++) erp.call("read", {});
      let code = null;
      try {
        erp.call("read", { toJSON() { erp.call("read", {}); return {}; } });
      } catch (e) { code = e.code; }
      return code;
    `,
      [],
      read,
    ),
    { value: "OPERATION_LIMIT" },
  );
  // A declaration that fails gives its slot back.
  assertEquals(
    await runCodeProgram(
      `
      for (let i = 0; i < 11; i++) erp.call("read", {});
      try { erp.call("read", { toJSON() { throw new Error("no"); } }); } catch {}
      erp.call("read", {});
      return "ok";
    `,
      [],
      read,
    ),
    { value: "ok" },
  );
});

Deno.test("whitespace-only code leaves the sandbox with a code and a recovery", async () => {
  const error = await assertRejects(() => runCodeProgram("   ", [], read));
  const parsed = parseToolInputError((error as Error).message);
  assertEquals(parsed?.code, "INVALID_INPUT");
  assertEquals(typeof parsed?.recovery, "string");
});

Deno.test("a serialization error that says interrupted is not reported as a timeout", async () => {
  const error = await assertRejects(() =>
    runCodeProgram(
      `return { toJSON() { throw new Error("Export interrupted by user"); } };`,
      [],
      read,
    )
  );
  const parsed = parseToolInputError((error as Error).message);
  // The value is refused; what the program threw is not quoted.
  assertEquals(parsed?.code, "RESULT_INVALID");
});

Deno.test("a real budget interrupt during serialization is still a timeout", async () => {
  const error = await assertRejects(() =>
    runCodeProgram(
      `return { toJSON() { for (;;) {} } };`,
      [],
      read,
    )
  );
  assertEquals(
    parseToolInputError((error as Error).message)?.code,
    "TIME_LIMIT",
  );
});

const named = (name: string) =>
  Promise.resolve({ data: { name, docs: [1] }, reference: name });

Deno.test("an ERP program receives erp with its six members, and cannot replace them", async () => {
  assertEquals(
    await runCodeProgram(
      `let replaced = true;
       try { erp.call = () => 1; } catch { replaced = false; }
       return [Object.keys(erp), Object.isFrozen(erp), replaced, typeof erp.input, erp.params, erp.catalog];`,
      [{ name: "list" }],
      named,
      new Set(),
      { file: "never shown" },
      { month: "2026-11" },
    ),
    {
      value: [
        ["catalog", "params", "call", "panel", "sync", "callWithInput"],
        true,
        false,
        "undefined",
        { month: "2026-11" },
        [{ name: "list" }],
      ],
    },
  );
});

Deno.test("erp.panel selects the very result of a call, in the order first selected, and erp.sync links two of them", async () => {
  const a = { data: { name: "a", docs: [1] }, reference: "a" };
  const b = { data: { name: "b", docs: [1] }, reference: "b" };
  const first = { native: a, name: "a", title: "Renamed" };
  const second = { native: b, name: "b", title: "Second" };
  assertEquals(
    await runCodeProgram(
      `const a = await erp.call("a", {});
       const b = await erp.call("b", {});
       erp.panel(a);
       erp.panel(b, "Second");
       erp.panel(a, "Renamed");
       erp.sync({ from: a, event: "select", to: b, action: "filter" });
       erp.sync({ from: a, event: "select", to: b, action: "filter" });
       return a;`,
      [],
      named,
    ),
    {
      // Selecting a again renamed its panel and kept its place; the repeated route is kept once.
      panels: [first, second],
      sync: [{ from: first, event: "select", to: second, action: "filter" }],
      // With panels, a returned result is its data, not its receipt.
      value: { name: "a", docs: [1] },
    },
  );
  // An omitted title is the name of the operation.
  const selected = await runCodeProgram(
    'const a = await erp.call("a", {}); erp.panel(a); return 1;',
    [],
    named,
  );
  assertEquals(
    "panels" in selected && selected.panels.map((panel) => panel.title),
    ["a"],
  );
  // Without a return, a program that selected panels still succeeds.
  const silent = await runCodeProgram(
    'const a = await erp.call("a", {}); erp.panel(a);',
    [],
    named,
  );
  assertEquals("panels" in silent && silent.value, null);
  // A route names its two panels as they are at the end: renaming one after
  // the route was declared renames it there too.
  const renamed = await runCodeProgram(
    `const a = await erp.call("a", {});
     const b = await erp.call("b", {});
     erp.panel(a, "Old"); erp.panel(b, "B");
     erp.sync({ from: a, event: "select", to: b, action: "filter" });
     erp.panel(a, "New");
     return 1;`,
    [],
    named,
  );
  assert("panels" in renamed);
  assertEquals(renamed.panels.map((panel) => panel.title), ["New", "B"]);
  assertEquals(
    renamed.sync.map((route) => [route.from.title, route.to.title]),
    [["New", "B"]],
  );
  assert(renamed.sync[0].from === renamed.panels[0]);
});

Deno.test("a value erp.panel or erp.sync cannot take as JSON is refused where it is written, like any call", async () => {
  // Such a value never leaves the program: the refusal is thrown at the call,
  // where the program can catch it, and nothing is selected.
  for (
    const use of [
      "erp.panel(a, 10n)",
      'erp.sync({ from: a, event: "e", to: a, action: 10n })',
    ]
  ) {
    assertEquals(
      await runCodeProgram(
        `const a = await erp.call("a", {});
         try { ${use}; return "accepted"; } catch (e) { return e.code; }`,
        [],
        named,
      ),
      { value: "ARGUMENT_INVALID" },
    );
  }
});

Deno.test("a wrong erp.panel ends the program with PANEL_INVALID, whatever it catches", async () => {
  const refused = async (use: string, text: string) => {
    const sent: string[] = [];
    const error = await assertRejects(
      () =>
        runCodeProgram(
          `const a = await erp.call("a", {});
           try { ${use}; } catch { return "caught"; }
           await erp.call("after", {});
           return "done";`,
          [],
          (name) => {
            sent.push(name);
            return named(name);
          },
        ),
      CodeModeError,
    );
    assertEquals(error.code, "PANEL_INVALID", use);
    assert(error.message.includes(text), `${use}: ${error.message}`);
    // The program ended there: the call written after it was never sent.
    assertEquals(sent, ["a"], use);
  };
  const original = "Select an original result from this ERP execution";
  await refused("erp.panel({ ...a })", original);
  await refused("erp.panel(a.docs)", original);
  await refused("erp.panel(5)", original);
  await refused("erp.panel({ nested: a })", original);
  await refused("erp.panel(a, 7)", "Supply a text panel title");
  // A title that is given must be text: null and undefined are not "no title".
  await refused("erp.panel(a, null)", "Supply a text panel title");
  await refused("erp.panel(a, undefined)", "Supply a text panel title");
  await refused(
    'erp.panel(a, " ")',
    "Supply a panel title of 1 to 120 characters",
  );
  await refused(
    'erp.panel(a, "x".repeat(121))',
    "Supply a panel title of 1 to 120 characters",
  );
  await refused(
    'erp.panel(a, "t", "extra")',
    "Use erp.panel(originalResult, optionalTitle)",
  );
});

Deno.test("a wrong erp.sync ends the program with SYNC_INVALID", async () => {
  const refused = async (use: string, text: string) => {
    const error = await assertRejects(
      () =>
        runCodeProgram(
          `const a = await erp.call("a", {});
           const b = await erp.call("b", {});
           const c = await erp.call("c", {});
           erp.panel(a); erp.panel(b);
           ${use};
           return "done";`,
          [],
          named,
        ),
      CodeModeError,
    );
    assertEquals(error.code, "SYNC_INVALID", use);
    assert(error.message.includes(text), `${use}: ${error.message}`);
  };
  const usage = "Use erp.sync({from, event, to, action})";
  const selectFirst =
    "Select two distinct original results with erp.panel before calling erp.sync";
  await refused(
    'erp.sync({ from: a, event: "e", to: c, action: "x" })',
    selectFirst,
  );
  await refused(
    'erp.sync({ from: a, event: "e", to: a, action: "x" })',
    selectFirst,
  );
  await refused(
    'erp.sync({ from: { ...a }, event: "e", to: b, action: "x" })',
    selectFirst,
  );
  await refused(
    'erp.sync({ from: a, event: 1, to: b, action: "x" })',
    "Supply an event and action as strings",
  );
  await refused(
    'erp.sync({ from: a, event: "", to: b, action: "x" })',
    "Supply event and action names of 1 to 120 characters",
  );
  await refused(
    'erp.sync({ from: a, event: "e", to: b, action: "x".repeat(121) })',
    "Supply event and action names of 1 to 120 characters",
  );
  await refused('erp.sync({ from: a, event: "e", to: b })', usage);
  await refused(
    'erp.sync({ from: a, event: "e", to: b, action: "x", more: 1 })',
    usage,
  );
  await refused(
    'erp.sync({ from: a, event: "e", to: b, action: "x" }, 1)',
    usage,
  );
  await refused("erp.sync(a)", usage);
  // 12 results give 132 ordered pairs: one more distinct route is too many.
  await refused(
    'for (let i = 0; i < 133; i++) erp.sync({ from: a, event: "e" + i, to: b, action: "x" })',
    "Too many ERP synchronization routes",
  );
});

Deno.test("erp.callWithInput sends the host-held input, a fresh copy each time, and never shows it to the program", async () => {
  const seen: Record<string, unknown>[] = [];
  const input = { file: "x".repeat(3 * 1024 * 1024), tags: ["a"] };
  assertEquals(
    await runCodeProgram(
      `const first = await erp.callWithInput("upload");
       const second = await erp.callWithInput("upload");
       return [first.size, second.tags];`,
      [],
      (_name, args) => {
        seen.push(args);
        const tags = [...(args.tags as string[])];
        // A host that changes its arguments must not change the next call's.
        (args.tags as string[]).push("changed by the host");
        return Promise.resolve({
          data: { size: (args.file as string).length, tags },
        });
      },
      new Set(["upload"]),
      input,
    ),
    { value: [3 * 1024 * 1024, ["a"]] },
  );
  assertEquals(seen.length, 2);
  assert(seen[0] !== input && seen[1] !== seen[0]);
  assertEquals(input.tags, ["a"]);
});

Deno.test("an ERP failure without a code keeps its text, under OPERATION_FAILED", async () => {
  const failing = () =>
    Promise.reject(new Error("Frappe says: insufficient stock"));
  assertEquals(
    await runCodeProgram(
      'try { await erp.call("submit", {}); } catch (e) { return [e.code, e.message.includes("insufficient stock")]; }',
      [],
      failing,
    ),
    { value: ["OPERATION_FAILED", true] },
  );
  await assertRejects(
    () => runCodeProgram('return await erp.call("submit", {})', [], failing),
    CodeModeError,
    "[execute] OPERATION_FAILED: Frappe says: insufficient stock. Recovery:",
  );
  // A write that failed without a code may still have been applied: its
  // recovery never says to try again.
  const [code, recovery] = (await runCodeProgram(
    'try { await erp.call("submit", {}); } catch (e) { return [e.code, e.recovery]; }',
    [],
    () => Promise.reject(new Error("POST failed: timeout (HTTP 504)")),
    new Set(["submit"]),
  ) as { value: string[] }).value;
  assertEquals(code, "OPERATION_FAILED");
  assert(recovery.includes("Read the record in ERPNext"), recovery);
  assert(!/retry/i.test(recovery), recovery);
  const readRecovery = (await runCodeProgram(
    'try { await erp.call("list", {}); } catch (e) { return e.recovery; }',
    [],
    failing,
  ) as { value: string }).value;
  assert(readRecovery.includes("retry once"), readRecovery);
  // A coded failure whose code the sandbox keeps for itself is reported the
  // same way, with its own code in the detail and one recovery: the tool's
  // for a read, the cautious one for a write that may have been applied.
  const reserved =
    "[erpnext_x] RESOURCE_LIMIT: the ERP is out of something. Recovery: Wait.";
  const caught =
    'try { await erp.call("x", {}); } catch (e) { return [e.code, e.message, e.recovery]; }';
  for (
    const [mutations, recovery] of [
      [new Set<string>(), "Wait."],
      [
        new Set(["x"]),
        "Read the record in ERPNext before trying again: this change may have been applied",
      ],
    ] as const
  ) {
    const [code, message, shown] = (await runCodeProgram(
      caught,
      [],
      () => Promise.reject(new Error(reserved)),
      mutations,
    ) as { value: string[] }).value;
    assertEquals(code, "OPERATION_FAILED");
    assertEquals(
      message,
      `[execute] OPERATION_FAILED: RESOURCE_LIMIT: the ERP is out of something. Recovery: ${
        recovery.replace(/\.$/, "")
      }.`,
    );
    assertEquals(shown, recovery);
  }
});

Deno.test("a write refused before it reached ERPNext is not said to have been applied", async () => {
  // The dispatcher marks a failure that sent no request: nothing changed, so
  // the program is told what it is told for a read.
  const refused = new Error(
    "Frappe API error 404 on GET /api/resource/Task/MISSING",
  );
  markNotSent(refused);
  const [code, recovery] = (await runCodeProgram(
    'try { await erp.call("submit", {}); } catch (e) { return [e.code, e.recovery]; }',
    [],
    () => Promise.reject(refused),
    new Set(["submit"]),
  ) as { value: string[] }).value;
  assertEquals([code, recovery], [
    "OPERATION_FAILED",
    "Check the arguments, then retry once",
  ]);
});

Deno.test("a copy of an ERP error is the program's own error; the error itself keeps its code", async () => {
  const coded =
    "[erpnext_doc_list] INVALID_FILTER: filters[0] is malformed. Recovery: Send [field, operator, value].";
  const failing = () => Promise.reject(new Error(coded));
  const copied = await assertRejects(
    () =>
      runCodeProgram(
        'try { await erp.call("list", {}); } catch (e) { throw new Error(e.message); }',
        [],
        failing,
      ),
    CodeModeError,
  );
  assertEquals(copied.code, "GUEST_ERROR");
  await assertRejects(
    () =>
      runCodeProgram(
        'try { await erp.call("list", {}); } catch (e) { throw e; }',
        [],
        failing,
      ),
    Error,
    coded,
  );
});

Deno.test("a read that returns too much can be caught; params that are too large are refused before the program runs", async () => {
  assertEquals(
    await runCodeProgram(
      'try { await erp.call("list", {}); } catch (e) { return e.code; }',
      [],
      () => Promise.resolve({ data: "x".repeat(1024 * 1024) }),
    ),
    { value: "RECEIPT_TOO_LARGE" },
  );
  let invoked = false;
  const error = await assertRejects(
    () =>
      runCodeProgram(
        'return await erp.call("list", {})',
        [],
        () => {
          invoked = true;
          return named("list");
        },
        new Set(),
        undefined,
        { blob: "x".repeat(1024 * 1024) },
      ),
    CodeModeError,
  );
  assertEquals(error.code, "PARAMS_INVALID");
  assertEquals(invoked, false);
  // The message says "a JSON object": nothing else is one.
  for (const params of [null, [], "text", 7]) {
    const refused = await assertRejects(
      () =>
        runCodeProgram(
          "return erp.params;",
          [],
          read,
          new Set(),
          undefined,
          params as unknown as Record<string, unknown>,
        ),
      CodeModeError,
    );
    assertEquals(refused.code, "PARAMS_INVALID");
  }
});

Deno.test("a suspension from the host ends the program at once, past its handlers, with that very object", async () => {
  const sent: string[] = [];
  const suspension = new SuspendCodeMode("approval needed");
  const thrown = await assertRejects(() =>
    runCodeProgram(
      `try { await Promise.all([erp.call("update", {}), erp.call("list", {})]); }
       catch { return await erp.call("list", {}); }
       finally { await erp.call("after", {}); }`,
      [],
      (name) => {
        sent.push(name);
        if (name === "update") throw suspension;
        return named(name);
      },
      new Set(["update"]),
    )
  );
  assert(thrown === suspension);
  assertEquals(sent, ["update"]);
});

Deno.test("the wall limit cuts a read that hangs, and never a write", async () => {
  // The sandbox arms one 60 s timer per run. Fire it by hand instead of waiting.
  type Timer = ReturnType<typeof setTimeout>;
  const armed = new Map<Timer, () => void>();
  const arm = globalThis.setTimeout, disarm = globalThis.clearTimeout;
  globalThis.setTimeout = ((handler: () => void, ms?: number) => {
    const id = arm(handler, ms);
    if (ms === 60_000) armed.set(id, handler);
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: Timer) => {
    if (id !== undefined) armed.delete(id);
    disarm(id);
  }) as typeof clearTimeout;
  const wallTimePasses = () => {
    for (const [id, fire] of [...armed]) {
      armed.delete(id);
      disarm(id);
      fire();
    }
  };
  try {
    for (const [name, cut] of [["read", true], ["submit", false]] as const) {
      let answer!: (receipt: { data: unknown }) => void;
      let reached!: () => void;
      const inErp = new Promise<void>((resolve) => reached = resolve);
      const running = runCodeProgram(
        `return (await erp.call("${name}", {})).name`,
        [],
        () => {
          reached();
          return new Promise<{ data: unknown }>((resolve) => answer = resolve);
        },
        new Set(["submit"]),
      );
      running.catch(() => {});
      await inErp;
      wallTimePasses();
      answer({ data: { name } });
      if (cut) {
        const error = await assertRejects(() => running, CodeModeError);
        assertEquals([error.code, error.context.limit], ["TIME_LIMIT", "wall"]);
      } else {
        // An approved write is awaited to its end, however long ERPNext takes.
        assertEquals(await running, { value: name });
      }
    }
  } finally {
    globalThis.setTimeout = arm;
    globalThis.clearTimeout = disarm;
  }
});

Deno.test("a program that computes for a long time does not hold the server", async () => {
  let ticks = 0;
  const ticking = setInterval(() => ticks++, 10);
  try {
    assertEquals(
      await runCodeProgram(
        "const end = Date.now() + 400; let n = 0; while (Date.now() < end) n++; return n > 0;",
        [],
        named,
      ),
      { value: true },
    );
  } finally {
    clearInterval(ticking);
  }
  // On the server's own thread the timer would not have fired once.
  assert(ticks >= 10, `the server's timer fired ${ticks} times`);
});

Deno.test("erp.panel and erp.sync have their own generous budget", async () => {
  const error = await assertRejects(
    () =>
      runCodeProgram(
        'const a = await erp.call("a", {}); for (let i = 0; i < 257; i++) erp.panel(a); return 1;',
        [],
        named,
      ),
    CodeModeError,
  );
  assertEquals(error.code, "OPERATION_LIMIT");
  assert(
    error.message.includes("at most 256 board calls (panel and sync)"),
    error.message,
  );
});
