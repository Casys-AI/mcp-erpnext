/** @jsxImportSource preact */
/**
 * Panneau de détail de carte kanban — Direction B v2.
 *
 * Aucun import de @mcpview/view : les primitives viennent de ~/shared/ui.
 */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  Button,
  CONTROL_CLASS,
  CONTROL_MONO_CLASS,
  cx,
  DetailSection,
  DetailSheet,
  Field,
  RANGE_CLASS,
  SELECT_CLASS,
  SelectShell,
  SheetActions,
  StateMessage,
} from "~/shared/ui";
import type { KanbanBoardData, KanbanCardData } from "~/shared/kanban/types";
import {
  type CardDetailState,
  rebaseCardEdits,
  resolveCardDetailCloseIntent,
} from "~/shared/kanban/state";
import { ConfirmSheet, useConfirm } from "~/shared/confirm";
import { usePollPause } from "~/shared/usePolledRead";
import { getAvailableTargets } from "./KanbanViewer";
import { LocalActionButton } from "./LocalActionButton";
import { ContextToggleButton } from "~/shared/ContextToggleButton.tsx";
import { useT } from "~/shared/i18n-hook";
import type { TFunction } from "~/shared/i18n-hook";
import { hintLabel, type NavHint } from "~/shared/jumps";
import { createSingleFlightGate } from "~/shared/single-flight.ts";
import {
  canNavigateToTaskTimesheets,
  TASK_TIMESHEET_TOO_LARGE_KEY,
  type TaskTimesheetAvailability,
  taskTimesheetAvailabilityErrorMessage,
} from "~/shared/kanban/task-timesheet-availability";
import { formatInteger } from "~/shared/format";
import { kanbanBadgeLabel, kanbanStatusLabel } from "~/shared/kanban/labels";

type LocalizedMessage = string | { key: string };

function localizedMessageText(message: LocalizedMessage, t: TFunction): string {
  return typeof message === "string" ? message : t(message.key);
}

const DETAIL_SKIP_FIELDS = new Set([
  "doctype",
  "docstatus",
  "idx",
  "modified_by",
  "owner",
  "creation",
  "modified",
  "_user_tags",
  "_comments",
  "_assign",
  "_liked_by",
  "_seen",
  "__last_sync_on",
  "lft",
  "rgt",
  "old_parent",
  "is_group",
  "is_template",
  "depends_on_tasks",
  "depends_on",
]);

const READONLY_FIELDS = new Set([
  "name",
  "status",
  "workflow_state",
]);

const FIELD_LABELS: Record<string, string> = {
  name: "ID",
  subject: "sujet",
  status: "statut",
  priority: "priorité",
  project: "projet",
  progress: "progression",
  description: "description",
  exp_start_date: "date de début",
  exp_end_date: "date d'échéance",
  expected_time: "estimé (h)",
  actual_time: "temps réel (h)",
  is_milestone: "jalon",
  task_weight: "poids",
  total_costing_amount: "coût",
  total_billing_amount: "facturation",
  start: "début",
  duration: "durée",
  title: "titre",
  opportunity_from: "type de source",
  party_name: "partie",
  opportunity_amount: "montant",
  currency: "devise",
  probability: "probabilité (%)",
  opportunity_owner: "responsable",
  expected_closing: "clôture prévue",
  transaction_date: "date de création",
  contact_person: "contact",
  source: "source",
  customer: "client",
  raised_by: "créé par",
  resolution_by: "délai SLA",
  opening_date: "ouverture",
  resolution_date: "résolution",
  first_responded_on: "première réponse",
};

const BOOLEAN_FIELDS = new Set(["is_milestone", "is_group", "is_template"]);

const DATE_FIELDS = new Set([
  "exp_start_date",
  "exp_end_date",
  "expected_closing",
  "transaction_date",
  "opening_date",
  "resolution_date",
  "resolution_by",
  "first_responded_on",
]);

/* Les valeurs restent les chaînes ERPNext ; seules les étiquettes sont traduites. */
const SELECT_OPTIONS: Record<string, { value: string; label: string }[]> = {
  priority: [
    { value: "Low", label: "Faible" },
    { value: "Medium", label: "Moyen" },
    { value: "High", label: "Élevé" },
    { value: "Urgent", label: "Urgent" },
  ],
  opportunity_from: [
    { value: "Lead", label: "Prospect" },
    { value: "Customer", label: "Client" },
  ],
};

const HEADER_FIELDS = new Set([
  "name",
  "status",
  "priority",
  "subject",
  "title",
  "project",
]);
const SPECIAL_FIELDS = new Set(["progress", "is_milestone"]);
const DESCRIPTION_FIELD_NAMES = new Set([
  "description",
  "resolution_details",
  "notes",
]);

const FIELD_SECTIONS: Array<{ id: string; label: string; fields: string[] }> = [
  {
    id: "dates",
    label: "Dates",
    fields: [
      "exp_start_date",
      "exp_end_date",
      "expected_closing",
      "transaction_date",
      "opening_date",
      "resolution_date",
      "resolution_by",
      "first_responded_on",
      "start",
    ],
  },
  {
    id: "time",
    label: "Time Tracking",
    fields: ["expected_time", "actual_time", "duration", "task_weight"],
  },
  {
    id: "financial",
    label: "Financial",
    fields: [
      "opportunity_amount",
      "currency",
      "probability",
      "total_costing_amount",
      "total_billing_amount",
    ],
  },
  {
    id: "people",
    label: "People",
    fields: [
      "project",
      "opportunity_owner",
      "customer",
      "party_name",
      "contact_person",
      "raised_by",
      "source",
      "opportunity_from",
    ],
  },
];

interface ClassifiedField {
  key: string;
  value: unknown;
}

interface ClassifiedSection {
  id: string;
  label: string;
  fields: ClassifiedField[];
}

interface ClassifiedFields {
  titleField: ClassifiedField | null;
  idValue: string | null;
  statusValue: string | null;
  priorityValue: string | null;
  projectValue: string | null;
  progressValue: number | null;
  milestoneValue: number | null;
  descriptionField: ClassifiedField | null;
  sections: ClassifiedSection[];
}

function fieldLabel(key: string, t: TFunction): string {
  /* Mono minuscule — pas de capitalisation automatique. */
  const catalogKey = `kanban.field.${key}`;
  const translated = t(catalogKey);
  return translated !== catalogKey
    ? translated
    : (FIELD_LABELS[key] ?? key.replace(/_/g, " "));
}

function isDescriptionField(key: string): boolean {
  return DESCRIPTION_FIELD_NAMES.has(key);
}

function getFieldType(
  key: string,
  value: unknown,
): "boolean" | "date" | "select" | "number" | "textarea" | "text" {
  if (BOOLEAN_FIELDS.has(key)) return "boolean";
  if (DATE_FIELDS.has(key)) return "date";
  if (key in SELECT_OPTIONS) return "select";
  if (isDescriptionField(key)) return "textarea";
  if (typeof value === "number") return "number";
  return "text";
}

function classifyFields(detail: Record<string, unknown>): ClassifiedFields {
  const entries = Object.entries(detail).filter(
    ([key, value]) =>
      !DETAIL_SKIP_FIELDS.has(key) &&
      value !== null &&
      value !== undefined &&
      value !== "" &&
      typeof value !== "object",
  );

  const entryMap = new Map(entries);
  const classified = new Set<string>();

  const titleField = entries.find(([k]) => k === "subject" || k === "title");
  const idValue = entryMap.has("name") ? String(entryMap.get("name")) : null;
  const statusValue = entryMap.has("status")
    ? String(entryMap.get("status"))
    : null;
  const priorityValue = entryMap.has("priority")
    ? String(entryMap.get("priority"))
    : null;
  const projectValue = entryMap.has("project")
    ? String(entryMap.get("project"))
    : null;
  const progressValue = entryMap.has("progress")
    ? Number(entryMap.get("progress"))
    : null;
  const milestoneValue = entryMap.has("is_milestone")
    ? Number(entryMap.get("is_milestone"))
    : null;

  for (const k of HEADER_FIELDS) classified.add(k);
  for (const k of SPECIAL_FIELDS) classified.add(k);

  const descEntry = entries.find(([k]) => DESCRIPTION_FIELD_NAMES.has(k));
  const descriptionField = descEntry
    ? { key: descEntry[0], value: descEntry[1] }
    : null;
  if (descEntry) classified.add(descEntry[0]);

  const sections: ClassifiedSection[] = [];
  for (const section of FIELD_SECTIONS) {
    const fields: ClassifiedField[] = [];
    for (const fieldName of section.fields) {
      if (entryMap.has(fieldName) && !classified.has(fieldName)) {
        fields.push({ key: fieldName, value: entryMap.get(fieldName)! });
        classified.add(fieldName);
      }
    }
    if (fields.length > 0) {
      sections.push({ id: section.id, label: section.label, fields });
    }
  }

  const remaining: ClassifiedField[] = [];
  for (const [key, value] of entries) {
    if (!classified.has(key)) {
      remaining.push({ key, value });
    }
  }
  if (remaining.length > 0) {
    sections.push({ id: "details", label: "Details", fields: remaining });
  }

  return {
    titleField: titleField
      ? { key: titleField[0], value: titleField[1] }
      : null,
    idValue,
    statusValue,
    priorityValue,
    projectValue,
    progressValue,
    milestoneValue,
    descriptionField,
    sections,
  };
}

/**
 * Les sections métier ne sont pas des formulaires indépendants : leurs champs
 * se comparent. On les place donc sur une grille courte, dont la densité suit
 * le nombre réel de valeurs plutôt que de réserver des colonnes vides.
 */
function sectionGridClass(section: ClassifiedSection): string {
  if (section.fields.length >= 3) return "sm:grid-cols-3";
  if (section.fields.length === 2) return "sm:grid-cols-2";
  return "grid-cols-1";
}

function editedControlClass(base: string, edited: boolean): string {
  return cx(base, "min-w-0", edited && "!border-accent !bg-accent/10");
}

/* ── Primitives locales ──────────────────────────────────────────── */

/** Badge chip de métadonnée (identifiant, statut, feedback). */
function Badge(
  { children, tone }: {
    children: preact.ComponentChildren;
    tone?: string;
  },
) {
  const toneClass = tone === "danger"
    ? "bg-bad/10 dark:bg-bad/14 text-bad border-bad/20"
    : tone === "success"
    ? "bg-ok/10 dark:bg-ok/14 text-ok border-ok/20"
    : tone === "warning"
    ? "bg-warn/10 dark:bg-warn/14 text-warn-text border-warn/20"
    : tone === "info"
    ? "bg-accent/10 dark:bg-accent/14 text-accent border-accent-edge"
    : "bg-count border-line text-ink-muted";

  return (
    <span
      class={cx(
        "inline-flex items-center gap-1 rounded-badge border px-[7px] py-0.5",
        "font-mono text-chip",
        toneClass,
      )}
    >
      {children}
    </span>
  );
}

/* ── Contrôle de champ générique ─────────────────────────────────── */

function fieldControl(
  fieldKey: string,
  value: unknown,
  editedFields: Record<string, string>,
  onFieldChange: (key: string, value: string) => void,
  t: TFunction,
  editable: boolean,
): JSX.Element {
  const isReadonly = READONLY_FIELDS.has(fieldKey);
  const isEdited = fieldKey in editedFields;
  const displayValue = isEdited ? editedFields[fieldKey] : String(value);
  const type = getFieldType(fieldKey, value);

  if (isReadonly || !editable) {
    return (
      <span
        dir="auto"
        class={cx(
          "min-w-0 break-words text-data text-ink-2",
          type === "textarea" && "whitespace-pre-wrap",
        )}
      >
        {fieldKey === "status" || fieldKey === "workflow_state"
          ? kanbanStatusLabel(String(value), t)
          : type === "select"
          ? kanbanBadgeLabel(String(value), t)
          : String(value)}
      </span>
    );
  }

  switch (type) {
    case "boolean": {
      const checked = isEdited ? displayValue === "1" : value === 1;
      return (
        <button
          type="button"
          aria-pressed={checked}
          class={cx(
            "rounded-control border px-3 py-[5px] font-mono text-chip transition-colors",
            checked
              ? "bg-accent/14 border-accent-edge text-accent"
              : "bg-control border-line text-ink-muted hover:text-ink",
          )}
          onClick={() => {
            const current = isEdited ? displayValue === "1" : value === 1;
            onFieldChange(fieldKey, current ? "0" : "1");
          }}
        >
          {checked ? t("kanban.modal.bool.yes") : t("kanban.modal.bool.no")}
        </button>
      );
    }
    case "select":
      return (
        <SelectShell>
          <select
            class={editedControlClass(SELECT_CLASS, isEdited)}
            value={displayValue}
            onChange={(e) =>
              onFieldChange(
                fieldKey,
                (e.currentTarget as HTMLSelectElement).value,
              )}
          >
            {SELECT_OPTIONS[fieldKey]?.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(`kanban.select.${fieldKey}.${opt.value}`)}
              </option>
            ))}
          </select>
        </SelectShell>
      );
    case "date":
      return (
        <input
          dir="auto"
          class={editedControlClass(CONTROL_MONO_CLASS, isEdited)}
          type="date"
          value={displayValue}
          onInput={(e) =>
            onFieldChange(
              fieldKey,
              (e.currentTarget as HTMLInputElement).value,
            )}
        />
      );
    case "number":
      return (
        <input
          dir="auto"
          class={editedControlClass(CONTROL_MONO_CLASS, isEdited)}
          type="number"
          value={displayValue}
          onInput={(e) =>
            onFieldChange(
              fieldKey,
              (e.currentTarget as HTMLInputElement).value,
            )}
        />
      );
    case "textarea":
      return (
        <textarea
          dir="auto"
          aria-label={fieldLabel(fieldKey, t)}
          class={cx(editedControlClass(CONTROL_CLASS, isEdited), "resize-y")}
          rows={3}
          value={displayValue}
          onInput={(e) =>
            onFieldChange(
              fieldKey,
              (e.currentTarget as HTMLTextAreaElement).value,
            )}
        />
      );
    default:
      return (
        <input
          dir="auto"
          class={editedControlClass(CONTROL_CLASS, isEdited)}
          type="text"
          value={displayValue}
          onInput={(e) =>
            onFieldChange(
              fieldKey,
              (e.currentTarget as HTMLInputElement).value,
            )}
        />
      );
  }
}

/* ── Assignés ────────────────────────────────────────────────────── */

export type AssignableUser = { name: string; full_name?: string };

function parseAssignees(value: unknown): string[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch (error) {
    console.warn("[parseAssignees] Could not parse _assign:", error, value);
    return [];
  }
}

function AssigneesSection({
  assignees,
  onAssign,
  onUnassign,
  onLoadUsers,
}: {
  assignees: string[];
  onAssign?: (assignTo: string) => Promise<void>;
  onUnassign?: (assignee: string) => Promise<void>;
  onLoadUsers?: () => Promise<AssignableUser[]>;
}) {
  const t = useT();
  const [users, setUsers] = useState<AssignableUser[] | null>(null);
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null);
  const [selected, setSelected] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<LocalizedMessage | null>(null);

  useEffect(() => {
    if (!onLoadUsers) {
      setUsers([]);
      return;
    }
    let cancelled = false;
    onLoadUsers()
      .then((loaded) => {
        if (!cancelled) setUsers(loaded);
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadError(
            error instanceof Error
              ? error.message
              : { key: "kanban.assignees.error.load_users" },
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const options = (users ?? []).filter(
    (user) => !assignees.includes(user.name),
  );

  async function handleAssign() {
    if (!onAssign || !selected || assigning) return;
    setAssigning(true);
    setAssignError(null);
    try {
      await onAssign(selected);
      setSelected("");
    } catch (error) {
      setAssignError(
        error instanceof Error
          ? error.message
          : { key: "kanban.assignees.error.assign" },
      );
    } finally {
      setAssigning(false);
    }
  }

  async function handleUnassign(assignee: string) {
    if (!onUnassign || removing) return;
    setRemoving(assignee);
    setAssignError(null);
    try {
      await onUnassign(assignee);
    } catch (error) {
      setAssignError(
        error instanceof Error
          ? error.message
          : { key: "kanban.assignees.error.unassign" },
      );
    } finally {
      setRemoving(null);
    }
  }

  return (
    <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
      <span class="shrink-0 font-mono text-chip text-ink-faint">
        {t("kanban.modal.section.assignees")}
      </span>
      <div
        class="flex min-w-0 max-w-full flex-wrap items-center gap-1.5"
        role="group"
        aria-label={t("kanban.modal.section.assignees")}
      >
        {assignees.length === 0 && (
          <span class="text-data text-ink-muted italic">
            {t("common.no_assignee")}
          </span>
        )}
        {assignees.map((email) => (
          <Badge key={email} tone="info">
            <span dir="auto" class="min-w-0 break-all" title={email}>
              {email}
            </span>
            {onUnassign && (
              <button
                type="button"
                aria-label={t("kanban.assignees.remove_aria", { email })}
                title={t("kanban.assignees.remove_aria", { email })}
                disabled={removing !== null}
                class="ms-1 text-chip text-accent hover:text-bad transition-colors disabled:opacity-50"
                onClick={() => void handleUnassign(email)}
              >
                {removing === email ? "…" : "×"}
              </button>
            )}
          </Badge>
        ))}
      </div>
      {onAssign && onLoadUsers && (
        <div class="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <SelectShell>
            <select
              aria-label={t("kanban.assignees.select_label")}
              class={cx(SELECT_CLASS, "!w-auto min-w-0 max-w-full")}
              value={selected}
              onChange={(e) =>
                setSelected((e.currentTarget as HTMLSelectElement).value)}
              disabled={assigning || (users === null && !loadError)}
            >
              <option value="">
                {users === null
                  ? (loadError
                    ? t("kanban.assignees.placeholder_error")
                    : t("common.loading"))
                  : t("kanban.assignees.placeholder_select")}
              </option>
              {options.map((user) => (
                <option key={user.name} value={user.name}>
                  {user.full_name
                    ? `${user.full_name} (${user.name})`
                    : user.name}
                </option>
              ))}
            </select>
          </SelectShell>
          {selected && (
            <Button
              disabled={assigning}
              onClick={() => void handleAssign()}
            >
              {assigning
                ? t("kanban.assignees.assigning")
                : t("kanban.assignees.assign_btn")}
            </Button>
          )}
        </div>
      )}
      {(assignError ?? loadError) && (
        /* Erreur inline : des données sont déjà affichées — pas de StateMessage tone="bad". */
        <p class="border-s-2 border-bad ps-2.5 text-chip text-bad">
          {localizedMessageText((assignError ?? loadError)!, t)}
        </p>
      )}
    </div>
  );
}

/* ── CardDetailModal ──────────────────────────────────────────────── */

export function CardDetailModal({
  detail,
  board,
  onClose,
  onMove,
  onSave,
  onAssign,
  onUnassign,
  onLoadUsers,
  onNavigate,
  hints,
  onJump,
  onViewList,
  timesheetAvailability = { status: "unavailable" },
  onRecheckTimesheets,
  contextSupported = false,
  isPinned = false,
  onTogglePin,
}: {
  detail: CardDetailState;
  board: KanbanBoardData;
  onClose: () => void;
  onMove: (card: KanbanCardData, toColumn: string, label: string) => void;
  onSave?: (
    doctype: string,
    name: string,
    data: Record<string, string>,
  ) => void;
  onAssign?: (
    doctype: string,
    name: string,
    assignTo: string,
  ) => Promise<void>;
  onUnassign?: (
    doctype: string,
    name: string,
    assignee: string,
  ) => Promise<void>;
  onLoadUsers?: () => Promise<AssignableUser[]>;
  onNavigate?: (message: string) => Promise<boolean>;
  onViewList?: () => void;
  timesheetAvailability?: TaskTimesheetAvailability;
  onRecheckTimesheets?: () => void;
  /**
   * Hints de navigation du tableau (issus de `_sendMessageHints`).
   * Présents uniquement quand l'hôte relaie les outils serveur.
   */
  hints?: NavHint[];
  /**
   * Déclenche un saut de navigation dans la pile — disponible uniquement quand
   * `hints` est fourni. La popin reste dans l'état du niveau ; le saut empile un niveau plein cadre.
   */
  onJump?: (hint: NavHint, cardId: string) => void;
  contextSupported?: boolean;
  isPinned?: boolean;
  onTogglePin?: () => void;
}) {
  const t = useT();
  const discardConfirm = useConfirm();
  const [editedFields, setEditedFields] = useState<Record<string, string>>({});
  const editRevisionRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const saveGenerationRef = useRef(0);
  const selectedCardIdRef = useRef(detail.selectedCardId);
  const cardDetailRef = useRef(detail.cardDetail);
  const [saving, setSaving] = useState(false);
  // Nothing is read again while the user has unsaved edits or a save is under way.
  usePollPause(saving || Object.keys(editedFields).length > 0);
  const [saveMessage, setSaveMessage] = useState<
    { text: LocalizedMessage; isError: boolean } | null
  >(null);
  const [navigatePendingKey, setNavigatePendingKey] = useState<string | null>(
    null,
  );
  const [navigateFailed, setNavigateFailed] = useState(false);
  const navigateGateRef = useRef(createSingleFlightGate());

  cardDetailRef.current = detail.cardDetail;
  if (selectedCardIdRef.current !== detail.selectedCardId) {
    selectedCardIdRef.current = detail.selectedCardId;
    saveGenerationRef.current += 1;
  }

  useEffect(() => {
    editRevisionRef.current += 1;
    saveInFlightRef.current = false;
    setEditedFields({});
    setSaving(false);
    setSaveMessage(null);
    setNavigatePendingKey(null);
    setNavigateFailed(false);
    navigateGateRef.current.reset();
    discardConfirm.dismiss();
    return () => navigateGateRef.current.reset();
  }, [detail.selectedCardId]);

  if (!detail.selectedCardId) return null;

  const selectedCardId = detail.selectedCardId;
  const card = board.cards.find((c) => c.id === detail.selectedCardId);
  const cardTitle = card?.title ?? detail.selectedCardId;
  const availableTargets = card
    ? getAvailableTargets(board, card.columnId, t)
    : [];
  const hasEdits = Object.keys(editedFields).length > 0;
  const canEdit = Boolean(onSave);

  function requestDiscard(
    onConfirm: () => void,
    actionLabelKey: string,
  ) {
    if (resolveCardDetailCloseIntent(editedFields) === "close") {
      onConfirm();
      return;
    }
    discardConfirm.request({
      subject: selectedCardId,
      title: t("kanban.modal.discard.title"),
      titleKey: "kanban.modal.discard.title",
      detail: t("kanban.modal.discard.detail"),
      detailKey: "kanban.modal.discard.detail",
      actionLabel: t(actionLabelKey),
      actionLabelKey,
      onConfirm,
    });
  }

  function requestClose() {
    requestDiscard(onClose, "kanban.modal.discard.action");
  }

  function handleFieldChange(key: string, value: string) {
    if (!canEdit) return;
    editRevisionRef.current += 1;
    setEditedFields((prev) => {
      if (saveInFlightRef.current) return { ...prev, [key]: value };
      const original = detail.cardDetail
        ? String(detail.cardDetail[key] ?? "")
        : "";
      if (value === original) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: value };
    });
    setSaveMessage(null);
  }

  async function handleSave() {
    if (
      !hasEdits || !onSave || !detail.selectedCardId ||
      saveInFlightRef.current
    ) return;
    const submittedCardId = detail.selectedCardId;
    const originalDetail = detail.cardDetail ?? {};
    const submittedFields = { ...editedFields };
    const submittedRevision = editRevisionRef.current;
    const saveGeneration = ++saveGenerationRef.current;
    saveInFlightRef.current = true;
    setSaving(true);
    setSaveMessage(null);
    try {
      await onSave(board.doctype, submittedCardId, submittedFields);
      if (
        saveGeneration !== saveGenerationRef.current ||
        selectedCardIdRef.current !== submittedCardId
      ) return;
      const hydratedDetail = cardDetailRef.current;
      const canonical = hydratedDetail !== originalDetail && hydratedDetail
        ? hydratedDetail
        : { ...originalDetail, ...submittedFields };
      setSaveMessage(
        editRevisionRef.current === submittedRevision
          ? { text: { key: "kanban.modal.saved" }, isError: false }
          : null,
      );
      setEditedFields((current) => rebaseCardEdits(current, canonical));
    } catch (error) {
      if (
        saveGeneration !== saveGenerationRef.current ||
        selectedCardIdRef.current !== submittedCardId
      ) return;
      setEditedFields((current) => rebaseCardEdits(current, originalDetail));
      setSaveMessage({
        text: error instanceof Error
          ? error.message
          : { key: "kanban.modal.save_error" },
        isError: true,
      });
    } finally {
      if (saveGeneration === saveGenerationRef.current) {
        saveInFlightRef.current = false;
        setSaving(false);
      }
    }
  }

  async function handleNavigate(key: string, message: string) {
    if (!onNavigate) return;
    const token = navigateGateRef.current.begin();
    if (token === null) return;
    setNavigatePendingKey(key);
    setNavigateFailed(false);
    let sent = false;
    try {
      sent = await onNavigate(message);
    } catch {
      sent = false;
    }
    if (!navigateGateRef.current.settle(token)) return;
    setNavigatePendingKey(null);
    setNavigateFailed(!sent);
  }

  if (discardConfirm.pending) {
    return <ConfirmSheet confirm={discardConfirm} />;
  }

  const classified = detail.cardDetail
    ? classifyFields(detail.cardDetail)
    : null;

  const milestoneOn = classified
    ? (editedFields.is_milestone !== undefined
      ? editedFields.is_milestone === "1"
      : classified.milestoneValue === 1)
    : false;

  /* Titre affiché dans l'en-tête : reflète la valeur en cours d'édition. */
  const titleKey = classified?.titleField?.key;
  const titleOriginal = classified?.titleField
    ? String(classified.titleField.value)
    : cardTitle;
  const sheetTitle = titleKey && editedFields[titleKey] !== undefined
    ? editedFields[titleKey]
    : titleOriginal;

  /* Progression actuelle (editée ou originale). */
  const currentProgress = classified?.progressValue !== null
    ? (editedFields.progress !== undefined
      ? Number(editedFields.progress)
      : (classified?.progressValue ?? 0))
    : 0;

  /*
   * Pied de modale en deux rangées SheetActions :
   * - Rangée 1 : Enregistrer / Annuler / badge feedback (action qui engage le document)
   * - Rangée 2 : Déplacer vers + boutons colonnes + liens de navigation
   * SheetActions gère le filet via first:border-t-0.
   */
  // Quand onJump est fourni (outils relayés) ET que le tableau a des hints,
  // les boutons de navigation deviennent des sauts dans la pile.
  // Sinon, on conserve les boutons sendMessage existants (fallback).
  const hasJumpNav = !!onJump && (hints?.length ?? 0) > 0 &&
    !!detail.selectedCardId;
  // Les boutons d'origine restent : un saut s'ajoute, il ne remplace pas
  // ce qui n'a pas d'équivalent dans les hints du serveur.
  const hasSendMessageNav = !!onNavigate && !!detail.selectedCardId;
  // Un bouton d'origine s'efface quand un saut porte la même clé : pas de doublon.
  const jumpKeys = new Set(
    (hasJumpNav ? hints! : []).map((hint) => hint.key).filter(Boolean),
  );
  const hasSecondaryRow = (!!card && availableTargets.length > 0) ||
    hasJumpNav || hasSendMessageNav || !!onViewList || board.doctype === "Task";
  const timesheetHasCount = timesheetAvailability.status === "present";
  const timesheetCanNavigate = canNavigateToTaskTimesheets(
    timesheetAvailability,
  );
  const timesheetLabel = timesheetAvailability.status === "present"
    ? t("kanban.timesheets.count", {
      count: formatInteger(timesheetAvailability.count),
    })
    : t("kanban.modal.nav.timesheets");
  const timesheetStatusLabel = timesheetAvailability.status === "error" &&
      timesheetAvailability.messageKey === TASK_TIMESHEET_TOO_LARGE_KEY
    ? taskTimesheetAvailabilityErrorMessage(timesheetAvailability, t)
    : t(
      `kanban.timesheets.${
        timesheetAvailability.status === "empty"
          ? "empty"
          : timesheetAvailability.status === "loading"
          ? "loading"
          : timesheetAvailability.status === "error"
          ? "error"
          : "unavailable"
      }`,
    );
  const timesheetErrorAnnouncement = timesheetAvailability.status === "error"
    ? taskTimesheetAvailabilityErrorMessage(timesheetAvailability, t)
    : undefined;

  const footer = (
    <>
      {onSave && detail.cardDetail &&
        (hasEdits || saving || saveMessage?.isError) && (
        <SheetActions class="!py-2">
          <Button
            variant="accent"
            disabled={!hasEdits || saving}
            onClick={() => void handleSave()}
          >
            {saving ? t("kanban.modal.saving") : t("kanban.modal.save")}
          </Button>
          {hasEdits && (
            <Button
              variant="quiet"
              disabled={saving}
              onClick={() => {
                setEditedFields({});
                setSaveMessage(null);
              }}
            >
              {t("common.cancel")}
            </Button>
          )}
          {saveMessage && (
            <Badge tone={saveMessage.isError ? "danger" : "success"}>
              {localizedMessageText(saveMessage.text, t)}
            </Badge>
          )}
        </SheetActions>
      )}

      {hasSecondaryRow && (
        <SheetActions
          class="!py-2"
          label={card && availableTargets.length > 0
            ? t("kanban.modal.move_to")
            : undefined}
        >
          {card && availableTargets.length > 0 &&
            availableTargets.map((target) => (
              <Button
                key={target.columnId}
                variant="secondary"
                onClick={() => {
                  requestDiscard(() => {
                    onMove(card, target.columnId, target.label);
                    onClose();
                  }, "kanban.modal.discard.move_action");
                }}
              >
                {target.color && (
                  <span
                    aria-hidden="true"
                    class="inline-block me-1.5 rounded-full"
                    style={{
                      width: 6,
                      height: 6,
                      /* Couleur de colonne issue des données — seul cas légitime de style inline pour une couleur. */
                      background: target.color,
                    }}
                  />
                )}
                {target.label}
              </Button>
            ))}
          {/* « Aller à » : les sauts, puis les phrases — sur leur propre ligne, distincts du déplacement */}
          {(hasJumpNav || hasSendMessageNav || onViewList) && (
            <span class="mt-1 basis-full font-mono text-[10px] uppercase tracking-label text-ink-faint">
              {t("nav.goto")}
            </span>
          )}
          {onViewList && (
            <LocalActionButton
              label={t(`kanban.modal.nav.view_list.${board.doctype}`)}
              opensDetail
              variant="info"
              onClick={() =>
                requestDiscard(
                  onViewList,
                  "kanban.modal.discard.continue_action",
                )}
            />
          )}
          {hasJumpNav &&
            hints!.filter((hint) =>
              hint.key !== "timesheets" || timesheetCanNavigate
            ).map((hint) => (
              <LocalActionButton
                key={hint.key ?? hint.label}
                label={hint.key === "timesheets"
                  ? timesheetLabel
                  : hintLabel(hint)}
                opensDetail
                variant="info"
                onClick={() =>
                  requestDiscard(
                    () => onJump!(hint, detail.selectedCardId!),
                    "kanban.modal.discard.continue_action",
                  )}
              />
            ))}
          {/* Boutons sendMessage — comportement d'origine, sans outils */}
          {hasSendMessageNav && (
            <>
              {!onViewList && (
                <LocalActionButton
                  label={t(`kanban.modal.nav.request_list.${board.doctype}`)}
                  variant="info"
                  disabled={navigatePendingKey !== null}
                  loading={navigatePendingKey === "view_list"}
                  onClick={() =>
                    void handleNavigate(
                      "view_list",
                      t("kanban.nav.view_list.message", {
                        doctype: board.doctype,
                        id: detail.selectedCardId,
                      }),
                    )}
                />
              )}
              {board.doctype === "Task" && !jumpKeys.has("timesheets") &&
                (timesheetCanNavigate ||
                  timesheetAvailability.status === "unavailable") &&
                (
                  <LocalActionButton
                    label={timesheetCanNavigate
                      ? timesheetLabel
                      : t("kanban.modal.nav.request_timesheets")}
                    variant="info"
                    disabled={navigatePendingKey !== null}
                    loading={navigatePendingKey === "timesheets"}
                    onClick={() =>
                      void handleNavigate(
                        "timesheets",
                        t("kanban.nav.timesheets.message", {
                          id: detail.selectedCardId,
                        }),
                      )}
                  />
                )}
              {board.doctype === "Opportunity" && !jumpKeys.has("quotations") &&
                (
                  <LocalActionButton
                    label={t("kanban.modal.nav.quotations")}
                    variant="info"
                    disabled={navigatePendingKey !== null}
                    loading={navigatePendingKey === "quotations"}
                    onClick={() =>
                      void handleNavigate(
                        "quotations",
                        t("kanban.nav.quotations.message", {
                          id: detail.selectedCardId,
                        }),
                      )}
                  />
                )}
              {board.doctype === "Issue" && !jumpKeys.has("tasks") && (
                <LocalActionButton
                  label={t("kanban.modal.nav.related_tasks")}
                  variant="info"
                  disabled={navigatePendingKey !== null}
                  loading={navigatePendingKey === "tasks"}
                  onClick={() =>
                    void handleNavigate(
                      "tasks",
                      t("kanban.nav.tasks.message", {
                        id: detail.selectedCardId,
                      }),
                    )}
                />
              )}
              {(navigatePendingKey !== null || navigateFailed) && (
                <span
                  role="status"
                  aria-live="polite"
                  class={cx(
                    "basis-full font-mono text-chip",
                    navigateFailed ? "text-bad" : "text-ink-faint",
                  )}
                >
                  {t(
                    navigateFailed ? "message.send_error" : "message.sending",
                  )}
                </span>
              )}
            </>
          )}
          {board.doctype === "Task" && !timesheetHasCount && (
            <span
              role="status"
              aria-live="polite"
              aria-label={timesheetErrorAnnouncement}
              class={cx(
                "font-mono text-chip",
                timesheetAvailability.status === "error"
                  ? "text-bad"
                  : "text-ink-faint",
              )}
            >
              {timesheetStatusLabel}
              {timesheetAvailability.status === "error" &&
                onRecheckTimesheets && (
                <button
                  type="button"
                  class="ms-2 underline focus-visible:outline-2 focus-visible:outline-accent"
                  title={timesheetErrorAnnouncement}
                  onClick={onRecheckTimesheets}
                >
                  {t("common.retry")}
                </button>
              )}
            </span>
          )}
          {board.doctype === "Task" && timesheetHasCount &&
            !jumpKeys.has("timesheets") && !hasSendMessageNav && (
            <span class="font-mono text-chip text-ink-muted">
              {timesheetLabel}
            </span>
          )}
        </SheetActions>
      )}
    </>
  );

  const columnColor = card
    ? board.columns.find((column) => column.id === card.columnId)?.color
    : undefined;
  const priority = editedFields.priority ?? classified?.priorityValue;
  const priorityTone = priority === "Urgent" || priority === "High"
    ? "text-bad !border-bad/20 !bg-bad/10"
    : priority === "Medium"
    ? "text-warn-text !border-warn/20 !bg-warn/10"
    : priority === "Low"
    ? "text-ok !border-ok/20 !bg-ok/10"
    : "text-ink-muted !bg-count";
  const dates = classified?.sections.find((section) => section.id === "dates");
  const project = editedFields.project ?? classified?.projectValue;
  const assignees = (() => {
    const raw = detail.cardDetail?._assign;
    const fromDetail = parseAssignees(raw);
    if (fromDetail.length) return fromDetail;
    if (typeof raw === "string" && raw) return [];
    return card?.assignee ? [card.assignee] : [];
  })();
  const relatedSections =
    classified?.sections.filter((section) =>
      section.id === "time" || section.id === "financial"
    ) ?? [];
  const primarySections =
    classified?.sections.filter((section) =>
      section.id !== "dates" && section.id !== "time" &&
      section.id !== "financial"
    ) ?? [];
  const hasPrimary = !!classified?.descriptionField ||
    primarySections.length > 0;

  function renderSection(section: ClassifiedSection, compact = false) {
    return (
      <DetailSection
        dense
        key={section.id}
        label={t(`kanban.section.${section.id}`)}
      >
        <div
          class={cx(
            "grid grid-cols-1 gap-x-3 gap-y-2",
            compact && section.fields.length >= 2
              ? "grid-cols-2"
              : sectionGridClass(section),
          )}
        >
          {section.fields.map((field) => (
            <Field key={field.key} label={fieldLabel(field.key, t)}>
              {fieldControl(
                field.key,
                field.value,
                editedFields,
                handleFieldChange,
                t,
                canEdit,
              )}
            </Field>
          ))}
        </div>
      </DetailSection>
    );
  }

  return (
    <DetailSheet
      title={sheetTitle}
      eyebrow={classified ? undefined : selectedCardId}
      titleContent={classified?.titleField
        ? (canEdit
          ? (
            <input
              type="text"
              dir="auto"
              aria-label={fieldLabel(classified.titleField.key, t)}
              class={editedControlClass(
                "w-full min-w-0 rounded-control border border-transparent bg-transparent px-1 py-0.5 font-display text-card-title font-semibold text-ink hover:border-line focus:border-accent focus:outline-none",
                classified.titleField.key in editedFields,
              )}
              value={sheetTitle}
              onInput={(event) =>
                handleFieldChange(
                  classified.titleField!.key,
                  event.currentTarget.value,
                )}
            />
          )
          : (
            <h2
              dir="auto"
              class="break-words font-display text-card-title font-semibold text-ink"
            >
              {sheetTitle}
            </h2>
          ))
        : undefined}
      headerMeta={(classified || (contextSupported && onTogglePin))
        ? (
          <div class="mt-1 flex flex-wrap items-center gap-2">
            {classified && (
              <>
                <span
                  dir="auto"
                  class="max-w-[9rem] truncate font-mono text-chip text-ink-faint"
                  title={classified.idValue ?? selectedCardId}
                >
                  {classified.idValue ?? selectedCardId}
                </span>
                {classified.statusValue && (
                  <span
                    class="rounded-badge border px-2 py-1 font-mono text-chip"
                    style={columnColor
                      ? { color: columnColor, borderColor: columnColor }
                      : undefined}
                  >
                    {kanbanStatusLabel(classified.statusValue, t)}
                  </span>
                )}
                {priority != null && (canEdit
                  ? (
                    <SelectShell>
                      <select
                        aria-label={t("kanban.field.priority")}
                        class={cx(
                          editedControlClass(
                            SELECT_CLASS,
                            "priority" in editedFields,
                          ),
                          "!w-auto !py-1 font-mono text-chip",
                          !("priority" in editedFields) && priorityTone,
                        )}
                        value={priority}
                        onChange={(event) =>
                          handleFieldChange(
                            "priority",
                            event.currentTarget.value,
                          )}
                      >
                        {SELECT_OPTIONS.priority.map((option) => (
                          <option key={option.value} value={option.value}>
                            {t(`kanban.select.priority.${option.value}`)}
                          </option>
                        ))}
                      </select>
                    </SelectShell>
                  )
                  : (
                    <Badge
                      tone={priority === "Urgent" || priority === "High"
                        ? "danger"
                        : priority === "Medium"
                        ? "warning"
                        : priority === "Low"
                        ? "success"
                        : undefined}
                    >
                      {kanbanBadgeLabel(priority, t)}
                    </Badge>
                  ))}
                {classified.milestoneValue !== null && (
                  <button
                    type="button"
                    aria-label={t("kanban.field.is_milestone")}
                    aria-pressed={milestoneOn}
                    title={t(
                      milestoneOn
                        ? "kanban.modal.milestone.remove_title"
                        : "kanban.modal.milestone.set_title",
                    )}
                    disabled={!canEdit}
                    class={cx(
                      "rounded-control border px-2 py-1 font-mono text-chip focus-visible:outline-2 focus-visible:outline-accent",
                      milestoneOn
                        ? "border-accent-edge bg-brand/12 text-brand-text"
                        : "border-line text-ink-faint",
                      "is_milestone" in editedFields && "!border-accent",
                    )}
                    onClick={() =>
                      handleFieldChange(
                        "is_milestone",
                        milestoneOn ? "0" : "1",
                      )}
                  >
                    ◆ {t("kanban.field.is_milestone")}
                  </button>
                )}
              </>
            )}
            {contextSupported && onTogglePin && (
              <ContextToggleButton
                compact
                label={sheetTitle}
                pinned={Boolean(isPinned)}
                onToggle={onTogglePin}
              />
            )}
            {classified && project != null && (
              <label
                class="inline-flex min-w-0 max-w-full items-center gap-1.5"
                for="kanban-detail-project"
              >
                <span class="shrink-0 font-mono text-chip text-ink-faint">
                  {t("kanban.field.project")}
                </span>
                {canEdit
                  ? (
                    <input
                      id="kanban-detail-project"
                      dir="auto"
                      type="text"
                      title={project}
                      size={Math.min(24, Math.max(6, project.length + 1))}
                      class={editedControlClass(
                        "min-w-0 max-w-[13rem] rounded-control border border-transparent bg-transparent px-1 py-1 font-mono text-chip text-ink-2 hover:border-line focus:border-accent focus:bg-surface focus:outline-none",
                        "project" in editedFields,
                      )}
                      value={project}
                      onInput={(event) =>
                        handleFieldChange("project", event.currentTarget.value)}
                    />
                  )
                  : (
                    <span
                      id="kanban-detail-project"
                      dir="auto"
                      class="min-w-0 max-w-[13rem] truncate font-mono text-chip text-ink-2"
                      title={project}
                    >
                      {project}
                    </span>
                  )}
                {canEdit && (
                  <svg
                    aria-hidden="true"
                    class="size-2.5 shrink-0 text-ink-faint"
                    viewBox="0 0 16 16"
                    fill="none"
                  >
                    <path
                      d="m10.5 2.5 3 3-7.5 7.5-3.5.5.5-3.5 7.5-7.5Z"
                      stroke="currentColor"
                      stroke-width="1.2"
                      stroke-linejoin="round"
                    />
                    <path
                      d="m8.5 4.5 3 3"
                      stroke="currentColor"
                      stroke-width="1.2"
                    />
                  </svg>
                )}
              </label>
            )}
            {classified && saveMessage && !saveMessage.isError && !hasEdits &&
              !saving && (
              <span role="status" aria-live="polite">
                <Badge tone="success">
                  {localizedMessageText(saveMessage.text, t)}
                </Badge>
              </span>
            )}
          </div>
        )
        : undefined}
      accent={columnColor}
      dense
      onClose={requestClose}
      footer={footer}
      size="wide"
    >
      {detail.detailLoading && (
        <StateMessage>{t("common.loading")}</StateMessage>
      )}
      {detail.detailError && (
        <StateMessage tone="bad">{detail.detailError}</StateMessage>
      )}
      {classified && (
        <>
          {/* ── Responsables ── */}
          <AssigneesSection
            assignees={assignees}
            onAssign={onAssign
              ? (assignTo) => onAssign(board.doctype, selectedCardId, assignTo)
              : undefined}
            onUnassign={onUnassign
              ? (assignee) =>
                onUnassign(board.doctype, selectedCardId, assignee)
              : undefined}
            onLoadUsers={onLoadUsers}
          />

          {(dates || classified.progressValue !== null) && (
            <DetailSection dense>
              <div
                class={cx(
                  "grid grid-cols-1 gap-x-3 gap-y-2",
                  (dates?.fields.length ?? 0) +
                        (classified.progressValue !== null ? 1 : 0) >= 3
                    ? "sm:grid-cols-3"
                    : "sm:grid-cols-2",
                )}
              >
                {dates?.fields.map((field) => (
                  <Field key={field.key} label={fieldLabel(field.key, t)}>
                    {fieldControl(
                      field.key,
                      field.value,
                      editedFields,
                      handleFieldChange,
                      t,
                      canEdit,
                    )}
                  </Field>
                ))}
                {classified.progressValue !== null && (
                  <Field label={t("kanban.modal.section.progress")}>
                    <div
                      class={cx(
                        "flex min-h-8 items-center gap-2 rounded-control px-1",
                        "progress" in editedFields && "bg-accent/10",
                      )}
                    >
                      {canEdit && (
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={currentProgress}
                          class={cx(RANGE_CLASS, "min-w-0 flex-1")}
                          aria-label={t("common.progress.label")}
                          onInput={(event) =>
                            handleFieldChange(
                              "progress",
                              event.currentTarget.value,
                            )}
                        />
                      )}
                      <strong
                        class={cx(
                          "shrink-0 font-mono text-data tabular-nums",
                          currentProgress >= 100 ? "text-ok" : "text-ink",
                        )}
                      >
                        {currentProgress}%
                      </strong>
                    </div>
                  </Field>
                )}
              </div>
            </DetailSection>
          )}
          {(hasPrimary || relatedSections.length > 0) && (
            <div
              class={cx(
                "grid min-w-0 grid-cols-1 gap-3 border-t border-line-soft pt-2",
                hasPrimary && relatedSections.length > 0 &&
                  "sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]",
              )}
            >
              {hasPrimary && (
                <div class="flex min-w-0 flex-col gap-2">
                  {/* ── Description ── */}
                  {classified.descriptionField && (
                    <DetailSection
                      dense
                      label={fieldLabel(classified.descriptionField.key, t)}
                    >
                      {canEdit
                        ? (
                          <textarea
                            dir="auto"
                            class={cx(
                              editedControlClass(
                                CONTROL_CLASS,
                                classified.descriptionField.key in editedFields,
                              ),
                              "resize-y",
                            )}
                            value={editedFields[
                                classified.descriptionField.key
                              ] !==
                                undefined
                              ? editedFields[classified.descriptionField.key]
                              : String(classified.descriptionField.value)}
                            rows={3}
                            onInput={(e) =>
                              handleFieldChange(
                                classified.descriptionField!.key,
                                (e.currentTarget as HTMLTextAreaElement).value,
                              )}
                          />
                        )
                        : (
                          <p
                            dir="auto"
                            class="m-0 whitespace-pre-wrap text-data text-ink-2"
                          >
                            {String(classified.descriptionField.value)}
                          </p>
                        )}
                    </DetailSection>
                  )}

                  {primarySections.map((section) =>
                    renderSection(section, true)
                  )}
                </div>
              )}
              {relatedSections.length > 0 && (
                <div
                  class={cx(
                    "flex min-w-0 flex-col gap-2",
                    hasPrimary && "sm:border-s sm:border-line-soft sm:ps-4",
                  )}
                >
                  {relatedSections.map((section) =>
                    renderSection(section, hasPrimary)
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </DetailSheet>
  );
}
