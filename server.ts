/**
 * MCP Server Bootstrap for ERPNext Tools
 *
 * Bootstraps ERPNext tools as a proper MCP server
 * that can be loaded via .pml.json or run as HTTP server.
 *
 * Usage in .pml.json (stdio mode):
 * {
 *   "mcpServers": {
 *     "erpnext": {
 *       "command": "deno",
 *       "args": ["run", "--allow-all", "lib/erpnext/server.ts"],
 *       "env": {
 *         "ERPNEXT_URL": "http://localhost:8000",
 *         "ERPNEXT_API_KEY": "your-api-key",
 *         "ERPNEXT_API_SECRET": "your-api-secret"
 *       }
 *     }
 *   }
 * }
 *
 * HTTP mode (default port: 3012):
 *   deno run --allow-all lib/erpnext/server.ts --http
 *   deno run --allow-all lib/erpnext/server.ts --http --port=3012
 *
 * Environment:
 *   ERPNEXT_URL=http://localhost:8000     ERPNext instance URL
 *   ERPNEXT_API_KEY=xxx                   API key from User Settings → API Access
 *   ERPNEXT_API_SECRET=xxx                API secret from User Settings → API Access
 *
 * @module lib/erpnext/server
 */

import { launchInspector, MCP_APP_MIME_TYPE, McpApp } from "@mcpview/server";
import { registerCodeModeTools } from "./src/code-mode/register.ts";
import { registerCodeModeView } from "./src/code-mode/view.ts";
import { ErpNextToolsClient } from "./src/client.ts";
import {
  configuredUploadLimit,
  uploadRequestBytes,
} from "./src/api/frappe-client.ts";
import {
  assertNonEmptySelection,
  isToolFilterError,
} from "./src/tools/selection.ts";
import { readSelectionConfig } from "./src/tools/selection-config.ts";
import { renderErrorText } from "./src/tools/errors.ts";
import { UI_VIEWERS, withViewerResourceMeta } from "./src/ui/viewers.ts";
import {
  BUY_VIEW_APP_MANIFEST,
  BUY_VIEW_APP_MANIFEST_JSON,
} from "./src/buy/manifest.ts";
import { BUY_VIEW_APP_MANIFEST_URI } from "./src/buy/identities.ts";
import {
  isViewerNetAllowed,
  readViewerDist,
  remoteViewerNetTarget,
  resolveViewerDistPath,
  viewerNetRecovery,
} from "./src/ui/viewer-resource-paths.ts";
import {
  env,
  exit,
  getArgs,
  netPermission,
  onSignal,
  readTextFile,
  serve,
  statSync,
} from "./src/runtime.ts";
import { buildAuthProvider, loadAuthConfig } from "./src/auth/config.ts";
import { warmCache } from "./src/cache/warm.ts";
import { resourceMetadataRoute } from "./src/auth/resource-metadata-route.ts";
import { loadMrtrConfig } from "./src/mrtr/config.ts";
import { serverInstructions } from "./src/server-instructions.ts";
import { isServerModeError, readServerMode } from "./src/server-mode.ts";
import { isHttpStartupError } from "./src/http/errors.ts";
import { serveGuarded } from "./src/http/guarded-serve.ts";
import {
  ALLOWED_HOSTS_ENV,
  ALLOWED_ORIGINS_ENV,
  buildHttpGuardPolicy,
} from "./src/http/origin-guard.ts";
import {
  ALLOW_UNAUTHENTICATED_ENV,
  decideHttpStartup,
} from "./src/http/startup-policy.ts";

const DEFAULT_HTTP_PORT = 3012;

function registerBuyViewAppManifest(server: McpApp): void {
  const bytes = new TextEncoder().encode(BUY_VIEW_APP_MANIFEST_JSON);
  server.registerResource(
    {
      uri: BUY_VIEW_APP_MANIFEST_URI,
      name: "ERPNext Buy Evidence App manifest",
      description:
        `Exact ${BUY_VIEW_APP_MANIFEST.app.id}@${BUY_VIEW_APP_MANIFEST.app.version} ` +
        "whole-view and recorded-session contract.",
      mimeType: "application/json",
      size: bytes.byteLength,
    },
    (requested) => {
      if (requested.toString() !== BUY_VIEW_APP_MANIFEST_URI) {
        throw new Error("Requested URI does not match the Buy App manifest.");
      }
      return {
        uri: BUY_VIEW_APP_MANIFEST_URI,
        mimeType: "application/json",
        text: BUY_VIEW_APP_MANIFEST_JSON,
      };
    },
  );
}

async function main() {
  const args = getArgs();

  // Inspector mode — launch MCP Inspector for interactive debugging
  if (args.includes("--inspect")) {
    const forwarded = args.filter((arg) => arg !== "--inspect");
    await launchInspector("deno", [
      "run",
      "--allow-all",
      import.meta.filename!,
      ...forwarded,
    ]);
    return;
  }

  // Server execution mode (--mode=standard|code-mode or ERPNEXT_MODE; default
  // standard) and tool filtering (--categories, --exclude-categories,
  // --exclude-tools and the ERPNEXT_* equivalents). Read once at startup;
  // invalid input fails here, before anything is registered.
  const serverMode = readServerMode(args);
  const isCodeMode = serverMode.mode === "code-mode";
  const selectionConfig = readSelectionConfig(args);
  for (const warning of selectionConfig.warnings) {
    console.error(warning.message);
  }

  // HTTP mode
  const httpFlag = args.includes("--http");
  const portArg = args.find((arg) => arg.startsWith("--port="));
  const httpPort = portArg
    ? parseInt(portArg.split("=")[1], 10)
    : DEFAULT_HTTP_PORT;
  const hostnameArg = args.find((arg) => arg.startsWith("--hostname="));
  // Safe default: bind to loopback only. Exposing HTTP mode to the network must
  // be an explicit choice (`--hostname=0.0.0.0`), since every tool acts with the
  // server's ERPNext API key. In Docker, the published port needs
  // `--hostname=0.0.0.0` in the container CMD to be reachable.
  const hostname = hostnameArg ? hostnameArg.split("=")[1] : "127.0.0.1";

  // Auth (HTTP mode only) — built before the McpApp constructor since the
  // provider is wired in there, not when the HTTP handler is built.
  const authConfig = httpFlag ? loadAuthConfig() : null;
  // HTTP exposure policy (HTTP mode only), decided before anything else is
  // built: the Host/Origin allowlists and the bind/auth combination fail fast.
  const httpStartup = httpFlag
    ? decideHttpStartup({
      hostname,
      authConfigured: authConfig !== null,
      allowUnauthenticatedEnv: env(ALLOW_UNAUTHENTICATED_ENV),
    })
    : null;
  const httpGuardPolicy = httpFlag
    ? buildHttpGuardPolicy({
      port: httpPort,
      hostname,
      allowedHostsEnv: env(ALLOWED_HOSTS_ENV),
      allowedOriginsEnv: env(ALLOWED_ORIGINS_ENV),
      authenticated: authConfig !== null,
    })
    : null;
  const authProvider = authConfig ? buildAuthProvider(authConfig) : undefined;
  const authMetadataRoute = authProvider
    ? resourceMetadataRoute(authProvider)
    : undefined;
  const mrtrConfig = loadMrtrConfig() ?? (isCodeMode
    ? {
      // Pending Code Mode confirmations live in this process. An ephemeral
      // signing key protects a single-instance installation without an
      // additional flag.
      signingKey: Array.from(
        crypto.getRandomValues(new Uint8Array(32)),
        (n) => n.toString(16).padStart(2, "0"),
      ).join(""),
    }
    : undefined);

  // Initialize tools client
  const toolsClient = new ErpNextToolsClient(
    {
      ...(selectionConfig.categories
        ? { categories: selectionConfig.categories }
        : {}),
      ...(selectionConfig.excludeCategories
        ? { excludeCategories: selectionConfig.excludeCategories }
        : {}),
      ...(selectionConfig.excludeTools
        ? { excludeTools: selectionConfig.excludeTools }
        : {}),
      enableLinkDisambiguation: mrtrConfig !== undefined,
    },
  );
  for (const warning of toolsClient.selection.warnings) {
    console.error(warning.message);
  }
  assertNonEmptySelection(toolsClient.selection);

  // Build MCP server
  const server = new McpApp({
    name: "mcp-erpnext",
    version: "3.6.1",
    instructions: serverInstructions(serverMode.mode),
    transport: "stateless",
    advertiseAppOnlyTools: isCodeMode,
    cache: {
      ttlMs: 3_600_000,
      scope: "public",
    },
    mrtr: mrtrConfig,
    maxConcurrent: 10,
    backpressureStrategy: "queue",
    validateSchema: true,
    auth: authProvider ? { provider: authProvider } : undefined,
    logger: (msg: string) => console.error(`[mcp-erpnext] ${msg}`),
    // Only the message reaches the client: render typed errors (code and
    // recovery as properties) in the `[tool] CODE:` contract on the way out.
    toolErrorMapper: (error: unknown, toolName: string) =>
      renderErrorText(error, toolName),
  });

  registerBuyViewAppManifest(server);

  // Register UI resources (MCP Apps viewers)
  // Built by: cd lib/erpnext/src/ui && node build-all.mjs
  // Remote (JSR) viewers are only announced when the net permission for their
  // host is already granted; otherwise resources/list would advertise viewers
  // whose read fails. Skipped viewers are reported in ONE warning below.
  const skippedRemoteViewers: string[] = [];
  let skippedRemoteHost = "";
  for (const viewerName of UI_VIEWERS) {
    const distPath = resolveViewerDistPath(
      import.meta.url,
      viewerName,
      statSync,
    );

    const resourceUri = `ui://mcp-erpnext/${viewerName}`;
    const humanName = viewerName
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");

    const remoteTarget = distPath ? remoteViewerNetTarget(distPath) : null;
    if (
      distPath && remoteTarget !== null &&
      !isViewerNetAllowed(netPermission(remoteTarget))
    ) {
      skippedRemoteViewers.push(viewerName);
      skippedRemoteHost = remoteTarget;
    } else if (distPath) {
      server.registerResource(
        withViewerResourceMeta({
          uri: resourceUri,
          name: `ERPNext ${humanName}`,
          description: `ERPNext UI: ${viewerName}`,
          mimeType: MCP_APP_MIME_TYPE,
        }),
        async () => {
          const html = await readViewerDist(distPath, readTextFile);
          return withViewerResourceMeta({
            uri: resourceUri,
            mimeType: MCP_APP_MIME_TYPE,
            text: html,
          });
        },
      );
      console.error(
        remoteTarget !== null
          ? `[mcp-erpnext] Registered UI resource (remote, fetched on first read, cached): ${resourceUri}`
          : `[mcp-erpnext] Registered UI resource: ${resourceUri}`,
      );
    } else {
      console.error(
        `[mcp-erpnext] Warning: UI not built for ${resourceUri}. ` +
          `Run 'cd lib/erpnext/src/ui && node build-all.mjs' first or package ui-dist with the npm bundle.`,
      );
    }
  }

  let modeSummary: string;
  if (isCodeMode) {
    const codeModeView = registerCodeModeView(server, import.meta.url);
    const operationCount = registerCodeModeTools(
      server,
      toolsClient,
      codeModeView,
    );
    modeSummary = `Code Mode — execute with ${operationCount} operations`;
  } else {
    const mcpTools = toolsClient.toMCPFormat();
    const handlers = toolsClient.buildHandlersMap();
    server.registerTools(mcpTools, handlers);
    modeSummary = `Standard Mode — ${mcpTools.length} tools`;
  }

  if (skippedRemoteViewers.length > 0) {
    console.error(
      `[mcp-erpnext] ${
        JSON.stringify({
          level: "warn",
          code: "VIEWER_REMOTE_PERMISSION_DENIED",
          context: {
            host: skippedRemoteHost,
            viewers: skippedRemoteViewers,
          },
          recovery: viewerNetRecovery(skippedRemoteHost.split(":")[0]),
        })
      }`,
    );
  }

  const { sources } = selectionConfig;
  const filterSummary = [
    selectionConfig.categories &&
    `categories: ${
      selectionConfig.categories.join(", ")
    } [${sources.categories}]`,
    selectionConfig.excludeCategories &&
    `excluded categories: ${
      selectionConfig.excludeCategories.join(", ")
    } [${sources.excludeCategories}]`,
    selectionConfig.excludeTools &&
    `excluded tools: ${
      selectionConfig.excludeTools.join(", ")
    } [${sources.excludeTools}]`,
  ].filter(Boolean).join("; ");
  const modeSource = serverMode.source === "default"
    ? ""
    : ` [${serverMode.source}]`;
  console.error(
    `[mcp-erpnext] Initialized ${modeSummary}${modeSource}${
      filterSummary ? ` (${filterSummary})` : ""
    }`,
  );

  // Fire-and-forget — must never block or fail startup (see warmCache() docs).
  // Only the active selection may be warmed: an excluded tool is never run.
  warmCache(toolsClient.listTools()).catch((err) => {
    console.error("[mcp-erpnext] Cache warm failed (non-fatal):", err);
  });

  // Start server
  if (httpFlag && httpStartup && httpGuardPolicy) {
    for (const warning of httpStartup.warnings) {
      console.error(warning);
    }

    onSignal("SIGINT", () => {
      console.error("[mcp-erpnext] Shutting down...");
      exit(0);
    });

    // CORS only for explicitly allowed origins; never "*".
    const corsOrigins = [...httpGuardPolicy.allowedOrigins];
    const handler = await server.getFetchHandler({
      cors: corsOrigins.length > 0,
      corsOrigins: corsOrigins.length > 0 ? corsOrigins : undefined,
      // An attachment upload must fit: the framework default stops near 750 kB.
      maxBodyBytes: uploadRequestBytes(configuredUploadLimit()),
      customRoutes: authMetadataRoute ? [authMetadataRoute] : undefined,
    });

    await serveGuarded(
      serve,
      {
        port: httpPort,
        hostname,
        onListen: (info) => {
          console.error(
            `[mcp-erpnext] HTTP server listening${
              authConfig ? "" : " (unauthenticated)"
            } on http://${info.hostname}:${info.port}`,
          );
          if (authConfig) {
            const authMethods: string[] = [];
            if (authConfig.tokens.size > 0) {
              authMethods.push(`static tokens (${authConfig.tokens.size})`);
            }
            if (authConfig.jwksUrl) {
              authMethods.push(`OAuth JWT JWKS (${authConfig.jwksUrl})`);
            }
            console.error(`[mcp-erpnext] Auth: ${authMethods.join(", ")}`);
          }
        },
      },
      handler,
      httpGuardPolicy,
    );
  } else {
    await server.start();
    console.error("[mcp-erpnext] stdio mode ready");
  }
}

main().catch((err) => {
  if (
    isToolFilterError(err) || isServerModeError(err) ||
    isHttpStartupError(err)
  ) {
    // One compact diagnostic, with the same fields as viewer resource errors.
    // stderr only — stdout carries the MCP protocol in stdio mode.
    console.error(
      `[mcp-erpnext] ${
        JSON.stringify({
          code: err.code,
          message: err.detail,
          retryable: err.retryable,
          context: err.context,
          recovery: err.recovery,
        })
      }`,
    );
    exit(1);
  }
  console.error("[mcp-erpnext] Fatal error:", err);
  exit(1);
});
