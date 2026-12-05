/**
 * HTTP request guard — Host and Origin allowlists.
 *
 * Pure module (no I/O). Browsers can reach a local HTTP server from any web
 * page the user visits, and every tool acts with the server's ERPNext API key.
 * Two attacks are closed here, on EVERY route (including `OPTIONS` and
 * `/health`):
 *
 * - Cross-origin requests: any request carrying an `Origin` header (browsers
 *   always send it on cross-origin `fetch`/`XHR`, including "simple" requests
 *   that skip the CORS preflight) must name an allowed origin. Clients that
 *   are not browsers send no `Origin` and pass.
 *   When the server listens on loopback, loopback origins
 *   (`http(s)://localhost|127.0.0.1|[::1]` on any port) are allowed by default:
 *   a remote web page can never carry one.
 * - DNS rebinding: when NO MCP auth is configured, the `Host` header is
 *   mandatory and must name an allowed host, so a page served from
 *   `evil.example` that resolves to 127.0.0.1 is rejected. With auth
 *   configured, `Host` is not checked: a rebinding page cannot obtain the
 *   bearer token (browsers never attach it on their own), and server-to-server
 *   clients may address the server by any name (Docker service, internal DNS).
 *
 * Configuration: `MCP_HTTP_ALLOWED_HOSTS` and `MCP_HTTP_ALLOWED_ORIGINS`
 * (comma-separated). Invalid entries fail startup with `HTTP_CONFIG_INVALID`.
 *
 * @module lib/erpnext/src/http/origin-guard
 */

import { HTTP_CONFIG_INVALID, HttpStartupError } from "./errors.ts";
import { isLoopbackBinding } from "./startup-policy.ts";

export const HTTP_ORIGIN_REJECTED = "HTTP_ORIGIN_REJECTED";
export const HTTP_HOST_REJECTED = "HTTP_HOST_REJECTED";

export const ALLOWED_HOSTS_ENV = "MCP_HTTP_ALLOWED_HOSTS";
export const ALLOWED_ORIGINS_ENV = "MCP_HTTP_ALLOWED_ORIGINS";

export interface HttpGuardPolicy {
  /** Lowercase `host:port` and/or `host` entries (IPv6 in brackets). */
  readonly allowedHosts: ReadonlySet<string>;
  /** Normalized origins: `scheme://host[:port]`, lowercase, no trailing slash. */
  readonly allowedOrigins: ReadonlySet<string>;
  /**
   * Bare hosts (loopback names and the bound hostname) that also answer on the
   * port the server actually listens on; `withBoundPort` adds `host:port` for
   * each. Needed when the port is only known after binding (`--port=0`).
   */
  readonly boundPortHosts: ReadonlySet<string>;
  /** Check `Host` (true only when no MCP auth is configured). */
  readonly enforceHost: boolean;
  /** Accept loopback origins on any port (true when bound to loopback). */
  readonly allowLoopbackOrigins: boolean;
}

/** Policy source: a fixed policy, or a function read on every request. */
export type HttpGuardPolicySource = HttpGuardPolicy | (() => HttpGuardPolicy);

type FetchHandler = (req: Request) => Response | Promise<Response>;

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"] as const;
const WILDCARD_BINDINGS = new Set(["", "0.0.0.0", "::", "[::]"]);
const MAX_ECHO_LENGTH = 256;

// hostname or bracketed IPv6, optional trailing dot, optional :port.
const HOST_PATTERN =
  /^(\[[0-9a-f:.]+\]|[a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_])?)\.?(?::(\d{1,5}))?$/;

/**
 * Normalize a `Host` header value (or an allowlist host entry): lowercase,
 * trailing dot removed, IPv6 kept in brackets. Returns null when the value is
 * not a plain `host[:port]` (scheme, path, userinfo, wildcard, bad port...).
 */
export function normalizeHost(raw: string): string | null {
  const match = HOST_PATTERN.exec(raw.trim().toLowerCase());
  if (!match) return null;
  const [, name, port] = match;
  if (port !== undefined && Number(port) > 65535) return null;
  return port === undefined ? name : `${name}:${port}`;
}

function normalizeOriginEntry(raw: string): string | null {
  if (raw.includes("*")) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/") return null;
  return `${url.protocol}//${url.host}`.toLowerCase();
}

/** Strip one layer of matching quotes (compose `env_file` inconsistency). */
function unquote(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function splitList(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return unquote(raw.trim()).split(",").map((entry) => unquote(entry.trim()))
    .filter((entry) => entry.length > 0);
}

function configError(
  env: string,
  entry: string,
  expected: string,
): HttpStartupError {
  return new HttpStartupError(
    HTTP_CONFIG_INVALID,
    `Invalid entry "${entry}" in ${env}`,
    {
      context: { env, entry, expected },
      recovery: `fix or remove the entry in ${env}; expected ${expected}`,
    },
  );
}

/**
 * Build the guard policy from the bind address, the auth state and the two
 * allowlist variables. Loopback names are always allowed hosts (with and
 * without the port); so is the bound hostname unless it is a wildcard address.
 * A port other than the listening one (a remapped Docker port) must be added
 * to `MCP_HTTP_ALLOWED_HOSTS` — only relevant without auth, since `Host` is not
 * checked when auth is configured.
 */
export function buildHttpGuardPolicy(input: {
  port: number;
  hostname: string;
  allowedHostsEnv?: string;
  allowedOriginsEnv?: string;
  /** Whether MCP auth (static tokens or JWKS) is configured. */
  authenticated: boolean;
}): HttpGuardPolicy {
  const hosts = new Set<string>();
  const boundPortHosts = new Set<string>();
  const addHost = (host: string) => {
    hosts.add(host);
    hosts.add(`${host}:${input.port}`);
    boundPortHosts.add(host);
  };

  for (const host of LOOPBACK_HOSTS) addHost(host);

  const bound = input.hostname.trim().toLowerCase();
  if (!WILDCARD_BINDINGS.has(bound)) {
    const candidate = bound.includes(":") && !bound.startsWith("[")
      ? `[${bound}]`
      : bound;
    const normalized = normalizeHost(candidate);
    const hasPort = normalized !== null &&
      (normalized.startsWith("[")
        ? /\]:\d+$/.test(normalized)
        : normalized.includes(":"));
    if (normalized === null || hasPort) {
      throw new HttpStartupError(
        HTTP_CONFIG_INVALID,
        `Invalid --hostname "${input.hostname}"`,
        {
          context: { flag: "--hostname", entry: input.hostname },
          recovery:
            "use a bare hostname or IP address, e.g. --hostname=127.0.0.1",
        },
      );
    }
    addHost(normalized);
  }

  for (const entry of splitList(input.allowedHostsEnv)) {
    const normalized = normalizeHost(entry);
    if (normalized === null) {
      throw configError(ALLOWED_HOSTS_ENV, entry, "host or host:port");
    }
    hosts.add(normalized);
  }

  const origins = new Set<string>();
  for (const entry of splitList(input.allowedOriginsEnv)) {
    const normalized = normalizeOriginEntry(entry);
    if (normalized === null) {
      throw configError(
        ALLOWED_ORIGINS_ENV,
        entry,
        "scheme://host[:port] with http or https, no path, no wildcard",
      );
    }
    origins.add(normalized);
  }

  return {
    allowedHosts: hosts,
    allowedOrigins: origins,
    boundPortHosts,
    enforceHost: !input.authenticated,
    allowLoopbackOrigins: isLoopbackBinding(input.hostname),
  };
}

/**
 * Return a policy that also accepts the loopback names and the bound hostname
 * on the port the server really listens on. Pure: `policy` is not modified.
 * Call it once the bind succeeded, before the first request is served.
 */
export function withBoundPort(
  policy: HttpGuardPolicy,
  port: number,
): HttpGuardPolicy {
  const hosts = new Set(policy.allowedHosts);
  for (const host of policy.boundPortHosts) hosts.add(`${host}:${port}`);
  return { ...policy, allowedHosts: hosts };
}

function reject(
  code: typeof HTTP_ORIGIN_REJECTED | typeof HTTP_HOST_REJECTED,
  message: string,
  context: Record<string, string | null>,
  recovery: string,
): Response {
  return new Response(
    JSON.stringify({ error: { code, message, context, recovery } }),
    {
      status: 403,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
    },
  );
}

function echo(value: string): string {
  return value.length > MAX_ECHO_LENGTH
    ? `${value.slice(0, MAX_ECHO_LENGTH)}...`
    : value;
}

/**
 * The authority the client addressed: the `Host` header, and nothing else.
 * `Host` is mandatory on every runtime. The request URL is deliberately NOT
 * used as a fallback: Deno synthesizes `http://localhost:<port>/` when `Host`
 * is missing, which would turn "no Host" into an allowed host. Consequence:
 * HTTP/2 cleartext clients that send only `:authority` (never browsers) are
 * rejected; send a `Host` header, or use HTTP/1.1.
 */
function requestAuthority(req: Request): string | null {
  return req.headers.get("host");
}

/** `http(s)://localhost|127.0.0.1|[::1]` with an optional port, nothing else. */
function isLoopbackOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/.test(
    origin,
  );
}

/**
 * Check one request against the policy. Returns null when it may proceed,
 * otherwise a 403 JSON `Response` (`code`, `context`, `recovery`).
 */
export function checkHttpRequest(
  req: Request,
  policy: HttpGuardPolicy,
): Response | null {
  const hostValue = requestAuthority(req);
  const host = hostValue === null ? null : normalizeHost(hostValue);
  if (policy.enforceHost && (host === null || !policy.allowedHosts.has(host))) {
    return reject(
      HTTP_HOST_REJECTED,
      "The Host header is missing or not in the allowed hosts.",
      { host: hostValue === null ? null : echo(hostValue) },
      `send the request to an allowed host, or add the host to ${ALLOWED_HOSTS_ENV} (host or host:port, comma-separated)`,
    );
  }

  const originHeader = req.headers.get("origin");
  if (originHeader !== null) {
    const origin = originHeader.trim().toLowerCase();
    const allowed = policy.allowedOrigins.has(origin) ||
      (policy.allowLoopbackOrigins && isLoopbackOrigin(origin));
    if (!allowed) {
      return reject(
        HTTP_ORIGIN_REJECTED,
        "The Origin header is not in the allowed origins.",
        { origin: echo(originHeader) },
        `non-browser clients must not send Origin; for a browser client add its origin to ${ALLOWED_ORIGINS_ENV} (scheme://host[:port], comma-separated)`,
      );
    }
  }

  return null;
}

/** Wrap a fetch handler so every request passes `checkHttpRequest` first. */
export function withHttpGuard(
  handler: FetchHandler,
  policy: HttpGuardPolicySource,
): FetchHandler {
  return (req) =>
    checkHttpRequest(req, typeof policy === "function" ? policy() : policy) ??
      handler(req);
}
