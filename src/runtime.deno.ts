/**
 * Runtime adapter — Deno implementation
 *
 * Abstracts Deno-specific APIs behind platform-agnostic functions.
 * Selected automatically by runtime.ts (the selector) when running under Deno.
 *
 * @see runtime.node.ts for the Node.js implementation
 * @module lib/erpnext/src/runtime.deno
 */

// ─── Environment ─────────────────────────────────────────

export function env(key: string): string | undefined {
  return Deno.env.get(key);
}

// ─── File System ─────────────────────────────────────────

export async function readTextFile(path: string): Promise<string> {
  return await Deno.readTextFile(path);
}

export function statSync(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

export function readDirSync(path: string): string[] {
  const entries: string[] = [];
  for (const entry of Deno.readDirSync(path)) {
    if (entry.isDirectory) {
      entries.push(entry.name);
    }
  }
  return entries;
}

// ─── Process ─────────────────────────────────────────────

export function getArgs(): string[] {
  return Deno.args;
}

export function exit(code: number): never {
  Deno.exit(code);
}

export function onSignal(signal: string, handler: () => void): void {
  Deno.addSignalListener(signal as Deno.Signal, handler);
}

// ─── Permissions ─────────────────────────────────────────

/**
 * Current state of the network permission for `host` ("hostname:port").
 * Read-only query: never prompts. Fails open ("granted") when the permission
 * API is unavailable (exotic runtimes): a later failure is then reported at
 * read time by a structured error instead of silently hiding features.
 */
export function netPermission(host: string): "granted" | "denied" | "prompt" {
  try {
    return Deno.permissions.querySync({ name: "net", host }).state;
  } catch {
    return "granted";
  }
}

// ─── HTTP ────────────────────────────────────────────────

/**
 * Serve a Web-standard handler. The `Host` header reaches the handler exactly
 * as the client sent it. Resolves once listening; rejects if the bind fails.
 */
export function serve(
  options: {
    port: number;
    hostname: string;
    onListen?: (info: { hostname: string; port: number }) => void;
  },
  handler: (req: Request) => Response | Promise<Response>,
): Promise<{
  addr: { hostname: string; port: number };
  shutdown(): Promise<void>;
}> {
  try {
    const server = Deno.serve(
      {
        port: options.port,
        hostname: options.hostname,
        onListen: (info) => {
          options.onListen?.({ hostname: info.hostname, port: info.port });
        },
      },
      (req) => handler(req),
    );
    return Promise.resolve({
      addr: {
        hostname: server.addr.hostname,
        port: server.addr.port,
      },
      shutdown: () => server.shutdown(),
    });
  } catch (err) {
    return Promise.reject(err);
  }
}
