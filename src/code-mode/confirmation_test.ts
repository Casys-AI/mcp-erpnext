import { assert, assertEquals, assertRejects } from "@std/assert";
import type { ToolHandlerContext } from "@mcpview/server";
import {
  markNotSent,
  type Operation,
  WriteConfirmations,
} from "./confirmation.ts";
import { CodeModeError } from "./errors.ts";
import { runCodeProgram, SuspendCodeMode } from "./sandbox.ts";
import { parseToolInputError } from "../tools/errors.ts";

const source = { name: "execute", args: { code: "fixture program" } };
const operation = (n: number): Operation => ({
  name: "change",
  args: { amount: n },
});
const http = (subject: string, form = false): ToolHandlerContext => ({
  toolName: "execute",
  request: new Request("https://local/mcp"),
  authInfo: { subject, scopes: [] },
  clientCapabilities: form ? { elicitation: { form: {} } } : {
    extensions: {
      "io.modelcontextprotocol/ui": {
        mimeTypes: ["text/html;profile=mcp-app"],
      },
    },
  },
});
function appTicket(value: unknown): string {
  const r = value as {
    _meta: Record<string, { ticket: string }>;
    content: unknown;
  };
  const id = r._meta["io.casys/erpnext-write-confirmation"].ticket;
  assert(!JSON.stringify(r.content).includes(id));
  return id;
}
function formId(value: unknown): string {
  const r = value as {
    resultType: string;
    inputRequests: Record<string, unknown>;
  };
  assertEquals(r.resultType, "input_required");
  return Object.keys(r.inputRequests)[0];
}
const yes = { action: "accept", content: { confirm: true } };

Deno.test("Apps approves each concrete operation once across concurrent retries and two writes", async () => {
  const flow = new WriteConfirmations();
  const writes: number[] = [];
  const alice = http("alice");
  const run = (_entry: Operation, ctx: ToolHandlerContext) =>
    flow.run(ctx, source, true, async (write) => {
      const one = await write(operation(1), async () => {
        writes.push(1);
        return { amount: 1 };
      });
      assertEquals(one, { amount: 1 });
      const two = await write(operation(2), async () => {
        writes.push(2);
        return { amount: 2 };
      });
      return two;
    });
  const id = appTicket(await run(source, alice));
  assertEquals(writes, []);
  const decide = (ticket: string, ctx: ToolHandlerContext) =>
    flow.confirmInApp({ ticket, decision: "approve" }, ctx, run);
  await assertRejects(() => decide(id, http("bob")), Error, "unavailable");
  const duplicate = await Promise.allSettled([
    decide(id, alice),
    decide(id, alice),
  ]);
  const good = duplicate.filter((p) => p.status === "fulfilled");
  assertEquals(good.length, 1);
  assertEquals(writes, [1]);
  const next = appTicket(good[0].value);
  assertEquals(await decide(next, alice), { amount: 2 });
  assertEquals(writes, [1, 2]);
  await assertRejects(() => decide(next, alice), Error, "already used");
});

Deno.test("form approval requires a signed matching retry and stable resolved arguments", async () => {
  const flow = new WriteConfirmations();
  const alice = http("alice", true);
  let amount = 10;
  let count = 0;
  const run = (ctx: ToolHandlerContext) =>
    flow.run(
      ctx,
      source,
      false,
      (write) => write(operation(amount), async () => ++count),
    );
  const id = formId(await run(alice));
  await assertRejects(
    () => run({ ...alice, inputResponses: { [id]: yes } }),
    Error,
    "signed",
  );
  await assertRejects(
    () =>
      run({
        ...http("bob", true),
        retryVerified: true,
        inputResponses: { [id]: yes },
      }),
    Error,
    "unavailable",
  );
  amount = 20;
  await assertRejects(
    () => run({ ...alice, retryVerified: true, inputResponses: { [id]: yes } }),
    Error,
    "arguments changed",
  );
  assertEquals(count, 0);
  const next = formId(await run(alice));
  assertEquals(
    await run({
      ...alice,
      retryVerified: true,
      inputResponses: { [next]: yes },
    }),
    1,
  );
  await assertRejects(
    () =>
      run({ ...alice, retryVerified: true, inputResponses: { [next]: yes } }),
    Error,
    "already used",
  );
  assertEquals(count, 1);
});

Deno.test("expired, declined and unauthenticated approvals cannot call ERP", async () => {
  let now = 0;
  const flow = new WriteConfirmations(() => now);
  const alice = http("alice");
  const run = (_entry: Operation, ctx: ToolHandlerContext) =>
    flow.run(ctx, source, true, (write) =>
      write(operation(1), async () => {
        throw new Error("unexpected ERP call");
      }));
  let id = appTicket(await run(source, alice));
  await assertRejects(
    () => flow.confirmInApp({ ticket: id, decision: "cancel" }, alice, run),
    Error,
    "cancelled",
  );
  await assertRejects(
    () => flow.confirmInApp({ ticket: id, decision: "approve" }, alice, run),
    Error,
    "already used",
  );
  id = appTicket(await run(source, alice));
  now += 300_001;
  await assertRejects(
    () => flow.confirmInApp({ ticket: id, decision: "approve" }, alice, run),
    Error,
    "expired",
  );
  await assertRejects(
    () => run(source, { ...alice, authInfo: undefined }),
    Error,
    "authenticated principal",
  );
});

Deno.test("the native upload callback can confirm a maximum-size file inside a dual-capability app", async () => {
  const flow = new WriteConfirmations();
  const ctx = http("alice");
  const both = {
    ...ctx,
    clientCapabilities: {
      ...ctx.clientCapabilities,
      elicitation: { form: {} },
    },
  };
  const size = 10 * 1024 * 1024;
  const content = btoa("A".repeat(size));
  const args = {
    file_name: "sample.bin",
    content_base64: content,
    attached_to_doctype: "Task",
    attached_to_name: "TEST",
    is_private: true,
  };
  const upload = { name: "erpnext_file_upload", args };
  let count = 0;
  const run = (entry: Operation, current: ToolHandlerContext) =>
    flow.run(current, entry, true, (write) =>
      write(entry, async () => {
        assertEquals(entry.args.content_base64, content);
        count++;
        return "uploaded";
      }));
  const pending = await run(upload, both);
  assertEquals(count, 0);
  const id = appTicket(pending);
  const display = JSON.stringify(pending);
  assert(display.length < 1000);
  assert(
    display.includes('"bytes":10485760') && display.includes('"sha256":') &&
      display.includes("TEST"),
  );
  assertEquals(
    await flow.confirmInApp({ ticket: id, decision: "approve" }, both, run),
    "uploaded",
  );
  assertEquals(count, 1);
});

Deno.test("a declined write tells the agent which approved writes already reached ERPNext", async () => {
  const no = { action: "decline" };
  const named = (name: string): Operation => ({
    name,
    args: { doc: "SINV-1" },
  });

  // Form rail: the first write is approved and applied, the second is declined.
  const form = new WriteConfirmations();
  const alice = http("alice", true);
  const writes: string[] = [];
  const program = (ctx: ToolHandlerContext) =>
    form.run(ctx, source, false, async (write) => {
      await write(named("erpnext_doc_create"), async () => {
        writes.push("create");
        return { name: "SINV-1" };
      });
      return await write(named("erpnext_doc_submit"), async () => {
        writes.push("submit");
        return { docstatus: 1 };
      });
    });
  const first = formId(await program(alice));
  const second = formId(
    await program({
      ...alice,
      retryVerified: true,
      inputResponses: { [first]: yes },
    }),
  );
  assertEquals(writes, ["create"]);
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [second]: no },
      }),
    CodeModeError,
  );
  assertEquals(error.code, "CHANGE_CANCELLED");
  assertEquals(error.context, {
    declined: "erpnext_doc_submit",
    sent: ["erpnext_doc_create (SINV-1)"],
    failed: [],
    rejected: [],
  });
  assertEquals(parseToolInputError(error.message)?.code, "CHANGE_CANCELLED");
  assert(
    error.message.includes(
      "Already sent to ERPNext in this program: erpnext_doc_create (SINV-1)",
    ),
  );
  assertEquals(writes, ["create"]);

  // Apps rail, nothing approved yet: the agent learns that nothing changed.
  const app = new WriteConfirmations();
  const bob = http("bob");
  const once = (_entry: Operation, ctx: ToolHandlerContext) =>
    app.run(
      ctx,
      source,
      true,
      (write) =>
        write(named("erpnext_doc_cancel"), async () => {
          throw new Error("unexpected ERP call");
        }),
    );
  const ticket = appTicket(await once(source, bob));
  const declined = await assertRejects(
    () => app.confirmInApp({ ticket, decision: "cancel" }, bob, once),
    CodeModeError,
  );
  assertEquals(declined.context, {
    declined: "erpnext_doc_cancel",
    sent: [],
    failed: [],
    rejected: [],
  });
  assert(declined.message.includes("No ERPNext change was made"));
});

Deno.test("a write that failed after reaching ERPNext is never reported as no change", async () => {
  const flow = new WriteConfirmations();
  const alice = http("alice", true);
  const named = (name: string): Operation => ({
    name,
    args: { doc: "TASK-1" },
  });
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      try {
        await write(named("erpnext_task_create"), async () => {
          throw new Error("assignment failed after the task was created");
        });
      } catch (error) {
        // In the sandbox a suspension bypasses guest catch handlers.
        if (error instanceof SuspendCodeMode) throw error;
        // The program carries on after the ERP failure, as guest code may.
      }
      return await write(named("erpnext_task_assign"), async () => ({}));
    });
  const first = formId(await program(alice));
  const second = formId(
    await program({
      ...alice,
      retryVerified: true,
      inputResponses: { [first]: yes },
    }),
  );
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [second]: { action: "decline" } },
      }),
    CodeModeError,
  );
  assertEquals(error.context, {
    declined: "erpnext_task_assign",
    sent: [],
    failed: ["erpnext_task_create"],
    rejected: [],
  });
  assert(
    error.message.includes(
      "Sent but failed, possibly in part: erpnext_task_create",
    ),
  );
  assert(!error.message.includes("No ERPNext change"));
});

Deno.test("a program that fails after an approved write tells the agent not to rerun it", async () => {
  const flow = new WriteConfirmations();
  const alice = http("alice", true);
  let creates = 0;
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      await write(
        { name: "erpnext_doc_submit", args: { doc: "SINV-1" } },
        async () => {
          creates++;
          return { docstatus: 1 };
        },
      );
      // A replayed read now sees the submitted record and rejects it.
      throw new Error(
        "[erpnext_doc_get] INVALID_INPUT: SINV-1 is not a draft. Recovery: Pick a draft.",
      );
    });
  const id = formId(await program(alice));
  const error = await assertRejects(
    () =>
      program({ ...alice, retryVerified: true, inputResponses: { [id]: yes } }),
    Error,
  );
  const parsed = parseToolInputError(error.message);
  assertEquals(parsed?.code, "WRITE_APPLIED_THEN_FAILED");
  assert(parsed?.message.includes("erpnext_doc_submit"));
  assert(parsed?.message.includes("INVALID_INPUT: SINV-1 is not a draft"));
  assert(!parsed?.message.includes("Pick a draft"));
  assertEquals(creates, 1);
});

/** Drive a form-rail program through each approval, returning the last answer. */
async function approveAll(
  _flow: WriteConfirmations,
  program: (ctx: ToolHandlerContext) => Promise<unknown>,
  approvals: number,
) {
  const alice = http("alice", true);
  let answer = await program(alice);
  for (let i = 0; i < approvals; i++) {
    answer = await program({
      ...alice,
      retryVerified: true,
      inputResponses: { [formId(answer)]: yes },
    });
  }
  return answer;
}

Deno.test("a replay that drifts after a committed write reports it and the write that was never sent", async () => {
  const flow = new WriteConfirmations();
  let description = "before";
  const sent: string[] = [];
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      // Reads the record, then appends to it: the replay sees the append.
      await write(
        { name: "erpnext_doc_update", args: { text: `${description}+x` } },
        async () => {
          sent.push("update");
          description += "+x";
          return { data: { doctype: "Task", name: "TASK-1" } };
        },
      );
      return await write(
        { name: "erpnext_doc_create", args: { doctype: "ToDo" } },
        async () => {
          sent.push("create");
          return {};
        },
      );
    });
  const first = formId(await program(http("alice", true)));
  const second = formId(
    await program({
      ...http("alice", true),
      retryVerified: true,
      inputResponses: { [first]: yes },
    }),
  );
  const error = await assertRejects(
    () =>
      program({
        ...http("alice", true),
        retryVerified: true,
        inputResponses: { [second]: yes },
      }),
    SuspendCodeMode,
  );
  const parsed = parseToolInputError(error.message);
  assertEquals(parsed?.code, "WRITE_APPLIED_THEN_FAILED");
  assert(
    parsed?.message.includes(
      "ERPNext already received erpnext_doc_update (Task TASK-1)",
    ),
  );
  assert(
    parsed?.message.includes("erpnext_doc_create was approved but never sent"),
  );
  assert(parsed?.recovery.includes("do not repeat"));
  assert(!error.message.includes("Restart to confirm"));
  assertEquals(sent, ["update"]);
});

Deno.test("a terminal error reports every approved write with its record, not only the last", async () => {
  const flow = new WriteConfirmations();
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      await write(
        { name: "erpnext_doc_create", args: { doctype: "ToDo" } },
        async () => ({ data: { doctype: "ToDo", name: "TODO-1" } }),
      );
      try {
        await write(
          { name: "erpnext_task_create", args: { project: "P" } },
          async () => {
            throw new Error("assignment failed after the task was created");
          },
        );
      } catch (error) {
        if (error instanceof SuspendCodeMode) throw error;
      }
      await write(
        { name: "erpnext_doc_update", args: { name: "TODO-1" } },
        async () => ({ data: { doctype: "ToDo", name: "TODO-1" } }),
      );
      throw new Error("summary could not be built");
    });
  const error = await assertRejects(
    async () => await approveAll(flow, program, 3),
    SuspendCodeMode,
  );
  const message = parseToolInputError(error.message)?.message ?? "";
  assert(message.includes("erpnext_doc_create (ToDo TODO-1)"));
  assert(message.includes("erpnext_doc_update (ToDo TODO-1)"));
  assert(
    message.includes(
      "erpnext_task_create failed after being sent and may have applied in part",
    ),
  );
  assert(message.includes("summary could not be built"));
});

Deno.test("a write rejected before any request is not reported as sent", async () => {
  const flow = new WriteConfirmations();
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      try {
        await write(
          { name: "erpnext_task_create", args: { project: "P", subject: "" } },
          async () => {
            const error = new Error(
              "[erpnext_task_create] 'subject' is required",
            );
            markNotSent(error);
            throw error;
          },
        );
      } catch (error) {
        if (error instanceof SuspendCodeMode) throw error;
      }
      return await write(named("erpnext_doc_cancel"), async () => ({}));
    });
  const named = (name: string): Operation => ({ name, args: { doc: "X" } });
  const alice = http("alice", true);
  const first = formId(await program(alice));
  const second = formId(
    await program({
      ...alice,
      retryVerified: true,
      inputResponses: { [first]: yes },
    }),
  );
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [second]: { action: "decline" } },
      }),
    CodeModeError,
  );
  assertEquals(error.context, {
    declined: "erpnext_doc_cancel",
    sent: [],
    failed: [],
    rejected: ["erpnext_task_create"],
  });
  assert(!error.message.includes("Sent but failed"));
  assert(error.message.includes("Rejected before reaching ERPNext"));
  assert(error.message.includes("No ERPNext change was made"));
});

const todo = (n: number): Operation => ({
  name: "erpnext_doc_create",
  args: { doctype: "ToDo", n },
});
const created = (name: string) => async () => ({
  data: { doctype: "ToDo", name },
});

Deno.test("a receipt too large for the sandbox still names every committed write and its record", async () => {
  const flow = new WriteConfirmations();
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, (write) =>
      runCodeProgram(
        `await erp.call("erpnext_doc_create", { n: 1 });
         return await erp.call("erpnext_doc_create", { n: 2 });`,
        [],
        async (name, args) => {
          const data = await write(
            { name, args },
            async () =>
              args.n === 1 ? { data: { doctype: "ToDo", name: "TODO-1" } } : {
                data: {
                  doctype: "ToDo",
                  name: "TODO-2",
                  blob: "x".repeat(1024 * 1024 + 1),
                },
              },
          );
          return data as { data: unknown };
        },
        new Set(["erpnext_doc_create"]),
      ));
  const error = await assertRejects(
    async () => await approveAll(flow, program, 2),
    SuspendCodeMode,
  );
  const parsed = parseToolInputError(error.message);
  assertEquals(parsed?.code, "WRITE_APPLIED_THEN_FAILED");
  assert(parsed?.message.includes("erpnext_doc_create (ToDo TODO-1)"));
  assert(parsed?.message.includes("erpnext_doc_create (ToDo TODO-2)"));
  assert(parsed?.recovery.includes("do not repeat"));
});

Deno.test("a receipt too large to keep is journaled and reported with its record", async () => {
  const flow = new WriteConfirmations();
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      await write(todo(1), created("TODO-1"));
      return await write(todo(2), async () => ({
        data: {
          doctype: "ToDo",
          name: "TODO-2",
          blob: "x".repeat(17 * 1024 * 1024),
        },
      }));
    });
  const error = await assertRejects(
    async () => await approveAll(flow, program, 2),
    SuspendCodeMode,
  );
  const message = parseToolInputError(error.message)?.message ?? "";
  assert(message.includes("erpnext_doc_create (ToDo TODO-1)"));
  assert(message.includes("erpnext_doc_create (ToDo TODO-2)"));
  assert(message.includes("too large to keep"));
});

Deno.test("capacity reached after a committed write never advises retrying the program", async () => {
  const flow = new WriteConfirmations();
  let filled = false;
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      await write(todo(1), created("TODO-1"));
      if (!filled) {
        filled = true;
        // Other principals take every pending slot after the first commit.
        for (let i = 0; i < 128; i++) {
          await flow.run(
            http(`user-${i}`, true),
            source,
            false,
            (other) => other(todo(1), created("X")),
          );
        }
      }
      return await write(todo(2), created("TODO-2"));
    });
  const alice = http("alice", true);
  const first = formId(await program(alice));
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [first]: yes },
      }),
    SuspendCodeMode,
  );
  const parsed = parseToolInputError(error.message);
  assertEquals(parsed?.code, "WRITE_APPLIED_THEN_FAILED");
  assert(parsed?.message.includes("erpnext_doc_create (ToDo TODO-1)"));
  assert(
    parsed?.message.includes("erpnext_doc_create was requested but never sent"),
  );
  assert(!error.message.includes("Retry after"), error.message);
  assert(parsed?.recovery.includes("do not repeat"));
});

Deno.test("an early replay failure after earlier writes also reports the newly approved write as unsent", async () => {
  const flow = new WriteConfirmations();
  let reads = 0;
  const sent: string[] = [];
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      // A dependency read that fails on the third run of the program.
      if (++reads === 3) throw new Error("404 dependency is gone");
      await write(todo(1), async () => {
        sent.push("create");
        return { data: { doctype: "ToDo", name: "TODO-1" } };
      });
      return await write(todo(2), async () => {
        sent.push("update");
        return {};
      });
    });
  const alice = http("alice", true);
  const first = formId(await program(alice));
  const second = formId(
    await program({
      ...alice,
      retryVerified: true,
      inputResponses: { [first]: yes },
    }),
  );
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [second]: yes },
      }),
    SuspendCodeMode,
  );
  const parsed = parseToolInputError(error.message);
  assertEquals(parsed?.code, "WRITE_APPLIED_THEN_FAILED");
  assert(parsed?.message.includes("erpnext_doc_create (ToDo TODO-1)"));
  assert(
    parsed?.message.includes("erpnext_doc_create was approved but never sent"),
  );
  assertEquals(sent, ["create"]);
});

Deno.test("a replay that fails before the first approved write says that it was never sent", async () => {
  const flow = new WriteConfirmations();
  let read = 0;
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      if (++read > 1) throw new Error("404 dependency is gone");
      return await write(todo(1), created("TODO-1"));
    });
  const alice = http("alice", true);
  const first = formId(await program(alice));
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [first]: yes },
      }),
    SuspendCodeMode,
  );
  const parsed = parseToolInputError(error.message);
  assert(
    parsed?.message.includes("erpnext_doc_create was approved but never sent"),
  );
  assert(parsed?.message.includes("404 dependency is gone"));
  assert(parsed?.message.includes("No write reached ERPNext"));
});

Deno.test("a coded failure before the first approved write keeps its code", async () => {
  const flow = new WriteConfirmations();
  let read = 0;
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      if (++read > 1) {
        throw new Error(
          "[execute] PROGRAM_TIMEOUT: The program ran out of time. Recovery: Split it.",
        );
      }
      return await write(todo(1), created("TODO-1"));
    });
  const alice = http("alice", true);
  const first = formId(await program(alice));
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [first]: yes },
      }),
    SuspendCodeMode,
  );
  const parsed = parseToolInputError(error.message);
  assertEquals(parsed?.code, "PROGRAM_TIMEOUT");
  assert(
    parsed?.message.includes("erpnext_doc_create was approved but never sent"),
  );
  assertEquals(parsed?.recovery, "Split it.");
});

Deno.test("a follow-up prompt carries the journal status of every earlier write", async () => {
  const flow = new WriteConfirmations();
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, true, async (write) => {
      try {
        await write(
          { name: "erpnext_task_create", args: { subject: "" } },
          async () => {
            const error = new Error(
              "[erpnext_task_create] 'subject' is required",
            );
            markNotSent(error);
            throw error;
          },
        );
      } catch (error) {
        if (error instanceof SuspendCodeMode) throw error;
      }
      return await write(todo(2), created("TODO-2"));
    });
  const run = (_entry: Operation, ctx: ToolHandlerContext) => program(ctx);
  const alice = http("alice");
  const first = appTicket(await program(alice));
  const next = await flow.confirmInApp(
    { ticket: first, decision: "approve" },
    alice,
    run,
  ) as {
    _meta: Record<string, { writes: unknown }>;
  };
  assertEquals(next._meta["io.casys/erpnext-write-confirmation"].writes, [
    { operation: "erpnext_task_create", status: "rejected" },
  ]);
});

Deno.test("an expired follow-up approval still reports what the program already committed", async () => {
  let now = 0;
  const flow = new WriteConfirmations(() => now);
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, true, async (write) => {
      await write(todo(1), created("TODO-1"));
      return await write(todo(2), created("TODO-2"));
    });
  const run = (_entry: Operation, ctx: ToolHandlerContext) => program(ctx);
  const alice = http("alice");
  const first = appTicket(await program(alice));
  const second = appTicket(
    await flow.confirmInApp({ ticket: first, decision: "approve" }, alice, run),
  );
  now += 300_001;
  const error = await assertRejects(
    () =>
      flow.confirmInApp({ ticket: second, decision: "approve" }, alice, run),
    Error,
  );
  const parsed = parseToolInputError(error.message);
  assertEquals(parsed?.code, "WRITE_APPLIED_THEN_FAILED");
  assert(parsed?.message.includes("erpnext_doc_create (ToDo TODO-1)"));
  assert(parsed?.message.includes("never sent"));
  // The summary is not an executable grant, owner-scoped and single-use.
  await assertRejects(
    () =>
      flow.confirmInApp({ ticket: second, decision: "approve" }, alice, run),
    Error,
    "unavailable",
  );
  const third = appTicket(await program(alice));
  now += 300_001;
  await assertRejects(
    () =>
      flow.confirmInApp(
        { ticket: third, decision: "approve" },
        http("bob"),
        run,
      ),
    Error,
    "unavailable",
  );
});

Deno.test("a flat receipt names its record in the cancellation", async () => {
  const flow = new WriteConfirmations();
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      await write(
        {
          name: "erpnext_doc_delete",
          args: { doctype: "ToDo", name: "TODO-DELETED" },
        },
        async () => ({
          content: [{ type: "text", text: "deleted" }],
          structuredContent: { doctype: "ToDo", name: "TODO-DELETED" },
        }),
      );
      return await write(todo(2), created("TODO-2"));
    });
  const alice = http("alice", true);
  const first = formId(await program(alice));
  const second = formId(
    await program({
      ...alice,
      retryVerified: true,
      inputResponses: { [first]: yes },
    }),
  );
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [second]: { action: "decline" } },
      }),
    CodeModeError,
  );
  assertEquals(error.context.sent, ["erpnext_doc_delete (ToDo TODO-DELETED)"]);
});

Deno.test("a resolved ok:false that sent no request is reported as rejected, not applied", async () => {
  const flow = new WriteConfirmations();
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      const refused = await write(
        { name: "erpnext_kanban_move_card", args: { card_id: "T-1" } },
        async () => {
          const result = { ok: false, cardId: "T-1", errorMessage: "moved" };
          markNotSent(result);
          return result;
        },
      );
      assertEquals((refused as { ok: boolean }).ok, false);
      return await write(todo(2), created("TODO-2"));
    });
  const alice = http("alice", true);
  const first = formId(await program(alice));
  const second = formId(
    await program({
      ...alice,
      retryVerified: true,
      inputResponses: { [first]: yes },
    }),
  );
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [second]: { action: "decline" } },
      }),
    CodeModeError,
  );
  assertEquals(error.context.sent, []);
  assertEquals(error.context.rejected, ["erpnext_kanban_move_card"]);
  assert(error.message.includes("No ERPNext change was made"));
});

Deno.test("a record ID keeps its exact whitespace in the journal", async () => {
  const flow = new WriteConfirmations();
  const program = (ctx: ToolHandlerContext) =>
    flow.run(ctx, source, false, async (write) => {
      await write(
        { name: "erpnext_doc_update", args: { n: 1 } },
        async () => ({ data: { doctype: "Customer", name: "North  Region" } }),
      );
      return await write(todo(2), created("TODO-2"));
    });
  const alice = http("alice", true);
  const first = formId(await program(alice));
  const second = formId(
    await program({
      ...alice,
      retryVerified: true,
      inputResponses: { [first]: yes },
    }),
  );
  const error = await assertRejects(
    () =>
      program({
        ...alice,
        retryVerified: true,
        inputResponses: { [second]: { action: "decline" } },
      }),
    CodeModeError,
  );
  assertEquals(error.context.sent, [
    'erpnext_doc_update (Customer "North  Region")',
  ]);
});
