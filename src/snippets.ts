/**
 * Federated Level-2 `@mcpview/compose/code-mode` snippet provider for ERPNext.
 *
 * Registers `list_snippets` and `run_snippet` in standard tool mode alongside
 * the regular `erpnext_*` MCP tools (leaving standalone `--mode=code-mode`
 * untouched) so federated Code Mode Hubs (`casys-digital-thread`,
 * `vidimus-cloud`) can discover and replay a curated, strictly read-only set
 * of engineering, Buy, BOM, inventory, supplier, and manufacturing operations
 * with Compose view declarations and `portSync` event ports.
 *
 * `list_snippets` requires no live ERPNext credentials, so container health
 * checks and Hub snippet discovery work out of the box without `ERPNEXT_URL`.
 *
 * @module lib/erpnext/snippets
 */

import {
  registerSnippetProvider,
  SNIPPET_VIEWS_META_KEY,
  type SnippetViewDeclaration,
} from "@mcpview/compose/code-mode";
import type { McpApp, ToolHandler, ToolHandlerContext } from "@mcpview/server";
import { FrappeAPIError } from "./api/frappe-client.ts";
import { isBuyCaptureError } from "./buy/errors.ts";
import type { ErpNextToolsClient } from "./client.ts";
import { BOARD_PANEL_WIDTHS } from "./code-mode/board-layout.ts";
import { isToolInputError, renderErrorText } from "./tools/errors.ts";
import type { ErpNextTool } from "./tools/types.ts";
import { UI_VIEWERS } from "./ui/viewers.ts";

const TOOL_PREFIX = "erpnext_";

/** Engine identifier attached to snippet execution metadata. */
export const ERPNEXT_SNIPPET_ENGINE = "mcp-erpnext/frappe-rest" as const;

/** Metadata key carrying the declared Compose `portSync` event ports. */
export const ERPNEXT_SNIPPET_EVENTS_META_KEY = "io.mcpview/events" as const;

/** Shared Compose Board `portSync` event ports for federated ERPNext snippets. */
export const ERPNEXT_SNIPPET_EVENTS = {
  emits: ["part.selected", "requirement.selected", "artifact.selected"],
  accepts: ["part.focus", "requirement.focus", "artifact.focus"],
} as const;

/** Tool annotations applied to federated read-only `run_snippet` replay. */
export const ERPNEXT_SNIPPET_READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
} as const;

/** Default viewer name used as `runResourceUri` when built UI viewers exist. */
export const ERPNEXT_SNIPPET_DEFAULT_VIEWER = "doclist-viewer" as const;

/** Default viewer resource URI advertised on `run_snippet` when built. */
export const ERPNEXT_SNIPPET_DEFAULT_RESOURCE_URI =
  `ui://mcp-erpnext/${ERPNEXT_SNIPPET_DEFAULT_VIEWER}` as const;

/**
 * Curated read-only engineering, Buy, BOM, inventory, supplier, and
 * manufacturing tool names exposed as federated Level-2 Code Mode snippets.
 */
export const ERPNEXT_SNIPPET_TOOL_NAMES = [
  "erpnext_bom_list",
  "erpnext_bom_get",
  "erpnext_item_list",
  "erpnext_item_get",
  "erpnext_stock_balance",
  "erpnext_warehouse_list",
  "erpnext_supplier_list",
  "erpnext_supplier_get",
  "erpnext_supplier_quotation_list",
  "erpnext_purchase_order_list",
  "erpnext_purchase_order_get",
  "erpnext_work_order_list",
  "erpnext_work_order_get",
  "erpnext_buy_capture",
] as const;

/** Short snippet name derived from an `erpnext_*` tool name. */
export function snippetNameFor(toolName: string): string {
  return toolName.startsWith(TOOL_PREFIX)
    ? toolName.slice(TOOL_PREFIX.length)
    : toolName;
}

/** Curated short snippet names exported in default standard mode. */
export const ERPNEXT_SNIPPET_NAMES: readonly string[] =
  ERPNEXT_SNIPPET_TOOL_NAMES.map(snippetNameFor);

/** Compose view declaration enriched with `portSync` event ports. */
export interface ErpNextSnippetView extends SnippetViewDeclaration {
  readonly title: string;
  readonly supportedWidths: readonly number[];
  readonly events: typeof ERPNEXT_SNIPPET_EVENTS;
}

const VIEW_SPECS_BY_URI: Readonly<Record<string, ErpNextSnippetView>> = {
  "ui://mcp-erpnext/doclist-viewer": {
    name: "doclist-viewer",
    resourceUri: "ui://mcp-erpnext/doclist-viewer",
    title: "ERPNext List",
    supportedWidths: [...BOARD_PANEL_WIDTHS],
    events: ERPNEXT_SNIPPET_EVENTS,
  },
  "ui://mcp-erpnext/doc-viewer": {
    name: "doc-viewer",
    resourceUri: "ui://mcp-erpnext/doc-viewer",
    title: "ERPNext Document",
    supportedWidths: [...BOARD_PANEL_WIDTHS],
    events: ERPNEXT_SNIPPET_EVENTS,
  },
  "ui://mcp-erpnext/stock-viewer": {
    name: "stock-viewer",
    resourceUri: "ui://mcp-erpnext/stock-viewer",
    title: "ERPNext Stock Balance",
    supportedWidths: [...BOARD_PANEL_WIDTHS],
    events: ERPNEXT_SNIPPET_EVENTS,
  },
};

const BUY_CAPTURE_INPUT_ERROR_CODES = new Set<string>([
  "BUY_CAPTURE_CALLER_AUTHORITY_REJECTED",
  "BUY_CAPTURE_UNSUPPORTED_DOCTYPE",
  "BUY_CAPTURE_UNSUPPORTED_FIELD",
  "BUY_CAPTURE_BOUNDS_EXCEEDED",
  "BUY_CAPTURE_INVALID_INPUT",
]);

/** Options for {@link registerErpNextSnippets}. */
export interface RegisterErpNextSnippetsOptions {
  /** Pre-built tool handlers map (from `toolsClient.buildHandlersMap()`). */
  readonly handlers?: ReadonlyMap<string, ToolHandler>;
  /**
   * Viewer names registered on the MCP server (entries from `UI_VIEWERS`).
   * Omit to treat all known viewers as available.
   */
  readonly registeredViewers?: ReadonlySet<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isReadOnlyTool(tool: ErpNextTool): boolean {
  return tool.annotations?.readOnlyHint === true &&
    tool.annotations?.destructiveHint !== true;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block) =>
        isRecord(block) && typeof block.text === "string" ? block.text : ""
      )
      .filter((text) => text.length > 0)
      .join("\n");
  }
  return "";
}

function isMissingErpConfigError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.message.includes("ERPNEXT_URL is required") ||
    error.message.includes(
      "ERPNEXT_API_KEY and ERPNEXT_API_SECRET are required",
    );
}

function snippetErrorCode(
  error: unknown,
): "INVALID_INPUT" | "UNAVAILABLE" | "TIMEOUT" | "UPSTREAM_ERROR" {
  if (isToolInputError(error) || error instanceof TypeError) {
    return "INVALID_INPUT";
  }
  if (isBuyCaptureError(error)) {
    return BUY_CAPTURE_INPUT_ERROR_CODES.has(error.code)
      ? "INVALID_INPUT"
      : "UPSTREAM_ERROR";
  }
  if (isMissingErpConfigError(error)) {
    return "UNAVAILABLE";
  }
  if (
    error instanceof FrappeAPIError &&
    (error.status === 408 || error.status === 504 || error.status === 499)
  ) {
    return "TIMEOUT";
  }
  if (
    error instanceof DOMException &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  ) {
    return "TIMEOUT";
  }
  return "UPSTREAM_ERROR";
}

function failure(code: string, message: string): Record<string, unknown> {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
    structuredContent: { error: { code, message } },
  };
}

/** Resolve the Compose view declaration for a tool if its viewer is registered. */
export function snippetViewForTool(
  tool: Pick<ErpNextTool, "_meta">,
  registeredViewers?: ReadonlySet<string>,
): ErpNextSnippetView | undefined {
  const uri = tool._meta?.ui?.resourceUri;
  if (!uri) return undefined;
  const spec = VIEW_SPECS_BY_URI[uri];
  if (!spec) return undefined;
  if (registeredViewers && !registeredViewers.has(spec.name)) {
    return undefined;
  }
  return {
    ...spec,
    supportedWidths: [...spec.supportedWidths],
    events: {
      emits: [...spec.events.emits],
      accepts: [...spec.events.accepts],
    } as typeof ERPNEXT_SNIPPET_EVENTS,
  };
}

/** Map each exported snippet name to its declared Compose `portSync` event ports. */
export function erpnextSnippetEventPorts(
  snippetNames: readonly string[] = ERPNEXT_SNIPPET_NAMES,
): Record<string, typeof ERPNEXT_SNIPPET_EVENTS> {
  const ports: Record<string, typeof ERPNEXT_SNIPPET_EVENTS> = {};
  for (const name of snippetNames) {
    ports[name] = ERPNEXT_SNIPPET_EVENTS;
  }
  return ports;
}

function normalizeSnippetResult(
  raw: unknown,
  tool: ErpNextTool,
  view: ErpNextSnippetView | undefined,
): Record<string, unknown> {
  if (isRecord(raw) && raw.isError === true) {
    const message = extractText(raw.content) ||
      `[${tool.name}] ERPNext snippet failed.`;
    return failure("UPSTREAM_ERROR", message);
  }

  let value: unknown = raw;
  let text: string;
  let existingMeta: Record<string, unknown> = {};

  if (isRecord(raw) && Object.hasOwn(raw, "structuredContent")) {
    value = raw.structuredContent;
    text = extractText(raw.content) || JSON.stringify(value);
    if (isRecord(raw._meta)) {
      existingMeta = { ...raw._meta };
    }
  } else {
    text = JSON.stringify(value);
  }

  // Only advertise a `ui://` resource URI if the corresponding viewer resource
  // is actually registered on this server.
  if (view) {
    existingMeta.ui = {
      ...(isRecord(existingMeta.ui) ? existingMeta.ui : {}),
      resourceUri: view.resourceUri,
    };
  } else {
    delete existingMeta.ui;
  }

  return {
    content: [{ type: "text", text }],
    structuredContent: { value },
    _meta: {
      ...existingMeta,
      ...(view ? { [SNIPPET_VIEWS_META_KEY]: [view] } : {}),
      [ERPNEXT_SNIPPET_EVENTS_META_KEY]: ERPNEXT_SNIPPET_EVENTS,
      "io.casys/engine": ERPNEXT_SNIPPET_ENGINE,
      "io.casys/tool": tool.name,
    },
  };
}

/**
 * Register Level-2 `@mcpview/compose/code-mode` snippets (`list_snippets` and
 * `run_snippet`) on `server` for the active curated read-only ERPNext tools.
 *
 * Respects active tool selection (`--categories`, `--exclude-categories`,
 * `--exclude-tools`) and never exposes mutating or excluded tools. Returns the
 * list of registered snippet names.
 */
export function registerErpNextSnippets(
  server: Pick<McpApp, "registerTool" | "getToolNames">,
  toolsClient: ErpNextToolsClient,
  options: RegisterErpNextSnippetsOptions = {},
): readonly string[] {
  const activeByName = new Map(
    toolsClient.listTools().map((tool) => [tool.name, tool]),
  );
  const selectedTools: ErpNextTool[] = [];
  for (const toolName of ERPNEXT_SNIPPET_TOOL_NAMES) {
    const tool = activeByName.get(toolName);
    if (tool && isReadOnlyTool(tool)) {
      selectedTools.push(tool);
    }
  }
  if (selectedTools.length === 0) {
    return [];
  }

  const handlers = options.handlers ?? toolsClient.buildHandlersMap();
  const viewers = options.registeredViewers ?? new Set<string>(UI_VIEWERS);
  const hasDefaultViewer = viewers.has(ERPNEXT_SNIPPET_DEFAULT_VIEWER);

  const scopesBySnippet = new Map<string, readonly string[] | undefined>();
  const definitions = selectedTools.map((tool) => {
    const name = snippetNameFor(tool.name);
    const view = snippetViewForTool(tool, viewers);
    const handler = handlers.get(tool.name);
    if (!handler) {
      throw new Error(
        `[mcp-erpnext] Missing handler for snippet tool "${tool.name}".`,
      );
    }
    scopesBySnippet.set(name, tool.requiredScopes);
    const snippetViews: readonly SnippetViewDeclaration[] | undefined = view
      ? [{
        name: view.name,
        resourceUri: view.resourceUri,
        title: view.title,
        supportedWidths: [...view.supportedWidths],
      }]
      : undefined;
    return {
      name,
      description: tool.description,
      inputSchema: tool.inputSchema as Record<string, unknown>,
      ...(snippetViews ? { views: snippetViews } : {}),
      async run(
        input: Record<string, unknown>,
        context?: ToolHandlerContext,
      ): Promise<Record<string, unknown>> {
        try {
          const result = await handler(input, context);
          return normalizeSnippetResult(result, tool, view);
        } catch (error) {
          const message = renderErrorText(error, tool.name);
          return failure(snippetErrorCode(error), message);
        }
      },
    };
  });

  registerSnippetProvider(server, {
    runAnnotations: ERPNEXT_SNIPPET_READ_ONLY_ANNOTATIONS,
    ...(hasDefaultViewer
      ? { runResourceUri: ERPNEXT_SNIPPET_DEFAULT_RESOURCE_URI }
      : {}),
    authorize(name, context) {
      if (!context?.request) return true;
      const required = scopesBySnippet.get(name);
      if (!required?.length) return true;
      return required.every((scope) =>
        context.authInfo?.scopes.includes(scope)
      );
    },
    snippets: definitions,
  });

  return definitions.map((def) => def.name);
}
