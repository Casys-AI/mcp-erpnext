import { DOC_LIST_DEFAULT_LIMIT } from "../../doc-list-defaults.ts";
import { isMacControlClick, isMacControlClickEcho } from "../platform.ts";
import type { DocumentModel } from "../document/types.ts";
import type { SelectionGroupMemberInput } from "../selection-projection.ts";
import { pickAmountColumn, pickDateColumn } from "./columns.ts";
import { doclistRowContextItem } from "./context-items.ts";
import type { DoclistData } from "./types.ts";

/** Les colonnes d'un outil dédié peuvent être des alias absents de Frappe. */
export function doclistQueryFields(data: DoclistData): string[] {
  const request = data.refreshRequest;
  const fields = request?.arguments.fields;
  if (
    request?.toolName !== "erpnext_doc_list" || !Array.isArray(fields) ||
    !fields.every((field) => typeof field === "string")
  ) return ["name"];
  return [...new Set(["name", ...fields])];
}

export function doclistQueryParent(data: DoclistData): string | undefined {
  const request = data.refreshRequest;
  const parent = request?.arguments.parent;
  return request?.toolName === "erpnext_doc_list" &&
      typeof parent === "string" && parent.trim()
    ? parent
    : undefined;
}

function amountCurrency(
  document: Record<string, unknown>,
  amountKey: string | undefined,
): string | undefined {
  let currencyKeys: string[];
  switch (amountKey) {
    case "received_amount":
      currencyKeys = ["paid_to_account_currency"];
      break;
    case "paid_amount":
      // accounting.ts expose aussi currency comme alias de la devise payée.
      currencyKeys = ["paid_from_account_currency", "currency"];
      break;
    case "grand_total":
    case "rounded_total":
    case "net_total":
    case "total":
    case "outstanding_amount":
      currencyKeys = ["currency"];
      break;
    default:
      // Les champs base_* nécessiteraient la devise de la société, inconnue ici.
      return undefined;
  }
  for (const key of currencyKeys) {
    const currency = document[key];
    if (typeof currency === "string" && currency.trim()) return currency.trim();
  }
  return undefined;
}

export function doclistGroupMember(
  model: DocumentModel,
  columns: readonly { id: string; label: string; numeric: boolean }[],
  view: string,
  reconcileKey?: string,
): SelectionGroupMemberInput {
  const item = doclistRowContextItem(model, columns, view, reconcileKey);
  const document = model.envelope.document;
  const dateKey = pickDateColumn(columns);
  const amountKey = pickAmountColumn(columns);
  const date = dateKey ? document[dateKey] : undefined;
  const amount = amountKey ? document[amountKey] : undefined;
  const currency = amountCurrency(document, amountKey);
  return {
    name: model.envelope.name,
    label: item.label,
    ...(item.value !== undefined ? { value: item.value } : {}),
    fields: item.fields,
    fieldsSource: "row",
    ...(item.modified ? { modified: item.modified } : {}),
    ...(typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? { date }
      : {}),
    // Une valeur devenue inconnue doit effacer les bornes du précédent refresh.
    amount: currency && typeof amount === "number" && Number.isFinite(amount)
      ? amount
      : undefined,
    currency,
  };
}

function unionMembers(
  current: readonly SelectionGroupMemberInput[],
  added: readonly SelectionGroupMemberInput[],
): SelectionGroupMemberInput[] {
  return [...new Map(
    [...current, ...added].map((member) => [member.name, member]),
  ).values()];
}

/** L'identité de l'ancre survit aux tris ; sa position est recalculée au clic. */
export function extendDoclistRange(
  selectedMembers: readonly SelectionGroupMemberInput[],
  sortedFilteredMembers: readonly SelectionGroupMemberInput[],
  anchorName: string | null,
  targetName: string,
): SelectionGroupMemberInput[] {
  const target = sortedFilteredMembers.findIndex((member) =>
    member.name === targetName
  );
  if (target < 0) return [...selectedMembers];
  const anchor = sortedFilteredMembers.findIndex((member) =>
    member.name === anchorName
  );
  const from = anchor < 0 ? target : anchor;
  return unionMembers(
    selectedMembers,
    sortedFilteredMembers.slice(
      Math.min(from, target),
      Math.max(from, target) + 1,
    ),
  );
}

interface RowPointerEvent {
  detail?: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  button?: number;
  defaultPrevented?: boolean;
  target?: unknown;
  currentTarget?: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

function rowControlTarget(event: RowPointerEvent): boolean {
  const target = event.target;
  if (
    !target || typeof target !== "object" || !("closest" in target) ||
    typeof target.closest !== "function"
  ) return false;
  const control = target.closest(
    'a,button,input,label,select,textarea,[contenteditable]:not([contenteditable="false"]),[role="button"]:not([data-visual-activate]),[role="checkbox"],[role="link"]',
  );
  return Boolean(control && control !== event.currentTarget);
}

/** Les modificateurs de ligne empruntent la case, pas le détail différé. */
export function doclistRowEvents(
  { onToggle, platform }: {
    onToggle?: (shiftKey: boolean) => void;
    platform: string;
  },
) {
  const modified = (event: RowPointerEvent) =>
    Boolean(event.shiftKey || event.ctrlKey || event.metaKey);
  const consume = (event: RowPointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  return {
    onMouseDown: (event: RowPointerEvent) => {
      if (
        onToggle && event.shiftKey && event.button === 0 &&
        !rowControlTarget(event)
      ) event.preventDefault();
    },
    onClick: (event: RowPointerEvent) => {
      if (
        event.defaultPrevented || rowControlTarget(event) ||
        isMacControlClickEcho(event, platform)
      ) return;
      if (onToggle && modified(event)) {
        consume(event);
        onToggle(Boolean(event.shiftKey));
      }
    },
    onDblClick: (event: RowPointerEvent) => {
      if (rowControlTarget(event)) return;
      if (onToggle && modified(event)) {
        consume(event);
      }
    },
    onContextMenu: (event: RowPointerEvent) => {
      if (
        !onToggle || rowControlTarget(event) ||
        !isMacControlClick(event, platform)
      ) return;
      consume(event);
      onToggle(false);
    },
  };
}

/**
 * Seule une première page générique vide prouve ici l'absence de documents.
 * Une page courte, même avec limit: 0, peut être plafonnée côté serveur.
 * `count` désigne la fenêtre renvoyée, jamais le nombre total en base.
 */
export function isDoclistResultComplete(data: DoclistData): boolean {
  const request = data.refreshRequest;
  if (
    request?.toolName !== "erpnext_doc_list" ||
    data.count !== data.data.length
  ) return false;
  const args = request.arguments;
  if (
    (args.offset !== undefined && args.offset !== 0) ||
    (args.limit_start !== undefined && args.limit_start !== 0)
  ) return false;
  const limit = args.limit === undefined ? DOC_LIST_DEFAULT_LIMIT : args.limit;
  if (
    typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0
  ) return false;
  return data.count === 0;
}
