/**
 * MCP ERPNext Library
 *
 * MCP tools for ERPNext/Frappe ERP operations via the Frappe REST API.
 * Zero external dependencies — custom HTTP client using fetch().
 *
 * Tools available:
 *   Sales:       customer_list/get, sales_order_list/get/create, sales_invoice_list/get, quotation_list
 *   Inventory:   item_list/get, stock_balance, warehouse_list, stock_entry_list
 *   Accounting:  account_list, journal_entry_list/get, payment_entry_list,
 *                purchase_order_list, purchase_invoice_list
 *   HR:          employee_list/get, attendance_list, leave_application_list/create
 *   Project:     project_list/get, task_list/create, timesheet_list
 *
 * Usage:
 *   import { ErpNextToolsClient } from "@casys/mcp-erpnext";
 *
 *   const client = new ErpNextToolsClient();
 *   const result = await client.execute("erpnext_customer_list", { limit: 10 });
 *
 * @module lib/erpnext
 */

// Re-export client and tools
export {
  allTools,
  defaultClient,
  ErpNextToolsClient,
  getCategories,
  getToolByName,
  getToolsByCategory,
  toolsByCategory,
} from "./src/client.ts";

export type {
  ErpNextTool,
  ErpNextToolCategory,
  ErpNextToolsClientOptions,
  JSONSchema,
  MCPToolWireFormat,
} from "./src/client.ts";

export {
  DEFAULT_SERVER_MODE,
  isServerModeError,
  readServerMode,
  SERVER_MODE_ENV,
  SERVER_MODE_ERROR_CODE,
  SERVER_MODE_FLAG,
  SERVER_MODES,
  ServerModeError,
} from "./src/server-mode.ts";
export type {
  ServerMode,
  ServerModeConfig,
  ServerModeErrorReason,
  ServerModeSource,
} from "./src/server-mode.ts";

export {
  assertNonEmptySelection,
  isToolFilterError,
  resolveToolSelection,
  TOOL_FILTER_ERROR_CODE,
  TOOL_FILTER_REASONS,
  ToolFilterError,
} from "./src/tools/selection.ts";
export type {
  ToolFilterReason,
  ToolFilterWarning,
  ToolSelection,
  ToolSelectionOptions,
} from "./src/tools/selection.ts";

export {
  formatToolError,
  formatToolInputError,
  isToolInputError,
  parseToolInputError,
  TOOL_INPUT_ERROR_CODES,
  ToolInputError,
} from "./src/tools/errors.ts";
export type {
  ParsedToolInputError,
  ToolInputErrorCode,
} from "./src/tools/errors.ts";
export {
  FILE_DOWNLOAD_ERROR_CODES,
  FileDownloadError,
  isFileDownloadError,
} from "./src/tools/file-download-error.ts";
export type { FileDownloadErrorCode } from "./src/tools/file-download-error.ts";
export {
  isViewerResourceError,
  VIEWER_RESOURCE_ERROR_CODES,
  ViewerResourceError,
} from "./src/ui/viewer-errors.ts";
export type {
  ViewerResourceErrorCode,
  ViewerResourceErrorContext,
} from "./src/ui/viewer-errors.ts";

// Re-export Frappe client (for direct use or DI in tests)
export {
  FrappeAPIError,
  FrappeClient,
  getFrappeClient,
  setFrappeClient,
} from "./src/api/frappe-client.ts";

export type { FrappeClientConfig } from "./src/api/frappe-client.ts";
export { normalizeFrappeSiteUrl } from "./src/api/frappe-client.ts";

export {
  BUY_EVIDENCE_VIEWER_URI,
  BUY_RECORDED_RESULT_SCHEMA,
  BUY_RECORDED_SESSION_SCHEMA,
  BUY_SOURCE_CAPTURE_SCHEMA,
  BUY_VIEW_APP_ID,
  BUY_VIEW_APP_MANIFEST_URI,
  BUY_VIEW_APP_VERSION,
} from "./src/buy/mod.ts";
export {
  BUY_VIEW_APP_MANIFEST,
  BUY_VIEW_APP_MANIFEST_JSON,
} from "./src/buy/mod.ts";

// Re-export federated Level-2 Code Mode snippet provider
export {
  ERPNEXT_SNIPPET_DEFAULT_RESOURCE_URI,
  ERPNEXT_SNIPPET_DEFAULT_VIEWER,
  ERPNEXT_SNIPPET_ENGINE,
  ERPNEXT_SNIPPET_EVENTS,
  ERPNEXT_SNIPPET_EVENTS_META_KEY,
  ERPNEXT_SNIPPET_NAMES,
  ERPNEXT_SNIPPET_READ_ONLY_ANNOTATIONS,
  ERPNEXT_SNIPPET_TOOL_NAMES,
  erpnextSnippetEventPorts,
  registerErpNextSnippets,
  snippetNameFor,
  snippetViewForTool,
} from "./src/snippets.ts";
export type {
  ErpNextSnippetView,
  RegisterErpNextSnippetsOptions,
} from "./src/snippets.ts";

// Re-export cache (for direct use or DI in tests)
export { getCache, setCache } from "./src/cache/cache.ts";
export { MemoryCache } from "./src/cache/memory.ts";
export { NoopCache } from "./src/cache/noop.ts";
export type { Cache } from "./src/cache/types.ts";
export { warmCache } from "./src/cache/warm.ts";

// Re-export link resolution helpers
export {
  resolveCustomer,
  resolveDynamicLink,
  resolveEmployee,
  resolveItem,
  resolveLink,
  resolveSupplier,
} from "./src/api/resolve.ts";

// Re-export API types
export type {
  ErpBin,
  ErpCustomer,
  ErpEmployee,
  ErpItem,
  ErpProject,
  ErpSalesInvoice,
  ErpSalesOrder,
  ErpTask,
  FrappeDoc,
  FrappeFile,
  FrappeFileUploadInput,
  FrappeFilter,
  FrappeListOptions,
} from "./src/api/types.ts";
