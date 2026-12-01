import { visualItemProps } from "@mcpview/components/preact/controls";
import type { ContextInteractionTarget } from "./context-interaction.ts";

/**
 * Id du texte masqué « dans le contexte » que chaque viewer porte une fois
 * (voir `ActiveContextChip`). Un élément épinglé le désigne par
 * `aria-describedby` : hors mode sélection, un élément qui ouvre aussi un
 * détail ne porte pas `aria-pressed`, et sans ce texte l'état épinglé
 * n'atteindrait pas les technologies d'assistance.
 */
export const CONTEXT_PINNED_STATUS_ID = "mcp-erpnext-context-pinned";

export function visualRowProps(
  id: string,
  detail: ContextInteractionTarget | undefined,
  selected: boolean | "mixed" | undefined,
  groupSelection = selected !== undefined,
  selectionMode = false,
) {
  return visualItemProps({
    id,
    activation: detail,
    pinned: selected,
    selectionMode,
    // Le kit pose `aria-describedby` dès que l'élément peut être épinglé : on
    // ne le passe que pour un élément réellement dans le contexte, car le texte
    // dit « dans le contexte » et serait faux sur une ligne libre.
    pinnedStatusId: selected === true ? CONTEXT_PINNED_STATUS_ID : undefined,
    selectionStart: groupSelection,
  });
}
