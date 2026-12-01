/**
 * Machine-readable bench errors: `code` + `context` + `recovery`, never prose
 * alone. The same shape is printed on stdout when the bench cannot start and
 * returned by the control API (`{ ok: false, error }`).
 */

export const BENCH_ERROR_CODES = [
  "BENCH_BAD_ARGUMENT",
  "BENCH_VIEWERS_NOT_BUILT",
  "BENCH_UI_DEPS_MISSING",
  "BENCH_HOST_BUILD_FAILED",
  "BENCH_PORT_IN_USE",
  "BENCH_SANDBOX_NOT_FOUND",
  "BENCH_SPAWN_FAILED",
  "BENCH_SERVER_START_FAILED",
  "BENCH_SERVER_EXITED",
  "BENCH_SERVER_TIMEOUT",
  "CONTROL_BAD_REQUEST",
  "CONTROL_NOT_FOUND",
  "CONTROL_FORBIDDEN_HOST",
  "CONTROL_UNKNOWN_ROUTE",
] as const;

export type BenchErrorCode = typeof BENCH_ERROR_CODES[number];

export interface BenchErrorBody {
  code: BenchErrorCode;
  message: string;
  context: Record<string, unknown>;
  recovery: string;
}

export class BenchError extends Error {
  readonly code: BenchErrorCode;
  readonly context: Record<string, unknown>;
  readonly recovery: string;

  constructor(
    code: BenchErrorCode,
    message: string,
    options: { context?: Record<string, unknown>; recovery: string },
  ) {
    super(message);
    this.name = "BenchError";
    this.code = code;
    this.context = options.context ?? {};
    this.recovery = options.recovery;
  }

  toJSON(): BenchErrorBody {
    return {
      code: this.code,
      message: this.message,
      context: this.context,
      recovery: this.recovery,
    };
  }
}

export function isBenchError(value: unknown): value is BenchError {
  return value instanceof BenchError;
}

/** HTTP status of each control-API error code. */
export function httpStatusOf(code: BenchErrorCode): number {
  switch (code) {
    case "CONTROL_BAD_REQUEST":
      return 400;
    case "CONTROL_FORBIDDEN_HOST":
      return 403;
    case "CONTROL_NOT_FOUND":
    case "CONTROL_UNKNOWN_ROUTE":
      return 404;
    case "BENCH_SERVER_EXITED":
      return 503;
    default:
      return 500;
  }
}
