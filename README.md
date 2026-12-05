# @casys/mcp-erpnext

[![JSR](https://jsr.io/badges/@casys/mcp-erpnext)](https://jsr.io/@casys/mcp-erpnext)
[![npm](https://img.shields.io/npm/v/@casys/mcp-erpnext?logo=npm&color=cb3837)](https://www.npmjs.com/package/@casys/mcp-erpnext)
[![CI](https://github.com/Casys-AI/mcp-erpnext/actions/workflows/test.yml/badge.svg)](https://github.com/Casys-AI/mcp-erpnext/actions/workflows/test.yml)
[![MCP](https://img.shields.io/badge/MCP-server-1f6feb?logo=modelcontextprotocol&logoColor=white)](https://modelcontextprotocol.io)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

English | [繁體中文](README.zh-TW.md)

Connect an AI agent to [ERPNext](https://erpnext.com) and
[Frappe](https://frappeframework.com): 128 typed tools and nine interactive
views. The agent reads and writes sales, purchasing, stock, accounting, HR,
project, manufacturing, CRM and asset documents. Results come back as JSON and
as interactive viewers rendered inside the host (Claude Desktop, Claude Code, VS
Code Copilot or a custom client). It works with self-hosted and ERPNext Cloud
(frappe.cloud) instances.

> Built on [@mcpview](https://github.com/mcpview/mcpview), the MCP server
> framework with interactive views.

## Screenshots

<table>
  <tr>
    <td align="center">
      <img src="docs/assets/doclist-viewer.png" alt="Table of eight sales invoices with status chips and an outstanding total" width="100%"><br>
      <sub><b>doclist-viewer</b> — any DocType as a sortable table with status chips, filter and CSV export</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/invoice-viewer.png" alt="Sales invoice with four line items, taxes and the outstanding amount" width="100%"><br>
      <sub><b>invoice-viewer</b> — sales invoice with line items, taxes, grand total and outstanding amount</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/stock-viewer.png" alt="Stock balance of nine items, with a red row for zero stock, red negative projected quantities and an amber low quantity" width="100%"><br>
      <sub><b>stock-viewer</b> — stock balance per item, colour-coded: red at or below zero, amber under 10</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/chart-viewer.png" alt="Treemap of stock value by item, one coloured tile per item with its value" width="100%"><br>
      <sub><b>chart-viewer</b> — stock value by item as a treemap (one of 12 chart types)</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/funnel-viewer.png" alt="Sales funnel from leads to orders with conversion rates" width="100%"><br>
      <sub><b>funnel-viewer</b> — leads, opportunities, quotations and orders with conversion rates</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/kanban-viewer.png" alt="Task board with six status columns" width="100%"><br>
      <sub><b>kanban-viewer</b> — read-write board for Task, Opportunity and Issue with drag-and-drop</sub>
    </td>
  </tr>
</table>

The data is real tool output from the server (standard mode), recorded on
2026-12-05 against the repository's synthetic ERPNext with the machine-shop
scenario in [`scripts/doc-seed.ts`](scripts/doc-seed.ts). Every name and number
is made up. The results are in [`docs/fixtures/`](docs/fixtures/). To regenerate
the images:

```bash
deno task ui:build        # needs `cd src/ui && npm ci` once
deno task capture:record  # tool results -> docs/fixtures/*.json
deno task capture:docs    # headless Chrome -> docs/assets/*.png
```

## At a glance

- 128 typed `erpnext_*` tools: documents, line items, submit and cancel, generic
  access to any DocType, attachments, native assignment, kanban moves.
- Nine interactive viewers (document, list, invoice, stock, chart, kanban, KPI,
  funnel, recorded Buy evidence) with drill-down navigation between records.
- Writes are explicit: submit and cancel tools take an `expected_modified`
  guard, and viewers never replay a mutating call on their own.
- Optional Code Mode (`--mode=code-mode`): one `execute` tool that runs a
  JavaScript program in a QuickJS sandbox, composes linked dashboards, saves
  snippets and asks the user to confirm every write.
- Tool selection by category or by name (`--categories`, `--exclude-tools`).
- Viewers follow the host locale: English, French, Simplified and Traditional
  Chinese, Hindi, Bengali, Tamil, Urdu.

Limits:

- The server does not compute taxes, margins or totals beyond what ERPNext
  returns. The analytics tools sum what they read and label amounts in EUR.
- It does not create or repair master data. A blank instance needs seeding first
  ([guide](docs/fresh-instance-setup.md)).
- Viewers are separate MCP Apps and do not synchronise with each other
  automatically outside Code Mode dashboards.
- `erpnext_method_call` refuses every Frappe method until
  `ERPNEXT_METHOD_ALLOWLIST` allows it.

## Quick start

Requirements: an ERPNext or Frappe instance with an API key and secret (**My
Settings**, then **API Access**, then **Generate Keys**), and
[Node.js](https://nodejs.org) 20 or later for `npx`, or [Deno](https://deno.com)
2.x. The server is written for ERPNext v15 and v16 field names.

### Claude Desktop and Claude Code (npm)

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

For ERPNext Cloud, set `ERPNEXT_URL` to your site, for example
`https://mycompany.erpnext.com` or `https://mysite.frappe.cloud`.

### VS Code Copilot

In `.vscode/mcp.json`:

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

### Deno (JSR package)

```json
{
  "mcpServers": {
    "erpnext": {
      "command": "deno",
      "args": ["run", "-A", "jsr:@casys/mcp-erpnext@3.6.1/server"],
      "env": {
        "ERPNEXT_URL": "http://localhost:8000",
        "ERPNEXT_API_KEY": "your-api-key",
        "ERPNEXT_API_SECRET": "your-api-secret"
      }
    }
  }
}
```

### Source checkout

```bash
git clone https://github.com/Casys-AI/mcp-erpnext.git
cd mcp-erpnext
cd src/ui && npm ci && node build-all.mjs && cd ../..
ERPNEXT_URL=http://localhost:8000 ERPNEXT_API_KEY=... ERPNEXT_API_SECRET=... \
  deno run -A server.ts
```

Point a client entry at `deno run -A /path/to/mcp-erpnext/server.ts`.

### Container (from source)

No image is published. The repository ships a `Dockerfile` and a
`docker-compose.yml` that build one locally and serve HTTP on port 7654,
loopback only. Credentials come from a local `.env`:

```bash
docker compose up --build
curl http://127.0.0.1:7654/health
```

### HTTP mode

For a shared, always-on server instead of one process per client:

```bash
npx -y @casys/mcp-erpnext --http --port=3012   # MCP endpoint on /mcp
```

HTTP is stateless (MCP spec 2026-07-28) and binds to `127.0.0.1` unless you pass
`--hostname`. See [how to run the HTTP server](docs/http-deployment.md) and
[OAuth setup](docs/oauth-setup.md).

### Code Mode (opt-in)

By default the server exposes the full `erpnext_*` catalog (`--mode=standard`).
Pass `--mode=code-mode` (or set `ERPNEXT_MODE=code-mode`) to expose a single
`execute` tool instead:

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

Programs run in an isolated QuickJS worker (`@mcpview/compose`). They can
compose linked multi-panel dashboards (`erp.panel`, `erp.sync`), save and replay
parameterized snippets across chats, and need explicit user confirmation before
anything is written to ERPNext. In this mode the typed tools below are called by
the viewers and are hidden from the model; three more tools exist for the
viewers: `erpnext_confirm_write`, `erpnext_stage_board_layout` and
`erpnext_file_download`.

An optional agent skill,
[`skills/erpnext-code-mode`](skills/erpnext-code-mode/SKILL.md), ships in the
npm and JSR packages and teaches an assistant to discover operations, build
dashboards and reuse snippets.

**ChatGPT web.** In Plugins, choose **Add custom MCP server**, enter your HTTP
server's HTTPS `/mcp` URL (started with `--mode=code-mode`), then create and
install the plugin. In the **Skills** tab, choose **Create, then Upload from
your computer** and import `SKILL.md` or `erpnext-code-mode-skill.zip` from the
matching [GitHub release](https://github.com/Casys-AI/mcp-erpnext/releases). See
[Skills in ChatGPT](https://help.openai.com/en/articles/20001066-skills-in-chatgpt).

**Local clients that support Agent Skills.** In your project directory, use the
[Skills CLI](https://github.com/vercel-labs/skills/blob/main/docs/commands.md).
The example installs the skill for Codex; set `-a` to your client's ID:

```sh
npm install -D @casys/mcp-erpnext
npx --yes skills add ./node_modules/@casys/mcp-erpnext/skills/erpnext-code-mode -a codex -y
```

### Tool selection

Load only the categories you need:

```bash
npx -y @casys/mcp-erpnext --categories=sales,inventory
deno run -A server.ts --categories=sales,inventory,operations --exclude-tools=erpnext_file_upload,erpnext_doc_delete
```

Excluded tools disappear from calls, viewer actions and cache warm-up. Use
`--flag=value`; an invalid exclusion or an empty selection fails startup. Full
rules: [tool selection](docs/environment-variables.md#tool-selection).

## Tools

In standard mode the server registers 127 tools; `erpnext_file_download` is
registered as well and is called by the document viewer. Record `_list` tools
return the doclist-viewer. Document reads return the doc-viewer, except sales
orders, sales invoices and quotations, which return the invoice-viewer.
Parameters and examples: [`docs/tools.md`](docs/tools.md).

<details>
<summary><b>Sales</b> (17 tools)</summary>

| Tool                           | What it does                                                  |
| ------------------------------ | ------------------------------------------------------------- |
| `erpnext_customer_create`      | Create a customer                                             |
| `erpnext_customer_get`         | Read one customer with its fields and child rows              |
| `erpnext_customer_list`        | List customers, with filters and paging                       |
| `erpnext_customer_update`      | Update a customer                                             |
| `erpnext_quotation_create`     | Create a quotation                                            |
| `erpnext_quotation_get`        | Read one quotation with its fields and child rows             |
| `erpnext_quotation_list`       | List quotations, with filters and paging                      |
| `erpnext_sales_invoice_create` | Create a sales invoice                                        |
| `erpnext_sales_invoice_get`    | Read one sales invoice with its fields and child rows         |
| `erpnext_sales_invoice_list`   | List sales invoices, with filters and paging                  |
| `erpnext_sales_invoice_submit` | Submit a draft sales invoice (guarded by `expected_modified`) |
| `erpnext_sales_order_cancel`   | Cancel a submitted sales order                                |
| `erpnext_sales_order_create`   | Create a sales order                                          |
| `erpnext_sales_order_get`      | Read one sales order with its fields and child rows           |
| `erpnext_sales_order_list`     | List sales orders, with filters and paging                    |
| `erpnext_sales_order_submit`   | Submit a draft sales order                                    |
| `erpnext_sales_order_update`   | Update a draft sales order                                    |

</details>

<details>
<summary><b>Purchasing</b> (11 tools)</summary>

| Tool                              | What it does                                             |
| --------------------------------- | -------------------------------------------------------- |
| `erpnext_purchase_invoice_get`    | Read one purchase invoice with its fields and child rows |
| `erpnext_purchase_invoice_list`   | List purchase invoices, with filters and paging          |
| `erpnext_purchase_order_create`   | Create a purchase order                                  |
| `erpnext_purchase_order_get`      | Read one purchase order with its fields and child rows   |
| `erpnext_purchase_order_list`     | List purchase orders, with filters and paging            |
| `erpnext_purchase_receipt_get`    | Read one purchase receipt with its fields and child rows |
| `erpnext_purchase_receipt_list`   | List purchase receipts, with filters and paging          |
| `erpnext_supplier_create`         | Create a supplier                                        |
| `erpnext_supplier_get`            | Read one supplier with its fields and child rows         |
| `erpnext_supplier_list`           | List suppliers, with filters and paging                  |
| `erpnext_supplier_quotation_list` | List supplier quotations, with filters and paging        |

</details>

<details>
<summary><b>Inventory</b> (9 tools)</summary>

| Tool                         | What it does                                                          |
| ---------------------------- | --------------------------------------------------------------------- |
| `erpnext_item_create`        | Create an item                                                        |
| `erpnext_item_get`           | Read one item with its fields and child rows                          |
| `erpnext_item_list`          | List items, with filters and paging                                   |
| `erpnext_item_update`        | Update a item                                                         |
| `erpnext_stock_balance`      | Stock balance per item and warehouse (Bin), with quantities and value |
| `erpnext_stock_entry_create` | Create a stock entry                                                  |
| `erpnext_stock_entry_get`    | Read one stock entry with its fields and child rows                   |
| `erpnext_stock_entry_list`   | List stock entries, with filters and paging                           |
| `erpnext_warehouse_list`     | List warehouses, with filters and paging                              |

</details>

<details>
<summary><b>Accounting</b> (6 tools)</summary>

| Tool                           | What it does                                          |
| ------------------------------ | ----------------------------------------------------- |
| `erpnext_account_list`         | List the chart of accounts                            |
| `erpnext_journal_entry_create` | Create a journal entry                                |
| `erpnext_journal_entry_get`    | Read one journal entry with its fields and child rows |
| `erpnext_journal_entry_list`   | List journal entries, with filters and paging         |
| `erpnext_payment_entry_get`    | Read one payment entry with its fields and child rows |
| `erpnext_payment_entry_list`   | List payment entries, with filters and paging         |

</details>

<details>
<summary><b>HR</b> (12 tools)</summary>

| Tool                               | What it does                                              |
| ---------------------------------- | --------------------------------------------------------- |
| `erpnext_attendance_list`          | List attendance records, with filters and paging          |
| `erpnext_employee_get`             | Read one employee with its fields and child rows          |
| `erpnext_employee_list`            | List employees, with filters and paging                   |
| `erpnext_expense_claim_create`     | Create an expense claim                                   |
| `erpnext_expense_claim_list`       | List expense claims, with filters and paging              |
| `erpnext_leave_application_create` | Create a leave application                                |
| `erpnext_leave_application_get`    | Read one leave application with its fields and child rows |
| `erpnext_leave_application_list`   | List leave applications, with filters and paging          |
| `erpnext_leave_balance`            | Leave balance of an employee from submitted allocations   |
| `erpnext_payroll_entry_list`       | List payroll entries, with filters and paging             |
| `erpnext_salary_slip_get`          | Read one salary slip with its fields and child rows       |
| `erpnext_salary_slip_list`         | List salary slips, with filters and paging                |

</details>

<details>
<summary><b>Project</b> (9 tools)</summary>

| Tool                     | What it does                                      |
| ------------------------ | ------------------------------------------------- |
| `erpnext_project_create` | Create a project                                  |
| `erpnext_project_get`    | Read one project with its fields and child rows   |
| `erpnext_project_list`   | List projects, with filters and paging            |
| `erpnext_task_create`    | Create a task                                     |
| `erpnext_task_get`       | Read one task with its fields and child rows      |
| `erpnext_task_list`      | List tasks, with filters and paging               |
| `erpnext_task_update`    | Update a task                                     |
| `erpnext_timesheet_get`  | Read one timesheet with its fields and child rows |
| `erpnext_timesheet_list` | List timesheets, with filters and paging          |

</details>

<details>
<summary><b>Delivery</b> (5 tools)</summary>

| Tool                           | What it does                                          |
| ------------------------------ | ----------------------------------------------------- |
| `erpnext_delivery_note_create` | Create a delivery note                                |
| `erpnext_delivery_note_get`    | Read one delivery note with its fields and child rows |
| `erpnext_delivery_note_list`   | List delivery notes, with filters and paging          |
| `erpnext_shipment_get`         | Read one shipment with its fields and child rows      |
| `erpnext_shipment_list`        | List shipments, with filters and paging               |

</details>

<details>
<summary><b>Manufacturing</b> (7 tools)</summary>

| Tool                        | What it does                                       |
| --------------------------- | -------------------------------------------------- |
| `erpnext_bom_get`           | Read one BOM with its fields and child rows        |
| `erpnext_bom_list`          | List bills of materials, with filters and paging   |
| `erpnext_job_card_get`      | Read one job card with its fields and child rows   |
| `erpnext_job_card_list`     | List job cards, with filters and paging            |
| `erpnext_work_order_create` | Create a work order                                |
| `erpnext_work_order_get`    | Read one work order with its fields and child rows |
| `erpnext_work_order_list`   | List work orders, with filters and paging          |

</details>

<details>
<summary><b>CRM</b> (8 tools)</summary>

| Tool                       | What it does                                        |
| -------------------------- | --------------------------------------------------- |
| `erpnext_campaign_list`    | List campaigns, with filters and paging             |
| `erpnext_contact_get`      | Read one contact with its fields and child rows     |
| `erpnext_contact_list`     | List contacts, with filters and paging              |
| `erpnext_lead_create`      | Create a lead                                       |
| `erpnext_lead_get`         | Read one lead with its fields and child rows        |
| `erpnext_lead_list`        | List leads, with filters and paging                 |
| `erpnext_opportunity_get`  | Read one opportunity with its fields and child rows |
| `erpnext_opportunity_list` | List opportunities, with filters and paging         |

</details>

<details>
<summary><b>Assets</b> (8 tools)</summary>

| Tool                             | What it does                                                     |
| -------------------------------- | ---------------------------------------------------------------- |
| `erpnext_asset_category_list`    | List asset categories, with filters and paging                   |
| `erpnext_asset_create`           | Create an asset                                                  |
| `erpnext_asset_get`              | Read one asset with its fields and child rows                    |
| `erpnext_asset_list`             | List assets, with filters and paging                             |
| `erpnext_asset_maintenance_get`  | Read one asset maintenance record with its fields and child rows |
| `erpnext_asset_maintenance_list` | List asset maintenance records, with filters and paging          |
| `erpnext_asset_movement_get`     | Read one asset movement with its fields and child rows           |
| `erpnext_asset_movement_list`    | List asset movements, with filters and paging                    |

</details>

<details>
<summary><b>Operations</b> (13 tools)</summary>

| Tool                    | What it does                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `erpnext_doc_assign`    | Assign any document to users with Frappe native assignment                                                                |
| `erpnext_doc_cancel`    | Cancel any submitted document                                                                                             |
| `erpnext_doc_create`    | Create any document of any DocType                                                                                        |
| `erpnext_doc_delete`    | Delete any document (usually drafts only)                                                                                 |
| `erpnext_doc_get`       | Read any document by DocType and name                                                                                     |
| `erpnext_doc_list`      | List documents of any DocType with filters and paging                                                                     |
| `erpnext_doc_submit`    | Submit any draft document                                                                                                 |
| `erpnext_doc_unassign`  | Remove one user assignment from any document                                                                              |
| `erpnext_doc_update`    | Partially update any document                                                                                             |
| `erpnext_file_download` | Download one attachment for the document viewer (host-mediated; called by the viewer, hidden from the model in Code Mode) |
| `erpnext_file_list`     | List the files attached to a document                                                                                     |
| `erpnext_file_upload`   | Attach base64-encoded content to a document (private file)                                                                |
| `erpnext_method_call`   | Call a whitelisted Frappe method (denied unless `ERPNEXT_METHOD_ALLOWLIST` allows it)                                     |

</details>

<details>
<summary><b>Kanban</b> (2 tools)</summary>

| Tool                       | What it does                                      |
| -------------------------- | ------------------------------------------------- |
| `erpnext_kanban_get_board` | Kanban board for Task, Opportunity or Issue       |
| `erpnext_kanban_move_card` | Move a card to another column (writes the status) |

</details>

<details>
<summary><b>Analytics</b> (17 tools)</summary>

| Tool                        | What it does                                                         |
| --------------------------- | -------------------------------------------------------------------- |
| `erpnext_ar_aging`          | Receivables aging buckets (0-30, 31-60, 61-90, 90+ days) by customer |
| `erpnext_gross_profit`      | Revenue bars and margin % line by item or customer                   |
| `erpnext_kpi_gross_margin`  | KPI: estimated gross margin %                                        |
| `erpnext_kpi_orders`        | KPI: sales orders this month, delta vs last month                    |
| `erpnext_kpi_outstanding`   | KPI: outstanding receivables                                         |
| `erpnext_kpi_overdue`       | KPI: overdue invoices, count and value                               |
| `erpnext_kpi_revenue`       | KPI: revenue this month, delta and 6-month sparkline                 |
| `erpnext_order_breakdown`   | Sales orders by customer and status (stacked bar or pie)             |
| `erpnext_price_vs_qty`      | Scatter of selling price against quantity ordered, per item          |
| `erpnext_product_radar`     | Radar comparing items on stock, value, orders and revenue            |
| `erpnext_profit_loss`       | Income against expenses per month, with net profit                   |
| `erpnext_revenue_trend`     | Monthly revenue trend (line or area)                                 |
| `erpnext_revenue_vs_orders` | Revenue bars and order-count line per customer                       |
| `erpnext_sales_chart`       | Revenue by customer, item or status (bar or donut)                   |
| `erpnext_sales_funnel`      | Lead, opportunity, quotation, order funnel with conversion rates     |
| `erpnext_stock_chart`       | Stock levels as a bar chart                                          |
| `erpnext_stock_treemap`     | Stock value treemap by item or warehouse                             |

</details>

<details>
<summary><b>Buy</b> (1 tool)</summary>

| Tool                  | What it does                                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `erpnext_buy_capture` | Read-only capture of exact commercial documents as canonical JSON with SHA-256 (see [tools reference](docs/tools.md#buy--buy-evidence-viewer)) |

</details>

<details>
<summary><b>Setup</b> (3 tools)</summary>

| Tool                     | What it does                                 |
| ------------------------ | -------------------------------------------- |
| `erpnext_company_create` | Create a company                             |
| `erpnext_company_list`   | List companies, with filters and paging      |
| `erpnext_user_list`      | List assignable users (enabled system users) |

</details>

In Code Mode the model sees one tool:

| Tool      | What it does                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------- |
| `execute` | Run a JavaScript function body against `erp.catalog`, compose dashboards, save and replay snippets |

## Viewers

Nine interactive [MCP Apps](https://github.com/modelcontextprotocol/ext-apps)
views, registered as `ui://mcp-erpnext/{name}`:

| Resource                               | Shows                                                                                        | Fed by                                                                                                                                                                                                                                                                     |
| -------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui://mcp-erpnext/doc-viewer`          | One document with fields and child tables, attachments, guarded Submit and Cancel            | `erpnext_doc_get` and the dedicated `*_get` tools                                                                                                                                                                                                                          |
| `ui://mcp-erpnext/doclist-viewer`      | Document table with sort, filter, pagination, CSV export and inline detail                   | `erpnext_doc_list` and the `*_list` tools                                                                                                                                                                                                                                  |
| `ui://mcp-erpnext/invoice-viewer`      | Sales order, sales invoice or quotation with line totals, payments, Submit and Cancel        | `erpnext_sales_order_get`, `erpnext_sales_invoice_get`, `erpnext_quotation_get`                                                                                                                                                                                            |
| `ui://mcp-erpnext/stock-viewer`        | Stock balance with colour-coded quantities, item details and movements                       | `erpnext_stock_balance`                                                                                                                                                                                                                                                    |
| `ui://mcp-erpnext/chart-viewer`        | 12 chart types rendered with Recharts, with point and series navigation                      | `erpnext_stock_chart`, `erpnext_sales_chart`, `erpnext_revenue_trend`, `erpnext_order_breakdown`, `erpnext_revenue_vs_orders`, `erpnext_stock_treemap`, `erpnext_product_radar`, `erpnext_price_vs_qty`, `erpnext_ar_aging`, `erpnext_gross_profit`, `erpnext_profit_loss` |
| `ui://mcp-erpnext/kanban-viewer`       | Read-write board for Task, Opportunity and Issue with drag-and-drop and inline edit          | `erpnext_kanban_get_board` (moves go through `erpnext_kanban_move_card`)                                                                                                                                                                                                   |
| `ui://mcp-erpnext/kpi-viewer`          | Big number with delta, sparkline and trend                                                   | `erpnext_kpi_revenue`, `erpnext_kpi_outstanding`, `erpnext_kpi_orders`, `erpnext_kpi_gross_margin`, `erpnext_kpi_overdue`                                                                                                                                                  |
| `ui://mcp-erpnext/funnel-viewer`       | Sales funnel with conversion rates                                                           | `erpnext_sales_funnel`                                                                                                                                                                                                                                                     |
| `ui://mcp-erpnext/buy-evidence-viewer` | A recorded Buy session: complete, partial, unresolved and unavailable projections, read-only | A recorded session applied by the host (`viewer.session.apply`); `erpnext_buy_capture` returns the captured documents                                                                                                                                                      |

`ui://mcp-erpnext/buy-evidence-manifest` is a JSON resource describing the Buy
App contract, not a viewer. In Code Mode the server also serves the dashboard
shell at `ui://mcp-erpnext/code-mode`.

Viewers use the capabilities the host announces (`serverTools`, `downloadFile`,
`updateModelContext`, `message.text`); without them local inspection still works
and unsupported actions are left out. Interaction model, locales and refresh
rules: [`docs/viewers.md`](docs/viewers.md).

## Configuration

| Variable                                                                    | Required | Description                                                                                                                              |
| --------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `ERPNEXT_URL`                                                               | Yes      | ERPNext base URL, self-hosted (`http://localhost:8000`) or cloud (`https://mycompany.erpnext.com`)                                       |
| `ERPNEXT_API_KEY`                                                           | Yes      | API key from User Settings                                                                                                               |
| `ERPNEXT_API_SECRET`                                                        | Yes      | API secret from User Settings                                                                                                            |
| `ERPNEXT_MODE`                                                              | No       | `standard` (default) or `code-mode`. The `--mode=` flag overrides it                                                                     |
| `ERPNEXT_MAX_UPLOAD_BYTES`                                                  | No       | Maximum decoded file-upload size in bytes (default 10 MiB)                                                                               |
| `ERPNEXT_MAX_DOWNLOAD_BYTES`                                                | No       | Maximum attachment-download size in bytes (default 10 MiB)                                                                               |
| `ERPNEXT_METHOD_ALLOWLIST`                                                  | No       | Comma-separated exact method paths or `prefix.*`. Unset means `erpnext_method_call` denies every method; `*` allows all                  |
| `ERPNEXT_CATEGORIES`, `ERPNEXT_EXCLUDE_CATEGORIES`, `ERPNEXT_EXCLUDE_TOOLS` | No       | Tool selection; the CLI flags override them                                                                                              |
| `MCP_MRTR_SIGNING_KEY`                                                      | No       | Signing key for multi-round-trip requests (64 lowercase hex characters). Opt-in in `standard` mode; Code Mode generates an ephemeral key |

Cache, snippet storage and HTTP authentication variables:
[`docs/environment-variables.md`](docs/environment-variables.md).

## Security and trust boundary

- The server connects to ERPNext with the API key and secret you configure. They
  are sent only to `ERPNEXT_URL` and are never logged or persisted. Give the API
  user the minimum roles the agent needs: ERPNext enforces permissions with that
  user.
- Standard mode runs no user code. Code Mode runs agent-written JavaScript in a
  QuickJS worker and starts it only when `--mode=code-mode` is set.
- In Code Mode every write needs an explicit approval. A host with MCP
  request/retry and form elicitation shows a native confirmation, and an MCP
  Apps host shows the proposal in the workspace. A text-only host without a
  confirmation flow can read records but cannot write. HTTP writes need an
  authenticated MCP identity.
- An approval is single-use, expires after five minutes and belongs to the
  initiating identity and program. Starting a new program or restarting the
  server needs a fresh approval. Earlier steps may have succeeded if a later
  step is cancelled or fails, so check the affected record before retrying. The
  journal and approval tickets live in server memory. Run one server process.
- `erpnext_method_call` is deny-by-default and gated by
  `ERPNEXT_METHOD_ALLOWLIST`. Attachment bytes reach a viewer only through the
  host's `downloadFile` capability, never through an ERPNext file URL.
- In HTTP mode, terminate TLS in front of the server and restrict network
  access. See [`SECURITY.md`](SECURITY.md) to report a vulnerability.

## Development

```bash
deno task test          # unit tests, no ERPNext needed
deno task check         # type check
deno task pre-commit    # format check, lint, type check
cd src/ui && npm ci && node build-all.mjs   # build the viewers (or: deno task ui:build)
deno task capture:record && deno task capture:docs   # regenerate docs/fixtures and docs/assets
```

- `deno task ui:dev-host` serves the viewers against a real ERPNext through the
  root `.env`. [Local test host](src/ui/dev-host/README.md).
- `deno task bench` serves the real server and viewers against a fake ERPNext
  with a control API, for agents and CI without credentials.
  [Live test bench](scripts/bench/README.md).
- The npm package is a self-contained bundle (Node 20 or later). `bin/` holds
  `sandbox-worker.mjs` and `emscripten-module.wasm` next to the server: keep the
  three together. Under Deno, the process must be allowed to start a worker and
  read that `.wasm` file.
- Layout: [`docs/architecture.md`](docs/architecture.md). Conventions:
  [`AGENTS.md`](AGENTS.md). Contributing: [`CONTRIBUTING.md`](CONTRIBUTING.md).

More documentation:

|                |                                                                                                                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Learn**      | [Your first tool call](docs/tutorial-first-tool-call.md)                                                                                                                                                                                                               |
| **Do**         | [Seed a blank ERPNext](docs/fresh-instance-setup.md), [run the HTTP server](docs/http-deployment.md), [set up OAuth](docs/oauth-setup.md), [migrate from 3.0 to 3.1](docs/migration-3.0-to-3.1.md), [migrate to MCP 2026-07-28](docs/migration-mcp-spec-2026-07-28.md) |
| **Look up**    | [Tools](docs/tools.md), [environment variables](docs/environment-variables.md), [DocType coverage](docs/coverage.md), [pagination](docs/pagination.md)                                                                                                                 |
| **Understand** | [Concepts](docs/concepts.md), [viewers](docs/viewers.md), [ERPNext quirks](docs/erpnext-quirks.md)                                                                                                                                                                     |

Release notes:
[latest release](https://github.com/Casys-AI/mcp-erpnext/releases/latest) and
the [CHANGELOG](CHANGELOG.md).

## License

MIT, see [LICENSE](LICENSE).
