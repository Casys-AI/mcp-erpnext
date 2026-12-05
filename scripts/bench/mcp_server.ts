/**
 * The real mcp-erpnext server, as a child process over stdio (the way Claude
 * Desktop runs it), wired to the bench's fake ERP and nothing else.
 *
 * Safe by construction:
 * - the child environment is built here from scratch (`clearEnv`): nothing of
 *   the caller's environment, flags or .env reaches it;
 * - the ERP URL and the keys are the bench's own; the keys are made up;
 * - the child can only open sockets to the fake ERP (`--allow-net`);
 * - it can only read the sources it runs, the engine file and (for a local
 *   Compose checkout) the Compose source that Code Mode programs need
 *   (`sandboxReadGrants`), and write only its snippet folder;
 * - `--no-prompt`: a missing permission fails, it never asks.
 */
import { BenchError } from "./errors.ts";
import { sandboxReadGrants } from "./sandbox_access.ts";
import { FAKE_API_KEY, FAKE_API_SECRET } from "./seed.ts";

export const PROTOCOL_VERSION = "2026-07-28";
const APP_MIME = "text/html;profile=mcp-app";

export interface RpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export interface ServerOptions {
  /** Repository root. */
  root: string;
  erpPort: number;
  /** Per-run folder: `server.log` and `snippets/` live there. */
  runDir: string;
  /** Keep the server's own read cache (off by default: a change shows at once). */
  cache: boolean;
  /** Server mode; `code-mode` (the bench default) or `standard` (typed tools). */
  mode?: "code-mode" | "standard";
}

export interface ServerHandle {
  readonly pid: number;
  readonly logFile: string;
  /** Resolves when the child exits, whatever the reason. */
  readonly exited: Promise<{ code: number; signal: string | null }>;
  /** Non-JSON lines the child wrote on stdout (stdout must carry only MCP). */
  readonly strayStdout: string[];
  readonly serverRequests: number;
  request(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<RpcResponse>;
  stop(): Promise<void>;
}

/** The only variables the child may read; the bench sets all of them. */
const CHILD_ENV_ALLOW = [
  "ERPNEXT_*",
  "MCP_*",
  "HOME",
  "XDG_STATE_HOME",
  "LOCALAPPDATA",
  "TZ",
  "NODE_ENV",
  "NODE_DISABLE_COLORS",
  "DENO_DEPLOY_TOKEN",
].join(",");

/** Variables Deno itself needs to find its module cache; copied when present. */
const CACHE_ENV = ["HOME", "DENO_DIR", "XDG_CACHE_HOME", "LOCALAPPDATA"];

export function appsClientMeta(): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
    "io.modelcontextprotocol/clientCapabilities": {
      extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [APP_MIME] } },
    },
  };
}

async function tail(path: string, chars = 1500): Promise<string> {
  try {
    const text = await Deno.readTextFile(path);
    return text.slice(-chars);
  } catch {
    return "";
  }
}

export async function startServer(
  options: ServerOptions,
): Promise<ServerHandle> {
  const { root, erpPort, runDir } = options;
  const snippets = `${runDir}/snippets`;
  const logFile = `${runDir}/server.log`;
  await Deno.mkdir(snippets, { recursive: true });
  const sandboxReads = await sandboxReadGrants(root);

  const env: Record<string, string> = {
    ERPNEXT_URL: `http://127.0.0.1:${erpPort}`,
    ERPNEXT_API_KEY: FAKE_API_KEY,
    ERPNEXT_API_SECRET: FAKE_API_SECRET,
    MCP_SNIPPETS_DIR: snippets,
    MCP_CACHE_ENABLED: options.cache ? "true" : "false",
    TZ: "UTC",
  };
  for (const key of CACHE_ENV) {
    const value = Deno.env.get(key);
    if (value !== undefined) env[key] = value;
  }

  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command("deno", {
      args: [
        "run",
        "--no-prompt",
        "--no-lock",
        `--config=${root}/deno.json`,
        `--allow-net=127.0.0.1:${erpPort}`,
        `--allow-read=${root}/src,${root}/skills,${root}/server.ts,${root}/deno.json,${snippets},${
          sandboxReads.join(",")
        }`,
        `--allow-write=${snippets}`,
        `--allow-env=${CHILD_ENV_ALLOW}`,
        `${root}/server.ts`,
        `--mode=${options.mode ?? "code-mode"}`,
      ],
      cwd: root,
      clearEnv: true,
      env,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
  } catch (error) {
    throw new BenchError(
      "BENCH_SPAWN_FAILED",
      "Cannot start the `deno` executable for the server",
      {
        context: { cause: String(error) },
        recovery: "make sure `deno` is on PATH (the bench ran through it)",
      },
    );
  }

  const log = await Deno.open(logFile, {
    create: true,
    write: true,
    truncate: true,
  });
  void child.stderr.pipeTo(log.writable).catch(() => {});

  const pending = new Map<
    number,
    { resolve: (r: RpcResponse) => void; reject: (e: Error) => void }
  >();
  const strayStdout: string[] = [];
  let serverRequests = 0;
  let nextId = 0;
  let exitedAlready = false;
  const writer = child.stdin.getWriter();
  const encoder = new TextEncoder();
  const send = (message: unknown) =>
    writer.write(encoder.encode(JSON.stringify(message) + "\n"));

  const exited = child.status.then(({ code, signal }) => {
    exitedAlready = true;
    return { code, signal: signal ?? null };
  });
  const serverExited = async () =>
    new BenchError("BENCH_SERVER_EXITED", "The MCP server process exited", {
      context: { ...(await exited), logFile, stderrTail: await tail(logFile) },
      recovery: "read logFile, fix the cause, then restart the bench",
    });
  void exited.then(async () => {
    const error = await serverExited();
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  });

  void (async () => {
    let buffer = "";
    for await (
      const chunk of child.stdout.pipeThrough(new TextDecoderStream())
    ) {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line);
        } catch {
          strayStdout.push(line.slice(0, 300));
          continue;
        }
        if (typeof message.method === "string") {
          // The bench client offers no server-to-client capability.
          if (message.id !== undefined) {
            serverRequests++;
            void send({
              jsonrpc: "2.0",
              id: message.id,
              error: {
                code: -32601,
                message: "The bench client handles no server requests",
              },
            }).catch(() => {});
          }
          continue;
        }
        const entry = pending.get(message.id as number);
        if (entry) {
          pending.delete(message.id as number);
          entry.resolve(message as unknown as RpcResponse);
        }
      }
    }
  })();

  return {
    pid: child.pid,
    logFile,
    exited,
    strayStdout,
    get serverRequests() {
      return serverRequests;
    },
    async request(method, params = {}, timeoutMs = 60_000) {
      if (exitedAlready) throw await serverExited();
      const id = ++nextId;
      const answer = new Promise<RpcResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            new BenchError(
              "BENCH_SERVER_TIMEOUT",
              `No answer to ${method} within ${timeoutMs} ms`,
              {
                context: { method, timeoutMs, logFile },
                recovery: "read logFile; the server may be stuck on the ERP",
              },
            ),
          );
        }, timeoutMs);
        pending.set(id, {
          resolve: (r) => {
            clearTimeout(timer);
            resolve(r);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
      });
      await send({ jsonrpc: "2.0", id, method, params });
      return await answer;
    },
    async stop() {
      if (exitedAlready) return;
      // Closing stdin ends a stdio server; the signals are the fallback.
      await writer.close().catch(() => {});
      const grace = (ms: number) =>
        Promise.race([exited, new Promise((r) => setTimeout(r, ms))]);
      await grace(1500);
      if (!exitedAlready) {
        child.kill("SIGTERM");
        await grace(2000);
      }
      if (!exitedAlready) {
        child.kill("SIGKILL");
        await exited;
      }
    },
  };
}
