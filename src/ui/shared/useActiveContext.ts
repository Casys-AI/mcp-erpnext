import type { App } from "@modelcontextprotocol/ext-apps";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "preact/hooks";
import { canReplaceActiveContext } from "./active-context.ts";
import { createActiveContextController } from "./active-context-controller.ts";

export type { ActiveContextReconcileResult } from "./active-context-controller.ts";

/** The root viewer owns acknowledged context across all its nested surfaces. */
export function useActiveContext(
  app: App,
  scopeKey: string,
  sharedController?: ReturnType<typeof createActiveContextController>,
) {
  const controller = useMemo(
    () => sharedController ?? createActiveContextController(app, scopeKey),
    [app, sharedController],
  );
  const [state, setState] = useState(controller.getSnapshot);
  const supported = canReplaceActiveContext(app.getHostCapabilities());
  const [rawSelectionMode, setRawSelectionMode] = useState(false);
  const selectionMode = supported && rawSelectionMode;

  const setSelectionMode = useCallback(
    (next: boolean | ((previous: boolean) => boolean)) => {
      if (!supported) {
        setRawSelectionMode(false);
        return;
      }
      setRawSelectionMode(next);
    },
    [supported],
  );
  const toggleSelectionMode = useCallback(
    () => setSelectionMode((previous) => !previous),
    [setSelectionMode],
  );
  const exitSelectionMode = useCallback(() => setRawSelectionMode(false), []);

  // Invalidate old event handlers during render, before the layout effects.
  controller.setScope(scopeKey);
  const actions = useMemo(() => controller.actionsForScope(scopeKey), [
    controller,
    scopeKey,
  ]);

  useLayoutEffect(() => {
    const unsubscribe = controller.subscribe(setState);
    setState(controller.getSnapshot());
    return unsubscribe;
  }, [controller]);
  useLayoutEffect(() => {
    void controller.clearPreviousScope();
    setRawSelectionMode(false);
  }, [controller, scopeKey]);
  useEffect(() => {
    if (!supported) setRawSelectionMode(false);
  }, [supported]);
  useEffect(() => {
    if (!selectionMode || typeof document === "undefined") return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat) {
        return;
      }
      event.preventDefault();
      setRawSelectionMode(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selectionMode]);
  useEffect(() => {
    if (!state.evictedLabel) return;
    const timer = setTimeout(controller.dismissEviction, 2400);
    return () => clearTimeout(timer);
  }, [controller, state.evictedLabel]);
  return {
    ...state,
    supported,
    selectionMode,
    setSelectionMode,
    toggleSelectionMode,
    exitSelectionMode,
    ...actions,
  };
}
