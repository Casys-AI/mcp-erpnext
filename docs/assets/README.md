# Visual assets

Screenshots used by the project README. They are generated, not drawn: do not
edit them by hand.

| File                 | Tool recorded                | Viewer         |
| -------------------- | ---------------------------- | -------------- |
| `doclist-viewer.png` | `erpnext_sales_invoice_list` | doclist-viewer |
| `invoice-viewer.png` | `erpnext_sales_invoice_get`  | invoice-viewer |
| `stock-viewer.png`   | `erpnext_stock_balance`      | stock-viewer   |
| `chart-viewer.png`   | `erpnext_stock_treemap`      | chart-viewer   |
| `funnel-viewer.png`  | `erpnext_sales_funnel`       | funnel-viewer  |
| `kanban-viewer.png`  | `erpnext_kanban_get_board`   | kanban-viewer  |

## Where the data comes from

`scripts/record-doc-fixtures.ts` starts the repository's fake ERPNext
(`scripts/bench/`), loads the machine-shop scenario of `scripts/doc-seed.ts`,
runs the real server over stdio in standard mode, calls the tools above and
writes each answer to `docs/fixtures/<view>.json`. The scenario is synthetic:
every name and number is made up and no ERPNext instance is involved.

`scripts/capture-viewer-doc.ts` serves the built viewer bundle
(`src/ui/dist/<view>/index.html`) to a small documentation host. The host
answers the MCP Apps handshake, delivers the recorded result and sizes the frame
to the height the viewer asks for. Headless Chrome takes the screenshot (light
theme, 1440 px wide; 1595 px for the six-column board).

## Regenerate

```bash
cd src/ui && npm ci && cd ../..     # once
deno task ui:build
deno task capture:record            # optional: re-record docs/fixtures
deno task capture:docs              # or VIEWS=funnel-viewer deno task capture:docs
```

Environment: `CHROME_BIN` (default: local Google Chrome), `FFMPEG_BIN` (default:
Homebrew or system ffmpeg), `VIEWS` (comma-separated subset). The capture page
runs with its clock fixed at the scenario date (2026-06-15), so the "days
overdue" counters on the board are the same on every day.
