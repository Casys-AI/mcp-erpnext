import { assert, assertEquals } from "@std/assert";
import { until, withDocument } from "@mcpview/components/testing";
import { createWriteApproval } from "./approval.ts";

function request(
  ticket: string,
  writes: Array<{ operation: string; status: string; record?: string }> = [],
) {
  return {
    content: [],
    _meta: {
      "io.casys/erpnext-write-confirmation": {
        ticket,
        operation: "erpnext_doc_update",
        arguments: { name: "<INV-1>" },
        writes,
      },
    },
  };
}

Deno.test("write decisions require a click for each operation and consume a double click once", () =>
  withDocument(async (root) => {
    const sent: unknown[] = [];
    const done = {
      content: [{ type: "text" as const, text: "cancelled" }],
      isError: true,
    };
    const approval = createWriteApproval(root, {
      callServerTool(params) {
        sent.push(params);
        return Promise.resolve(sent.length === 1 ? request("next") : done);
      },
    });
    const result = approval.resolve(
      request("first"),
      new AbortController().signal,
    );
    const panel = root.previousElementSibling as HTMLElement;
    assertEquals(sent.length, 0);
    assertEquals(
      panel.querySelector("pre")?.textContent,
      '{\n  "name": "<INV-1>"\n}',
    );
    assert(!panel.textContent?.includes("first"));
    assert(root.inert);
    const approve = panel.querySelector("button")!;
    approve.click();
    approve.click();
    await until(
      () => approve.parentElement === null && !panel.hidden,
      "second confirmation",
    );
    const cancel = panel.querySelectorAll("button")[1];
    cancel.click();
    assertEquals(await result, done);
    assertEquals(sent, [
      {
        name: "erpnext_confirm_write",
        arguments: { ticket: "first", decision: "approve" },
      },
      {
        name: "erpnext_confirm_write",
        arguments: { ticket: "next", decision: "cancel" },
      },
    ]);
    assert(panel.hidden && !root.inert);
  }));

Deno.test("a decision answered after the dialog closed is handed back instead of dropped", () =>
  withDocument(async (root) => {
    let answer: (value: unknown) => void = () => {};
    const late: Array<[unknown, boolean]> = [];
    const interrupted: unknown[] = [];
    const approval = createWriteApproval(
      root,
      {
        callServerTool() {
          return new Promise((resolve) => (answer = resolve)) as never;
        },
      },
      {
        onLateResult: (result, next) => late.push([result, next !== undefined]),
        onInterrupted: (...args) => interrupted.push(args),
      },
    );
    const delivery = new AbortController();
    const pending = approval.resolve(request("first"), delivery.signal);
    const panel = root.previousElementSibling as HTMLElement;
    (panel.querySelector("button") as HTMLButtonElement).click();
    // A new result replaces the view while the approval is in flight.
    delivery.abort();
    await pending.catch(() => {});
    const committed = { content: [{ type: "text" as const, text: "done" }] };
    answer(committed);
    await until(() => late.length === 1, "late result");
    assertEquals(late, [[committed, false]]);

    // An answer that asks for a further approval is flagged as such.
    const second = new AbortController();
    const again = approval.resolve(request("second"), second.signal);
    (panel.querySelector("button") as HTMLButtonElement).click();
    second.abort();
    await again.catch(() => {});
    answer(request("third"));
    await until(() => late.length === 2, "second late result");
    assertEquals(late[1][1], true);
    // A decision in flight is never reported as an undecided, unsent write.
    assertEquals(interrupted, []);
  }));

Deno.test("an interrupted follow-up prompt reports the journal statuses and lists them in the prompt", () =>
  withDocument(async (root) => {
    const interrupted: Array<[unknown, string]> = [];
    const journal = [
      { operation: "erpnext_task_create", status: "rejected" },
      {
        operation: "erpnext_doc_update",
        status: "sent",
        record: "Task TASK-1",
      },
      { operation: "erpnext_doc_submit", status: "failed" },
    ];
    const approval = createWriteApproval(
      root,
      { callServerTool: () => Promise.resolve(request("second", journal)) },
      {
        onInterrupted: (writes, awaiting) =>
          interrupted.push([writes, awaiting]),
      },
    );
    const delivery = new AbortController();
    const pending = approval.resolve(request("first"), delivery.signal);
    const panel = root.previousElementSibling as HTMLElement;
    (panel.querySelector("button") as HTMLButtonElement).click();
    await until(
      () =>
        panel.querySelector(".erp-write-approval-applied:not([hidden])") !==
          null,
      "second prompt with the earlier writes listed",
    );
    const text = panel.querySelector(".erp-write-approval-applied")!
      .textContent!;
    // Only the write that committed is "already applied".
    assert(text.includes("erpnext_doc_update (Task TASK-1)"));
    assert(
      !/applied[^]*erpnext_task_create/i.test(
        text.split("erpnext_doc_update")[0],
      ),
    );
    assert(text.includes("erpnext_task_create"));
    assert(text.includes("erpnext_doc_submit"));
    // A new result replaces the view before the second prompt is decided.
    delivery.abort();
    await pending.catch(() => {});
    assertEquals(interrupted, [[
      journal,
      "erpnext_doc_update",
    ]]);
  }));

Deno.test("a decision whose call fails after the dialog closed is reported as unknown, not unsent", () =>
  withDocument(async (root) => {
    let fail: (error: Error) => void = () => {};
    const lost: unknown[] = [];
    const interrupted: unknown[] = [];
    const approval = createWriteApproval(
      root,
      {
        callServerTool() {
          return new Promise((_, reject) => (fail = reject)) as never;
        },
      },
      {
        onDecisionLost: (...args) => lost.push(args),
        onInterrupted: (...args) => interrupted.push(args),
      },
    );
    const delivery = new AbortController();
    const writes = [{ operation: "erpnext_doc_create", status: "sent" }];
    const pending = approval.resolve(
      request("first", writes),
      delivery.signal,
    );
    const panel = root.previousElementSibling as HTMLElement;
    (panel.querySelector("button") as HTMLButtonElement).click();
    delivery.abort();
    await pending.catch(() => {});
    fail(new Error("transport closed"));
    await until(() => lost.length === 1, "lost decision");
    assertEquals(lost, [[writes, "erpnext_doc_update", "approve"]]);
    assertEquals(interrupted, []);
  }));

Deno.test("a decision that failed while the dialog stayed open is reported as unknown on close", () =>
  withDocument(async (root) => {
    const lost: unknown[] = [];
    const interrupted: unknown[] = [];
    const approval = createWriteApproval(
      root,
      {
        callServerTool: () =>
          Promise.reject(new Error("transport closed")) as never,
      },
      {
        onDecisionLost: (...args) => lost.push(args),
        onInterrupted: (...args) => interrupted.push(args),
      },
    );
    const delivery = new AbortController();
    const writes = [{ operation: "erpnext_doc_create", status: "sent" }];
    const pending = approval.resolve(
      request("first", writes),
      delivery.signal,
    );
    const panel = root.previousElementSibling as HTMLElement;
    (panel.querySelector("button") as HTMLButtonElement).click();
    await until(
      () => panel.textContent?.includes("transport closed") ?? false,
      "error shown",
    );
    delivery.abort();
    await pending.catch(() => {});
    assertEquals(lost, [[writes, "erpnext_doc_update", "approve"]]);
    assertEquals(interrupted, []);
  }));

Deno.test("closing the first prompt reports nothing: no write was applied", () =>
  withDocument(async (root) => {
    let calls = 0;
    const approval = createWriteApproval(
      root,
      { callServerTool: () => Promise.reject(new Error("unused")) },
      { onInterrupted: () => calls++ },
    );
    const delivery = new AbortController();
    const pending = approval.resolve(request("first"), delivery.signal);
    delivery.abort();
    await pending.catch(() => {});
    assertEquals(calls, 0);
  }));

Deno.test("retrying after a lost approval publishes the uncertainty, not the already-used error", () =>
  withDocument(async (root) => {
    let calls = 0;
    const approval = createWriteApproval(root, {
      callServerTool() {
        calls++;
        if (calls === 1) return Promise.reject(new Error("transport closed"));
        return Promise.resolve({
          content: [{
            type: "text" as const,
            text:
              "ERPNext confirmation is unavailable, expired or already used.",
          }],
          isError: true,
        });
      },
    });
    const writes = [{ operation: "erpnext_doc_create", status: "sent" }];
    const result = approval.resolve(
      request("first", writes),
      new AbortController().signal,
    );
    const panel = root.previousElementSibling as HTMLElement;
    const [approve, cancel] = panel.querySelectorAll("button");
    approve.click();
    await until(
      () => panel.textContent?.includes("transport closed") ?? false,
      "error shown",
    );
    cancel.click();
    const final = await result;
    const text = (final.content[0] as { text: string }).text;
    assert(text.includes("WRITE_APPLIED_THEN_FAILED"));
    assert(text.includes("may or may not have been applied"));
    assert(text.includes("erpnext_doc_create"));
  }));

Deno.test("a lost cancellation alone is reported as never sent", () =>
  withDocument(async (root) => {
    const lost: unknown[] = [];
    const approval = createWriteApproval(
      root,
      { callServerTool: () => Promise.reject(new Error("closed")) as never },
      { onDecisionLost: (...args) => lost.push(args) },
    );
    const delivery = new AbortController();
    const pending = approval.resolve(request("first"), delivery.signal);
    const panel = root.previousElementSibling as HTMLElement;
    (panel.querySelectorAll("button")[1] as HTMLButtonElement).click();
    await until(
      () => panel.textContent?.includes("closed") ?? false,
      "error shown",
    );
    delivery.abort();
    await pending.catch(() => {});
    assertEquals(lost, [[[], "erpnext_doc_update", "cancel"]]);
  }));
