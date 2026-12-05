# ~/mcp-erpnext/Dockerfile

# ── Stage 1: build the UI viewers (needs Node/npm, not present in the Deno image) ──
FROM node:22-bookworm AS ui-builder
WORKDIR /app/src/ui
COPY src/ui/package.json src/ui/package-lock.json ./
RUN npm ci
COPY src/ui/ ./
# Viewers import shared contracts from outside src/ui (buy-evidence-viewer ->
# ../../../buy/*.ts). Every top-level src/ directory imported by a viewer must
# be copied here, or the UI build cannot resolve it. Guarded by
# src/ui/dockerfile_test.ts.
COPY src/buy/ /app/src/buy/
COPY src/code-mode/ /app/src/code-mode/
COPY src/tools/ /app/src/tools/
RUN node build-all.mjs

# ── Stage 2: runtime ────────────────────────────────────────────────────────
FROM denoland/deno:debian-2.9.6

LABEL org.opencontainers.image.title="Casys ERPNext MCP Server" \
  org.opencontainers.image.description="MCP server for ERPNext / Frappe operations" \
  org.opencontainers.image.source="https://github.com/vidimus-dev/mcp-erpnext" \
  org.opencontainers.image.licenses="MIT"

ENV DENO_DIR=/deno-dir \
  DENO_NO_UPDATE_CHECK=1

WORKDIR /app
COPY --chown=deno:deno . .
COPY --from=ui-builder --chown=deno:deno /app/src/ui/dist ./src/ui/dist
RUN chown -R deno:deno /app /deno-dir

USER deno

# Pre-cache all dependencies so startup is fast
# The sandbox worker is started with `new Worker(new URL(...))`, so it is not in
# server.ts's static import graph: cache it as a second entry point.
RUN deno cache --allow-import server.ts src/code-mode/sandbox-worker.ts

EXPOSE 7654

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD ["deno", "eval", "const res = await fetch('http://127.0.0.1:7654/health'); if (!res.ok) Deno.exit(1);"]

# Binds 0.0.0.0: HTTP mode requires MCP_AUTH_TOKEN(S) + MCP_AUTH_RESOURCE, or
# MCP_OAUTH_JWKS_URL (OAuth), or an explicit
# MCP_HTTP_ALLOW_UNAUTHENTICATED=true. Origin allowlist: MCP_HTTP_ALLOWED_ORIGINS;
# Host allowlist (checked without auth): MCP_HTTP_ALLOWED_HOSTS (see README).

CMD ["run", "--allow-all", "server.ts", "--http", "--port=7654", "--hostname=0.0.0.0"]
