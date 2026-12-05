# @casys/mcp-erpnext

[![JSR](https://jsr.io/badges/@casys/mcp-erpnext)](https://jsr.io/@casys/mcp-erpnext)
[![npm](https://img.shields.io/npm/v/@casys/mcp-erpnext?logo=npm&color=cb3837)](https://www.npmjs.com/package/@casys/mcp-erpnext)
[![CI](https://github.com/Casys-AI/mcp-erpnext/actions/workflows/test.yml/badge.svg)](https://github.com/Casys-AI/mcp-erpnext/actions/workflows/test.yml)
[![MCP](https://img.shields.io/badge/MCP-server-1f6feb?logo=modelcontextprotocol&logoColor=white)](https://modelcontextprotocol.io)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md) | 繁體中文

讓 AI 智慧代理操作 [ERPNext](https://erpnext.com) /
[Frappe](https://frappeframework.com) 執行個體的 MCP 伺服器。代理透過 128
個具型別的工具讀寫銷售、採購、庫存、會計、人資、專案、製造、CRM
與資產文件。結果以 JSON 回傳，並以九個互動式檢視器顯示在主機內（Claude
Desktop、Claude Code、VS Code Copilot 或自訂用戶端）。支援自行託管與 ERPNext
Cloud（frappe.cloud）執行個體。

> 基於 [@mcpview](https://github.com/mcpview/mcpview) 構建，這是具互動式檢視的
> MCP 伺服器框架。

## 截圖

<table>
  <tr>
    <td align="center">
      <img src="docs/assets/doclist-viewer.png" alt="八張銷售發票的表格，含狀態標籤與未收總額" width="100%"><br>
      <sub><b>doclist-viewer</b> — 任何 DocType 皆可顯示為可排序表格，含狀態標籤、篩選與 CSV 匯出</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/invoice-viewer.png" alt="含四個明細行、稅額與未收金額的銷售發票" width="100%"><br>
      <sub><b>invoice-viewer</b> — 銷售發票：明細行、稅額、總計與未收金額</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/stock-viewer.png" alt="九個品項的庫存餘額表，零庫存以紅色列標示，負的預計數量為紅色，低庫存為琥珀色" width="100%"><br>
      <sub><b>stock-viewer</b> — 各品項庫存餘額，以顏色標示：小於等於零為紅色，低於 10 為琥珀色</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/chart-viewer.png" alt="以品項為單位的庫存價值樹狀圖，每個品項一個彩色區塊並標示價值" width="100%"><br>
      <sub><b>chart-viewer</b> — 依品項顯示庫存價值的樹狀圖（12 種圖表類型之一）</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/funnel-viewer.png" alt="從潛在客戶到訂單的銷售漏斗與轉換率" width="100%"><br>
      <sub><b>funnel-viewer</b> — 潛在客戶、商機、報價與訂單及其轉換率</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/assets/kanban-viewer.png" alt="含六個狀態欄的任務看板" width="100%"><br>
      <sub><b>kanban-viewer</b> — Task、Opportunity 與 Issue 的可讀寫看板，支援拖放</sub>
    </td>
  </tr>
</table>

這些圖片是 2026-12-05 以真實伺服器（standard 模式）對本儲存庫的合成 ERPNext
錄製的工具結果，資料為 [`scripts/doc-seed.ts`](scripts/doc-seed.ts)
中的機械加工廠情境。過程未使用任何 ERPNext
執行個體，所有名稱與數字皆為虛構。錄製結果位於
[`docs/fixtures/`](docs/fixtures/)。重新產生圖片：

```bash
deno task ui:build        # 需先執行一次 `cd src/ui && npm ci`
deno task capture:record  # 工具結果 -> docs/fixtures/*.json
deno task capture:docs    # 無頭 Chrome -> docs/assets/*.png
```

## 功能一覽

- 128 個具型別的 `erpnext_*` 工具：文件、明細行、送出與取消、任意 DocType
  的通用存取、附件、原生指派、看板移動。
- 九個互動式檢視器（文件、列表、發票、庫存、圖表、看板、KPI、漏斗、已錄製的 Buy
  證據），支援記錄間的下鑽導覽。
- 寫入是明確的：送出與取消工具接受 `expected_modified`
  把關，檢視器不會自行重播會變更資料的呼叫。
- 選用的 Code Mode（`--mode=code-mode`）：單一 `execute` 工具，在 QuickJS
  沙盒中執行 JavaScript
  程式、組合連動儀表板、儲存程式片段，並要求使用者確認每次寫入。
- 可依類別或名稱選擇工具（`--categories`、`--exclude-tools`）。
- 檢視器跟隨主機語系：英文、法文、簡體與繁體中文、印地文、孟加拉文、坦米爾文、烏爾都文。

限制：

- 伺服器不會自行計算稅額、毛利或總額，只使用 ERPNext
  回傳的值。分析工具會加總讀到的資料，並以 EUR 標示金額。
- 不會建立或修復主資料。全新的執行個體需先填入資料（[指南](docs/fresh-instance-setup.md)）。
- 檢視器是各自獨立的 MCP Apps；在 Code Mode 儀表板之外不會自動同步。
- 在 `ERPNEXT_METHOD_ALLOWLIST` 允許之前，`erpnext_method_call` 會拒絕所有
  Frappe 方法。

## 快速開始

需求：一個具備 API 金鑰與密鑰的 ERPNext 或 Frappe 執行個體（**My
Settings**、**API Access**、**Generate Keys**），以及用於 `npx` 的
[Node.js](https://nodejs.org) 20 以上，或 [Deno](https://deno.com) 2.x。伺服器以
ERPNext v15 與 v16 的欄位名稱為準。

### Claude Desktop 與 Claude Code（npm）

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

若使用 ERPNext Cloud，請將 `ERPNEXT_URL` 設為您的站台，例如
`https://mycompany.erpnext.com` 或 `https://mysite.frappe.cloud`。

### VS Code Copilot

在 `.vscode/mcp.json` 中：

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

### Deno（JSR 套件）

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

### 原始碼

```bash
git clone https://github.com/Casys-AI/mcp-erpnext.git
cd mcp-erpnext
cd src/ui && npm ci && node build-all.mjs && cd ../..
ERPNEXT_URL=http://localhost:8000 ERPNEXT_API_KEY=... ERPNEXT_API_SECRET=... \
  deno run -A server.ts
```

在用戶端設定中使用 `deno run -A /path/to/mcp-erpnext/server.ts`。

### 容器（從原始碼建置）

未發布映像檔。儲存庫提供 `Dockerfile` 與 `docker-compose.yml`，可在本機建置並於
7654 埠提供 HTTP（僅限 loopback）。憑證來自本機 `.env`：

```bash
docker compose up --build
curl http://127.0.0.1:7654/health
```

### HTTP 模式

若要共用一個常駐伺服器，而非每個用戶端一個程序：

```bash
npx -y @casys/mcp-erpnext --http --port=3012   # MCP 端點位於 /mcp
```

HTTP 為無狀態（MCP 規格 2026-07-28），預設綁定 `127.0.0.1`，除非傳入
`--hostname`。詳見[如何執行 HTTP 伺服器](docs/http-deployment.md)與
[OAuth 設定](docs/oauth-setup.md)。

### Code Mode（選用）

預設情況下伺服器提供完整的 `erpnext_*` 目錄（`--mode=standard`）。傳入
`--mode=code-mode`（或設定 `ERPNEXT_MODE=code-mode`）則改為提供單一 `execute`
工具：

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

程式在隔離的 QuickJS
worker（`@mcpview/compose`）中執行，可組合連動的多面板儀表板（`erp.panel`、`erp.sync`）、跨對話儲存與重跑參數化程式片段，並且在寫入
ERPNext
之前需要使用者明確確認。此模式下，下方的具型別工具由檢視器呼叫並對模型隱藏；另有三個供檢視器使用的工具：`erpnext_confirm_write`、`erpnext_stage_board_layout`
與 `erpnext_file_download`。

選用的代理技能 [`skills/erpnext-code-mode`](skills/erpnext-code-mode/SKILL.md)
隨 npm 與 JSR 套件發布，協助助理探索可用操作、建立儀表板與重用程式片段。

**ChatGPT 網頁版。** 在 Plugins 中選擇 **Add custom MCP server**，輸入您 HTTP
伺服器（以 `--mode=code-mode` 啟動）的 HTTPS `/mcp` URL，然後建立並安裝外掛。在
**Skills** 分頁選擇 **Create，然後 Upload from your computer**，匯入對應
[GitHub release](https://github.com/Casys-AI/mcp-erpnext/releases) 中的
`SKILL.md` 或 `erpnext-code-mode-skill.zip`。詳見
[Skills in ChatGPT](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)。

**支援 Agent Skills 的本機用戶端。** 在專案目錄中使用
[Skills CLI](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)。範例為
Codex 安裝技能；請將 `-a` 設為您的用戶端 ID：

```sh
npm install -D @casys/mcp-erpnext
npx --yes skills add ./node_modules/@casys/mcp-erpnext/skills/erpnext-code-mode -a codex -y
```

### 工具選擇

只載入需要的類別：

```bash
npx -y @casys/mcp-erpnext --categories=sales,inventory
deno run -A server.ts --categories=sales,inventory,operations --exclude-tools=erpnext_file_upload,erpnext_doc_delete
```

被排除的工具不會出現在呼叫、檢視器動作與快取預熱中。請使用
`--flag=value`；無效的排除項目或空的選擇會使啟動失敗。完整規則：[工具選擇](docs/environment-variables.md#tool-selection)。

## 工具

standard 模式下伺服器註冊 127 個工具；另外還註冊了由文件檢視器呼叫的
`erpnext_file_download`。記錄的 `_list` 工具回傳 doclist-viewer。文件讀取回傳
doc-viewer，銷售訂單、銷售發票與報價單則回傳
invoice-viewer。參數與範例：[`docs/tools.md`](docs/tools.md)。

<details>
<summary><b>銷售</b>（17 個工具）</summary>

| 工具                           | 功能                                            |
| ------------------------------ | ----------------------------------------------- |
| `erpnext_customer_create`      | 建立客戶                                        |
| `erpnext_customer_get`         | 讀取單一客戶，含欄位與子表                      |
| `erpnext_customer_list`        | 列出客戶，支援篩選與分頁                        |
| `erpnext_customer_update`      | 更新客戶                                        |
| `erpnext_quotation_create`     | 建立報價單                                      |
| `erpnext_quotation_get`        | 讀取單一報價單，含欄位與子表                    |
| `erpnext_quotation_list`       | 列出報價單，支援篩選與分頁                      |
| `erpnext_sales_invoice_create` | 建立銷售發票                                    |
| `erpnext_sales_invoice_get`    | 讀取單一銷售發票，含欄位與子表                  |
| `erpnext_sales_invoice_list`   | 列出銷售發票，支援篩選與分頁                    |
| `erpnext_sales_invoice_submit` | 送出銷售發票草稿（以 `expected_modified` 把關） |
| `erpnext_sales_order_cancel`   | 取消已送出的銷售訂單                            |
| `erpnext_sales_order_create`   | 建立銷售訂單                                    |
| `erpnext_sales_order_get`      | 讀取單一銷售訂單，含欄位與子表                  |
| `erpnext_sales_order_list`     | 列出銷售訂單，支援篩選與分頁                    |
| `erpnext_sales_order_submit`   | 送出銷售訂單草稿                                |
| `erpnext_sales_order_update`   | 更新銷售訂單草稿                                |

</details>

<details>
<summary><b>採購</b>（11 個工具）</summary>

| 工具                              | 功能                             |
| --------------------------------- | -------------------------------- |
| `erpnext_purchase_invoice_get`    | 讀取單一採購發票，含欄位與子表   |
| `erpnext_purchase_invoice_list`   | 列出採購發票，支援篩選與分頁     |
| `erpnext_purchase_order_create`   | 建立採購訂單                     |
| `erpnext_purchase_order_get`      | 讀取單一採購訂單，含欄位與子表   |
| `erpnext_purchase_order_list`     | 列出採購訂單，支援篩選與分頁     |
| `erpnext_purchase_receipt_get`    | 讀取單一採購收貨單，含欄位與子表 |
| `erpnext_purchase_receipt_list`   | 列出採購收貨單，支援篩選與分頁   |
| `erpnext_supplier_create`         | 建立供應商                       |
| `erpnext_supplier_get`            | 讀取單一供應商，含欄位與子表     |
| `erpnext_supplier_list`           | 列出供應商，支援篩選與分頁       |
| `erpnext_supplier_quotation_list` | 列出供應商報價單，支援篩選與分頁 |

</details>

<details>
<summary><b>庫存</b>（9 個工具）</summary>

| 工具                         | 功能                                          |
| ---------------------------- | --------------------------------------------- |
| `erpnext_item_create`        | 建立品項                                      |
| `erpnext_item_get`           | 讀取單一品項，含欄位與子表                    |
| `erpnext_item_list`          | 列出品項，支援篩選與分頁                      |
| `erpnext_item_update`        | 更新品項                                      |
| `erpnext_stock_balance`      | 依品項與倉庫（Bin）列出庫存餘額，含數量與價值 |
| `erpnext_stock_entry_create` | 建立庫存異動                                  |
| `erpnext_stock_entry_get`    | 讀取單一庫存異動，含欄位與子表                |
| `erpnext_stock_entry_list`   | 列出庫存異動，支援篩選與分頁                  |
| `erpnext_warehouse_list`     | 列出倉庫，支援篩選與分頁                      |

</details>

<details>
<summary><b>會計</b>（6 個工具）</summary>

| 工具                           | 功能                             |
| ------------------------------ | -------------------------------- |
| `erpnext_account_list`         | 列出會計科目表                   |
| `erpnext_journal_entry_create` | 建立日記帳分錄                   |
| `erpnext_journal_entry_get`    | 讀取單一日記帳分錄，含欄位與子表 |
| `erpnext_journal_entry_list`   | 列出日記帳分錄，支援篩選與分頁   |
| `erpnext_payment_entry_get`    | 讀取單一付款分錄，含欄位與子表   |
| `erpnext_payment_entry_list`   | 列出付款分錄，支援篩選與分頁     |

</details>

<details>
<summary><b>人資</b>（12 個工具）</summary>

| 工具                               | 功能                           |
| ---------------------------------- | ------------------------------ |
| `erpnext_attendance_list`          | 列出出勤紀錄，支援篩選與分頁   |
| `erpnext_employee_get`             | 讀取單一員工，含欄位與子表     |
| `erpnext_employee_list`            | 列出員工，支援篩選與分頁       |
| `erpnext_expense_claim_create`     | 建立費用報銷單                 |
| `erpnext_expense_claim_list`       | 列出費用報銷單，支援篩選與分頁 |
| `erpnext_leave_application_create` | 建立請假申請                   |
| `erpnext_leave_application_get`    | 讀取單一請假申請，含欄位與子表 |
| `erpnext_leave_application_list`   | 列出請假申請，支援篩選與分頁   |
| `erpnext_leave_balance`            | 依已送出的配額計算員工假期餘額 |
| `erpnext_payroll_entry_list`       | 列出薪資分錄，支援篩選與分頁   |
| `erpnext_salary_slip_get`          | 讀取單一薪資單，含欄位與子表   |
| `erpnext_salary_slip_list`         | 列出薪資單，支援篩選與分頁     |

</details>

<details>
<summary><b>專案</b>（9 個工具）</summary>

| 工具                     | 功能                         |
| ------------------------ | ---------------------------- |
| `erpnext_project_create` | 建立專案                     |
| `erpnext_project_get`    | 讀取單一專案，含欄位與子表   |
| `erpnext_project_list`   | 列出專案，支援篩選與分頁     |
| `erpnext_task_create`    | 建立任務                     |
| `erpnext_task_get`       | 讀取單一任務，含欄位與子表   |
| `erpnext_task_list`      | 列出任務，支援篩選與分頁     |
| `erpnext_task_update`    | 更新任務                     |
| `erpnext_timesheet_get`  | 讀取單一工時表，含欄位與子表 |
| `erpnext_timesheet_list` | 列出工時表，支援篩選與分頁   |

</details>

<details>
<summary><b>出貨</b>（5 個工具）</summary>

| 工具                           | 功能                         |
| ------------------------------ | ---------------------------- |
| `erpnext_delivery_note_create` | 建立出貨單                   |
| `erpnext_delivery_note_get`    | 讀取單一出貨單，含欄位與子表 |
| `erpnext_delivery_note_list`   | 列出出貨單，支援篩選與分頁   |
| `erpnext_shipment_get`         | 讀取單一貨運，含欄位與子表   |
| `erpnext_shipment_list`        | 列出貨運，支援篩選與分頁     |

</details>

<details>
<summary><b>製造</b>（7 個工具）</summary>

| 工具                        | 功能                                 |
| --------------------------- | ------------------------------------ |
| `erpnext_bom_get`           | 讀取單一物料清單 (BOM)，含欄位與子表 |
| `erpnext_bom_list`          | 列出物料清單 (BOM)，支援篩選與分頁   |
| `erpnext_job_card_get`      | 讀取單一工作卡，含欄位與子表         |
| `erpnext_job_card_list`     | 列出工作卡，支援篩選與分頁           |
| `erpnext_work_order_create` | 建立工單                             |
| `erpnext_work_order_get`    | 讀取單一工單，含欄位與子表           |
| `erpnext_work_order_list`   | 列出工單，支援篩選與分頁             |

</details>

<details>
<summary><b>CRM</b>（8 個工具）</summary>

| 工具                       | 功能                           |
| -------------------------- | ------------------------------ |
| `erpnext_campaign_list`    | 列出行銷活動，支援篩選與分頁   |
| `erpnext_contact_get`      | 讀取單一聯絡人，含欄位與子表   |
| `erpnext_contact_list`     | 列出聯絡人，支援篩選與分頁     |
| `erpnext_lead_create`      | 建立潛在客戶                   |
| `erpnext_lead_get`         | 讀取單一潛在客戶，含欄位與子表 |
| `erpnext_lead_list`        | 列出潛在客戶，支援篩選與分頁   |
| `erpnext_opportunity_get`  | 讀取單一商機，含欄位與子表     |
| `erpnext_opportunity_list` | 列出商機，支援篩選與分頁       |

</details>

<details>
<summary><b>資產</b>（8 個工具）</summary>

| 工具                             | 功能                               |
| -------------------------------- | ---------------------------------- |
| `erpnext_asset_category_list`    | 列出資產類別，支援篩選與分頁       |
| `erpnext_asset_create`           | 建立資產                           |
| `erpnext_asset_get`              | 讀取單一資產，含欄位與子表         |
| `erpnext_asset_list`             | 列出資產，支援篩選與分頁           |
| `erpnext_asset_maintenance_get`  | 讀取單一資產維護紀錄，含欄位與子表 |
| `erpnext_asset_maintenance_list` | 列出資產維護紀錄，支援篩選與分頁   |
| `erpnext_asset_movement_get`     | 讀取單一資產移轉，含欄位與子表     |
| `erpnext_asset_movement_list`    | 列出資產移轉，支援篩選與分頁       |

</details>

<details>
<summary><b>通用操作</b>（13 個工具）</summary>

| 工具                    | 功能                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `erpnext_doc_assign`    | 以 Frappe 原生指派將任一文件指派給使用者                                           |
| `erpnext_doc_cancel`    | 取消任一已送出的文件                                                               |
| `erpnext_doc_create`    | 建立任一 DocType 的文件                                                            |
| `erpnext_doc_delete`    | 刪除任一文件（通常僅限草稿）                                                       |
| `erpnext_doc_get`       | 依 DocType 與名稱讀取任一文件                                                      |
| `erpnext_doc_list`      | 列出任一 DocType 的文件，支援篩選與分頁                                            |
| `erpnext_doc_submit`    | 送出任一草稿文件                                                                   |
| `erpnext_doc_unassign`  | 移除任一文件上單一使用者的指派                                                     |
| `erpnext_doc_update`    | 部分更新任一文件                                                                   |
| `erpnext_file_download` | 為文件檢視器下載單一附件（由主機中介；由檢視器呼叫，Code Mode 下對模型隱藏）       |
| `erpnext_file_list`     | 列出文件的附件                                                                     |
| `erpnext_file_upload`   | 將 base64 編碼內容附加到文件（私有檔案）                                           |
| `erpnext_method_call`   | 呼叫允許清單內的 Frappe 方法（除非 `ERPNEXT_METHOD_ALLOWLIST` 允許，否則一律拒絕） |

</details>

<details>
<summary><b>看板</b>（2 個工具）</summary>

| 工具                       | 功能                              |
| -------------------------- | --------------------------------- |
| `erpnext_kanban_get_board` | Task、Opportunity 或 Issue 的看板 |
| `erpnext_kanban_move_card` | 將卡片移到另一欄（寫入狀態）      |

</details>

<details>
<summary><b>分析</b>（17 個工具）</summary>

| 工具                        | 功能                                                    |
| --------------------------- | ------------------------------------------------------- |
| `erpnext_ar_aging`          | 依客戶列出應收帳款帳齡（0-30、31-60、61-90、90 天以上） |
| `erpnext_gross_profit`      | 依品項或客戶顯示營收長條與毛利率折線                    |
| `erpnext_kpi_gross_margin`  | KPI：估計毛利率                                         |
| `erpnext_kpi_orders`        | KPI：本月銷售訂單數與上月差異                           |
| `erpnext_kpi_outstanding`   | KPI：未收應收帳款                                       |
| `erpnext_kpi_overdue`       | KPI：逾期發票的筆數與金額                               |
| `erpnext_kpi_revenue`       | KPI：本月營收、差異與 6 個月迷你圖                      |
| `erpnext_order_breakdown`   | 依客戶與狀態分解銷售訂單（堆疊長條或圓餅）              |
| `erpnext_price_vs_qty`      | 各品項售價對訂購數量的散佈圖                            |
| `erpnext_product_radar`     | 以庫存、價值、訂單與營收比較品項的雷達圖                |
| `erpnext_profit_loss`       | 每月收入對支出與淨利                                    |
| `erpnext_revenue_trend`     | 每月營收趨勢（折線或面積）                              |
| `erpnext_revenue_vs_orders` | 各客戶的營收長條與訂單數折線                            |
| `erpnext_sales_chart`       | 依客戶、品項或狀態顯示營收（長條或環圈）                |
| `erpnext_sales_funnel`      | 潛在客戶、商機、報價、訂單漏斗與轉換率                  |
| `erpnext_stock_chart`       | 庫存量長條圖                                            |
| `erpnext_stock_treemap`     | 依品項或倉庫的庫存價值樹狀圖                            |

</details>

<details>
<summary><b>Buy</b>（1 個工具）</summary>

| 工具                  | 功能                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `erpnext_buy_capture` | 唯讀擷取指定的商業文件，輸出標準化 JSON 與 SHA-256（見[工具參考](docs/tools.md#buy--buy-evidence-viewer)） |

</details>

<details>
<summary><b>設定</b>（3 個工具）</summary>

| 工具                     | 功能                                   |
| ------------------------ | -------------------------------------- |
| `erpnext_company_create` | 建立公司                               |
| `erpnext_company_list`   | 列出公司，支援篩選與分頁               |
| `erpnext_user_list`      | 列出可指派使用者（啟用中的系統使用者） |

</details>

在 Code Mode 中，模型只看到一個工具：

| 工具      | 功能                                                                        |
| --------- | --------------------------------------------------------------------------- |
| `execute` | 針對 `erp.catalog` 執行 JavaScript 函式本體、組合儀表板、儲存與重跑程式片段 |

## 檢視器

九個互動式 [MCP Apps](https://github.com/modelcontextprotocol/ext-apps)
檢視，註冊為 `ui://mcp-erpnext/{name}`：

| 資源                                   | 顯示內容                                                      | 資料來源                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui://mcp-erpnext/doc-viewer`          | 單一文件的欄位與子表、附件、受保護的送出與取消                | `erpnext_doc_get` 與各專用 `*_get` 工具                                                                                                                                                                                                                                    |
| `ui://mcp-erpnext/doclist-viewer`      | 可排序、篩選、分頁、匯出 CSV 並含內嵌明細的文件表格           | `erpnext_doc_list` 與各 `*_list` 工具                                                                                                                                                                                                                                      |
| `ui://mcp-erpnext/invoice-viewer`      | 銷售訂單、銷售發票或報價單，含明細合計、付款、送出與取消      | `erpnext_sales_order_get`、`erpnext_sales_invoice_get`、`erpnext_quotation_get`                                                                                                                                                                                            |
| `ui://mcp-erpnext/stock-viewer`        | 以顏色標示數量的庫存餘額、品項明細與異動                      | `erpnext_stock_balance`                                                                                                                                                                                                                                                    |
| `ui://mcp-erpnext/chart-viewer`        | 以 Recharts 渲染的 12 種圖表，支援資料點與系列導覽            | `erpnext_stock_chart`、`erpnext_sales_chart`、`erpnext_revenue_trend`、`erpnext_order_breakdown`、`erpnext_revenue_vs_orders`、`erpnext_stock_treemap`、`erpnext_product_radar`、`erpnext_price_vs_qty`、`erpnext_ar_aging`、`erpnext_gross_profit`、`erpnext_profit_loss` |
| `ui://mcp-erpnext/kanban-viewer`       | Task、Opportunity、Issue 的可讀寫看板，支援拖放與行內編輯     | `erpnext_kanban_get_board`（移動透過 `erpnext_kanban_move_card`）                                                                                                                                                                                                          |
| `ui://mcp-erpnext/kpi-viewer`          | 大數字、差異、迷你圖與趨勢                                    | `erpnext_kpi_revenue`、`erpnext_kpi_outstanding`、`erpnext_kpi_orders`、`erpnext_kpi_gross_margin`、`erpnext_kpi_overdue`                                                                                                                                                  |
| `ui://mcp-erpnext/funnel-viewer`       | 含轉換率的銷售漏斗                                            | `erpnext_sales_funnel`                                                                                                                                                                                                                                                     |
| `ui://mcp-erpnext/buy-evidence-viewer` | 已錄製的 Buy 工作階段：完整、部分、未解析與不可用的投影，唯讀 | 由主機套用的已錄製工作階段（`viewer.session.apply`）；`erpnext_buy_capture` 回傳擷取的文件                                                                                                                                                                                 |

`ui://mcp-erpnext/buy-evidence-manifest` 是描述 Buy App 契約的 JSON
資源，不是檢視器。在 Code Mode 中，伺服器另外提供位於
`ui://mcp-erpnext/code-mode` 的儀表板外殼。

檢視器使用主機宣告的能力（`serverTools`、`downloadFile`、`updateModelContext`、`message.text`）；缺少這些能力時仍可本機檢視，不支援的動作會被省略。互動模型、語系與重新整理規則：[`docs/viewers.md`](docs/viewers.md)。

## 設定

| 變數                                                                        | 必要 | 說明                                                                                                  |
| --------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------- |
| `ERPNEXT_URL`                                                               | 是   | ERPNext 基底 URL，自行託管（`http://localhost:8000`）或雲端（`https://mycompany.erpnext.com`）        |
| `ERPNEXT_API_KEY`                                                           | 是   | 使用者設定中的 API 金鑰                                                                               |
| `ERPNEXT_API_SECRET`                                                        | 是   | 使用者設定中的 API 密鑰                                                                               |
| `ERPNEXT_MODE`                                                              | 否   | `standard`（預設）或 `code-mode`。`--mode=` 旗標優先                                                  |
| `ERPNEXT_MAX_UPLOAD_BYTES`                                                  | 否   | 解碼後檔案上傳大小上限，單位位元組（預設 10 MiB）                                                     |
| `ERPNEXT_MAX_DOWNLOAD_BYTES`                                                | 否   | 附件下載大小上限，單位位元組（預設 10 MiB）                                                           |
| `ERPNEXT_METHOD_ALLOWLIST`                                                  | 否   | 以逗號分隔的精確方法路徑或 `prefix.*`。未設定時 `erpnext_method_call` 拒絕所有方法；`*` 允許全部      |
| `ERPNEXT_CATEGORIES`、`ERPNEXT_EXCLUDE_CATEGORIES`、`ERPNEXT_EXCLUDE_TOOLS` | 否   | 工具選擇；CLI 旗標優先                                                                                |
| `MCP_MRTR_SIGNING_KEY`                                                      | 否   | 多輪往返請求的簽署金鑰（64 個小寫十六進位字元）。在 `standard` 模式為選用；Code Mode 預設產生暫時金鑰 |

快取、程式片段儲存與 HTTP
驗證變數：[`docs/environment-variables.md`](docs/environment-variables.md)。

## 安全與信任邊界

- 伺服器使用您設定的 API 金鑰與密鑰連線 ERPNext。它們只會傳送到
  `ERPNEXT_URL`，不會被記錄或持久化。請授予 API
  使用者代理所需的最小角色：ERPNext 以該使用者檢查權限。
- standard 模式不執行任何使用者程式碼。Code Mode 在 QuickJS worker
  中執行代理撰寫的 JavaScript，且僅在設定 `--mode=code-mode` 時啟動。
- 在 Code Mode 中，每次寫入都需要明確核准。支援 MCP request/retry
  與表單徵詢的主機會顯示原生確認；MCP Apps
  主機會在工作區顯示提案。沒有確認流程的純文字主機可讀取記錄但不能寫入。HTTP
  寫入需要已驗證的 MCP 身分。
- 核准僅能使用一次，五分鐘後過期，並屬於發起的身分與程式。啟動新程式或重新啟動伺服器需要重新核准。若後續步驟被取消或失敗，先前的步驟可能已成功，因此重試前請檢查受影響的記錄。日誌與核准票證存在伺服器記憶體中。請只執行一個伺服器程序。
- `erpnext_method_call` 預設拒絕，並由 `ERPNEXT_METHOD_ALLOWLIST`
  把關。附件位元組只會經由主機的 `downloadFile` 能力傳給檢視器，絕不透過 ERPNext
  檔案 URL。
- 在 HTTP 模式下，請在前端終止 TLS 並限制網路存取。回報漏洞請見
  [`SECURITY.md`](SECURITY.md)。

## 開發

```bash
deno task test          # 單元測試，不需要 ERPNext
deno task check         # 型別檢查
deno task pre-commit    # 格式檢查、lint、型別檢查
cd src/ui && npm ci && node build-all.mjs   # 建置檢視器（或：deno task ui:build）
deno task capture:record && deno task capture:docs   # 重新產生 docs/fixtures 與 docs/assets
```

- `deno task ui:dev-host` 透過根目錄 `.env` 以真實 ERPNext
  提供檢視器。[本機測試主機](src/ui/dev-host/README.md)。
- `deno task bench` 以含控制 API 的假 ERPNext
  提供真實伺服器與檢視器，供沒有憑證的代理與 CI
  使用。[即時測試台](scripts/bench/README.md)。
- npm 套件是自成一體的打包檔（Node 20 以上）。`bin/` 內的 `sandbox-worker.mjs`
  與 `emscripten-module.wasm` 位於伺服器旁，三者必須放在一起。在 Deno
  下，程序必須被允許啟動 worker 並讀取該 `.wasm` 檔案。
- 結構：[`docs/architecture.md`](docs/architecture.md)。慣例：[`AGENTS.md`](AGENTS.md)。貢獻：[`CONTRIBUTING.md`](CONTRIBUTING.md)。

更多文件：

- **學習**：[第一次工具呼叫](docs/tutorial-first-tool-call.md)
- **操作**：[填入全新 ERPNext](docs/fresh-instance-setup.md)、[執行 HTTP 伺服器](docs/http-deployment.md)、[設定 OAuth](docs/oauth-setup.md)、[從 3.0 遷移到 3.1](docs/migration-3.0-to-3.1.md)、[遷移到 MCP 2026-07-28](docs/migration-mcp-spec-2026-07-28.md)
- **查詢**：[工具](docs/tools.md)、[環境變數](docs/environment-variables.md)、[DocType 涵蓋範圍](docs/coverage.md)、[分頁](docs/pagination.md)
- **理解**：[概念](docs/concepts.md)、[檢視器](docs/viewers.md)、[ERPNext 特性](docs/erpnext-quirks.md)

發布說明：[最新版本](https://github.com/Casys-AI/mcp-erpnext/releases/latest)與
[CHANGELOG](CHANGELOG.md)。

## 授權條款

MIT，見 [LICENSE](LICENSE)。
