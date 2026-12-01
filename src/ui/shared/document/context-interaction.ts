import type { RecordPinNames } from "../record-pin-coverage.ts";
import type {
  ActiveContextLocalResource,
  ContextSelectionItem,
} from "../active-context.ts";
import type {
  SelectionGroupConfig,
  SelectionGroupMemberInput,
  SelectionState,
} from "../selection-projection.ts";
import type {
  ClickIntent,
  ClickIntentCommit,
  ClickIntentRevert,
  ClickIntentSingleResult,
} from "../click-intent.ts";

export interface DocumentContextController {
  supported: boolean;
  pending: boolean;
  selection: SelectionState;
  selectionMode?: boolean;
  exitSelectionMode?: () => void;
  recordPins: (doctype: string) => RecordPinNames;
  toggleGroupMember: (
    config: Omit<SelectionGroupConfig, "scopeKey">,
    member: SelectionGroupMemberInput,
  ) => Promise<unknown>;
  setGroupMembers: (
    config: Omit<SelectionGroupConfig, "scopeKey">,
    members: readonly SelectionGroupMemberInput[],
  ) => Promise<unknown>;
  addGroupMembers: (
    config: Omit<SelectionGroupConfig, "scopeKey">,
    members: readonly SelectionGroupMemberInput[],
    singles?: readonly ContextSelectionItem[],
  ) => Promise<unknown>;
  removeGroupMembers: (
    config: Omit<SelectionGroupConfig, "scopeKey">,
    names: readonly string[],
  ) => Promise<unknown>;
  reconcileGroup: (
    reconcileKey: string,
    candidates: readonly SelectionGroupMemberInput[],
    options?: { complete?: boolean },
  ) => Promise<unknown>;
  isGroupMemberSelected: (reconcileKey: string, name: string) => boolean;
  activateMany: (items: readonly ContextSelectionItem[]) => Promise<unknown>;
  activate: (item: ContextSelectionItem) => Promise<unknown>;
  activateReversible: (
    item: ContextSelectionItem,
  ) => Promise<ClickIntentRevert | undefined>;
  toggle: (item: ContextSelectionItem) => Promise<unknown>;
  toggleReversible: (item: ContextSelectionItem) => ClickIntentCommit;
  reconcileDocument: (
    documentId: string,
    candidates: readonly ContextSelectionItem[],
  ) => Promise<unknown>;
  reconcileView: (
    reconcileKey: string,
    candidates: readonly ContextSelectionItem[],
  ) => Promise<unknown>;
  isSelected: (item: ContextSelectionItem) => boolean;
  canShareResource: (resource: ActiveContextLocalResource) => boolean;
}

/** Cible directe, sur le même contrat clic/clavier que les données des charts. */
export interface ContextInteractionTarget {
  label: string;
  /** Libelle brut du chevron, distinct de l'instruction portee par la ligne. */
  detailLabel?: string;
  item?: ContextSelectionItem;
  /** Présence dans le panier de contexte ; absente si ce canal n'existe pas. */
  selected?: boolean;
  /** État du rail d'actions distinct de la sélection de contexte. */
  expanded?: boolean;
  controls?: string;
  /** Action exclusive du double-clic / de la touche Entree. */
  onDoubleActivate?: () => void;
  doublePolicy?: ClickIntent["doublePolicy"];
  clickAction?: "detail";
  onActivate: () => ClickIntentSingleResult;
}
