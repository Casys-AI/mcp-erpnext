English | [繁體中文](README.zh-TW.md)

# @casys/mcp-erpnext

[![JSR](https://jsr.io/badges/@casys/mcp-erpnext)](https://jsr.io/@casys/mcp-erpnext)
[![npm](https://img.shields.io/npm/v/@casys/mcp-erpnext?logo=npm&color=cb3837)](https://www.npmjs.com/package/@casys/mcp-erpnext)
[![CI](https://github.com/Casys-AI/mcp-erpnext/actions/workflows/test.yml/badge.svg)](https://github.com/Casys-AI/mcp-erpnext/actions/workflows/test.yml)
[![MCP](https://img.shields.io/badge/MCP-server-1f6feb?logo=modelcontextprotocol&logoColor=white)](https://modelcontextprotocol.io)
[![M8ven Score](https://m8ven.ai/badge/mcp/casys-ai-mcp-erpnext-1kev4k)](https://m8ven.ai/mcp/casys-ai-mcp-erpnext-1kev4k)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Let any MCP-compatible AI agent operate your [ERPNext](https://erpnext.com) /
Frappe instance — documents, workflows, and interactive viewers inside the host
(Claude Desktop, Claude Code, VS Code Copilot, or custom).

Works with **self-hosted** and **ERPNext Cloud** (frappe.cloud) instances.

> Built on **[@mcpview/server](https://github.com/mcpview/mcpview)** — the MCP
> server framework (concurrency, auth, MCP Apps, observability) that powers this
> project. See [mcpview.dev](https://mcpview.dev).

> **Two server modes — Standard (default) and opt-in Code Mode.** By default,
> `@casys/mcp-erpnext` exposes the full typed `erpnext_*` tool catalog directly
> (`--mode=standard`), fully backwards-compatible with every MCP host. To opt in
> to **Code Mode**, pass `--mode=code-mode` (or set `ERPNEXT_MODE=code-mode`) to
> expose a single `execute` tool backed by a QuickJS worker sandbox, Compose
> multi-panel dashboards, saved parameterized snippets, and explicit write
> confirmations.
>
> Both npm and JSR include the optional
> [ERPNext Code Mode skill](skills/erpnext-code-mode/SKILL.md) to teach your LLM
> how to discover operations, compose linked dashboards, and save or replay
> snippets across chats. See [Code Mode (opt-in)](#code-mode-opt-in) and
> [how to install the skill](#install-the-code-mode-skill).

## Screenshots

Interactive viewers rendered inside an MCP host, driven entirely by tool
results.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/doclist-viewer.png" alt="Document list viewer with chip filters and inline detail" width="100%"><br>
      <sub><b>doclist-viewer</b> — any DocType as a sortable table with chip filters and an inline detail panel</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/invoice-viewer.png" alt="Invoice viewer with line items and actions" width="100%"><br>
      <sub><b>invoice-viewer</b> — invoice with parties, line items, item drill-down and Submit/Cancel/Payments</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/funnel-viewer.png" alt="Sales funnel viewer" width="100%"><br>
      <sub><b>funnel-viewer</b> — Lead → Opportunity → Quotation → Order with conversion rates</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/kpi-viewer.png" alt="KPI viewer with sparkline" width="100%"><br>
      <sub><b>kpi-viewer</b> — big-number KPI with delta vs last period and a sparkline</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/chart-viewer.png" alt="Chart viewer" width="100%"><br>
      <sub><b>chart-viewer</b> — universal Recharts renderer (here: stock levels)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/stock-viewer.png" alt="Stock balance viewer" width="100%"><br>
      <sub><b>stock-viewer</b> — stock balance with color-coded quantity badges</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/kanban-viewer.png" alt="Read-write kanban board" width="100%"><br>
      <sub><b>kanban-viewer</b> — read-write board (Task / Opportunity / Issue) with inline edit</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/profit-loss.png" alt="Profit and loss composed chart" width="100%"><br>
      <sub><b>chart-viewer</b> — composed dual-axis chart (here: profit &amp; loss)</sub>
    </td>
  </tr>
</table>

## Releases

See the
[latest release](https://github.com/Casys-AI/mcp-erpnext/releases/latest) for
the current version's highlights and the [CHANGELOG](CHANGELOG.md) for the full
release history.

## Documentation

Organised by what you are doing, following [Diátaxis](https://diataxis.fr):

|                                       |                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Learning** — never used this before | [Your first tool call](docs/tutorial-first-tool-call.md) — from nothing to a working response in four steps                                                                                                                                                                                                                                       |
| **Doing** — you have a specific goal  | [Seed a blank ERPNext instance](docs/fresh-instance-setup.md) · [Run the HTTP server](docs/http-deployment.md) · [Set up OAuth](docs/oauth-setup.md) · [Migrate from 3.0 to 3.1](docs/migration-3.0-to-3.1.md) · [Migrate to 2026-07-28](docs/migration-mcp-spec-2026-07-28.md) · [Test the viewers without credentials](scripts/bench/README.md) |
| **Looking something up**              | [Tools](docs/tools.md) · [Environment variables](docs/environment-variables.md) · [DocType coverage](docs/coverage.md)                                                                                                                                                                                                                            |
| **Understanding why**                 | [Concepts](docs/concepts.md) — link resolution, transports, MRTR, and which cache does what · [ERPNext quirks](docs/erpnext-quirks.md)                                                                                                                                                                                                            |

## Quick Start

### Prerequisites

Generate API credentials in ERPNext:

1. Login to ERPNext → top-right menu → **My Settings**
2. Section **API Access** → **Generate Keys**
3. Copy `API Key` and `API Secret`

### Claude Desktop / Claude Code (npm)

```json
{
  "mcpServers": {
    "erpnext": {
      "command": "npx",
      "args": ["-y", "@casys/mcp-erpnext"],
      "env": {
        "ERPNEXT_URL": "http://localhost:8000",
        "ERPNEXT_API_KEY": "your-api-key",
        "ERPNEXT_API_SECRET": "your-api-secret"
      }
    }
  }
}
```

> **Works with ERPNext Cloud** — set `ERPNEXT_URL` to your Frappe Cloud URL
> (e.g. `https://mycompany.erpnext.com` or `https://mysite.frappe.cloud`). API
> key authentication works the same way on self-hosted and cloud instances.

### VS Code Copilot

Add to `.vscode/mcp.json`:

```json
{
  "servers": {
    "erpnext": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@casys/mcp-erpnext"],
      "env": {
        "ERPNEXT_URL": "http://localhost:8000",
        "ERPNEXT_API_KEY": "your-api-key",
        "ERPNEXT_API_SECRET": "your-api-secret"
      }
    }
  }
}
```

### Deno (stdio)

```json
{
  "mcpServers": {
    "erpnext": {
      "command": "deno",
      "args": ["run", "--allow-all", "server.ts"],
      "env": {
        "ERPNEXT_URL": "http://localhost:8000",
        "ERPNEXT_API_KEY": "your-api-key",
        "ERPNEXT_API_SECRET": "your-api-secret"
      }
    }
  }
}
```

### HTTP mode

For a shared, always-on server rather than one process per client:
[how to run the HTTP server](docs/http-deployment.md). Note it is breaking for
pre-2026 HTTP clients in 3.0.0.

Every HTTP route (including `OPTIONS` and `/health`) checks the `Host` and
`Origin` headers:

- A request without `Origin` (Claude Code, Codex, hubs, scripts, `curl`) needs
  no configuration. A request with an `Origin` (including `null`) must match
  `MCP_HTTP_ALLOWED_ORIGINS`, otherwise `403 HTTP_ORIGIN_REJECTED`. When the
  server listens on loopback, loopback origins (`http(s)://localhost`,
  `127.0.0.1`, `[::1]`, any port) are also accepted.
- `Host` is checked only when no MCP auth is configured (DNS rebinding cannot
  carry a bearer token). It must then be `localhost`, `127.0.0.1`, `[::1]` (with
  or without the listening port), the bind hostname, or an entry of
  `MCP_HTTP_ALLOWED_HOSTS`; anything else gets `403 HTTP_HOST_REJECTED`. With
  auth, clients may use any name (Docker service, internal DNS, proxy).
- CORS is off by default. It is enabled only for the origins listed in
  `MCP_HTTP_ALLOWED_ORIGINS`, never `*`.
- Binding a non-loopback hostname (e.g. `--hostname=0.0.0.0`) without
  authentication (`MCP_AUTH_TOKEN(S)` or `MCP_OAUTH_JWKS_URL`) is refused at
  startup (`HTTP_AUTH_REQUIRED`) unless `MCP_HTTP_ALLOW_UNAUTHENTICATED=true`.

```bash
MCP_HTTP_ALLOWED_ORIGINS=https://chat.example.com \
  deno run --allow-all server.ts --http --port=7654
```

Docker: the container binds `0.0.0.0`, so set `MCP_AUTH_TOKEN` together with
`MCP_AUTH_RESOURCE` (the public URL of `/mcp`, required alongside any auth
variable) in `.env` (recommended), or `MCP_HTTP_ALLOW_UNAUTHENTICATED=true`.
With a token, other containers can reach it by any name. Without auth, add the
names they use (e.g. `mcp-erpnext:7654`) to `MCP_HTTP_ALLOWED_HOSTS`. The
built-in healthcheck (`Host: 127.0.0.1:7654`, no `Origin`) keeps working.

### Code Mode (opt-in)

Standard mode (`--mode=standard`) is the default and exposes the full
`erpnext_*` tool catalog with zero sandbox startup overhead.

Opt in to **Code Mode** with `--mode=code-mode` (or `ERPNEXT_MODE=code-mode` in
`env`):

```json
{
  "mcpServers": {
    "erpnext": {
      "command": "npx",
      "args": ["-y", "@casys/mcp-erpnext", "--mode=code-mode"],
      "env": {
        "ERPNEXT_URL": "http://localhost:8000",
        "ERPNEXT_API_KEY": "your-api-key",
        "ERPNEXT_API_SECRET": "your-api-secret"
      }
    }
  }
}
```

In Code Mode, the server exposes a single `execute` tool to the LLM. Programs
run inside an isolated QuickJS worker (`@mcpview/compose`), can compose linked
multi-panel dashboards (`erp.panel` / `erp.sync`), save and replay parameterized
snippets across chats (ask “Save this for Monday”, “Show my snippets”, or “Run
my Monday invoice list at €3,000”), and require explicit user confirmation
before writing to ERPNext.

### Install the Code Mode skill

Both npm and JSR include the optional skill at
`skills/erpnext-code-mode/SKILL.md`.

**ChatGPT web.** In Plugins, choose **Add custom MCP server**, enter your HTTP
server's HTTPS `/mcp` URL (started with `--mode=code-mode` or
`ERPNEXT_MODE=code-mode`), then create and install the plugin. See
[ChatGPT MCP connection setup](https://developers.openai.com/api/docs/guides/custom-mcp-server).

In the **Skills** tab, choose **Create → Upload from your computer** and import
the packaged `SKILL.md` or `erpnext-code-mode-skill.zip` from the matching
[GitHub release](https://github.com/Casys-AI/mcp-erpnext/releases). See
[Skills in ChatGPT](https://help.openai.com/en/articles/20001066-skills-in-chatgpt).

**Local clients that support Agent Skills.** In your project directory, use the
Vercel Skills CLI. The example installs the skill for Codex. Set `-a` to your
client's ID for other supported clients. See the
[Skills CLI reference](https://github.com/vercel-labs/skills/blob/main/docs/commands.md).

```sh
npm install -D @casys/mcp-erpnext
npx --yes skills add ./node_modules/@casys/mcp-erpnext/skills/erpnext-code-mode -a codex -y
```

### Category filtering

Load only the categories you need:

```bash
npx -y @casys/mcp-erpnext --categories=sales,inventory
```

Category and individual-tool exclusions are also supported, with
environment-variable equivalents:

```bash
deno run -A server.ts --categories=sales,inventory,operations --exclude-tools=erpnext_file_upload,erpnext_doc_delete
```

CLI values override `ERPNEXT_CATEGORIES`, `ERPNEXT_EXCLUDE_CATEGORIES`, and
`ERPNEXT_EXCLUDE_TOOLS` individually. Excluded tools disappear from calls,
viewer actions, and cache warm-up. Use `--flag=value`; invalid exclusions or an
empty server selection fail startup. Full rules:
[tool selection](docs/environment-variables.md#tool-selection).

## Fresh Instance Setup

A blank ERPNext instance has no master data, so business tools fail validation
until it exists. See
[Seed a blank ERPNext instance](docs/fresh-instance-setup.md).

## UI Viewers

Nine interactive [MCP Apps](https://github.com/modelcontextprotocol/ext-apps)
viewers, registered as `ui://mcp-erpnext/{name}`:

| Viewer                | Description                                                      | Interactive Features                                                                          |
| --------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `doc-viewer`          | Generic ERPNext document with fields and child tables            | Capability-gated attachments, typed navigation, guarded Submit/Cancel, and raw JSON fallback. |
| `doclist-viewer`      | Generic document table with sort, filter, pagination, CSV export | Inline details, typed nested navigation, Submit/Cancel, and compact status filters.           |
| `invoice-viewer`      | Sales Orders, Sales Invoices, and Quotations with line totals    | Item, stock, party, and payment navigation plus guarded Submit/Cancel actions.                |
| `stock-viewer`        | Stock balance table with color-coded qty badges                  | Item details, recent movements, stock charts, and stock-entry navigation.                     |
| `chart-viewer`        | Universal chart renderer (12 types via Recharts)                 | Exact point/series navigation and active-context selection across simple and composed charts. |
| `kanban-viewer`       | Read-write kanban for Task, Opportunity, Issue                   | Drag-and-drop, inline editing, serialized saves, and typed related-document navigation.       |
| `kpi-viewer`          | Big number card with delta, sparkline, trend                     | Number and trend navigation with bounded active-context selection.                            |
| `funnel-viewer`       | Trapezoid sales funnel with conversion rates                     | Period-aware stage navigation and bounded active-context selection.                           |
| `buy-evidence-viewer` | Immutable sealed Buy evidence (recorded session only)            | Complete, partial, unresolved, and unavailable projections; no live ERP refresh or mutation.  |

Viewers and Buy result fields use the host locale: English, French, Simplified
Chinese, Traditional Chinese, Hindi, Bengali, Tamil and Urdu. Chinese script
tags take precedence over region tags; `zh-TW`, `zh-HK` and `zh-MO` select
Traditional Chinese when no script is specified. Urdu uses right-to-left
document direction, and a later host locale change updates the language and
direction without reloading the viewer. App-level waiting and rejection screens
retain English labels in 3.2; host-context support for those shared surface
screens remains an upstream MCP View follow-up.

### Navigation and active context

All nine viewers share a zero-latency interaction model:

- **Primary click / tap (0 ms)**: opens inline details, drills down, or syncs a
  linked Compose panel immediately — no double-click delay. A leading chevron
  marks inline-expandable rows; a lateral arrow (`→`) marks rows synced with a
  sibling Compose panel.
- **Selection Mode (`Browse` / `Select`)**: flip the compact header switch from
  `Browse` to `Select` to turn every click, tap, `Enter`, and `Space` into an
  immediate context pin/unpin without opening details. Press `Escape` (or flip
  the switch back to `Browse`) to exit.
- **Direct shortcuts**: `Cmd/Ctrl+click` (0 ms), marquee rectangle drag across
  rows/bars/cards, `Shift+Space`, or touch long-press. Items with no drill
  action (such as a document/invoice title or chart title) toggle directly on a
  single click; opened Kanban card modals also keep a compact `+ Context`
  action.

Viewers use the capabilities announced by the host:

- `serverTools` opens typed list, record, and chart targets inside the current
  viewer through `app.callServerTool()`. Back and breadcrumb navigation restore
  the state of each level.
- `downloadFile` lets the host confirm and save an attachment returned as a
  bounded embedded resource. The server also requires the MCP client to announce
  the MCP Apps extension and HTML MIME type before serving file bytes. The
  viewer never opens an ERPNext file URL directly.
- `updateModelContext` sends a bounded snapshot of the pins. In Compose, the
  snapshot includes the contributions from the active panels. Users can remove a
  pin or clear the basket. When a group exceeds the supported projection, the
  viewer reports how many of the selected records are represented.
- `message.text` keeps `app.sendMessage()` as a conversational fallback when
  direct navigation or context replacement is unavailable.
- Without these capabilities, local inspection remains available and unsupported
  remote actions are omitted.
- The Buy evidence viewer is recorded-session only. It does not call server
  tools, refresh live documents, or mutate ERP state.

The server supplies typed navigation metadata and the exact `_availableTools`
allowed for each viewer, so category-filtered deployments do not expose tools
that are not loaded.

### Refresh model

Viewers revalidate on focus, every 15 seconds while visible (silently, and never
during a write, a drag, an upload, an open confirmation or typing), and through
their refresh control. Mutations use an explicit read-only request to fetch
committed state; a mutating tool is never replayed automatically. Overlapping or
stale responses are ignored when a newer host payload or mutation has already
won. A confirmed document change marks every potentially derived snapshot in the
current navigation stack as stale; each marker is removed only when that surface
has actually been read again. Separate MCP Apps are not synchronized
automatically in 3.2.

### Building UI viewers

```bash
cd src/ui
npm ci
node build-all.mjs
```

For local iteration, run `deno task ui:dev-host` from the repository root. The
[local test host](src/ui/dev-host/README.md) uses the actual local MCP server
and its built viewers, rebuilding and reloading them without restarting the
desktop client. Open `http://127.0.0.1:5177/?viewer=doclist` for the real
Company list. The host records viewer context updates but has no connected model
or conversation; model consumption and conversational actions require a desktop
host check.

To check the viewers without ERPNext credentials (an agent, CI), run
`deno task bench` instead: it serves the real server and viewers against a fake
ERPNext with a control API. See the [live test bench](scripts/bench/README.md).

## Buy evidence capture

**One** read-only tool and **one** recorded App. They do not purchase, create a
BOM/RFQ/PO, refresh live documents, replace generic ERP viewers, or qualify a
live ERPNext instance.

- Tool: `erpnext_buy_capture`. Closed DocTypes only (Item, BOM, Item Price,
  Supplier Quotation, Supplier, Price List, UOM, Currency Exchange). Two
  `skipCache` reads must agree on `modified` and the closed projection
  fingerprint. Return is ephemeral canonical JSON + SHA-256 + byte count. The
  caller cannot pass `sourceInstance`, URL, credentials, `capturedAt`, or a
  digest. Digital Thread stores those bytes in its own CAS; this server does not
  keep a second CAS.
- App: `io.casys.mcp-erpnext.buy-evidence`, App version `3.1.0` (independent of
  the package version), resource `ui://mcp-erpnext/buy-evidence-viewer`
  (`text/html;profile=mcp-app`), manifest
  `ui://mcp-erpnext/buy-evidence-manifest` (`application/json`),
  `acceptedActions` = `viewer.session.apply` only. Complete, partial,
  unresolved, and unavailable projections stay labelled. No live DocViewer
  refresh, mutation, or `app.callServerTool`. Session `anchor` is the sealed
  Digital Thread artefact (`provenance.bundleRef`), not a hash of the displayed
  projection.
- Schemas: `io.casys.mcp-erpnext.buy-source-capture/1.0`,
  `io.casys.mcp-erpnext.buy-recorded-result/1.0` and `/2.0`,
  `io.casys.mcp-erpnext.buy-recorded-session/1.0`.
- Result `/2.0` carries bounded `excludedLines` metadata for selected lines
  absent from priced `lines`: exact line ID, quantity, unit, and stated reason.
  It carries no amount, currency, or price source; covered subtotals remain
  sealed values and unresolved lines remain visible.
- The viewer is built with the other MCP Apps
  (`cd src/ui && npm ci && node
  build-all.mjs`). Published JSR/npm artifacts
  include `src/ui/dist/` and the Buy TypeScript module; the HTML resource and
  generated manifest are what a published installation serves.

Digital Thread owns configuration/seal (`buy-configuration/1.0`,
`buy-cost-bundle/1.0`, `buy.capture-configuration-cost@1`,
`buy.seal-configuration-cost@1`). A qualified
`commerce.read-erpnext-buy-source@1` binding is required before dispatch.

## Tools

Record `_list` tools return interactive results via the doclist-viewer with row
click, inline detail, and cross-viewer navigation. The attachment-specific
`erpnext_file_list` tool does not render doclist-viewer. Generic and dedicated
document reads use `doc-viewer`, except Sales Order, Sales Invoice, and
Quotation, which retain the specialized invoice surface.

- **Sales** — Customers, Sales Orders, Invoices, and Quotations with full CRUD,
  Submit, and Cancel.
- **Purchasing** — Suppliers, Purchase Orders, Purchase Invoices, Receipts, and
  Supplier Quotations.
- **Inventory** — Items, Stock Balance, Warehouses, and Stock Entries.
- **Accounting** — Chart of Accounts, Journal Entries, and Payment Entries.
- **HR** — Employees, Attendance, Leave Applications, Salary Slips, Payroll
  Entries, and Expense Claims.
- **Project** — Projects, Tasks (with native assignment), and Timesheets.
- **Delivery** — Delivery Notes and Shipments.
- **Manufacturing** — BOMs, Work Orders, and Job Cards.
- **CRM** — Leads, Opportunities, Contacts, and Campaigns.
- **Assets** — Assets, Movements, Maintenance records, and Categories.
- **Operations** — Generic CRUD, native assignment, attachment listing, upload,
  host-mediated download, and deny-by-default Frappe method calls
  (`erpnext_doc_*`, `erpnext_file_*`, `erpnext_method_call`).
- **Kanban** — Read-write boards for Task, Opportunity, and Issue with
  drag-and-drop.
- **Analytics** — Charts (bar, area, treemap, radar, scatter, P&L…), KPIs with
  sparklines, and a sales funnel.
- **Buy** — Read-only sealed capture of closed commercial documents
  (`erpnext_buy_capture`) and an immutable recorded-session evidence viewer. Not
  a purchase, BOM/RFQ/PO, or live ERP qualification.
- **Setup** — Company creation and assignable user listing.

Full per-tool reference with parameters: [`docs/tools.md`](docs/tools.md).

## Environment Variables

| Variable                         | Required | Description                                                                                                                                                                                                                                                   |
| -------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERPNEXT_URL`                    | Yes      | ERPNext base URL — self-hosted (e.g. `http://localhost:8000`) or cloud (e.g. `https://mycompany.erpnext.com`)                                                                                                                                                 |
| `ERPNEXT_API_KEY`                | Yes      | API Key from User Settings                                                                                                                                                                                                                                    |
| `ERPNEXT_API_SECRET`             | Yes      | API Secret from User Settings                                                                                                                                                                                                                                 |
| `ERPNEXT_MODE`                   | No       | Server execution mode: `standard` (default, direct `erpnext_*` tools) or `code-mode` (single `execute` tool + Compose). CLI `--mode=` overrides.                                                                                                              |
| `ERPNEXT_MAX_UPLOAD_BYTES`       | No       | Maximum decoded file-upload size in bytes (positive integer; default: 10 MiB)                                                                                                                                                                                 |
| `ERPNEXT_MAX_DOWNLOAD_BYTES`     | No       | Maximum attachment-download size in bytes (positive integer; default: 10 MiB)                                                                                                                                                                                 |
| `ERPNEXT_METHOD_ALLOWLIST`       | No       | Comma-separated exact method paths or `prefix.*`; unset means `erpnext_method_call` denies every method, while `*` allows all                                                                                                                                 |
| `MCP_MRTR_SIGNING_KEY`           | No       | Optional signing key for multi-round-trip requests (64 lowercase hex characters). Opt-in in `standard` mode; `code-mode` generates an ephemeral key by default.                                                                                               |
| `MCP_HTTP_ALLOWED_ORIGINS`       | No       | HTTP mode: comma-separated browser origins (`https://app.example.com`) allowed to call the server and receive CORS headers. Empty (default): a request with an `Origin` is rejected (loopback origins excepted on a loopback bind), CORS off. `*` is invalid. |
| `MCP_HTTP_ALLOWED_HOSTS`         | No       | HTTP mode without MCP auth: extra accepted `Host` values (`mcp.example.com`, `mcp-erpnext:7654`), added to localhost / 127.0.0.1 / [::1] and the bind hostname. Ignored when auth is configured.                                                              |
| `MCP_HTTP_ALLOW_UNAUTHENTICATED` | No       | HTTP mode: set to `true` to allow a non-loopback bind without MCP auth. Default: startup refused (`HTTP_AUTH_REQUIRED`).                                                                                                                                      |

**Confirming changes in Code Mode.** Run one server process. A host that
supports MCP request/retry with form elicitation can present a native
confirmation. An MCP Apps host can present the proposal in the workspace. The
user sees the operation and arguments and chooses whether to continue. A
text-only host without a supported confirmation flow can read ERP records. In
HTTP mode, writes use the server's configured Frappe credentials, so protect the
endpoint with MCP auth (`MCP_AUTH_TOKEN(S)` or OAuth) and the Host/Origin
allowlists above. ERPNext checks permissions using those credentials.

An approval is single-use, expires after five minutes and belongs to the
initiating identity and program. Starting a new program or restarting the server
requires a fresh approval. Earlier steps may have succeeded if a subsequent step
is cancelled or fails. Check the affected ERP record before retrying a new
program after an interruption. The current journal and approval tickets live in
server memory.

## Architecture

Tools are grouped by business domain under `src/tools/`, the Frappe REST client
is dependency-free, and each UI viewer is a separate build under `src/ui/`. Full
layout: [repository layout](docs/architecture.md).

## npm Package

The npm package (`@casys/mcp-erpnext`) is a self-contained server bundle with
zero runtime dependencies. UI viewers are embedded. Requires Node >= 20. Two
more files sit next to the server in `bin/`: `sandbox-worker.mjs`, the worker
thread in which Code Mode programs run, and `emscripten-module.wasm`, the
JavaScript engine they use. Keep all three together when you copy the server.
Under Deno, the process must be allowed to start a worker and to read that
`.wasm` file; every launch command in this README uses `--allow-all`.

## Contributing

Contributions are welcome — see **[CONTRIBUTING.md](CONTRIBUTING.md)** to get
started, and [AGENTS.md](AGENTS.md) for the full architecture and conventions.

## License

MIT
