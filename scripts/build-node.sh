#!/usr/bin/env bash
# Build @casys/mcp-erpnext for Node.js distribution
#
# What this does:
# 1. Copies src/ and server.ts to dist-node/
#    (runtime selection is handled at load time by src/runtime.ts, which
#    picks runtime.deno.ts or runtime.node.ts — no build-time swap)
# 2. Strips .ts extensions from relative imports (Node ESM convention)
# 3. Installs the Node build dependencies in dist-node/
#    (@mcpview/server comes from npm — its own npm build — not from a
#    re-bundle of its Deno/JSR source)
# 4. Produces a publishable npm package in dist-node/bin/: the server bundle
#    (mcp-erpnext.mjs), the Code Mode sandbox worker bundle
#    (sandbox-worker.mjs, started by URL from the server bundle) and the
#    QuickJS engine's WebAssembly file (emscripten-module.wasm, read by URL by
#    both). dist-node/esbuild-metafile.json and
#    dist-node/esbuild-metafile-sandbox-worker.json record what got bundled and
#    dist-node/shipped-files.json what was copied; they stay out of bin/ and
#    feed scripts/third-party-notices.mjs
#
# Usage:
#   cd lib/erpnext && ./scripts/build-node.sh
#
# Output: dist-node/ ready for npm publish
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist-node"
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT_DIR/deno.json")"
npm_spec() {
  node -e 'const imports = require(process.argv[1]).imports; console.log(imports[process.argv[2]].replace(/^(jsr|npm):/, ""))' "$ROOT_DIR/deno.json" "$1"
}

echo "[build-node] Building Node.js distribution for @casys/mcp-erpnext..."

# Clean
rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR"

# Copy source files (exclude tests and UI source)
cp -r "$ROOT_DIR/src" "$DIST_DIR/src"
cp "$ROOT_DIR/server.ts" "$DIST_DIR/server.ts"
cp "$ROOT_DIR/mod.ts" "$DIST_DIR/mod.ts" 2>/dev/null || true

# Remove test files, UI source dirs (keep dist/), and node_modules from dist
find "$DIST_DIR" -name "*_test.ts" -o -name "*.test.ts" -o -name "*.bench.ts" | xargs rm -f 2>/dev/null || true
rm -rf "$DIST_DIR/src/ui/node_modules" 2>/dev/null || true
# Keep src/ui/dist/ (built HTML) but remove source viewer folders
find "$DIST_DIR/src/ui" -maxdepth 1 -type d ! -name "ui" ! -name "dist" ! -name "shared" ! -name "node_modules" -exec rm -rf {} + 2>/dev/null || true
rm -f "$DIST_DIR/src/ui/build-all.mjs" "$DIST_DIR/src/ui/vite.single.config.mjs" "$DIST_DIR/src/ui/package.json" "$DIST_DIR/src/ui/package-lock.json" 2>/dev/null || true

# Strip .ts extensions from relative imports → .js (Node ESM)
find "$DIST_DIR" -name "*.ts" -exec perl -pi -e \
  's/from "(\.[^"]*)\.ts"/from "$1.js"/g; s/import\("(\.[^"]*)\.ts"\)/import("$1.js")/g' \
  {} +

# Generate package.json for the intermediate Node workspace
cat > "$DIST_DIR/package.json" <<PKGJSON
{
  "name": "@casys/mcp-erpnext-build",
  "private": true,
  "version": "$VERSION",
  "description": "Intermediate build workspace for @casys/mcp-erpnext",
  "type": "module",
  "main": "server.ts",
  "types": "server.ts",
  "scripts": {
    "start": "tsx server.ts",
    "serve": "tsx server.ts --http --port=3012"
  },
  "dependencies": {},
  "devDependencies": {
    "esbuild": "^0.25.12",
    "tsx": "^4.20.6",
    "typescript": "^5.9.2"
  },
  "engines": {
    "node": ">=20.0.0"
  },
  "license": "MIT"
}
PKGJSON

# Copy README into the intermediate workspace
cp "$ROOT_DIR/README.md" "$DIST_DIR/README.md" 2>/dev/null || true

pushd "$DIST_DIR" >/dev/null
npm install --no-fund --no-audit
# Install @mcpview/server from npm: its npm build ships the same runtime
# selector as the JSR source, so the bundle stays Node-clean (no Deno.*).
# MCP_SERVER_OVERRIDE, MCP_COMPOSE_OVERRIDE and MCP_CONTRACTS_OVERRIDE let
# CI/local builds point at a tarball for pre-release end-to-end validation.
# @mcpview/compose brings the QuickJS engine (quickjs-emscripten) with it.
npm install --no-fund --no-audit \
  "${MCP_SERVER_OVERRIDE:-$(npm_spec @mcpview/server)}" \
  "${MCP_COMPOSE_OVERRIDE:-$(npm_spec @mcpview/compose)}" \
  "${MCP_CONTRACTS_OVERRIDE:-$(npm_spec @mcpview/contracts)}"
# Two bundles with the same settings: the server, and the worker in which Code
# Mode programs run (src/code-mode/sandbox.ts starts it as
# ./sandbox-worker.mjs beside the server bundle).
esbuild_bundle() {
  ./node_modules/.bin/esbuild "$1" \
    --bundle \
    --platform=node \
    --target=node20 \
    --format=esm \
    --outfile="$2" \
    --metafile="$3" \
    --external:node:* \
    --banner:js='import { createRequire } from "node:module"; const require = createRequire(import.meta.url);'
}
esbuild_bundle server.ts bin/mcp-erpnext.mjs esbuild-metafile.json
esbuild_bundle src/code-mode/sandbox-worker.ts bin/sandbox-worker.mjs esbuild-metafile-sandbox-worker.json
# The engine's WebAssembly file is found by URL at run time, so no bundler
# carries it: copy it next to the bundles under the name the engine expects.
# Resolved along the dependency chain: @mcpview/compose -> quickjs-emscripten
# -> @jitl/quickjs-wasmfile-release-sync.
WASM_SOURCE="$(node --input-type=module -e '
import { createRequire } from "node:module";
const fromHere = createRequire(process.cwd() + "/");
const compose = fromHere.resolve("@mcpview/compose/code-mode/sandbox");
const quickjs = createRequire(compose).resolve("quickjs-emscripten");
console.log(createRequire(quickjs).resolve("@jitl/quickjs-wasmfile-release-sync/wasm"));
')"
cp "$WASM_SOURCE" bin/emscripten-module.wasm
# What was copied and where it came from, for scripts/third-party-notices.mjs.
node --input-type=module -e '
import { relative } from "node:path";
console.log(JSON.stringify({
  version: 1,
  files: [{ file: "emscripten-module.wasm", from: relative(process.cwd(), process.argv[1]) }],
}, null, 2));
' "$WASM_SOURCE" > shipped-files.json
tmp_shebang="$(mktemp)"
printf '#!/usr/bin/env node\n' > "$tmp_shebang"
cat bin/mcp-erpnext.mjs >> "$tmp_shebang"
mv "$tmp_shebang" bin/mcp-erpnext.mjs
chmod 0755 bin/mcp-erpnext.mjs
cp -r src/ui/dist bin/ui-dist
cp -r "$ROOT_DIR/skills" bin/skills
cp "$ROOT_DIR/LICENSE" "$ROOT_DIR/THIRD_PARTY_NOTICES.txt" bin/
cp README.md bin/README.md 2>/dev/null || cp ../README.md bin/README.md 2>/dev/null || true

cat > bin/package.json <<PKGJSON
{
  "name": "@casys/mcp-erpnext",
  "version": "$VERSION",
  "description": "MCP server for ERPNext and Frappe: sales, stock, accounting, HR and project documents, with interactive viewers.",
  "type": "module",
  "bin": {
    "mcp-erpnext": "mcp-erpnext.mjs"
  },
  "files": [
    "LICENSE",
    "THIRD_PARTY_NOTICES.txt",
    "mcp-erpnext.mjs",
    "sandbox-worker.mjs",
    "emscripten-module.wasm",
    "ui-dist/**/*",
    "skills/**/*",
    "README.md"
  ],
  "keywords": [
    "mcp",
    "mcp-server",
    "model-context-protocol",
    "mcp-apps",
    "engineering-toolchain",
    "mcpview",
    "erp",
    "erpnext",
    "frappe",
    "deno",
    "typescript"
  ],
  "engines": {
    "node": ">=20.0.0"
  },
  "repository": {
    "type": "git",
    "url": "https://github.com/Casys-AI/mcp-erpnext"
  },
  "license": "MIT"
}
PKGJSON
popd >/dev/null

echo "[build-node] Done! Intermediate workspace: $DIST_DIR"
echo "[build-node] Publishable package: $DIST_DIR/bin"
echo ""
echo "Useful commands:"
echo "  node $DIST_DIR/bin/mcp-erpnext.mjs --http --port=3012"
echo "  cd $DIST_DIR/bin && npm pack"
