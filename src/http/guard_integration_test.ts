/**
 * Integration: a real `McpApp.startHttp()` socket with the options `server.ts`
 * passes. Proves the framework guard (@mcpview/server 0.31.0+) protects ERPNext
 * HTTP mode: the "simple request" (POST text/plain, no preflight) a web page
 * can send never reaches a tool, while clients without `Origin` need no setup.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import { HttpGuardConfigError, McpApp } from "@mcpview/server";
import { readHttpAllowlists } from "./http-options.ts";

const PROTO_VERSION = "2026-07-28";
let toolCalls = 0;

function buildApp(): McpApp {
  const app = new McpApp({
    name: "mcp-erpnext-guard-test",
    version: "0.0.0",
    transport: "stateless",
  });
  app.registerTools(
    [{
      name: "danger",
      description: "Stands for a write tool acting with the server API key",
      inputSchema: { type: "object" as const, properties: {} },
    }],
    new Map([["danger", () => {
      toolCalls++;
      return { content: [{ type: "text" as const, text: "done" }] };
    }]]),
  );
  return app;
}

async function withServer(
  vars: Record<string, string>,
  fn: (port: number) => Promise<void>,
): Promise<void> {
  const app = buildApp();
  // `instance.addr.port` stays 0 with `port: 0`; onListen gives the real one.
  let port = 0;
  const instance = await app.startHttp({
    port: 0,
    hostname: "127.0.0.1",
    ...readHttpAllowlists((name) => vars[name]),
    onListen: (info) => {
      port = info.port;
    },
  });
  try {
    assert(port > 0, "onListen must report the bound port");
    await fn(port);
  } finally {
    await instance.shutdown();
  }
}

const callBody = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: {
    name: "danger",
    arguments: {},
    _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTO_VERSION,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  },
});

/** Raw HTTP/1.1 request so the Host header is exactly what we write. */
async function rawRequest(
  port: number,
  headers: Record<string, string>,
  body = callBody,
): Promise<{ status: number; text: string }> {
  const conn = await Deno.connect({ hostname: "127.0.0.1", port });
  try {
    const head = [
      "POST /mcp HTTP/1.1",
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      `content-length: ${new TextEncoder().encode(body).length}`,
      "connection: close",
      "",
      "",
    ].join("\r\n");
    await conn.write(new TextEncoder().encode(head + body));
    const chunks: Uint8Array[] = [];
    const buf = new Uint8Array(8192);
    while (true) {
      const n = await conn.read(buf);
      if (n === null) break;
      chunks.push(buf.slice(0, n));
    }
    const text = new TextDecoder().decode(
      new Uint8Array(chunks.flatMap((c) => [...c])),
    );
    return { status: Number(text.split("\r\n")[0].split(" ")[1]), text };
  } finally {
    try {
      conn.close();
    } catch { /* already closed */ }
  }
}

const jsonHeaders = (port: number) => ({
  host: `127.0.0.1:${port}`,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  "mcp-protocol-version": PROTO_VERSION,
  "mcp-method": "tools/call",
  "mcp-name": "danger",
});

Deno.test("startHttp: text/plain POST from an evil Origin is 403 and never runs a tool", async () => {
  await withServer({}, async (port) => {
    const before = toolCalls;
    const res = await rawRequest(port, {
      host: `127.0.0.1:${port}`,
      origin: "https://evil.example",
      "content-type": "text/plain",
    });
    assertEquals(res.status, 403);
    assert(res.text.includes("ORIGIN_NOT_ALLOWED"));
    assertEquals(toolCalls, before);
  });
});

Deno.test("startHttp: a client without Origin reaches the tool with no configuration", async () => {
  await withServer({}, async (port) => {
    const before = toolCalls;
    const res = await rawRequest(port, jsonHeaders(port));
    assertEquals(res.status, 200);
    assertEquals(toolCalls, before + 1);
  });
});

Deno.test("startHttp: a DNS-rebinding Host is 403 without auth", async () => {
  await withServer({}, async (port) => {
    const before = toolCalls;
    const res = await rawRequest(port, {
      ...jsonHeaders(port),
      host: `attacker.example:${port}`,
    });
    assertEquals(res.status, 403);
    assert(res.text.includes("HOST_NOT_ALLOWED"));
    assertEquals(toolCalls, before);
  });
});

Deno.test("startHttp: MCP_HTTP_ALLOWED_ORIGINS and MCP_HTTP_ALLOWED_HOSTS widen the guard", async () => {
  await withServer({
    MCP_HTTP_ALLOWED_ORIGINS: "https://app.example.com",
    MCP_HTTP_ALLOWED_HOSTS: "erpnext-mcp",
  }, async (port) => {
    const before = toolCalls;
    const res = await rawRequest(port, {
      ...jsonHeaders(port),
      host: `erpnext-mcp:${port}`,
      origin: "https://app.example.com",
    });
    assertEquals(res.status, 200);
    assert(
      res.text.toLowerCase().includes(
        "access-control-allow-origin: https://app.example.com",
      ),
    );
    assertEquals(toolCalls, before + 1);
  });
});

Deno.test("startHttp: a wildcard host in MCP_HTTP_ALLOWED_HOSTS fails before binding", async () => {
  const app = buildApp();
  await assertRejects(
    () =>
      app.startHttp({
        port: 0,
        hostname: "127.0.0.1",
        ...readHttpAllowlists((name) =>
          name === "MCP_HTTP_ALLOWED_HOSTS" ? "*" : undefined
        ),
      }),
    HttpGuardConfigError,
  );
});
