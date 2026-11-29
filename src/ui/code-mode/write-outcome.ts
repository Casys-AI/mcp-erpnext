/**
 * How a confirmed or declined ERPNext change ended, for the model.
 *
 * On a host without MCP forms, `execute` confirms writes in this view: the
 * agent's own call only returns "waiting for your confirmation in the app",
 * and the decision travels through the app-only `erpnext_confirm_write` tool.
 * This snapshot reports the outcome through `ui/update-model-context`, so the
 * agent neither repeats a cancelled change nor misses a completed one.
 */

type TextBlock = { type: "text"; text: string };

/** The parts of a tool result this module reads. */
export interface ConfirmedResult {
  content?: ReadonlyArray<{ type: string; text?: unknown }>;
  isError?: boolean;
}

/**
 * `finished`: the user approved and the program finished; its own result says
 * what changed (it may have caught a failed write). `cancelled`: the user
 * declined. `failed`: the program did not finish after the decision.
 */
export type WriteOutcomeStatus = "finished" | "cancelled" | "failed";

export interface WriteOutcomeContext {
  content: TextBlock[];
  structuredContent: {
    erpnextWriteOutcome: {
      status: WriteOutcomeStatus;
      code?: string;
      message: string;
    };
  };
}

/** One write of the program, as the server's journal reports it. */
export interface WriteStatus {
  operation: string;
  status: "sent" | "failed" | "rejected";
  record?: string;
}

const named = ({ operation, record }: WriteStatus) =>
  record ? `${operation} (${record})` : operation;

/** The journal in words: committed, uncertain and rejected writes apart. */
function journalSentences(writes: readonly WriteStatus[]): string[] {
  const group = (status: WriteStatus["status"]) =>
    writes.filter((w) => w.status === status).map(named);
  const [sent, failed, rejected] = [
    group("sent"),
    group("failed"),
    group("rejected"),
  ];
  return [
    sent.length && `ERPNext already received ${sent.join(", ")}`,
    failed.length &&
    `${failed.join(", ")} failed after being sent and may have applied in part`,
    rejected.length &&
    `${rejected.join(", ")} was rejected before reaching ERPNext`,
  ].filter((part): part is string => !!part);
}

const touched = (writes: readonly WriteStatus[]) =>
  writes.some((w) => w.status !== "rejected");

/**
 * The result a program gets when a new result replaced the view while a later
 * write still awaited its decision: the earlier writes are reported with the
 * status the server's journal gave each, and the one that was never decided is
 * named as not sent.
 */
export function interruptedApproval(
  writes: readonly WriteStatus[],
  awaiting: string,
): ConfirmedResult & { isError: true } {
  const detail = [
    ...journalSentences(writes),
    `a new result replaced this view before ${awaiting} was decided, so ${awaiting} was not sent`,
  ].join("; ");
  return {
    isError: true,
    content: [{
      type: "text",
      text: touched(writes)
        ? `[execute] WRITE_APPLIED_THEN_FAILED: ${detail}. Recovery: Check these records in ERPNext before running the program again, and do not repeat these writes.`
        : `[execute] PROGRAM_FAILED: ${detail}. Recovery: Run the program again; ${awaiting} needs a new approval.`,
    }],
  };
}

/**
 * The result when a decision was sent but its answer never arrived (the view
 * was replaced, or the transport failed). A lost approval may have been
 * applied. A lost cancellation never was: the server's cancel path exits
 * before any replay or dispatch, so only its acknowledgement is missing.
 */
export function lostDecision(
  writes: readonly WriteStatus[],
  operation: string,
  decision: "approve" | "cancel",
): ConfirmedResult & { isError: true } {
  if (decision === "cancel") {
    const detail = [
      `The user cancelled ${operation}`,
      ...journalSentences(writes),
      `the acknowledgement of that cancellation never arrived, but ${operation} was never sent to ERPNext`,
    ].join("; ");
    return {
      isError: true,
      content: [{
        type: "text",
        text: touched(writes)
          ? `[execute] CHANGE_CANCELLED: ${detail}. Recovery: Check these records in ERPNext and tell the user what changed; do not repeat them, and ask before proposing another change.`
          : `[execute] CHANGE_CANCELLED: ${detail}. Recovery: Ask the user before proposing this change again.`,
      }],
    };
  }
  const detail = [
    ...journalSentences(writes),
    `the user's approval of ${operation} was sent, but its answer never arrived, so ${operation} may or may not have been applied`,
  ].join("; ");
  return {
    isError: true,
    content: [{
      type: "text",
      text:
        `[execute] WRITE_APPLIED_THEN_FAILED: ${detail}. Recovery: Check these records in ERPNext before running the program again, and do not repeat these writes.`,
    }],
  };
}

/** Panel ID prefix under which outcomes join the view's merged context. */
export const WRITE_OUTCOME_CONTEXT_ID = "erpnext-write-outcome";

/** Free text (a program's error) is cut here; its recovery never is. */
const MAX_MESSAGE = 1_000;
/**
 * The journal codes list every write of a program, each name already bounded
 * by the server: cutting them would drop record identities and the recovery.
 */
const MAX_JOURNAL = 16_000;
const JOURNAL_CODES = new Set([
  "WRITE_APPLIED_THEN_FAILED",
  "CHANGE_CANCELLED",
]);
const RENDERED = /^\[([^\]]+)\] ([A-Z][A-Z0-9_]*): (.*)\. Recovery: (.*)$/s;
const CODE = /^\[[^\]]+\] ([A-Z][A-Z0-9_]*):/;

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Bound a result's text without cutting the recovery off a coded error. */
function boundedMessage(text: string): string {
  const parsed = RENDERED.exec(text);
  if (!parsed) return cut(text, MAX_MESSAGE);
  const [, tool, code, detail, recovery] = parsed;
  const limit = JOURNAL_CODES.has(code) ? MAX_JOURNAL : MAX_MESSAGE;
  return `[${tool}] ${code}: ${cut(detail, limit)}. Recovery: ${
    cut(recovery, MAX_MESSAGE)
  }`;
}

/** Build the model-context snapshot for the final result of a confirmation. */
export function writeOutcomeContext(
  result: ConfirmedResult,
): WriteOutcomeContext {
  const text = (result.content ?? [])
    .flatMap((block) =>
      block.type === "text" && typeof block.text === "string"
        ? [block.text]
        : []
    )
    .join("\n")
    .trim();
  const message = boundedMessage(text);
  const code = result.isError ? CODE.exec(message)?.[1] : undefined;
  const status: WriteOutcomeStatus = !result.isError
    ? "finished"
    : code === "CHANGE_CANCELLED"
    ? "cancelled"
    : "failed";
  // Never claim more than the result shows: a finished program may have
  // caught a failed write, and a failed one may follow a committed write.
  const summary = status === "finished"
    ? "The user approved the ERPNext change in the app, and the program finished. Its result:"
    : status === "cancelled"
    ? "The user cancelled the ERPNext change in the app."
    : code === "WRITE_APPLIED_THEN_FAILED"
    ? "An approved ERPNext change may have been applied, but the program did not finish."
    : "The program did not finish after the user's decision in the app.";
  return {
    content: [{
      type: "text",
      text: message ? `${summary}\n${message}` : summary,
    }],
    structuredContent: {
      erpnextWriteOutcome: { status, ...(code && { code }), message },
    },
  };
}

/**
 * Publish each outcome under its own panel ID. Panel contexts replace an entry
 * with the same ID, so a shared ID would let a late answer from an earlier view
 * erase the outcome of a newer one, or the reverse.
 */
export function createWriteOutcomePublisher(
  forPanel: (
    id: string,
    title: string,
    signal: AbortSignal,
  ) => (value: WriteOutcomeContext) => Promise<unknown>,
): (result: ConfirmedResult, signal: AbortSignal) => Promise<unknown> {
  let published = 0;
  return (result, signal) =>
    forPanel(
      `${WRITE_OUTCOME_CONTEXT_ID}:${++published}`,
      "ERPNext confirmation",
      signal,
    )(writeOutcomeContext(result));
}
