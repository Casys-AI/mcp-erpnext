import type { App } from "@modelcontextprotocol/ext-apps";

import { t } from "../shared/i18n.ts";

type HostResult = Awaited<ReturnType<App["callServerTool"]>>;

type WriteConfirmation = {
  ticket: string;
  operation: string;
  arguments: Record<string, unknown>;
};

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
  };
}

export interface WriteApprovalOptions {
  /**
   * A decision was sent, then the dialog closed (a new result replaced the
   * view) before its answer came back. The server acted on it anyway.
   * `needsAnotherApproval` is true when the answer asks for a further write.
   */
  onLateResult?(result: HostResult, needsAnotherApproval: boolean): void;
  /**
   * The dialog closed while a later write of the same program awaited its
   * decision. `applied` lists the writes the user had already approved and
   * ERPNext had completed; `awaiting` is the one that was never decided.
   */
  onInterrupted?(applied: readonly string[], awaiting: string): void;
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
    applied: readonly string[],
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
      const earlier = document.createElement("p");
      earlier.className = "erp-write-approval-applied";
      earlier.textContent = applied.length
        ? `${t("code_mode.applied_before")} ${summary(applied)}`
        : "";
      earlier.hidden = !applied.length;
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
        try {
          const result = await host.callServerTool({
            name: "erpnext_confirm_write",
            arguments: { ticket: request.ticket, decision },
          });
          if (!active) {
            options.onLateResult?.(
              result,
              confirmationFrom(result) !== undefined,
            );
            return;
          }
          finish();
          resolve(result);
        } catch (error) {
          if (!active) return;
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
      // A decision that is answered with another request was an approval, and
      // ERPNext completed that write before asking for the next one.
      const applied: string[] = [];
      while (request) {
        try {
          current = await ask(request, signal, applied);
        } catch (error) {
          if (
            applied.length && error instanceof DOMException &&
            error.name === "AbortError"
          ) {
            options.onInterrupted?.(applied, request.operation);
          }
          throw error;
        }
        const next = confirmationFrom(current);
        if (next) applied.push(request.operation);
        request = next;
      }
      return current;
    },
    close() {
      close?.();
    },
  };
}

export type WriteApproval = ReturnType<typeof createWriteApproval>;
