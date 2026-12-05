/**
 * HTTP startup policy — may the server start with this bind and auth setup?
 *
 * Pure module (no I/O). Binding beyond loopback with no authentication would
 * hand every tool (and the server's ERPNext API key) to the whole network, so
 * it is refused unless explicitly accepted with
 * `MCP_HTTP_ALLOW_UNAUTHENTICATED=true`. Loopback without auth stays allowed:
 * the Host/Origin guard of `@mcpview/server` keeps web pages out.
 *
 * @module lib/erpnext/src/http/startup-policy
 */

import { HTTP_AUTH_REQUIRED, HttpStartupError } from "./errors.ts";

export const ALLOW_UNAUTHENTICATED_ENV = "MCP_HTTP_ALLOW_UNAUTHENTICATED";

const LOOPBACK_BINDINGS = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

export function isLoopbackBinding(hostname: string): boolean {
  return LOOPBACK_BINDINGS.has(hostname.trim().toLowerCase());
}

export interface HttpStartupDecision {
  /** Warnings to print on stderr, in order. */
  readonly warnings: readonly string[];
}

/**
 * Decide whether HTTP mode may start. Throws `HTTP_AUTH_REQUIRED` when the
 * bind address is not loopback, no auth is configured and the explicit opt-in
 * is missing.
 */
export function decideHttpStartup(input: {
  hostname: string;
  authConfigured: boolean;
  allowUnauthenticatedEnv?: string;
}): HttpStartupDecision {
  const loopback = isLoopbackBinding(input.hostname);
  const optedIn = input.allowUnauthenticatedEnv?.trim() === "true";
  const warnings: string[] = [];

  if (!loopback && !input.authConfigured && !optedIn) {
    throw new HttpStartupError(
      HTTP_AUTH_REQUIRED,
      `HTTP mode bound to ${input.hostname} (not loopback) without authentication`,
      {
        context: {
          hostname: input.hostname,
          authConfigured: false,
          optIn: ALLOW_UNAUTHENTICATED_ENV,
        },
        recovery:
          `set MCP_AUTH_TOKEN (with MCP_AUTH_RESOURCE) or MCP_OAUTH_JWKS_URL, bind to --hostname=127.0.0.1, or set ${ALLOW_UNAUTHENTICATED_ENV}=true to accept an unauthenticated network exposure`,
      },
    );
  }

  if (!loopback) {
    warnings.push(
      `[mcp-erpnext] WARNING: binding to ${input.hostname} exposes the HTTP server ` +
        `to the network. Every tool acts with the server's ERPNext API key, ` +
        `so restrict access (firewall, private network) or configure auth ` +
        `via MCP_AUTH_TOKEN(S)/MCP_OAUTH_JWKS_URL.`,
    );
  }
  if (!input.authConfigured) {
    warnings.push(
      "[mcp-erpnext] WARNING: No auth configured for HTTP mode. " +
        "Set MCP_AUTH_TOKEN, MCP_AUTH_TOKENS, or MCP_OAUTH_JWKS_URL to restrict access.",
    );
    if (!loopback) {
      warnings.push(
        `[mcp-erpnext] WARNING: ${ALLOW_UNAUTHENTICATED_ENV}=true: the HTTP server ` +
          `is reachable from the network WITHOUT authentication. Anyone who can ` +
          `reach ${input.hostname} can run every tool with the server's ERPNext API key.`,
      );
    }
  }

  return { warnings };
}
