/** @jsxImportSource preact */
/**
 * Kanban Viewer — Direction B v2.
 *
 * Présentation : primitives de ~/shared/ui + markup Tailwind natif.
 * Logique métier : handshake ext-apps, file de déplacements.
 *
 * The data refresh is the shared `useViewerRefresh`. It is held while a card is
 * dragged and until the move queue drains.
 */
import { useViewerApp } from "~/shared/viewer-app";
import type { ComponentChildren, JSX, Ref } from "preact";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "preact/hooks";
import { App } from "@modelcontextprotocol/ext-apps";
import { bindHostContext } from "~/shared/host-context-hook";
import { ActiveContextChip } from "~/shared/ActiveContextChip";
import { canShareActiveContextResource } from "~/shared/active-context";
import type { DocumentContextController } from "~/shared/document/context-interaction";
import { CONTEXT_PINNED_STATUS_ID } from "~/shared/document/visual-row-props.ts";
import {
  Button,
  CasysCredit,
  ContextChipRow,
  CountBadge,
  cx,
  StateMessage,
  ViewerShell,
} from "~/shared/ui";
import { useViewerLayout } from "~/shared/useViewerLayout";
import type { ViewerLayout } from "~/shared/useViewerLayout";
import { type TFunction, useT } from "~/shared/i18n-hook";
import {
  kanbanBadgeLabel,
  kanbanMetricLabel,
  kanbanMetricValue,
  kanbanStatusLabel,
  kanbanTransitionLabel,
} from "~/shared/kanban/labels";

import { currentLang, t } from "~/shared/i18n";
import {
  getErrorPresentation,
  normalizeMoveFailureMessage,
} from "~/shared/kanban/presentation";
import {
  DisclosureChevron,
  useVisualItemGestures,
} from "@mcpview/components/preact/controls";
import { useKanbanPins } from "~/shared/kanban/useKanbanPins.ts";
import { useKanbanBoard } from "~/shared/kanban/useKanbanBoard";
import { useTaskTimesheetAvailability } from "~/shared/kanban/useTaskTimesheetAvailability";
import { taskTimesheetRevalidationKey } from "~/shared/kanban/task-timesheet-availability";
import type {
  KanbanBoardData,
  KanbanCardData,
  KanbanColumnData,
} from "~/shared/kanban/types";
import {
  applyOptimisticMove,
  canDropCardInColumn,
  enqueueMove,
  type QueuedKanbanMove,
  reconcileMoveSuccess,
  rollbackMoveFailure,
  takeNextQueuedMove,
} from "~/shared/kanban/interactions";
import { clampKanbanFocusIndex } from "~/shared/kanban/layout";
import {
  extractToolResultText,
  type UiRefreshRequestData,
} from "~/shared/refresh";
import { usePolledRead } from "~/shared/usePolledRead";
import { useViewerRefresh } from "~/shared/useViewerRefresh";
import { fingerprintOfResult } from "~/shared/viewer-poll";
import { KANBAN_REFRESH_TOOLS } from "~/shared/viewer-refresh-tools";
import { jumpFromHint, type NavHint } from "~/shared/jumps";
import { useViewerNav } from "~/shared/useViewerNav";
import { useActiveContext } from "~/shared/useActiveContext";
import { viewerRootKey } from "~/shared/nav-stack";
import { PathBar } from "~/shared/PathBar";
import { LevelBody } from "~/shared/levels/LevelBody";
import type { CardDetailState } from "~/shared/kanban/state";
import { sendTextMessage } from "~/shared/host-message";
import {
  canCallViewerTool,
  hasAvailableTool,
  readAvailableTools,
} from "~/shared/viewer-tools";
import { createSerialQueue } from "~/shared/single-flight";
import { loadAssignableUsers } from "~/shared/kanban/assignable-users.ts";
import { formatDate } from "~/shared/format";
import { buildKanbanCardListHint, kanbanNavVars } from "./kanban-nav";
import { kanbanViewerCapabilities } from "./capabilities";
import { cardDeadlinePresentation } from "./card-deadline.ts";
import {
  type KanbanLiveMessage,
  kanbanLiveMessageText,
} from "./live-message.ts";
import { CardDetailModal } from "./DetailModal";
import { horizontalScrollEdges } from "./scroll.ts";
import {
  isFixtureMode,
  KANBAN_FIXTURE,
  KANBAN_FIXTURE_DETAILS,
  KANBAN_FIXTURE_USERS,
} from "./fixture.ts";

const standaloneApp = /* @__PURE__ */ new App({
  name: "Kanban Viewer",
  version: "1.0.0",
});
const TOOL_CALL_TIMEOUT_MS = 10_000;

type KanbanDragEvent = JSX.TargetedDragEvent<HTMLElement>;

function hiddenLiveRegionStyle(): JSX.CSSProperties {
  return {
    position: "absolute",
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: "hidden",
    clip: "rect(0, 0, 0, 0)",
    whiteSpace: "nowrap",
    border: 0,
  };
}

const extractTextContent = extractToolResultText;

/** Unwrap Frappe-style `{ data: { ... } }` envelope, falling back to the raw object. */
function unwrapDoc(payload: Record<string, unknown>): Record<string, unknown> {
  if (
    payload.data && typeof payload.data === "object" &&
    !Array.isArray(payload.data)
  ) {
    return payload.data as Record<string, unknown>;
  }
  return payload;
}

export function getAvailableTargets(
  board: KanbanBoardData,
  columnId: string,
  tf?: TFunction,
): Array<{ columnId: string; label: string; color?: string }> {
  return board.allowedTransitions
    .filter((transition) =>
      transition.allowed &&
      transition.fromColumn === columnId &&
      transition.toColumn !== columnId
    )
    .map((transition) => {
      const targetCol = board.columns.find((column) =>
        column.id === transition.toColumn
      );
      return {
        columnId: transition.toColumn,
        label: tf
          ? kanbanTransitionLabel(
            transition.label ?? targetCol?.label ?? transition.toColumn,
            tf,
          )
          : transition.label ?? targetCol?.label ?? transition.toColumn,
        color: targetCol?.color,
      };
    });
}

/** Conservé pour la compatibilité avec DetailModal. */
export function badgeTone(tone?: string): string {
  return tone ?? "neutral";
}

/* ────────────────────────────── DragScrollContainer ────────────────────────────── */

function DragScrollContainer({
  children,
  style,
  selectionActive,
  ...rest
}:
  & {
    children: ComponentChildren;
    style?: JSX.CSSProperties;
    selectionActive: boolean;
  }
  & JSX.HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  const dragState = useRef({ active: false, startX: 0, scrollLeft: 0 });
  // Physical sides that still hide columns (left/right, whatever the writing
  // direction). In RTL browsers scrollLeft is 0 at the start (right edge) and
  // goes negative, see scroll.ts.
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  // Re-render (and re-read the direction) when the host locale flips between
  // LTR and RTL without any resize or scroll event.
  useT();
  const lang = currentLang();

  const updateFades = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const edges = horizontalScrollEdges(
      el.scrollLeft,
      el.scrollWidth,
      el.clientWidth,
      getComputedStyle(el).direction === "rtl",
    );
    setCanScrollLeft(edges.left);
    setCanScrollRight(edges.right);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    updateFades();
    const observer = new ResizeObserver(updateFades);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateFades]);

  useEffect(updateFades, [updateFades, lang]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !selectionActive) return;
    dragState.current.active = false;
    el.style.cursor = "";
    el.style.userSelect = "";
  }, [selectionActive]);

  const onMouseDown = useCallback(
    (e: JSX.TargetedMouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as Element | null;
      if (
        target?.closest(
          "[draggable=true], button, a[href], input, select, textarea",
        )
      ) {
        return;
      }
      const el = ref.current;
      if (!el) return;
      dragState.current = {
        active: true,
        startX: e.clientX,
        scrollLeft: el.scrollLeft,
      };
      el.style.cursor = "grabbing";
      el.style.userSelect = "none";
    },
    [],
  );

  const onMouseMove = useCallback(
    (e: JSX.TargetedMouseEvent<HTMLDivElement>) => {
      if (!dragState.current.active) return;
      const el = ref.current;
      if (!el) return;
      const delta = e.clientX - dragState.current.startX;
      el.scrollLeft = dragState.current.scrollLeft - delta;
      updateFades();
    },
    [updateFades],
  );

  const onMouseUp = useCallback(() => {
    if (!dragState.current.active) return;
    dragState.current.active = false;
    const el = ref.current;
    if (el) {
      el.style.cursor = selectionActive ? "" : "grab";
      el.style.userSelect = "";
    }
  }, [selectionActive]);

  // Mask gradients are physical (`to right`), like canScrollLeft/Right: a fade
  // sits on the physical edge that still hides columns, in LTR and RTL alike.
  function computeMaskImage(): string | undefined {
    if (canScrollLeft && canScrollRight) {
      return "linear-gradient(to right, transparent, black 24px, black calc(100% - 24px), transparent)";
    }
    if (canScrollRight) {
      return "linear-gradient(to right, black calc(100% - 24px), transparent)";
    }
    if (canScrollLeft) {
      return "linear-gradient(to right, transparent, black 24px)";
    }
    return undefined;
  }

  const maskImage = computeMaskImage();

  return (
    <div
      ref={ref}
      style={Object.assign({}, style, {
        WebkitMaskImage: maskImage,
        maskImage,
      }) as JSX.CSSProperties}
      onMouseDown={selectionActive ? undefined : onMouseDown}
      onMouseMove={selectionActive ? undefined : onMouseMove}
      onMouseUp={selectionActive ? undefined : onMouseUp}
      onMouseLeave={selectionActive ? undefined : onMouseUp}
      onScroll={updateFades}
      class={selectionActive ? "scroll-slim" : "drag-scroll"}
      {...rest}
    >
      {children}
    </div>
  );
}

/* ────────────────────────────── Helpers ────────────────────────────── */

/** Detect Milestone badge from card.badges[]. */
function isMilestoneBadge(
  badges?: Array<{ label: string; tone?: string }>,
): boolean {
  return badges?.some((b) =>
    b.label.toLowerCase() === "milestone" || b.label.toLowerCase() === "jalon"
  ) ?? false;
}

/** Parse "N%" metric value into an integer 0–100. */
function parseProgressPercent(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
}

const BADGE_TONE_CLASS = {
  error: "bg-bad/10 text-bad",
  warning: "bg-warn/10 text-warn-text",
  success: "bg-ok/10 text-ok",
  info: "bg-accent/10 text-accent",
  neutral: "bg-count text-ink-muted",
};

/* ────────────────────────────── KanbanCard ────────────────────────────── */

function KanbanCard({
  card,
  allowedTargets,
  isMobile,
  onMove,
  onDragStart,
  onDragEnd,
  onTitleClick,
  pins,
  selectionMode = false,
  enableDrag = true,
}: {
  card: KanbanCardData;
  allowedTargets: Array<{ columnId: string; label: string; color?: string }>;
  isMobile: boolean;
  onMove: (card: KanbanCardData, toColumn: string, label: string) => void;
  onDragStart: (card: KanbanCardData, event: KanbanDragEvent) => void;
  onDragEnd: () => void;
  onTitleClick?: (card: KanbanCardData) => void;
  pins?: ReturnType<typeof useKanbanPins>;
  selectionMode?: boolean;
  enableDrag?: boolean;
}) {
  const t = useT();
  const selectionEnabled = Boolean(pins);
  const isDraggable = enableDrag && !selectionMode && !card.pending &&
    !isMobile;
  const pinned = pins?.isSelected(card);
  const accentColor = card.accent ?? "var(--color-accent)";
  const isMilestone = isMilestoneBadge(card.badges);
  const { isOverdue, overdueDays, needsDueDateFallback } =
    cardDeadlinePresentation(card);

  // Extract Progress metric
  const progressMetric = card.metrics?.find((m) =>
    m.label.toLowerCase() === "progress"
  );
  const progressPct = progressMetric
    ? parseProgressPercent(progressMetric.value)
    : null;
  const metrics = (card.metrics ?? []).filter((metric) =>
    progressPct === null || metric !== progressMetric
  );
  if (
    card.dueDate &&
    needsDueDateFallback
  ) {
    metrics.push({
      label: t("kanban.field.exp_end_date"),
      value: formatDate(card.dueDate),
    });
  }

  // Non-progress, non-Overdue badges that remain
  const otherBadges = (card.badges ?? []).filter((b) => {
    const lc = b.label.toLowerCase();
    return lc !== "milestone" && lc !== "jalon" &&
      (lc !== "overdue" || overdueDays === null);
  });

  // First allowed target for CTA button
  const ctaTarget = isMilestone && allowedTargets.length > 0
    ? allowedTargets[0]
    : null;

  // Border style: milestone=accent-edge, overdue=bad/28, normal=line
  const borderClass = isMilestone
    ? "border-accent-edge"
    : isOverdue
    ? "border-bad/28"
    : "border-line";

  // Card bg: row-hover token (#f9fbfb light / #181c21 dark ≈ #191d22)
  return (
    <div
      draggable={isDraggable}
      onDragStart={isDraggable
        ? (event) => onDragStart(card, event as unknown as KanbanDragEvent)
        : undefined}
      onDragEnd={isDraggable ? onDragEnd : undefined}
      style={{ cursor: isDraggable ? "grab" : undefined }}
    >
      <article
        data-visual-item={card.id}
        data-visual-pinned={pinned ? "true" : undefined}
        data-visual-no-toggle={card.pending || !selectionEnabled
          ? ""
          : undefined}
        data-visual-no-activate={!onTitleClick ? "" : undefined}
        data-visual-selection-start={selectionMode && selectionEnabled
          ? ""
          : undefined}
        aria-describedby={pinned ? CONTEXT_PINNED_STATUS_ID : undefined}
        aria-pressed={selectionMode && selectionEnabled
          ? Boolean(pinned)
          : undefined}
        aria-busy={card.pending}
        class={cx(
          "overflow-hidden rounded-chip border bg-row-hover",
          isMobile ? "p-[11px]" : "p-[10px]",
          isMobile ? "rounded-[5px]" : "rounded-chip",
          borderClass,
          pinned && "ring-1 ring-accent",
          card.pending ? "opacity-60" : undefined,
        )}
      >
        <div
          aria-hidden="true"
          class={cx(
            "h-[3px]",
            isMobile
              ? "-mx-[11px] -mt-[11px] mb-[9px]"
              : "-mx-[10px] -mt-[10px] mb-[8px]",
          )}
          style={{ background: accentColor }}
        />
        {/* Title row */}
        <div
          class={cx(
            "flex items-start justify-between gap-2",
            isMobile ? "mb-[7px]" : "mb-[6px]",
          )}
        >
          <span
            dir="auto"
            class="flex-1 min-w-0 text-cell text-ink leading-snug"
          >
            {onTitleClick
              ? (
                <button
                  type="button"
                  dir="auto"
                  aria-label={t("interaction.detail.open", {
                    label: card.title,
                  })}
                  aria-haspopup="dialog"
                  aria-pressed={selectionMode && selectionEnabled
                    ? Boolean(pinned)
                    : undefined}
                  class={cx(
                    "inline-flex w-full items-baseline gap-1 text-start text-cell text-ink transition-colors hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                    "min-h-10",
                  )}
                  data-visual-activate
                  aria-keyshortcuts={pins && !card.pending
                    ? "Shift+Space"
                    : undefined}
                >
                  <DisclosureChevron expanded={false} />
                  {card.title}
                </button>
              )
              : card.title}
          </span>

          {isMilestone
            ? (
              <span
                class={cx(
                  "shrink-0 font-mono text-[9px] uppercase tracking-chip",
                  "rounded-bar px-[5px] py-0.5 flex-shrink-0",
                  "bg-brand/12 dark:bg-brand/16 text-brand-text dark:text-brand-text",
                )}
              >
                {t("kanban.card.milestone")}
              </span>
            )
            : null}
        </div>

        {/* Subtitle */}
        {card.subtitle && (
          <span
            dir="auto"
            class={cx(
              "block font-mono text-micro text-ink-faint",
              "mb-[8px]",
            )}
          >
            {card.subtitle}
          </span>
        )}

        {/* Description */}
        {card.description && (
          <span
            dir="auto"
            class="block text-meta text-ink-muted mb-[8px]"
            style={{ lineHeight: 1.45 }}
          >
            {card.description}
          </span>
        )}

        {/* Other badges (not milestone, not overdue) */}
        {otherBadges.length > 0 && (
          <div class="flex flex-wrap gap-1 mb-[8px]">
            {otherBadges.map((badge) => (
              <span
                key={`${card.id}-${badge.label}`}
                class={cx(
                  "font-mono text-micro rounded-badge px-[7px] py-0.5",
                  BADGE_TONE_CLASS[badge.tone ?? "neutral"],
                )}
              >
                {kanbanBadgeLabel(badge.label, t)}
              </span>
            ))}
          </div>
        )}

        {card.assignee && (
          <div
            class="mb-2 flex min-w-0 items-center gap-1.5 font-mono text-micro text-ink-muted"
            aria-label={t("common.assignees.label")}
            title={card.assignee}
          >
            <span
              aria-hidden="true"
              class="size-1.5 shrink-0 rounded-full bg-accent"
            />
            <span dir="auto" class="truncate">{card.assignee}</span>
          </div>
        )}

        {/* Progress bar */}
        {progressPct !== null && (
          <div class="flex items-center gap-2 mb-[0px]">
            <div class="flex-1 h-[3px] rounded-bar overflow-hidden bg-track">
              <div
                class="h-full rounded-bar"
                style={{ width: `${progressPct}%`, background: accentColor }}
              />
            </div>
            <span class="font-mono text-micro text-ink-muted">
              {progressPct}%
            </span>
          </div>
        )}

        {metrics.length > 0 && (
          <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1.5 border-t border-line-soft pt-1.5">
            {metrics.map((metric) => (
              <div
                key={`${card.id}-${metric.label}`}
                class="flex min-w-0 flex-col gap-0.5"
              >
                <span class="font-mono text-[9px] uppercase text-ink-faint">
                  {kanbanMetricLabel(metric.label, t)}
                </span>
                <strong class="font-mono text-meta tabular-nums text-ink">
                  {kanbanMetricValue(metric)}
                </strong>
              </div>
            ))}
          </div>
        )}

        {/* Overdue badge */}
        {isOverdue && overdueDays !== null && (
          <span
            class={cx(
              "inline-flex font-mono text-micro rounded-bar px-[6px] py-0.5",
              "bg-bad/10 dark:bg-bad/14 text-bad",
              progressPct !== null ? "mt-[7px]" : "mt-[5px]",
            )}
          >
            {t("kanban.card.overdue", { n: String(overdueDays) })}
          </span>
        )}

        {/* CTA button for milestone first target */}
        {ctaTarget && (
          <button
            type="button"
            disabled={card.pending}
            class={cx(
              "kanban-cta-btn w-full mt-[8px] rounded-chip px-[5px] py-[5px]",
              isMobile
                ? "min-h-[40px] rounded-[5px] text-[12.5px]"
                : "text-note",
              "font-sans border text-accent-text dark:text-accent-text",
              "bg-accent/10 dark:bg-accent/14 border-accent-edge",
              "disabled:opacity-50 disabled:cursor-not-allowed transition-colors",
            )}
            onClick={() => onMove(card, ctaTarget.columnId, ctaTarget.label)}
          >
            {ctaTarget.label}
          </button>
        )}

        {isMilestone && allowedTargets.length > 1 && (
          <div class="mt-2 flex flex-wrap gap-1">
            {allowedTargets.slice(1).map((target) => (
              <Button
                key={target.columnId}
                disabled={card.pending}
                onClick={() => onMove(card, target.columnId, target.label)}
              >
                {target.color && (
                  <span
                    aria-hidden="true"
                    class="mr-1.5 inline-block size-1.5 rounded-full"
                    style={{ background: target.color }}
                  />
                )}
                {target.label}
              </Button>
            ))}
          </div>
        )}

        {/* Non-milestone move buttons (wide only) */}
        {!isMilestone && !isMobile && allowedTargets.length > 0 && (
          <div class="flex flex-wrap gap-1 mt-[8px]">
            {allowedTargets.map((target) => (
              <button
                key={`${card.id}-${target.columnId}`}
                type="button"
                disabled={card.pending}
                class={cx(
                  "font-mono text-micro rounded-badge border border-line bg-count",
                  "text-ink-muted px-[7px] py-0.5 hover:text-ink transition-colors",
                  "disabled:opacity-50 disabled:cursor-not-allowed",
                )}
                aria-label={t("kanban.card.aria_move", {
                  title: card.title,
                  label: target.label,
                })}
                onClick={() => onMove(card, target.columnId, target.label)}
              >
                {target.color && (
                  <span
                    aria-hidden="true"
                    class="inline-block mr-[5px] rounded-full"
                    style={{
                      width: 6,
                      height: 6,
                      background: target.color,
                    }}
                  />
                )}
                {target.label}
              </button>
            ))}
          </div>
        )}
      </article>
    </div>
  );
}

/* ────────────────────────────── KanbanColumn (wide) ────────────────────────────── */

function KanbanColumn({
  column,
  cards,
  board,
  activeDropColumn,
  onMove,
  onDropCard,
  onDragStart,
  onDragEnd,
  onDragOverColumn,
  onTitleClick,
  pins,
  selectionMode = false,
}: {
  column: KanbanColumnData;
  cards: KanbanCardData[];
  board: KanbanBoardData;
  activeDropColumn: string | null;
  onMove: (card: KanbanCardData, toColumn: string, label: string) => void;
  onDropCard: (toColumn: string, event: KanbanDragEvent) => void;
  onDragStart: (card: KanbanCardData, event: KanbanDragEvent) => void;
  onDragEnd: () => void;
  onDragOverColumn: (columnId: string, event: KanbanDragEvent) => void;
  onTitleClick?: (card: KanbanCardData) => void;
  pins?: ReturnType<typeof useKanbanPins>;
  selectionMode?: boolean;
}) {
  const t = useT();
  const dropping = activeDropColumn === column.id;
  return (
    <section
      class="flex flex-col bg-surface"
      style={{
        outline: dropping ? "2px solid var(--color-accent)" : undefined,
        outlineOffset: dropping ? -2 : undefined,
      }}
      onDragOver={(event) =>
        onDragOverColumn(column.id, event as unknown as KanbanDragEvent)}
      onDrop={(event) =>
        onDropCard(column.id, event as unknown as KanbanDragEvent)}
    >
      {/* Column header */}
      <div class="flex items-center justify-between border-b border-line bg-sunken px-3 py-[9px]">
        <div class="flex items-center gap-[7px]">
          <span
            aria-hidden="true"
            class="shrink-0 rounded-full"
            style={{ width: 5, height: 5, background: column.color }}
          />
          <span class="font-mono text-chip uppercase tracking-live text-ink-2">
            {kanbanStatusLabel(column.label, t)}
          </span>
        </div>
        <span class="font-mono text-chip text-ink-faint">{column.count}</span>
      </div>

      {/* The header still pans the board horizontally on touch screens. */}
      <div
        class="flex flex-1 flex-col gap-2 p-[10px]"
        style={{ touchAction: pins && selectionMode ? "pan-y" : undefined }}
      >
        {cards.map((card) => (
          <KanbanCard
            key={card.id}
            card={card}
            isMobile={false}
            allowedTargets={getAvailableTargets(board, card.columnId, t)}
            onMove={onMove}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onTitleClick={onTitleClick}
            pins={pins}
            selectionMode={selectionMode}
            enableDrag={board.capabilities.canMoveCards && !selectionMode}
          />
        ))}
        {cards.length === 0 && (
          <p class="text-center text-data text-ink-faint py-4">
            {t("kanban.column.empty", {
              label: kanbanStatusLabel(column.label, t),
            })}
          </p>
        )}
      </div>
    </section>
  );
}

/* ────────────────────────────── MobileColumnNavWrapper ────────────────────────────── */
/**
 * Wrapper stateful pour MobileColumnNav : gère focusIndex et les boutons ‹/›.
 * Séparé de MobileColumnNav pour éviter de passer onSelect à travers deux
 * niveaux de composant.
 */
function MobileColumnNavWrapper({
  board,
  layout,
  onMove,
  onDragStart,
  onDragEnd,
  onTitleClick,
  pins,
  selectionMode = false,
}: {
  board: KanbanBoardData;
  layout: ViewerLayout;
  onMove: (card: KanbanCardData, toColumn: string, label: string) => void;
  onDragStart: (card: KanbanCardData, event: KanbanDragEvent) => void;
  onDragEnd: () => void;
  onTitleClick?: (card: KanbanCardData) => void;
  pins?: ReturnType<typeof useKanbanPins>;
  selectionMode?: boolean;
}) {
  const t = useT();
  const [focusIndex, setFocusIndex] = useState(0);
  const columns = board.columns;
  const isMobile = layout === "mobile";
  const safe = clampKanbanFocusIndex(focusIndex, columns.length);
  const column = columns[safe];
  const cards = board.cards.filter((c) => c.columnId === column.id);

  return (
    <div>
      {/* Nav row */}
      <div
        class="flex items-center justify-between gap-2 border-b border-line bg-sunken"
        style={{ padding: "9px 12px" }}
      >
        <button
          type="button"
          aria-label={t("kanban.nav.prev_column")}
          disabled={safe === 0}
          class={cx(
            "flex items-center justify-center rounded-touch border border-line bg-control",
            "font-mono text-data text-ink-faint",
            "disabled:opacity-40 transition-colors hover:text-ink",
          )}
          style={{ width: 40, height: 40 }}
          onClick={() => setFocusIndex((i) => Math.max(0, i - 1))}
        >
          ‹
        </button>
        <div class="flex items-center gap-[7px]">
          <span
            aria-hidden="true"
            class="shrink-0 rounded-full"
            style={{ width: 5, height: 5, background: column.color }}
          />
          <span
            class={cx(
              "font-mono uppercase tracking-live text-ink",
              isMobile ? "text-meta" : "text-chip",
            )}
          >
            {kanbanStatusLabel(column.label, t)}
          </span>
          <span class="font-mono text-meta text-ink-faint">
            {column.count}
          </span>
        </div>
        <button
          type="button"
          aria-label={t("kanban.nav.next_column")}
          disabled={safe >= columns.length - 1}
          class={cx(
            "flex items-center justify-center rounded-touch border border-line bg-control",
            "font-mono text-data text-ink-muted",
            "disabled:opacity-40 transition-colors hover:text-ink",
          )}
          style={{ width: 40, height: 40 }}
          onClick={() =>
            setFocusIndex((i) => Math.min(columns.length - 1, i + 1))}
        >
          ›
        </button>
      </div>

      {/* Dot progress indicator */}
      <div class="flex gap-1" style={{ padding: "8px 12px 0" }}>
        {columns.map((col, i) => (
          <div
            key={col.id}
            class={cx("flex-1 rounded-[1px]", i !== safe ? "bg-line" : "")}
            style={{
              height: 2,
              background: i === safe ? column.color : undefined,
            }}
          />
        ))}
      </div>

      {/* Cards */}
      <div
        class="flex flex-col gap-2"
        style={{ padding: "10px 12px 12px" }}
        id={`kanban-panel-${column.id}`}
        role="tabpanel"
        aria-label={kanbanStatusLabel(column.label, t)}
      >
        {cards.map((card) => (
          <KanbanCard
            key={card.id}
            card={card}
            isMobile={isMobile}
            allowedTargets={getAvailableTargets(board, card.columnId, t)}
            onMove={onMove}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onTitleClick={onTitleClick}
            pins={pins}
            selectionMode={selectionMode}
            enableDrag={false}
          />
        ))}
        {cards.length === 0 && (
          <p class="text-center text-data text-ink-faint py-4">
            {t("kanban.column.empty", {
              label: kanbanStatusLabel(column.label, t),
            })}
          </p>
        )}
      </div>
    </div>
  );
}

/* ────────────────────────────── Types locaux ────────────────────────────── */

/** Extension runtime de KanbanBoardData : le serveur injecte ce champ via withUiRefreshRequest. */
type BoardWithHints = KanbanBoardData & {
  _sendMessageHints?: NavHint[];
  refreshRequest?: UiRefreshRequestData;
};

/**
 * What names the next reread of a board: the request the server attached, else
 * the board's own `refreshArguments`. The shared hook checks it against the
 * tools this viewer accepts.
 */
function boardRefreshPayload(board: BoardWithHints) {
  return {
    refreshRequest: board.refreshRequest ?? {
      toolName: "erpnext_kanban_get_board",
      arguments: board.refreshArguments,
    },
  };
}

/* ────────────────────────────── KanbanBoardWithNav ─────────────────────── */

/**
 * Vue principale du tableau kanban avec pile de navigation.
 *
 * Séparé de KanbanViewer pour que useNavStack soit toujours initialisé
 * avec un board.title disponible (le parent garantit board non-null).
 *
 * Quand l'hôte relaie les outils (`jumpsEnabled`) et que le tableau
 * porte `_sendMessageHints`, les boutons du panneau de détail deviennent
 * des sauts qui empilent un niveau dans la vue.
 * Sans serverTools, le comportement actuel (sendMessage) est strictement préservé.
 */
function KanbanBoardWithNav({
  board,
  detail,
  fixture,
  containerRef,
  layout,
  liveMessage,
  inlineError,
  activeDropColumn,
  refreshing,
  rootRefreshRequest,
  rootFreshEvent,
  rootMutationEvent,
  canRefreshRoot,
  onRefreshRoot,
  onMutationInvalidate,
  onMutationRefresh,
  onMove,
  onDropCard,
  onDragStart,
  onDragEnd,
  onDragOverColumn,
  onTitleClick,
  onClose,
  onNavigate,
  onSave,
  onAssign,
  onUnassign,
  onLoadUsers,
  onError,
}: {
  board: KanbanBoardData;
  detail: CardDetailState;
  fixture: boolean;
  containerRef: Ref<HTMLDivElement>;
  layout: ViewerLayout;
  liveMessage: string;
  inlineError: string | null;
  activeDropColumn: string | null;
  refreshing: boolean;
  rootRefreshRequest: UiRefreshRequestData | null;
  rootFreshEvent: number;
  rootMutationEvent: number;
  canRefreshRoot: boolean;
  onRefreshRoot: () => void;
  onMutationInvalidate: () => void;
  onMutationRefresh?: () => void;
  onMove: (card: KanbanCardData, toColumn: string, label: string) => void;
  onDropCard: (toColumn: string, event: KanbanDragEvent) => void;
  onDragStart: (card: KanbanCardData, event: KanbanDragEvent) => void;
  onDragEnd: () => void;
  onDragOverColumn: (columnId: string, event: KanbanDragEvent) => void;
  onTitleClick: (card: KanbanCardData) => void;
  onClose: () => void;
  onNavigate: (message: string) => Promise<boolean>;
  onSave: (
    doctype: string,
    name: string,
    data: Record<string, string>,
  ) => Promise<void>;
  onAssign: (
    doctype: string,
    name: string,
    assignTo: string,
  ) => Promise<void>;
  onUnassign: (
    doctype: string,
    name: string,
    assignee: string,
  ) => Promise<void>;
  onLoadUsers: () => Promise<Array<{ name: string; full_name?: string }>>;
  onError: (msg: string) => void;
}) {
  const app = useViewerApp(standaloneApp);
  const t = useT();
  // La pile : racine = le tableau, niveaux empilés = résultats d'outils (listes, fiches, graphiques).
  const rootKey = viewerRootKey(
    "kanban",
    rootRefreshRequest ?? undefined,
    { boardId: board.boardId, doctype: board.doctype },
  );
  const viewerNav = useViewerNav(app, {
    title: board.title,
    kind: "root",
    origin: "list",
    key: rootKey,
  }, { fixture });
  const nav = viewerNav.nav;
  const activeContext = useActiveContext(app, rootKey);
  const hostCapabilities = fixture ? undefined : app.getHostCapabilities();
  const context: DocumentContextController = {
    supported: !fixture && activeContext.supported,
    selectionMode: !fixture && activeContext.selectionMode,
    exitSelectionMode: activeContext.exitSelectionMode,
    activate: activeContext.activate,
    activateMany: activeContext.activateMany,
    activateReversible: activeContext.activateReversible,
    toggle: activeContext.toggle,
    toggleReversible: activeContext.toggleReversible,
    reconcileView: activeContext.reconcileView,
    pending: activeContext.pending,
    selection: activeContext.selection,
    recordPins: activeContext.recordPins,
    toggleGroupMember: activeContext.toggleGroupMember,
    setGroupMembers: activeContext.setGroupMembers,
    addGroupMembers: activeContext.addGroupMembers,
    removeGroupMembers: activeContext.removeGroupMembers,
    reconcileGroup: activeContext.reconcileGroup,
    isGroupMemberSelected: activeContext.isGroupMemberSelected,
    reconcileDocument: activeContext.reconcileDocument,
    isSelected: activeContext.isSelected,
    canShareResource: (resource) =>
      canShareActiveContextResource(hostCapabilities, resource),
  };
  const pins = useKanbanPins(board, context, rootKey);
  const selectionEnabled = pins !== undefined;
  const selectionMode = Boolean(context.selectionMode);
  const findCard = (id: string) => board.cards.find((card) => card.id === id);
  const gesturesRoot = useVisualItemGestures<HTMLDivElement>({
    selectionMode,
    onExitSelectionMode: activeContext.exitSelectionMode,
    onActivate: (id) => {
      const card = findCard(id);
      if (card) onTitleClick(card);
    },
    onToggle: pins
      ? (id) => {
        const card = findCard(id);
        if (card) pins.toggleCard(card);
      }
      : undefined,
    onAdd: pins
      ? (ids) => pins.addCards(board.cards.filter(({ id }) => ids.includes(id)))
      : undefined,
  });
  useLayoutEffect(() => {
    const root = nav.stack.levels[0];
    if (rootFreshEvent > rootMutationEvent && root?.stale) {
      nav.clearStale(root.id);
    }
  }, [rootFreshEvent, rootMutationEvent]);
  // Liste du niveau courant (racine → vide ; niveau empilé liste → payload de l'outil).
  const { list } = viewerNav;

  // Sauts disponibles uniquement quand l'hôte relaie les outils serveur.
  const { jumpsEnabled, messagesEnabled } = viewerNav;
  const boardHints = (board as BoardWithHints)._sendMessageHints;
  const typedBoardHints = jumpsEnabled
    ? boardHints?.filter((hint) =>
      typeof hint.tool === "string" &&
      hasAvailableTool(board._availableTools, hint.tool)
    ) ?? []
    : [];
  const hasHints = typedBoardHints.length > 0;
  const actionCapabilities = kanbanViewerCapabilities(
    board,
    app.getHostCapabilities()?.serverTools,
    fixture,
  );
  const { availability: timesheetAvailability, recheck: recheckTimesheets } =
    useTaskTimesheetAvailability({
      host: app,
      taskId: board.doctype === "Task" && nav.isRoot && detail.cardDetail &&
          !detail.detailLoading &&
          (!detail.cardDetail.doctype ||
            detail.cardDetail.doctype === "Task") &&
          detail.cardDetail.name === detail.selectedCardId
        ? detail.selectedCardId
        : null,
      serverTools: hostCapabilities?.serverTools,
      availableTools: board._availableTools,
      disabled: fixture,
      revalidationKey: taskTimesheetRevalidationKey(
        rootFreshEvent,
        detail.cardDetail?.modified ?? null,
      ),
    });
  const cardListHint = detail.selectedCardId
    ? buildKanbanCardListHint(board.doctype, detail.selectedCardId)
    : null;
  const canViewCardList = !!cardListHint &&
    canCallViewerTool(
      hostCapabilities?.serverTools,
      board._availableTools,
      "erpnext_doc_list",
    );
  const actionableBoard = actionCapabilities.canMove ? board : {
    ...board,
    allowedTransitions: [],
    capabilities: { ...board.capabilities, canMoveCards: false },
  };

  const narrow = layout !== "wide";
  const useFocusMode = narrow && board.columns.length > 1;

  // Compte affiché dans l'en-tête : cartes au niveau racine, count du niveau empilé sinon.
  const headerCount: number | undefined = nav.isRoot
    ? board.cards.length
    : nav.current.kind === "list"
    ? nav.current.count
    : undefined;

  /** Envoie une question au modèle (fallback quand l'hôte ne relaie pas les outils). */
  const { ask } = viewerNav;

  /**
   * Ferme la modale de détail puis empile le niveau correspondant au hint.
   * Appelé uniquement quand jumpsEnabled && hasHints.
   */
  function handleModalJump(hint: NavHint, cardId: string): void {
    const jump = jumpFromHint(
      hint,
      kanbanNavVars(cardId, board.doctype),
      t("nav.linked_to", { id: cardId }),
      { key: "nav.linked_to", params: { id: cardId } },
    );
    // La popin fait partie de l'état du niveau : on ne la ferme pas, elle
    // disparaît tant qu'on est plus bas et rouvre à l'identique au retour.
    if (jump) void nav.jump(jump);
  }

  function handleViewCardList(): void {
    if (!canViewCardList || !cardListHint?.tool) return;
    // This selected identity is already literal, including any braces in its ID.
    void nav.jump({
      label: t(`kanban.modal.nav.view_list.${board.doctype}`),
      labelKey: `kanban.modal.nav.view_list.${board.doctype}`,
      kind: "list",
      tool: { name: cardListHint.tool, args: cardListHint.args ?? {} },
      subtitle: detail.selectedCardId ?? undefined,
    });
  }

  return (
    <>
      <div aria-live="polite" style={hiddenLiveRegionStyle()}>
        {liveMessage}
      </div>
      <ViewerShell containerRef={containerRef}>
        {/* En-tête : titre du niveau courant + count */}
        <header
          class={cx(
            "flex shrink-0 flex-col border-b border-line",
            narrow ? "px-3 py-[11px]" : "px-4 py-[13px]",
          )}
        >
          <div class="flex min-w-0 items-center justify-between gap-3">
            <div class={cx("flex items-center", narrow ? "gap-2" : "gap-3")}>
              <h2
                class={cx(
                  "m-0 font-display font-semibold text-ink",
                  narrow ? "text-card-title" : "text-title tracking-title",
                )}
              >
                {nav.isRoot ? board.title : nav.current.title}
              </h2>
              {headerCount !== undefined && (
                <CountBadge narrow={narrow}>{headerCount}</CountBadge>
              )}
            </div>
            <div class="ml-auto flex min-w-0 shrink-0 items-center gap-2">
              {!narrow && context.supported && (
                <ActiveContextChip
                  inline
                  selections={activeContext.selections}
                  selection={activeContext.selection}
                  onRemoveGroup={activeContext.removeGroup}
                  failed={activeContext.failed}
                  pending={activeContext.pending}
                  evictedLabel={activeContext.evictedLabel}
                  onRemove={activeContext.remove}
                  onClear={activeContext.clear}
                  selectionMode={selectionMode}
                  onToggleSelectionMode={activeContext.toggleSelectionMode}
                />
              )}
              {!narrow && nav.isRoot && (
                <div class="flex shrink-0 items-center gap-2">
                  {nav.current.stale && (
                    <div
                      role="status"
                      title={t("nav.stale_title")}
                      class="flex items-center gap-1.5 font-mono text-[9.5px] text-warn"
                    >
                      <span
                        aria-hidden="true"
                        class="size-[5px] rounded-full bg-warn"
                      />
                      <span>
                        {t("nav.stale_values", { at: nav.current.stale.at })}
                      </span>
                      {canRefreshRoot && (
                        <button
                          type="button"
                          disabled={refreshing}
                          onClick={onRefreshRoot}
                          aria-label={t("nav.refresh")}
                          title={t("nav.refresh")}
                          class="rounded-[3px] px-1 text-[12px] leading-none text-warn hover:bg-warn/10 disabled:opacity-50"
                        >
                          {refreshing ? "…" : "↻"}
                        </button>
                      )}
                    </div>
                  )}
                  <span class="font-mono text-chip text-ink-faint">
                    {actionCapabilities.canMove ? board.moveToolName : null}
                  </span>
                </div>
              )}
              {narrow && nav.isRoot && nav.current.stale && (
                <div
                  role="status"
                  title={t("nav.stale_title")}
                  class="ml-auto flex shrink-0 items-center gap-1 font-mono text-warn"
                >
                  <span
                    aria-hidden="true"
                    class="size-[5px] rounded-full bg-warn"
                  />
                  {canRefreshRoot && (
                    <button
                      type="button"
                      disabled={refreshing}
                      onClick={onRefreshRoot}
                      aria-label={t("nav.refresh")}
                      title={t("nav.refresh")}
                      class="rounded-[3px] px-1 text-[12px] leading-none text-warn hover:bg-warn/10 disabled:opacity-50"
                    >
                      {refreshing ? "…" : "↻"}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          {narrow && (
            <ContextChipRow reserve={context.supported}>
              <ActiveContextChip
                selections={activeContext.selections}
                selection={activeContext.selection}
                onRemoveGroup={activeContext.removeGroup}
                failed={activeContext.failed}
                pending={activeContext.pending}
                evictedLabel={activeContext.evictedLabel}
                onRemove={activeContext.remove}
                onClear={activeContext.clear}
                selectionMode={selectionMode}
                onToggleSelectionMode={context.supported
                  ? activeContext.toggleSelectionMode
                  : undefined}
                compact={narrow}
              />
            </ContextChipRow>
          )}
        </header>

        {/* Fil de navigation — invisible au niveau 1, visible dès le premier saut */}
        <PathBar
          layout={layout}
          stack={nav.stack}
          onBack={nav.pop}
          onJump={nav.popTo}
          loading={nav.current.loading}
        />

        {/* Corps du niveau courant : niveau 1 → tableau kanban ; autres → liste/fiche/barres */}
        <LevelBody
          level={nav.current}
          app={app}
          list={list}
          layout={layout}
          fixture={fixture}
          onJump={jumpsEnabled ? nav.jump : undefined}
          onAsk={ask}
          onError={(msg) => {
            if (msg !== null) onError(msg);
          }}
          onMutated={nav.markStale}
          onDocumentChanged={nav.reportDocumentChange}
          onMutationInvalidate={onMutationInvalidate}
          onMutationRefresh={onMutationRefresh}
          onRefresh={() => void nav.refreshLevel()}
          context={context}
          contextView={board.title}
        >
          {/* Contenu racine : le tableau kanban lui-même */}
          {inlineError && <StateMessage tone="bad">{inlineError}</StateMessage>}
          <div
            key={rootKey}
            ref={gesturesRoot}
            style={{
              touchAction: useFocusMode && selectionEnabled && selectionMode
                ? "pan-y"
                : undefined,
            }}
            data-visual-selection-surface={useFocusMode && selectionEnabled &&
                selectionMode
              ? ""
              : undefined}
          >
            {useFocusMode
              ? (
                <MobileColumnNavWrapper
                  board={actionableBoard}
                  layout={layout}
                  onMove={onMove}
                  onDragStart={onDragStart}
                  onDragEnd={onDragEnd}
                  onTitleClick={onTitleClick}
                  pins={pins}
                  selectionMode={selectionMode}
                />
              )
              : (
                <DragScrollContainer
                  data-visual-selection-surface={selectionEnabled &&
                      selectionMode
                    ? ""
                    : undefined}
                  selectionActive={selectionMode}
                  style={{
                    overflowX: "auto",
                    cursor: selectionMode ? undefined : "grab",
                  }}
                >
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        `repeat(${board.columns.length}, minmax(220px, 1fr))`,
                      gap: 1,
                      background: "var(--color-line)",
                    }}
                  >
                    {board.columns.map((column) => (
                      <KanbanColumn
                        key={column.id}
                        column={column}
                        board={actionableBoard}
                        cards={board.cards.filter((card) =>
                          card.columnId === column.id
                        )}
                        activeDropColumn={activeDropColumn}
                        onMove={onMove}
                        onDropCard={onDropCard}
                        onDragStart={onDragStart}
                        onDragEnd={onDragEnd}
                        onDragOverColumn={onDragOverColumn}
                        onTitleClick={onTitleClick}
                        pins={pins}
                        selectionMode={selectionMode}
                      />
                    ))}
                  </div>
                </DragScrollContainer>
              )}
          </div>
        </LevelBody>

        {/* Pied de page — depuis un niveau, le chemin court vers la carte ouverte */}
        <footer class="flex shrink-0 items-center justify-end gap-3 border-t border-line px-4 py-[9px]">
          {!nav.isRoot && detail.selectedCardId && (
            <button
              type="button"
              onClick={() => nav.popTo(0)}
              class="mr-auto font-mono text-[11px] text-ink-muted transition-colors hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
            >
              {t("kanban.nav.edit_card", { id: detail.selectedCardId })}
            </button>
          )}
          <CasysCredit compact={narrow} />
        </footer>
      </ViewerShell>

      {/* Panneau de détail de la carte sélectionnée */}
      {detail.selectedCardId && nav.isRoot && (() => {
        const detailCard = findCard(detail.selectedCardId);
        return (
          <CardDetailModal
            detail={detail}
            board={actionableBoard}
            onClose={onClose}
            onMove={onMove}
            onSave={actionCapabilities.canEdit ? onSave : undefined}
            onAssign={actionCapabilities.canAssign ? onAssign : undefined}
            onUnassign={actionCapabilities.canUnassign ? onUnassign : undefined}
            onLoadUsers={actionCapabilities.canAssign ? onLoadUsers : undefined}
            hints={hasHints ? typedBoardHints : undefined}
            onJump={hasHints ? handleModalJump : undefined}
            onNavigate={messagesEnabled ? onNavigate : undefined}
            onViewList={canViewCardList ? handleViewCardList : undefined}
            timesheetAvailability={timesheetAvailability}
            onRecheckTimesheets={recheckTimesheets}
            contextSupported={selectionEnabled}
            isPinned={detailCard && pins ? pins.isSelected(detailCard) : false}
            onTogglePin={detailCard && pins
              ? () => pins.toggleCard(detailCard)
              : undefined}
          />
        );
      })()}
    </>
  );
}

/* ────────────────────────────── parseBoard ────────────────────────────── */

function parseBoard(text: string): KanbanBoardData {
  return JSON.parse(text) as KanbanBoardData;
}

type ToolResultPayload = {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
};

/* ────────────────────────────── KanbanViewer ────────────────────────────── */

export function KanbanViewer() {
  const app = useViewerApp(standaloneApp);
  const t = useT();
  const fixture = isFixtureMode();
  const { ref: containerRef, layout } = useViewerLayout<HTMLDivElement>();
  const {
    state,
    hydrateBoard,
    setError,
    startLoading,
    selectCard,
    hydrateDetail,
    closeDetail,
    setDetailError,
  } = useKanbanBoard(fixture ? KANBAN_FIXTURE : undefined);
  const [liveMessage, setLiveMessage] = useState<KanbanLiveMessage>("");
  const [activeDropColumn, setActiveDropColumn] = useState<string | null>(null);
  const [rootFreshEvent, setRootFreshEvent] = useState(0);
  const [rootMutationEvent, setRootMutationEvent] = useState(0);
  const queueRef = useRef<QueuedKanbanMove[]>([]);
  const snapshotsRef = useRef<Record<string, KanbanBoardData>>({});
  const processingRef = useRef(false);
  const boardRef = useRef<KanbanBoardData | null>(
    fixture ? KANBAN_FIXTURE : null,
  );
  const draggedCardIdRef = useRef<string | null>(null);
  // Refresh holds: one for a card in the air, one until the move queue drains.
  const dragHoldRef = useRef<(() => void) | null>(null);
  const moveHoldRef = useRef<(() => void) | null>(null);
  const rootEventRef = useRef(0);
  const refreshAfterMutationRef = useRef(false);
  const detailFetchCardIdRef = useRef<string | null>(null);
  const detailSaveQueueRef = useRef(createSerialQueue());
  const fixtureDetailsRef = useRef<Record<string, Record<string, unknown>>>({
    ...KANBAN_FIXTURE_DETAILS,
  });

  function updateBoard(board: KanbanBoardData) {
    const previous = boardRef.current;
    if (
      previous &&
      (previous.doctype !== board.doctype || previous.boardId !== board.boardId)
    ) {
      detailFetchCardIdRef.current = null;
    }
    boardRef.current = board;
    hydrateBoard(board);
  }

  function acceptCanonicalBoard(board: KanbanBoardData) {
    updateBoard(board);
    setRootFreshEvent(++rootEventRef.current);
    return boardRefreshPayload(board);
  }

  function parseToolCallResult(
    result: ToolResultPayload,
  ): Record<string, unknown> {
    const text = extractTextContent(result);
    if (!text) {
      throw new Error(t("common.error.no_payload"));
    }
    return JSON.parse(text) as Record<string, unknown>;
  }

  function extractToolError(result: ToolResultPayload): string {
    const text = extractTextContent(result);
    if (!text) return t("common.error.tool_failed");
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      return String(parsed.errorMessage ?? parsed.message ?? text);
    } catch {
      return text;
    }
  }

  /** A board pushed by the host. `null` when the result holds none. */
  function consumeToolResult(result: ToolResultPayload): object | null {
    if (result.isError) {
      setError(extractToolError(result));
      return null;
    }
    const text = extractTextContent(result);
    if (!text) {
      setError(t("kanban.error.no_payload"));
      return null;
    }

    try {
      return acceptCanonicalBoard(parseBoard(text));
    } catch (error) {
      setError(
        error instanceof Error ? error.message : t("kanban.error.parse_failed"),
      );
      return null;
    }
  }

  /** A reread answer. An unusable one is silent and keeps the board. */
  function consumeRefreshResult(result: ToolResultPayload): object | null {
    const text = extractTextContent(result);
    if (!text) return null;
    try {
      return acceptCanonicalBoard(parseBoard(text));
    } catch {
      return null;
    }
  }

  const refresher = useViewerRefresh({
    app,
    acceptedTools: KANBAN_REFRESH_TOOLS,
    availableTools: () => readAvailableTools(boardRef.current),
    onResult: consumeRefreshResult,
    // A failed reread stays silent: the board on screen is still usable.
    onError: () => {},
    timeoutMs: TOOL_CALL_TIMEOUT_MS,
    enabled: !fixture,
  });

  // The open card reads itself again without a word: no skeleton, no change of
  // what the user typed (edits live in the modal), and nothing when the card is
  // unchanged.
  const polledCardId = state.detail.selectedCardId;
  usePolledRead<ToolResultPayload>({
    key: polledCardId ?? "",
    enabled: !fixture,
    read: polledCardId && state.detail.cardDetail &&
        !state.detail.detailLoading && state.board &&
        kanbanViewerCapabilities(
          state.board,
          app.getHostCapabilities()?.serverTools,
          false,
        ).canLoadDetail
      ? (signal) =>
        app.callServerTool({
          name: "erpnext_doc_get",
          arguments: { doctype: state.board!.doctype, name: polledCardId },
        }, { timeout: TOOL_CALL_TIMEOUT_MS, signal })
      : undefined,
    fingerprint: fingerprintOfResult,
    onResult: (result) => {
      if (detailFetchCardIdRef.current !== polledCardId) return;
      const text = extractTextContent(result);
      if (!text) throw new Error("card answer holds no body");
      hydrateDetail(unwrapDoc(JSON.parse(text) as Record<string, unknown>));
    },
  });

  function releaseDragHold() {
    dragHoldRef.current?.();
    dragHoldRef.current = null;
  }

  /** The queue is empty: reread once if a move landed, then let reads run. */
  function settleMoveQueue() {
    if (refreshAfterMutationRef.current) {
      refreshAfterMutationRef.current = false;
      // Asked while held: it runs once the last hold, a drag included, is gone.
      void refresher.afterWrite();
    }
    moveHoldRef.current?.();
    moveHoldRef.current = null;
  }

  async function processQueue() {
    if (processingRef.current) return;
    const { nextMove, restQueue } = takeNextQueuedMove(queueRef.current);
    if (!nextMove) return;

    if (!boardRef.current) {
      queueRef.current = restQueue;
      if (restQueue.length === 0) settleMoveQueue();
      return;
    }

    queueRef.current = restQueue;
    processingRef.current = true;

    const queueId = nextMove.queueId ?? nextMove.cardId;
    if (!snapshotsRef.current[queueId]) {
      const optimistic = applyOptimisticMove(boardRef.current, nextMove);
      snapshotsRef.current[queueId] = optimistic.snapshot;
      updateBoard(optimistic.board);
    }

    try {
      if (
        !canCallViewerTool(
          app.getHostCapabilities()?.serverTools,
          boardRef.current._availableTools,
          nextMove.moveToolName,
        )
      ) {
        throw new Error(t("common.error.no_proxy"));
      }

      const result = await app.callServerTool({
        name: nextMove.moveToolName,
        arguments: {
          doctype: nextMove.doctype,
          card_id: nextMove.cardId,
          from_column: nextMove.fromColumn,
          to_column: nextMove.toColumn,
        },
      }, { timeout: TOOL_CALL_TIMEOUT_MS });

      if (result.isError) {
        const snapshot = snapshotsRef.current[queueId];
        const message = normalizeMoveFailureMessage(extractToolError(result));
        if (snapshot) {
          updateBoard(rollbackMoveFailure(snapshot, { errorMessage: message }));
        }
        setError(message);
        setLiveMessage(message);
      } else {
        const parsed = parseToolCallResult(result);
        const ok = parsed.ok !== false;
        if (!ok) {
          const snapshot = snapshotsRef.current[queueId];
          const message = normalizeMoveFailureMessage(
            String(parsed.errorMessage ?? t("kanban.error.move_failed")),
          );
          if (snapshot) {
            updateBoard(
              rollbackMoveFailure(snapshot, { errorMessage: message }),
            );
          }
          setError(message);
          setLiveMessage(message);
        } else if (boardRef.current) {
          const reconciled = reconcileMoveSuccess(boardRef.current, {
            cardId: nextMove.cardId,
            toColumn: nextMove.toColumn,
            serverCard: parsed.serverCard as KanbanCardData | undefined,
          });
          updateBoard(reconciled);
          refreshAfterMutationRef.current = true;
          const destinationLabel = reconciled.columns.find((column) =>
            column.id === nextMove.toColumn
          )?.label ??
            nextMove.toColumn;
          setLiveMessage({
            key: "kanban.live.moved",
            title: nextMove.cardId,
            destination: destinationLabel,
          });
        }
      }
    } catch (error) {
      const snapshot = snapshotsRef.current[queueId];
      const message = normalizeMoveFailureMessage(error);
      if (snapshot) {
        updateBoard(rollbackMoveFailure(snapshot, {
          errorMessage: message,
        }));
      }
      setError(message);
      setLiveMessage(message);
    } finally {
      delete snapshotsRef.current[queueId];
      processingRef.current = false;
      if (queueRef.current.length > 0) {
        void processQueue();
      } else {
        settleMoveQueue();
      }
    }
  }

  function requestMove(card: KanbanCardData, toColumn: string, _label: string) {
    const board = boardRef.current;
    if (!board || card.pending || card.columnId === toColumn) return;
    if (
      !fixture &&
      !kanbanViewerCapabilities(
        board,
        app.getHostCapabilities()?.serverTools,
        false,
      ).canMove
    ) return;

    const transition = board.allowedTransitions.find((candidate) =>
      candidate.allowed &&
      candidate.fromColumn === card.columnId &&
      candidate.toColumn === toColumn
    );

    const destinationLabel =
      board.columns.find((column) => column.id === toColumn)?.label ?? toColumn;

    if (!transition) {
      const message: KanbanLiveMessage = {
        key: "kanban.live.move_not_allowed",
        destination: destinationLabel,
      };
      setError(kanbanLiveMessageText(message, t));
      setLiveMessage(message);
      return;
    }

    const queuedMove: QueuedKanbanMove = {
      queueId: crypto.randomUUID(),
      doctype: board.doctype,
      moveToolName: board.moveToolName,
      cardId: card.id,
      fromColumn: card.columnId,
      toColumn,
    };

    if (fixture) {
      const optimistic = applyOptimisticMove(board, queuedMove);
      const reconciled = reconcileMoveSuccess(optimistic.board, {
        cardId: queuedMove.cardId,
        toColumn: queuedMove.toColumn,
      });
      updateBoard(reconciled);
      setLiveMessage({
        key: "kanban.live.moved",
        title: card.title,
        destination: destinationLabel,
      });
      return;
    }

    // No read may overwrite the optimistic board until the queue drains. The
    // hold also drops a read that is already on its way.
    moveHoldRef.current ??= refresher.hold();

    const shouldStartImmediately = !processingRef.current &&
      queueRef.current.length === 0;
    if (shouldStartImmediately) {
      const optimistic = applyOptimisticMove(board, queuedMove);
      snapshotsRef.current[queuedMove.queueId ?? queuedMove.cardId] =
        optimistic.snapshot;
      updateBoard(optimistic.board);
      setLiveMessage({
        key: "kanban.live.moving",
        title: card.title,
        destination: transition.label ?? destinationLabel,
      });
    } else {
      setLiveMessage({
        key: "kanban.live.queued",
        title: card.title,
        destination: transition.label ?? destinationLabel,
      });
    }

    queueRef.current = enqueueMove(queueRef.current, queuedMove);
    void processQueue();
  }

  useEffect(() => {
    if (fixture) return;
    app.ontoolinput = () => {
      if (!boardRef.current) {
        startLoading();
      }
    };

    app.ontoolresult = (result: ToolResultPayload) => {
      refresher.hostResult(consumeToolResult(result), result);
    };

    app.ontoolinputpartial = () => {
      if (!boardRef.current) {
        startLoading();
      }
    };

    app.connect().then(() => bindHostContext(app)).catch(() => {
      setError(t("common.error.connect_failed"));
    });
  }, [fixture]);

  useEffect(() => {
    boardRef.current = state.board;
  }, [state.board]);

  useEffect(() => {
    if (!fixture) return;
    const id = state.detail.selectedCardId;
    if (!id || !state.detail.detailLoading) return;
    const detail = fixtureDetailsRef.current[id] ?? {
      name: id,
      subject: boardRef.current?.cards.find((card) => card.id === id)?.title ??
        id,
    };
    hydrateDetail(detail);
  }, [fixture, state.detail.selectedCardId, state.detail.detailLoading]);

  function handleDragStart(
    card: KanbanCardData,
    event: KanbanDragEvent,
  ) {
    draggedCardIdRef.current = card.id;
    // No read while a card is in the air: it would move the board under the
    // pointer. A hold left by a drag that never ended goes first.
    releaseDragHold();
    dragHoldRef.current = refresher.hold();
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(
        "application/json",
        JSON.stringify({
          cardId: card.id,
          fromColumn: card.columnId,
          title: card.title,
        }),
      );
    }
  }

  function handleDragEnd() {
    draggedCardIdRef.current = null;
    releaseDragHold();
    setActiveDropColumn(null);
  }

  function handleDragOverColumn(
    columnId: string,
    event: KanbanDragEvent,
  ) {
    const board = boardRef.current;
    const draggedCardId = draggedCardIdRef.current;
    if (
      !board || !draggedCardId ||
      !canDropCardInColumn(board, draggedCardId, columnId)
    ) {
      setActiveDropColumn(null);
      return;
    }
    event.preventDefault();
    setActiveDropColumn(columnId);
  }

  function handleDropCard(toColumn: string, event: KanbanDragEvent) {
    event.preventDefault();
    setActiveDropColumn(null);

    try {
      const raw = event.dataTransfer?.getData("application/json");
      if (!raw || !boardRef.current) return;
      const payload = JSON.parse(raw) as { cardId: string; fromColumn: string };
      const card = boardRef.current.cards.find((candidate) =>
        candidate.id === payload.cardId
      );
      const label = boardRef.current.columns.find((column) =>
        column.id === toColumn
      )?.label ??
        toColumn;
      if (card) {
        requestMove(card, toColumn, label);
      }
    } catch {
      setError(t("kanban.error.drag_drop"));
    } finally {
      // After `requestMove` took its own hold. The dragged node changes column,
      // so its `dragend` may never arrive.
      releaseDragHold();
    }
  }

  function handleCardTitleClick(card: KanbanCardData) {
    if (!boardRef.current) return;
    const cardId = card.id;
    detailFetchCardIdRef.current = cardId;
    selectCard(cardId);

    if (fixture) return;
    const capabilities = kanbanViewerCapabilities(
      boardRef.current,
      app.getHostCapabilities()?.serverTools,
      false,
    );
    if (!capabilities.canLoadDetail) {
      hydrateDetail({
        name: card.id,
        subject: card.title,
        status: card.columnId,
        ...(card.description ? { description: card.description } : {}),
        ...(card.dueDate ? { exp_end_date: card.dueDate } : {}),
        _assign: JSON.stringify(card.assignee ? [card.assignee] : []),
      });
      return;
    }

    void (async () => {
      try {
        const result = await app.callServerTool({
          name: "erpnext_doc_get",
          arguments: { doctype: boardRef.current!.doctype, name: cardId },
        }, { timeout: TOOL_CALL_TIMEOUT_MS });

        if (detailFetchCardIdRef.current !== cardId) return;

        if (result.isError) {
          setDetailError(extractToolError(result));
          return;
        }

        const text = extractTextContent(result);
        if (!text) {
          setDetailError(t("kanban.error.detail_no_payload"));
          return;
        }

        hydrateDetail(unwrapDoc(JSON.parse(text) as Record<string, unknown>));
      } catch (error) {
        if (detailFetchCardIdRef.current !== cardId) return;
        setDetailError(
          error instanceof Error
            ? error.message
            : t("kanban.error.detail_fetch_failed"),
        );
      }
    })();
  }

  async function handleNavigate(message: string): Promise<boolean> {
    if (fixture) return false;
    return await sendTextMessage(app, message);
  }

  async function handleSaveDetail(
    doctype: string,
    name: string,
    data: Record<string, string>,
  ) {
    const originalDetail = state.detail.selectedCardId === name
      ? state.detail.cardDetail
      : null;
    return await detailSaveQueueRef.current.run(async () => {
      if (fixture) {
        const next: Record<string, unknown> = {
          ...fixtureDetailsRef.current[name],
          ...data,
          name,
        };
        fixtureDetailsRef.current[name] = next;
        if (detailFetchCardIdRef.current === name) hydrateDetail(next);
        const board = boardRef.current;
        if (board && doctype === "Task" && "is_milestone" in data) {
          updateBoard({
            ...board,
            cards: board.cards.map((card) => {
              if (card.id !== name) return card;
              const badges = (card.badges ?? []).filter((badge) =>
                !isMilestoneBadge([badge])
              );
              if (Number(next.is_milestone) === 1) {
                badges.push({ label: "Milestone", tone: "info" });
              }
              return { ...card, badges };
            }),
          });
        }
        return;
      }
      const capabilities = boardRef.current
        ? kanbanViewerCapabilities(
          boardRef.current,
          app.getHostCapabilities()?.serverTools,
          false,
        )
        : null;
      if (!capabilities?.canEdit) {
        throw new Error(t("common.error.no_proxy"));
      }

      const coerced: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(data)) {
        const orig = originalDetail?.[key];
        if (typeof orig === "number") {
          const num = Number(val);
          coerced[key] = Number.isFinite(num) ? num : val;
        } else {
          coerced[key] = val;
        }
      }

      const result = await app.callServerTool({
        name: "erpnext_doc_update",
        arguments: { doctype, name, data: coerced },
      }, { timeout: TOOL_CALL_TIMEOUT_MS });

      if (result.isError) {
        throw new Error(extractToolError(result));
      }

      // L'update est désormais commis. Un readback indisponible ne doit pas le
      // requalifier en échec ni rebaser le formulaire sur l'ancien document.
      let canonicalDetail: Record<string, unknown> = {
        ...originalDetail,
        ...coerced,
        name,
      };
      if (capabilities.canLoadDetail) {
        try {
          const refreshResult = await app.callServerTool({
            name: "erpnext_doc_get",
            arguments: { doctype, name },
          }, { timeout: TOOL_CALL_TIMEOUT_MS });

          if (!refreshResult.isError) {
            const text = extractTextContent(refreshResult);
            if (text) {
              canonicalDetail = unwrapDoc(
                JSON.parse(text) as Record<string, unknown>,
              );
            }
          }
        } catch {
          // Le snapshot optimiste ci-dessus décrit déjà la mutation commise.
        }
      }

      // Une réponse de A ne doit jamais hydrater le panneau désormais ouvert
      // sur B (ou fermé). La mise à jour ERP, elle, reste bien commise.
      if (detailFetchCardIdRef.current === name) {
        hydrateDetail(canonicalDetail);
      }
      void refresher.afterWrite();
    });
  }

  function handleCloseDetail() {
    detailFetchCardIdRef.current = null;
    closeDetail();
  }

  async function handleLoadAssignableUsers(): Promise<
    Array<{ name: string; full_name?: string }>
  > {
    if (fixture) return KANBAN_FIXTURE_USERS;
    if (
      !boardRef.current ||
      !kanbanViewerCapabilities(
        boardRef.current,
        app.getHostCapabilities()?.serverTools,
        false,
      ).canAssign
    ) {
      throw new Error(t("common.error.no_proxy"));
    }
    const board = boardRef.current;
    const generation = rootEventRef.current;
    const cardId = detailFetchCardIdRef.current;
    const isCurrent = () =>
      rootEventRef.current === generation &&
      detailFetchCardIdRef.current === cardId &&
      boardRef.current?.doctype === board.doctype &&
      boardRef.current?.boardId === board.boardId &&
      kanbanViewerCapabilities(
        boardRef.current,
        app.getHostCapabilities()?.serverTools,
        false,
      ).canAssign;
    const users = await loadAssignableUsers(app, isCurrent);
    return users ?? [];
  }

  async function handleAssignDetail(
    doctype: string,
    name: string,
    assignTo: string,
  ) {
    if (fixture) {
      const current = fixtureDetailsRef.current[name] ?? { name };
      let assignees: string[] = [];
      try {
        const parsed = JSON.parse(String(current._assign ?? "[]"));
        if (Array.isArray(parsed)) {
          assignees = parsed.filter((entry): entry is string =>
            typeof entry === "string"
          );
        }
      } catch {
        assignees = [];
      }
      if (!assignees.includes(assignTo)) assignees.push(assignTo);
      const next = { ...current, _assign: JSON.stringify(assignees) };
      fixtureDetailsRef.current[name] = next;
      hydrateDetail(next);
      return;
    }
    if (
      !boardRef.current ||
      !kanbanViewerCapabilities(
        boardRef.current,
        app.getHostCapabilities()?.serverTools,
        false,
      ).canAssign
    ) {
      throw new Error(t("common.error.no_proxy"));
    }
    const result = await app.callServerTool({
      name: "erpnext_doc_assign",
      arguments: { doctype, name, assign_to: assignTo },
    }, { timeout: TOOL_CALL_TIMEOUT_MS });
    if (result.isError) {
      throw new Error(extractToolError(result));
    }

    const text = extractTextContent(result);
    if (text) {
      try {
        const payload = JSON.parse(text) as Record<string, unknown>;
        const doc = unwrapDoc(payload);
        if (!doc._assign) {
          const assignment = payload.assignment as
            | { assignees?: string[] }
            | undefined;
          if (assignment?.assignees?.length) {
            doc._assign = JSON.stringify(assignment.assignees);
          }
        }
        hydrateDetail(doc);
      } catch (error) {
        console.warn(
          "[handleAssignDetail] Could not hydrate the assigned doc:",
          error,
        );
      }
    }
    void refresher.afterWrite();
  }

  async function handleUnassignDetail(
    doctype: string,
    name: string,
    assignee: string,
  ) {
    if (fixture) {
      const current = fixtureDetailsRef.current[name] ?? { name };
      let assignees: string[] = [];
      try {
        const parsed = JSON.parse(String(current._assign ?? "[]"));
        if (Array.isArray(parsed)) {
          assignees = parsed.filter((entry): entry is string =>
            typeof entry === "string"
          );
        }
      } catch {
        assignees = [];
      }
      const next = {
        ...current,
        _assign: JSON.stringify(
          assignees.filter((email) => email !== assignee),
        ),
      };
      fixtureDetailsRef.current[name] = next;
      hydrateDetail(next);
      return;
    }
    if (
      !boardRef.current ||
      !kanbanViewerCapabilities(
        boardRef.current,
        app.getHostCapabilities()?.serverTools,
        false,
      ).canUnassign
    ) {
      throw new Error(t("common.error.no_proxy"));
    }
    const result = await app.callServerTool({
      name: "erpnext_doc_unassign",
      arguments: { doctype, name, assign_to: assignee },
    }, { timeout: TOOL_CALL_TIMEOUT_MS });
    if (result.isError) {
      throw new Error(extractToolError(result));
    }

    const text = extractTextContent(result);
    if (text) {
      try {
        const payload = JSON.parse(text) as Record<string, unknown>;
        const doc = unwrapDoc(payload);
        if (!doc._assign) {
          const assignment = payload.assignment as
            | { remaining?: Array<{ owner?: string }> }
            | undefined;
          doc._assign = JSON.stringify(
            (assignment?.remaining ?? [])
              .map((todo) => todo.owner)
              .filter(Boolean),
          );
        }
        hydrateDetail(doc);
      } catch (error) {
        console.warn(
          "[handleUnassignDetail] Could not hydrate the doc:",
          error,
        );
      }
    }
    void refresher.afterWrite();
  }

  // ── Render ──

  if (state.loading) {
    return (
      <ViewerShell containerRef={containerRef}>
        <p class="m-4 text-center text-data text-ink-muted">
          {t("kanban.loading")}
        </p>
      </ViewerShell>
    );
  }

  const errorPresentation = getErrorPresentation(state);

  if (errorPresentation.blockingError) {
    return (
      <ViewerShell containerRef={containerRef}>
        <StateMessage tone="bad">
          {errorPresentation.blockingError}
        </StateMessage>
      </ViewerShell>
    );
  }

  if (!state.board) {
    return (
      <ViewerShell containerRef={containerRef}>
        <StateMessage>{t("kanban.no_data")}</StateMessage>
      </ViewerShell>
    );
  }

  const rootRefreshRequest = refresher.target;
  const canRefreshRoot = refresher.canRefresh;

  return (
    <KanbanBoardWithNav
      board={state.board}
      detail={state.detail}
      fixture={fixture}
      containerRef={containerRef}
      layout={layout}
      liveMessage={kanbanLiveMessageText(liveMessage, t)}
      inlineError={errorPresentation.inlineError}
      activeDropColumn={activeDropColumn}
      refreshing={refresher.refreshing}
      rootRefreshRequest={rootRefreshRequest}
      rootFreshEvent={rootFreshEvent}
      rootMutationEvent={rootMutationEvent}
      canRefreshRoot={canRefreshRoot}
      onRefreshRoot={() => void refresher.manual()}
      onMutationInvalidate={() => {
        setRootMutationEvent(++rootEventRef.current);
        refresher.invalidate();
      }}
      onMutationRefresh={canRefreshRoot
        ? () => void refresher.afterWrite()
        : undefined}
      onMove={requestMove}
      onDropCard={handleDropCard}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragOverColumn={handleDragOverColumn}
      onTitleClick={handleCardTitleClick}
      onClose={handleCloseDetail}
      onNavigate={handleNavigate}
      onSave={handleSaveDetail}
      onAssign={handleAssignDetail}
      onUnassign={handleUnassignDetail}
      onLoadUsers={handleLoadAssignableUsers}
      onError={setError}
    />
  );
}
