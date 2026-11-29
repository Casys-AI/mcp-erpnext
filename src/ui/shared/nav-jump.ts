/**
 * L'orchestration d'un saut, sans Preact : ce que `useNavStack` fait quand
 * on lui demande d'empiler. Testée seule, avec un hôte simulé.
 *
 * Un saut à la fois ; une cible déjà en pile y remonte au lieu d'empiler ;
 * la réponse d'un outil ne touche que le niveau qui l'a demandée — un retour
 * entre-temps la laisse tomber.
 */

import {
  bodyFromResult,
  type Jump,
  levelFromJump,
  loadLevelBody,
  type ToolHost,
} from "./jumps.ts";
import type { ToolResultPayload } from "./refresh.ts";
import {
  clearStale,
  currentLevel,
  findLevelByKey,
  levelKey,
  type NavLevel,
  type NavStack,
  patchLevel,
  popToLevel,
  pushLevel,
  stackEpoch,
} from "./nav-stack.ts";

/**
 * Où la pile vit : un écrivain fonctionnel, qui reçoit l'état le plus
 * récent (le `setState` de Preact, ou une variable en test).
 */
export interface StackStore {
  set(update: (stack: NavStack) => NavStack): void;
}

export type JumpOutcome = "ignored" | "popped" | "pushed";

export type RootJumpOutcome = "closed" | "pushed" | "replaced";

export async function jumpInto(
  store: StackStore,
  host: ToolHost,
  jump: Jump,
): Promise<JumpOutcome> {
  const init = levelFromJump(jump);
  const key = levelKey(jump.tool);
  // Un porteur mutable : TypeScript ne voit pas les écritures faites dans
  // la mise à jour fonctionnelle, un `let` serait rétréci à sa valeur initiale.
  const decision = {
    outcome: "ignored" as JumpOutcome,
    id: "",
    epoch: "",
  };
  // Tout se décide sur l'état que l'écrivain fournit — jamais sur une
  // lecture d'avant : deux sauts du même tick voient chacun le précédent.
  store.set((s) => {
    // Un saut à la fois : un double clic n'empile pas deux niveaux.
    if (currentLevel(s).loading) return s;
    // La pile se replie sur elle-même : une cible déjà ouverte, on y remonte.
    const existing = findLevelByKey(s, key);
    if (existing >= 0) {
      decision.outcome = "popped";
      return popToLevel(s, existing);
    }
    const next = pushLevel(s, init);
    decision.id = currentLevel(next).id;
    decision.epoch = stackEpoch(s);
    decision.outcome = "pushed";
    return next;
  });
  if (decision.outcome !== "pushed") return decision.outcome;
  const id = decision.id;
  const loaded = await loadLevelBody(host, jump.tool);
  // `patchLevel` ne fait rien si le niveau a disparu entre-temps.
  store.set((s) => {
    if (stackEpoch(s) !== decision.epoch) return s;
    return patchLevel(s, id, {
      loading: false,
      body: loaded.body,
      count: loaded.count,
      error: loaded.error,
    });
  });
  return decision.outcome;
}

/**
 * Ouvre un saut comme enfant direct de la racine.
 *
 * La même donnée racine referme toute la branche ; une autre remplace cette
 * branche en une seule mise à jour. Le chart peut ainsi rester visible sans
 * qu'un clic sur sa racine empile accidentellement un niveau sous le détail
 * courant.
 */
export async function toggleRootJump(
  store: StackStore,
  host: ToolHost,
  jump: Jump,
  triggerKey = levelKey(jump.tool),
): Promise<RootJumpOutcome> {
  const init = { ...levelFromJump(jump), rootTriggerKey: triggerKey };
  const decision = {
    outcome: "pushed" as RootJumpOutcome,
    id: "",
    epoch: "",
  };
  store.set((s) => {
    const rootChild = s.levels[1];
    if (rootChild?.rootTriggerKey === triggerKey) {
      decision.outcome = "closed";
      return popToLevel(s, 0);
    }
    const replaced = s.levels.length > 1;
    const rootOnly = replaced ? popToLevel(s, 0) : s;
    const next = pushLevel(rootOnly, init);
    decision.id = currentLevel(next).id;
    decision.epoch = stackEpoch(s);
    decision.outcome = replaced ? "replaced" : "pushed";
    return next;
  });
  if (decision.outcome === "closed") return decision.outcome;

  const loaded = await loadLevelBody(host, jump.tool);
  store.set((s) => {
    if (stackEpoch(s) !== decision.epoch) return s;
    return patchLevel(s, decision.id, {
      loading: false,
      body: loaded.body,
      count: loaded.count,
      error: loaded.error,
    });
  });
  return decision.outcome;
}

/**
 * Recharge le niveau courant s'il sait comment (un outil) ; la racine
 * relève de la vue, qui garde son propre rafraîchissement.
 */
export async function refreshCurrent(
  store: StackStore,
  host: ToolHost,
): Promise<boolean> {
  const target: {
    id: string;
    epoch: string;
    tool?: NonNullable<NavLevel["tool"]>;
  } = {
    id: "",
    epoch: "",
  };
  store.set((s) => {
    const level = currentLevel(s);
    if (!level.tool) return s;
    target.id = level.id;
    target.epoch = stackEpoch(s);
    target.tool = level.tool;
    return patchLevel(s, level.id, { loading: true });
  });
  if (!target.tool) return false;
  const { id, epoch, tool } = target;
  const loaded = await loadLevelBody(host, tool);
  if (loaded.error) {
    // L'ancien corps reste exploitable et son bandeau périmé garde le bouton
    // de retry. Une erreur de refresh ne transforme pas une valeur connue en
    // écran vide.
    store.set((s) =>
      stackEpoch(s) === epoch ? patchLevel(s, id, { loading: false }) : s
    );
    return false;
  }
  store.set((s) => {
    if (stackEpoch(s) !== epoch) return s;
    return clearStale(
      patchLevel(s, id, {
        loading: false,
        body: loaded.body,
        count: loaded.count,
        error: undefined,
      }),
      id,
    );
  });
  return true;
}

/**
 * Puts a polled answer on a level, silently: no loading state, no change of the
 * level's own interface state (sort, page, active row). An answer that shows
 * what the level already shows touches nothing. Returns whether the level
 * changed.
 *
 * An answer that holds no body (an error, an unreadable text) throws: a failed
 * poll keeps the values on screen and says nothing.
 */
export function applyPolledLevel(
  store: StackStore,
  id: string,
  epoch: string,
  result: ToolResultPayload,
): void {
  const loaded = bodyFromResult(result);
  if (loaded.error !== undefined) throw new Error(loaded.error);
  store.set((s) => {
    if (stackEpoch(s) !== epoch) return s;
    const level = s.levels.find((l) => l.id === id);
    // A level that is loading, or gone, is not this poll's to fill.
    if (!level || level.loading) return s;
    const same = level.error === undefined && level.count === loaded.count &&
      JSON.stringify(level.body) === JSON.stringify(loaded.body);
    if (same) return clearStale(s, id);
    return clearStale(
      patchLevel(s, id, {
        body: loaded.body,
        count: loaded.count,
        error: undefined,
      }),
      id,
    );
  });
}
