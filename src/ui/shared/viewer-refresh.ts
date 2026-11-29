/**
 * Pure side of the viewers' data refresh (`useViewerRefresh.ts`): which request a
 * result may install, when a read is allowed, and what an outcome means.
 *
 * No Preact and no `@mcpview/view` import, so the root Deno tests can load it.
 * The engine types are mirrored here; the hook passes engine values in, so its
 * type check fails if the two drift apart.
 */

import { t } from "./i18n.ts";
import {
  extractToolResultText,
  isResultRecord,
  normalizeUiRefreshFailureMessage,
  type ToolResultPayload,
  type UiRefreshRequestData,
} from "./refresh.ts";
import { canCallViewerTool } from "./viewer-tools.ts";

export type RefreshRejection = "missing" | "malformed" | "tool-not-accepted";

export type RefreshRequestCheck =
  | { ok: true; request: UiRefreshRequestData }
  | { ok: false; code: RefreshRejection; toolName?: string };

/**
 * The refresh request of a result payload, if the view accepts it. A result is
 * untrusted input: only a tool the view lists can be read again.
 */
export function readRefreshRequest(
  payload: unknown,
  acceptedTools: readonly string[],
): RefreshRequestCheck {
  const request = isResultRecord(payload) ? payload.refreshRequest : undefined;
  if (request === undefined || request === null) {
    return { ok: false, code: "missing" };
  }
  if (
    !isResultRecord(request) || typeof request.toolName !== "string" ||
    !isResultRecord(request.arguments)
  ) {
    return { ok: false, code: "malformed" };
  }
  const { toolName } = request;
  if (!acceptedTools.includes(toolName)) {
    return { ok: false, code: "tool-not-accepted", toolName };
  }
  return { ok: true, request: { toolName, arguments: request.arguments } };
}

/**
 * Whether the view may offer a refresh (button, reread after a write): the host
 * relays tools and the payload advertises this exact one.
 */
export function canRefresh(
  serverTools: unknown,
  availableTools: readonly string[] | undefined,
  request: UiRefreshRequestData | null,
): boolean {
  return Boolean(
    serverTools && request && availableTools?.includes(request.toolName),
  );
}

/**
 * Whether a read may start at all. Unlike `canRefresh`, a payload without a
 * manifest (3.0.x) stays readable, as for every other viewer tool call.
 */
export function canReadRequest(
  serverTools: unknown,
  availableTools: readonly string[] | undefined,
  request: UiRefreshRequestData | null,
): boolean {
  return request !== null &&
    canCallViewerTool(serverTools, availableTools, request.toolName);
}

/** The document a result is about: its doctype and name. */
export interface DocumentRef {
  doctype: string;
  name: string;
}

export function sameDocument(a: DocumentRef, b: DocumentRef): boolean {
  return a.doctype === b.doctype && a.name === b.name;
}

/** The document an applied payload (an envelope) shows, if it names one. */
export function documentOfPayload(payload: unknown): DocumentRef | null {
  if (!isResultRecord(payload)) return null;
  const { doctype, name } = payload;
  return typeof doctype === "string" && doctype !== "" &&
      typeof name === "string" && name !== ""
    ? { doctype, name }
    : null;
}

/**
 * The document a host result shows. `null` for an error, an empty or an
 * unreadable result, or one that names no document: the view handles those and
 * says why, so nothing is hidden here.
 */
export function documentOfResult(
  result: ToolResultPayload,
  documentOf: (parsed: unknown) => DocumentRef | null,
): DocumentRef | null {
  if (result.isError) return null;
  const text = extractToolResultText(result);
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: the view's own parsing reports it.
    return null;
  }
  return documentOf(parsed);
}

/** The re-read answered, but the view found nothing to show in it. */
export class RefreshNoDataError extends Error {
  readonly code = "REFRESH_NO_DATA";

  constructor() {
    super("Refresh returned no data");
    this.name = "RefreshNoDataError";
  }
}

export type RefreshFailureCode =
  | "timeout"
  | "failed"
  | "tool-error"
  | "apply-failed";

export function refreshFailureMessage(
  code: RefreshFailureCode,
  error?: unknown,
): string {
  switch (code) {
    case "timeout":
      return t("common.error.refresh_timeout");
    case "failed":
      // The tool call's own timeout can expire before the engine's.
      return normalizeUiRefreshFailureMessage(error);
    case "tool-error":
      return t("common.error.refresh_failed");
    case "apply-failed":
      return error instanceof RefreshNoDataError
        ? t("common.error.refresh_no_data")
        : t("common.error.refresh_failed");
  }
}

export type RefreshSkipReason =
  | "no-read"
  | "held"
  | "busy"
  | "floor"
  | "unsupported"
  | "disposed";

export type EngineRefreshOutcome =
  | { readonly status: "applied" }
  | { readonly status: "superseded" }
  | { readonly status: "skipped"; readonly reason: RefreshSkipReason }
  | {
    readonly status: "failed";
    readonly code: RefreshFailureCode;
    readonly error?: unknown;
  };

/**
 * How a manual or post-write reread ended, for the view.
 *
 * - `fresh`: the answer is on screen.
 * - `superseded`: newer data replaced the read (a host result, a newer write).
 * - `skipped`: nothing was read; `hidden` means the document was not visible.
 * - `failed`: the only error. The values on screen stay.
 */
export type ViewerRefreshResult =
  | { status: "fresh" }
  | { status: "superseded" }
  | { status: "skipped"; reason: RefreshSkipReason | "hidden" }
  | { status: "failed"; code: RefreshFailureCode; message: string };

export function mapRefreshOutcome(
  outcome: EngineRefreshOutcome,
): ViewerRefreshResult {
  switch (outcome.status) {
    case "applied":
      return { status: "fresh" };
    case "superseded":
      return { status: "superseded" };
    case "skipped":
      return { status: "skipped", reason: outcome.reason };
    case "failed":
      return {
        status: "failed",
        code: outcome.code,
        message: refreshFailureMessage(outcome.code, outcome.error),
      };
  }
}
