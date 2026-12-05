/**
 * Runtime `serve` ports (Deno.serve and the node:http bridge) behave the same:
 * method, headers (Host as sent), streamed request body, streamed response,
 * repeated Set-Cookie, bind failure.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import * as denoRuntime from "../runtime.deno.ts";
import * as nodeRuntime from "../runtime.node.ts";

type Serve = typeof denoRuntime.serve;

const runtimes: Array<[string, Serve]> = [
  ["deno", denoRuntime.serve],
  ["node", nodeRuntime.serve],
];

async function rawRequest(
  port: number,
  head: string,
  body = "",
): Promise<string> {
  const conn = await Deno.connect({ hostname: "127.0.0.1", port });
  try {
    await conn.write(new TextEncoder().encode(head + body));
    const chunks: Uint8Array[] = [];
    const buf = new Uint8Array(4096);
    while (true) {
      const n = await conn.read(buf);
      if (n === null) break;
      chunks.push(buf.slice(0, n));
    }
    return new TextDecoder().decode(
      new Uint8Array(chunks.flatMap((c) => [...c])),
    );
  } finally {
    try {
      conn.close();
    } catch { /* already closed */ }
  }
}

for (const [name, serve] of runtimes) {
  Deno.test(`serve (${name}): forwards method, path, Host header as sent and the body`, async () => {
    let seen: { method: string; url: string; host: string | null } | null =
      null;
    const handle = await serve(
      { port: 0, hostname: "127.0.0.1" },
      async (req) => {
        seen = {
          method: req.method,
          url: new URL(req.url).pathname + new URL(req.url).search,
          host: req.headers.get("host"),
        };
        const text = await req.text();
        return new Response(
          `len=${text.length};type=${req.headers.get("content-type")};`,
          { status: 201 },
        );
      },
    );
    try {
      const body = "x".repeat(200_000);
      const raw = await rawRequest(
        handle.addr.port,
        `POST /mcp?a=1 HTTP/1.1\r\nHost: Evil.Example:1234\r\n` +
          `Content-Type: text/plain\r\nContent-Length: ${body.length}\r\n` +
          `Connection: close\r\n\r\n`,
        body,
      );
      assert(raw.startsWith("HTTP/1.1 201"), raw.slice(0, 80));
      assertEquals(seen, {
        method: "POST",
        url: "/mcp?a=1",
        host: "Evil.Example:1234",
      });
      assert(raw.includes("len=200000;type=text/plain;"), raw);
    } finally {
      await handle.shutdown();
    }
  });

  Deno.test(`serve (${name}): a malformed Host header does not crash the server`, async () => {
    const seen: { host?: string | null } = {};
    const handle = await serve(
      { port: 0, hostname: "127.0.0.1" },
      (req) => {
        seen.host = req.headers.get("host");
        return new Response("ok");
      },
    );
    try {
      const raw = await rawRequest(
        handle.addr.port,
        "GET /health HTTP/1.1\r\nHost: not a host/../\r\nConnection: close\r\n\r\n",
      );
      assert(/^HTTP\/1\.1 (200|400)/.test(raw), raw.slice(0, 80));
      const ok = await fetch(`http://127.0.0.1:${handle.addr.port}/`);
      assertEquals(await ok.text(), "ok");
    } finally {
      await handle.shutdown();
    }
  });

  Deno.test(`serve (${name}): a request without Host never gets the IPv6 bind address as authority`, async () => {
    const seen: { host?: string | null; url?: string } = {};
    let handle;
    try {
      handle = await serve({ port: 0, hostname: "::1" }, (req) => {
        seen.host = req.headers.get("host");
        seen.url = req.url;
        return new Response("ok");
      });
    } catch {
      return; // IPv6 loopback unavailable on this machine
    }
    try {
      const conn = await Deno.connect({
        hostname: "::1",
        port: handle.addr.port,
      });
      await conn.write(
        new TextEncoder().encode(
          "POST /mcp HTTP/1.0\r\nContent-Length: 0\r\n\r\n",
        ),
      );
      const buf = new Uint8Array(1024);
      const n = await conn.read(buf);
      conn.close();
      const raw = new TextDecoder().decode(buf.subarray(0, n ?? 0));
      assert(/^HTTP\/1\.[01] 200/.test(raw), raw.slice(0, 60));
      assertEquals(seen.host, null);
      assert(
        !new URL(seen.url!).host.includes("::1"),
        `authority must not be the bind address: ${seen.url}`,
      );
    } finally {
      await handle.shutdown();
    }
  });

  Deno.test(`serve (${name}): streams the response chunk by chunk (SSE)`, async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => release = resolve);
    const handle = await serve(
      { port: 0, hostname: "127.0.0.1" },
      () => {
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(encoder.encode("data: one\n\n"));
              await gate;
              controller.enqueue(encoder.encode("data: two\n\n"));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    );
    try {
      const response = await fetch(
        `http://127.0.0.1:${handle.addr.port}/`,
      );
      assertEquals(response.headers.get("content-type"), "text/event-stream");
      const reader = response.body!.getReader();
      const first = await reader.read();
      // The first chunk arrives while the stream is still open.
      assertEquals(new TextDecoder().decode(first.value), "data: one\n\n");
      release();
      const second = await reader.read();
      assertEquals(new TextDecoder().decode(second.value), "data: two\n\n");
      assertEquals((await reader.read()).done, true);
    } finally {
      release();
      await handle.shutdown();
    }
  });

  Deno.test(`serve (${name}): keeps repeated Set-Cookie headers and the status`, async () => {
    const handle = await serve(
      { port: 0, hostname: "127.0.0.1" },
      () => {
        const headers = new Headers();
        headers.append("set-cookie", "a=1");
        headers.append("set-cookie", "b=2");
        return new Response(null, { status: 204, headers });
      },
    );
    try {
      const response = await fetch(`http://127.0.0.1:${handle.addr.port}/`);
      assertEquals(response.status, 204);
      assertEquals(response.headers.getSetCookie(), ["a=1", "b=2"]);
    } finally {
      await handle.shutdown();
    }
  });

  Deno.test(`serve (${name}): a throwing handler answers 500 and the server survives`, async () => {
    const handle = await serve(
      { port: 0, hostname: "127.0.0.1" },
      (req) => {
        if (new URL(req.url).pathname === "/boom") throw new Error("boom");
        return new Response("fine");
      },
    );
    try {
      const boom = await fetch(`http://127.0.0.1:${handle.addr.port}/boom`);
      assertEquals(boom.status, 500);
      await boom.body?.cancel();
      const ok = await fetch(`http://127.0.0.1:${handle.addr.port}/`);
      assertEquals(await ok.text(), "fine");
    } finally {
      await handle.shutdown();
    }
  });

  Deno.test(`serve (${name}): onListen reports the bound address and a busy port rejects`, async () => {
    const listening: { info?: { hostname: string; port: number } } = {};
    const handle = await serve({
      port: 0,
      hostname: "127.0.0.1",
      onListen: (info) => listening.info = info,
    }, () => new Response("ok"));
    try {
      assertEquals(listening.info?.port, handle.addr.port);
      assert(handle.addr.port > 0);
      await assertRejects(() =>
        serve(
          { port: handle.addr.port, hostname: "127.0.0.1" },
          () => new Response("other"),
        )
      );
    } finally {
      await handle.shutdown();
    }
  });
}
