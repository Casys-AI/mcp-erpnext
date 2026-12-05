/**
 * Integration: the real `McpApp` fetch handler, wrapped by the Host/Origin
 * guard exactly as `server.ts` wires it, and served over a real socket by both
 * runtime ports. The "simple request" case (POST text/plain, no preflight) is
 * the one a web page can send without any CORS check.
 */

import { assert, assertEquals } from "@std/assert";
import { McpApp } from "@mcpview/server";
import * as denoRuntime from "../runtime.deno.ts";
import * as nodeRuntime from "../runtime.node.ts";
import { buildHttpGuardPolicy, withHttpGuard } from "./origin-guard.ts";
import { serveGuarded } from "./guarded-serve.ts";

const PROTO_KEY = "io.modelcontextprotocol/protocolVersion";
const CLIENT_CAPS_KEY = "io.modelcontextprotocol/clientCapabilities";
const PROTO_VERSION = "2026-07-28";

let toolCalls = 0;

async function buildGuarded(allowedOriginsEnv?: string, port = 7654) {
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
  const policy = buildHttpGuardPolicy({
    port,
    hostname: "127.0.0.1",
    authenticated: false,
    allowedOriginsEnv,
  });
  const origins = [...policy.allowedOrigins];
  const handler = await app.getFetchHandler({
    cors: origins.length > 0,
    corsOrigins: origins.length > 0 ? origins : undefined,
  });
  return {
    handler: withHttpGuard(handler, policy),
    rawHandler: handler,
    policy,
  };
}

async function rawStatus(port: number, head: string): Promise<number> {
  const conn = await Deno.connect({ hostname: "127.0.0.1", port });
  try {
    await conn.write(new TextEncoder().encode(head));
    const buf = new Uint8Array(4096);
    const n = await conn.read(buf);
    const line = new TextDecoder().decode(buf.subarray(0, n ?? 0)).split(
      "\r\n",
    )[0];
    return Number(line.split(" ")[1]);
  } finally {
    conn.close();
  }
}

async function guardedHandler(allowedOriginsEnv?: string) {
  return (await buildGuarded(allowedOriginsEnv)).handler;
}

const callBody = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: {
    name: "danger",
    arguments: {},
    _meta: { [PROTO_KEY]: PROTO_VERSION, [CLIENT_CAPS_KEY]: {} },
  },
});

function simplePost(headers: Record<string, string>): Request {
  return new Request("http://127.0.0.1:7654/mcp", {
    method: "POST",
    headers: { "content-type": "text/plain", ...headers },
    body: callBody,
  });
}

Deno.test("guarded handler: POST /mcp text/plain with Origin evil is 403 and never reaches the tool", async () => {
  toolCalls = 0;
  const guarded = await guardedHandler();
  const response = await guarded(simplePost({
    host: "127.0.0.1:7654",
    origin: "https://evil.example",
  }));
  assertEquals(response.status, 403);
  assertEquals(response.headers.get("access-control-allow-origin"), null);
  const body = await response.json();
  assertEquals(body.error.code, "HTTP_ORIGIN_REJECTED");
  assertEquals(toolCalls, 0);
});

Deno.test("guarded handler: without Origin the request reaches the MCP handler (JSON-RPC answer)", async () => {
  toolCalls = 0;
  const guarded = await guardedHandler();
  const response = await guarded(simplePost({ host: "127.0.0.1:7654" }));
  const body = await response.json();
  assertEquals(body.jsonrpc, "2.0");
  assert("result" in body || "error" in body);
  assertEquals(body.error?.code === "HTTP_ORIGIN_REJECTED", false);
});

Deno.test("guarded handler: rebinding Host is 403 on /mcp and /health", async () => {
  const guarded = await guardedHandler();
  for (const path of ["/mcp", "/health"]) {
    const response = await guarded(
      new Request(`http://evil.example:7654${path}`, {
        method: path === "/mcp" ? "POST" : "GET",
        headers: { host: "evil.example:7654", "content-type": "text/plain" },
        body: path === "/mcp" ? callBody : undefined,
      }),
    );
    assertEquals(response.status, 403, path);
    assertEquals((await response.json()).error.code, "HTTP_HOST_REJECTED");
  }
});

Deno.test("guarded handler: /health answers a Docker-style check (Host 127.0.0.1:7654, no Origin)", async () => {
  const guarded = await guardedHandler();
  const response = await guarded(
    new Request("http://127.0.0.1:7654/health", {
      headers: { host: "127.0.0.1:7654" },
    }),
  );
  assertEquals(response.status, 200);
  await response.body?.cancel();
});

Deno.test("guarded handler: cors is off without allowed origins, scoped to them otherwise", async () => {
  const closed = await guardedHandler();
  const noCors = await closed(
    new Request("http://127.0.0.1:7654/health", {
      headers: { host: "127.0.0.1:7654" },
    }),
  );
  assertEquals(noCors.headers.get("access-control-allow-origin"), null);
  await noCors.body?.cancel();

  const open = await guardedHandler(
    "https://app.example.com,http://localhost:5173",
  );
  const preflight = await open(
    new Request("http://127.0.0.1:7654/mcp", {
      method: "OPTIONS",
      headers: {
        host: "127.0.0.1:7654",
        origin: "https://app.example.com",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    }),
  );
  assert(preflight.status === 204 || preflight.status === 200);
  assertEquals(
    preflight.headers.get("access-control-allow-origin"),
    "https://app.example.com",
  );
  await preflight.body?.cancel();

  const denied = await open(
    new Request("http://127.0.0.1:7654/mcp", {
      method: "OPTIONS",
      headers: {
        host: "127.0.0.1:7654",
        origin: "https://evil.example",
        "access-control-request-method": "POST",
      },
    }),
  );
  assertEquals(denied.status, 403);
  assertEquals(denied.headers.get("access-control-allow-origin"), null);
});

const runtimes = [
  ["deno", denoRuntime.serve],
  ["node", nodeRuntime.serve],
] as const;

for (const [name, serve] of runtimes) {
  Deno.test(`over a socket (${name}): evil Origin and rebinding Host are 403, a plain client gets JSON-RPC`, async () => {
    toolCalls = 0;
    // Port 0, as `--port=0` does: the guard learns the real port after bind.
    const { rawHandler, policy } = await buildGuarded(undefined, 0);
    const handle = await serveGuarded(
      serve,
      { port: 0, hostname: "127.0.0.1" },
      rawHandler,
      policy,
    );
    const base = `http://127.0.0.1:${handle.addr.port}`;
    try {
      const evilOrigin = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          "content-type": "text/plain",
        },
        body: callBody,
      });
      assertEquals(evilOrigin.status, 403);
      assertEquals(
        (await evilOrigin.json()).error.code,
        "HTTP_ORIGIN_REJECTED",
      );

      // DNS rebinding: the TCP peer is loopback but the Host is the attacker's.
      assertEquals(
        await rawStatus(
          handle.addr.port,
          `POST /mcp HTTP/1.1\r\nHost: evil.example:${handle.addr.port}\r\n` +
            `Content-Type: text/plain\r\nContent-Length: ${callBody.length}\r\n` +
            `Connection: close\r\n\r\n${callBody}`,
        ),
        403,
      );
      assertEquals(toolCalls, 0);

      const plain = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: callBody,
      });
      const body = await plain.json();
      assertEquals(body.jsonrpc, "2.0");
    } finally {
      await handle.shutdown();
    }
  });
}

for (
  const [name, serve] of [
    ["deno", denoRuntime.serve],
    ["node", nodeRuntime.serve],
  ] as const
) {
  Deno.test(`guarded serve (${name}, bound to ::1): a request without a valid Host is 403 HTTP_HOST_REJECTED, not 500`, async () => {
    const { handler } = await buildGuarded();
    let handle;
    try {
      handle = await serve({ port: 0, hostname: "::1" }, handler);
    } catch {
      return; // IPv6 loopback unavailable on this machine
    }
    try {
      for (
        const head of [
          "POST /mcp HTTP/1.0\r\nContent-Length: 0\r\n\r\n",
          "POST /mcp HTTP/1.1\r\nHost: a%b\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ]
      ) {
        const conn = await Deno.connect({
          hostname: "::1",
          port: handle.addr.port,
        });
        await conn.write(new TextEncoder().encode(head));
        const buf = new Uint8Array(4096);
        const n = await conn.read(buf);
        conn.close();
        const text = new TextDecoder().decode(buf.subarray(0, n ?? 0));
        assert(/^HTTP\/1\.[01] 403/.test(text), text.slice(0, 80));
        assert(text.includes("HTTP_HOST_REJECTED"), text);
      }
    } finally {
      await handle.shutdown();
    }
  });
}

for (
  const [name, serve] of [
    ["deno", denoRuntime.serve],
    ["node", nodeRuntime.serve],
  ] as const
) {
  Deno.test(`guarded serve (${name}, 127.0.0.1, port 0): the real port is allowed, a request without Host is 403`, async () => {
    toolCalls = 0;
    const { rawHandler, policy } = await buildGuarded(undefined, 0);
    const handle = await serveGuarded(
      serve,
      { port: 0, hostname: "127.0.0.1" },
      rawHandler,
      policy,
    );
    try {
      const port = handle.addr.port;
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      assertEquals(health.status, 200);
      await health.body?.cancel();
      const named = await fetch(`http://localhost:${port}/health`).catch(
        () => null,
      );
      if (named) {
        assertEquals(named.status, 200);
        await named.body?.cancel();
      }

      // No Host at all: HTTP/1.0 and HTTP/1.1, relative and absolute target.
      for (
        const head of [
          "GET /health HTTP/1.0\r\n\r\n",
          "GET /health HTTP/1.1\r\nConnection: close\r\n\r\n",
          `GET http://127.0.0.1:${port}/health HTTP/1.1\r\nConnection: close\r\n\r\n`,
        ]
      ) {
        const status = await rawStatus(port, head);
        // node:http itself answers 400 to an HTTP/1.1 request without Host;
        // either way the request never reaches the handler.
        assert(
          status === 403 || (name === "node" && status === 400),
          `${name}: ${status} for ${JSON.stringify(head)}`,
        );
      }
      assertEquals(toolCalls, 0);
    } finally {
      await handle.shutdown();
    }
  });
}
