/**
 * HTTP surface of the bench, on 127.0.0.1 only:
 *
 *   GET  /, /host.js            the host page
 *   POST /rpc                   the page's calls to the real server
 *   /control/...                the JSON control API (see README.md)
 *
 * Every control answer is `{ ok: true, ... }` or
 * `{ ok: false, error: { code, message, context, recovery } }`.
 */
import { BenchError, httpStatusOf, isBenchError } from "./errors.ts";
import { describeFault, type Fault } from "./fake_erp.ts";
import type { Bench, ToolCall } from "./bench.ts";
import { appsClientMeta } from "./mcp_server.ts";

const MAX_WAIT_MS = 60_000;
const DEFAULT_MAX_CHARS = 2000;
/** Methods the page may forward to the server. */
const PAGE_METHODS = new Set([
  "tools/call",
  "tools/list",
  "resources/read",
  "resources/list",
]);

const badRequest = (
  message: string,
  context: Record<string, unknown>,
  recovery: string,
) => new BenchError("CONTROL_BAD_REQUEST", message, { context, recovery });

function reply(body: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function errorReply(error: unknown): Response {
  if (isBenchError(error)) {
    return reply(
      { ok: false, error: error.toJSON() },
      httpStatusOf(error.code),
    );
  }
  return reply({
    ok: false,
    error: {
      code: "BENCH_INTERNAL_ERROR",
      message: String(error),
      context: {},
      recovery: "read the bench's stderr; this is a bug in the bench",
    },
  }, 500);
}

async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw badRequest(
      "POST bodies must be JSON",
      { contentType: type },
      "send `content-type: application/json`",
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw badRequest("The body is not valid JSON", {}, "send a JSON object");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest(
      "The body must be a JSON object",
      {},
      "send a JSON object",
    );
  }
  return body as Record<string, unknown>;
}

function intParam(
  url: URL,
  key: string,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const raw = url.searchParams.get(key);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw badRequest(
      `Query parameter ${key} must be an integer between 0 and ${max}`,
      { key, received: raw },
      `pass ${key}=<integer>`,
    );
  }
  return value;
}

function text(value: unknown, key: string): string {
  if (typeof value !== "string" || value === "") {
    throw badRequest(
      `\`${key}\` must be a non-empty string`,
      { key, received: typeof value },
      `send ${key} as a string`,
    );
  }
  return value;
}

/** Shrink long strings so a call list stays readable; `full=1` keeps everything. */
function shrink(value: unknown, maxChars: number): unknown {
  if (typeof value === "string") {
    return value.length > maxChars
      ? `${value.slice(0, maxChars)}… [${value.length - maxChars} more chars]`
      : value;
  }
  if (Array.isArray(value)) return value.map((v) => shrink(v, maxChars));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, shrink(v, maxChars)]),
    );
  }
  return value;
}

function presentCall(call: ToolCall, full: boolean, maxChars: number) {
  if (full) return call;
  const { result, ...rest } = call;
  if (!result) return { ...rest, result };
  // The viewer metadata is large and rarely what a check is about.
  const { structuredContent: _structured, ...kept } = result;
  const meta = result._meta as Record<string, unknown> | undefined;
  return {
    ...rest,
    result: shrink({
      ...kept,
      ...(meta ? { _meta: Object.keys(meta) } : {}),
    }, maxChars),
  };
}

function parseFault(body: Record<string, unknown>): Fault | null {
  const mode = body.mode;
  if (mode === "off") return null;
  if (mode !== "fail" && mode !== "slow") {
    throw badRequest(
      "`mode` must be fail, slow or off",
      { received: mode },
      'send {"mode":"fail"}, {"mode":"slow","delayMs":3000} or {"mode":"off"}',
    );
  }
  const number = (key: string, fallback: number, min: number, max: number) => {
    const value = body[key] ?? fallback;
    if (
      !Number.isInteger(value) || (value as number) < min ||
      (value as number) > max
    ) {
      throw badRequest(
        `\`${key}\` must be an integer between ${min} and ${max}`,
        { key, received: body[key] },
        `send ${key} as an integer`,
      );
    }
    return value as number;
  };
  const optionalText = (key: string) =>
    body[key] === undefined ? undefined : text(body[key], key);
  return {
    mode,
    status: number("status", 500, 400, 599),
    delayMs: number("delayMs", 2000, 1, 60_000),
    method: optionalText("method"),
    pathPrefix: optionalText("pathPrefix"),
    remaining: body.remaining === undefined
      ? undefined
      : number("remaining", 1, 1, 1_000_000),
  };
}

/** Blocks DNS rebinding: only a client that addressed the bench by IP or localhost gets in. */
function checkHost(req: Request, bench: Bench) {
  const host = req.headers.get("host") ?? "";
  const allowed = [`127.0.0.1:${bench.port}`, `localhost:${bench.port}`];
  if (!allowed.includes(host)) {
    throw new BenchError(
      "CONTROL_FORBIDDEN_HOST",
      "The Host header is not the bench's loopback address",
      {
        context: { host, allowed },
        recovery: `address the bench as http://127.0.0.1:${bench.port}`,
      },
    );
  }
}

async function control(
  req: Request,
  url: URL,
  bench: Bench,
): Promise<Response> {
  const route = `${req.method} ${url.pathname.replace(/\/$/, "")}`;
  switch (route) {
    case "GET /control/status":
      return reply({ ok: true, ...bench.status() });

    case "POST /control/doc/change": {
      const body = await jsonBody(req);
      const set = body.set;
      if (
        !set || typeof set !== "object" || Array.isArray(set) ||
        Object.keys(set).length === 0
      ) {
        throw badRequest(
          "`set` must be a non-empty object of fields",
          { received: typeof set },
          'send {"doctype":"Sales Invoice","name":"...","set":{"grand_total":777}}',
        );
      }
      const doctype = text(body.doctype, "doctype");
      const name = text(body.name, "name");
      return reply({
        ok: true,
        doctype,
        name,
        ...bench.erp.change(doctype, name, set as Record<string, unknown>),
      });
    }

    case "GET /control/doc": {
      const doctype = text(url.searchParams.get("doctype"), "doctype");
      const name = text(url.searchParams.get("name"), "name");
      const doc = bench.erp.document(doctype, name);
      if (!doc) {
        throw new BenchError(
          "CONTROL_NOT_FOUND",
          `${doctype} ${name} does not exist`,
          {
            context: { doctype, name },
            recovery: "check the doctype and name in /control/status documents",
          },
        );
      }
      return reply({ ok: true, doc });
    }

    case "POST /control/fault": {
      const fault = parseFault(await jsonBody(req));
      bench.erp.setFault(fault);
      return reply({ ok: true, fault: describeFault(bench.erp.fault) });
    }

    case "POST /control/reset":
      bench.reset();
      return reply({ ok: true, seedDate: bench.options.resolvedSeedDate });

    case "GET /control/erp/requests": {
      const since = intParam(url, "since", 0);
      const requests = await bench.erp.requests.wait(
        since,
        intParam(url, "wait", 0, MAX_WAIT_MS),
      );
      return reply({
        ok: true,
        next: requests.at(-1)?.seq ?? since,
        requests,
      });
    }

    case "GET /control/calls": {
      const since = intParam(url, "since", 0);
      const calls = await bench.calls.wait(
        since,
        intParam(url, "wait", 0, MAX_WAIT_MS),
      );
      const full = url.searchParams.get("full") === "1";
      const maxChars = intParam(url, "maxChars", DEFAULT_MAX_CHARS);
      return reply({
        ok: true,
        next: calls.at(-1)?.seq ?? since,
        calls: calls.map((call) => presentCall(call, full, maxChars)),
      });
    }

    case "GET /control/events": {
      const since = intParam(url, "since", 0);
      const events = await bench.events.wait(
        since,
        intParam(url, "wait", 0, MAX_WAIT_MS),
      );
      return reply({ ok: true, next: events.at(-1)?.seq ?? since, events });
    }

    case "POST /control/tool": {
      const body = await jsonBody(req);
      const name = text(body.name, "name");
      const args = body.arguments ?? {};
      if (typeof args !== "object" || Array.isArray(args) || args === null) {
        throw badRequest(
          "`arguments` must be an object",
          { received: typeof args },
          "send arguments as a JSON object",
        );
      }
      const call = await bench.callTool("control", name, args);
      return reply({
        ok: true,
        call: presentCall(call, body.full === true, DEFAULT_MAX_CHARS),
      });
    }
  }
  throw new BenchError(
    "CONTROL_UNKNOWN_ROUTE",
    `No control route ${route}`,
    {
      context: { route },
      recovery: "see scripts/bench/README.md for the routes",
    },
  );
}

/** The page's `POST /rpc`: forwards to the real server and journals what matters. */
async function rpc(req: Request, bench: Bench): Promise<Response> {
  const body = await jsonBody(req);
  const method = text(body.method, "method");
  const params = (body.params ?? {}) as Record<string, unknown>;
  if (method === "bench/event") {
    bench.events.push({
      kind: text(params.kind, "kind"),
      data: params.data ?? null,
    });
    return reply({ result: {} });
  }
  if (!PAGE_METHODS.has(method)) {
    throw badRequest(
      `The page may not call ${method}`,
      { method, allowed: [...PAGE_METHODS] },
      "call one of the allowed methods",
    );
  }
  if (method === "tools/call") {
    const call = await bench.callTool(
      "page",
      text(params.name, "name"),
      params.arguments ?? {},
    );
    return reply(
      call.result && !(call.result as Record<string, unknown>).rpcError
        ? { result: call.result }
        : { error: (call.result as Record<string, unknown>).rpcError },
    );
  }
  const response = await bench.server.request(method, {
    ...params,
    _meta: appsClientMeta(),
  });
  return reply(
    response.error ? { error: response.error } : { result: response.result },
  );
}

export function createRouter(bench: Bench) {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    try {
      checkHost(req, bench);
      if (url.pathname.startsWith("/control")) {
        return await control(req, url, bench);
      }
      if (req.method === "POST" && url.pathname === "/rpc") {
        return await rpc(req, bench);
      }
      if (req.method === "GET" && url.pathname === "/") {
        return new Response(bench.assets.indexHtml, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }
      if (req.method === "GET" && url.pathname === "/host.js") {
        return new Response(bench.assets.hostJs, {
          headers: {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }
      throw new BenchError(
        "CONTROL_UNKNOWN_ROUTE",
        `No route ${req.method} ${url.pathname}`,
        {
          context: { route: `${req.method} ${url.pathname}` },
          recovery: "see scripts/bench/README.md for the routes",
        },
      );
    } catch (error) {
      return errorReply(error);
    }
  };
}
