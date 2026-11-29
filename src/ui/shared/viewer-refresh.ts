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
  isResultRecord,
  normalizeUiRefreshFailureMessage,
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

/** A submit or cancel this view sent, until a document shows it. */
export interface PendingWrite {
  doctype: string;
  name: string;
  /** The docstatus the write leads to. */
  docstatus: number;
}

/**
 * Whether a document is the written one still without the write. Applies to data
 * the view did not read itself: a host result may have been captured before the
 * write, so it confirms nothing and unlocks nothing. The view's own read after
 * the write is the server's answer, whatever it says.
 */
export function predatesWrite(
  write: PendingWrite | null,
  shown: {
    doctype: string;
    name: string;
    document: { docstatus?: unknown };
  },
): boolean {
  return write !== null && shown.doctype === write.doctype &&
    shown.name === write.name &&
    Number(shown.document.docstatus ?? Number.NaN) !== write.docstatus;
}

/** A document as a view shows it. */
interface ShownDocument {
  doctype: string;
  name: string;
  document: { docstatus?: unknown };
}

/**
 * Whether a host result shows the known document in an earlier state. A name
 * never goes back in Frappe (an amendment gets another name), so a lower
 * docstatus for the same document is a result captured before what the view
 * already showed. `known` is the highest state shown for the document.
 */
export function olderThanKnown(
  known: PendingWrite | null,
  shown: ShownDocument,
): boolean {
  return known !== null && shown.doctype === known.doctype &&
    shown.name === known.name &&
    Number(shown.document.docstatus ?? Number.NaN) < known.docstatus;
}

/** The highest state shown for a document: what `olderThanKnown` guards. */
export function knownState(
  known: PendingWrite | null,
  shown: ShownDocument,
): PendingWrite | null {
  const docstatus = Number(shown.document.docstatus ?? Number.NaN);
  const same = known !== null && known.doctype === shown.doctype &&
    known.name === shown.name;
  if (Number.isNaN(docstatus)) return same ? known : null;
  return {
    doctype: shown.doctype,
    name: shown.name,
    docstatus: same ? Math.max(known.docstatus, docstatus) : docstatus,
  };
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
