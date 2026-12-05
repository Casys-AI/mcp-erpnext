/**
 * Typed startup errors for HTTP mode.
 *
 * Same shape as `ServerModeError` (`src/server-mode.ts`): a closed `code`,
 * `context` and `recovery`, so `server.ts` can render one compact diagnostic
 * line that agents parse instead of prose.
 *
 * @module lib/erpnext/src/http/errors
 */

export const HTTP_CONFIG_INVALID = "HTTP_CONFIG_INVALID";
export const HTTP_AUTH_REQUIRED = "HTTP_AUTH_REQUIRED";

export type HttpStartupErrorCode =
  | typeof HTTP_CONFIG_INVALID
  | typeof HTTP_AUTH_REQUIRED;

export class HttpStartupError extends Error {
  readonly code: HttpStartupErrorCode;
  readonly detail: string;
  readonly retryable = false;
  readonly context: Readonly<Record<string, unknown>>;
  readonly recovery: string;

  constructor(
    code: HttpStartupErrorCode,
    detail: string,
    opts: { context: Record<string, unknown>; recovery: string },
  ) {
    super(`${code}: ${detail}. Recovery: ${opts.recovery}`);
    this.name = "HttpStartupError";
    this.code = code;
    this.detail = detail;
    this.context = Object.freeze({ ...opts.context });
    this.recovery = opts.recovery;
  }
}

export function isHttpStartupError(err: unknown): err is HttpStartupError {
  return err instanceof HttpStartupError;
}
