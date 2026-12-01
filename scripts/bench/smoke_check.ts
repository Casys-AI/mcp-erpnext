/**
 * CI smoke test of the bench, no browser: `deno task bench:smoke`.
 *
 * Starts `deno task bench` as an agent would, reads a document, exercises a
 * refused and an accepted Submit, a fault and a reset through the control API,
 * then stops the bench and checks nothing is left running. Every wait is on an
 * event (the ready line, an HTTP answer, the process exit); none is a sleep.
 * Needs the built viewers (`deno task ui:build`).
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";

const INVOICE = "ACC-SINV-2026-00007";

// deno-lint-ignore no-explicit-any
type Json = Record<string, any>;

async function firstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += value;
    const newline = buffer.indexOf("\n");
    if (newline >= 0) {
      reader.releaseLock();
      return buffer.slice(0, newline);
    }
    if (done) throw new Error(`stdout ended without a line: ${buffer}`);
  }
}

Deno.test("bench: read, refused submit, accepted submit, fault, reset, stop", async () => {
  const child = new Deno.Command("deno", {
    args: ["task", "bench"],
    stdin: "null",
    stdout: "piped",
    stderr: "inherit",
  }).spawn();
  let stopped = false;
  try {
    const ready: Json = JSON.parse(await firstLine(child.stdout));
    assertEquals(
      ready.status,
      "ready",
      `the bench did not start: ${JSON.stringify(ready.error)}`,
    );
    assertEquals(
      ready.warnings.filter((w: Json) => w.code !== "VIEWERS_STALE"),
      [],
    );
    const control = ready.controlUrl as string;

    const get = async (path: string): Promise<Json> =>
      await (await fetch(control + path)).json();
    const post = async (path: string, body: unknown): Promise<Json> =>
      await (await fetch(control + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })).json();
    const tool = async (name: string, args: unknown): Promise<Json> => {
      const answer = await post("/tool", { name, arguments: args });
      assert(answer.ok, JSON.stringify(answer));
      return answer.call;
    };
    // What the app's Approve button does: decide the ticket of a pending write.
    const approve = async (call: Json): Promise<Json> => {
      assert(call.confirmationTicket, "the write was not held for approval");
      return await tool("erpnext_confirm_write", {
        ticket: call.confirmationTicket,
        decision: "approve",
      });
    };
    const modifiedOf = async (): Promise<string> => {
      const read = await tool("erpnext_sales_invoice_get", { name: INVOICE });
      assertEquals(read.isError, false);
      return JSON.parse(read.result.content[0].text).data.modified;
    };

    const status = await get("/status");
    assertEquals(status.server.strayStdoutLines, 0);
    assertEquals(status.erp.documents["Sales Invoice"], 10);

    // Read.
    const before = await modifiedOf();

    // A Code Mode program runs in the sandbox worker under the server's
    // restricted permissions and reads the ERP through erp.call.
    const requestsAtProgram = (await get("/erp/requests")).next;
    const program = await tool("execute", {
      code: 'const list = await erp.call("erpnext_sales_invoice_get", ' +
        `{ name: "${INVOICE}" }); return list.data.name;`,
    });
    assertEquals(program.isError, false, JSON.stringify(program.result));
    assertEquals(program.result.content[0].text, JSON.stringify(INVOICE));
    assertEquals(
      (await get(`/erp/requests?since=${requestsAtProgram}`)).requests
        .map((r: Json) => `${r.method} ${r.path}`),
      [`GET /api/resource/Sales%20Invoice/${INVOICE}`],
    );

    // Another user changes the draft: the read is now stale.
    const change = await post("/doc/change", {
      doctype: "Sales Invoice",
      name: INVOICE,
      set: { grand_total: 777 },
    });
    assertEquals(change.modifiedBefore, before);
    assertNotEquals(change.modifiedAfter, before);

    // Refused Submit: stale expected_modified.
    const requestsBefore = (await get("/erp/requests")).next;
    const refused = await approve(
      await tool("erpnext_sales_invoice_submit", {
        name: INVOICE,
        expected_modified: before,
      }),
    );
    assertEquals(refused.isError, true);
    assertEquals(refused.errorCode, "DOCUMENT_CHANGED");
    const sent = (await get(`/erp/requests?since=${requestsBefore}`)).requests
      .filter((r: Json) => r.method === "POST");
    assertEquals(sent, [], "a refused Submit must send nothing to the ERP");
    assertEquals(
      (await get(`/doc?doctype=Sales%20Invoice&name=${INVOICE}`)).doc.docstatus,
      0,
    );

    // Accepted Submit: the value just read.
    const accepted = await approve(
      await tool("erpnext_sales_invoice_submit", {
        name: INVOICE,
        expected_modified: await modifiedOf(),
      }),
    );
    assertEquals(accepted.isError, false, JSON.stringify(accepted.result));
    assertEquals(
      (await get(`/doc?doctype=Sales%20Invoice&name=${INVOICE}`)).doc.docstatus,
      1,
    );

    // Fault: the ERP fails, the tool reports a failure, the ERP saw the request.
    assertEquals(
      (await post("/fault", { mode: "fail", status: 500 })).ok,
      true,
    );
    const failed = await tool("erpnext_sales_invoice_get", {
      name: "ACC-SINV-2026-00001",
    });
    assertEquals(failed.isError, true);
    assertEquals((await post("/fault", { mode: "off" })).fault, null);

    // Reset: the seed is back.
    await post("/reset", {});
    assertEquals(
      (await get(`/doc?doctype=Sales%20Invoice&name=${INVOICE}`)).doc.docstatus,
      0,
    );
    assertEquals((await get("/calls")).calls, []);

    // Stop: exit 0, and the server child is gone.
    const serverPid = ready.serverPid as number;
    child.kill("SIGTERM");
    stopped = true;
    const { code } = await child.status;
    assertEquals(code, 0);
    let alive = true;
    try {
      Deno.kill(serverPid, "SIGCONT");
    } catch {
      alive = false;
    }
    assertEquals(alive, false, "the MCP server process outlived the bench");
  } finally {
    if (!stopped) {
      child.kill("SIGTERM");
      await child.status;
    }
  }
});
