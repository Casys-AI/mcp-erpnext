/** @jsxImportSource preact */

import { DisclosureChevron } from "@mcpview/components/preact/controls";
import { useViewerApp } from "~/shared/viewer-app";
import { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { ActiveContextChip } from "~/shared/ActiveContextChip.tsx";
import { canShareActiveContextResource } from "~/shared/active-context.ts";
import { ConfirmSheet, useConfirm } from "~/shared/confirm.tsx";
import { usePollPause } from "~/shared/usePolledRead.ts";
import type { DocumentChangeEvent } from "~/shared/document-events.ts";
import { AttachmentsSection } from "~/shared/document/AttachmentsSection.tsx";
import { documentCapabilities } from "~/shared/document/capabilities.ts";
import {
  documentChangedRefusal,
  documentModifiedOf,
  withExpectedModified,
} from "~/shared/document/expected-modified.ts";
import {
  childRowNavigationAsks,
  childRowNavigationJumps,
} from "~/shared/document/child-row-navigation.ts";
import type {
  ContextInteractionTarget,
  DocumentContextController,
} from "~/shared/document/context-interaction.ts";
import {
  childRowContextItem,
  documentContextItem,
} from "~/shared/document/context-items.ts";
import { DocumentSurface } from "~/shared/document/DocumentSurface.tsx";
import { LifecycleActions } from "~/shared/document/LifecycleActions.tsx";
import {
  documentChangedFeedback,
  type LifecycleAction,
  lifecycleConfirmIsStale,
  lifecycleConfirmRequest,
  lifecycleConfirmSnapshot,
  lifecycleErrorText,
  type LifecycleFeedback,
  lifecycleRefreshedFeedback,
  lifecycleVisibility,
} from "~/shared/document/lifecycle-actions.ts";
import {
  interpretHostPurchaseInvoiceSubmit,
  purchaseInvoiceConfirmAmount,
} from "~/shared/document/purchase-invoice.ts";
import {
  documentEnvelopeOf,
  documentModelOf,
} from "~/shared/document/model.ts";
import type { DocumentEnvelope } from "~/shared/document/types.ts";
import { useAttachments } from "~/shared/document/useAttachments.ts";
import { bindHostContext } from "~/shared/host-context-hook.ts";
import { useT } from "~/shared/i18n-hook.ts";
import { fillTemplate, jumpFromHint } from "~/shared/jumps.ts";
import { JumpList } from "~/shared/levels/JumpList.tsx";
import { LevelBody } from "~/shared/levels/LevelBody.tsx";
import { viewerRootKey } from "~/shared/nav-stack.ts";
import { PathBar } from "~/shared/PathBar.tsx";
import {
  extractToolResultText,
  type ToolResultPayload,
} from "~/shared/refresh.ts";
import {
  Button,
  CasysCredit,
  StateMessage,
  ToolButton,
  ViewerShell,
} from "~/shared/ui.tsx";
import { useViewerLayout } from "~/shared/useViewerLayout.ts";
import { useViewerNav } from "~/shared/useViewerNav.ts";
import { useActiveContext } from "~/shared/useActiveContext.ts";
import {
  useViewerRefresh,
  type ViewerRefreshHandle,
} from "~/shared/useViewerRefresh.ts";
import { DOC_REFRESH_TOOLS } from "~/shared/viewer-refresh-tools.ts";
import { hasAvailableTool } from "~/shared/viewer-tools.ts";
import {
  canonicalReadbackShown,
  canonicalReadbackSupersedesMutation,
} from "./canonical-readback.ts";
import { DOC_FIXTURE, DOC_FIXTURE_FILES, isFixtureMode } from "./fixture.ts";

const standaloneApp = /* @__PURE__ */ new App({
  name: "ERPNext Document Viewer",
  version: "1.0.0",
});
const TOOL_CALL_TIMEOUT_MS = 10_000;
const CANONICAL_READBACK_DELAY_MS = 1_500;

type DocumentActiveContext = ReturnType<typeof useActiveContext>;

interface DocumentContentProps {
  envelope: DocumentEnvelope;
  fixture: boolean;
  error: string | null;
  refreshing: boolean;
  /** The shared refresh can read this document again (button, reread). */
  refreshAvailable: boolean;
  rootFreshEvent: number;
  rootKey: string;
  activeContext: DocumentActiveContext;
  onError: (message: string | null) => void;
  /**
   * A write is under way: drops the read on its way and returns the
   * fresh-event clock at that moment.
   */
  onInvalidateRefresh: () => number;
  /**
   * A submit or cancel is about to be sent: the host may not overwrite this
   * document until the viewer's own read shows the result.
   */
  onBeginWrite: ViewerRefreshHandle["beginWrite"];
  /** Blocks every read until released (the delayed canonical reread). */
  onHold: () => () => void;
  /** The refresh button. */
  onRefresh: () => void;
  /**
   * A write is confirmed: resolves `true` when the canonical document, read
   * after the write, is on screen.
   */
  onAfterWrite: () => Promise<boolean>;
  /** A reread showed nothing and no other message says why. */
  onReadbackMissed: () => void;
}

export function DocViewer() {
  const app = useViewerApp(standaloneApp);
  const t = useT();
  const fixture = isFixtureMode();
  const fixtureEnvelope = fixture ? documentEnvelopeOf(DOC_FIXTURE) : null;
  const [envelope, setEnvelope] = useState<DocumentEnvelope | null>(
    fixtureEnvelope,
  );
  const [loading, setLoading] = useState(!fixture);
  const [connectFailed, setConnectFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rootFreshEvent, setRootFreshEvent] = useState(fixture ? 1 : 0);
  const envelopeRef = useRef(envelope);
  /** Counts the documents that may stand for a readback. */
  const rootFreshEventRef = useRef(fixture ? 1 : 0);

  /** The applied envelope, or `null` when the result holds none. */
  function consumeToolResult(
    result: ToolResultPayload,
  ): DocumentEnvelope | null {
    if (result.isError) {
      setError(extractToolResultText(result) ?? t("common.error.tool_failed"));
      setLoading(false);
      return null;
    }
    const text = extractToolResultText(result);
    if (!text) return null;
    try {
      const next = documentEnvelopeOf(JSON.parse(text));
      if (!next) throw new Error("missing canonical document identity");
      envelopeRef.current = next;
      setEnvelope(next);
      setRootFreshEvent(++rootFreshEventRef.current);
      setError(null);
      setLoading(false);
      return next;
    } catch {
      setError(t("common.error.parse_failed"));
      setLoading(false);
      return null;
    }
  }

  const refresher = useViewerRefresh({
    app,
    acceptedTools: DOC_REFRESH_TOOLS,
    // No manifest, no read: as `documentCapabilities`, which exposes no action.
    availableTools: () => envelopeRef.current?.availableTools ?? [],
    onResult: consumeToolResult,
    documentOf: documentEnvelopeOf,
    onError: setError,
    timeoutMs: TOOL_CALL_TIMEOUT_MS,
    enabled: !fixture,
  });

  /** Asks the reread of a write; whether a document was accepted meanwhile. */
  async function afterWrite(): Promise<boolean> {
    const before = rootFreshEventRef.current;
    const result = await refresher.afterWrite();
    return canonicalReadbackShown(result, rootFreshEventRef.current > before);
  }

  function invalidateRefresh() {
    refresher.invalidate();
    return rootFreshEventRef.current;
  }

  /** A failed read or a host error already said why. */
  function reportReadbackMissed() {
    setError((current) => current ?? t("common.error.refresh_failed"));
  }

  useEffect(() => {
    if (fixture) return;
    app.ontoolresult = (result: ToolResultPayload) => {
      // This view's write on the document is pending: our own read decides.
      if (refresher.ignoresHostResult(result)) return;
      refresher.hostResult(consumeToolResult(result), result);
    };
    app.ontoolinputpartial = () => {
      if (!envelopeRef.current) setLoading(true);
    };
    app.connect().then(() => bindHostContext(app)).catch(() =>
      setConnectFailed(true)
    );
  }, [fixture]);

  if (loading || !envelope) {
    const connectError = connectFailed && !envelope;
    return (
      <ViewerShell class="h-screen">
        <StateMessage tone={connectError ? "bad" : "neutral"}>
          {connectError
            ? t("common.error.connect_failed")
            : loading
            ? t("common.loading")
            : t("common.no_data")}
        </StateMessage>
      </ViewerShell>
    );
  }

  return (
    <DocumentContextBoundary
      envelope={envelope}
      fixture={fixture}
      error={error}
      refreshing={refresher.refreshing}
      refreshAvailable={refresher.canRefresh}
      rootFreshEvent={rootFreshEvent}
      onError={setError}
      onInvalidateRefresh={invalidateRefresh}
      onBeginWrite={refresher.beginWrite}
      onHold={refresher.hold}
      onRefresh={() => void refresher.manual()}
      onAfterWrite={afterWrite}
      onReadbackMissed={reportReadbackMissed}
    />
  );
}

type DocumentContextBoundaryProps = Omit<
  DocumentContentProps,
  "rootKey" | "activeContext"
>;

function DocumentContextBoundary(props: DocumentContextBoundaryProps) {
  const app = useViewerApp(standaloneApp);
  const rootKey = viewerRootKey(
    "document",
    props.envelope.refreshRequest,
    {
      doctype: props.envelope.doctype,
      name: props.envelope.name,
    },
  );
  const activeContext = useActiveContext(app, rootKey);
  return (
    <DocumentContent
      {...props}
      key={`${props.envelope.doctype}:${props.envelope.name}`}
      rootKey={rootKey}
      activeContext={activeContext}
    />
  );
}

function DocumentContent({
  envelope,
  fixture,
  error,
  refreshing,
  refreshAvailable,
  rootFreshEvent,
  rootKey,
  activeContext,
  onError,
  onInvalidateRefresh,
  onBeginWrite,
  onHold,
  onRefresh,
  onAfterWrite,
  onReadbackMissed,
}: DocumentContentProps) {
  const app = useViewerApp(standaloneApp);
  const t = useT();
  const { ref, layout } = useViewerLayout<HTMLDivElement>();
  const confirm = useConfirm();
  const [showJson, setShowJson] = useState(false);
  const [actionLoading, setActionLoading] = useState<LifecycleAction | null>(
    null,
  );
  // Nothing is read again while a submit or a cancel is under way.
  usePollPause(actionLoading !== null);
  const [actionFeedback, setActionFeedback] = useState<
    LifecycleFeedback | null
  >(null);
  const [mutationCommitted, setMutationCommitted] = useState(false);
  const [mutationBaseline, setMutationBaseline] = useState<number | null>(null);
  /** The delayed canonical reread: its timer and the hold that spans it. */
  const delayedRefreshRef = useRef<
    { timer: ReturnType<typeof setTimeout>; release: () => void } | null
  >(null);
  const mountedRef = useRef(true);
  const actionInFlightRef = useRef(false);
  /** Counts the writes begun: only the latest answers for a missed reread. */
  const writesRef = useRef(0);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const model = documentModelOf(envelope);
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
  const contextView = `${envelope.doctype} · ${envelope.name}`;
  const contextDocumentItem = model
    ? documentContextItem(model, contextView)
    : null;
  const contextCandidates = model
    ? [
      contextDocumentItem!,
      ...model.childTables.flatMap((table) =>
        table.rows.flatMap((row, rowIndex) => {
          const item = childRowContextItem(envelope, table, row, rowIndex);
          return item ? [item] : [];
        })
      ),
    ]
    : [];
  const reconcileDocument = context.supported
    ? context.reconcileDocument
    : undefined;
  useEffect(() => {
    if (!reconcileDocument || !contextDocumentItem) return;
    void reconcileDocument(contextDocumentItem.id, contextCandidates);
  }, [contextView, envelope, reconcileDocument]);
  const capabilities = {
    ...documentCapabilities(
      hostCapabilities,
      envelope.availableTools,
      envelope.refreshRequest,
    ),
    // The read is the shared refresh's: only a request it accepts is offered.
    canRefresh: refreshAvailable,
  };
  const viewerNav = useViewerNav(app, {
    title: envelope.name,
    kind: "root",
    origin: "record",
    body: envelope,
    key: rootKey,
  }, { fixture });
  const nav = viewerNav.nav;
  const rootId = nav.stack.levels[0].id;

  useLayoutEffect(() => {
    if (
      canonicalReadbackSupersedesMutation(mutationBaseline, rootFreshEvent)
    ) {
      nav.clearStale(rootId);
      setMutationBaseline(null);
      setMutationCommitted(false);
    }
  }, [mutationBaseline, rootFreshEvent, rootId]);
  // The refresh outlives this document: a hold left behind would block it.
  const cancelDelayedRefresh = () => {
    const pending = delayedRefreshRef.current;
    if (pending === null) return;
    delayedRefreshRef.current = null;
    clearTimeout(pending.timer);
    pending.release();
  };
  useEffect(() => cancelDelayedRefresh, []);

  const beginCanonicalReadback = () => {
    writesRef.current += 1;
    setMutationBaseline(onInvalidateRefresh());
  };

  /** For a reread with no feedback of its own: call it when asking the read. */
  const readbackReport = () => {
    const asked = writesRef.current;
    return (shown: boolean) => {
      if (!shown && mountedRef.current && writesRef.current === asked) {
        onReadbackMissed();
      }
    };
  };

  const scheduleCanonicalRefresh = () => {
    if (!mountedRef.current) return;
    // One hold spans every rescheduling: no read lands while ERPNext settles.
    const pending = delayedRefreshRef.current;
    const release = pending?.release ?? onHold();
    if (pending !== null) clearTimeout(pending.timer);
    const timer = globalThis.setTimeout(() => {
      delayedRefreshRef.current = null;
      if (mountedRef.current) {
        // Asked while still held, so the read starts when the hold lets go.
        void onAfterWrite().then(readbackReport());
      }
      release();
    }, CANONICAL_READBACK_DELAY_MS);
    delayedRefreshRef.current = { timer, release };
  };

  const reportChange = (event: DocumentChangeEvent) => {
    nav.reportDocumentChange(event);
    beginCanonicalReadback();
  };
  const attachments = useAttachments({
    app,
    envelope,
    capabilities,
    fixtureFiles: fixture ? DOC_FIXTURE_FILES : undefined,
    onDocumentChanged: (event) => {
      reportChange(event);
      scheduleCanonicalRefresh();
    },
  });

  if (!model) {
    return (
      <ViewerShell class="h-screen" containerRef={ref}>
        <StateMessage tone="bad">{t("common.error.parse_failed")}</StateMessage>
      </ViewerShell>
    );
  }

  const hints = envelope.sendMessageHints ?? [];
  const jumps = viewerNav.jumpsEnabled
    ? hints.flatMap((hint) => {
      if (!hint.tool || !hasAvailableTool(envelope.availableTools, hint.tool)) {
        return [];
      }
      const jump = jumpFromHint(
        hint,
        { id: envelope.name, doctype: envelope.doctype },
        t("nav.linked_to", { id: envelope.name }),
        { key: "nav.linked_to", params: { id: envelope.name } },
      );
      return jump ? [jump] : [];
    })
    : [];
  const asks = !viewerNav.jumpsEnabled && viewerNav.ask
    ? hints.flatMap((hint) =>
      hint.message
        ? [{
          label: hint.label,
          // Nom et doctype sont des données ERP : jamais interprétés (`$&`).
          message: fillTemplate(hint.message, {
            id: envelope.name,
            doctype: envelope.doctype,
          }),
        }]
        : []
    )
    : [];
  const rootVars = {
    id: envelope.name,
    name: envelope.name,
    doctype: envelope.doctype,
  };
  const renderChildRowActions = (
    _table: (typeof model.childTables)[number],
    row: (typeof model.childTables)[number]["rows"][number],
  ) => {
    const rowJumps = viewerNav.jumpsEnabled
      ? childRowNavigationJumps({
        hints,
        rootVars,
        row,
        availableTools: envelope.availableTools,
        subtitle: t("nav.linked_to", { id: envelope.name }),
        subtitleKey: "nav.linked_to",
        subtitleParams: { id: envelope.name },
      })
      : [];
    const rowAsks = viewerNav.ask
      ? childRowNavigationAsks({ hints, rootVars, row }).filter(
        (ask) => !rowJumps.some((jump) => jump.label === ask.label),
      )
      : [];
    if (rowJumps.length === 0 && rowAsks.length === 0) return undefined;
    return (
      <>
        {rowJumps.map((jump) => (
          <Button
            key={`${jump.tool.name}:${jump.label}`}
            variant="quiet"
            class="min-h-8 px-2.5 py-1 text-chip"
            onClick={() => nav.jump(jump)}
          >
            <DisclosureChevron expanded={false} />
            {jump.label}
          </Button>
        ))}
        {rowAsks.map((ask) => (
          <Button
            key={`ask:${ask.label}`}
            variant="quiet"
            class="min-h-8 px-2.5 py-1 text-chip"
            onClick={() => viewerNav.ask?.(ask.message)}
          >
            {ask.label}
            <span aria-hidden="true">~</span>
          </Button>
        ))}
      </>
    );
  };
  const rootContextTarget: ContextInteractionTarget | undefined =
    context.supported && contextDocumentItem
      ? {
        label: contextDocumentItem.label,
        selected: context.isSelected(contextDocumentItem),
        onActivate: () => void context.toggle(contextDocumentItem),
      }
      : undefined;
  const renderChildRowContextTarget = (
    table: (typeof model.childTables)[number],
    row: (typeof model.childTables)[number]["rows"][number],
    rowIndex: number,
  ): ContextInteractionTarget | undefined => {
    if (!context.supported) return undefined;
    const item = childRowContextItem(envelope, table, row, rowIndex);
    return item
      ? {
        label: item.label,
        detailLabel: item.label,
        item,
        selected: context.isSelected(item),
        onActivate: () => void context.toggle(item),
      }
      : undefined;
  };

  /**
   * `expectedModified` is the `modified` of the document the user was looking
   * at when the confirmation opened, not of whatever is held by now.
   */
  async function mutate(
    mutation: "submit" | "cancel",
    expectedModified: string | null,
  ) {
    if (
      fixture || actionInFlightRef.current || mutationCommitted ||
      !mountedRef.current
    ) return;
    const toolName = mutation === "submit"
      ? "erpnext_doc_submit"
      : "erpnext_doc_cancel";
    if (!hasAvailableTool(envelope.availableTools, toolName)) return;
    const args = withExpectedModified(
      { doctype: envelope.doctype, name: envelope.name },
      expectedModified,
    );
    const write = onBeginWrite({
      doctype: envelope.doctype,
      name: envelope.name,
    });
    actionInFlightRef.current = true;
    setActionLoading(mutation);
    setActionFeedback(null);
    onError(null);
    try {
      let result: ToolResultPayload;
      try {
        result = await app.callServerTool({
          name: toolName,
          arguments: args,
        }, { timeout: TOOL_CALL_TIMEOUT_MS });
      } catch (cause) {
        write.callEnded();
        if (!mountedRef.current) return;
        const decision = interpretHostPurchaseInvoiceSubmit(toolName, args, {
          transportFailure: cause,
        });
        if (decision.applies && decision.reread) {
          // Local lock until a canonical read, not proof that submit succeeded.
          setMutationCommitted(true);
          beginCanonicalReadback();
          setActionFeedback({
            tone: "warn",
            text: t("document.purchase_invoice.submit.transport"),
          });
          await new Promise<void>((resolve) =>
            setTimeout(resolve, CANONICAL_READBACK_DELAY_MS)
          );
          if (!mountedRef.current) return;
          await onAfterWrite().then(readbackReport());
          return;
        }
        throw cause;
      }
      write.callEnded();
      if (!mountedRef.current) return;
      if (documentChangedRefusal(result)) {
        // Nothing was sent: no lock, no pending state, no write to read back.
        write.cancel();
        setActionFeedback(documentChangedFeedback(t));
        // A poll started before the click would answer with the old version.
        onInvalidateRefresh();
        onRefresh();
        return;
      }
      const decision = interpretHostPurchaseInvoiceSubmit(toolName, args, {
        result,
      });
      if (decision.applies) {
        if (decision.kind === "error") {
          throw new Error(
            extractToolResultText(result) ?? t("doclist.detail.action_failed"),
          );
        }
        if (decision.emitCommittedEvent) {
          reportChange({
            doctype: envelope.doctype,
            name: envelope.name,
            mutation,
            committedAt: new Date().toISOString(),
            source: "doc-viewer",
          });
        } else if (decision.reread) {
          beginCanonicalReadback();
        }
        if (decision.reread) setMutationCommitted(true);
        await new Promise<void>((resolve) =>
          setTimeout(resolve, CANONICAL_READBACK_DELAY_MS)
        );
        if (!mountedRef.current) return;
        const refreshed = await onAfterWrite();
        if (!mountedRef.current) return;
        setActionFeedback(
          decision.claimSubmitted
            ? lifecycleRefreshedFeedback(
              refreshed,
              t("doclist.detail.action.submit_ok"),
              t,
            )
            : {
              tone: "warn",
              text: t("document.purchase_invoice.submit.unconfirmed"),
            },
        );
        return;
      }
      if (result.isError) {
        throw new Error(
          extractToolResultText(result) ?? t("doclist.detail.action_failed"),
        );
      }
      reportChange({
        doctype: envelope.doctype,
        name: envelope.name,
        mutation,
        committedAt: new Date().toISOString(),
        source: "doc-viewer",
      });
      setMutationCommitted(true);
      await new Promise<void>((resolve) =>
        setTimeout(resolve, CANONICAL_READBACK_DELAY_MS)
      );
      if (!mountedRef.current) return;
      const refreshed = await onAfterWrite();
      if (!mountedRef.current) return;
      setActionFeedback(
        lifecycleRefreshedFeedback(
          refreshed,
          t(
            mutation === "submit"
              ? "doclist.detail.action.submit_ok"
              : "doclist.detail.action.cancel_ok",
          ),
          t,
        ),
      );
    } catch (cause) {
      // Nothing is read back: nothing is left to hide from the host.
      write.cancel();
      if (!mountedRef.current) return;
      // Même retour que l'inspecteur des listes : sous les boutons, sans
      // occuper le bandeau d'erreur de chargement du document.
      setActionFeedback({
        tone: "bad",
        text: lifecycleErrorText(
          cause instanceof Error ? cause.message : null,
          t("doclist.detail.action_failed"),
        ),
      });
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) setActionLoading(null);
    }
  }

  const submitAmount = purchaseInvoiceConfirmAmount(
    envelope.doctype,
    envelope.document,
  );
  const rootStale = nav.stack.levels[0].stale;
  const confirmSnapshot = lifecycleConfirmSnapshot(
    envelope.doctype,
    envelope.name,
    envelope.document,
  );
  const lifecycle = lifecycleVisibility({
    docstatus: model.docstatus,
    status: model.status,
    canSubmit: capabilities.canRefresh && capabilities.canSubmit &&
      !mutationCommitted,
    canCancel: capabilities.canRefresh && capabilities.canCancel &&
      !mutationCommitted,
  });
  useLayoutEffect(() => {
    if (lifecycleConfirmIsStale(confirm.pending, lifecycle, confirmSnapshot)) {
      confirm.dismiss();
    }
  }, [confirm.pending, lifecycle.submit, lifecycle.cancel, confirmSnapshot]);
  const navigationActions = (jumps.length > 0 || asks.length > 0) && (
    <div class="flex flex-col gap-2 border-b border-line-soft pb-3">
      <span class="font-mono text-micro uppercase tracking-label text-ink-faint">
        {t("nav.goto")}
      </span>
      <JumpList
        jumps={jumps}
        asks={asks}
        onJump={viewerNav.jumpsEnabled ? nav.jump : undefined}
        onAsk={viewerNav.ask}
        narrow={layout !== "wide"}
      />
    </div>
  );
  const mutationActions = (navigationActions || lifecycle.submit ||
      lifecycle.cancel || actionFeedback)
    ? (
      <div class="flex flex-col gap-2">
        {navigationActions}
        <LifecycleActions
          show={lifecycle}
          loading={actionLoading}
          feedback={actionFeedback}
          onRequest={(action) =>
            confirm.request(
              lifecycleConfirmRequest(action, {
                doctype: envelope.doctype,
                name: envelope.name,
                documentSnapshot: confirmSnapshot,
                amount: action === "submit" ? submitAmount : undefined,
                translate: t,
                onConfirm: (
                  (seen) => () => void mutate(action, seen)
                )(documentModifiedOf(envelope.document)),
              }),
            )}
        />
      </div>
    )
    : undefined;
  const attachmentSurface = fixture || capabilities.canListAttachments
    ? (
      <AttachmentsSection
        controller={attachments}
        capabilities={capabilities}
        layout={layout}
        context={{
          canShareResource: (resource) =>
            canShareActiveContextResource(hostCapabilities, resource),
          activate: activeContext.activate,
          isSelected: activeContext.isSelected,
        }}
      />
    )
    : undefined;
  const activeContextChip = (
    <ActiveContextChip
      selections={activeContext.selections}
      selection={activeContext.selection}
      onRemoveGroup={activeContext.removeGroup}
      failed={activeContext.failed}
      pending={activeContext.pending}
      evictedLabel={activeContext.evictedLabel}
      onRemove={activeContext.remove}
      onClear={activeContext.clear}
      selectionMode={context.selectionMode}
      onToggleSelectionMode={context.supported
        ? activeContext.toggleSelectionMode
        : undefined}
      compact={layout !== "wide"}
      inline={layout === "wide"}
    />
  );
  const headerActions = (
    <>
      {rootStale && (
        <span
          role="status"
          title={t("nav.stale_title")}
          class="inline-flex items-center gap-1.5 font-mono text-nano text-warn"
        >
          <span aria-hidden="true" class="size-1.5 rounded-full bg-warn" />
          {layout === "wide" && t("nav.stale_values", { at: rootStale.at })}
        </span>
      )}
      {capabilities.canRefresh && (
        <ToolButton
          aria-label={t("common.refresh")}
          title={t("common.refresh")}
          disabled={refreshing || actionLoading !== null}
          onClick={onRefresh}
        >
          {refreshing ? "…" : "↻"}
        </ToolButton>
      )}
      <ToolButton
        aria-pressed={showJson}
        title={t("document.json")}
        onClick={() => setShowJson((visible) => !visible)}
      >
        {"{ }"}
      </ToolButton>
    </>
  );
  const footer = (
    <div class="flex min-h-9 items-center gap-3 px-3.5 py-2">
      <div class="min-w-0 flex-1">
        {error ? <StateMessage tone="bad">{error}</StateMessage> : null}
      </div>
      <CasysCredit />
    </div>
  );

  return (
    <ViewerShell class="h-screen" containerRef={ref}>
      <PathBar
        layout={layout}
        stack={nav.stack}
        onBack={nav.pop}
        onJump={nav.popTo}
        loading={nav.current.loading}
      />
      {nav.isRoot
        ? (
          <div class="relative flex min-h-0 flex-1">
            <DocumentSurface
              app={app}
              model={model}
              layout={layout}
              live={capabilities.canRefresh && !error}
              headerActions={headerActions}
              contextChip={activeContextChip}
              contextSupported={context.supported}
              selectionMode={context.selectionMode}
              onExitSelectionMode={context.exitSelectionMode}
              attachments={attachmentSurface}
              actions={mutationActions}
              footer={footer}
              contextTarget={rootContextTarget}
              renderChildRowActions={renderChildRowActions}
              renderChildRowContextTarget={renderChildRowContextTarget}
              onAddChildRowContext={context?.supported
                ? context.activateMany
                : undefined}
            />
            {showJson && (
              <div class="absolute inset-0 z-20 flex min-h-0 flex-col bg-surface/98">
                <div class="flex min-h-11 items-center justify-between border-b border-line px-3.5">
                  <span class="font-mono text-micro uppercase tracking-label text-ink-muted">
                    {t("document.json")}
                  </span>
                  <ToolButton onClick={() => setShowJson(false)}>
                    {t("common.close")}
                  </ToolButton>
                </div>
                <pre class="scroll-slim min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-chip leading-relaxed text-ink-2">
                  {JSON.stringify(envelope.document, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )
        : (
          <LevelBody
            level={nav.current}
            app={app}
            list={viewerNav.list}
            layout={layout}
            fixture={fixture}
            onJump={viewerNav.jumpsEnabled ? nav.jump : undefined}
            onAsk={viewerNav.ask}
            onError={onError}
            onMutated={nav.markStale}
            onDocumentChanged={nav.reportDocumentChange}
            onMutationInvalidate={beginCanonicalReadback}
            onMutationRefresh={scheduleCanonicalRefresh}
            onRefresh={() => void nav.refreshLevel()}
            context={context}
            contextView={contextView}
          />
        )}
      <ConfirmSheet confirm={confirm} />
    </ViewerShell>
  );
}
