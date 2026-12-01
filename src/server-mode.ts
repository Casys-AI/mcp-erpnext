/**
 * Server execution mode configuration — CLI flag and environment variable.
 *
 * | Option | CLI flag                      | Environment variable | Default    |
 * | ------ | ----------------------------- | -------------------- | ---------- |
 * | mode   | `--mode=standard|code-mode`   | `ERPNEXT_MODE`       | `standard` |
 *
 * Rules (same explicit fail-fast posture as `selection-config.ts`):
 * - CLI wins over the environment.
 * - Unset or whitespace-only `ERPNEXT_MODE` falls back to `"standard"`.
 * - Bare `--mode` (missing `=`), `--mode=`, duplicate `--mode=...`, or any
 *   unknown value fails startup immediately with `INVALID_SERVER_MODE`.
 *
 * @module lib/erpnext/server-mode
 */

import { env as runtimeEnv } from "./runtime.ts";

export const SERVER_MODES = ["standard", "code-mode"] as const;
export type ServerMode = (typeof SERVER_MODES)[number];
export const DEFAULT_SERVER_MODE: ServerMode = "standard";

export const SERVER_MODE_FLAG = "--mode";
export const SERVER_MODE_ENV = "ERPNEXT_MODE";
export const SERVER_MODE_ERROR_CODE = "INVALID_SERVER_MODE";

export type ServerModeSource = "cli" | "env" | "default";

export type ServerModeErrorReason =
  | "MALFORMED_FLAG"
  | "DUPLICATE_FLAG"
  | "EMPTY_VALUE"
  | "UNKNOWN_MODE";

export interface ServerModeConfig {
  mode: ServerMode;
  source: ServerModeSource;
}

export class ServerModeError extends Error {
  readonly code = SERVER_MODE_ERROR_CODE;
  readonly reason: ServerModeErrorReason;
  readonly detail: string;
  readonly retryable = false;
  readonly context: Readonly<Record<string, unknown>>;
  readonly recovery: string;

  constructor(
    reason: ServerModeErrorReason,
    detail: string,
    opts: { context: Record<string, unknown>; recovery: string },
  ) {
    super(
      `${SERVER_MODE_ERROR_CODE}: ${detail}. Recovery: ${opts.recovery}`,
    );
    this.name = "ServerModeError";
    this.reason = reason;
    this.detail = detail;
    this.context = Object.freeze({ ...opts.context, reason });
    this.recovery = opts.recovery;
  }
}

export function isServerModeError(err: unknown): err is ServerModeError {
  return err instanceof ServerModeError;
}

function isServerMode(value: string): value is ServerMode {
  return (SERVER_MODES as readonly string[]).includes(value);
}

/**
 * Read the server execution mode from CLI arguments and the environment.
 * Pure given its inputs: `getEnv` defaults to the runtime adapter.
 */
export function readServerMode(
  args: readonly string[],
  getEnv: (key: string) => string | undefined = runtimeEnv,
): ServerModeConfig {
  const bareIndex = args.indexOf(SERVER_MODE_FLAG);
  if (bareIndex !== -1) {
    const next = args[bareIndex + 1];
    const received = next !== undefined && !next.startsWith("-")
      ? `${SERVER_MODE_FLAG} ${next}`
      : SERVER_MODE_FLAG;
    throw new ServerModeError(
      "MALFORMED_FLAG",
      `${SERVER_MODE_FLAG} needs a value in the form ${SERVER_MODE_FLAG}=standard or ${SERVER_MODE_FLAG}=code-mode`,
      {
        context: { flag: SERVER_MODE_FLAG, received, valid: [...SERVER_MODES] },
        recovery:
          `write ${SERVER_MODE_FLAG}=standard or ${SERVER_MODE_FLAG}=code-mode (an equals sign, no space)`,
      },
    );
  }

  const prefix = `${SERVER_MODE_FLAG}=`;
  const cliArgs = args.filter((arg) => arg.startsWith(prefix));
  let raw: string | undefined;
  let source: ServerModeSource = "default";

  if (cliArgs.length > 0) {
    if (cliArgs.length > 1) {
      throw new ServerModeError(
        "DUPLICATE_FLAG",
        `${SERVER_MODE_FLAG} is given ${cliArgs.length} times`,
        {
          context: { received: cliArgs, valid: [...SERVER_MODES] },
          recovery:
            `give ${SERVER_MODE_FLAG} once (${SERVER_MODE_FLAG}=standard or ${SERVER_MODE_FLAG}=code-mode)`,
        },
      );
    }
    raw = cliArgs[0].slice(prefix.length).trim();
    source = "cli";
    if (raw.length === 0) {
      throw new ServerModeError(
        "EMPTY_VALUE",
        `${SERVER_MODE_FLAG} is set but contains no value`,
        {
          context: { source, received: cliArgs[0], valid: [...SERVER_MODES] },
          recovery:
            `use ${SERVER_MODE_FLAG}=standard or ${SERVER_MODE_FLAG}=code-mode, or remove the flag`,
        },
      );
    }
  } else {
    const fromEnv = getEnv(SERVER_MODE_ENV);
    if (fromEnv !== undefined && fromEnv.trim() !== "") {
      raw = fromEnv.trim();
      source = "env";
    }
  }

  if (raw === undefined) {
    return { mode: DEFAULT_SERVER_MODE, source: "default" };
  }

  if (!isServerMode(raw)) {
    const where = source === "cli" ? SERVER_MODE_FLAG : SERVER_MODE_ENV;
    throw new ServerModeError(
      "UNKNOWN_MODE",
      `Unknown server mode "${raw}" in ${where}; valid modes: ${
        SERVER_MODES.join(", ")
      }`,
      {
        context: {
          source,
          received: raw,
          valid: [...SERVER_MODES],
        },
        recovery: source === "cli"
          ? `use ${SERVER_MODE_FLAG}=standard or ${SERVER_MODE_FLAG}=code-mode`
          : `set ${SERVER_MODE_ENV}=standard or ${SERVER_MODE_ENV}=code-mode, or unset it`,
      },
    );
  }

  return { mode: raw, source };
}
