import { assert, assertEquals } from "@std/assert";
import { createPanelContexts } from "@mcpview/compose/code-mode/board";
import {
  createWriteOutcomePublisher,
  interruptedApproval,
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

Deno.test("an interrupted approval names every applied write and the one never sent", () => {
  const context = writeOutcomeContext(
    interruptedApproval(
      ["erpnext_doc_create", "erpnext_doc_update"],
      "erpnext_doc_submit",
    ),
  );
  const { status, code, message } =
    context.structuredContent.erpnextWriteOutcome;
  assertEquals([status, code], ["failed", "WRITE_APPLIED_THEN_FAILED"]);
  assert(message.includes("erpnext_doc_create, erpnext_doc_update"));
  assert(message.includes("erpnext_doc_submit was not sent"));
});
