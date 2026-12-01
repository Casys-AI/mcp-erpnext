import type {
  ActiveContextSelection,
  ContextSelectionItem,
} from "./active-context.ts";
import { projectedRecordNames } from "./record-pin-coverage.ts";
import { t } from "./i18n.ts";
import {
  type SelectionGroup,
  selectionGroupChipSummary,
  type SelectionState,
} from "./selection-projection.ts";

export type ActiveContextChipEntry =
  & {
    key: string;
    label: string;
    summary?: string;
    view: string;
    value?: string;
  }
  & (
    | { kind: "single"; selection: ActiveContextSelection }
    | { kind: "group"; group: SelectionGroup }
  );

function rowsSelectedLabel(count: number, doctype: string): string {
  return t("context.active.rows_selected", { count, doctype });
}

export function activeContextChipEntries(
  selections: readonly ActiveContextSelection[],
  selection?: SelectionState,
): ActiveContextChipEntry[] {
  function singleEntry(single: ActiveContextSelection): ActiveContextChipEntry {
    return {
      kind: "single",
      key: JSON.stringify(["single", single.scopeKey, single.item.id]),
      ...activeContextChipItem(single.item),
      view: single.item.view,
      value: single.item.value,
      selection: single,
    };
  }
  if (!selection) return selections.map(singleEntry);
  const entries = selection.singles.map((single) => ({
    order: single.order,
    entry: singleEntry(single),
  }));
  for (const group of selection.groups) {
    if (group.members.length === 0) continue;
    const singleMember = group.members.length === 1
      ? group.members[0]
      : undefined;
    const label = singleMember
      ? (singleMember.label || singleMember.name)
      : rowsSelectedLabel(
        group.members.length,
        group.doctypeLabel ?? group.doctype,
      );
    const summary = selectionGroupChipSummary(group);
    entries.push({
      order: group.members[0].order,
      entry: {
        kind: "group",
        key: JSON.stringify(["group", group.scopeKey, group.reconcileKey]),
        label,
        ...(summary !== undefined ? { summary } : {}),
        view: group.view,
        ...(singleMember?.value !== undefined
          ? { value: singleMember.value }
          : {}),
        group,
      },
    });
  }
  return entries.sort((left, right) => left.order - right.order)
    .map(({ entry }) => entry);
}

function queryChipSummary(item: ContextSelectionItem): string | undefined {
  const query = item.query;
  if (!query) return undefined;
  const parts = item.label.split(" · ");
  const head = parts[0] ?? "";
  const rest = parts.slice(1);
  if (query.truncated && /^first \d+ of \d+ selected /.test(head)) {
    const truncated = t("context.active.truncated_selection", {
      included: query.includedCount,
      total: query.selectedCount,
    });
    return [truncated, ...rest].join(" · ");
  }
  if (!query.truncated && head.startsWith(`${query.selectedCount} `)) {
    return rest.length > 0 ? rest.join(" · ") : undefined;
  }
  const localizedLabel = rowsSelectedLabel(
    query.selectedCount,
    query.args.doctype,
  );
  return item.label && item.label !== localizedLabel ? item.label : undefined;
}

export function activeContextChipItem(
  item: ContextSelectionItem,
): { label: string; summary?: string } {
  if (!item.query || item.query.selectedCount === 1) {
    return { label: item.label };
  }
  const summary = queryChipSummary(item);
  return {
    label: rowsSelectedLabel(item.query.selectedCount, item.query.args.doctype),
    ...(summary !== undefined ? { summary } : {}),
  };
}

export function activeContextChipNotices(
  selections: readonly ActiveContextSelection[],
  selection?: SelectionState,
): string[] {
  const notices: string[] = [];
  if (selections.some(({ item }) => (item.fields?.length ?? 0) > 0)) {
    notices.push(t("context.active.details_shared"));
  }
  for (const group of selection?.groups ?? []) {
    if (group.members.length === 0) continue;
    const names = projectedRecordNames(
      selections,
      group.scopeKey,
      group.doctype,
      group.reconcileKey,
    );
    const sharedCount = group.members.filter((member) =>
      names.has(member.name)
    ).length;
    if (sharedCount < group.members.length) {
      notices.push(t("context.active.partly_shared", {
        shared: sharedCount,
        total: group.members.length,
      }));
    }
  }
  return notices;
}

type RemovalFocus<T> =
  | { kind: "outside" }
  | { kind: "single" }
  | { kind: "item"; selection: T };

export function activeContextRemovalFocus<T>(
  renderedSelections: readonly T[],
  removedIndex: number,
): RemovalFocus<T> {
  if (renderedSelections.length === 0) return { kind: "outside" };
  if (renderedSelections.length === 1) return { kind: "single" };
  return {
    kind: "item",
    selection: renderedSelections[
      Math.min(removedIndex, renderedSelections.length - 1)
    ],
  };
}
