// deno-lint-ignore-file no-process-global
/**
 * Runtime adapter — Node.js implementation
 *
 * Selected automatically by runtime.ts (the selector) when running under
 * Node.js.
 *
 * @see runtime.deno.ts for the Deno implementation
 * @module lib/erpnext/src/runtime.node
 */

import { readdirSync, statSync as fsStatSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

// ─── Environment ─────────────────────────────────────────

export function env(key: string): string | undefined {
  return process.env[key];
}

// ─── File System ─────────────────────────────────────────

export async function readTextFile(path: string): Promise<string> {
  return await readFile(path, "utf-8");
}

export function statSync(path: string): boolean {
  try {
    fsStatSync(path);
    return true;
  } catch {
    return false;
  }
}

export function readDirSync(path: string): string[] {
  const entries: string[] = [];
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      entries.push(entry.name);
    }
  }
  return entries;
}

// ─── Process ─────────────────────────────────────────────

export function getArgs(): string[] {
  return process.argv.slice(2);
}

export function exit(code: number): never {
  process.exit(code);
}

export function onSignal(signal: string, handler: () => void): void {
  process.on(signal, handler);
}

// ─── Permissions ─────────────────────────────────────────

/**
 * Node has no permission model for network access, and the remote viewer path
 * is never taken there (import.meta.url is a file: URL).
 */
export function netPermission(_host: string): "granted" | "denied" | "prompt" {
  return "granted";
}

// ─── HTTP ────────────────────────────────────────────────

type FetchHandler = (req: Request) => Response | Promise<Response>;

const NO_HOST = "host.invalid";

function toWebRequest(
  nodeReq: IncomingMessage,
  signal: AbortSignal,
): Request | null {
  const path = nodeReq.url ?? "/";
  // Only origin-form targets ("/path?query"); absolute-form and "*" are not
  // used by MCP clients.
  if (!path.startsWith("/")) return null;

  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeReq.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }

  // The Host header travels unchanged in `headers` (the guard reads it there).
  // The URL only needs to be parseable: when Host is missing or malformed it
  // uses a reserved name (`.invalid`, RFC 2606) that no allowlist contains, so
  // such a request is rejected by the guard rather than throwing here and
  // never inherits the bind address (IPv6 included) as its authority.
  let url: string;
  try {
    url = new URL(`http://${nodeReq.headers.host ?? NO_HOST}${path}`).href;
  } catch {
    url = `http://${NO_HOST}${path}`;
  }

  const method = nodeReq.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(url, {
    method,
    headers,
    signal,
    ...(hasBody
      ? {
        body: Readable.toWeb(nodeReq) as unknown as ReadableStream<Uint8Array>,
        // @ts-ignore: `duplex` is required for streamed request bodies
        duplex: "half",
      }
      : {}),
  });
}

async function writeWebResponse(
  response: Response,
  nodeRes: ServerResponse,
): Promise<void> {
  const flat: string[] = [];
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") flat.push(key, value);
  });
  for (const cookie of response.headers.getSetCookie()) {
    flat.push("set-cookie", cookie);
  }
  nodeRes.writeHead(response.status, flat);

  if (!response.body) {
    nodeRes.end();
    return;
  }
  // SSE and other streams: send headers now, then relay chunks as they come.
  nodeRes.flushHeaders();
  const reader = response.body.getReader();
  nodeRes.once("close", () => {
    reader.cancel().catch(() => {});
  });
  while (!nodeRes.destroyed) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!nodeRes.write(value)) {
      await new Promise<void>((resolve) => {
        nodeRes.once("drain", resolve);
        nodeRes.once("close", resolve);
      });
    }
  }
  nodeRes.end();
}

/**
 * Serve a Web-standard handler over `node:http`: method, headers (Host
 * included, as sent), streamed request body, streamed response (SSE).
 * Resolves once listening; rejects if the bind fails.
 */
export function serve(
  options: {
    port: number;
    hostname: string;
    onListen?: (info: { hostname: string; port: number }) => void;
  },
  handler: FetchHandler,
): Promise<{
  addr: { hostname: string; port: number };
  shutdown(): Promise<void>;
}> {
  const server = createServer(async (nodeReq, nodeRes) => {
    const aborted = new AbortController();
    nodeRes.once("close", () => {
      if (!nodeRes.writableFinished) aborted.abort();
    });
    try {
      const request = toWebRequest(nodeReq, aborted.signal);
      if (request === null) {
        nodeRes.writeHead(400, { "content-type": "text/plain" });
        nodeRes.end("Bad Request");
        return;
      }
      await writeWebResponse(await handler(request), nodeRes);
    } catch (err) {
      console.error("[runtime.node] Request handler error:", err);
      if (!nodeRes.headersSent) {
        nodeRes.writeHead(500, { "content-type": "text/plain" });
        nodeRes.end("Internal Server Error");
      } else {
        nodeRes.destroy();
      }
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.hostname, () => {
      server.off("error", reject);
      const address = server.address() as AddressInfo;
      const addr = { hostname: options.hostname, port: address.port };
      options.onListen?.(addr);
      resolve({
        addr,
        shutdown: () =>
          new Promise<void>((done, fail) => {
            server.close((err) => err ? fail(err) : done());
            server.closeIdleConnections();
            // Streams (SSE) that never finish must not keep shutdown waiting.
            setTimeout(() => server.closeAllConnections(), 1000).unref();
          }),
      });
    });
  });
}
