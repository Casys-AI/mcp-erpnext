import { assert, assertEquals } from "@std/assert";
import { createPanelContexts } from "@mcpview/compose/code-mode/board";
import {
  createWriteOutcomePublisher,
  interruptedApproval,
  lostDecision,
  writeOutcomeContext,
} from "./write-outcome.ts";

Deno.test("a cancellation confirmed in the app reaches the model with its code and what was sent", () => {
  const message =
    "[execute] CHANGE_CANCELLED: The user cancelled erpnext_doc_submit. Already sent to ERPNext in this program: erpnext_doc_create. Recovery: Check these records in ERPNext and tell the user what changed; do not repeat them, and ask before proposing another change.";
  const context = writeOutcomeContext({
    content: [{ type: "text", text: message }],
    isError: true,
  });
  assertEquals(context.structuredContent.erpnextWriteOutcome, {
    status: "cancelled",
    code: "CHANGE_CANCELLED",
    message,
  });
  assertEquals(
    context.content[0].text,
    `The user cancelled the ERPNext change in the app.\n${message}`,
  );
});

Deno.test("completed and failed confirmations are told apart and bounded", () => {
  const completed = writeOutcomeContext({
    content: [{ type: "text", text: "Sales Invoice SINV-1 submitted." }],
  });
  assertEquals(completed.structuredContent.erpnextWriteOutcome, {
    status: "finished",
    message: "Sales Invoice SINV-1 submitted.",
  });
  assertEquals(
    completed.content[0].text,
    "The user approved the ERPNext change in the app, and the program finished. Its result:\nSales Invoice SINV-1 submitted.",
  );

  const failed = writeOutcomeContext({
    content: [{
      type: "text",
      text:
        "[execute] WRITE_APPLIED_THEN_FAILED: ERPNext completed erpnext_doc_submit, but the program could not finish. Recovery: Check the record.",
    }],
    isError: true,
  });
  assertEquals(failed.structuredContent.erpnextWriteOutcome.status, "failed");
  assert(
    failed.content[0].text.startsWith(
      "An approved ERPNext change may have been applied, but the program did not finish.",
    ),
  );
  assertEquals(
    failed.structuredContent.erpnextWriteOutcome.code,
    "WRITE_APPLIED_THEN_FAILED",
  );

  const long = writeOutcomeContext({
    content: [
      { type: "text", text: "x".repeat(5_000) },
      { type: "image", text: "ignored" },
    ],
  });
  const kept = long.structuredContent.erpnextWriteOutcome.message;
  assertEquals(kept.length, 1_000);
  assert(kept.endsWith("…"));

  const silent = writeOutcomeContext({ content: [], isError: true });
  assertEquals(silent.structuredContent.erpnextWriteOutcome, {
    status: "failed",
    message: "",
  });
  assertEquals(
    silent.content[0].text,
    "The program did not finish after the user's decision in the app.",
  );
});

Deno.test("overlapping confirmations both stay in the model context", async () => {
  const sent: { structuredContent?: Record<string, unknown> }[] = [];
  const contexts = createPanelContexts(
    (value: { structuredContent?: Record<string, unknown> }) => {
      sent.push(value);
      return Promise.resolve({});
    },
  );
  const publish = createWriteOutcomePublisher(contexts.forPanel);
  const delivery = new AbortController();
  // The newer view's cancellation is decided first, then an older approval answers late.
  await publish({
    isError: true,
    content: [{
      type: "text",
      text:
        "[execute] CHANGE_CANCELLED: The user cancelled erpnext_doc_submit. Recovery: Ask first.",
    }],
  }, delivery.signal);
  await publish(
    { content: [{ type: "text", text: "Sales Invoice SINV-1 created." }] },
    delivery.signal,
  );
  const panels = sent.at(-1)?.structuredContent?.panels as {
    context: { erpnextWriteOutcome: { status: string } };
  }[];
  assertEquals(
    panels.map((panel) => panel.context.erpnextWriteOutcome.status),
    ["cancelled", "finished"],
  );
  // The next delivery drops them all.
  delivery.abort();
  await contexts.clear();
  assertEquals(sent.at(-1)?.structuredContent, {});
});

Deno.test("an interrupted approval names every write by its journal status and the one never sent", () => {
  const context = writeOutcomeContext(
    interruptedApproval([
      {
        operation: "erpnext_doc_create",
        status: "sent",
        record: "ToDo TODO-1",
      },
      { operation: "erpnext_doc_update", status: "failed" },
      { operation: "erpnext_task_create", status: "rejected" },
    ], "erpnext_doc_submit"),
  );
  const { status, code, message } =
    context.structuredContent.erpnextWriteOutcome;
  assertEquals([status, code], ["failed", "WRITE_APPLIED_THEN_FAILED"]);
  assert(message.includes("already received erpnext_doc_create (ToDo TODO-1)"));
  assert(
    message.includes(
      "erpnext_doc_update failed after being sent and may have applied in part",
    ),
  );
  assert(
    message.includes(
      "erpnext_task_create was rejected before reaching ERPNext",
    ),
  );
  assert(message.includes("erpnext_doc_submit was not sent"));
});

Deno.test("a rejected write is never presented as applied when a follow-up prompt is dropped", () => {
  const { message } = writeOutcomeContext(
    interruptedApproval(
      [{ operation: "erpnext_task_create", status: "rejected" }],
      "erpnext_doc_cancel",
    ),
  ).structuredContent.erpnextWriteOutcome;
  assert(!message.includes("already received"));
  assert(!message.includes("completed"));
  assert(message.includes("erpnext_task_create was rejected"));
});

Deno.test("a lost decision says the write may or may not have been applied", () => {
  const { message } = writeOutcomeContext(
    lostDecision([], "erpnext_doc_submit", "approve"),
  ).structuredContent.erpnextWriteOutcome;
  assert(message.includes("may or may not have been applied"));
  assert(!message.includes("was not sent"));
});

Deno.test("a long journal error keeps every write and its recovery in the model context", () => {
  const names = Array.from(
    { length: 12 },
    (_, i) => `erpnext_doc_create (ToDo ${"R".repeat(110)}-${i})`,
  );
  const text = `[execute] WRITE_APPLIED_THEN_FAILED: ERPNext already received ${
    names.join(", ")
  } in this program, but the program could not finish (boom). Recovery: Check these records in ERPNext before proposing another run, and do not repeat these writes.`;
  assert(text.length > 1_000);
  const context = writeOutcomeContext({
    isError: true,
    content: [{ type: "text", text }],
  });
  const { message } = context.structuredContent.erpnextWriteOutcome;
  assertEquals(message, text);
  assert(context.content[0].text.endsWith("do not repeat these writes."));

  // A program's own free text is still cut, but its recovery survives.
  const long = writeOutcomeContext({
    isError: true,
    content: [{
      type: "text",
      text: `[execute] PROGRAM_FAILED: ${"x".repeat(5_000)}. Recovery: Fix it.`,
    }],
  }).structuredContent.erpnextWriteOutcome.message;
  assert(long.endsWith("Recovery: Fix it."));
  assert(long.length < 1_100);
});

Deno.test("a lost cancellation says the write was never sent", () => {
  const { message, status } = writeOutcomeContext(
    lostDecision(
      [{ operation: "erpnext_doc_create", status: "sent", record: "ToDo T-1" }],
      "erpnext_doc_update",
      "cancel",
    ),
  ).structuredContent.erpnextWriteOutcome;
  assertEquals(status, "cancelled");
  assert(message.includes("erpnext_doc_update was never sent to ERPNext"));
  assert(message.includes("ERPNext already received erpnext_doc_create"));
  assert(!message.includes("may or may not"));
});
