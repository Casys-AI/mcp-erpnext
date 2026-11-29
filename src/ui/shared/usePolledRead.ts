/**
 * Automatic update of anything a viewer shows besides its own root: an open
 * drill-down level, attachments, a detail panel loaded when a row opens.
 *
 * One `@mcpview/view/refresh` engine per source, driven by focus, visibility and
 * the shared timer (`VIEWER_POLL_MS`). Nothing here is visible: no state is
 * published while a poll runs, a failed poll keeps what is on screen, and an
 * answer equal to the one already shown is not applied.
 *
 * The viewer owns the read and what an answer changes on screen. This hook only
 * decides when to read and whether the answer is news.
 */

import {
  bindRefreshTriggers,
  createViewerRefresh,
  type RefreshOutcome,
  type RefreshTrigger,
} from "@mcpview/view/refresh";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  pausePolling,
  pollingPaused,
  userIsTyping,
  VIEWER_POLL_MS,
} from "./viewer-poll.ts";

/**
 * Binds the passive triggers of an engine: window focus, visibility and the
 * timer. The timer reads `intervalMs` after the last read was sent or answered:
 * the server caches an answer for as long, so an earlier read would only get
 * that answer back. A trigger that fires while `quiet()` is true does nothing.
 * Focus and visibility read at once.
 */
export function bindViewerPoll(
  engine: {
    refresh(trigger?: RefreshTrigger): Promise<RefreshOutcome>;
  },
  options: {
    intervalMs: number;
    /** When the last read was sent or answered; the timer counts from there. */
    lastReadAt: () => number;
    /** True while the user is typing: no passive read lands, whatever woke it. */
    quiet: () => boolean;
    /**
     * Reasons for the timer alone to wait: a write, a drag, an upload or a
     * dialog. Focus and visibility still read, as they always did.
     */
    timerQuiet?: () => boolean;
  },
): () => void {
  const gated = {
    refresh: (trigger?: RefreshTrigger): Promise<RefreshOutcome> =>
      trigger === "passive" && options.quiet()
        ? Promise.resolve({ status: "skipped", reason: "held" })
        : engine.refresh(trigger),
  };
  // `window` and `document` are explicit on purpose: the npm build of
  // `@mcpview/view` replaces its default `globalThis` with a shim proxy, and a
  // browser throws "Illegal invocation" when a listener is added through it.
  return bindRefreshTriggers(gated, {
    window: globalThis,
    document: globalThis.document,
    intervalMs: options.intervalMs,
    // The engine's floor would delay focus too: only the timer waits. It
    // checks often, as the interval is counted from an answer, not from a tick.
    clock: {
      setInterval: (tick, every) =>
        globalThis.setInterval(() => {
          if (options.timerQuiet?.()) return;
          if (Date.now() - options.lastReadAt() >= every) tick();
        }, Math.min(1_000, every / 4)),
      clearInterval: (handle) => globalThis.clearInterval(handle as number),
    },
  });
}

export interface PolledReadOptions<T> {
  /** What is read. The read restarts, and the last answer is forgotten, when it changes. */
  key: string;
  /**
   * The read, or `undefined` while there is nothing to read (loading, closed,
   * host without the tool). Evaluated when a read is sent.
   */
  read: ((signal: AbortSignal) => Promise<T>) | undefined;
  /** Put the answer on screen. Called only for an answer that differs from the last one. */
  onResult: (result: T) => void;
  /** Two answers with the same string show the same thing. Default: their JSON. */
  fingerprint?: (result: T) => string;
  /** `false` in fixture mode: no trigger and no read. Default: `true`. */
  enabled?: boolean;
  /** Extra reason to wait, on top of the pauses and typing. Passive reads only. */
  quiet?: () => boolean;
  /** Default `VIEWER_POLL_MS`. */
  intervalMs?: number;
  /** Bound of one read. Default 15000. */
  timeoutMs?: number;
}

export interface PolledRead {
  /** The user asked: read now, and apply the answer even if it equals the last one. */
  refresh: () => Promise<RefreshOutcome>;
  /** Drop the read on its way, for example because the viewer is about to write. */
  invalidate: () => void;
}

function createPolledRead<T>(
  options: { readonly current: PolledReadOptions<T> },
) {
  let lastFingerprint: string | null = null;
  let failedSince = false;
  let asked = 0;
  let lastReadAt = Number.NEGATIVE_INFINITY;

  const engine = createViewerRefresh<T>({
    timeoutMs: options.current.timeoutMs ?? 15_000,
    floorMs: 0,
    onResult: (result) => {
      const { onResult, fingerprint = JSON.stringify } = options.current;
      const next = fingerprint(result);
      // A click, or an earlier failure, always puts the answer on screen.
      if (asked === 0 && !failedSince && next === lastFingerprint) return;
      onResult(result);
      lastFingerprint = next;
      failedSince = false;
    },
    // A failed poll keeps what is on screen and says nothing.
    onState: (state) => {
      if (state.state === "failed") failedSince = true;
    },
  });

  const send = (signal: AbortSignal): Promise<T> => {
    const { read } = options.current;
    if (!read) {
      // The target went away before the effect cleared it: drop this run.
      engine.invalidate();
      return Promise.resolve(undefined as T);
    }
    lastReadAt = Date.now();
    return read(signal).finally(() => {
      lastReadAt = Date.now();
    });
  };

  return {
    engine,
    /** The thing read changed: forget the last answer and start a new interval. */
    retarget(readable: boolean): void {
      lastFingerprint = null;
      failedSince = false;
      // The viewer has just loaded what it shows: the next read is a full interval away.
      lastReadAt = Date.now();
      engine.setRead(readable ? send : undefined);
    },
    lastReadAt: (): number => lastReadAt,
    handle: {
      async refresh(): Promise<RefreshOutcome> {
        asked++;
        try {
          return await engine.refresh("manual");
        } finally {
          asked--;
        }
      },
      invalidate: (): void => engine.invalidate(),
    } satisfies PolledRead,
  };
}

export function usePolledRead<T>(options: PolledReadOptions<T>): PolledRead {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [controller] = useState(() => createPolledRead(optionsRef));
  const { enabled = true, intervalMs = VIEWER_POLL_MS } = options;
  const readable = enabled && options.read !== undefined;

  useEffect(() => {
    controller.retarget(readable);
  }, [controller, options.key, readable]);

  useEffect(() => {
    if (!enabled) return;
    return bindViewerPoll(controller.engine, {
      intervalMs,
      lastReadAt: controller.lastReadAt,
      // Anything else the screen shows stays silent while a write, a drag, an
      // upload or a dialog is under way, whatever woke the read.
      quiet: () =>
        userIsTyping() || pollingPaused() ||
        (optionsRef.current.quiet?.() ?? false),
    });
  }, [controller, enabled, intervalMs]);

  useEffect(() => () => controller.engine.dispose(), [controller]);

  return controller.handle;
}

/** Nothing polls while `active` is true: a write, a drag, an upload or a dialog. */
export function usePollPause(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return pausePolling();
  }, [active]);
}
