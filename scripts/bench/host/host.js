// The bench host page: a minimal MCP Apps host built on the SDK's AppBridge.
// What it shows is chosen in the URL (see scripts/bench/README.md):
//   ?preset=<name>            a built-in program run through the real `execute`
//   ?execute=<js>[&params=<json>]   your own program run through `execute`
//   ?viewer=<name>[&tool=&args=]    one viewer fed by one read-only tool call
// Every tool call goes to the real server through POST /rpc and is journaled
// there; the page adds what only a host sees (context updates, messages).
import {
  AppBridge,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import { PRESETS } from "./presets.ts";

const query = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const frame = $("frame");

const VIEWER_DEFAULTS = {
  "invoice-viewer": {
    tool: "erpnext_sales_invoice_get",
    args: { name: "ACC-SINV-2026-00007" },
  },
  "doclist-viewer": { tool: "erpnext_sales_invoice_list", args: { limit: 20 } },
  "doc-viewer": {
    tool: "erpnext_doc_get",
    args: { doctype: "Customer", name: "Northwind Demo Traders" },
  },
  "kanban-viewer": {
    tool: "erpnext_kanban_get_board",
    args: { doctype: "Task", limit: 20 },
  },
  "stock-viewer": { tool: "erpnext_stock_balance", args: { limit: 20 } },
  "funnel-viewer": { tool: "erpnext_sales_funnel", args: {} },
  "kpi-viewer": { tool: "erpnext_kpi_revenue", args: {} },
  "chart-viewer": { tool: "erpnext_revenue_trend", args: { months: 6 } },
};
const hostCapabilities = {
  serverTools: {},
  downloadFile: {},
  updateModelContext: { text: {}, resource: {} },
};

let bridge;
let mounted;
let resolveReady;
let rejectReady;
const ready = new Promise((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});
ready.catch(() => {});

function setState(state, note) {
  document.body.dataset.state = state;
  $("state").textContent = state;
  if (note !== undefined) $("note").textContent = note;
  bench.state = state;
}

function journal(kind, title, body) {
  const line = `${new Date().toISOString().slice(11, 23)} ${kind} ${title}`;
  $("log").textContent += line +
    (body === undefined ? "" : `\n${JSON.stringify(body, null, 1)}`) + "\n";
}

async function rpc(method, params = {}) {
  const response = await fetch("/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params }),
  });
  const body = await response.json();
  if (body.ok === false) {
    throw Object.assign(new Error(body.error.message), body.error);
  }
  if (body.error) {
    throw Object.assign(
      new Error(body.error.message ?? "RPC error"),
      body.error,
    );
  }
  return body.result;
}

/** What a host hands back to an app: a failed call is a result with isError, not an exception. */
async function callTool(name, args) {
  try {
    return await rpc("tools/call", { name, arguments: args });
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text", text: String(error.message) }],
    };
  }
}

const event = (kind, data) => {
  journal("event", kind, data);
  void rpc("bench/event", { kind, data }).catch(() => {});
};

const clip = (value, max = 4000) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}...` : text;
};

// The app under test reads document.visibilityState to decide whether to poll.
// A background browser tab reports "hidden", so the page reports "visible"
// unless ?visibility=real.
const VISIBILITY_SHIM =
  `<script>(()=>{const v=()=>window.__benchVisibility||"visible";` +
  `Object.defineProperty(document,"visibilityState",{configurable:true,get:v});` +
  `Object.defineProperty(document,"hidden",{configurable:true,get:()=>v()==="hidden"});})();</script>`;

function withShim(html) {
  if (query.get("visibility") === "real") return html;
  const head = html.search(/<head[^>]*>/i);
  if (head < 0) return VISIBILITY_SHIM + html;
  const end = html.indexOf(">", head) + 1;
  return html.slice(0, end) + VISIBILITY_SHIM + html.slice(end);
}

function hostContext() {
  return {
    theme: query.get("theme") === "dark" ? "dark" : "light",
    locale: query.get("locale") ?? "en-US",
    displayMode: "inline",
    containerDimensions: {
      width: frame.clientWidth,
      height: frame.clientHeight,
    },
  };
}

async function mount(uri, toolArguments, toolResult) {
  const html = (await rpc("resources/read", { uri })).contents?.[0]?.text;
  if (!html) throw new Error(`The server returned no HTML for ${uri}`);
  if (bridge) await bridge.close().catch(() => {});
  frame.hidden = false;
  frame.style.height = `${Number(query.get("height")) || 760}px`;
  frame.src = "about:blank";
  bridge = new AppBridge(
    null,
    { name: "mcp-erpnext bench host", version: "1" },
    hostCapabilities,
    {
      hostContext: hostContext(),
    },
  );
  const delivered = new Promise((resolve) => {
    bridge.oninitialized = () => {
      journal("host", "ui/initialized");
      void (async () => {
        await bridge.sendToolInput({ arguments: toolArguments });
        await bridge.sendToolResult(toolResult);
        resolve();
      })();
    };
  });
  bridge.oncalltool = async (params) => {
    journal("tool", params.name, params.arguments);
    return await callTool(params.name, params.arguments ?? {});
  };
  bridge.onupdatemodelcontext = async (params) => {
    event("model-context", {
      content: params.content?.map((block) => ({
        type: block.type,
        text: clip(block.text ?? block.resource ?? ""),
      })),
    });
    return {};
  };
  bridge.onmessage = async (params) => {
    event("message", {
      refused: "no model is connected",
      content: clip(params.content),
    });
    return { isError: true };
  };
  bridge.onopenlink = async (params) => {
    event("open-link", { url: params.url });
    return {};
  };
  bridge.ondownloadfile = async (params) => {
    event("download", {
      files: params.contents?.map((c) => ({
        type: c.type,
        uri: c.resource?.uri ?? c.uri,
      })),
    });
    return {};
  };
  bridge.onloggingmessage = (params) => {
    if (params.level === "error" || params.level === "warning") {
      event("app-log", { level: params.level, data: clip(params.data) });
    }
  };
  bridge.onsizechange = () => {};
  await bridge.connect(
    new PostMessageTransport(frame.contentWindow, frame.contentWindow),
  );
  frame.srcdoc = withShim(html);
  await delivered;
  mounted = { uri };
}

function showMenu() {
  const menu = $("menu");
  menu.hidden = false;
  const link = (search, label) =>
    `<li><a href="?${search}"><code>?${search}</code></a> ${label}</li>`;
  menu.innerHTML =
    `<p>Choose what to show in the URL.</p><h3>Code Mode app (the real <code>execute</code> tool)</h3><ul>${
      Object.entries(PRESETS).map(([name, p]) =>
        link(`preset=${name}`, p.description)
      ).join("")
    }</ul><h3>One viewer</h3><ul>${
      Object.keys(VIEWER_DEFAULTS).map((name) => link(`viewer=${name}`, ""))
        .join("")
    }</ul><p>Also <code>?execute=&lt;js&gt;&amp;params=&lt;json&gt;</code>, <code>&amp;theme=dark</code>, <code>&amp;visibility=real</code>.</p>`;
  $("mode").textContent = "no view selected";
  setState("idle");
  resolveReady({ state: "idle" });
}

async function run() {
  const preset = query.get("preset");
  const execute = query.get("execute");
  const viewer = query.get("viewer");
  if (!preset && !execute && !viewer) return showMenu();
  if (preset && !PRESETS[preset]) {
    throw Object.assign(new Error(`Unknown preset ${preset}`), {
      code: "HOST_UNKNOWN_PRESET",
      context: { presets: Object.keys(PRESETS) },
    });
  }
  if (viewer) {
    const defaults = VIEWER_DEFAULTS[viewer];
    if (!defaults && !query.get("tool")) {
      throw Object.assign(new Error(`Unknown viewer ${viewer}`), {
        code: "HOST_UNKNOWN_VIEWER",
        context: { viewers: Object.keys(VIEWER_DEFAULTS) },
      });
    }
    const tool = query.get("tool") ?? defaults.tool;
    const args = query.get("args")
      ? JSON.parse(query.get("args"))
      : defaults.args;
    $("mode").textContent = `viewer ${viewer} <- ${tool}`;
    const catalogue = await rpc("tools/list");
    const declared = catalogue.tools.find((t) => t.name === tool);
    if (declared?.annotations?.readOnlyHint !== true) {
      throw Object.assign(new Error(`${tool} is not a read-only tool`), {
        code: "HOST_NOT_READ_ONLY",
        context: { tool },
      });
    }
    const result = await callTool(tool, args);
    if (result.isError) {
      throw Object.assign(
        new Error(clip(result.content?.[0]?.text ?? "tool failed", 500)),
        { code: "HOST_INITIAL_READ_FAILED", context: { tool } },
      );
    }
    await mount(`ui://mcp-erpnext/${viewer}`, args, result);
    return;
  }
  const program = execute ?? PRESETS[preset].code;
  const params = query.get("params")
    ? JSON.parse(query.get("params"))
    : Object.fromEntries(
      Object.keys(PRESETS[preset]?.params ?? {}).map((
        key,
      ) => [key, query.get(key) ?? PRESETS[preset].params[key]]),
    );
  $("mode").textContent = `code mode ${
    preset ? `preset ${preset}` : "custom program"
  }`;
  const catalogue = await rpc("tools/list");
  const uri = catalogue.tools.find((t) => t.name === "execute")?._meta?.ui
    ?.resourceUri;
  if (!uri) {
    throw Object.assign(
      new Error("The server declares no view for `execute`"),
      { code: "HOST_NO_EXECUTE_VIEW" },
    );
  }
  const args = {
    code: program,
    ...(Object.keys(params).length ? { params } : {}),
  };
  const result = await callTool("execute", args);
  if (result.isError) {
    throw Object.assign(
      new Error(clip(result.content?.[0]?.text ?? "execute failed", 500)),
      { code: "HOST_EXECUTE_FAILED" },
    );
  }
  await mount(uri, args, result);
}

const inView = () => frame.contentDocument;
const bench = {
  state: "loading",
  error: null,
  ready,
  /** Visible text of the app. */
  text: () => (inView()?.body?.innerText ?? "").replace(/\s+/g, " ").trim(),
  buttons: () =>
    [...(inView()?.querySelectorAll("button, [role=button]") ?? [])].map((
      b,
    ) => ({
      text: b.innerText.trim(),
      disabled: b.disabled === true ||
        b.getAttribute("aria-disabled") === "true",
    })),
  /** Click the first enabled button/link whose text contains `label` (case-insensitive). */
  click(label) {
    const wanted = label.toLowerCase();
    const target = [
      ...(inView()?.querySelectorAll(
        "button, [role=button], a, tr, [role=row]",
      ) ?? []),
    ]
      .find((el) =>
        el.innerText.toLowerCase().includes(wanted) && el.disabled !== true
      );
    target?.click();
    return Boolean(target);
  },
  /** Fire the window `focus` trigger the viewers read on. */
  focus: () =>
    frame.contentWindow?.dispatchEvent(new frame.contentWindow.Event("focus")),
  /** Report the app's document as "visible" or "hidden" (unless ?visibility=real). */
  visibility(value) {
    frame.contentWindow.__benchVisibility = value;
    inView().dispatchEvent(new frame.contentWindow.Event("visibilitychange"));
  },
  reload: () => location.reload(),
  /** Resolve with the app's text once it matches, or reject on timeout. */
  waitForText(pattern, timeoutMs = 20000) {
    const test = pattern instanceof RegExp
      ? (t) => pattern.test(t)
      : (t) => t.includes(pattern);
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const text = bench.text();
        if (test(text)) {
          clearInterval(timer);
          resolve(text);
        } else if (Date.now() - started > timeoutMs) {
          clearInterval(timer);
          reject(
            new Error(
              `Text not seen within ${timeoutMs} ms; last text: ${
                text.slice(0, 300)
              }`,
            ),
          );
        }
      }, 100);
    });
  },
};
globalThis.bench = bench;

try {
  await run();
  if (!mounted) {
    // idle (menu) already resolved
  } else {
    setState("ready", mounted.uri);
    resolveReady({ state: "ready", uri: mounted.uri });
  }
} catch (error) {
  bench.error = {
    code: error.code ?? "HOST_ERROR",
    message: error.message,
    context: error.context ?? {},
    recovery: error.recovery ??
      "see the host journal and the control API /control/calls",
  };
  $("failure").hidden = false;
  $("failure").textContent = JSON.stringify(bench.error, null, 2);
  setState("error", error.message);
  rejectReady(error);
}
