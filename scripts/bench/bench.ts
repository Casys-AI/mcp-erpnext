/**
 * The live test bench: a fake ERPNext, the real mcp-erpnext server wired to it,
 * and one loopback HTTP listener serving the host page and the control API.
 * `Bench.start` returns once everything answers; `stop` leaves no process.
 */
import { BenchError, type BenchErrorBody } from "./errors.ts";
import { describeFault, FakeErp, resolveSeedDate } from "./fake_erp.ts";
import { Journal } from "./journal.ts";
import {
  appsClientMeta,
  type RpcResponse,
  type ServerHandle,
  startServer,
} from "./mcp_server.ts";
import {
  assertUiDependencies,
  assertViewersBuilt,
  BUILT_VIEWERS,
  viewersStaleWarning,
} from "./preflight.ts";
import { PRESETS } from "./host/presets.ts";
import { createRouter } from "./routes.ts";
import { parseToolInputError } from "../../src/tools/errors.ts";
import { UI_VIEWERS } from "../../src/ui/viewers.ts";

const CONFIRM_META = "io.casys/erpnext-write-confirmation";
const RUN_DIR_PATTERN = /^\d{8}T\d{6}Z-\d+$/;
const RUN_DIR_MAX_AGE_MS = 24 * 3600 * 1000;

export interface BenchOptions {
  /** `YYYY-MM-DD` or `today`. */
  seedDate: string;
  seedDateSource: "default" | "flag" | "today";
  /** 0 picks a free port. */
  port: number;
  erpPort: number;
  cache: boolean;
}

export interface ToolCall {
  seq: number;
  /** `page`: the host page on behalf of an app; `control`: the control API. */
  source: "page" | "control";
  name: string;
  arguments: unknown;
  ms: number;
  isError: boolean;
  /** `[tool] CODE:` of the error text, `RPC_<n>` for a protocol error. */
  errorCode: string | null;
  /** Ticket of a write waiting for the app's Approve button. */
  confirmationTicket: string | null;
  result: Record<string, unknown> | null;
}

export interface PageEvent {
  seq: number;
  kind: string;
  data: unknown;
}

function firstText(result: Record<string, unknown> | null): string {
  const content = result?.content;
  if (!Array.isArray(content)) return "";
  const block = content.find((b) => b?.type === "text");
  return typeof block?.text === "string" ? block.text : "";
}

export function toolCallOutcome(response: RpcResponse) {
  const result = response.result ?? null;
  const text = response.error ? response.error.message : firstText(result);
  const isError = Boolean(response.error) || result?.isError === true;
  let errorCode: string | null = null;
  if (isError) {
    errorCode = parseToolInputError(text)?.code ??
      (response.error ? `RPC_${response.error.code}` : "UNCODED_ERROR");
  }
  const meta = result?._meta as Record<string, unknown> | undefined;
  const confirm = meta?.[CONFIRM_META] as { ticket?: unknown } | undefined;
  return {
    isError,
    errorCode,
    confirmationTicket: typeof confirm?.ticket === "string"
      ? confirm.ticket
      : null,
    result: response.error
      ? { rpcError: response.error } as Record<string, unknown>
      : result,
  };
}

async function pruneRunDirs(base: string): Promise<void> {
  try {
    for await (const entry of Deno.readDir(base)) {
      if (!entry.isDirectory || !RUN_DIR_PATTERN.test(entry.name)) continue;
      const stat = await Deno.stat(`${base}/${entry.name}`);
      if (Date.now() - (stat.mtime?.getTime() ?? 0) > RUN_DIR_MAX_AGE_MS) {
        await Deno.remove(`${base}/${entry.name}`, { recursive: true });
      }
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
}

async function bundleHost(
  root: string,
  runDir: string,
): Promise<string> {
  const out = `${runDir}/host.js`;
  let output: Deno.CommandOutput;
  try {
    output = await new Deno.Command("node", {
      args: [
        `${root}/scripts/bench/host/build.mjs`,
        `${root}/scripts/bench/host/host.js`,
        out,
      ],
      clearEnv: true,
      env: {
        PATH: Deno.env.get("PATH") ?? "",
        HOME: Deno.env.get("HOME") ?? "",
      },
      stdout: "null",
      stderr: "piped",
    }).output();
  } catch (error) {
    throw new BenchError(
      "BENCH_SPAWN_FAILED",
      "Cannot start `node` to bundle the host page",
      {
        context: { cause: String(error) },
        recovery: "install Node 20+ and make sure `node` is on PATH",
      },
    );
  }
  if (!output.success) {
    throw new BenchError(
      "BENCH_HOST_BUILD_FAILED",
      "Bundling the host page failed",
      {
        context: {
          stderr: new TextDecoder().decode(output.stderr).slice(-1500),
        },
        recovery: "fix scripts/bench/host/host.js, or reinstall the UI " +
          "dependencies with `cd src/ui && npm ci`",
      },
    );
  }
  return await Deno.readTextFile(out);
}

export class Bench {
  readonly calls = new Journal<ToolCall>(500);
  readonly events = new Journal<PageEvent>(500);
  /** Resolves with an error body when the server dies after the bench was ready. */
  readonly failed: Promise<BenchErrorBody>;
  readonly erp: FakeErp;
  readonly server: ServerHandle;
  readonly options: BenchOptions & { resolvedSeedDate: string };
  readonly assets: { indexHtml: string; hostJs: string };
  readonly runDir: string;
  readonly warnings: Record<string, unknown>[];
  #http: Deno.HttpServer | undefined;
  #port = 0;
  #stopping = false;

  private constructor(parts: {
    erp: FakeErp;
    server: ServerHandle;
    options: Bench["options"];
    assets: Bench["assets"];
    runDir: string;
    warnings: Record<string, unknown>[];
  }) {
    this.erp = parts.erp;
    this.server = parts.server;
    this.options = parts.options;
    this.assets = parts.assets;
    this.runDir = parts.runDir;
    this.failed = parts.server.exited.then(async () => {
      const body: BenchErrorBody = {
        code: "BENCH_SERVER_EXITED",
        message: "The MCP server process exited",
        context: {
          ...(await parts.server.exited),
          logFile: parts.server.logFile,
        },
        recovery: "read logFile, fix the cause, then restart the bench",
      };
      return body;
    });
    this.warnings = parts.warnings;
  }

  get port(): number {
    return this.#port;
  }
  get pageUrl(): string {
    return `http://127.0.0.1:${this.#port}/`;
  }
  get controlUrl(): string {
    return `http://127.0.0.1:${this.#port}/control`;
  }

  static async start(options: BenchOptions): Promise<Bench> {
    const root = decodeURIComponent(
      new URL("../..", import.meta.url).pathname,
    ).replace(/\/$/, "");
    const resolvedSeedDate = resolveSeedDate(options.seedDate);
    await assertViewersBuilt(root);
    await assertUiDependencies(root);

    const runBase = `${root}/scripts/bench/.run`;
    await Deno.mkdir(runBase, { recursive: true });
    await pruneRunDirs(runBase);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(
      /\.\d+Z$/,
      "Z",
    );
    const runDir = `${runBase}/${stamp}-${Deno.pid}`;
    await Deno.mkdir(runDir, { recursive: true });

    const hostJs = await bundleHost(root, runDir);
    const indexHtml = await Deno.readTextFile(
      `${root}/scripts/bench/host/index.html`,
    );
    const warning = await viewersStaleWarning(root);

    const erp = FakeErp.start({
      seedDate: resolvedSeedDate,
      port: options.erpPort || undefined,
    });
    let server: ServerHandle | undefined;
    let bench: Bench | undefined;
    try {
      server = await startServer({
        root,
        erpPort: erp.port,
        runDir,
        cache: options.cache,
      });
      await Bench.#awaitReady(server, runDir);
      bench = new Bench({
        erp,
        server,
        options: { ...options, resolvedSeedDate },
        assets: { indexHtml, hostJs },
        runDir,
        warnings: warning ? [warning] : [],
      });
      await bench.#listen(options.port);
      return bench;
    } catch (error) {
      if (bench) await bench.stop();
      else {
        await server?.stop();
        await erp.close();
      }
      throw error;
    }
  }

  /** The server answers `tools/list` with `execute`, and serves the Code Mode view. */
  static async #awaitReady(server: ServerHandle, runDir: string) {
    const startFailed = (why: string, context: Record<string, unknown>) =>
      new BenchError("BENCH_SERVER_START_FAILED", why, {
        context: { ...context, logFile: `${runDir}/server.log` },
        recovery: "read logFile; the server must list `execute` and serve " +
          "ui://mcp-erpnext/code-mode/v3 (is `deno task ui:build` current?)",
      });
    const listed = await server.request("tools/list", {
      _meta: appsClientMeta(),
    });
    const tools = (listed.result?.tools ?? []) as Array<{ name: string }>;
    if (!tools.some((tool) => tool.name === "execute")) {
      throw startFailed("The server does not list the `execute` tool", {
        toolCount: tools.length,
        rpcError: listed.error,
      });
    }
    const view = await server.request("resources/read", {
      uri: "ui://mcp-erpnext/code-mode/v3",
      _meta: appsClientMeta(),
    });
    const contents = view.result?.contents as
      | Array<{ text?: string }>
      | undefined;
    if (!contents?.[0]?.text) {
      throw startFailed("The server does not serve the Code Mode view", {
        rpcError: view.error,
      });
    }
  }

  async #listen(port: number) {
    const handler = createRouter(this);
    try {
      this.#http = Deno.serve(
        { hostname: "127.0.0.1", port, onListen: () => {} },
        handler,
      );
    } catch (error) {
      if (error instanceof Deno.errors.AddrInUse) {
        throw new BenchError(
          "BENCH_PORT_IN_USE",
          `Port ${port} is already in use`,
          {
            context: { listener: "bench", port },
            recovery: "omit --port to let the bench pick a free port, or " +
              "stop the process that holds it",
          },
        );
      }
      throw error;
    }
    this.#port = (this.#http.addr as Deno.NetAddr).port;
  }

  readyInfo(): Record<string, unknown> {
    return {
      status: "ready",
      pageUrl: this.pageUrl,
      controlUrl: this.controlUrl,
      erpUrl: this.erp.url,
      seedDate: this.options.resolvedSeedDate,
      seedDateSource: this.options.seedDateSource,
      serverCache: this.options.cache,
      viewers: [...UI_VIEWERS],
      app: "code-mode",
      presets: Object.keys(PRESETS),
      pid: Deno.pid,
      serverPid: this.server.pid,
      runDir: this.runDir,
      serverLog: this.server.logFile,
      docs: "scripts/bench/README.md",
      warnings: this.warnings,
    };
  }

  status(): Record<string, unknown> {
    return {
      status: "ready",
      pageUrl: this.pageUrl,
      controlUrl: this.controlUrl,
      seedDate: this.options.resolvedSeedDate,
      seedDateSource: this.options.seedDateSource,
      serverCache: this.options.cache,
      viewers: [...BUILT_VIEWERS],
      server: {
        pid: this.server.pid,
        strayStdoutLines: this.server.strayStdout.length,
        unansweredServerRequests: this.server.serverRequests,
        logFile: this.server.logFile,
      },
      erp: {
        url: this.erp.url,
        documents: this.erp.counts(),
        fault: describeFault(this.erp.fault),
        lastRequestSeq: this.erp.requests.last,
      },
      lastCallSeq: this.calls.last,
      lastEventSeq: this.events.last,
      warnings: this.warnings,
    };
  }

  /** Call a tool on the real server and journal it. */
  async callTool(
    source: ToolCall["source"],
    name: string,
    args: unknown,
  ): Promise<ToolCall> {
    const started = performance.now();
    const response = await this.server.request("tools/call", {
      name,
      arguments: args ?? {},
      _meta: appsClientMeta(),
    });
    return this.calls.push({
      source,
      name,
      arguments: args ?? {},
      ms: Math.round(performance.now() - started),
      ...toolCallOutcome(response),
    });
  }

  /** Reseed the ERP and clear every log. */
  reset(): void {
    this.erp.reset();
    this.calls.clear();
    this.events.clear();
  }

  async stop(): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    await this.#http?.shutdown();
    await this.server.stop();
    await this.erp.close();
  }
}
