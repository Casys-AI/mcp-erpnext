/**
 * Fake ERPNext (Frappe REST imitation) for the bench. Loopback only, no file or
 * env access, no outbound request. Its data is made up and deterministic; the
 * only credentials it accepts are the made-up ones in `seed.ts`.
 *
 * Frappe surface: list, get, update on `/api/resource/<doctype>[/<name>]`,
 * `frappe.client.get_count`, `.submit` (417 TimestampMismatchError when
 * `doc.modified` differs) and `.cancel`. Anything else answers 404.
 */
import { BenchError } from "./errors.ts";
import { Journal } from "./journal.ts";
import {
  buildSeed,
  type Clock,
  createClock,
  type Doc,
  FAKE_API_KEY,
  FAKE_API_SECRET,
  isoDate,
  parseSeedDate,
} from "./seed.ts";

export interface Fault {
  /** `fail` answers with `status` instead of the real answer; `slow` delays it. */
  mode: "fail" | "slow";
  status: number;
  delayMs: number;
  /** Only requests with this HTTP method (any when omitted). */
  method?: string;
  /** Only request paths starting with this prefix (any `/api/` path when omitted). */
  pathPrefix?: string;
  /** Number of matching requests left to affect; unlimited when omitted. */
  remaining?: number;
}

/** The fault as it applies: only the fields of its mode, every default filled in. */
export interface EffectiveFault {
  mode: "fail" | "slow";
  /** `fail` only: the HTTP status the ERP answers with. */
  status?: number;
  /** `slow` only: how long each affected request waits before its real answer. */
  delayMs?: number;
  /** Only this HTTP method is affected; `null` means every method. */
  method: string | null;
  /** Only paths starting with this are affected (`/api/` unless set). */
  pathPrefix: string;
  /** Matching requests still to affect; `null` means unlimited. */
  remaining: number | null;
}

export function describeFault(fault: Fault | null): EffectiveFault | null {
  if (!fault) return null;
  return {
    mode: fault.mode,
    ...(fault.mode === "fail"
      ? { status: fault.status }
      : { delayMs: fault.delayMs }),
    method: fault.method?.toUpperCase() ?? null,
    pathPrefix: fault.pathPrefix ?? "/api/",
    remaining: fault.remaining ?? null,
  };
}

export interface ErpRequest {
  seq: number;
  method: string;
  path: string;
  query: Record<string, string>;
  status: number;
  ms: number;
  /** What the active fault did to this request. */
  fault: "failed" | "delayed" | null;
  /** The request carried the made-up token. */
  authorized: boolean;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly excType: string,
    message: string,
  ) {
    super(message);
  }
}

const EXPECTED_AUTH = `token ${FAKE_API_KEY}:${FAKE_API_SECRET}`;
const RESERVED_FIELDS = new Set(["name", "doctype", "creation", "owner"]);
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

// ── Query engine ────────────────────────────────────────────────────────────

const bareField = (key: string) =>
  key.replace(/`/g, "").replace(/^tab[^.]*\./, "");

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const left = String(a), right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function like(value: unknown, pattern: string): boolean {
  const source = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/%/g, ".*").replace(/_/g, ".");
  return new RegExp(`^${source}$`, "i").test(String(value ?? ""));
}

function matches(doc: Doc, filter: unknown[]): boolean {
  // [field, op, value] or [doctype, field, op, value]
  const [field, op, value] = filter.length >= 4 ? filter.slice(1) : filter;
  const actual = doc[bareField(String(field))];
  const list = () => Array.isArray(value) ? value : String(value).split(",");
  switch (String(op).toLowerCase()) {
    case "=":
      return actual == value;
    case "!=":
      return actual != value;
    case ">":
      return compare(actual, value) > 0;
    case "<":
      return compare(actual, value) < 0;
    case ">=":
      return compare(actual, value) >= 0;
    case "<=":
      return compare(actual, value) <= 0;
    case "like":
      return like(actual, String(value));
    case "not like":
      return !like(actual, String(value));
    case "in":
      return list().some((x) => x == actual);
    case "not in":
      return !list().some((x) => x == actual);
    case "is":
      return String(value).toLowerCase() === "set"
        ? actual !== null && actual !== undefined && actual !== ""
        : actual === null || actual === undefined || actual === "";
    case "between":
      return Array.isArray(value) && compare(actual, value[0]) >= 0 &&
        compare(actual, value[1]) <= 0;
    default:
      throw new HttpError(
        417,
        "ValidationError",
        `Unsupported filter operator ${op}`,
      );
  }
}

function parseJsonParam<T>(raw: string | null, fallback: T): T {
  if (raw === null || raw === "") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(
      417,
      "ValidationError",
      `Invalid JSON parameter: ${raw.slice(0, 80)}`,
    );
  }
}

// ── The fake ────────────────────────────────────────────────────────────────

export class FakeErp {
  readonly requests = new Journal<ErpRequest>();
  readonly seedDate: string;
  readonly port: number;
  #store = new Map<string, Map<string, Doc>>();
  #clock;
  #seed: (seedDate: string, clock: Clock) => Doc[];
  #fault: Fault | null = null;
  #server: Deno.HttpServer;

  private constructor(
    seedDate: string,
    server: Deno.HttpServer,
    port: number,
    seed: (seedDate: string, clock: Clock) => Doc[],
  ) {
    this.seedDate = seedDate;
    this.#seed = seed;
    this.#clock = createClock(seedDate);
    this.#server = server;
    this.port = port;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Bind 127.0.0.1 (`port` 0 picks a free one) and serve the seeded data. */
  static start(
    options: {
      seedDate: string;
      port?: number;
      /** Documents to serve; the bench seed when omitted. */
      seed?: (seedDate: string, clock: Clock) => Doc[];
    },
  ): FakeErp {
    if (!parseSeedDate(options.seedDate)) {
      throw new BenchError(
        "BENCH_BAD_ARGUMENT",
        `Invalid seed date ${options.seedDate}`,
        {
          context: { received: options.seedDate },
          recovery: "use a real calendar date as YYYY-MM-DD, or `today`",
        },
      );
    }
    const holder: { erp?: FakeErp } = {};
    let server: Deno.HttpServer;
    try {
      server = Deno.serve(
        { hostname: "127.0.0.1", port: options.port ?? 0, onListen: () => {} },
        (req) => holder.erp!.#serve(req),
      );
    } catch (error) {
      if (error instanceof Deno.errors.AddrInUse) {
        throw new BenchError(
          "BENCH_PORT_IN_USE",
          `Port ${options.port} is already in use`,
          {
            context: { listener: "fake-erp", port: options.port },
            recovery: "omit --erp-port to let the bench pick a free port",
          },
        );
      }
      throw error;
    }
    const erp = new FakeErp(
      options.seedDate,
      server,
      (server.addr as Deno.NetAddr).port,
      options.seed ?? buildSeed,
    );
    holder.erp = erp;
    erp.reset();
    return erp;
  }

  async close(): Promise<void> {
    await this.#server.shutdown();
  }

  /** Reseed, restart the logical clock, clear the fault and the request log. */
  reset(): void {
    this.#store = new Map();
    this.#clock.reset();
    this.#fault = null;
    this.requests.clear();
    for (const doc of this.#seed(this.seedDate, this.#clock)) this.#put(doc);
  }

  #put(doc: Doc) {
    let table = this.#store.get(doc.doctype);
    if (!table) this.#store.set(doc.doctype, table = new Map());
    table.set(doc.name, doc);
    // Child rows are documents of their own; they share the parent's objects.
    const rows = doc.items;
    if (Array.isArray(rows)) {
      for (const row of rows as Doc[]) {
        this.#put(row);
      }
    }
  }

  counts(): Record<string, number> {
    return Object.fromEntries(
      [...this.#store].map(([doctype, table]) => [doctype, table.size]),
    );
  }

  get fault(): Fault | null {
    return this.#fault;
  }

  setFault(fault: Fault | null): void {
    this.#fault = fault ? { ...fault } : null;
  }

  /** The document as stored, or `undefined`. */
  document(doctype: string, name: string): Doc | undefined {
    return this.#store.get(doctype)?.get(name);
  }

  /**
   * Edit a document as another user would: merge raw fields, bump `modified`,
   * set `modified_by`. No other side effect. Returns the before/after stamps.
   */
  change(doctype: string, name: string, set: Record<string, unknown>) {
    const doc = this.document(doctype, name);
    if (!doc) {
      throw new BenchError(
        "CONTROL_NOT_FOUND",
        `${doctype} ${name} does not exist`,
        {
          context: {
            doctype,
            name,
            known: [...(this.#store.get(doctype)?.keys() ?? [])].slice(0, 20),
          },
          recovery:
            "read /control/status or list the doctype through a tool for valid names",
        },
      );
    }
    const reserved = Object.keys(set).filter((key) => RESERVED_FIELDS.has(key));
    if (reserved.length > 0) {
      throw new BenchError(
        "CONTROL_BAD_REQUEST",
        `Fields ${reserved.join(", ")} cannot be changed`,
        {
          context: { reserved },
          recovery: "remove those fields from `set`",
        },
      );
    }
    const before = String(doc.modified);
    Object.assign(doc, set);
    doc.modified = this.#clock.stamp();
    doc.modified_by = "someone.else@example.test";
    return { modifiedBefore: before, modifiedAfter: String(doc.modified) };
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────

  async #serve(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const started = performance.now();
    let faulted: ErpRequest["fault"] = null;
    let response: Response;
    try {
      const fault = this.#matchingFault(req.method, url.pathname);
      if (fault) {
        if (fault.mode === "slow") {
          faulted = "delayed";
          await new Promise((resolve) => setTimeout(resolve, fault.delayMs));
          response = await this.#route(req, url);
        } else {
          faulted = "failed";
          throw new HttpError(
            fault.status,
            "ServerError",
            "Injected failure (bench fault)",
          );
        }
      } else response = await this.#route(req, url);
    } catch (error) {
      response = error instanceof HttpError
        ? json({
          exc_type: error.excType,
          exc: `Traceback (fake): ${error.excType}: ${error.message}`,
          _server_messages: JSON.stringify([
            JSON.stringify({ message: error.message, indicator: "red" }),
          ]),
        }, error.status)
        : json({ exc_type: "ServerError", message: String(error) }, 500);
    }
    if (url.pathname.startsWith("/api/")) {
      this.requests.push({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        status: response.status,
        ms: Math.round(performance.now() - started),
        fault: faulted,
        authorized: req.headers.get("authorization") === EXPECTED_AUTH,
      });
    }
    return response;
  }

  #matchingFault(method: string, path: string): Fault | null {
    const fault = this.#fault;
    if (!fault || !path.startsWith("/api/")) return null;
    if (fault.method && fault.method.toUpperCase() !== method) return null;
    if (fault.pathPrefix && !path.startsWith(fault.pathPrefix)) return null;
    if (fault.remaining !== undefined) {
      if (fault.remaining <= 0) return null;
      fault.remaining--;
    }
    return fault;
  }

  async #route(req: Request, url: URL): Promise<Response> {
    if (url.pathname === "/health") return new Response("ok");
    if (req.headers.get("authorization") !== EXPECTED_AUTH) {
      return json({
        exc_type: "AuthenticationError",
        message: "Invalid or missing bench API token",
      }, 401);
    }
    const q = url.searchParams;
    const resource = url.pathname.match(
      /^\/api\/resource\/([^/]+)(?:\/(.+))?$/,
    );
    if (resource) {
      const doctype = decodeURIComponent(resource[1]);
      const name = resource[2] ? decodeURIComponent(resource[2]) : undefined;
      if (req.method === "GET" && !name) {
        return json({ data: this.#list(doctype, q) });
      }
      if (req.method === "GET" && name) {
        return json({ data: this.#load(doctype, name) });
      }
      if (req.method === "PUT" && name) {
        const doc = this.#load(doctype, name);
        const body = (await req.json()) as Record<string, unknown>;
        const patch = (body.data ?? body) as Record<string, unknown>;
        for (const [key, value] of Object.entries(patch)) {
          if (!RESERVED_FIELDS.has(key) && key !== "docstatus") {
            doc[key] = value;
          }
        }
        doc.modified = this.#clock.stamp();
        return json({ data: doc });
      }
      throw new HttpError(
        405,
        "ValidationError",
        `The fake ERP does not implement ${req.method} on ${url.pathname}`,
      );
    }
    const method = url.pathname.match(/^\/api\/method\/([A-Za-z0-9_.]+)$/);
    if (method) return await this.#method(method[1], req, q);
    throw new HttpError(
      404,
      "ValidationError",
      `The fake ERP has no route ${req.method} ${url.pathname}`,
    );
  }

  async #method(name: string, req: Request, q: URLSearchParams) {
    if (name === "frappe.client.get_count") {
      const rows = this.#list(
        String(q.get("doctype") ?? ""),
        new URLSearchParams({
          filters: q.get("filters") ?? "[]",
          limit_page_length: "0",
        }),
      );
      return json({ message: rows.length });
    }
    if (name === "frappe.client.submit" && req.method === "POST") {
      const body = (await req.json()) as { doc?: Doc };
      return json({ message: this.#submit(body.doc as Doc) });
    }
    if (name === "frappe.client.cancel" && req.method === "POST") {
      const body = (await req.json()) as { doctype?: string; name?: string };
      return json({
        message: this.#cancel(String(body.doctype), String(body.name)),
      });
    }
    if (name === "frappe.desk.form.load.getdoctype") {
      // No layout metadata in the fake: the server treats this as non-fatal.
      throw new HttpError(
        404,
        "DoesNotExistError",
        "getdoctype is not implemented by the fake ERP",
      );
    }
    throw new HttpError(
      404,
      "ValidationError",
      `The fake ERP does not implement method ${name}`,
    );
  }

  #load(doctype: string, name: string): Doc {
    const doc = this.document(doctype, name);
    if (!doc) {
      throw new HttpError(
        404,
        "DoesNotExistError",
        `${doctype} ${name} not found`,
      );
    }
    return doc;
  }

  #list(doctype: string, q: URLSearchParams): Doc[] {
    let rows = [...(this.#store.get(doctype)?.values() ?? [])];
    for (const filter of parseJsonParam<unknown[][]>(q.get("filters"), [])) {
      if (!Array.isArray(filter) || filter.length < 3) {
        throw new HttpError(
          417,
          "ValidationError",
          "Filter must have at least 3 elements",
        );
      }
      rows = rows.filter((doc) => matches(doc, filter));
    }
    const clauses = (q.get("order_by") ?? "modified desc").split(",")
      .map((clause) => clause.trim().split(/\s+/)).filter((p) => p[0]);
    // Ties keep the seed order (the sort is stable).
    rows.sort((a, b) => {
      for (const [column, direction] of clauses) {
        const order = compare(a[bareField(column)], b[bareField(column)]);
        if (order !== 0) {
          return String(direction ?? "asc").toLowerCase() === "desc"
            ? -order
            : order;
        }
      }
      return 0;
    });
    const start = Number(q.get("limit_start") ?? 0) || 0;
    const limitRaw = q.get("limit_page_length") ?? q.get("limit");
    const limit = limitRaw === null ? 20 : Number(limitRaw);
    if (limit !== 0) rows = rows.slice(start, start + limit);
    const fields = parseJsonParam<string[]>(q.get("fields"), ["name"]);
    return rows.map((doc) => {
      const out: Record<string, unknown> = {};
      for (const field of fields) {
        const bare = bareField(field);
        if (bare === "*") Object.assign(out, doc);
        else if (bare in doc) out[bare] = doc[bare];
      }
      return out as Doc;
    });
  }

  #submit(raw: Doc): Doc {
    if (!raw || typeof raw !== "object" || !raw.doctype || !raw.name) {
      throw new HttpError(
        417,
        "ValidationError",
        "doc with doctype and name is required",
      );
    }
    const doc = this.#load(raw.doctype, raw.name);
    if (String(raw.modified) !== String(doc.modified)) {
      throw new HttpError(
        417,
        "TimestampMismatchError",
        `Error: Document has been modified after you have opened it (${doc.modified}, ${raw.modified}). Please refresh to get the latest document.`,
      );
    }
    if (doc.docstatus !== 0) {
      throw new HttpError(
        417,
        "ValidationError",
        `${doc.doctype} ${doc.name} is not a draft`,
      );
    }
    doc.docstatus = 1;
    if (doc.doctype === "Sales Invoice") {
      doc.status = String(doc.due_date) < this.seedDate ? "Overdue" : "Unpaid";
    } else if (doc.doctype === "Sales Order") {
      doc.status = "To Deliver and Bill";
    } else doc.status = "Submitted";
    doc.modified = this.#clock.stamp();
    doc.modified_by = "demo@example.test";
    return doc;
  }

  #cancel(doctype: string, name: string): Doc {
    const doc = this.#load(doctype, name);
    if (doc.docstatus !== 1) {
      throw new HttpError(
        417,
        "ValidationError",
        `${doctype} ${name} is not submitted`,
      );
    }
    doc.docstatus = 2;
    doc.status = "Cancelled";
    if (doctype === "Sales Invoice") doc.outstanding_amount = 0;
    doc.modified = this.#clock.stamp();
    doc.modified_by = "demo@example.test";
    return doc;
  }
}

/** `today` resolved against the real calendar (UTC); any other value as given. */
export function resolveSeedDate(value: string): string {
  return value === "today" ? isoDate(new Date()) : value;
}
