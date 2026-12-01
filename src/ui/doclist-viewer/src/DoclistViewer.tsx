/**
 * Vue liste : un en-tête, le fil de la pile, et le corps du niveau courant —
 * la liste reçue au niveau 1, puis ce qu'on y a sauté : d'autres listes,
 * une fiche, des barres. Le chrome (Shell, Header, Footer) reste ici ; le
 * corps vit dans `shared/doclist` pour que toute vue puisse rendre une liste.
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
import { bindHostContext } from "~/shared/host-context-hook";
import {
  StateMessage,
  ToolButton,
  ViewerFooter,
  ViewerHeader,
  ViewerShell,
} from "~/shared/ui";
import { useViewerLayout } from "~/shared/useViewerLayout";
import { useT } from "~/shared/i18n-hook";
import {
  extractToolResultText,
  type ToolResultPayload,
} from "~/shared/refresh";
import { useViewerRefresh } from "~/shared/useViewerRefresh";
import { DOCLIST_REFRESH_TOOLS } from "~/shared/viewer-refresh-tools";
import type { DoclistData } from "~/shared/doclist/types";
import { exportCsv } from "~/shared/doclist/helpers";
import { LoadingSkeleton } from "~/shared/doclist/LoadingSkeleton";
import { DoclistEmptyState } from "~/shared/doclist/EmptyState";
import { SearchControl } from "~/shared/doclist/SearchControl";
import { DoclistBody } from "~/shared/doclist/DoclistBody";
import { useViewerNav } from "~/shared/useViewerNav";
import { viewerRootKey } from "~/shared/nav-stack";
import { PathBar } from "~/shared/PathBar";
import { LevelBody, levelListData } from "~/shared/levels/LevelBody";
import { doclistFixtureFromSearch, isFixtureMode } from "./fixture.ts";
import { canRefreshDoclistRoot } from "./capabilities.ts";
import { ActiveContextChip } from "~/shared/ActiveContextChip.tsx";
import { canShareActiveContextResource } from "~/shared/active-context.ts";
import type { DocumentContextController } from "~/shared/document/context-interaction.ts";
import { useActiveContext } from "~/shared/useActiveContext.ts";

const standaloneApp = /* @__PURE__ */ new App({
  name: "Doclist Viewer",
  version: "2.0.0",
});
const TOOL_CALL_TIMEOUT_MS = 10_000;

export function DoclistViewer() {
  const app = useViewerApp(standaloneApp);
  const t = useT();
  const fixture = isFixtureMode();
  const fixtureData = fixture ? doclistFixtureFromSearch() : null;
  const [data, setData] = useState<DoclistData | null>(
    fixtureData,
  );
  const [loading, setLoading] = useState(!fixture);
  const [connectFailed, setConnectFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rootFreshEvent, setRootFreshEvent] = useState(0);
  const [rootMutationEvent, setRootMutationEvent] = useState(0);
  const rootEventRef = useRef(0);
  const dataRef = useRef<DoclistData | null>(fixtureData);

  function hydrateData(nextData: DoclistData) {
    dataRef.current = nextData;
    setData(nextData);
    const event = ++rootEventRef.current;
    setRootFreshEvent(event);
  }

  /** The applied payload, or `null` when the result holds none. */
  function consumeToolResult(result: ToolResultPayload): DoclistData | null {
    if (result.isError) {
      const text = extractToolResultText(result);
      setError(text ?? t("doclist.error.tool_error"));
      setLoading(false);
      return null;
    }
    const text = extractToolResultText(result);
    if (!text) return null;
    try {
      const parsed = JSON.parse(text);
      if (!parsed) return null;
      if (!Array.isArray(parsed.data)) {
        if (parsed._title || parsed._rowAction || parsed.count != null) {
          parsed.data = [];
        } else {
          return null;
        }
      }
      hydrateData(parsed as DoclistData);
      setError(null);
      setLoading(false);
      return parsed as DoclistData;
    } catch {
      setError(t("doclist.error.parse_payload"));
      setLoading(false);
      return null;
    }
  }

  const refresher = useViewerRefresh({
    app,
    acceptedTools: DOCLIST_REFRESH_TOOLS,
    availableTools: () => dataRef.current?._availableTools,
    onResult: consumeToolResult,
    onError: setError,
    timeoutMs: TOOL_CALL_TIMEOUT_MS,
    enabled: !fixture,
  });

  useEffect(() => {
    if (fixture) return;
    app.ontoolresult = (result: ToolResultPayload) => {
      refresher.hostResult(consumeToolResult(result), result);
    };
    app.ontoolinputpartial = () => {
      if (!dataRef.current) setLoading(true);
    };
    app.connect().then(() => bindHostContext(app)).catch(() =>
      setConnectFailed(true)
    );
  }, [fixture]);

  if (connectFailed && !data) {
    return (
      <StateMessage tone="bad">{t("common.error.connect_failed")}</StateMessage>
    );
  }

  if (loading) {
    return <LoadingSkeleton />;
  }

  if (!data) {
    return <DoclistEmptyState />;
  }

  // Same gate as the read: a payload without a manifest stays refreshable.
  const refreshAvailable = !fixture && canRefreshDoclistRoot(
    app.getHostCapabilities()?.serverTools,
    data._availableTools,
    refresher.target,
  );

  return (
    <DoclistContent
      data={data}
      error={error}
      refreshing={refresher.refreshing}
      fixture={fixture}
      refreshAvailable={refreshAvailable}
      rootFreshEvent={rootFreshEvent}
      rootMutationEvent={rootMutationEvent}
      onRefresh={() => void refresher.manual()}
      onMutationInvalidate={() => {
        const event = ++rootEventRef.current;
        setRootMutationEvent(event);
        refresher.invalidate();
      }}
      onMutationHold={refresher.hold}
      onMutationRefresh={() => void refresher.afterWrite()}
      onError={setError}
    />
  );
}

function DoclistContent({
  data,
  error,
  refreshing,
  fixture,
  refreshAvailable,
  rootFreshEvent,
  rootMutationEvent,
  onRefresh,
  onMutationInvalidate,
  onMutationHold,
  onMutationRefresh,
  onError,
}: {
  data: DoclistData;
  error: string | null;
  refreshing: boolean;
  fixture: boolean;
  refreshAvailable: boolean;
  rootFreshEvent: number;
  rootMutationEvent: number;
  onRefresh: () => void;
  onMutationInvalidate: () => void;
  onMutationHold: () => () => void;
  onMutationRefresh: () => void;
  onError: (msg: string | null) => void;
}) {
  const app = useViewerApp(standaloneApp);
  const t = useT();
  const { ref: shellRef, layout, boundsStyle } = useViewerLayout<
    HTMLDivElement
  >();
  const interactions = useContext(ViewerInteractionsContext);
  const rootTitle = data._title ?? data.doctype ?? t("doclist.title.default");
  const rootKey = viewerRootKey("doclist", data.refreshRequest, {
    doctype: data.doctype ?? null,
    title: data.doctype ? null : rootTitle,
  });
  const viewerNav = useViewerNav(app, {
    title: rootTitle,
    kind: "root",
    origin: "list",
    key: rootKey,
  }, {
    fixture,
    rootList: data,
  });
  const nav = viewerNav.nav;
  const { current, isRoot } = nav;
  const { jumpsEnabled, ask } = viewerNav;
  // La racine lit toujours la dernière payload reçue ; un niveau empilé
  // garde la sienne jusqu'à ce qu'on le coupe.
  const levelData: DoclistData = isRoot ? data : levelListData(current);
  const { list } = viewerNav;
  const isList = isRoot || current.kind === "list";
  const rootLevelId = nav.stack.levels[0].id;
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

  useLayoutEffect(() => {
    if (rootFreshEvent > rootMutationEvent) nav.clearStale(rootLevelId);
  }, [rootFreshEvent, rootMutationEvent, rootLevelId]);

  return (
    <ViewerShell style={boundsStyle} containerRef={shellRef}>
      <ViewerHeader
        title={isRoot ? rootTitle : current.title}
        count={isList
          ? (isRoot ? data.count ?? list.rows.length : current.count)
          : undefined}
        live={isRoot && refreshAvailable && !error}
        layout={layout}
        contextChip={activeContextChip}
        contextSupported={context.supported}
        actions={
          <>
            {isList && !current.loading && (
              <>
                <SearchControl
                  value={list.filter}
                  layout={layout}
                  open={list.searchOpen}
                  onOpenChange={list.setSearchOpen}
                  onInput={list.setFilter}
                />
                {layout === "wide" && (
                  <>
                    {isRoot && refreshAvailable && (
                      <ToolButton
                        disabled={refreshing}
                        title={t("common.refresh")}
                        onClick={onRefresh}
                      >
                        {refreshing ? "…" : "↻"}
                      </ToolButton>
                    )}
                    <ToolButton
                      onClick={() =>
                        exportCsv(
                          list.columns,
                          list.sorted,
                          levelData.doctype,
                        )}
                    >
                      CSV
                    </ToolButton>
                  </>
                )}
              </>
            )}
          </>
        }
      />
      <PathBar
        layout={layout}
        stack={nav.stack}
        onBack={nav.pop}
        onJump={nav.popTo}
        loading={current.loading}
      />
      <LevelBody
        level={current}
        app={app}
        list={list}
        layout={layout}
        fixture={fixture}
        onJump={jumpsEnabled ? nav.jump : undefined}
        onAsk={ask}
        onError={onError}
        onMutated={nav.markStale}
        onDocumentChanged={nav.reportDocumentChange}
        onMutationInvalidate={refreshAvailable
          ? onMutationInvalidate
          : undefined}
        onMutationHold={refreshAvailable ? onMutationHold : undefined}
        onMutationRefresh={refreshAvailable ? onMutationRefresh : undefined}
        onRefresh={() => void nav.refreshLevel()}
        context={context}
        contextView={rootTitle}
      >
        {
          /* Une nouvelle racine invalide aussi les gestes encore en attente :
        aucun double-clic de l'ancienne liste ne peut ouvrir son id ici. */
        }
        <DoclistBody
          key={rootKey}
          app={app}
          data={data}
          list={list}
          layout={layout}
          fixture={fixture}
          error={error}
          stale={nav.stack.levels[0].stale}
          onRefresh={refreshAvailable ? onRefresh : undefined}
          onMutationInvalidate={refreshAvailable
            ? onMutationInvalidate
            : undefined}
          onMutationHold={refreshAvailable ? onMutationHold : undefined}
          onMutationRefresh={refreshAvailable ? onMutationRefresh : undefined}
          onMutated={nav.markStale}
          onDocumentChanged={nav.reportDocumentChange}
          onError={onError}
          onJump={jumpsEnabled ? nav.jump : undefined}
          onAsk={ask}
          context={context}
          contextView={rootTitle}
          contextKey={rootKey}
          invoiceSelection={interactions?.invoiceSelection}
        />
      </LevelBody>
      <ViewerFooter layout={layout} />
    </ViewerShell>
  );
}
