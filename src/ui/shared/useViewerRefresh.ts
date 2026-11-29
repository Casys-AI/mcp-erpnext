/**
 * The viewers' data refresh: one `@mcpview/view/refresh` engine per viewer on
 * screen.
 *
 * The engine decides when to read and whether to keep the answer. The view owns
 * the read: a tool it accepts (`viewer-refresh-tools.ts`) with the arguments of
 * the result on screen, behind the `serverTools` and `_availableTools` gates.
 *
 * The viewer keeps its `app.on…` handlers and forwards every host result to
 * `hostResult()`. Focus and visibility read at once. A tick of the opt-in timer
 * waits for a full interval without a read. Nothing reads while the document is
 * hidden or while a gate is closed, checked again when the read is sent.
 */

import type { App } from "@modelcontextprotocol/ext-apps";
import {
  bindRefreshTriggers,
  createViewerRefresh,
  type RefreshState,
} from "@mcpview/view/refresh";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ToolResultPayload, UiRefreshRequestData } from "./refresh.ts";
import {
  canReadRequest,
  canRefresh,
  mapRefreshOutcome,
  readRefreshRequest,
  type RefreshFailureCode,
  refreshFailureMessage,
  RefreshNoDataError,
  type RefreshRequestCheck,
  type ViewerRefreshResult,
} from "./viewer-refresh.ts";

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
   * Opt-in timer, on top of focus and visibility. A tick is skipped when a read
   * started less than `intervalMs` ago, so it never doubles a focus read.
   */
  intervalMs?: number;
}

export interface ViewerRefreshHandle {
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
   * request clears the target.
   */
  hostResult: (payload: object | null) => RefreshRequestCheck;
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
  let lastReadAt = Number.NEGATIVE_INFINITY;
  /** Reads the engine started but a gate stopped before the tool call. */
  let stopped = 0;
  let stoppedBy: "hidden" | "unsupported" = "hidden";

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
          return options.current.app.callServerTool(
            { name: request.toolName, arguments: request.arguments },
            { timeout: options.current.timeoutMs, signal },
          );
        }
        : undefined,
    );
  };

  const engine = createViewerRefresh<ToolResultPayload>({
    timeoutMs: options.current.timeoutMs,
    floorMs: 0,
    isSupported: supported,
    onResult: (result) => {
      const payload = options.current.onResult(result);
      if (payload === null) throw new RefreshNoDataError();
      // The answer may name its own next read. Without one, this view's target
      // stays: only a host result can clear it.
      const check = readRefreshRequest(payload, options.current.acceptedTools);
      if (check.ok) retarget(check.request);
    },
    onState: (state) => {
      publishState(state);
      if (state.state !== "failed") return;
      // A throwing `onResult` is a bug of the view: keep it visible.
      if (
        state.code === "apply-failed" &&
        !(state.error instanceof RefreshNoDataError)
      ) {
        console.error("[viewer-refresh] REFRESH_APPLY_FAILED", state.error);
      }
      options.current.onError(refreshFailureMessage(state.code, state.error));
    },
  });

  const reread = async (
    trigger: "manual" | "after-write",
  ): Promise<ViewerRefreshResult> => {
    const isHidden = hidden();
    // A confirmed write drops the read on its way even when no new one starts.
    if (trigger === "after-write" && (isHidden || !supported())) {
      engine.invalidate();
    }
    // The next focus or visibility change reads.
    if (isHidden) return { status: "skipped", reason: "hidden" };
    const stoppedBefore = stopped;
    const outcome = await engine.refresh(trigger);
    // Stopped at the gate, not replaced by newer data: nothing was read.
    if (outcome.status === "superseded" && stopped > stoppedBefore) {
      return { status: "skipped", reason: stoppedBy };
    }
    return mapRefreshOutcome(outcome);
  };

  return {
    hostResult(payload: object | null): RefreshRequestCheck {
      // An unreadable or failed result applied nothing: the screen still shows
      // the previous data, and its request is what Retry and focus must read.
      // The read on its way is older than this result: it must not land over the
      // error the view shows for it.
      if (payload === null) {
        engine.invalidate();
        return { ok: false, code: "missing" };
      }
      const check = readRefreshRequest(payload, options.current.acceptedTools);
      if (!check.ok) {
        console.warn("[viewer-refresh] REFRESH_TARGET_CLEARED", {
          reason: check.code,
          toolName: check.toolName,
        });
      }
      retarget(check.ok ? check.request : null);
      return check;
    },
    invalidate: (): void => engine.invalidate(),
    hold: (): () => void => engine.hold(),
    manual: () => reread("manual"),
    afterWrite: () => reread("after-write"),
    // `window` and `document` are explicit on purpose: the npm build of
    // `@mcpview/view` 0.11.3 replaces its default `globalThis` with a shim
    // proxy, and a browser throws "Illegal invocation" when a listener is added
    // through it.
    bindTriggers: (intervalMs?: number) =>
      bindRefreshTriggers(engine, {
        window: globalThis,
        document: globalThis.document,
        intervalMs,
        // The engine's floor would delay focus too: only the timer waits.
        clock: {
          setInterval: (tick, every) =>
            globalThis.setInterval(() => {
              if (Date.now() - lastReadAt >= every) tick();
            }, every),
          clearInterval: (handle) => globalThis.clearInterval(handle as number),
        },
      }),
    dispose: (): void => engine.dispose(),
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
  const { app, availableTools, enabled = true, intervalMs } = options;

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
    invalidate: controller.invalidate,
    hold: controller.hold,
    manual: controller.manual,
    afterWrite: controller.afterWrite,
  };
}
