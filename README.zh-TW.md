[English](README.md) | 繁體中文

# @casys/mcp-erpnext

[![JSR](https://jsr.io/badges/@casys/mcp-erpnext)](https://jsr.io/@casys/mcp-erpnext)
[![npm](https://img.shields.io/npm/v/@casys/mcp-erpnext?logo=npm&color=cb3837)](https://www.npmjs.com/package/@casys/mcp-erpnext)
[![CI](https://github.com/Casys-AI/mcp-erpnext/actions/workflows/test.yml/badge.svg)](https://github.com/Casys-AI/mcp-erpnext/actions/workflows/test.yml)
[![MCP](https://img.shields.io/badge/MCP-server-1f6feb?logo=modelcontextprotocol&logoColor=white)](https://modelcontextprotocol.io)
[![M8ven Score](https://m8ven.ai/badge/mcp/casys-ai-mcp-erpnext-1kev4k)](https://m8ven.ai/mcp/casys-ai-mcp-erpnext-1kev4k)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

讓任何相容 MCP 的 AI 智慧代理操作您的 [ERPNext](https://erpnext.com) / Frappe
執行個體 — 文件、工作流程，以及主機內的互動式檢視器（Claude Desktop、 Claude
Code、VS Code Copilot 或自訂代理）。

支援**自行託管**與 **ERPNext Cloud**（frappe.cloud）執行個體。

> 基於 **[@mcpview/server](https://github.com/mcpview/mcpview)** 構建 —
> 這是驅動本專案的 MCP 伺服器框架（並行處理、驗證、MCP Apps、可觀測性）。詳見
> [mcpview.dev](https://mcpview.dev)。

> **兩種伺服器模式 — Standard（預設）與選用的 Code Mode。** 預設情況下，
> `@casys/mcp-erpnext` 直接提供完整的具型別 `erpnext_*` 工具目錄
> （`--mode=standard`），與所有現有 MCP 主機完全相容。若要啟用 **Code Mode**，
> 請加上 `--mode=code-mode`（或設定 `ERPNEXT_MODE=code-mode`），向 LLM 提供單一
> `execute` 工具，並支援 QuickJS worker 沙盒、Compose 多面板儀表板、可重複執行的
> 參數化程式片段，以及明確的寫入確認流程。
>
> npm 與 JSR 套件皆內附選用的
> [ERPNext Code Mode 技能](skills/erpnext-code-mode/SKILL.md)，協助 LLM 探索可用
> 操作、組合連動儀表板與跨對話儲存／重跑查詢。詳見
> [Code Mode（選用）](#code-mode選用)
> 與[安裝 Code Mode 技能](#安裝-code-mode-技能)。

## 截圖

在 MCP 主機中渲染的互動式檢視器，完全由工具結果驅動。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/doclist-viewer.png" alt="Document list viewer with chip filters and inline detail" width="100%"><br>
      <sub><b>doclist-viewer</b> — 任何 DocType 皆可呈現為可排序的表格，含晶片篩選器及內嵌詳細面板</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/invoice-viewer.png" alt="Invoice viewer with line items and actions" width="100%"><br>
      <sub><b>invoice-viewer</b> — 顯示交易方、明細項目、品項下鑽及提交／取消／付款功能的發票檢視器</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/funnel-viewer.png" alt="Sales funnel viewer" width="100%"><br>
      <sub><b>funnel-viewer</b> — 潛在客戶 → 商機 → 報價 → 訂單，含轉換率</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/kpi-viewer.png" alt="KPI viewer with sparkline" width="100%"><br>
      <sub><b>kpi-viewer</b> — 大數字 KPI，含與上期對比的差異值及走勢迷你圖</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/chart-viewer.png" alt="Chart viewer" width="100%"><br>
      <sub><b>chart-viewer</b> — 通用 Recharts 渲染器（範例：庫存水位）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/stock-viewer.png" alt="Stock balance viewer" width="100%"><br>
      <sub><b>stock-viewer</b> — 庫存結餘，含色碼數量標籤</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/kanban-viewer.png" alt="Read-write kanban board" width="100%"><br>
      <sub><b>kanban-viewer</b> — 可讀寫的看板（Task / Opportunity / Issue），含內嵌編輯</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/profit-loss.png" alt="Profit and loss composed chart" width="100%"><br>
      <sub><b>chart-viewer</b> — 複合雙軸圖表（範例：損益表）</sub>
    </td>
  </tr>
</table>

## 發布版本

目前版本的重點說明請參閱[最新發布](https://github.com/Casys-AI/mcp-erpnext/releases/latest)，
完整的發布歷程請參閱 [CHANGELOG](CHANGELOG.md)。

## 文件

依照 [Diátaxis](https://diataxis.fr) 依「你正在做什麼」分類：

|                       |                                                                                                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **學習** — 第一次接觸 | [第一次工具呼叫](docs/tutorial-first-tool-call.md) — 四個步驟，從零到看見回應                                                                                                                                                                   |
| **執行** — 有明確目標 | [建立主檔資料](docs/fresh-instance-setup.md) · [執行 HTTP 伺服器](docs/http-deployment.md) · [設定 OAuth](docs/oauth-setup.md) · [從 3.0 遷移至 3.1](docs/migration-3.0-to-3.1.md) · [遷移至 2026-07-28](docs/migration-mcp-spec-2026-07-28.md) |
| **查閱**              | [工具](docs/tools.md) · [環境變數](docs/environment-variables.md) · [DocType 涵蓋範圍](docs/coverage.md) · [儲存庫結構](docs/architecture.md)                                                                                                   |
| **理解原理**          | [設計概念](docs/concepts.md) — 連結解析、傳輸方式、MRTR，以及各層快取的差異                                                                                                                                                                     |

## 快速開始

### 前置條件

在 ERPNext 中產生 API 憑證：

1. 登入 ERPNext → 右上角選單 → **My Settings**
2. **API Access** 區段 → **Generate Keys**
3. 複製 `API Key` 與 `API Secret`

### Claude Desktop / Claude Code（npm）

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

> **支援 ERPNext Cloud** — 將 `ERPNEXT_URL` 設定為您的 Frappe Cloud URL（例如
> `https://mycompany.erpnext.com` 或 `https://mysite.frappe.cloud`）。API
> 金鑰驗證在自行託管與雲端執行個體上的操作方式相同。

### VS Code Copilot

新增至 `.vscode/mcp.json`：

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

### Deno（stdio）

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

### HTTP 模式

若需要多個用戶端共用一個常駐伺服器，而非每個用戶端各自啟動一個行程：
[如何執行 HTTP 伺服器](docs/http-deployment.md)。 請注意，3.0.0 對 2026 年前的
HTTP 用戶端屬於破壞性變更。

### Code Mode（選用）

預設的標準模式（`--mode=standard`）直接提供所有 `erpnext_*` 工具，啟動時不會建立
沙盒。若要啟用 **Code Mode**，加入 `--mode=code-mode`（或在 `env` 中設定
`ERPNEXT_MODE=code-mode`）：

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

### 安裝 Code Mode 技能

npm 與 JSR 套件包含選用技能，路徑為 `skills/erpnext-code-mode/SKILL.md`。

**ChatGPT 網頁版。** 在「Plugins」選擇「Add custom MCP server」，輸入已啟用
`--mode=code-mode`（或 `ERPNEXT_MODE=code-mode`）的伺服器 HTTPS `/mcp`
網址，然後 建立並安裝外掛程式。請參閱
[ChatGPT MCP 連線設定](https://developers.openai.com/api/docs/guides/custom-mcp-server)。

在「Skills」分頁選擇「Create → Upload from your computer」，匯入套件中的
`SKILL.md` 或對應
[GitHub 發行版本](https://github.com/Casys-AI/mcp-erpnext/releases)中的
`erpnext-code-mode-skill.zip`。請參閱
[ChatGPT 技能說明](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)。

**支援 Agent Skills 的本機用戶端。** 在專案目錄中使用 Vercel Skills CLI。以下以
Codex 為例。若使用其他受支援的用戶端，請將 `-a` 設為該用戶端的識別名稱。請參閱
[Skills CLI 指令說明](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)。

```sh
npm install -D @casys/mcp-erpnext
npx --yes skills add ./node_modules/@casys/mcp-erpnext/skills/erpnext-code-mode -a codex -y
```

### 類別篩選

僅載入您所需的類別：

```bash
npx -y @casys/mcp-erpnext --categories=sales,inventory
```

另支援排除類別或個別工具，並可使用對應的環境變數：

```bash
deno run -A server.ts --categories=sales,inventory,operations --exclude-tools=erpnext_file_upload,erpnext_doc_delete
```

CLI 值會分別覆寫 `ERPNEXT_CATEGORIES`、`ERPNEXT_EXCLUDE_CATEGORIES` 與
`ERPNEXT_EXCLUDE_TOOLS`。被排除的工具無法呼叫，也不會出現在檢視器操作或快取
預熱中。請使用 `--flag=value`；無效的排除條件或最終沒有工具時會阻止啟動。
完整規則請見[工具選擇](docs/environment-variables.md#tool-selection)。

## 全新執行個體設定

全新的 ERPNext 執行個體沒有主檔資料，因此業務工具會因驗證失敗而無法使用。
請見[為全新 ERPNext 執行個體建立主檔資料](docs/fresh-instance-setup.md)。

## UI 檢視器

九個互動式 [MCP Apps](https://github.com/modelcontextprotocol/ext-apps)
檢視器，已登錄為 `ui://mcp-erpnext/{name}`：

| 檢視器                | 說明                                               | 互動功能                                                            |
| --------------------- | -------------------------------------------------- | ------------------------------------------------------------------- |
| `doc-viewer`          | 顯示欄位與子表格的通用 ERPNext 文件                | 依能力啟用附件、具型別導覽、受保護的提交／取消及原始 JSON。         |
| `doclist-viewer`      | 通用文件表格，支援排序、篩選、分頁與 CSV 匯出      | 內嵌詳情、具型別的巢狀導覽、提交／取消，以及精簡的狀態篩選器。      |
| `invoice-viewer`      | 含交易方、品項及合計的銷售訂單、銷售發票與報價單   | 品項、庫存、交易方與付款導覽，以及受保護的提交／取消操作。          |
| `stock-viewer`        | 含色碼數量標籤的庫存結餘表格                       | 品項詳情、近期異動、庫存圖表與庫存記錄導覽。                        |
| `chart-viewer`        | 通用圖表渲染器（透過 Recharts 支援 12 種圖表類型） | 精確的資料點／數列導覽，以及簡單與組合圖表的作用中內容選取。        |
| `kanban-viewer`       | 可讀寫的 Task、Opportunity、Issue 看板             | 拖放、內嵌編輯、循序儲存，以及具型別的相關文件導覽。                |
| `kpi-viewer`          | 含差異值、迷你圖與趨勢的大數字卡片                 | 數值與趨勢導覽，以及有上限的作用中內容選取。                        |
| `funnel-viewer`       | 含轉換率的梯形銷售漏斗                             | 保留期間條件的階段導覽，以及有上限的作用中內容選取。                |
| `buy-evidence-viewer` | 不可變的封存 Buy 證據（僅限已記錄的工作階段）      | 標示完整、部分、未解決或不可用的投影；沒有即時 ERP 重新整理或異動。 |

檢視器與 Buy 結果欄位會使用主機語言：英文、法文、簡體中文、繁體中文、印地語、
孟加拉語、泰米爾語與烏爾都語。中文的文字系統標記優先於地區標記；未指定文字
系統時，`zh-TW`、`zh-HK` 與 `zh-MO` 會使用繁體中文。烏爾都語採用由右至左
的文件方向。主機後續變更語言時，介面會更新語言與方向，無須重新載入。3.2 的 App
等待與拒絕畫面仍使用英文；這些共用畫面的主機語言支援仍待上游 MCP View 補足。

### 導覽與作用中內容

所有九個檢視器皆採用零延遲互動模型：單擊或輕觸立即（0 ms）展開詳情或同步相鄰
Compose 面板；將表頭的精簡切換開關從「檢視」切到「選取」（按 `Escape` 或切回
「檢視」即可退出），或使用 `Cmd/Ctrl+點擊`、框選拖曳、`Shift+Space`、長按，
即可將資料加入或移出作用中上下文（無下鑽動作的標題列與已開啟的看板卡片視窗亦可
直接加入）。

檢視器會依主機宣告的能力，逐步採用最合適的互動方式：

- `serverTools` 透過 `app.callServerTool()`，直接在目前檢視器內開啟具型別的
  清單、文件或圖表層級。麵包屑與返回導覽會還原各層級的介面狀態。
- `downloadFile` 讓主機確認並儲存以大小上限保護的內嵌附件。目前原始碼另要求 MCP
  用戶端先宣告 MCP Apps 擴充功能與 HTML MIME 類型，才會提供檔案內容。
  檢視器不會直接開啟 ERPNext 的檔案 URL。
- `updateModelContext` 可將圖表、KPI 與漏斗中的選取項目加入有上限的作用中內容。
  精簡的內容晶片最多保留八個項目，並可逐項移除或全部清除。傳送的快照只包含
  使用者選取的值，不含給模型的隱藏指令。
- 無法直接導覽或更新內容時，`message.text` 會保留 `app.sendMessage()` 作為
  對話式後備方式。
- 主機未提供上述能力時，仍可使用本機檢視功能，不支援的遠端操作則不會顯示。
- Buy 證據檢視器僅接受已記錄的工作階段，不會呼叫伺服器工具、重新整理即時文件
  或異動 ERP 狀態。

伺服器會提供具型別的導覽後設資料，以及各檢視器實際可呼叫的
`_availableTools`，因此在類別篩選的部署中不會顯示未載入的工具。

### 重新整理模式

唯讀檢視器會在重新取得焦點或使用重新整理控制項時重新驗證。資料異動後只會
透過明確的唯讀工具讀回已提交狀態，不會自動重播寫入工具。若較新的主機資料或
異動結果已生效，較舊或重疊的重新整理回應會被忽略。
已確認的文件異動會把目前導覽堆疊中可能衍生的快照標記為過期；只有在該畫面
實際重新讀取後才會移除標記。3.2 不會自動同步彼此分離的 MCP Apps。

### 建置 UI 檢視器

```bash
cd src/ui
npm ci
node build-all.mjs
```

開發時，可在儲存庫根目錄執行 `deno task ui:dev-host`。
[本機測試主機](src/ui/dev-host/README.md) 使用實際的本機 MCP 伺服器及其建置後的
檢視器，並自動重新建置及載入，無須重新啟動桌面用戶端。 開啟
`http://127.0.0.1:5177/?viewer=doclist` 即可查看 ERPNext 的實際公司清單。
此主機會記錄檢視器送出的上下文更新，但沒有連接模型或對話；模型是否使用
上下文，以及對話操作是否正常，仍須在桌面主機驗證。

## Buy 證據擷取

**一個**唯讀工具與**一個**已記錄的 App。它們不會採購、建立 BOM／RFQ／PO、
重新整理即時文件、取代通用 ERP 檢視器，或驗證即時 ERPNext 執行個體。

- 工具：`erpnext_buy_capture`。僅限封閉的 DocType 集合：Item、BOM、Item Price、
  Supplier Quotation、Supplier、Price List、UOM、Currency Exchange。兩次繞過
  快取的讀取必須具有相同的 `modified` 與封閉投影指紋，才會回傳暫時性的 標準化
  JSON、SHA-256 與位元組數。呼叫者不能傳入 `sourceInstance`、URL、
  憑證、`capturedAt` 或摘要。Digital Thread 把這些位元組存入自己的 CAS；
  此伺服器不另存一份 CAS。
- App：`io.casys.mcp-erpnext.buy-evidence`，App 版本為 `3.1.0`，
  與套件版本獨立。資源為 `ui://mcp-erpnext/buy-evidence-viewer`
  （`text/html;profile=mcp-app`），manifest 為
  `ui://mcp-erpnext/buy-evidence-manifest`（`application/json`）。只接受
  `viewer.session.apply`。完整、部分、未解決或不可用的投影會持續標示；沒有 即時
  DocViewer 重新整理、異動或 `app.callServerTool`。工作階段 `anchor` 指向封存的
  Digital Thread 產物（`provenance.bundleRef`），不是顯示投影的雜湊。
- 結果 `/2.0` 保留有上限的 `excludedLines`：未列入已定價明細的選定行 ID、
  數量、單位與原因。它不含金額、幣別或價格來源；已涵蓋的小計維持封存值，
  未解決明細仍會顯示。記錄結果 `/1.0` 也繼續接受。
- 檢視器與其他 MCP Apps 一起建置。JSR/npm 發布產物會包含建置完成的 HTML 與 Buy
  TypeScript 模組；manifest 使用同一套 App 身分。

Digital Thread 負責組態與封存（`buy-configuration/1.0`、`buy-cost-bundle/1.0`、
`buy.capture-configuration-cost@1`、`buy.seal-configuration-cost@1`）。派送前
必須具有已驗證的 `commerce.read-erpnext-buy-source@1` 綁定。

## 工具

資料列表類的 `_list` 工具會透過 doclist-viewer 返回互動式結果，支援點擊列、
內嵌詳情及跨檢視器導覽；專用於附件的 `erpnext_file_list` 不會呈現
doclist-viewer。通用與專用的文件讀取會使用 doc-viewer，但銷售訂單、銷售發票及
報價單仍保留專用的 invoice-viewer。

- **Sales（銷售）** — 客戶、銷售訂單、發票及報價單，含完整的 CRUD、提交與取消。
- **Purchasing（採購）** — 供應商、採購訂單、採購發票、收貨單及供應商報價單。
- **Inventory（庫存）** — 品項、庫存結餘、倉庫及庫存記錄。
- **Accounting（會計）** — 科目表、日記帳分錄及付款記錄。
- **HR（人資）** — 員工、出勤、請假申請、薪資單、薪資處理及費用申報。
- **Project（專案）** — 專案、任務（含原生指派）及工時單。
- **Delivery（出貨）** — 出貨單及貨運單。
- **Manufacturing（製造）** — 物料清單（BOM）、工單及工作卡。
- **CRM** — 潛在客戶、商機、聯絡人及行銷活動。
- **Assets（資產）** — 資產、異動、維護紀錄及類別。
- **Operations（作業）** — 通用 CRUD、原生指派、附件清單、上傳、由主機代理下載，
  以及預設拒絕的 Frappe 方法呼叫（`erpnext_doc_*`、`erpnext_file_*`、
  `erpnext_method_call`）。
- **Kanban（看板）** — 支援拖放的 Task、Opportunity、Issue 可讀寫看板。
- **Analytics（分析）** — 圖表（長條圖、面積圖、樹狀圖、雷達圖、散佈圖、損益表
  等）、含迷你圖的 KPI，以及銷售漏斗。
- **Buy** — 商業文件的唯讀封存擷取（`erpnext_buy_capture`），以及不可變的
  已記錄工作階段證據檢視器；不會採購、建立 BOM／RFQ／PO，或驗證即時 ERP。
- **Setup（設定）** — 公司建立及可指派使用者清單。

完整的各工具參數說明請參閱 [`docs/tools.md`](docs/tools.md)。

## 環境變數

| 變數                         | 必填 | 說明                                                                                                                           |
| ---------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ERPNEXT_URL`                | 是   | ERPNext 基礎 URL — 自行託管（例如 `http://localhost:8000`）或雲端（例如 `https://mycompany.erpnext.com`）                      |
| `ERPNEXT_API_KEY`            | 是   | 來自使用者設定的 API Key                                                                                                       |
| `ERPNEXT_API_SECRET`         | 是   | 來自使用者設定的 API Secret                                                                                                    |
| `ERPNEXT_MODE`               | 否   | 伺服器模式：`standard`（預設，直接提供 `erpnext_*` 工具）或 `code-mode`（單一 `execute` 工具與 Compose）。CLI `--mode=` 優先。 |
| `ERPNEXT_MAX_UPLOAD_BYTES`   | 否   | 解碼後檔案上傳大小上限（正整數位元組；預設 10 MiB）                                                                            |
| `ERPNEXT_MAX_DOWNLOAD_BYTES` | 否   | 附件下載大小上限（正整數位元組；預設 10 MiB）                                                                                  |
| `ERPNEXT_METHOD_ALLOWLIST`   | 否   | 以逗號分隔的完整方法路徑或 `prefix.*`；未設定時 `erpnext_method_call` 會拒絕所有方法，`*` 則允許全部                           |
| `MCP_MRTR_SIGNING_KEY`       | 否   | 多輪請求的簽章金鑰，須為 64 個小寫十六進位字元。標準模式為選用；Code Mode 預設在啟動時產生暫時金鑰。                           |

**Code Mode 的變更確認流程。** 請以單一伺服器行程執行。支援 MCP
多輪表單的主機可顯示原生確認視窗； 支援 MCP Apps
的主機則可在工作區內顯示操作及其參數，由使用者決定是否繼續。
缺少確認介面的純文字主機仍可讀取資料。透過 HTTP 寫入時，MCP 用戶端須完成驗證。
ERPNext 使用已設定的 Frappe 憑證檢查權限。

每張確認憑證僅能使用一次，限原始身分和程式使用，五分鐘後失效。
伺服器在記憶體中保存待處理的確認與執行紀錄，重新啟動後需再次取得同意。
若後續步驟失敗或取消，之前已成功的步驟仍會生效。請先檢查受影響的 ERP
記錄，再執行新程式。

## 架構

工具依業務領域分組於 `src/tools/`，Frappe REST 用戶端不含任何相依套件， 每個 UI
檢視器則是 `src/ui/` 下的獨立建置。完整結構請見
[儲存庫結構](docs/architecture.md)。

## npm 套件

npm 套件（`@casys/mcp-erpnext`）是一個完全自包含的套件，無任何執行時相依套件。UI
檢視器已內嵌其中。需要 Node >= 20。`bin/` 目錄中亦隨附 `sandbox-worker.mjs` 與
`emscripten-module.wasm`（用於選用的 Code Mode
沙盒）；複製伺服器檔案時請一併保留。

## 貢獻

歡迎貢獻 — 請參閱 **[CONTRIBUTING.md](CONTRIBUTING.md)** 以開始，並參閱
[AGENTS.md](AGENTS.md) 了解完整的架構與慣例。

## 授權條款

MIT
