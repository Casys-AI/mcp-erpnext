/**
 * La pile de navigation, côté Preact : l'état, les sauts, le chargement.
 *
 * `jump(jump)` empile un niveau vide, appelle l'outil du saut, puis remplit
 * le niveau — qui garde sa payload jusqu'à ce qu'on le coupe. `patchUi`
 * écrit l'état d'interface du niveau courant (tri, page, ligne active).
 */

import { useCallback, useLayoutEffect, useMemo, useState } from "preact/hooks";
import { useT } from "./i18n-hook.ts";
import { usePolledRead } from "./usePolledRead.ts";
import { fingerprintOfResult } from "./viewer-poll.ts";
import type { ToolResultPayload } from "./refresh.ts";
import type { DocumentChangeEvent } from "./document-events.ts";
import type { Jump, ToolHost } from "./jumps.ts";
import {
  applyPolledLevel,
  jumpInto,
  refreshCurrent,
  type StackStore,
  toggleRootJump,
} from "./nav-jump.ts";
import {
  clearStale,
  createStack,
  currentLevel,
  type LevelInit,
  type LevelUi,
  markStale as markStaleLevels,
  navLevelPresentation,
  navLevelSubtitle,
  navLevelTitle,
  navRootIdentity,
  type NavStack,
  patchLevelUi,
  popLevel,
  popToLevel,
  reconcileRoot,
  reportDocumentChange as reportDocumentChangeLevels,
  stackEpoch,
} from "./nav-stack.ts";

/** Bound of one level read, as `loadLevelBody` uses. */
const LEVEL_READ_TIMEOUT_MS = 10_000;

export function useNavStack(host: ToolHost, root: LevelInit) {
  const [stack, setStack] = useState<NavStack>(() => createStack(root));
  const rootIdentity = navRootIdentity(root);

  // Les payloads d'une même ressource arrivent sans démonter le viewer : ils
  // gardent le parcours. Une autre ressource repart, elle, à son niveau 1.
  useLayoutEffect(() => {
    setStack((s) => reconcileRoot(s, root));
  }, [
    rootIdentity,
    root.title,
    root.titleKey,
    root.titleParams,
    root.titleSuffix,
    root.subtitle,
    root.subtitleKey,
    root.subtitleParams,
  ]);

  const t = useT();
  const storedCurrent = currentLevel(stack);
  const currentTitle = navLevelTitle(storedCurrent, t);
  const currentSubtitle = navLevelSubtitle(storedCurrent, t);
  const current = useMemo(
    () => navLevelPresentation(storedCurrent, t),
    [storedCurrent, currentTitle, currentSubtitle],
  );

  // La pile vit dans l'état Preact ; l'orchestration, dans `nav-jump.ts`.
  const store = useMemo<StackStore>(() => ({
    set: (update) => setStack((s) => update(s)),
  }), []);

  const jump = useCallback((jump: Jump) => jumpInto(store, host, jump), [
    store,
    host,
  ]);
  const toggleRootChild = useCallback(
    (jump: Jump, triggerKey?: string) =>
      toggleRootJump(store, host, jump, triggerKey),
    [store, host],
  );

  const pop = useCallback(() => setStack((s) => popLevel(s)), []);
  const popTo = useCallback(
    (index: number) => setStack((s) => popToLevel(s, index)),
    [],
  );
  const patchUi = useCallback((patch: Partial<LevelUi>) => {
    setStack((s) => patchLevelUi(s, currentLevel(s).id, patch));
  }, []);

  /** Une action vient de changer `subject` : les niveaux ouverts sont périmés. */
  const markStale = useCallback((subject?: string) => {
    setStack((s) => markStaleLevels(s, timeLabel(new Date()), subject));
  }, []);

  /**
   * Conserve la mutation canonique dans chaque snapshot potentiellement périmé.
   * Le transport éventuel de l'événement reste extérieur à cette pile.
   */
  const reportDocumentChange = useCallback((event: DocumentChangeEvent) => {
    const committedAt = new Date(event.committedAt);
    setStack((s) =>
      reportDocumentChangeLevels(s, timeLabel(committedAt), event)
    );
  }, []);

  // Le niveau ouvert se relit seul, sans rien montrer : la racine a son propre
  // rafraîchissement, et un niveau en chargement n'est pas à relire.
  const epoch = stackEpoch(stack);
  const levelTool = storedCurrent.loading ? undefined : storedCurrent.tool;
  const levelId = storedCurrent.id;
  const levelPoll = usePolledRead<ToolResultPayload>({
    key: `${epoch}|${levelId}|${levelTool?.name}`,
    read: levelTool
      ? (signal) =>
        host.callServerTool(
          { name: levelTool.name, arguments: levelTool.args },
          { timeout: LEVEL_READ_TIMEOUT_MS, signal },
        )
      : undefined,
    onResult: (result) => applyPolledLevel(store, levelId, epoch, result),
    fingerprint: fingerprintOfResult,
  });

  /**
   * Recharge le niveau courant s'il sait comment (un outil) ; la racine
   * relève de la vue, qui garde son propre rafraîchissement.
   */
  const refreshLevel = useCallback(() => {
    // Une lecture automatique en vol serait plus ancienne que ce clic.
    levelPoll.invalidate();
    return refreshCurrent(store, host);
  }, [store, host, levelPoll]);

  const clearStaleLevel = useCallback((id: string) => {
    setStack((s) => clearStale(s, id));
  }, []);

  return {
    stack,
    current,
    depth: stack.levels.length,
    isRoot: stack.levels.length === 1,
    jump,
    toggleRootChild,
    pop,
    popTo,
    patchUi,
    markStale,
    reportDocumentChange,
    refreshLevel,
    clearStale: clearStaleLevel,
  };
}

/** « 14:02 » — l'heure des valeurs qu'un niveau périmé affiche encore. */
function timeLabel(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export type NavStackState = ReturnType<typeof useNavStack>;
