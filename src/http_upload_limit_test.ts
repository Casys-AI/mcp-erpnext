/**
 * The HTTP entry point accepts an attachment up to the upload limit (#63).
 * Starts the real server.ts against a synthetic Frappe; no ERPNext involved.
 *
 * @module src/http_upload_limit_test
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";

const PROTOCOL = "2026-07-28";
const MIB = 1024 * 1024;
const FILE_NAME = "limit.bin";

/** Synthetic Frappe: records uploaded sizes and lists them back. */
function startFrappe() {
  const uploads: number[] = [];
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/method/upload_file") {
        const file = (await request.formData()).get("file") as File;
        uploads.push(file.size);
        return Response.json({
          message: { name: "FILE-0001", file_name: file.name },
        });
      }
      if (pathname === "/api/resource/File") {
        return Response.json({
          data: uploads.map((size) => ({
            name: "FILE-0001",
            file_name: FILE_NAME,
            file_size: size,
          })),
        });
      }
      return new Response("unexpected request", { status: 404 });
    },
  );
  return { server, uploads, url: `http://127.0.0.1:${server.addr.port}` };
}

async function startServer(env: Record<string, string>) {
  const root = new URL("..", import.meta.url).pathname;
  const kept = ["PATH", "HOME", "DENO_DIR", "XDG_CACHE_HOME", "TMPDIR"];
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "server.ts", "--http", "--port=0"],
    cwd: root,
    clearEnv: true,
    env: {
      ...Object.fromEntries(
        kept.flatMap((name) => {
          const value = Deno.env.get(name);
          return value ? [[name, value]] : [];
        }),
      ),
      ERPNEXT_API_KEY: "key",
      ERPNEXT_API_SECRET: "secret",
      MCP_CACHE_ENABLED: "false",
      ...env,
    },
    stdout: "null",
    stderr: "piped",
  }).spawn();
  const reader = child.stderr.pipeThrough(new TextDecoderStream()).getReader();
  const stop = async () => {
    child.kill();
    await child.status;
    await reader.cancel();
  };
  let log = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      await child.status;
      throw new Error(`server exited before listening:\n${log}`);
    }
    log += value;
    const url = log.match(/listening[^\n]* on (http:\/\/127\.0\.0\.1:\d+)/);
    if (url) return { url: `${url[1]}/mcp`, stop };
  }
}

async function call(url: string, name: string, args: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "MCP-Protocol-Version": PROTOCOL,
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  return { status: response.status, text: await response.text() };
}

for (
  const [label, limit, env] of [
    ["the default 10 MiB limit", 10 * MIB, {}],
    [
      "a configured ERPNEXT_MAX_UPLOAD_BYTES",
      2_000_000,
      { ERPNEXT_MAX_UPLOAD_BYTES: "2000000" },
    ],
  ] as const
) {
  Deno.test(`HTTP upload honours ${label}`, async () => {
    const frappe = startFrappe();
    const mcp = await startServer({ ERPNEXT_URL: frappe.url, ...env });
    const target = {
      attached_to_doctype: "Task",
      attached_to_name: "TASK-0001",
    };
    const upload = (bytes: number) =>
      call(mcp.url, "erpnext_file_upload", {
        ...target,
        file_name: FILE_NAME,
        content_base64: btoa("*".repeat(bytes)),
      });
    try {
      const atLimit = await upload(limit);
      assertEquals(atLimit.status, 200, atLimit.text.slice(0, 300));
      assert(
        !JSON.parse(atLimit.text).result.isError,
        atLimit.text.slice(0, 300),
      );
      assertEquals(frappe.uploads, [limit]);

      const listed = await call(mcp.url, "erpnext_file_list", target);
      assertStringIncludes(listed.text, FILE_NAME);

      const overLimit = await upload(limit + 1);
      assertStringIncludes(
        overLimit.text,
        `exceeds the ${limit}-byte upload limit`,
      );

      const overRequest = await upload(limit + MIB);
      assertEquals(overRequest.status, 413);
      assertStringIncludes(overRequest.text, "Payload too large");
      assertEquals(frappe.uploads, [limit]);
    } finally {
      await mcp.stop();
      await frappe.server.shutdown();
    }
  });
}
