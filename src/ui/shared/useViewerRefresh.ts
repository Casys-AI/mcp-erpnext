/**
 * The viewers' data refresh: one `@mcpview/view/refresh` engine per viewer on
 * screen.
 *
 * The engine decides when to read and whether to keep the answer. The view owns
 * the read: a tool it accepts (`viewer-refresh-tools.ts`) with the arguments of
 * the result on screen, behind the `serverTools` and `_availableTools` gates.
 *
 * The viewer keeps its `app.on…` handlers and forwards its host results to
 * `hostResult()`. Three rules hold for every viewer:
 *
 * - A write the view sent (`beginWrite`) hides its document from the host: a
 *   host result about it is ignored (`ignoresHostResult`) until a read the view
 *   started after the write call ended has been applied. No state is compared;
 *   periodic reads put right whatever the host showed.
 * - The document on screen keeps its read target: a host result about it that
 *   names no accepted request does not erase it.
 * - A read owed after a write is not dropped silently: when a host result
 *   supersedes it, it is asked again, a bounded number of times.
 *
 * Focus and visibility read at once. A tick of the timer (`VIEWER_POLL_MS`)
 * is skipped when a read started less than half an interval ago. Nothing reads while the document is
 * hidden or while a gate is closed, checked again when the read is sent. A
 * timer or focus read is a poll and stays invisible: no progress is published,
 * and an answer equal to the one on screen is not applied. Only a read the user
 * asked for (`manual`) or owes to their own write (`afterWrite`) shows progress.
 * The timer does not tick during a write call or while a pause is held
 * (`pausePolling`: a drag, an upload, a dialog); no passive read lands while the
 * user types in a field.
 */

import type { App } from "@modelcontextprotocol/ext-apps";
import { createViewerRefresh, type RefreshState } from "@mcpview/view/refresh";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ToolResultPayload, UiRefreshRequestData } from "./refresh.ts";
import { bindViewerPoll } from "./usePolledRead.ts";
import {
  fingerprintOfResult,
  pausePolling,
  pollingPaused,
  userIsTyping,
  VIEWER_POLL_MS,
} from "./viewer-poll.ts";
import {
  canReadRequest,
  canRefresh,
  documentOfPayload,
  documentOfResult,
  type DocumentRef,
  mapRefreshOutcome,
  readRefreshRequest,
  type RefreshFailureCode,
  refreshFailureMessage,
  RefreshNoDataError,
  type RefreshRequestCheck,
  sameDocument,
  type ViewerRefreshResult,
} from "./viewer-refresh.ts";

/** How many more times a reread owed after a write is asked when superseded. */
const MAX_OWED_REREADS = 3;

export interface UseViewerRefreshOptions {
  app: Pick<App, "callServerTool" | "getHostCapabilities">;
  /** Tools this viewer accepts to re-read. */
  acceptedTools: readonly string[];
  /** `_availableTools` of the payload on screen. */
  availableTools: () => readonly string[] | undefined;
  /**
   * Apply a re-read answer the way a host result is applied, synchronously.
   * Return the applied payload, or `null` when the answer holds no data.
   */
  onResult: (result: ToolResultPayload) => object | null;
  /** Message of a failed read. Skipped and superseded reads are not errors. */
  onError: (message: string) => void;
  /** Bound of one read, shared by the engine and the tool call. Fixed at mount. */
  timeoutMs: number;
  /** `false` in fixture mode: no trigger and no read. Default: `true`. */
  enabled?: boolean;
  /**
   * Period of the timer, on top of focus and visibility. A tick is skipped when
   * a read started less than half of `intervalMs` ago, so it never doubles a
   * focus read.
   * Default `VIEWER_POLL_MS`.
   */
  intervalMs?: number;
  /**
   * The document a parsed host result shows, if any. Needed only by a view that
   * calls `beginWrite`.
   */
  documentOf?: (parsed: unknown) => DocumentRef | null;
}

/** A write this view sent, from its click to the read that shows it. */
export interface ViewerWrite {
  /** The write call ended (answered or failed) and a read is to follow it. */
  callEnded: () => void;
  /** Nothing was written, or nothing is to be read back: drop the filter. */
  cancel: () => void;
}

export interface ViewerRefreshHandle {
  /** A read the user asked for, or owes to their own write, is under way. */
  refreshing: boolean;
  failure: { code: RefreshFailureCode; message: string } | null;
  /** Offer a refresh button and the reread after a write. */
  canRefresh: boolean;
  /** The request a read would use. */
  target: UiRefreshRequestData | null;
  /**
   * The host pushed a result: it takes priority over any read on its way and
   * replaces the target. Pass the applied payload, or `null` when the result
   * holds none: the read on its way is dropped all the same, so it cannot clear
   * the error just shown, but nothing replaced what is on screen, so the target
   * stays and focus and Retry keep reading it. A payload without an accepted
   * request clears the target. Pass the raw `result` too: a later read that
   * answers the same is then known to show nothing new.
   */
  hostResult: (
    payload: object | null,
    result?: ToolResultPayload,
  ) => RefreshRequestCheck;
  /**
   * A submit or cancel is about to be sent for this document, at the click. Host
   * results about it are ignored until a read the view starts after `callEnded`
   * has been applied. A read started before or during the call never frees it.
   */
  beginWrite: (document: DocumentRef) => ViewerWrite;
  /**
   * Whether a host result is about the document of a pending write, and so is
   * to be dropped before it is shown or forwarded to `hostResult`. Errors and
   * unreadable results are never ignored.
   */
  ignoresHostResult: (result: ToolResultPayload) => boolean;
  /** A write is under way or done: drop the read on its way. */
  invalidate: () => void;
  /** Block every read during local changes. Returns the release function. */
  hold: () => () => void;
  /** The user asked. Joins a read already pending. */
  manual: () => Promise<ViewerRefreshResult>;
  /** A write is confirmed: drop the read on its way and read once. */
  afterWrite: () => Promise<ViewerRefreshResult>;
}

/** Everything that outlives a render. Options are read through the ref. */
function createController(
  options: { readonly current: UseViewerRefreshOptions },
  publishState: (state: RefreshState) => void,
  publishTarget: (target: UiRefreshRequestData | null) => void,
) {
  let target: UiRefreshRequestData | null = null;
  /** The document whose result installed `target`, when it names one. */
  let targetDocument: DocumentRef | null = null;
  /** The write whose document the host may not overwrite, and its call state. */
  let pending: { doc: DocumentRef; ended: boolean } | null = null;
  /** Answers of reads started after their write call ended, and that write. */
  const afterWrite = new WeakMap<object, object>();
  /** Host results received so far: a read they supersede is owed again. */
  let hostResults = 0;
  /** Holds not released yet: a viewer that goes away must not pause the others. */
  const holds = new Set<() => void>();
  let lastReadAt = Date.now();
  /** The answer on screen, as `fingerprintOfResult` sees it. */
  let lastFingerprint: string | null = null;
  /** A read failed since the last answer was applied: the next one is applied. */
  let failedSince = false;
  /** Reads the user asked for (or owes to their write) that are not over. */
  let askedReads = 0;
  const IDLE: RefreshState = { state: "idle" };
  let engineState: RefreshState = IDLE;
  /** The failed read was one the user asked for: only then is it shown. */
  let failureAsked = false;
  let published: RefreshState = IDLE;
  /** Reads the engine started but a gate stopped before the tool call. */
  let stopped = 0;
  let stoppedBy: "hidden" | "unsupported" = "hidden";

  /** A poll shows no progress and no failure: only a read the user asked for does. */
  const publish = (): void => {
    const next: RefreshState = engineState.state === "failed"
      ? (failureAsked ? engineState : IDLE)
      : engineState.state === "refreshing" && askedReads > 0
      ? engineState
      : IDLE;
    if (
      next === published ||
      (next.state !== "failed" && next.state === published.state)
    ) return;
    published = next;
    publishState(next);
  };

  /** A write call is in flight: a read now could show the document before it. */
  const writing = (): boolean => pending !== null && !pending.ended;

  const hidden = (): boolean =>
    typeof document !== "undefined" && document.visibilityState !== "visible";

  const supported = (): boolean => {
    const { app, availableTools, enabled = true } = options.current;
    return enabled && canReadRequest(
      app.getHostCapabilities()?.serverTools,
      availableTools(),
      target,
    );
  };

  const retarget = (request: UiRefreshRequestData | null): void => {
    target = request;
    publishTarget(request);
    engine.setRead(
      request
        ? (signal) => {
          // A read parked by a hold is sent long after it was asked: the tab
          // may be hidden by now, or the payload may no longer offer the tool.
          if (hidden() || !supported()) {
            stopped++;
            stoppedBy = hidden() ? "hidden" : "unsupported";
            // Not a failure: drop the run, so this answer is never looked at.
            engine.invalidate();
            return Promise.resolve({});
          }
          lastReadAt = Date.now();
          const write = pending?.ended ? pending : null;
          const answer = options.current.app.callServerTool(
            { name: request.toolName, arguments: request.arguments },
            { timeout: options.current.timeoutMs, signal },
          ).finally(() => {
            lastReadAt = Date.now();
          });
          if (!write) return answer;
          return answer.then((result) => {
            if (typeof result === "object" && result !== null) {
              afterWrite.set(result, write);
            }
            return result;
          });
        }
        : undefined,
    );
  };

  const engine = createViewerRefresh<ToolResultPayload>({
    timeoutMs: options.current.timeoutMs,
    floorMs: 0,
    isSupported: supported,
    onResult: (result) => {
      const next = fingerprintOfResult(result);
      // Nothing new on screen: applying it again would only redraw and tell the
      // host again. A click, or a failure since the last answer, always applies.
      const unchanged = askedReads === 0 && !failedSince &&
        next === lastFingerprint;
      if (!unchanged) {
        const payload = options.current.onResult(result);
        if (payload === null) throw new RefreshNoDataError();
        // The answer may name its own next read. Without one, this view's
        // target stays: only a host result can clear it.
        const check = readRefreshRequest(
          payload,
          options.current.acceptedTools,
        );
        if (check.ok) {
          retarget(check.request);
          targetDocument = documentOfPayload(payload);
        }
        lastFingerprint = next;
        failedSince = false;
      }
      // A read started after the write call ended is on screen: the write is
      // no longer pending, whatever that read says.
      const write = afterWrite.get(result);
      if (write && pending === write) pending = null;
    },
    onState: (state) => {
      engineState = state;
      // Decided when the read fails: the click may be over before the next publish.
      failureAsked = state.state === "failed" && askedReads > 0;
      publish();
      if (state.state !== "failed") return;
      failedSince = true;
      // A throwing `onResult` is a bug of the view: keep it visible.
      if (
        state.code === "apply-failed" &&
        !(state.error instanceof RefreshNoDataError)
      ) {
        console.error("[viewer-refresh] REFRESH_APPLY_FAILED", state.error);
      }
      // A poll that fails keeps what is on screen and says nothing; the next
      // answer is applied even if equal. A click or a write owes a message.
      if (!failureAsked) return;
      options.current.onError(refreshFailureMessage(state.code, state.error));
    },
  });

  const reread = async (
    trigger: "manual" | "after-write",
  ): Promise<ViewerRefreshResult> => {
    askedReads++;
    publish();
    try {
      return await rereadAsked(trigger);
    } finally {
      askedReads--;
      publish();
    }
  };

  const rereadAsked = async (
    trigger: "manual" | "after-write",
  ): Promise<ViewerRefreshResult> => {
    for (let owed = 0;; owed++) {
      const isHidden = hidden();
      // A confirmed write drops the read on its way even when no new one starts.
      if (trigger === "after-write" && (isHidden || !supported())) {
        engine.invalidate();
      }
      // The next focus or visibility change reads.
      if (isHidden) return { status: "skipped", reason: "hidden" };
      const stoppedBefore = stopped;
      const hostResultsBefore = hostResults;
      const outcome = await engine.refresh(trigger);
      if (outcome.status === "superseded") {
        // Stopped at the gate, not replaced by newer data: nothing was read.
        if (stopped > stoppedBefore) {
          return { status: "skipped", reason: stoppedBy };
        }
        // A host result replaced the read, yet the write is still to be read
        // back: that result may predate it. Ask again, within bounds. A view
        // that drops the read itself (a follow, a newer write) owns its reread.
        if (
          trigger === "after-write" && hostResults !== hostResultsBefore &&
          owed < MAX_OWED_REREADS
        ) continue;
      }
      return mapRefreshOutcome(outcome);
    }
  };

  return {
    hostResult(
      payload: object | null,
      result?: ToolResultPayload,
    ): RefreshRequestCheck {
      hostResults++;
      lastFingerprint = payload !== null && result
        ? fingerprintOfResult(result)
        : null;
      failedSince = false;
      // An unreadable or failed result applied nothing: the screen still shows
      // the previous data, and its request is what Retry and focus must read.
      // The read on its way is older than this result: it must not land over the
      // error the view shows for it.
      if (payload === null) {
        engine.invalidate();
        return { ok: false, code: "missing" };
      }
      // Data the server has just answered: the timer counts from here.
      lastReadAt = Date.now();
      const check = readRefreshRequest(payload, options.current.acceptedTools);
      const document = documentOfPayload(payload);
      // Another document on screen: the write no longer concerns it.
      if (pending && document && !sameDocument(pending.doc, document)) {
        pending = null;
      }
      if (check.ok) {
        retarget(check.request);
      } else if (
        document && targetDocument && target &&
        sameDocument(document, targetDocument)
      ) {
        // The same document without a usable request: it keeps its own. The
        // read on its way is still older than this result.
        retarget(target);
      } else {
        console.warn("[viewer-refresh] REFRESH_TARGET_CLEARED", {
          reason: check.code,
          toolName: check.toolName,
        });
        retarget(null);
      }
      targetDocument = document;
      return check;
    },
    beginWrite(document: DocumentRef): ViewerWrite {
      const write = { doc: document, ended: false };
      pending = write;
      return {
        callEnded: () => {
          if (pending === write) write.ended = true;
        },
        cancel: () => {
          if (pending === write) pending = null;
        },
      };
    },
    ignoresHostResult(result: ToolResultPayload): boolean {
      const { documentOf } = options.current;
      if (!pending || !documentOf) return false;
      const shown = documentOfResult(result, documentOf);
      return shown !== null && sameDocument(shown, pending.doc);
    },
    invalidate: (): void => {
      // A write is under way: whatever is on screen is about to be outdated.
      lastFingerprint = null;
      engine.invalidate();
    },
    hold: (): () => void => {
      // A drag, a queued write or a read-back delay: no other read of the
      // screen may land either.
      const releaseEngine = engine.hold();
      const releasePoll = pausePolling();
      const release = () => {
        holds.delete(release);
        releaseEngine();
        releasePoll();
      };
      holds.add(release);
      return release;
    },
    manual: () => reread("manual"),
    afterWrite: () => reread("after-write"),
    bindTriggers: (intervalMs: number) =>
      bindViewerPoll(engine, {
        intervalMs,
        lastReadAt: () => lastReadAt,
        quiet: userIsTyping,
        timerQuiet: () => pollingPaused() || writing(),
      }),
    dispose: (): void => {
      for (const release of [...holds]) release();
      engine.dispose();
    },
  };
}

export function useViewerRefresh(
  options: UseViewerRefreshOptions,
): ViewerRefreshHandle {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [state, setState] = useState<RefreshState>({ state: "idle" });
  const [target, setTarget] = useState<UiRefreshRequestData | null>(null);
  // Created during the first render, so a host result can never arrive first.
  const [controller] = useState(() =>
    createController(optionsRef, setState, setTarget)
  );
  const {
    app,
    availableTools,
    enabled = true,
    intervalMs = VIEWER_POLL_MS,
  } = options;

  useEffect(() => {
    if (!enabled) return;
    return controller.bindTriggers(intervalMs);
  }, [controller, enabled, intervalMs]);
  useEffect(() => () => controller.dispose(), [controller]);

  return {
    refreshing: state.state === "refreshing",
    failure: state.state === "failed"
      ? {
        code: state.code,
        message: refreshFailureMessage(state.code, state.error),
      }
      : null,
    canRefresh: enabled && canRefresh(
      app.getHostCapabilities()?.serverTools,
      availableTools(),
      target,
    ),
    target,
    hostResult: controller.hostResult,
    beginWrite: controller.beginWrite,
    ignoresHostResult: controller.ignoresHostResult,
    invalidate: controller.invalidate,
    hold: controller.hold,
    manual: controller.manual,
    afterWrite: controller.afterWrite,
  };
}
