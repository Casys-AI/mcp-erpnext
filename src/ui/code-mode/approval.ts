import type { App } from "@modelcontextprotocol/ext-apps";

import { t } from "../shared/i18n.ts";
import { lostDecision, type WriteStatus } from "./write-outcome.ts";

type HostResult = Awaited<ReturnType<App["callServerTool"]>>;

export type WriteConfirmation = {
  ticket: string;
  operation: string;
  arguments: Record<string, unknown>;
  /** What the server's journal says the earlier writes of this program did. */
  writes: WriteStatus[];
};

const STATUSES = new Set(["sent", "failed", "rejected"]);

/** The journal summary the server attached to the prompt, if well formed. */
function writesFrom(value: unknown): WriteStatus[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): WriteStatus[] => {
    if (!item || typeof item !== "object") return [];
    const { operation, status, record } = item as Record<string, unknown>;
    if (
      typeof operation !== "string" || !operation ||
      typeof status !== "string" || !STATUSES.has(status)
    ) return [];
    return [{
      operation,
      status: status as WriteStatus["status"],
      ...(typeof record === "string" && record && { record }),
    }];
  });
}

const CODED = /^\[[^\]]+\] [A-Z][A-Z0-9_]*: .*\. Recovery: .*$/s;
const isCodedMessage = (text: string) => CODED.test(text);
const textOf = (result: HostResult) =>
  (result.content ?? []).flatMap((block) =>
    block.type === "text" && typeof block.text === "string" ? [block.text] : []
  ).join("\n").trim();

function confirmationFrom(result: HostResult): WriteConfirmation | undefined {
  if (result.isError) return;
  const meta = result._meta?.["io.casys/erpnext-write-confirmation"];
  if (!meta || typeof meta !== "object") return;
  const entry = meta as Record<string, unknown>;
  if (
    typeof entry.ticket !== "string" || !entry.ticket ||
    typeof entry.operation !== "string" || !entry.operation ||
    !entry.arguments || typeof entry.arguments !== "object" ||
    Array.isArray(entry.arguments)
  ) return;
  return {
    ticket: entry.ticket,
    operation: entry.operation,
    arguments: entry.arguments as Record<string, unknown>,
    writes: writesFrom(entry.writes),
  };
}

interface WriteDecisionState {
  decision: boolean;
  failed?: "approve" | "cancel";
  /** An approval left for this ticket, whatever came of it. */
  approved?: boolean;
}

export interface WriteApprovalOptions {
  /**
   * A decision was sent, then the dialog closed (a new result replaced the
   * view) before its answer came back. The server acted on it anyway. `next`
   * is the follow-up prompt when the answer asks for a further write: its
   * journal summary already includes the decided one.
   */
  onLateResult?(result: HostResult, next: WriteConfirmation | undefined): void;
  /**
   * The dialog closed while a later write of the same program awaited its
   * decision, before any decision was sent. `writes` is what the server's
   * journal says the earlier writes did; `awaiting` was never sent.
   */
  onInterrupted?(writes: readonly WriteStatus[], awaiting: string): void;
  /**
   * A decision was sent after the dialog closed, and the call failed instead
   * of answering: whether the write was applied is unknown.
   */
  onDecisionLost?(
    writes: readonly WriteStatus[],
    operation: string,
    decision: "approve" | "cancel",
  ): void;
}

/** The sections of the earlier-writes note, one line per status. */
function earlierLines(writes: readonly WriteStatus[]): string[] {
  const line = (status: WriteStatus["status"], key: string) => {
    const names = writes.filter((w) => w.status === status).map((w) =>
      w.record ? `${w.operation} (${w.record})` : w.operation
    );
    return names.length ? `${t(key)} ${summary(names)}` : "";
  };
  return [
    line("sent", "code_mode.applied_before"),
    line("failed", "code_mode.failed_before"),
    line("rejected", "code_mode.rejected_before"),
  ].filter(Boolean);
}

/** At most this many earlier writes are named in a follow-up prompt. */
const MAX_LISTED = 5;

function summary(applied: readonly string[]): string {
  const shown = applied.slice(-MAX_LISTED);
  const hidden = applied.length - shown.length;
  return `${hidden > 0 ? `… (+${hidden}) ` : ""}${shown.join(", ")}`;
}

export function createWriteApproval(
  root: HTMLElement,
  host: Pick<App, "callServerTool">,
  options: WriteApprovalOptions = {},
) {
  const panel = document.createElement("section");
  panel.className = "erp-write-approval";
  panel.hidden = true;
  root.before(panel);
  let close: (() => void) | undefined;

  async function ask(
    request: WriteConfirmation,
    signal: AbortSignal,
    sent: WriteDecisionState,
  ): Promise<HostResult> {
    signal.throwIfAborted();
    close?.();
    return await new Promise((resolve, reject) => {
      const title = document.createElement("h2");
      title.textContent = t("code_mode.confirm_change");
      panel.setAttribute("aria-label", title.textContent);
      const operation = document.createElement("strong");
      operation.textContent = request.operation;
      const args = document.createElement("pre");
      args.textContent = JSON.stringify(request.arguments, null, 2);
      const earlier = document.createElement("div");
      earlier.className = "erp-write-approval-applied";
      const lines = earlierLines(request.writes);
      earlier.replaceChildren(...lines.map((text) => {
        const item = document.createElement("p");
        item.textContent = text;
        return item;
      }));
      earlier.hidden = !lines.length;
      const status = document.createElement("p");
      status.setAttribute("role", "alert");
      const approve = document.createElement("button");
      approve.type = "button";
      approve.textContent = t("code_mode.approve");
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = t("common.cancel");
      panel.replaceChildren(
        title,
        earlier,
        operation,
        args,
        status,
        approve,
        cancel,
      );
      panel.hidden = false;
      root.inert = true;
      cancel.focus();
      let active = true;
      function finish() {
        active = false;
        signal.removeEventListener("abort", interrupted);
        close = undefined;
        panel.replaceChildren();
        panel.hidden = true;
        root.inert = false;
      }
      function interrupted() {
        finish();
        reject(new DOMException("Confirmation closed.", "AbortError"));
      }
      close = interrupted;
      signal.addEventListener("abort", interrupted, { once: true });
      async function decide(decision: "approve" | "cancel") {
        if (!active || approve.disabled) return;
        approve.disabled = cancel.disabled = true;
        status.textContent = t("code_mode.waiting");
        // From here on a closed dialog can no longer say the write was unsent.
        sent.decision = true;
        if (decision === "approve") sent.approved = true;
        try {
          const result = await host.callServerTool({
            name: "erpnext_confirm_write",
            arguments: { ticket: request.ticket, decision },
          });
          if (!active) {
            options.onLateResult?.(result, confirmationFrom(result));
            return;
          }
          // An earlier attempt may have reached the server, which then refuses
          // this one as already used: that refusal says nothing about the write.
          if (
            sent.failed && result.isError &&
            !isCodedMessage(textOf(result))
          ) {
            finish();
            resolve(
              lostDecision(
                request.writes,
                request.operation,
                sent.approved ? "approve" : "cancel",
              ) as HostResult,
            );
            return;
          }
          finish();
          resolve(result);
        } catch (error) {
          if (!active) {
            options.onDecisionLost?.(
              request.writes,
              request.operation,
              sent.approved ? "approve" : "cancel",
            );
            return;
          }
          // The server may have received it: remember it as unknown in case
          // the dialog closes before another attempt answers.
          sent.failed = sent.approved ? "approve" : "cancel";
          status.textContent = error instanceof Error
            ? error.message
            : String(error);
          approve.disabled = cancel.disabled = false;
        }
      }
      approve.onclick = () => void decide("approve");
      cancel.onclick = () => void decide("cancel");
    });
  }

  return {
    async resolve(
      result: HostResult,
      signal: AbortSignal,
    ): Promise<HostResult> {
      let current = result;
      let request = confirmationFrom(current);
      while (request) {
        const sent: WriteDecisionState = {
          decision: false,
        };
        try {
          current = await ask(request, signal, sent);
        } catch (error) {
          const aborted = error instanceof DOMException &&
            error.name === "AbortError";
          if (aborted && sent.failed) {
            options.onDecisionLost?.(
              request.writes,
              request.operation,
              sent.approved ? "approve" : "cancel",
            );
          } else if (!sent.decision && request.writes.length && aborted) {
            // Undecided: the earlier writes stand, this one was never sent. A
            // decision already in flight reports itself when it answers.
            options.onInterrupted?.(request.writes, request.operation);
          }
          throw error;
        }
        request = confirmationFrom(current);
      }
      return current;
    },
    close() {
      close?.();
    },
  };
}

export type WriteApproval = ReturnType<typeof createWriteApproval>;
