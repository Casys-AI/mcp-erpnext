/** @jsxImportSource preact */
/**
 * Invoice viewer — Direction B v2 avec pile de navigation.
 *
 * Niveau 1 : la facture telle qu'aujourd'hui.
 * Niveau 2+ : liste des paiements (DoclistBody) ou fiche client/fournisseur
 * (RecordLevel), selon le saut choisi. Sans serverTools, navigate() envoie une
 * phrase au chat exactement comme avant.
 *
 * Découpage :
 *  - InvoiceViewer : état, connexion, refresh, actions — sans hooks d'UI.
 *  - InvoiceContent : rendu, pile de navigation, boutons — data toujours dispo.
 */
import { useViewerApp, ViewerInteractionsContext } from "~/shared/viewer-app";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "preact/hooks";
import { App } from "@modelcontextprotocol/ext-apps";
import { ActiveContextChip } from "~/shared/ActiveContextChip";
import { ContextToggleButton } from "~/shared/ContextToggleButton.tsx";
import { canShareActiveContextResource } from "~/shared/active-context";
import { DisclosureChevron } from "@mcpview/components/preact/controls";
import { bindHostContext } from "~/shared/host-context-hook";
import {
  type InvoiceDocumentRef,
  invoiceDocumentRef,
  matchesInvoiceDocument,
  SALES_INVOICE_GET,
} from "~/shared/document-follow";
import type { DocumentChangeEvent } from "~/shared/document-events";
import { AttachmentsSection } from "~/shared/document/AttachmentsSection";
import { documentCapabilities } from "~/shared/document/capabilities";
import {
  documentChangedRefusal,
  documentModifiedOf,
  withExpectedModified,
} from "~/shared/document/expected-modified";
import type {
  ContextInteractionTarget,
  DocumentContextController,
} from "~/shared/document/context-interaction";
import {
  CONTEXT_ROW_OUTLINE,
  useVisualItemGestures,
} from "@mcpview/components/preact/controls";
import { visualRowProps } from "~/shared/document/visual-row-props.ts";
import {
  childRowContextItem,
  documentContextItem,
} from "~/shared/document/context-items";
import {
  lifecycleConfirmIsStale,
  lifecycleConfirmSnapshot,
  lifecycleConfirmSubject,
  lifecycleVisibility,
} from "~/shared/document/lifecycle-actions";
import { documentModelOf } from "~/shared/document/model";
import { PurchaseInvoiceRoundingNote } from "~/shared/document/PurchaseInvoiceRoundingNote";
import {
  formatPurchaseInvoiceAmount,
  interpretHostPurchaseInvoiceSubmit,
  purchaseInvoiceConfirmAmount,
  purchaseInvoiceGrossTotal,
} from "~/shared/document/purchase-invoice";
import { useAttachments } from "~/shared/document/useAttachments";
import {
  Button,
  CasysCredit,
  ContextChipRow,
  cx,
  StateMessage,
  ViewerShell,
} from "~/shared/ui";
import { useViewerLayout, type ViewerLayout } from "~/shared/useViewerLayout";
import { formatCurrency, formatNumber } from "~/shared/format";
import {
  extractToolResultText,
  normalizeUiRefreshFailureMessage,
  type ToolResultPayload,
} from "~/shared/refresh";
import { usePollPause } from "~/shared/usePolledRead";
import { useViewerRefresh } from "~/shared/useViewerRefresh";
import { INVOICE_REFRESH_TOOLS } from "~/shared/viewer-refresh-tools";
import { useT } from "~/shared/i18n-hook";
import { ConfirmSheet, type ConfirmState, useConfirm } from "~/shared/confirm";
import { useViewerNav } from "~/shared/useViewerNav";
import { useActiveContext } from "~/shared/useActiveContext";
import { viewerRootKey } from "~/shared/nav-stack";
import { PathBar } from "~/shared/PathBar";
import { LevelBody } from "~/shared/levels/LevelBody";
import { canSendTextMessage, sendTextMessage } from "~/shared/host-message";
import {
  hasAvailableTool,
  hasExplicitAvailableTool,
} from "~/shared/viewer-tools";
import { StatusBadge } from "./components/StatusBadge";
import { ItemDetailPanel } from "./components/ItemDetailPanel";
import {
  INVOICE_ATTACHMENT_FIXTURES,
  INVOICE_FIXTURE,
  isFixtureMode,
} from "./fixture.ts";
import {
  canOfferNavigation,
  invoiceActionScope,
  invoiceMutationActions,
  invoiceRereadMissed,
  invoiceRootDocumentChange,
  type InvoiceRootMutation,
  type InvoiceRootNavigationAction,
  invoiceRootNavigationActions,
  nextInvoiceMutationCommitted,
} from "./nav.ts";
import {
  type InvoiceData,
  type InvoiceDocumentEnvelope,
  invoiceDocumentEnvelope,
  type InvoiceItem,
  type InvoicePayload,
} from "./types.ts";

const standaloneApp = /* @__PURE__ */ new App({
  name: "Invoice Viewer",
  version: "3.0.0",
});
const TOOL_CALL_TIMEOUT_MS = 10_000;
const CANONICAL_READBACK_DELAY_MS = 1_500;
const ATTACHMENT_SIDEBAR_MIN_WIDTH = 960;

type LineRow = InvoiceItem & { idx: number };
type InvoiceActiveContext = ReturnType<typeof useActiveContext>;

/* ─── Props de l'inner component ──────────────────────────────────────────── */

interface InvoiceContentProps {
  data: InvoiceData;
  envelope: InvoiceDocumentEnvelope;
  rootKey: string;
  activeContext: InvoiceActiveContext;
  mutationCommitted: boolean;
  error: string | null;
  refreshing: boolean;
  fixture: boolean;
  confirm: ConfirmState;
  actionLoading: string | null;
  actionMessage: string | null;
  actionIsError: boolean;
  rootFreshEvent: number;
  rootMutationEvent: number;
  focusRevision: number;
  callAction: (
    mutation: InvoiceRootMutation,
    toolName: string,
    args: Record<string, unknown>,
    successMsg: string,
    target: { doctype: string; name: string },
    onDocumentChanged: (event: DocumentChangeEvent) => void,
  ) => Promise<void>;
  /** Blocks every read until the canonical reread of a write. */
  onBeginCanonicalReadback: () => void;
  /** That reread: resolves `true` when no read after the write is on screen. */
  onCanonicalRefresh: () => Promise<boolean>;
  /** Frees the block of a write whose delayed reread will not run. */
  onReleaseMutationHold: () => void;
  /** The delayed reread of this invoice was dropped by a remount. */
  onReadbackAbandoned: (document: { doctype: string; name: string }) => void;
  onNavigate: (key: string, message: string) => Promise<boolean>;
  setError: (msg: string | null) => void;
}

/* ══════════════════════════════════════════════════════════════════════════════
   InvoiceViewer — état, connexion, refresh, actions
══════════════════════════════════════════════════════════════════════════════ */

export function InvoiceViewer() {
  const app = useViewerApp(standaloneApp);
  const setInvoiceFocus = useContext(ViewerInteractionsContext)
    ?.setInvoiceFocus;
  const t = useT();
  const fixture = isFixtureMode();
  const initialEnvelope = fixture
    ? invoiceDocumentEnvelope(INVOICE_FIXTURE)
    : null;

  /* ── État ─────────────────────────────────────────────────────────────── */

  const [envelope, setEnvelope] = useState<InvoiceDocumentEnvelope | null>(
    initialEnvelope,
  );
  const [loading, setLoading] = useState(!fixture);
  const [connectFailed, setConnectFailed] = useState(false);
  const [following, setFollowing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  // Nothing is read again while an action is under way.
  usePollPause(actionLoading !== null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionIsError, setActionIsError] = useState(false);
  const [mutationCommitted, setMutationCommitted] = useState(false);
  const [rootFreshEvent, setRootFreshEvent] = useState(0);
  const [rootMutationEvent, setRootMutationEvent] = useState(0);
  const [focusRevision, setFocusRevision] = useState(0);
  const confirm = useConfirm();

  /* ── Refs ─────────────────────────────────────────────────────────────── */

  const loadingRef = useRef<HTMLDivElement>(null);
  /** The read of another invoice, with the hold that spans it. */
  const followReadRef = useRef<
    { name: string; request: AbortController; release: () => void } | null
  >(null);
  /** Held from a write until its canonical reread: nothing reads in between. */
  const mutationHoldRef = useRef<(() => void) | null>(null);
  const envelopeRef = useRef<InvoiceDocumentEnvelope | null>(initialEnvelope);
  const followIdentityRef = useRef<InvoiceDocumentRef | null>(null);
  const actionScope = useRef(
    initialEnvelope ? invoiceActionScope(null, initialEnvelope) : null,
  );
  const availableToolsRef = useRef<readonly string[] | undefined>(
    initialEnvelope?.availableTools,
  );
  const actionInFlightRef = useRef(false);
  const mutationCommittedRef = useRef(false);
  const rootEventRef = useRef(0);
  /** Counts the invoices accepted on screen, whatever their source. */
  const hydrationRef = useRef(0);
  /** Counts the reads of another invoice, which replace this one on arrival. */
  const followStartsRef = useRef(0);
  /** A canonical reread was asked and nothing has shown it yet. */
  const readbackOwedRef = useRef(false);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /* ── Hydratation ──────────────────────────────────────────────────────── */

  function hydrateData(nextEnvelope: InvoiceDocumentEnvelope) {
    const scope = invoiceActionScope(actionScope.current, nextEnvelope);
    if (scope !== actionScope.current) {
      actionScope.current = scope;
      setActionMessage(null);
      setActionIsError(false);
    }
    envelopeRef.current = nextEnvelope;
    setEnvelope(nextEnvelope);
    readbackOwedRef.current = false;
    releaseMutationHold();
    mutationCommittedRef.current = false;
    setMutationCommitted((current) =>
      nextInvoiceMutationCommitted(current, "canonical-hydrated")
    );
    hydrationRef.current += 1;
    setRootFreshEvent(++rootEventRef.current);
  }

  /** The applied envelope, or `null` when the result holds none. */
  function consumeToolResult(
    result: ToolResultPayload,
    expected?: InvoiceDocumentRef,
  ): InvoiceDocumentEnvelope | null {
    if (!expected) followIdentityRef.current = null;
    if (result.isError) {
      const text = extractToolResultText(result);
      setError(text ?? t("invoice.error.tool_error"));
      setLoading(false);
      return null;
    }
    const text = extractToolResultText(result);
    if (!text && !expected) return null;
    try {
      if (!text) throw new Error("Empty invoice response");
      const parsed = JSON.parse(text) as InvoicePayload;
      const parsedEnvelope = invoiceDocumentEnvelope(parsed);
      if (
        !parsedEnvelope ||
        (expected && !matchesInvoiceDocument(parsed, expected))
      ) {
        throw new Error("Missing explicit document identity");
      }
      const identity = invoiceDocumentRef(
        parsedEnvelope.doctype,
        parsedEnvelope.name,
      );
      followIdentityRef.current =
        identity && matchesInvoiceDocument(parsed, identity) ? identity : null;
      availableToolsRef.current = parsedEnvelope.availableTools;
      // A followed invoice is read again by its own name, whatever it names.
      const applied = expected
        ? {
          ...parsedEnvelope,
          refreshRequest: {
            toolName: SALES_INVOICE_GET,
            arguments: { name: expected.name },
          },
        }
        : parsedEnvelope;
      hydrateData(applied);
      setError(null);
      setLoading(false);
      return applied;
    } catch {
      setError(t("invoice.error.parse_failed"));
      setLoading(false);
      return null;
    }
  }

  /* ── Refresh ──────────────────────────────────────────────────────────── */

  const refresher = useViewerRefresh({
    app,
    acceptedTools: INVOICE_REFRESH_TOOLS,
    availableTools: () => availableToolsRef.current,
    onResult: (result) => consumeToolResult(result),
    documentOf: (parsed) => invoiceDocumentEnvelope(parsed as InvoicePayload),
    onError: setError,
    timeoutMs: TOOL_CALL_TIMEOUT_MS,
    enabled: !fixture,
  });

  /* ── Actions ──────────────────────────────────────────────────────────── */

  function releaseMutationHold() {
    mutationHoldRef.current?.();
    mutationHoldRef.current = null;
  }

  function beginCanonicalReadback() {
    mutationHoldRef.current ??= refresher.hold();
    setRootMutationEvent(++rootEventRef.current);
  }

  /** Resolves `true` when no read made after the write is on screen. */
  async function requestCanonicalRefresh(): Promise<boolean> {
    readbackOwedRef.current = true;
    // Another invoice is on its way. Not missed yet: `resumeOwedReadback` asks
    // again if it does not arrive.
    if (followReadRef.current) {
      releaseMutationHold();
      return false;
    }
    const hydrated = hydrationRef.current;
    const follows = followStartsRef.current;
    // Asked while still held, so the read starts on the release.
    const reread = refresher.afterWrite();
    releaseMutationHold();
    const result = await reread;
    // A follow drops the reread because another invoice replaces this one.
    const replaced = hydrationRef.current > hydrated ||
      followStartsRef.current > follows;
    return invoiceRereadMissed(result, replaced);
  }

  /**
   * A follow ended without another invoice: the reread it dropped or put off is
   * still owed. A write still waiting reads for itself.
   */
  function resumeOwedReadback() {
    if (
      !readbackOwedRef.current || mutationHoldRef.current ||
      followReadRef.current || !mountedRef.current
    ) return;
    void requestCanonicalRefresh().then((rereadMissed) => {
      // A failed read already said why.
      if (rereadMissed && mountedRef.current) {
        setError((current) => current ?? t("invoice.error.refresh_failed"));
      }
    });
  }

  /**
   * The pause of a reread ended with its view: the read is still owed when the
   * same invoice stays on screen (coming back before another one arrived).
   */
  function abandonReadback(document: { doctype: string; name: string }) {
    const current = envelopeRef.current;
    if (
      current?.doctype === document.doctype && current.name === document.name
    ) readbackOwedRef.current = true;
    releaseMutationHold();
    resumeOwedReadback();
  }

  /** Drops the follow read on its way and frees its hold. */
  function cancelFollow() {
    const follow = followReadRef.current;
    if (!follow) return;
    followReadRef.current = null;
    follow.request.abort();
    follow.release();
  }

  async function callAction(
    mutation: InvoiceRootMutation,
    toolName: string,
    args: Record<string, unknown>,
    successMsg: string,
    target: { doctype: string; name: string },
    onDocumentChanged: (event: DocumentChangeEvent) => void,
  ) {
    const scope = actionScope.current;
    if (
      !scope || scope.doctype !== target.doctype ||
      scope.name !== target.name ||
      fixture ||
      actionInFlightRef.current || followReadRef.current ||
      mutationCommittedRef.current ||
      !mountedRef.current ||
      !app.getHostCapabilities()?.serverTools ||
      !hasAvailableTool(availableToolsRef.current, toolName)
    ) return;
    // From the click on, the host may not overwrite this invoice: the read
    // that follows the write decides.
    const write = refresher.beginWrite({
      doctype: target.doctype,
      name: target.name,
    });
    actionInFlightRef.current = true;
    setActionLoading(mutation);
    setActionMessage(null);
    setActionIsError(false);
    const targetIsCurrent = () =>
      mountedRef.current && actionScope.current === scope;
    try {
      let result: ToolResultPayload;
      try {
        result = await app.callServerTool({
          name: toolName,
          arguments: args,
        }, { timeout: TOOL_CALL_TIMEOUT_MS });
      } catch (cause) {
        write.callEnded();
        const decision = interpretHostPurchaseInvoiceSubmit(toolName, args, {
          transportFailure: cause,
        });
        if (decision.applies && decision.reread) {
          if (!targetIsCurrent()) return;
          mutationCommittedRef.current = true;
          setMutationCommitted(true);
          setActionIsError(true);
          setActionMessage(t("document.purchase_invoice.submit.transport"));
          beginCanonicalReadback();
          await new Promise<void>((resolve) =>
            setTimeout(resolve, CANONICAL_READBACK_DELAY_MS)
          );
          if (!targetIsCurrent()) return;
          await requestCanonicalRefresh();
          return;
        }
        throw cause;
      }
      write.callEnded();
      if (!targetIsCurrent()) return;
      if (documentChangedRefusal(result)) {
        // Nothing was sent: no lock, no pending state, no write to read back.
        write.cancel();
        setActionIsError(true);
        setActionMessage(t("document.action.changed"));
        // A poll started before the click would answer with the old version.
        refresher.invalidate();
        void refresher.manual();
        return;
      }
      const decision = interpretHostPurchaseInvoiceSubmit(toolName, args, {
        result,
      });
      if (decision.applies) {
        if (decision.kind === "error") {
          write.cancel();
          const text = extractToolResultText(result);
          setActionIsError(true);
          setActionMessage(text ?? t("invoice.error.action_failed"));
          return;
        }
        if (decision.reread) {
          // Keep the local lock even when the submit outcome is uncertain.
          mutationCommittedRef.current = true;
          setMutationCommitted((current) =>
            nextInvoiceMutationCommitted(current, "mutation-committed")
          );
        }
        if (decision.emitCommittedEvent) {
          onDocumentChanged(invoiceRootDocumentChange(
            target.doctype,
            target.name,
            mutation,
            new Date().toISOString(),
          ));
        }
        if (decision.reread) beginCanonicalReadback();
        setActionIsError(!decision.claimSubmitted);
        setActionMessage(
          decision.claimSubmitted
            ? successMsg
            : t("document.purchase_invoice.submit.unconfirmed"),
        );
        await new Promise<void>((resolve) =>
          setTimeout(resolve, CANONICAL_READBACK_DELAY_MS)
        );
        if (!targetIsCurrent()) return;
        const rereadMissed = await requestCanonicalRefresh();
        if (!targetIsCurrent()) return;
        if (
          rereadMissed && decision.claimSubmitted &&
          mutationCommittedRef.current
        ) {
          setActionIsError(true);
          setActionMessage(t("invoice.error.refresh_failed"));
        }
        return;
      }
      if (result.isError) {
        write.cancel();
        const text = extractToolResultText(result);
        setActionIsError(true);
        setActionMessage(text ?? t("invoice.error.action_failed"));
      } else {
        mutationCommittedRef.current = true;
        setMutationCommitted((current) =>
          nextInvoiceMutationCommitted(current, "mutation-committed")
        );
        onDocumentChanged(invoiceRootDocumentChange(
          target.doctype,
          target.name,
          mutation,
          new Date().toISOString(),
        ));
        beginCanonicalReadback();
        setActionIsError(false);
        setActionMessage(successMsg);
        await new Promise<void>((resolve) =>
          setTimeout(resolve, CANONICAL_READBACK_DELAY_MS)
        );
        if (!targetIsCurrent()) return;
        const rereadMissed = await requestCanonicalRefresh();
        if (!targetIsCurrent()) return;
        if (rereadMissed && mutationCommittedRef.current) {
          setActionIsError(true);
          setActionMessage(t("invoice.error.refresh_failed"));
        }
      }
    } catch {
      // Nothing is read back: nothing is left to hide from the host.
      write.cancel();
      if (targetIsCurrent()) {
        setActionIsError(true);
        setActionMessage(t("invoice.error.action_failed"));
      }
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setActionLoading(null);
        const current = actionScope.current;
        // Reopening the same invoice while a write was pending may have read
        // it before the write completed. Refresh the reopened invoice only.
        if (
          current !== scope && current?.doctype === target.doctype &&
          current.name === target.name
        ) {
          // A follow on its way puts it off: asked again if it shows nothing.
          readbackOwedRef.current = true;
          if (!followReadRef.current) void refresher.afterWrite();
        }
      }
    }
  }

  /**
   * Chemin de secours quand l'hôte ne relaie pas les outils :
   * envoie une phrase au chat — comportement identique à l'original.
   */
  async function navigate(key: string, message: string) {
    if (fixture) return false;
    const scope = actionScope.current;
    setActionLoading(key);
    setActionMessage(null);
    setActionIsError(false);
    const sent = await sendTextMessage(app, message);
    if (!mountedRef.current) return sent;
    if (!sent && actionScope.current === scope) {
      setActionIsError(true);
      setActionMessage(t("invoice.error.action_failed"));
    }
    setActionLoading(null);
    return sent;
  }

  /* ── Effets ───────────────────────────────────────────────────────────── */

  useEffect(() => {
    if (fixture) return;
    app.ontoolresult = (result: ToolResultPayload) => {
      // This view's write on the invoice is pending: ignored, a follow
      // included. Our own read decides.
      if (refresher.ignoresHostResult(result)) return;
      const followed = followReadRef.current !== null;
      if (followed) {
        cancelFollow();
        setFollowing(false);
      }
      const applied = consumeToolResult(result);
      refresher.hostResult(applied, result);
      if (!applied) setInvoiceFocus?.(null);
      // The follow this result replaced may have left this invoice on screen.
      if (followed) resumeOwedReadback();
    };
    app.ontoolinputpartial = () => {
      if (!envelopeRef.current) setLoading(true);
    };
    app.connect().then(() => bindHostContext(app)).catch(() => {
      setInvoiceFocus?.(null);
      setConnectFailed(true);
    });
  }, [fixture]);

  function canReceiveInvoiceFocus() {
    return !fixture && !connectFailed && Boolean(
      followIdentityRef.current &&
        app.getHostCapabilities()?.serverTools &&
        hasExplicitAvailableTool(availableToolsRef.current, SALES_INVOICE_GET),
    );
  }

  function receiveInvoiceFocus(requested: InvoiceDocumentRef): boolean {
    const target = invoiceDocumentRef(requested.doctype, requested.name);
    const current = followIdentityRef.current;
    if (!target || !current || !canReceiveInvoiceFocus()) return false;
    const previous = followReadRef.current;
    if (previous?.name === target.name) return true;
    cancelFollow();
    if (current.name === target.name) {
      if (previous) setFollowing(false);
      confirm.dismiss();
      setFocusRevision((revision) => revision + 1);
      if (previous) resumeOwedReadback();
      return true;
    }

    const request = new AbortController();
    // Drop the read on its way before holding: nothing is left queued behind it.
    refresher.invalidate();
    const release = refresher.hold();
    followReadRef.current = { name: target.name, request, release };
    followStartsRef.current += 1;
    confirm.dismiss();
    setActionMessage(null);
    setActionIsError(false);
    setFollowing(true);
    void (async () => {
      try {
        const result = await app.callServerTool(
          { name: SALES_INVOICE_GET, arguments: { name: target.name } },
          { timeout: TOOL_CALL_TIMEOUT_MS, signal: request.signal },
        );
        if (!request.signal.aborted) {
          // A failed follow keeps the invoice on screen and its target.
          const applied = consumeToolResult(result, target);
          if (applied) refresher.hostResult(applied, result);
        }
      } catch (cause) {
        if (!request.signal.aborted) {
          setError(normalizeUiRefreshFailureMessage(cause));
        }
      } finally {
        if (!request.signal.aborted) {
          followReadRef.current = null;
          release();
          setFollowing(false);
          // Nothing is owed once the other invoice arrived.
          resumeOwedReadback();
        }
      }
    })();
    return true;
  }

  useLayoutEffect(() => {
    if (canReceiveInvoiceFocus()) {
      setInvoiceFocus?.(receiveInvoiceFocus, followIdentityRef.current);
    } else if (fixture || connectFailed || !loading) setInvoiceFocus?.(null);
  });

  useLayoutEffect(() => {
    if (!setInvoiceFocus) return;
    return () => {
      setInvoiceFocus(null);
      cancelFollow();
    };
  }, [setInvoiceFocus]);

  /* ── Early returns ────────────────────────────────────────────────────── */

  if (loading || !envelope) {
    const connectError = connectFailed && !envelope;
    return (
      <ViewerShell containerRef={loadingRef}>
        <StateMessage tone={connectError ? "bad" : "neutral"}>
          {connectError
            ? t("common.error.connect_failed")
            : loading
            ? t("invoice.loading")
            : t("invoice.no_data")}
        </StateMessage>
        <ConfirmSheet confirm={confirm} />
      </ViewerShell>
    );
  }

  /* ── Rendu ────────────────────────────────────────────────────────────── */

  const data = envelope.document;

  return (
    <InvoiceContextBoundary
      data={data}
      envelope={envelope}
      mutationCommitted={mutationCommitted}
      error={error}
      refreshing={refresher.refreshing || following}
      fixture={fixture}
      confirm={confirm}
      actionLoading={actionLoading}
      actionMessage={actionMessage}
      actionIsError={actionIsError}
      rootFreshEvent={rootFreshEvent}
      rootMutationEvent={rootMutationEvent}
      focusRevision={focusRevision}
      callAction={callAction}
      onBeginCanonicalReadback={beginCanonicalReadback}
      onCanonicalRefresh={requestCanonicalRefresh}
      onReleaseMutationHold={releaseMutationHold}
      onReadbackAbandoned={abandonReadback}
      onNavigate={navigate}
      setError={setError}
    />
  );
}

/* ══════════════════════════════════════════════════════════════════════════════
   InvoiceContent — rendu, pile de navigation, boutons
   Reçoit `data` toujours défini → useNavStack initialisé avec le bon titre.
   La boundary conserve la file du contexte ; sa fille keyée réinitialise la
   pile et les gestes à chaque nouvelle pièce.
══════════════════════════════════════════════════════════════════════════════ */

type InvoiceContextBoundaryProps = Omit<
  InvoiceContentProps,
  "rootKey" | "activeContext"
>;

function InvoiceContextBoundary(props: InvoiceContextBoundaryProps) {
  const app = useViewerApp(standaloneApp);
  const rootKey = viewerRootKey("invoice", undefined, {
    doctype: props.data.doctype,
    name: props.data.name,
  });
  const activeContext = useActiveContext(app, rootKey);
  return (
    <InvoiceContent
      {...props}
      key={JSON.stringify([
        props.data.doctype,
        props.data.name,
        props.focusRevision,
      ])}
      rootKey={rootKey}
      activeContext={activeContext}
    />
  );
}

function InvoiceContent({
  data,
  envelope,
  rootKey,
  activeContext,
  mutationCommitted,
  error,
  refreshing,
  fixture,
  confirm,
  actionLoading,
  actionMessage,
  actionIsError,
  rootFreshEvent,
  rootMutationEvent,
  callAction,
  onBeginCanonicalReadback,
  onCanonicalRefresh,
  onReleaseMutationHold,
  onReadbackAbandoned,
  onNavigate,
  setError,
}: InvoiceContentProps) {
  const app = useViewerApp(standaloneApp);
  /* ── Hooks d'UI (inconditionnels) ────────────────────────────────────── */

  const { ref, width, layout } = useViewerLayout<HTMLDivElement>();
  const t = useT();

  // Pile de navigation : titre racine = nom de la pièce.
  const viewerNav = useViewerNav(app, {
    title: data.name,
    kind: "root",
    origin: "record",
    key: rootKey,
  }, { fixture });
  const nav = viewerNav.nav;

  const rootLevelId = nav.stack.levels[0].id;
  useLayoutEffect(() => {
    if (rootFreshEvent > rootMutationEvent) nav.clearStale(rootLevelId);
  }, [rootFreshEvent, rootMutationEvent, rootLevelId]);

  // useDoclist doit être appelé inconditionnellement avant tout return.
  const { list } = viewerNav;

  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [canonicalRefreshPending, setCanonicalRefreshPending] = useState(false);
  const delayedRefreshRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const delayedRefreshGenerationRef = useRef(0);
  const contentMountedRef = useRef(true);
  useLayoutEffect(() => {
    contentMountedRef.current = true;
    return () => {
      contentMountedRef.current = false;
    };
  }, []);

  useEffect(() => () => {
    delayedRefreshGenerationRef.current += 1;
    if (delayedRefreshRef.current !== null) {
      clearTimeout(delayedRefreshRef.current);
      delayedRefreshRef.current = null;
      // The delayed reread will not run: its block must not outlive it, and
      // the read it owed is asked again if this invoice stays on screen.
      onReadbackAbandoned({ doctype: data.doctype, name: data.name });
    }
  }, []);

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
  const availableTools = envelope.availableTools;
  const hints = envelope.sendMessageHints
    ? [...envelope.sendMessageHints]
    : null;
  const baseDocumentCapabilities = documentCapabilities(
    hostCapabilities,
    availableTools,
    envelope.refreshRequest,
  );
  const attachmentCapabilities = {
    ...baseDocumentCapabilities,
    canUploadAttachment: baseDocumentCapabilities.canUploadAttachment &&
      actionLoading === null && !mutationCommitted &&
      !canonicalRefreshPending,
  };

  function scheduleCanonicalRefresh(invalidate = true) {
    if (!contentMountedRef.current) {
      // The level's write took the block before this view went away.
      if (!invalidate) onReleaseMutationHold();
      return;
    }
    if (invalidate) onBeginCanonicalReadback();
    setCanonicalRefreshPending(true);
    const generation = ++delayedRefreshGenerationRef.current;
    if (delayedRefreshRef.current !== null) {
      clearTimeout(delayedRefreshRef.current);
    }
    delayedRefreshRef.current = globalThis.setTimeout(() => {
      delayedRefreshRef.current = null;
      if (!contentMountedRef.current) return;
      const finish = () => {
        if (!contentMountedRef.current) return false;
        if (delayedRefreshGenerationRef.current !== generation) return false;
        setCanonicalRefreshPending(false);
        return true;
      };
      void onCanonicalRefresh().then((rereadMissed) => {
        if (finish() && rereadMissed) {
          setError(t("invoice.error.refresh_failed"));
        }
      });
    }, CANONICAL_READBACK_DELAY_MS);
  }

  const attachments = useAttachments({
    app,
    envelope,
    capabilities: attachmentCapabilities,
    fixtureFiles: fixture ? INVOICE_ATTACHMENT_FIXTURES : undefined,
    onDocumentChanged: (event) => {
      nav.reportDocumentChange(event);
      scheduleCanonicalRefresh();
    },
  });
  const attachmentMutationBusy = attachments.state.upload !== "idle" &&
    attachments.state.upload !== "error";

  /* ── Valeurs dérivées ─────────────────────────────────────────────────── */

  const ccy = data.currency ?? "EUR";
  const doctype = data.doctype;
  const partyName = data.customer_name ?? data.customer ?? data.supplier_name ??
    data.supplier ?? data.party_name ?? "—";
  const outstanding = data.outstanding_amount ?? 0;
  const isPaid = outstanding <= 0;
  const items = data.items ?? [];
  const netTotal = data.net_total ?? items.reduce((s, i) => s + i.amount, 0);
  const taxes = data.total_taxes_and_charges ??
    ((data.grand_total ?? 0) - netTotal);
  const isDraft = data.status === "Draft" || data.docstatus === 0;
  const isSubmitted = data.docstatus === 1;
  const piGross = purchaseInvoiceGrossTotal(doctype, data);
  const submitAmount = purchaseInvoiceConfirmAmount(doctype, data);
  const roundingPanelId = `invoice-rounding-note-${
    data.name.replace(/[^A-Za-z0-9_-]/g, "-")
  }`;
  const invoiceTotalValue = (amountClass: string) => (
    <div class="flex min-w-0 items-center justify-end gap-1">
      <span class={amountClass}>
        {piGross
          ? formatPurchaseInvoiceAmount(piGross.amount, piGross.currency)
          : formatCurrency(data.grand_total, ccy)}
      </span>
      {piGross?.showNote && (
        <PurchaseInvoiceRoundingNote
          calculatedTotal={piGross.calculatedTotal}
          roundingAdjustment={piGross.roundingAdjustment}
          invoiceTotal={piGross.amount}
          currency={piGross.currency}
          isDraft={isDraft}
          panelId={roundingPanelId}
        />
      )}
    </div>
  );
  const hasServerTools = Boolean(hostCapabilities?.serverTools);
  const canInspectItem = hasServerTools && (
    hasAvailableTool(availableTools, "erpnext_item_get") ||
    hasAvailableTool(availableTools, "erpnext_stock_balance")
  );
  const messagesEnabled = !fixture &&
    canSendTextMessage(app.getHostCapabilities());
  const canExpand = canInspectItem || messagesEnabled || fixture;
  const rows: LineRow[] = items.map((item, idx) => ({ ...item, idx }));
  const contextDocumentModel = documentModelOf(envelope);
  const itemContextTable = contextDocumentModel.childTables.find((table) =>
    table.key === "items"
  );
  const contextView = `${doctype} · ${data.name}`;
  const contextDocumentItem = documentContextItem(
    contextDocumentModel,
    contextView,
  );
  const rootContextTarget: ContextInteractionTarget | undefined =
    nav.isRoot && context.supported
      ? {
        label: contextDocumentItem.label,
        selected: context.isSelected(contextDocumentItem),
        onActivate: async () => {
          await context.toggle(contextDocumentItem);
        },
      }
      : undefined;
  const contextCandidates = [
    contextDocumentItem,
    ...(itemContextTable
      ? itemContextTable.rows.flatMap((row, rowIndex) => {
        const item = childRowContextItem(
          envelope,
          itemContextTable,
          row,
          rowIndex,
        );
        return item ? [item] : [];
      })
      : []),
  ];
  const reconcileInvoiceDocument = context.supported
    ? context.reconcileDocument
    : undefined;
  useEffect(() => {
    if (!reconcileInvoiceDocument) return;
    void reconcileInvoiceDocument(contextDocumentItem.id, contextCandidates);
  }, [contextView, envelope, reconcileInvoiceDocument]);
  const lineDetailId = (rowIndex: number) => `invoice-line-${rowIndex}-detail`;
  function linePresentation(row: LineRow, rowIndex: number) {
    const contextRow = itemContextTable?.rows[rowIndex];
    const item = context.supported && itemContextTable && contextRow
      ? childRowContextItem(envelope, itemContextTable, contextRow, rowIndex)
      : null;
    const label = item?.label ?? row.item_code;
    const isExpanded = canExpand && expandedIdx === row.idx;
    const toggle = () => setExpandedIdx(isExpanded ? null : row.idx);
    const detail: ContextInteractionTarget | undefined = canExpand
      ? {
        label: t(
          isExpanded ? "interaction.detail.close" : "interaction.detail.open",
          { label },
        ),
        expanded: isExpanded,
        controls: lineDetailId(rowIndex),
        clickAction: "detail",
        onActivate: toggle,
      }
      : undefined;
    const pin: ContextInteractionTarget | undefined = item
      ? {
        label: item.label,
        selected: context.isSelected(item),
        onActivate: () => void context.toggle(item),
      }
      : undefined;
    return {
      visualId: item?.id ?? lineDetailId(rowIndex),
      detail,
      pin,
      item,
      isExpanded,
    };
  }
  const linePresentations = rows.map(linePresentation);
  const linesById = new Map(
    linePresentations.map((line) => [line.visualId, line]),
  );
  const lineItemsRef = useVisualItemGestures({
    selectionMode: context.selectionMode,
    onExitSelectionMode: context.exitSelectionMode,
    onActivate: (id) => linesById.get(id)?.detail?.onActivate(),
    onToggle: (id) => linesById.get(id)?.pin?.onActivate(),
    onAdd: (ids) => {
      const items = ids.flatMap((id) => {
        const item = linesById.get(id)?.item;
        return item ? [item] : [];
      });
      if (items.length) void context.activateMany(items);
    },
  });
  const rootItemRef = useVisualItemGestures({
    selectionMode: context.selectionMode,
    onExitSelectionMode: context.exitSelectionMode,
    onToggle: () => rootContextTarget?.onActivate(),
  });
  const rootItemProps = visualRowProps(
    contextDocumentItem.id,
    undefined,
    rootContextTarget?.selected,
    false,
    context.selectionMode,
  );
  const rootContextToggle = rootContextTarget
    ? (
      <ContextToggleButton
        compact
        label={rootContextTarget.label}
        pinned={Boolean(rootContextTarget.selected)}
        onToggle={() => rootContextTarget.onActivate()}
      />
    )
    : null;

  const previewTitle = fixture ? t("invoice.preview.title") : undefined;
  const isWide = layout === "wide";
  const isMobile = layout === "mobile";
  const rootStale = nav.stack.levels[0].stale;
  const rootStaleIndicator = nav.isRoot && rootStale
    ? (
      <span
        role="status"
        aria-label={t("nav.stale_values", { at: rootStale.at })}
        title={t("nav.stale_title")}
        class="inline-flex items-center gap-1.5 font-mono text-nano text-warn"
      >
        <span aria-hidden="true" class="size-[5px] rounded-full bg-warn" />
        {!isMobile && <span>{t("nav.stale_values", { at: rootStale.at })}
        </span>}
      </span>
    )
    : null;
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
      compact={!isWide}
      popoverAlign={isWide ? "start" : "end"}
    />
  );

  const showAttachments = fixture ||
    baseDocumentCapabilities.canListAttachments;
  const showAttachmentSidebar = showAttachments && isWide &&
    width !== null && width >= ATTACHMENT_SIDEBAR_MIN_WIDTH;
  const attachmentSection = showAttachments
    ? (
      <AttachmentsSection
        controller={attachments}
        capabilities={attachmentCapabilities}
        layout={layout}
        context={{
          canShareResource: (resource) =>
            canShareActiveContextResource(hostCapabilities, resource),
          activate: activeContext.activate,
          isSelected: activeContext.isSelected,
        }}
      />
    )
    : null;

  /* ── Sauts de navigation ─────────────────────────────────────────────── */

  const { jumpsEnabled } = viewerNav;
  const party = data.customer ?? data.supplier ?? data.party_name ?? "";
  const jumpSubtitle = t("nav.linked_to", { id: data.name });
  const rootNavigationActions = invoiceRootNavigationActions(
    hints,
    { id: data.name, doctype, party },
    jumpSubtitle,
    availableTools,
    jumpsEnabled,
  );
  const mutations = invoiceMutationActions(
    doctype,
    data.name,
    hasServerTools ? availableTools : [],
    mutationCommitted,
  );
  const lifecycle = lifecycleVisibility({
    docstatus: data.docstatus,
    status: data.status,
    canSubmit: Boolean(mutations.submit) && !canonicalRefreshPending &&
      !attachmentMutationBusy,
    canCancel: Boolean(mutations.cancel) && !canonicalRefreshPending &&
      !attachmentMutationBusy,
  });
  const confirmSnapshot = lifecycleConfirmSnapshot(doctype, data.name, data);
  useLayoutEffect(() => {
    if (lifecycleConfirmIsStale(confirm.pending, lifecycle, confirmSnapshot)) {
      confirm.dismiss();
    }
  }, [confirm.pending, lifecycle.submit, lifecycle.cancel, confirmSnapshot]);

  /** Envoie une question au chat (chemin de secours sans outils). */
  const { ask } = viewerNav;

  /* ── Messages erreur / action ─────────────────────────────────────────── */

  const messages = (
    <>
      {error && (
        <div class="px-4 pt-3">
          <StateMessage tone="bad">{error}</StateMessage>
        </div>
      )}
      {!error && actionMessage && (
        <div class="px-4 pt-3">
          <StateMessage tone={actionIsError ? "bad" : "neutral"}>
            {actionMessage}
          </StateMessage>
        </div>
      )}
    </>
  );

  /* ── Boutons d'action ─────────────────────────────────────────────────── */

  function navigationButton(action: InvoiceRootNavigationAction) {
    if (
      !canOfferNavigation(
        action.jump,
        messagesEnabled && action.message !== null,
        fixture,
      )
    ) return null;
    const actionKey = `nav_${action.key}`;
    return (
      <Button
        key={action.key}
        variant={action.key === "payments" ? "accent" : "secondary"}
        class={isMobile
          ? "min-h-[44px] w-full rounded-touch text-body"
          : "text-cell"}
        disabled={fixture || actionLoading === actionKey}
        title={fixture
          ? previewTitle
          : t("invoice.btn.related.title", { label: action.label })}
        onClick={() => {
          if (action.jump) {
            void nav.jump(action.jump);
          } else if (action.message) {
            void onNavigate(actionKey, action.message);
          }
        }}
      >
        {action.jump && <DisclosureChevron expanded={false} />}
        {actionLoading === actionKey ? "…" : action.label}
      </Button>
    );
  }

  const rootNavigationButtons = rootNavigationActions.map(navigationButton);

  const btnSubmit = isDraft && (mutations.submit || fixture) && (
    <Button
      variant="accent"
      class={isMobile ? "min-h-[44px] rounded-touch text-body" : "text-cell"}
      disabled={fixture || actionLoading === "submit" ||
        canonicalRefreshPending ||
        attachmentMutationBusy}
      title={fixture ? previewTitle : t("invoice.btn.submit.title")}
      onClick={() => {
        // The version the user is looking at as the sheet opens.
        const seen = documentModifiedOf(data);
        confirm.request({
          subject: lifecycleConfirmSubject(doctype, data.name),
          key: "submit",
          documentSnapshot: confirmSnapshot,
          tone: "accent",
          title: t("invoice.confirm.submit"),
          titleKey: "invoice.confirm.submit",
          detail: submitAmount
            ? t("invoice.confirm.submit.detail_with_amount", {
              amount: submitAmount,
            })
            : t("invoice.confirm.submit.detail"),
          detailKey: submitAmount
            ? "invoice.confirm.submit.detail_with_amount"
            : "invoice.confirm.submit.detail",
          actionLabel: submitAmount
            ? t("invoice.confirm.submit.action_with_amount", {
              amount: submitAmount,
            })
            : t("invoice.confirm.submit.action"),
          actionLabelKey: submitAmount
            ? "invoice.confirm.submit.action_with_amount"
            : "invoice.confirm.submit.action",
          params: submitAmount ? { amount: submitAmount } : undefined,
          onConfirm: () => {
            if (!mutations.submit) return;
            void callAction(
              "submit",
              mutations.submit.toolName,
              withExpectedModified(mutations.submit.args, seen),
              t("invoice.action.submitted"),
              { doctype, name: data.name },
              nav.reportDocumentChange,
            );
          },
        });
      }}
    >
      {actionLoading === "submit" ? "…" : t("invoice.btn.submit.label")}
    </Button>
  );

  const btnCancel = isSubmitted && (mutations.cancel || fixture) && (
    <Button
      variant="danger"
      class={cx(
        "border-bad/30",
        isMobile
          ? "w-full min-h-[44px] rounded-touch text-body"
          : "ml-auto text-cell",
      )}
      disabled={fixture || actionLoading === "cancel" ||
        canonicalRefreshPending ||
        attachmentMutationBusy}
      title={fixture ? previewTitle : t("invoice.btn.cancel.title")}
      onClick={() => {
        // The version the user is looking at as the sheet opens.
        const seen = documentModifiedOf(data);
        confirm.request({
          subject: lifecycleConfirmSubject(doctype, data.name),
          key: "cancel",
          documentSnapshot: confirmSnapshot,
          title: t("invoice.confirm.cancel"),
          titleKey: "invoice.confirm.cancel",
          detail: t("invoice.confirm.cancel.detail"),
          detailKey: "invoice.confirm.cancel.detail",
          actionLabel: t("invoice.confirm.cancel.action"),
          actionLabelKey: "invoice.confirm.cancel.action",
          onConfirm: () => {
            if (!mutations.cancel) return;
            void callAction(
              "cancel",
              mutations.cancel.toolName,
              withExpectedModified(mutations.cancel.args, seen),
              t("invoice.action.cancelled"),
              { doctype, name: data.name },
              nav.reportDocumentChange,
            );
          },
        });
      }}
    >
      {actionLoading === "cancel" ? "…" : t("invoice.btn.cancel.label")}
    </Button>
  );
  const hasActionButtons = Boolean(
    rootNavigationButtons.some((button) => button !== null) || btnSubmit ||
      btnCancel,
  );

  /* ── Totaux ───────────────────────────────────────────────────────────── */

  const totalsPanel = (
    <div class="flex flex-col gap-1.5 bg-sunken border-l border-line px-4 py-3.5">
      <div class="flex items-baseline justify-between">
        <span class="font-mono text-meta text-ink-faint">
          {t("invoice.totals.subtotal")}
        </span>
        <span class="font-mono text-body tabular-nums text-ink-2">
          {formatNumber(netTotal)}
        </span>
      </div>
      <div class="flex items-baseline justify-between">
        <span class="font-mono text-meta text-ink-faint">
          {t("invoice.totals.taxes")}
        </span>
        <span class="font-mono text-body tabular-nums text-ink-faint">
          {taxes !== 0 ? formatNumber(taxes) : "—"}
        </span>
      </div>
      <div class="flex items-center justify-between border-t border-line-soft pt-2">
        <span class="font-mono text-meta uppercase tracking-chip text-ink-muted">
          {piGross
            ? t("document.purchase_invoice.total")
            : t("invoice.totals.grand_total")}
        </span>
        {invoiceTotalValue(
          "font-display font-semibold tabular-nums text-ink text-[19px]",
        )}
      </div>
    </div>
  );

  /* ══════════════════════════════════════════════════════════════
     MISE EN PAGE LARGE
  ══════════════════════════════════════════════════════════════ */

  if (isWide) {
    return (
      <ViewerShell containerRef={ref}>
        {/* Header 2 colonnes — toujours visible */}
        <div
          ref={rootItemRef}
          class="flex min-w-0 flex-col border-b border-line p-4"
        >
          <div
            class="grid gap-5"
            style={{ gridTemplateColumns: "1fr auto" }}
          >
            <div
              {...rootItemProps}
              class={cx(
                "flex min-w-0 flex-col gap-1.5 focus-visible:outline-2 focus-visible:outline-accent",
                CONTEXT_ROW_OUTLINE,
              )}
            >
              <span class="font-mono text-micro uppercase tracking-eyebrow text-ink-faint">
                {doctype}
              </span>
              <h2
                class="m-0 font-display font-semibold text-doc text-ink"
                style={{ letterSpacing: "-0.015em" }}
              >
                {nav.isRoot ? data.name : nav.current.title}
              </h2>
              <div class="flex items-center gap-2">
                {nav.isRoot && <StatusBadge status={data.status} />}
                {refreshing && (
                  <span class="font-mono text-nano text-ink-faint">
                    {t("common.refreshing")}
                  </span>
                )}
                {rootStaleIndicator}
                {nav.isRoot && (
                  <span class="text-data text-ink-muted">
                    {partyName}
                    {data.company ? ` · ${data.company}` : ""}
                  </span>
                )}
              </div>
            </div>

            {nav.isRoot && (
              <div class="flex flex-col items-end gap-1 border-l border-line pl-6">
                <div class="flex items-center gap-2">
                  {rootContextToggle}
                  <span class="font-mono text-micro uppercase tracking-label text-ink-faint">
                    {t("invoice.header.outstanding")}
                  </span>
                </div>
                <span
                  class={cx(
                    "font-display font-semibold tabular-nums leading-[1.05]",
                    isPaid ? "text-ok" : "text-bad",
                  )}
                  style={{ fontSize: "30px" }}
                >
                  {formatCurrency(outstanding, ccy)}
                </span>
                {data.due_date && (
                  <span class="font-mono text-meta text-ink-muted">
                    {t("invoice.header.due", { date: data.due_date })}
                  </span>
                )}
              </div>
            )}
          </div>

          <ContextChipRow reserve={context.supported}>
            {activeContextChip}
          </ContextChipRow>
        </div>

        {/* PathBar — invisible au niveau 1 (crumbs.showBar = false) */}
        <PathBar
          layout={layout}
          stack={nav.stack}
          onBack={nav.pop}
          onJump={nav.popTo}
          loading={nav.current.loading}
        />

        {/* Corps du niveau courant ; les enfants = contenu racine niveau 1 */}
        <LevelBody
          level={nav.current}
          app={app}
          list={list}
          layout={layout as ViewerLayout}
          fixture={fixture}
          onJump={jumpsEnabled ? nav.jump : undefined}
          onAsk={ask}
          onError={setError}
          onMutated={nav.markStale}
          onDocumentChanged={nav.reportDocumentChange}
          onMutationInvalidate={onBeginCanonicalReadback}
          onMutationRefresh={() => scheduleCanonicalRefresh(false)}
          onRefresh={() => void nav.refreshLevel()}
          context={context}
          contextView={contextView}
        >
          {/* ── Contenu racine (niveau 1 seulement) ── */}
          {messages}

          <div
            ref={lineItemsRef}
            data-visual-selection-surface={context.supported && itemContextTable
              ? ""
              : undefined}
            class={showAttachmentSidebar
              ? "grid min-w-0 touch-pan-y"
              : "min-w-0 touch-pan-y"}
            style={showAttachmentSidebar
              ? { gridTemplateColumns: "minmax(0, 1fr) 268px" }
              : undefined}
          >
            <div class="min-w-0">
              {/* En-tête de tableau */}
              <div class="flex border-b border-line bg-sunken">
                <div
                  class="grid min-w-0 flex-1"
                  style={{
                    gridTemplateColumns: "2.6fr 0.5fr 0.9fr 1fr",
                    padding: "8px 16px",
                  }}
                >
                  <span class="font-mono text-micro uppercase tracking-label text-ink-faint">
                    {t("invoice.table.col.item")}
                  </span>
                  <span class="font-mono text-micro uppercase tracking-label text-ink-faint text-right">
                    {t("invoice.table.col.qty")}
                  </span>
                  <span class="font-mono text-micro uppercase tracking-label text-ink-faint text-right">
                    {t("invoice.table.col.rate")}
                  </span>
                  <span class="font-mono text-micro uppercase tracking-label text-ink-faint text-right">
                    {t("invoice.table.col.amount")}
                  </span>
                </div>
              </div>

              {/* Lignes article */}
              {rows.map((row, rowIndex) => {
                const { visualId, detail, pin, isExpanded } =
                  linePresentations[rowIndex];
                return (
                  <div
                    key={`${row.idx}-${row.item_code}`}
                    data-mcp-view-context-row={pin?.selected
                      ? "selected"
                      : "idle"}
                    data-mcp-view-context-row-break={isExpanded
                      ? ""
                      : undefined}
                  >
                    <div
                      class={cx(
                        "flex min-w-0 items-stretch border-b border-line-soft transition-colors",
                        isExpanded ? "bg-row-selected" : "hover:bg-row-hover",
                      )}
                      style={{
                        borderLeft: `2px solid ${
                          isExpanded ? "var(--color-accent)" : "transparent"
                        }`,
                      }}
                    >
                      <div
                        class={cx(
                          "grid min-w-0 flex-1 items-center focus-visible:outline-2 focus-visible:outline-accent",
                          (detail || pin) && "cursor-pointer",
                        )}
                        style={{
                          gridTemplateColumns: "2.6fr 0.5fr 0.9fr 1fr",
                          padding: "10px 16px",
                        }}
                        data-mcp-view-context-row-outline
                        {...visualRowProps(
                          visualId,
                          detail,
                          pin?.selected,
                          pin?.selected !== undefined,
                          context.selectionMode,
                        )}
                      >
                        <div class="flex flex-col gap-0.5">
                          <span class="text-body text-ink">
                            {detail && (
                              <DisclosureChevron expanded={isExpanded} />
                            )} {row.item_name ?? row.item_code}
                          </span>
                          <span class="font-mono text-chip text-ink-faint">
                            {row.item_code}
                          </span>
                        </div>
                        <span class="font-mono text-cell tabular-nums text-ink-2 text-right">
                          {formatNumber(row.qty)}
                        </span>
                        <span class="font-mono text-cell tabular-nums text-ink-muted text-right">
                          {formatNumber(row.rate)}
                        </span>
                        <span class="font-mono text-cell font-medium tabular-nums text-ink text-right">
                          {formatNumber(row.amount)}
                        </span>
                      </div>
                    </div>

                    {isExpanded && (
                      <div id={lineDetailId(rowIndex)}>
                        <ItemDetailPanel
                          app={app}
                          itemCode={row.item_code}
                          fixture={fixture}
                          availableTools={availableTools}
                          hints={hints ?? undefined}
                          onJump={jumpsEnabled ? nav.jump : undefined}
                          onClose={() => setExpandedIdx(null)}
                          lineIndex={row.idx}
                          lineCount={rows.length}
                          lineQty={row.qty}
                        />
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Footer : boutons gauche | totaux droite */}
              <div
                class="grid border-t border-line"
                style={{ gridTemplateColumns: "1fr 300px" }}
              >
                <div class="flex flex-wrap items-center gap-2 px-4 py-3.5">
                  {btnSubmit}
                  {rootNavigationButtons}
                  {btnCancel}
                </div>
                {totalsPanel}
              </div>
              {!showAttachmentSidebar && attachmentSection && (
                <div class="border-t border-line">{attachmentSection}</div>
              )}
            </div>
            {showAttachmentSidebar && (
              <aside class="min-w-0 border-l border-line bg-sunken/35">
                {attachmentSection}
              </aside>
            )}
          </div>
        </LevelBody>

        {/* Pied de marque — toujours visible */}
        <div class="flex justify-end border-t border-line px-4 py-[9px]">
          <CasysCredit />
        </div>
        <ConfirmSheet confirm={confirm} />
      </ViewerShell>
    );
  }

  /* ══════════════════════════════════════════════════════════════
     MISE EN PAGE ÉTROITE — mobile et panel
  ══════════════════════════════════════════════════════════════ */

  return (
    <ViewerShell containerRef={ref}>
      {/* Header flex-col — toujours visible */}
      <div
        ref={rootItemRef}
        class="flex flex-col gap-[10px] border-b border-line px-3 py-[13px]"
      >
        <div class="flex flex-col gap-[3px]">
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono text-nano uppercase tracking-eyebrow text-ink-faint">
              {doctype}
            </span>
            {rootContextToggle}
          </div>
          <div
            {...rootItemProps}
            class={cx(
              "focus-visible:outline-2 focus-visible:outline-accent",
              CONTEXT_ROW_OUTLINE,
            )}
          >
            <h3 class="m-0 font-display font-semibold text-title text-ink tracking-title">
              {nav.isRoot ? data.name : nav.current.title}
            </h3>
          </div>
          {nav.isRoot && (
            <span class="text-data text-ink-muted">{partyName}</span>
          )}
        </div>

        {nav.isRoot && (
          <div class="flex items-end justify-between gap-3 border-t border-line-soft pt-[10px]">
            <div class="flex flex-col gap-0.5">
              <span class="font-mono text-nano uppercase tracking-label text-ink-faint">
                {t("invoice.header.outstanding")}
              </span>
              <span
                class={cx(
                  "font-display font-semibold text-amount tabular-nums leading-[1.05]",
                  isPaid ? "text-ok" : "text-bad",
                )}
              >
                {formatCurrency(outstanding, ccy)}
              </span>
            </div>
            <div class="flex flex-col items-end gap-[5px]">
              <StatusBadge status={data.status} />
              {rootStaleIndicator}
              {data.due_date && (
                <span class="font-mono text-chip text-ink-muted">
                  {t("invoice.header.due", { date: data.due_date.slice(5) })}
                </span>
              )}
            </div>
          </div>
        )}
        <ContextChipRow reserve={context.supported}>
          {activeContextChip}
        </ContextChipRow>
      </div>

      {/* PathBar — invisible au niveau 1 */}
      <PathBar
        layout={layout}
        stack={nav.stack}
        onBack={nav.pop}
        onJump={nav.popTo}
        loading={nav.current.loading}
      />

      {/* Corps du niveau courant */}
      <LevelBody
        level={nav.current}
        app={app}
        list={list}
        layout={layout as ViewerLayout}
        fixture={fixture}
        onJump={jumpsEnabled ? nav.jump : undefined}
        onAsk={ask}
        onError={setError}
        onMutated={nav.markStale}
        onDocumentChanged={nav.reportDocumentChange}
        onMutationInvalidate={onBeginCanonicalReadback}
        onMutationRefresh={() => scheduleCanonicalRefresh(false)}
        onRefresh={() => void nav.refreshLevel()}
        context={context}
        contextView={contextView}
      >
        {/* ── Contenu racine (niveau 1 seulement) ── */}
        {messages}

        {/* Section lignes — cartes */}
        <div
          ref={lineItemsRef}
          data-visual-selection-surface={context.supported && itemContextTable
            ? ""
            : undefined}
          class="flex touch-pan-y flex-col gap-[7px] border-b border-line px-3 py-[11px]"
        >
          <span class="font-mono text-nano uppercase tracking-label text-ink-faint">
            {t("invoice.lines.count", {
              n: rows.length,
              s: rows.length > 1 ? "s" : "",
            })}
          </span>
          {rows.map((row, rowIndex) => {
            const { visualId, detail, pin, isExpanded } =
              linePresentations[rowIndex];
            return (
              <div key={`${row.idx}-${row.item_code}`}>
                <div
                  class={cx(
                    "flex min-h-11 items-stretch rounded-chip border border-line transition-colors",
                    isExpanded ? "bg-row-selected" : "bg-row-hover",
                  )}
                  style={{
                    borderLeft: `2px solid ${
                      isExpanded ? "var(--color-accent)" : "transparent"
                    }`,
                  }}
                >
                  <div
                    class={cx(
                      "flex min-w-0 flex-1 flex-col gap-[5px] px-[11px] py-[10px] focus-visible:outline-2 focus-visible:outline-accent",
                      CONTEXT_ROW_OUTLINE,
                      (detail || pin) && "cursor-pointer",
                    )}
                    {...visualRowProps(
                      visualId,
                      detail,
                      pin?.selected,
                      pin?.selected !== undefined,
                      context.selectionMode,
                    )}
                  >
                    <span
                      class={cx(
                        "text-cell",
                        isExpanded ? "text-ink" : "text-ink-2",
                      )}
                    >
                      {detail && <DisclosureChevron expanded={isExpanded} />}
                      {" "}
                      {row.item_name ?? row.item_code}
                    </span>
                    <div class="flex items-baseline justify-between gap-[10px]">
                      <span class="font-mono text-chip text-ink-faint">
                        {formatNumber(row.qty)} × {formatNumber(row.rate)}
                      </span>
                      <span
                        class={cx(
                          "font-mono text-cell tabular-nums text-ink",
                          isExpanded ? "font-medium" : "",
                        )}
                      >
                        {formatNumber(row.amount)}
                      </span>
                    </div>
                  </div>
                </div>
                {isExpanded && (
                  <div id={lineDetailId(rowIndex)}>
                    <ItemDetailPanel
                      app={app}
                      itemCode={row.item_code}
                      fixture={fixture}
                      availableTools={availableTools}
                      hints={hints ?? undefined}
                      onJump={jumpsEnabled ? nav.jump : undefined}
                      onClose={() => setExpandedIdx(null)}
                      lineIndex={row.idx}
                      lineCount={rows.length}
                      lineQty={row.qty}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Bande grand total */}
        <div class="flex items-center justify-between border-b border-line bg-sunken px-3 py-[11px]">
          <span class="font-mono text-micro uppercase tracking-chip text-ink-muted">
            {piGross
              ? t("document.purchase_invoice.total")
              : t("invoice.totals.grand_total")}
          </span>
          {invoiceTotalValue(
            "font-display text-title font-semibold tabular-nums text-ink",
          )}
        </div>

        {attachmentSection && (
          <div class="border-b border-line">{attachmentSection}</div>
        )}

        {/* CTA section */}
        {hasActionButtons && (
          <div class="flex flex-col gap-[7px] px-3 py-[11px]">
            {rootNavigationButtons}
            {btnCancel}
            {btnSubmit}
          </div>
        )}
      </LevelBody>

      {/* Pied de marque — toujours visible */}
      <div class="flex justify-end border-t border-line px-3 py-[9px]">
        <CasysCredit compact />
      </div>
      <ConfirmSheet confirm={confirm} />
    </ViewerShell>
  );
}
