# Viewers: behaviour reference

How the nine `ui://mcp-erpnext/*` viewers behave inside an MCP Apps host. The
list of viewers and the tools that feed them is in the
[README](../README.md#viewers). To rebuild the viewer bundles, see
[Development](../README.md#development).

## Language

Viewers and Buy result fields use the host locale: English, French, Simplified
Chinese, Traditional Chinese, Hindi, Bengali, Tamil and Urdu. Chinese script
tags take precedence over region tags; `zh-TW`, `zh-HK` and `zh-MO` select
Traditional Chinese when no script is specified. Urdu uses right-to-left
document direction, and a later host locale change updates the language and
direction without reloading the viewer. App-level waiting and rejection screens
retain English labels in 3.2; host-context support for those shared surface
screens remains an upstream MCP View follow-up.

## Navigation and active context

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

## Refresh model

Viewers revalidate on focus, every 15 seconds while visible (silently, and never
during a write, a drag, an upload, an open confirmation or typing), and through
their refresh control. Mutations use an explicit read-only request to fetch
committed state; a mutating tool is never replayed automatically. Overlapping or
stale responses are ignored when a newer host payload or mutation has already
won. A confirmed document change marks every potentially derived snapshot in the
current navigation stack as stale; each marker is removed only when that surface
has actually been read again. Separate MCP Apps are not synchronized
automatically in 3.2.
