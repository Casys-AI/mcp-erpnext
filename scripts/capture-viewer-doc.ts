/// <reference lib="deno.ns" />

/**
 * Capture docs/assets/<view>.png from the built viewer bundles through a
 * documentation host, so the README images are reproducible: the recorded tool
 * results in docs/fixtures/<view>.json, the MCP Apps handshake, one viewport
 * width, headless Chrome.
 *
 * Usage: deno task capture:docs   (after deno task ui:build)
 *   VIEWS       comma-separated view names to capture (default: all)
 *   CHROME_BIN  headless-capable Chrome binary (default: local Chrome)
 *   FFMPEG_BIN  ffmpeg; the PNG is re-encoded deterministically
 */

import { dirname, fromFileUrl, join } from "@std/path";
import { DOC_SEED_DATE } from "./doc-seed.ts";

const root = dirname(dirname(fromFileUrl(import.meta.url)));
const fixtureDirectory = join(root, "docs/fixtures");
const assetDirectory = join(root, "docs/assets");
/**
 * CSS width and device scale factor per view. Every PNG is about 1440 to 1600 px
 * wide. The kanban board needs 1340 CSS px for six columns of at least 220 px,
 * so it is shot at scale 1.19 to get a 1600 px PNG with larger text.
 */
const FRAME = { width: 720, scale: 2 };
const FRAMES: Record<string, { width: number; scale: number }> = {
  "kanban-viewer": { width: 1340, scale: 1.19 },
};
const MAX_HEIGHT = 2400;
const TOOL_DEADLINE_MS = 60_000;

const VIEWS = [
  "doclist-viewer",
  "invoice-viewer",
  "stock-viewer",
  "chart-viewer",
  "kanban-viewer",
  "funnel-viewer",
] as const;

interface Fixture {
  readonly view: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly result: Record<string, unknown>;
}

const requested = (Deno.env.get("VIEWS") ?? VIEWS.join(","))
  .split(",").map((name) => name.trim()).filter(Boolean);
for (const view of requested) {
  if (!(VIEWS as readonly string[]).includes(view)) {
    throw new Error(
      `CAPTURE_UNKNOWN_VIEW ${view} — one of ${VIEWS.join(", ")}`,
    );
  }
}

const chrome = await findExecutable([
  Deno.env.get("CHROME_BIN"),
  "/opt/homebrew/bin/chrome-headless-shell",
  "/usr/local/bin/chrome-headless-shell",
  "/usr/bin/chrome-headless-shell",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
], "CHROME_BIN");
const ffmpeg = await findExecutable([
  Deno.env.get("FFMPEG_BIN"),
  "/opt/homebrew/bin/ffmpeg",
  "/usr/local/bin/ffmpeg",
  "/usr/bin/ffmpeg",
]);

await Deno.mkdir(assetDirectory, { recursive: true });
for (const view of requested) await capture(view);

async function capture(view: string): Promise<void> {
  const bundlePath = join(root, "src/ui/dist", view, "index.html");
  const fixturePath = join(fixtureDirectory, `${view}.json`);
  const viewerHtml = await Deno.readTextFile(bundlePath).catch(() => {
    throw new Error(
      `CAPTURE_INPUT_MISSING src/ui/dist/${view}/index.html — run deno task ui:build`,
    );
  });
  const fixture: Fixture = JSON.parse(
    await Deno.readTextFile(fixturePath).catch(() => {
      throw new Error(
        `CAPTURE_INPUT_MISSING docs/fixtures/${view}.json — run deno task capture:record`,
      );
    }),
  );
  const frame = FRAMES[view] ?? FRAME;
  const hostHtml = documentationHostHtml(fixture, frame.width);

  let resolvePort!: (port: number) => void;
  const listening = new Promise<number>((resolve) => resolvePort = resolve);
  const server = Deno.serve(
    {
      hostname: "127.0.0.1",
      port: 0,
      onListen: ({ port }) => resolvePort(port),
    },
    (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/viewer") {
        return html(withFrozenClock(viewerHtml));
      }
      if (pathname === "/") return html(hostHtml);
      return new Response("Not found", { status: 404 });
    },
  );
  const port = await listening;
  const temporaryDirectory = await Deno.makeTempDir({
    prefix: "mcp-erpnext-doc-capture-",
  });
  const outputPath = join(assetDirectory, `${view}.png`);
  try {
    const url = `http://127.0.0.1:${port}/`;
    // Pass 1: the host records the height the viewer asks for.
    const dom = await run(chrome, [
      ...chromeFlags(frame, MAX_HEIGHT),
      "--dump-dom",
      url,
    ]);
    const height = Number(/data-content-height="(\d+)"/.exec(dom)?.[1]);
    if (!Number.isFinite(height) || height < 120) {
      throw new Error(
        `CAPTURE_VIEW_EMPTY ${view} reported no content height; the viewer did not render`,
      );
    }
    // Pass 2: the screenshot is cropped to that height.
    const rawScreenshot = join(temporaryDirectory, "raw.png");
    await run(chrome, [
      ...chromeFlags(frame, Math.min(height, MAX_HEIGHT)),
      `--screenshot=${rawScreenshot}`,
      url,
    ]);
    await run(ffmpeg, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      rawScreenshot,
      "-compression_level",
      "9",
      "-pred",
      "mixed",
      outputPath,
    ]);
    const { size } = await Deno.stat(outputPath);
    console.log(
      `[capture:docs] wrote ${outputPath} (${(size / 1024).toFixed(1)} KiB)`,
    );
  } finally {
    await server.shutdown();
    await Deno.remove(temporaryDirectory, { recursive: true });
  }
}

/**
 * The scenario is dated DOC_SEED_DATE. Views that compute "days overdue" read
 * the clock, so the viewer page runs with Date fixed at noon UTC of that day:
 * the capture is the same on every day.
 */
function withFrozenClock(viewerHtml: string): string {
  const fixed = Date.parse(`${DOC_SEED_DATE}T12:00:00Z`);
  const shim = `<script>(function(){var f=${fixed},R=Date;function D(){` +
    `var a=arguments;if(!(this instanceof D))return new R(f).toString();` +
    `return a.length?new (Function.prototype.bind.apply(R,[null].concat([].slice.call(a))))():new R(f)}` +
    `D.prototype=R.prototype;D.UTC=R.UTC;D.parse=R.parse;D.now=function(){return f};` +
    `window.Date=D})();</script>`;
  return viewerHtml.includes("<head>")
    ? viewerHtml.replace("<head>", `<head>${shim}`)
    : shim + viewerHtml;
}

function html(body: string): Response {
  return new Response(body, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function chromeFlags(
  frame: { width: number; scale: number },
  height: number,
): string[] {
  return [
    "--headless=new",
    "--disable-background-networking",
    // The sandboxed App frame must share the page's renderer: in its own
    // process the handshake round-trip escapes the virtual-time budget.
    "--disable-features=IsolateSandboxedIframes",
    "--force-color-profile=srgb",
    `--force-device-scale-factor=${frame.scale}`,
    "--hide-scrollbars",
    // Locale-sensitive formatting must not follow the capturing machine.
    "--lang=en-US",
    "--run-all-compositor-stages-before-draw",
    "--timeout=10000",
    "--virtual-time-budget=10000",
    `--window-size=${frame.width},${height}`,
  ];
}

/**
 * A minimal MCP Apps host: answers ui/initialize, delivers the recorded tool
 * result, answers a repeat of the same tool call with the same result, and
 * resizes the frame to the height the viewer asks for.
 */
function documentationHostHtml(fixture: Fixture, width: number): string {
  const serialized = JSON.stringify({
    tool: fixture.tool,
    arguments: fixture.arguments,
    result: fixture.result,
  }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>mcp-erpnext viewer</title>
    <style>
      html, body { width: 100%; margin: 0; overflow: hidden; background: #ffffff; }
      iframe { display: block; width: 100%; height: 600px; border: 0; background: transparent; }
    </style>
  </head>
  <body>
    <iframe id="viewer" sandbox="allow-scripts" src="/viewer" title="viewer"></iframe>
    <script>
      const recorded = ${serialized};
      const frame = document.getElementById("viewer");
      const post = (value) => frame.contentWindow.postMessage(value, "*");
      window.addEventListener("message", (event) => {
        if (event.source !== frame.contentWindow || !event.data || event.data.jsonrpc !== "2.0") return;
        const message = event.data;
        if (message.method === "ui/initialize") {
          post({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: "2026-01-26",
              hostInfo: { name: "mcp-erpnext-doc-capture-host", version: "1.0.0" },
              hostCapabilities: {},
              hostContext: {
                theme: "light",
                displayMode: "inline",
                availableDisplayModes: ["inline"],
                locale: "en-US",
                platform: "web",
                containerDimensions: { width: ${width}, maxHeight: ${MAX_HEIGHT} },
              },
            },
          });
          return;
        }
        if (message.method === "ui/notifications/initialized") {
          post({
            jsonrpc: "2.0",
            method: "ui/notifications/tool-input",
            params: { arguments: recorded.arguments },
          });
          post({
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: recorded.result,
          });
          return;
        }
        if (message.method === "ui/notifications/size-changed") {
          const height = Math.ceil(message.params && message.params.height || 0);
          if (height > 0) {
            frame.style.height = height + "px";
            document.documentElement.setAttribute("data-content-height", String(height));
          }
          return;
        }
        if (message.method === "tools/call" && message.params && message.params.name === recorded.tool) {
          post({ jsonrpc: "2.0", id: message.id, result: recorded.result });
          return;
        }
        if (Object.prototype.hasOwnProperty.call(message, "id")) {
          post({ jsonrpc: "2.0", id: message.id, result: {} });
        }
      });
    </script>
  </body>
</html>`;
}

async function findExecutable(
  candidates: readonly (string | undefined)[],
  variable = "FFMPEG_BIN",
): Promise<string> {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if ((await Deno.stat(candidate)).isFile) return candidate;
    } catch {
      // Try the next documented local executable.
    }
  }
  throw new Error(`CAPTURE_TOOL_MISSING set ${variable} to a local executable`);
}

async function run(command: string, args: readonly string[]): Promise<string> {
  const result = await new Deno.Command(command, {
    args: [...args],
    stdout: "piped",
    stderr: "piped",
    signal: AbortSignal.timeout(TOOL_DEADLINE_MS),
  }).output();
  if (result.success) return new TextDecoder().decode(result.stdout);
  throw new Error(
    `CAPTURE_TOOL_FAILED ${command} exited ${result.code}: ${
      new TextDecoder().decode(result.stderr).slice(-500)
    }`,
  );
}
