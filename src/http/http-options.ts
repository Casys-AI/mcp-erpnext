/**
 * HTTP allowlists read from the environment and handed to `startHttp()`.
 *
 * The Host/Origin guard itself lives in `@mcpview/server` (0.31.0+): requests
 * without `Origin` pass, unknown origins get 403 `ORIGIN_NOT_ALLOWED`, and
 * without auth an unknown `Host` gets 403 `HOST_NOT_ALLOWED`. This module only
 * turns the comma-separated variables into lists; the framework validates them
 * at startup (`HttpGuardConfigError`).
 *
 * @module lib/erpnext/src/http/http-options
 */

import type { HttpGuardConfigError } from "@mcpview/server";
import { HTTP_CONFIG_INVALID, HttpStartupError } from "./errors.ts";

export const ALLOWED_HOSTS_ENV = "MCP_HTTP_ALLOWED_HOSTS";
export const ALLOWED_ORIGINS_ENV = "MCP_HTTP_ALLOWED_ORIGINS";

/**
 * Split a comma-separated variable. Unset or blank → `undefined`, so the
 * framework defaults apply (loopback hosts and loopback origins).
 */
export function parseEnvList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const items = raw.split(",").map((item) => item.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

export interface HttpAllowlists {
  allowedHosts?: string[];
  allowedOrigins?: string[];
}

/** Read both allowlists; only the variables that are set appear. */
export function readHttpAllowlists(
  env: (name: string) => string | undefined,
): HttpAllowlists {
  const allowedHosts = parseEnvList(env(ALLOWED_HOSTS_ENV));
  const allowedOrigins = parseEnvList(env(ALLOWED_ORIGINS_ENV));
  return {
    ...(allowedHosts ? { allowedHosts } : {}),
    ...(allowedOrigins ? { allowedOrigins } : {}),
  };
}

/**
 * Turn the framework's `HttpGuardConfigError` into our `HTTP_CONFIG_INVALID`,
 * so a bad allowlist variable yields the same one-line diagnostic as every
 * other startup error. The framework code stays in `context.reason`.
 */
export function toHttpStartupError(
  err: HttpGuardConfigError,
): HttpStartupError {
  return new HttpStartupError(HTTP_CONFIG_INVALID, err.message, {
    context: {
      reason: err.code,
      ...err.context,
      variables: [ALLOWED_HOSTS_ENV, ALLOWED_ORIGINS_ENV],
    },
    recovery: err.recovery,
  });
}
