# Changelog

All notable changes to `@casys/mcp-erpnext` will be documented in this file.

## [Unreleased]

### Security

- **HTTP mode hardening**: every route (including `OPTIONS` and `/health`) now
  validates `Origin`, and `Host` when no MCP auth is configured; mismatches
  return `403` (`HTTP_ORIGIN_REJECTED`, `HTTP_HOST_REJECTED`). Browsers can no
  longer call tools from arbitrary web pages or via DNS rebinding. Clients that
  send no `Origin` (Claude Code, Codex, hubs, scripts) need no configuration;
  loopback origins are accepted when the server listens on loopback.
- CORS is disabled by default (previously `*`); enable it per origin with
  `MCP_HTTP_ALLOWED_ORIGINS`. Extra hostnames: `MCP_HTTP_ALLOWED_HOSTS`.
- Startup is refused on a non-loopback bind without MCP auth
  (`HTTP_AUTH_REQUIRED`) unless `MCP_HTTP_ALLOW_UNAUTHENTICATED=true`. Docker
  deployments must set `MCP_AUTH_TOKEN` and `MCP_AUTH_RESOURCE` (the public URL
  of `/mcp`) (recommended) or this opt-in.
- Invalid `MCP_HTTP_ALLOWED_*` values fail at startup (`HTTP_CONFIG_INVALID`).
- Without MCP auth, `Host` is mandatory on every runtime: a request without it
  is rejected with `403`, never matched against the URL (Deno rewrites a missing
  `Host` to `localhost`). HTTP/2 cleartext clients that send only `:authority`
  (never browsers) must also send `Host`.
- With `--port=0` the loopback and bind hosts are allowed on the port actually
  bound.

### Breaking (HTTP mode)

- Without MCP auth, clients must address the server with an allowed `Host`:
  `localhost`, `127.0.0.1`, `[::1]` (with or without the listening port) or the
  bind hostname. Calls by container or service name and a published port
  different from `--port` (e.g. `8080:7654` with `Host: localhost:8080`) must
  list those hosts in `MCP_HTTP_ALLOWED_HOSTS`. Authenticated deployments are
  not affected.
- Browser clients calling the server directly must list their origin in
  `MCP_HTTP_ALLOWED_ORIGINS` (CORS headers are sent only to listed origins).
- Logs: the framework now reports `HTTP handler ready (embedded mode ...)`
  before the server's own `HTTP server listening ...` line; the former
  `Server started HTTP mode` and `Tools available` lines are no longer emitted.

## [3.6.1] - 2026-12-01

- **Compact inline `Browse` / `Select` mode switch across all viewers**:
  - Replaced the flat `Select` / `Done` chip with a Direction B v2
    rounded-rectangle sliding switch (`role="switch"`, `aria-checked`) that
    toggles cleanly between `Browse` and `Select` (`Consulter` / `Sélectionner`)
    in all 8 locales (including RTL support for Urdu) and both light and dark
    themes.
  - Moved the active context basket (`Context · N`) and mode switch inline onto
    the wide viewer header row across `doclist-viewer`, `stock-viewer`,
    `chart-viewer`, `funnel-viewer`, `kanban-viewer`, `kpi-viewer`,
    `invoice-viewer`, `doc-viewer`, and `buy-evidence-viewer` (eliminating the
    empty second header row on desktop while keeping the dedicated
    `ContextChipRow` on mobile/narrow panels).
  - Removed the redundant `+ Context` button from KPI sparklines, charts,
    funnels, nested bar levels, and document/invoice headers (keeping a single
    unified context gesture everywhere, plus `+ Context` inside opened Kanban
    card modals).
- **Updated README viewer screenshots (`docs/assets/`)** to the current
  Direction B v2 visuals and aligned `README.md`, `README.zh-TW.md`, and
  `skills/erpnext-code-mode/SKILL.md` with the inline `Browse` / `Select`
  switch.

## [3.6.0] - 2026-12-01

- **Opt-in Code Mode (`--mode=code-mode` / `ERPNEXT_MODE=code-mode`) on stable**
  while keeping **`standard` mode as the default** (full `erpnext_*` tool
  catalog, zero breaking change from `3.5.0`, zero sandbox startup overhead when
  not enabled):
  - Opting into Code Mode exposes a single `execute` tool backed by the QuickJS
    worker sandbox of `@mcpview/compose@0.15.1`, Compose multi-panel linked
    dashboards (`erp.panel` / `erp.sync`), saved parameterized snippets
    (`MCP_SNIPPETS_DIR`), explicit single-use write confirmations, and the
    packaged `skills/erpnext-code-mode/SKILL.md`.
  - Invalid `--mode` / `ERPNEXT_MODE` values fail startup immediately with exit
    code 1 and a structured `INVALID_SERVER_MODE` diagnostic on stderr.
  - Note for users migrating from the `4.0.0-beta.*` `@next` prereleases: Code
    Mode programs now run in a worker thread on `@mcpview/compose`'s sandbox and
    report the framework's coded errors below.
- **Zero-latency interactions & Selection Mode across all viewers** (upgraded to
  `@mcpview/components@0.16.0` and `@mcpview/compose@0.15.1`):
  - Primary click/tap opens details or syncs sibling panels immediately at 0 ms
    (removing the 500 ms double-click wait).
  - Added a localized `Select` / `Done` (`Sélectionner` / `Terminer`) Selection
    Mode switch in `ActiveContextChip` (`Escape` exits), alongside 0 ms
    `Cmd/Ctrl+click`, marquee rectangle selection, `Shift+Space`, touch
    long-press, and a single contextual `+ Context` / `✓ Context` button inside
    inspected chart bars, Kanban card modals, and document/invoice headers.
  - Localized `ActiveContextChip` labels and summaries across all 8 locales
    (showing record ID + label on single-item groups without repeating counts or
    hardcoded English fragments).
  - Fixed Compose 50/50 split readability on `DoclistTable` (readable `NAME`
    column width, container-query hiding of trailing columns below 760 px, and a
    static lateral sync indicator instead of a downward accordion chevron when
    following a sibling panel).
  - Fixed Compose panel resize & move layout via `@mcpview/compose@0.15.1`
    (fluid neighbors flex instead of wrapping prematurely, dragging back
    restores the authored fluid `auto` width, and swapping a resized panel never
    leaves an empty leading column).
  - Fixed inline detail footer clearance above the sticky total row, localized
    Kanban card dates to the active viewer locale, and restored Kanban
    horizontal drag-scrolling outside Selection Mode.
- **Code Mode worker sandbox & error codes (`--mode=code-mode`):** Code Mode
  programs run in a worker thread on the sandbox of `@mcpview/compose` and
  report structured error codes. A program that computes for a long time no
  longer blocks the server. The limits are unchanged: 12 ERP calls, 1.5 s of CPU
  (waiting for ERPNext is not counted), 60 s of wall time, 16 MiB of memory and
  1 MiB of JSON per value. An agent or a saved snippet that reads the old codes
  must read the new ones:

  | Before                                                    | Now                                                                                                                        |
  | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
  | `PROGRAM_FAILED` (the program threw, a syntax error)      | `GUEST_ERROR` ("The program threw <Name>: <message>")                                                                      |
  | `PROGRAM_FAILED` (nothing returned, not JSON, over 1 MiB) | `RESULT_INVALID`                                                                                                           |
  | `PROGRAM_FAILED` (memory, stack)                          | `RESOURCE_LIMIT`                                                                                                           |
  | `PROGRAM_FAILED` (waits on a promise nothing resolves)    | `GUEST_STALLED`                                                                                                            |
  | `PROGRAM_FAILED` (empty code, over 16384 characters)      | `INVALID_INPUT`                                                                                                            |
  | `PROGRAM_TIMEOUT`                                         | `TIME_LIMIT` (the message says which ran out: CPU time, or the 60 s in all)                                                |
  | `CALL_LIMIT`                                              | `OPERATION_LIMIT` ("A program can make at most 12 ERP calls (call and callWithInput)")                                     |
  | `UNAWAITED_CALLS`                                         | `UNAWAITED_OPERATION` (for writes: "The program finished before awaiting <names>. These changes were not sent to ERPNext") |

  `UNKNOWN_OPERATION`, `CHANGE_CANCELLED` and `WRITE_APPLIED_THEN_FAILED` are
  unchanged. `PROGRAM_FAILED` remains, with a narrower meaning: a program that
  asked for writes could not finish and no write reached ERPNext. New codes an
  agent can read: `ARGUMENT_INVALID` (`erp.call` or `erp.callWithInput` used
  with the wrong shape), `PANEL_INVALID` and `SYNC_INVALID` (`erp.panel` or
  `erp.sync` used wrongly), `OPERATION_FAILED` (an ERP failure that carried no
  code of its own; its text is kept on one line, up to 400 characters, and for a
  write that may have reached ERPNext its recovery says to read the record
  first), `RECEIPT_TOO_LARGE` (a read returned more than 1 MiB; the program can
  catch it), `PARAMS_INVALID` (params that are not a JSON object, or over 1
  MiB), `INTERRUPTED` (stopped before finishing), `SANDBOX_UNAVAILABLE` and
  `SANDBOX_FAILED` (the sandbox itself could not run). ERP tool errors such as
  `[erpnext_doc_list] INVALID_FILTER: …` keep their own tool name, code and
  recovery.
- What a program can notice in Code Mode:
  - A caught error has the name `CodeModeError` (it was `ErpError`) and always
    has a `code`; an ERP failure without a code has the code `OPERATION_FAILED`,
    and its `message` is now the whole
    `[execute] OPERATION_FAILED: …. Recovery:
    …` text (it was the bare ERP
    text). The text of an error the program throws is kept up to 300 characters
    (400 before).
  - Rethrowing a caught ERP error itself (`throw error`) keeps its code for the
    agent. Throwing a copy (`throw new Error(error.message)`) is now reported as
    `GUEST_ERROR`.
  - The rule on calls the program does not await is unchanged: once the program
    has finished nothing more is sent, a read left behind is ignored, and a
    write left behind by a program that finished normally fails the run and is
    named. ERP calls run one at a time, in the order the program started them,
    so the loser of a `Promise.race` and the rest of a `Promise.all` that failed
    are still waiting for their turn: they are no longer sent when the program
    finishes right away. If the program goes on to await another call, they are
    sent in their turn, as before. A program that fails reports its own error;
    what it left behind is not sent either.
  - `erp.panel` and `erp.sync` now return a promise (they returned `undefined`).
    A selection the server refuses (not an original result, a bad title, a route
    between results that are not both selected) ends the program with
    `PANEL_INVALID` or `SYNC_INVALID` and cannot be caught with `try`/`catch`. A
    value that is not JSON, and a call over the budget, are refused on the line
    of the call like for `erp.call` (`ARGUMENT_INVALID`, `OPERATION_LIMIT`),
    where the program can catch them. They still take effect in the order they
    are written and need no `await`. A program may make at most 256 of them. A
    route now names its panels as they are at the end: a panel renamed after
    `erp.sync` carries its new title in the route.
  - A call of the wrong shape (`erp.call(name)` without an argument object, a
    name that is not a string, `erp.callWithInput` without `input`) fails when
    it is awaited, with `ARGUMENT_INVALID`. It used to fail on the line where it
    was written, before it counted: a call refused for its shape now counts as
    one of the 12 calls. A call of the wrong shape that is never awaited is
    never sent, like any other, so it does not fail for its shape. Arguments
    that are not JSON, or over 1 MiB, are still refused on the line of the call;
    this now includes an extra argument (it was ignored). Every argument crosses
    as JSON: a `toJSON` is used, and properties that are not JSON (`undefined`,
    functions) are dropped before `erp.panel` and `erp.sync` see them.
  - `erp` is now the program's parameter: `const erp = ...` or `let erp` is a
    SyntaxError, `globalThis.erp` is `undefined`, and `erp` itself is frozen.
    `erp.catalog` and `erp.params` are the program's own copies and are no
    longer frozen in depth. `this` is `undefined` (it was the global object),
    and `arguments[0]` is `erp`.
  - A value that cannot be serialized because the program's own `toJSON` threw
    is reported as `RESULT_INVALID`, without quoting what was thrown.
  - A program that returns nothing still fails, now with `RESULT_INVALID` "The
    program returned nothing"; `return null` is a valid result. As before, a
    program that selected views with `erp.panel` may end without `return`.
  - A read whose result cannot be given to the program (not JSON, over 1 MiB, no
    memory left for it) now fails that call with `OPERATION_FAILED`,
    `RECEIPT_TOO_LARGE` or `RESOURCE_LIMIT`, which the program can catch; it
    used to end the program. A write in the same case still ends the program,
    and `execute` reports `WRITE_APPLIED_THEN_FAILED`. An operation that returns
    no data gives the program `null`, a read and a write alike.
  - A program that allocated many objects after an `await` and finished
    correctly could fail with an engine assertion in its message. Its result now
    stands.
- For operators: the npm package now ships two more files next to the server in
  `bin/`, `sandbox-worker.mjs` and `emscripten-module.wasm`. Keep them together
  with `mcp-erpnext.mjs`. A Deno launch needs to be able to start a worker and
  to read that `.wasm` file; every documented launch command already uses
  `--allow-all`.
- Submit and cancel can now refuse to act on a document that changed since you
  read it. `erpnext_doc_submit`, `erpnext_doc_cancel`,
  `erpnext_sales_order_submit`, `erpnext_sales_order_cancel` and
  `erpnext_sales_invoice_submit` accept an optional `expected_modified`, the
  `modified` value of the document as you saw it. If the document is different
  when the action runs, including after a Code Mode confirmation, the call fails
  with `DOCUMENT_CHANGED` and nothing is sent to ERPNext. For submit, ERPNext's
  own lock also covers the instant that follows the check. Cancel cannot be
  locked by ERPNext, so a change made between the check and the cancellation is
  not caught. Without `expected_modified`, nothing changes.
- In Code Mode, an approved write that is refused before anything reaches
  ERPNext now keeps its own `[tool] CODE: … Recovery: …` message, followed by
  what was not sent, instead of being wrapped in `PROGRAM_FAILED`.
- The document, invoice and document-list viewers now use it: Submit and Cancel
  send the version of the document you were looking at when you opened the
  confirmation, in every viewer that offers them (including a followed invoice
  and the detail of an open list row). If the document changed since it was
  shown, the viewer says so ("nothing was sent"), reads the document again and
  offers the action again. It is not reported as done and nothing stays locked.
  A document shown without a `modified` value is still submitted as before.
- All eight viewers (chart, document list, document, funnel, invoice, kanban,
  KPI and stock) now update automatically every 15 seconds while they are
  visible, and still on focus. The refresh button is unchanged. The update is
  silent: no spinner and no "Refreshing…" label, the button stays as it is, and
  nothing you did on screen is lost (selection, open row, drill-down path, page,
  filter, sort, scroll, open dialog, typed text). A new answer is only applied
  when it differs from what is shown. A failed automatic update keeps the values
  on screen and says nothing; the next one applies. Only a refresh you ask for,
  or the re-read after your own write, shows the usual short message. Everything
  shown is kept up to date, not only the first screen: the open drill-down
  level, the attachments of a document, the detail of an open row or card, the
  item panels and the timesheet check of a task. Nothing is read while the tab
  is hidden, during a submit, cancel, move, drag or upload, while a confirmation
  is open, or while you are typing in a field.
- HTTP mode accepts attachments up to the upload limit (10 MiB, or
  `ERPNEXT_MAX_UPLOAD_BYTES`). Requests were capped at the framework default of
  1,000,000 bytes, so files above about 750 kB failed with HTTP 413. The request
  limit is now the base64 size of the largest file plus 1 MiB, and an invalid
  `ERPNEXT_MAX_UPLOAD_BYTES` fails HTTP startup.
- The funnel, stock, chart and KPI viewers re-read only the tools they accept
  (the funnel, stock, chart and KPI tools of their own view). A new result
  without a refresh request, or with a tool the view does not accept, now stops
  the automatic refresh on focus, instead of re-reading the previous data over
  it. An unreadable or failed result keeps the previous request, so focus and
  Retry still re-read what is on screen.
- The kanban viewer re-reads only `erpnext_kanban_get_board`, and a dragged card
  now holds every re-read, so the board no longer changes under the pointer. The
  re-read that follows a move is no longer lost when another drag starts before
  the move is confirmed. A re-read asked during a move (detail save, assignment,
  refresh button) now runs once the moves are done instead of being dropped.
- The invoice viewer re-reads only `erpnext_sales_invoice_get`,
  `erpnext_sales_order_get` and `erpnext_quotation_get`. As in the other
  viewers, a new result about something else without one of these requests stops
  the automatic refresh. A reread after a submit, cancel or upload that newer
  data replaces no longer reports "Refresh failed": it is asked again. The
  document viewer likewise no longer says "Submitted" before its reread has
  shown the document, and a payload without `_availableTools` is not read again
  on focus.
- The document list and document viewers follow the same rule: they re-read only
  the tools they accept, and a new result about something else without one stops
  the automatic refresh. In the document list, no focus re-read can land between
  a row action and its confirmation re-read.
- In the document and invoice viewers, from the click on a submit or cancel
  until a re-read the viewer started after the write has shown the document, a
  result the host pushes for that same document is ignored: it is not shown, and
  it changes neither the locked actions, the re-read, its request nor the tools
  on offer. The viewer's own re-read decides, so a result captured before the
  write can no longer put the old state back or leave the actions locked.
  Errors, unreadable results and results about another document are handled as
  before.
- A viewer keeps the way to re-read the document on screen: a host result for
  that same document without a usable refresh request no longer stops the
  automatic refresh. A result for a different document does not inherit it.
- A re-read owed after a write (submit, cancel, move, row action) that a host
  result replaces is now asked again, a few times at most, instead of being
  dropped. This also covers the document list and the kanban board, which could
  keep showing a state older than the write.
- The invoice viewer resumes the re-read that follows a submit, cancel or upload
  when opening another invoice interrupted it and that invoice was not shown
  (load failed, or you came back, including during the pause after an upload).
  It no longer stays out of date and locked.
- In every viewer, an unreadable or failed host result now also drops the
  re-read already on its way, so an older answer no longer clears the error on
  screen.
- A re-read that waited for a drag or a pending change is no longer sent once
  the tab is hidden, or when the newer data no longer offers its tool.
- The document viewer says "Refresh failed" when the re-read after an upload, or
  after a submit whose answer was lost, ends without showing the document.

## [4.0.0-beta.6] - 2026-11-29

- Code Mode errors carry a code and a recovery in the
  `[execute] CODE: … Recovery: …` format: `CALL_LIMIT`, `PROGRAM_TIMEOUT`,
  `UNKNOWN_OPERATION`, `PROGRAM_FAILED`, `UNAWAITED_CALLS`, `CHANGE_CANCELLED`
  and `WRITE_APPLIED_THEN_FAILED`. Syntax errors and results that cannot be
  serialized are coded too.
- `erp.call` reaches ERPNext only when the program consumes its result with
  `await`, `then` or `Promise.all`. A write the program never consumes is not
  sent, even if the program awaits other calls afterwards, and the execution
  fails with `UNAWAITED_CALLS` instead of reporting success. An unconsumed read
  is dropped silently. A call's arguments are captured, and validated, where the
  program creates it.
- When the user cancels a write, the error lists the writes of the same program
  already sent to ERPNext, and those that failed after being sent. If the
  program fails after an approved write, including during a replay, the agent is
  told not to repeat it.
- On hosts that confirm writes in the app, the outcome (finished, cancelled or
  failed) reaches the model context until the next execution, since the agent's
  own call only saw the pending confirmation. This includes a decision answered
  after a new result replaced the view. Overlapping decisions are all kept: one
  outcome never replaces another.
- Write journals report only what they know. A Kanban move ERPNext refused
  without any update request (`ok: false`) is listed as rejected, not sent; the
  program still receives the original result. Record IDs keep their exact
  whitespace (quoted when it is not plain). Retrying a decision after a lost
  reply publishes that the approval may have been applied instead of an "already
  used" error, and a lost cancellation is reported as never sent.
- Errors that carry their code and recovery as properties, such as Buy capture
  errors, keep them in tool results and inside programs: a program's `catch`
  receives an `Error` with `code` and `recovery`.
- **Breaking (4.0 beta):** a tool failure inside a program now rejects with an
  `Error`, where it used to reject with a string. A saved snippet that treats
  the rejection as text, such as `catch (e) { return e.includes("x") }`, fails
  with `PROGRAM_FAILED: not a function`. Read `e.message` for the text and
  `e.code` / `e.recovery` for the code and the recovery instead. The contract is
  not versioned: re-save snippets that read the rejection as a string.
- A terminal error after approved writes lists every write of the program, with
  the record the receipt names (`erpnext_doc_update (Task TASK-1)`), the writes
  that failed after being sent and may have applied in part, and the approved
  write that was never sent. This includes a replay that plans different
  operations than the ones approved: the agent is told to check ERPNext before
  proposing another run, not to restart. A write the handler rejected before any
  request left for ERPNext is reported as rejected, not as sent.
- When a new result replaces the app before a later write is decided, the writes
  already approved are reported to the model, and the prompt of a follow-up
  write lists them. Context updates keep to the formats the host advertises, so
  a text-only or structured-only host still receives the outcome.
- Argument serialization cannot exceed the call budget, and a blank program,
  including an empty string, fails with `PROGRAM_FAILED` instead of an uncoded
  schema rejection.
- Every terminal error of a program with approved writes is built from the same
  journal: a receipt too large for the program or the journal, a journal
  retention or confirmation capacity failure, an approval that expired, and a
  replay that fails before reaching the approved write all name which writes
  were committed, may have applied in part, were rejected, or were never sent.
  After a committed write, the capacity error no longer advises retrying the
  program. An approval that expires keeps a bounded, owner-scoped summary (no
  receipts, never executable) so the model still learns what committed.
- Whether a write was sent is tracked per approved invocation. A failed
  preflight read (a submit of a missing draft) or an unrelated concurrent
  request no longer makes the error say the write was sent.
- The follow-up approval prompt carries the journal status of each earlier write
  (applied, failed after being sent, rejected), and the app reports those
  statuses instead of inferring that a follow-up proves success. Replacing the
  app while a decision is in flight no longer reports that write as unsent: the
  answer reports itself, or the loss is reported as unknown. Context receipts
  keep every journal entry and the recovery; only a program's free text is cut.
- Flat write receipts (a delete) name their record, a bare "interrupted" in a
  program's own error is no longer reported as `PROGRAM_TIMEOUT`, and the npm
  job passes npm an absolute tarball path.
- The npm job publishes the tarball that passed the smoke and notices checks
  instead of rebuilding it.
- CI runs the installed-package Code Mode smoke and the third-party notices
  check on every pull request and before publishing to JSR or npm. The smoke
  accepts a stable version on the `latest` channel.

## [4.0.0-beta.5] - 2026-11-27

- Update a saved dashboard's panel positions and widths through `execute`.
  Replaying the snippet restores the arrangement with current ERP data. Context
  selections stay in their conversation.
- Composed KPI cards use their own labels. Selecting a monthly revenue bar
  changes the margin for that month.

## [4.0.0-beta.4] - 2026-11-27

- A Code Mode program can display a sales invoice list and a detail view
  together. When the user asks for linked views, clicking an invoice updates the
  existing detail panel using the viewer's authorized read. If the detail panel
  cannot follow, the list offers its usual inline preview.

- Link a revenue KPI to a margin KPI in Compose so that choosing a period
  updates the other panel.
- Click or tap a record to inspect it. Double-click or long-press to add or
  remove an item from conversation context. Drag across visible items to add a
  group and keep earlier selections.
- The invoice list uses its full width. Adjacent selected rows share one
  outline. Repeating a selection that is already shared preserves its
  acknowledged state.
- Kanban accepts selections while the host confirms an earlier gesture. Touch
  users can select cards in a column and swipe a column header to reach the rest
  of a wide board.
- Buy Evidence retries clearing a previous selection when the host refused the
  first attempt.

## [4.0.0-beta.3] - 2026-11-26

- Save a successful Code Mode program on request and recall it in a later chat
  with new parameters. The same `execute` tool checks current ERP permissions
  and requests approval for writes.
- Open **My snippets** to search by name or description and read a saved
  script’s exact JavaScript with syntax highlighting. Saving displays a
  confirmation. Browsing and inspecting a script do not query ERPNext.

## [4.0.0-beta.2] - 2026-11-26

### Fixed

- Code Mode now includes the styles of the views it displays. All four sales
  funnel bars are visible in the light theme.

## [4.0.0-beta.1] - 2026-11-26

- Installing this prerelease selects Code Mode on stdio and HTTP. The LLM
  discovers one tool, `execute`, with a sandboxed JavaScript environment and a
  catalogue of ERPNext operations. Each write requires approval of the exact
  operation and arguments. Existing connection settings and operation filters
  apply.
- Returning an original operation result opens the interactive view from its
  existing declaration. Lists, invoice details and computed answers can share
  the same tool. The ERPNext Agent Skill ships with the package.

## [3.5.0] - 2026-11-05

### Added

- Optional `allow_partial` mode for the gross-margin KPI, estimating margin on
  costed lines and reporting excluded revenue, line counts and missing
  item/warehouse valuations. Strict behavior remains the default (#94).
- Compact partial-margin cards show revenue coverage and reveal valuation
  details on demand. The same qualification accompanies model context; partial
  estimates do not display a favorable trend indicator.

## [3.4.0] - 2026-11-05

### Added

- Optional `offset` pagination on all dedicated document list tools and stock
  balances, with stable ordering and shared input validation.
- Gross-margin KPI filters for company and inclusive order dates (`date_from`,
  `date_to`), with a revenue/cost breakdown in company currency.

### Fixed

- Analytics aggregates and leave allocations read their complete filtered
  populations in bounded pages, including when ERPNext returns fewer rows than
  requested. Display limits are applied after aggregation.
- Attachment lists, assignable-user pickers and related-timesheet counts follow
  continuation pages. Failed reads never replace them with partial results.
- Document selections survive refreshes with short or server-capped pages. The
  stock viewer labels its subtotal as the value of displayed rows.
- Kanban boards detect remaining cards even when ERPNext caps a page. Assignment
  validation and name resolution also follow short pages before deciding that a
  user is missing or a name is unique.
- Gross-margin calculations read all matching orders, lines and relevant stock
  valuations in fresh pages, removing the 1,000-line and 500-Bin limits. A
  failed or interrupted read returns an explicit error instead of a partial
  margin (#94).
- Gross margin consistently uses company-currency net revenue
  (`base_net_amount`) and stock quantities, matched to the exact item's
  warehouse and stock unit. Transaction-currency `amount` is no longer required,
  and different warehouse valuations no longer conflict when each order line
  identifies its warehouse (#94).

## [3.3.2] - 2026-11-05

### Fixed

- Analytics tools pass the parent DocType when listing Sales Order and Sales
  Invoice items, fixing Frappe child-table permission errors. Generic document
  listing accepts the same parent context and restricts rows to that parent type
  (#94).
- The gross-margin KPI rejects truncated inputs, missing amounts or costs, and
  conflicting warehouse valuation rates instead of returning a misleading
  percentage (#94).

## [3.3.1] - 2026-10-31

### Fixed

- The HTTP discovery example explicitly accepts JSON and SSE responses, as
  required by the MCP Streamable HTTP specification (#92).

## [3.3.0] - 2026-10-18

### Added

- Doclist rows support Shift-click ranges and Ctrl/Cmd-click toggles, including
  Ctrl-click on macOS; charts also accept Ctrl/Cmd-click point selection.

- Doclist checkboxes support selecting all locally filtered rows across loaded
  pages and Shift-click ranges in the current sort order. Active-context chips
  show one removable chip per group, with counts and summaries whether shared as
  references or a query, plus shared details and partial-sharing notices.
  Checkboxes include rows selected by click or Space and remain usable while
  context updates await acknowledgement.
- Active context can share compact record fields for small selections and exact
  `erpnext_doc_list` queries for groups, with explicit counts when the query's
  100-name limit is reached. Doclist viewers advertise this tool only when it is
  registered.

### Changed

- Active context snapshots use version 3, preserve exact identifiers, and
  project selections within eight entries and an 8 KiB UTF-8 budget by default.
  Chart and KPI series resources accompany single-entry selections; explicit
  attachments take priority.
- Selected record fields refresh by modification time and source quality; list
  refreshes retain group selections outside an incomplete result window. Only a
  complete, unpaginated `erpnext_doc_list` result can confirm their absence;
  dedicated list tools conservatively refresh known members without removing
  missing ones.
- Stock row identities use `stock:<item>:<warehouse>`, escaping only `%` and
  `:`; identities longer than 512 code points use a stable `stock:#<hash>`
  fallback.

### Fixed

- Selecting a row no longer shifts viewer tables: viewer headers reserve the
  context chip slot when the host supports the active context, and sharing
  notices render as badges inside the chip.
- Category/time charts snap plot clicks and taps to the nearest column and
  visible series instead of selecting the whole chart; Shift-click selects it.

## [3.2.3] - 2026-10-18

### Added

- Server instructions describe the active viewer context schema and document
  references, helping models understand user selections and retrieve the
  corresponding ERPNext documents.

### Fixed

- Frappe request timeouts now cover both response headers and body with a single
  deadline per attempt, so a stalled response body cannot hang indefinitely.
  Existing retry rules and caller cancellation behavior are preserved.
- Active context snapshots strip control characters, normalize whitespace and
  visibly mark truncation in displayed fields (view, label, value) within the
  existing length limits. IDs are never rewritten. The snapshot schema is
  unchanged.
- The active context chip identifies attached local resources by name and size
  and states that they will be sent to the model, in all eight supported
  languages.

## [3.2.2] - 2026-10-18

### Fixed

- The document layout read (`getdoctype`) is now bounded to 1.5 s and never
  retried, so a slow or silent ERPNext can no longer turn an already fetched
  record into an error in the viewer. On timeout the record is returned without
  a layout, and the failure is remembered for 60 s.
- The publish workflow no longer touches the `next` dist-tag when the npm
  dist-tags cannot be read: a failed read used to pass for "no `next` tag" and
  could move a newer beta (such as `3.3.0-beta.1`) back to a stable release.

## [3.2.1] - 2026-10-18

### Changed

- Depends on `@mcpview/*` instead of the deprecated `@casys/mcp-*` packages
  (`@mcpview/server` 0.29, `@mcpview/components` 0.10). APIs are unchanged.
  Moving from components 0.7 to 0.10 also localizes the Buy evidence viewer's
  generic states (loading, empty, rejected) to the host's locale.

### Fixed

- Third-party notices now cover JSR packages vendored inside npm dependencies
  (such as @std/yaml), including the MIT notice of js-yaml, which @std/yaml is
  ported from

## [3.2.0] - 2026-10-17

First stable release of the 3.2 line. Highlights since 3.1.0:

- All nine viewers run on Preact and navigate inside the view: related lists,
  records and charts open in place, with back and breadcrumb navigation that
  restores each level.
- A confirmed document change propagates between levels: every potentially
  derived snapshot in the navigation stack is marked stale until it is read
  again. Mutations are never replayed automatically.
- Active context selection works across the interactive viewers (charts, KPIs,
  funnels, lists, documents, invoice lines, stock rows and attachments), capped
  at eight compact references and supported by compatible hosts.
- Chart, KPI and nested-chart details open from a visible button, so they are
  reachable on touch screens without a double-click.
- A generic `doc-viewer` presents any ERPNext document with its fields and child
  tables.
- Attachment workflows: list, upload and download a document's files, with
  downloads gated on the host's capabilities.
- Document details, in the document viewer and when opened from lists and
  charts, follow ERPNext's own DocType metadata: preview and bold fields first,
  under ERPNext labels, and every other field in a closed "All fields" block
  grouped by the DocType's sections.
- Tool selection with `ERPNEXT_CATEGORIES`, `ERPNEXT_EXCLUDE_CATEGORIES` and
  `ERPNEXT_EXCLUDE_TOOLS` (and matching CLI flags).
- Structured errors: input, attachment-download, viewer-resource and tool-filter
  (`INVALID_TOOL_FILTER`) failures carry a stable `code`, a `context` and a
  `recovery`; recognized document-creation errors add targeted recovery guidance
  to ERPNext's original message.
- Viewer enrichment (refresh requests, navigation jumps, tool manifests) travels
  in `_meta["io.casys/viewer"]`, which hosts keep out of the model's context, so
  the model reads domain data only.

The details of each change are kept in the prerelease sections below:
[3.2.0-beta.1](#320-beta1---2026-10-16), [3.2.0-beta.2](#320-beta2---2026-10-17)
and [3.2.0-beta.3](#320-beta3---2026-10-17). The
[3.0 to 3.1 migration guide](docs/migration-3.0-to-3.1.md) also applies when
upgrading to 3.2.

## [3.2.0-beta.3] - 2026-10-17

### Added

- Tool selection supports `ERPNEXT_CATEGORIES`, `ERPNEXT_EXCLUDE_CATEGORIES`,
  and `ERPNEXT_EXCLUDE_TOOLS`, with matching CLI flags. Exclusions also remove
  viewer actions and prevent cache warm-up from invoking the excluded tools.
  Invalid exclusions and an empty server selection stop startup with an
  actionable `INVALID_TOOL_FILTER` error.
- Public library exports include tool-selection helpers and typed input,
  attachment-download, and viewer-resource errors.
- [3.0 to 3.1 migration guide](docs/migration-3.0-to-3.1.md) covers host
  capabilities, pagination, lifecycle actions, and deployment limits.

### Changed

- Buy Evidence declares App version `3.1.0`, independently of the package
  version. This App identity does not announce a stable package release.
- Document detail views (the document viewer and the details opened from lists
  and charts) first show the fields ERPNext marks as preview or bold in each
  DocType, under their ERPNext labels. Every other field, including long text
  fields that are not in the preview, is folded into a closed "All fields" block
  grouped by the DocType's own sections; empty collections are hidden. Custom
  fields follow the same markers, and Company keeps its dedicated sections. The
  layout is read at most once an hour per DocType, whatever the cache settings,
  and travels in `_meta["io.casys/viewer"]`, never in the text or structured
  content the model reads; if ERPNext refuses the metadata, the full field list
  is shown as before.

### Fixed

- Tool results no longer leak viewer-only enrichment into the model context: the
  text and structured content read by the model now carry domain data only,
  while refresh requests, navigation jumps and the viewer's tool manifest travel
  in `_meta["io.casys/viewer"]`, which hosts keep out of the model context and
  viewers merge back on read. A 12-month profit-and-loss result shrinks from
  about 4.4 KB to about 0.3 KB of model-visible text.
- Attachment downloads are refused before contacting ERPNext unless the MCP
  client announces the MCP Apps extension and its HTML MIME type. Library
  `execute()` calls are refused with `APP_CONTEXT_REQUIRED`. This is a host
  capability gate; hosts must still keep hidden App tools out of model calls.
- Generic document lists preserve Frappe's `limit: 0` semantics and accept
  positive `limit`/`offset` pagination without the beta's artificial ceilings.
  `limit: 0` with a positive offset fails explicitly. Portable filter schemas
  allow tool loading in hosts that reject tuple-specific JSON Schema; malformed
  filters return actionable input errors.
- Child-table filters qualify parent ordering and collapse duplicate parents
  when requesting parent fields. Stock Entry lists use the same query plan for
  `item_code` filters and count each matching entry once.
- Payment Entry lists use the source account currency for `paid_amount` and
  expose the destination amount and currency, avoiding an absent generic
  `currency` column. Asset lists support the v15/v16 Net Purchase Amount field
  rename and preserve legacy amount/book-value aliases. Shipment lists no longer
  request the nonexistent `delivery_date`; date filters use `pickup_date`.
- Asset creation retains its `gross_purchase_amount` input and writes the
  corresponding Net Purchase Amount field on ERPNext v15/v16.
- Submit and Cancel actions in document and list details follow a maintained
  allowlist of submittable ERPNext/HRMS DocTypes, the document state, and the
  actual tools available. Shared confirmation and feedback distinguish a
  committed change awaiting refresh from a failed operation. Confirmations close
  when refreshed identity, revision, effective amount, or currency changes; a
  locale change only updates the translated request.
- Scalar KPIs open available local details on a single click. Pie, donut, and
  treemap charts offer the same fallback when context selection is unavailable;
  conversational actions keep their explicit activation gesture.
- Chart, KPI, and nested-chart details are reachable without a double-click,
  which helps on touch screens: a visible button sits beside each KPI value and
  trend, an "Open details" bar under a chart follows the last selected point or
  segment, and nested bar charts show a button under each bar that has a detail.
  Clicking still toggles the active context; double-click and Enter open the
  same details as before.
- KPI values, comparison values, and secondary invoice counts or amounts use the
  host locale; older payloads retain their supplied caption. Selected KPI
  context preserves those secondary values.
- Revenue, outstanding receivables, and overdue KPIs use the stored amount's
  actual currency and refuse mixed or unknown currencies. The four revenue,
  receivables, overdue, and order-count KPIs accept company/currency filters and
  read all matching records fresh, removing silent total caps. Monthly counts
  and detail lists use local calendar dates through today. Their detail lists
  retain the selected scope; financial KPIs no longer open legacy charts with
  different currency or completeness rules.
- Revenue Trend uses the Sales Order currency, refuses mixed currencies, accepts
  company/currency filters, and reads every matching order fresh through today.
  Opening a month keeps the same company, currency, and calendar period.
- Refreshing invoice, chart, and funnel details brings the loaded panel into
  view inside the viewer and respects reduced-motion preferences. Viewer labels
  share the same typography and spacing conventions.
- Document detail fields adapt to their panel's available width. Long labels and
  values wrap instead of overlapping adjacent columns or being truncated.
- Company details keep their identity visible and group settings in collapsible
  sections read from ERPNext's DocType. Unmapped and custom fields remain
  accessible. List previews show the company name, abbreviation, country,
  currency, domain, and group flag rather than system metadata. Company details
  use the same attachment sidebar as other document views on wide screens.
- Document details no longer invent a generic conversational action when ERPNext
  supplies no navigation or question hint.
- Document previews opened from lists and chart details retain the stable
  12-value limit and array counts instead of displaying the entire document.
  Attachment access remains available alongside the preview. Dates and Frappe
  timestamps follow the host locale while preserving their civil date and time.
- Compiled binaries embed the built viewers. Docker includes Buy modules, and
  published JSR artifacts retain the runtime modules and built HTML while
  excluding viewer source trees and fixtures.
- Every viewer now shows "Failed to connect to MCP host" (translated in all
  eight languages) when its connection to the host fails, instead of staying
  blank or on a loading state. The message is a shared `common.error` string.
- Chart drill-down and document question messages keep ERP labels, document
  names, and doctypes containing `$&`, `$1`, or `$$` exactly as written instead
  of corrupting them during template filling.
- The viewer handshake test now derives its viewer list from the registry, so
  `doc-viewer` is covered and a future viewer cannot be skipped. It also fails
  when a viewer swallows a failed connection.

## [3.2.0-beta.2] - 2026-10-17

### Fixed

- A viewer that returns to an earlier root, such as a list, chart or KPI shown
  again after another one, no longer lets a late drill-down response from the
  earlier visit overwrite the level opened since.

## [3.2.0-beta.1] - 2026-10-16

### Fixed

- Opportunity Kanban boards support ERPNext 16's `utm_source` field while
  preserving compatibility with earlier releases and their source badges.
- Order KPIs and profit-and-loss charts preserve calendar dates at month
  boundaries in all time zones.
- Viewers loaded from JSR use bounded, shared remote reads and report actionable
  errors when a network permission, timeout or remote response prevents loading.
- Existing document creation tools add targeted recovery guidance for recognized
  ERPNext prerequisite errors, preserving the original error without an extra
  tool, prerequisite request or automatic retry.
- KPI changes expressed as percentages retain their original percentage-point
  value rather than being multiplied by 100.
- Sales funnel amounts use the supplied currency in wide layouts.
- Clearing viewer context is neutral on hosts without context-selection support.

## [3.1.0-beta.11] - 2026-09-19

### Added

- Viewers support Traditional Chinese, Hindi, Bengali, Tamil and Urdu from the
  host locale, including right-to-left document direction for Urdu.

- Generic document lists support bounded offset pagination and an explicit
  fresh-read option for viewer revalidation.

- Buy recorded-result `/2.0` retains bounded quantity, unit, and reason metadata
  for selected unpriced lines. The immutable Buy evidence viewer shows those
  excluded lines without assigning a monetary value or refreshing ERP.

- Offline `buy:plan-demo` prepares inspectable Item and public-catalogue Item
  Price creation calls from a closed, explicitly marked demo catalogue. It
  retains source observations and leaves unknown prices unpriced. The command
  selects no site and applies no changes.

### Fixed

- Refreshing a Kanban board rechecks related Timesheet presence while preserving
  open Task edits. Additional multiline detail fields retain their line breaks
  in editing and read-only views.
- Language changes update root navigation labels and selected KPI values without
  changing nested chart selection identities.

- Kanban status, transition, badge and metric labels follow the host language.
  Context hints describe both selection and deselection, and navigation titles
  and save feedback update when the language changes.

- Clicking selected viewer data again, or pressing Space, removes that exact
  context selection. Opening its detail with double-click or Enter preserves the
  previous selection, including when the element was already selected.
- Scalar KPIs without a displayed trend omit redundant context selection while
  retaining drill-down navigation.
- Kanban details use a single editable title, compact colored metadata, and an
  inline editable project. Dates and progress share a row; description and
  additional fields sit beside time and finances on wider views. Assignees
  remain visible in read-only details, and unsaved edits remain visible.
- Kanban cards retain assignees, all supplied metrics, badge colors, and
  milestone destinations on narrow and wide views. Task previews expose the
  milestone control and reflect its saved state on the card.
- Task details count distinct related timesheets before offering navigation,
  with bounded fresh pagination and distinct loading, empty, oversized, and
  failed checks.
- Kanban list navigation explicitly opens only the selected document; hosts
  without tool navigation offer a clearly labeled conversational request.
- Generic document lists such as Company use their actual fields in narrow
  layouts instead of showing financial `Party` / `Due` labels and an empty
  amount. Inline details no longer manufacture a `Full detail` conversation
  message when the server supplied no relationship action.
- Restore the existing generic document presentation by removing the six
  Project/Manufacturing dossier profiles introduced in PR #49. Digital Thread
  integration needs do not establish a standalone ERPNext viewer requirement.
- Demo Item descriptions use neutral source wording for documentary or
  unclassified observations. Exported catalogue error codes cover unreadable CLI
  inputs; URL validation explicitly checks syntax, not public access.

## [3.1.0-beta.10] - 2026-09-13

### Fixed

- Recorded Buy results reject `sourceCaptures` whose URI is not the public
  capture digest address matching the fingerprint.
- The Buy evidence App rejects raw tool results. Only a validated recorded
  session (`viewer.session.apply`) can display evidence.
- Buy result fields resolve through the shared EN/FR/ZH locale catalogs and
  update when the host locale changes. App-level waiting/rejection screens
  retain English labels pending shared MCP View status-context support.

### Added

- `docs/tools.md` documents `erpnext_buy_capture`: closed DocTypes, two-read
  agreement, and read-only/non-purchasing semantics.

## [3.1.0-beta.9] - 2026-09-12

### Added

- Read-only `erpnext_buy_capture` records a bounded, closed set of commercial
  documents (Item, BOM, Item Price, Supplier Quotation, Supplier, Price List,
  UOM, Currency Exchange). Two cache-bypassing reads must agree on `modified`
  and the closed projection fingerprint. The tool returns ephemeral canonical
  JSON, SHA-256, and byte count. It does not store CAS, purchase, create a
  BOM/RFQ/PO, or compute a commercial total.
- Immutable Buy evidence viewer (`ui://mcp-erpnext/buy-evidence-viewer`) and
  View App `io.casys.mcp-erpnext.buy-evidence@3.1.0-beta.9`, with the whole-view
  manifest at `ui://mcp-erpnext/buy-evidence-manifest`. The App applies a
  recorded session only (`viewer.session.apply`). Complete, partial, unresolved,
  and unavailable projections stay labelled. There is no live DocViewer refresh,
  mutation, or `app.callServerTool`. This is presentation of sealed evidence,
  not a live ERP qualification.

## [3.1.0-beta.8] - 2026-09-12

### Fixed

- Chart point rendering and context refresh share a single point index, avoiding
  repeated work when checking selections on large charts.
- A chart series named `all` keeps its own context identity, so refreshing it
  preserves both its selection and the complete multi-series point selection.

## [3.1.0-beta.7] - 2026-09-12

### Added

- KPI mini-charts expose their explicit month labels and allow each month to be
  added to active context. Selecting the whole trend shares the complete aligned
  series, including its period and unit, with resource and bounded text hosts.
- Simplified Chinese translations across all eight UI viewers, contributed by
  [@lioooooh](https://github.com/lioooooh). Chinese locale tags, including
  Traditional Chinese variants, currently use the Simplified Chinese catalog.

### Fixed

- Local viewer details open immediately on double-click, independently of slow
  context acknowledgements. Context updates show their pending state, preserve
  confirmed selections across navigation, and keep failures visible.
  Conversation fallbacks wait for the current context to be confirmed.
- Hiding a chart series preserves explicitly selected points; whole-chart
  context follows only the visible series. Refreshes update hidden selections
  and remove obsolete KPI series when their date labels are no longer available.
- The invoice context menu stays inside both desktop and mobile viewer frames.
- Double-clicking an element without a detail action preserves its context
  selection without sending duplicate updates. Large-chart refreshes reuse their
  point index instead of rebuilding it for each selected point.
- Revenue analytics bucket invoice dates by calendar month and return aligned
  month labels with KPI sparklines.
- Purchase Invoices show their effective total and a small information icon
  explaining applied rounding, with draft configuration guidance available on
  hover, keyboard focus, or click. The explanation supports French and English
  across desktop and mobile layouts. Opening it does not modify the invoice.
- Recognized Purchase Invoice missing payable-account and Stock Received But Not
  Billed errors include guidance to the corresponding ERPNext settings while
  preserving the original error details and existing tool inputs.

### Changed

- Chart legends can hide and show series while keeping at least one visible. KPI
  and chart consultation use double-click or Enter without a persistent
  drill-down button.
- The viewer layout decision (`useViewerLayout`) now comes from
  `@casys/mcp-view-components/layout` 0.7.1, which carries the same first-paint
  guarantees as [#29](https://github.com/Casys-AI/mcp-erpnext/pull/29). One edge
  case differs: a host declaring a non-positive container width (`0`, negative,
  `NaN`) no longer forces the narrow layout and falls through to the measured
  width. Every other input resolves to the same layout as before.

## [3.0.4] - 2026-09-07

### Fixed

- **Purchase Invoice totals and rounding.** The invoice viewer shows the
  effective invoice total with a small information icon when an adjustment is
  applied. Hover, focus, or click the icon to compare the calculated and rounded
  amounts and learn how to disable final rounding on a draft. Opening the
  explanation does not modify the invoice. Existing MCP tool inputs remain
  unchanged. See [#34](https://github.com/Casys-AI/mcp-erpnext/issues/34).

- **Purchase Invoice configuration errors** now identify the payable-account or
  Stock Received But Not Billed setting when ERPNext rejects the operation for a
  recognized missing-account error. Native account validation and the original
  error details are preserved.

## [3.1.0-beta.6] - 2026-09-01

### Changed

- **Installing the 3.1 beta follows a channel, not a pinned build.** npm/Node
  uses `@casys/mcp-erpnext@next`; Deno uses
  `jsr:@casys/mcp-erpnext@^3.1.0-beta`. JSR has no dist-tags, hence the range
  there. Exact versions remain in this changelog.
- The generic document viewer now declares its own application version
  (`1.0.0`), like the other seven MCP Apps, instead of echoing the package
  prerelease.

### Fixed

- Opening a document-list detail near the bottom of the frame now brings the
  panel into view. The viewer scrolls only its internal container, never the
  host iframe, waits for the loaded document rather than the loading skeleton,
  and drops the smooth behaviour when the user prefers reduced motion.
- Layout density is decided before the first paint from both container width and
  pointer type, so a narrow touch iframe no longer paints the stacked panel
  layout before settling on mobile.
- A detail whose row leaves the current page, or disappears from the data, now
  closes instead of leaving an unmounted panel with stale content.

## [3.1.0-beta.5] - 2026-08-30

### Added

- **Multi-selection active context across MCP Apps.** Charts, KPIs, funnels,
  document lists, documents, invoice lines, stock rows, attachments, and nested
  levels can contribute up to eight compact business references while keeping
  one bounded local resource available to the host.
- **Allowlisted Frappe method calls.** This beta includes the
  `erpnext_method_call` escape hatch introduced in stable 3.0.3, with exact,
  prefix, or explicit global allowlists and optional cache invalidation after a
  mutating call.

### Changed

- Interactive data now follows one input grammar: click or Space toggles active
  context; double-click or Enter opens detail without changing context. A
  separate compact control keeps detail available to touch and assistive
  technology users. Kanban card titles remain open-only because their card
  surface owns drag gestures.
- Document-list details remain full-width below the selected row. Item, stock,
  supplier, customer, and related-document actions now continue through the
  existing breadcrumb navigation instead of creating disclosures inside
  disclosures.
- KPI and funnel details are explicit breadcrumb actions, while chart and stock
  surfaces retain inline progressive disclosure where the root visualization
  stays visible.
- Viewer tables and detail surfaces now honour the host-provided frame height
  instead of relying on fixed internal heights.

### Fixed

- Active-context selections survive canonical refreshes, repeated visible
  labels, and navigation between homonymous nested levels without retaining
  deleted rows or stale values.
- Chart detail helpers choose their side from the available width and remain
  compact in narrow viewers. Detail controls expose correct disclosure or
  navigation semantics, preserve headings, and meet coarse-pointer target sizes.

## [3.0.3] - 2026-08-30

### Added

- **Allowlisted Frappe method calls.** `erpnext_method_call` provides a
  deny-by-default escape hatch for custom-app `@frappe.whitelist` methods,
  business methods that cannot be represented as direct document updates, and
  GET-only endpoints. Deployments opt in with exact method paths, `prefix.*`, or
  an explicit global `*` through `ERPNEXT_METHOD_ALLOWLIST`; successful mutating
  calls can also invalidate a named document in the read cache. This resolves
  [#21](https://github.com/Casys-AI/mcp-erpnext/issues/21). Many thanks to
  [@notnotkeshav](https://github.com/notnotkeshav) for answering our help-wanted
  request and implementing the feature in
  [#27](https://github.com/Casys-AI/mcp-erpnext/pull/27).

This is an intentionally focused stable maintenance release. The separate 3.1
viewer and attachment work remains on the prerelease channel.

## [3.1.0-beta.4] - 2026-08-27

### Added

- **Inline attachment previews in document and invoice viewers.** PDF, common
  image, text, CSV, Markdown, and JSON files open from the filename without a
  separate large action. Multipage PDFs use the host browser's native page and
  thumbnail navigation; unsupported or oversized formats remain download-only.
- **Optional document context.** Hosts advertising the MCP Apps resource
  modality can add one bounded attachment, plus an optional note, to the active
  context without sending a chat message.

### Changed

- Downloads started from an open preview reuse the already validated bytes
  instead of fetching the attachment twice. Attachment controls now retain
  keyboard focus, expose larger touch targets, and fail closed when the host
  lacks the required capability.
- Sales and generic document navigation now share the same relation registry,
  including customer, supplier, invoice, delivery, payment, item, and stock
  targets where the exact server tools are available.
- Kanban task details now use a wider responsive sheet with related fields
  grouped into compact sections instead of one long single-column form.
- Chart exploration separates navigation from context capture: a single click
  follows the configured drill-down, while a double-click adds the exact mark to
  the active context.

### Fixed

- Document lists fit bounded MCP App frames, render their rows immediately, and
  open record details inline below the selected row instead of in a cramped side
  inspector.
- Analytical charts use a stable intrinsic height, honour an explicit payload
  height, and visibly outline the bar, point, or slice stored in context.
- The active-context menu now uses the themed control surface and modal border,
  avoiding the mismatched dropdown background in dark hosts.

## [3.1.0-beta.3] - 2026-08-25

### Fixed

- **JSR installations now register and serve the same MCP Apps viewers as the
  npm bundle.** Published JSR modules retain an HTTPS `import.meta.url`; viewer
  resources now preserve that URL and load their packaged HTML from JSR instead
  of treating it as a local filesystem path. This restores `doc-viewer`, Sales
  inspectors, and nested document details for Deno installations.

## [3.1.0-beta.2] - 2026-08-24

### Added

- **Generic `doc-viewer` for ERPNext records.** Twenty-six dedicated `*_get`
  tools and `erpnext_doc_get` now open a responsive document surface with scalar
  fields, long text, progress, system metadata, and ERPNext child tables. Sales
  Order, Sales Invoice, and Quotation keep their specialized invoice viewer.
- **Attachment workflows inside document surfaces.** Users can list and upload
  private-by-default files, choose public visibility explicitly, and download an
  attachment through the MCP Apps host. Uploads are single-flight and only
  report success after the canonical File list has been read again.
- **`erpnext_file_download`**, an app-only read tool. It re-fetches the File
  document, verifies its exact parent and privacy, accepts only a local Frappe
  file path, performs an authenticated no-redirect download, and returns one
  bounded embedded resource. Tool count increases from 125 to 126; viewer count
  increases from seven to eight.
- **Transport-neutral document change events.** A confirmed update, submit,
  cancel, or attachment addition carries its canonical DocType/name and marks
  open navigation snapshots stale without discarding their UI state.

### Changed

- Drill-down record results retain their complete viewer envelope, including the
  server-filtered tool manifest, navigation hints, and refresh request. Child
  actions no longer inherit capabilities from the parent list.
- Mutations invalidate older reads immediately, keep the affected action locked,
  and clear a stale marker only after the corresponding surface has accepted a
  canonical re-read. Hidden parent or child snapshots remain marked stale until
  they are actually refreshed.
- File downloads default to a 10 MiB decoded limit, independently configurable
  with `ERPNEXT_MAX_DOWNLOAD_BYTES`. Uploads retain their separate
  `ERPNEXT_MAX_UPLOAD_BYTES` limit.

### Beta compatibility

- No existing tool was removed and no existing input schema was made
  incompatible. The new download tool is hidden from model tool lists and is
  intended for MCP Apps. Tool visibility alone does not authenticate whether a
  call came from an App; see the additional host capability gate under
  [3.2.0-beta.3](#320-beta3---2026-10-17).
- This beta intentionally changes the presentation of generic and dedicated
  record reads from raw JSON to `doc-viewer` in compatible hosts. Hosts without
  MCP Apps continue to receive the normal tool result.
- Synchronization is currently local to one viewer navigation stack. The event
  contract can later be transported by a composition host, but beta 2 does not
  claim automatic synchronization across separate viewers, conversations, or
  external ERPNext edits.

## [3.1.0-beta.1] - 2026-08-24

### Added

- **In-view navigation across all seven MCP Apps.** Compatible hosts open typed
  list, record, and chart targets inside the current viewer, with back and
  breadcrumb navigation that preserves each level's state. Text messaging
  remains available as a host-gated conversational fallback.
- **Active context for charts, KPIs, and funnels.** Compatible hosts receive a
  bounded snapshot through `updateModelContext`. A compact context chip keeps up
  to eight selections, supports individual removal and clear-all, survives
  nested navigation, and resets for a genuinely new viewer root.
- **`erpnext_file_list`** lists a document's attachments with their URL, size,
  privacy, and metadata. Tool count increases from 124 to 125.

### Changed

- Rebuilt all seven viewers with Preact and Tailwind, including responsive wide,
  panel, and mobile layouts, host-aware theme and locale, and complete English
  and French UI catalogs.
- Submit, cancel, and discarding unsaved Kanban edits now use explicit compact
  confirmation sheets.
- Analytical navigation preserves the originating period, filters, clicked
  point, and clicked series. Nested charts retain their chart type, stack, axes,
  currency, unit, and negative-value semantics.

### Fixed

- Viewer actions are gated by host capabilities and the exact tools loaded by
  the server. Category-filtered deployments no longer expose unavailable actions
  or typed navigation targets.
- Mutations refresh through explicit read-only tools instead of risking a replay
  of the write operation.
- Stale or overlapping refresh, navigation, and save responses no longer
  overwrite newer host payloads or edits. Kanban preserves changes entered
  during slow saves and serializes updates.
- Chart and funnel navigation now follows the displayed period and series;
  counts retain their own unit instead of inheriting a chart currency.
- Legacy 3.0 payloads and the published generic-filter schema remain accepted
  while newer payloads carry explicit document and tool identities.

## [3.0.2] - 2026-08-21

### Fixed

- **Claude Code can load all 124 tools over stdio with MCP 2026-07-28.** The
  bundled framework now uses the official era-aware stdio server, so modern
  `server/discover` and `tools/list` responses carry the required
  `resultType: "complete"`. A client that begins with legacy `initialize` still
  receives the 2025-11-25 response shape. This fixes
  [#22](https://github.com/Casys-AI/mcp-erpnext/issues/22). Many thanks to
  [@cschoa-dotcom](https://github.com/cschoa-dotcom) for the precise report,
  reproduction, and protocol diagnosis.

- Ambiguous-link MRTR now follows the same signed-state and single-use replay
  policy on stdio as on HTTP, including the SDK's compatibility path for legacy
  clients. The framework rejects malformed or replayed retries before an ERPNext
  handler can mutate data.

- The MCP server identity now reports `3.0.2`, matching the package version.

## [3.0.1] - 2026-08-08

### Changed

- use `@casys/mcp-server` `^0.25.0`, which brings four 2026-07-28 conformance
  fixes: `server/discover` over stdio, argument validation on JSON Schema
  2020-12 (draft-07 silently ignored `prefixItems` and the other 2020-12
  keywords), W3C trace-context propagation, and client credentials bound to the
  authorization server that issued them.

  None of that release's breaking changes affect this server: it does not use
  the OAuth client, no tool schema uses the draft-07 tuple form, and no test
  asserts on the method-not-found message.

## [3.0.0] - 2026-07-31

### ⚠ BREAKING CHANGES

- **HTTP transport is stateless in the unreleased code.** Every HTTP request
  must carry `MCP-Protocol-Version: 2026-07-28`, the matching `Mcp-Method`, and
  `params._meta["io.modelcontextprotocol/protocolVersion"]` plus an
  object-valued `clientCapabilities`. A client that omits required protocol
  fields is rejected on every call, including `initialize`. Clients built
  against MCP spec 2025-06-18 send no such field — notably the official
  TypeScript SDK v1 line, whose HTTP transport never emits it. `GET /mcp`
  returns 405; no `Mcp-Session-Id` is issued.

  **stdio clients are unaffected** — the stateless mode gates only the HTTP
  handler. If you connect via `command`/`args`, nothing changes for you.

  Users who need the previous behaviour should stay on the 2.x line. See
  [docs/migration-mcp-spec-2026-07-28.md](docs/migration-mcp-spec-2026-07-28.md).

### Features

- use `@casys/mcp-server` `^0.24` and the complete MCP 2026-07-28 HTTP contract:
  `server/discover`, routing headers, complete result envelopes, and public
  one-hour cache hints for discovery/list/read responses
- offer opt-in signed MRTR link disambiguation where configured with
  `MCP_MRTR_SIGNING_KEY` (exactly 64 lowercase hexadecimal characters); without
  a key or client elicitation, the explicit ambiguity error remains
- do not advertise Tasks: no handler is demonstrated long-running enough and
  framework task storage is process-local; `subscriptions/listen` exists in the
  framework, but ERPNext notifications are not emitted

### Bug Fixes

- **write paths:** resolve supplier and employee names on create handlers —
  `erpnext_purchase_order_create`, `erpnext_leave_application_create` and
  `erpnext_expense_claim_create` required an opaque Frappe ID while their
  `_list` counterparts already accepted human-readable names, so an agent given
  a display name could not succeed at all
- **hr:** `erpnext_employee_get` now resolves a name, honouring the description
  it advertises
- **analytics:** issue independent Frappe queries concurrently in
  `erpnext_sales_funnel`, `erpnext_gross_profit`, `erpnext_profit_loss` and
  `erpnext_product_radar` — one round-trip instead of up to four
- **analytics:** bound `erpnext_product_radar` input to 8 items; the fan-out is
  one Bin query per item

## [2.6.0](https://github.com/Casys-AI/mcp-erpnext/compare/v2.5.0...v2.6.0) (2026-07-23)

### Features

- **HTTP authentication and Docker deployment** — HTTP deployments can now opt
  into static bearer-token authentication (`MCP_AUTH_TOKEN` / `MCP_AUTH_TOKENS`)
  or OAuth JWT validation through a JWKS endpoint, with protected-resource
  metadata for MCP clients. Dockerfile, Compose example, and deployment docs are
  included; existing unauthenticated HTTP and stdio setups remain compatible
  when no auth is configured. Thanks
  [@notnotkeshav](https://github.com/notnotkeshav)
  ([#8](https://github.com/Casys-AI/mcp-erpnext/pull/8)).
- **`erpnext_file_upload`** attaches base64-supplied bytes to any DocType as a
  native Frappe `File`, optionally filling an Attach/Attach Image field. Uploads
  are private by default and have a configurable decoded-size limit. Tool count
  123 → 124. Thanks [@mateotiedra](https://github.com/mateotiedra)
  ([#14](https://github.com/Casys-AI/mcp-erpnext/pull/14)).

### Bug Fixes

- **submit:** Fresh ERPNext instances with null rounded totals no longer fail
  submission; transactional submit tools automatically disable unconfigured
  rounding and return a warning when this fallback is used. Thanks
  [@notnotkeshav](https://github.com/notnotkeshav)
  ([#13](https://github.com/Casys-AI/mcp-erpnext/pull/13)).

### Documentation

- Add a Traditional Chinese README.

## [2.5.0](https://github.com/Casys-AI/mcp-erpnext/compare/v2.4.2...v2.5.0) (2026-07-21)

### Features

- **Human-readable link filters** — tools filtering on a Link field (employee,
  customer, supplier, item, plus dynamic-link fields like Payment Entry's
  `party` or Quotation's `party_name`) now accept a name/email, not just the
  document ID, and resolve it server-side in the same call — no more
  list-then-filter round trip. Ambiguous matches surface the candidate list
  instead of silently guessing, and write paths never fuzzy-match. Thanks
  [@notnotkeshav](https://github.com/notnotkeshav) (#9).
- **Date-range filters** — `date_from`/`date_to` added to 10 list tools that
  lacked them (timesheet, project, task, leave application, payroll entry,
  expense claim, asset, campaign, quotation, supplier quotation). Thanks
  [@notnotkeshav](https://github.com/notnotkeshav) (#7).
- **Pluggable cache layer** — `FrappeClient.list()`/`.get()` are cached through
  a pluggable `Cache` (in-process `MemoryCache` by default, `NoopCache` to
  disable), with automatic invalidation on create/update/delete/submit/cancel
  and optional startup warming. Config: `MCP_CACHE_ENABLED`, `MCP_CACHE_TTL_MS`,
  `MCP_CACHE_WARM_TOOLS`. Thanks
  [@notnotkeshav](https://github.com/notnotkeshav) (#6).

## [2.4.2](https://github.com/Casys-AI/mcp-erpnext/compare/v2.4.1...v2.4.2) (2026-07-21)

### Bug Fixes

- **http:** HTTP mode (`--http`) now binds to `127.0.0.1` by default instead of
  `0.0.0.0`. The server — and every tool, which acts with the server's ERPNext
  API key — is no longer reachable from the whole network unless exposure is
  explicitly opted into via `--hostname=0.0.0.0`, matching MCP security best
  practice. A startup warning is printed when binding to a non-loopback
  interface. Docker deployments must pass `--hostname=0.0.0.0` in the container
  command. Thanks @notnotkeshav for surfacing the exposure gap (#8, #10).

## [2.4.1](https://github.com/Casys-AI/mcp-erpnext/compare/v2.4.0...v2.4.1) (2026-07-16)

### Features

- **`erpnext_doc_unassign`** removes one user's native assignment on any DocType
  via `frappe.desk.form.assign_to.remove` (closes the ToDo, resyncs `_assign`)
  and returns the remaining open assignments. Idempotent on the Frappe side.
  Tool count 122 → 123.
- **kanban-viewer:** per-assignee unassign (×) button in the detail modal, with
  busy/error states.

### Bug Fixes

- **kanban-viewer:** Frappe v16 omits `_assign` from single-doc GET responses —
  the detail modal now rebuilds it from the authoritative assignment result
  (assign and unassign), and treats an explicit empty `_assign` as truly
  unassigned so a just-removed assignee no longer reappears.

## [2.4.0](https://github.com/Casys-AI/mcp-erpnext/compare/v2.3.1...v2.4.0) (2026-07-16)

### Bug Fixes

- **npm/HTTP:** `npx @casys/mcp-erpnext --http` no longer crashes on Node.js
  with `ReferenceError: Deno is not defined`. The npm bundle now consumes
  `@casys/mcp-server`'s own npm build (Node-clean) instead of re-bundling its
  Deno/JSR source, and both packages select their runtime adapter at load time
  instead of a build-time file swap. `build-node.sh` fails fast if the resolved
  `@casys/mcp-server` predates 0.21.1 (first Node-clean release). Thanks
  [@dennypradipta](https://github.com/dennypradipta) for the report and the
  workaround docs ([#4](https://github.com/Casys-AI/mcp-erpnext/pull/4)).

### Features

- **native Frappe assignment across doctypes.** `erpnext_doc_assign` assigns any
  document via `frappe.desk.form.assign_to.add` (permissions, ToDo, realtime
  notifications, and assignment emails preserved), with assignee validation and
  native ToDo IDs in the response. `erpnext_user_list` lists enabled users. The
  kanban detail modal gains an assignee section with a user dropdown
  ([#5](https://github.com/Casys-AI/mcp-erpnext/pull/5)). Based on
  [@mateotiedra](https://github.com/mateotiedra)'s Task-assignment
  implementation ([#3](https://github.com/Casys-AI/mcp-erpnext/pull/3)) — thanks
  Mateo!
- migrate to `@casys/mcp-server` ^0.21 and the `McpApp` API (the deprecated
  `ConcurrentMCPServer` alias is no longer used); audited the deprecated
  Sampling / Logging / Roots capabilities — none used (migration plan §1–2).

## [2.3.1](https://github.com/Casys-AI/mcp-erpnext/compare/v2.3.0...v2.3.1) (2026-05-29)

### Bug Fixes

- **analytics:** `erpnext_stock_chart` no longer fails (HTTP 417) when filtering
  by `item_group`. `Bin` has no `item_group` field, so the group is resolved to
  item codes via `Item` and filtered in memory.

### Documentation

- **readme:** add status badges (JSR, npm, CI, MCP, license) and a Screenshots
  gallery of the 7 interactive viewers.
- add community health files: `SECURITY.md`, `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, issue forms, and a pull request template.
- **roadmap:** add the "NEXT — Platform integration" milestone (MCP bridge,
  ERP-agnostic core, Zitadel OIDC auth).

## [2.3.0](https://github.com/Casys-AI/mcp-erpnext/compare/v2.2.2...v2.3.0) (2026-05-14)

### Features

- add missing tests and doclist-viewer component re-exports
  ([a5f714f](https://github.com/Casys-AI/mcp-erpnext/commit/a5f714fbdc5e2234635f2626fcca615704e965cd))
- add ToolAnnotations (readOnlyHint, destructiveHint) to all tools
  ([386e28b](https://github.com/Casys-AI/mcp-erpnext/commit/386e28b9b687f3e99e0593878cdf51abf7a112e0))
- **chart-viewer:** add data point click drill-down and fix currency
  ([09b3519](https://github.com/Casys-AI/mcp-erpnext/commit/09b35194ff88b91bc0ba6f708efa8e461cc12824))
- **doclist-viewer:** add inline detail, row actions, sendMessage, chip filters
  ([121a723](https://github.com/Casys-AI/mcp-erpnext/commit/121a723edc071e40939b896c5d325171e636731c))
- **frappe-client:** retry transient reads
  ([699ecdf](https://github.com/Casys-AI/mcp-erpnext/commit/699ecdf3848e219a8a1a5f093031895d62d63a8a))
- **funnel-viewer:** add stage click drill-down via sendMessage
  ([ea7612e](https://github.com/Casys-AI/mcp-erpnext/commit/ea7612e9620c976501e6f4ba1bc350dfa82524e1))
- **funnel-viewer:** redesign with trapezoid clip-path, gradients, and action
  buttons
  ([2b0bc1d](https://github.com/Casys-AI/mcp-erpnext/commit/2b0bc1ddcd7ba9e5d7826ae80f11ea792823930b))
- **invoice-viewer:** add item drill-down, actions, sendMessage navigation
  ([ac44542](https://github.com/Casys-AI/mcp-erpnext/commit/ac44542da1baae63106b1a46c4bcb4e3d80688b4))
- **kanban-viewer:** replace fire-and-forget actions with sendMessage
  ([cc4e43b](https://github.com/Casys-AI/mcp-erpnext/commit/cc4e43bc3c80b03c7182db82658e109fc3a5df89))
- **kanban:** enrich card fields for all three doctypes
  ([4bfbfdd](https://github.com/Casys-AI/mcp-erpnext/commit/4bfbfdd30d7bd40f98f0668263a071e60ec263f0))
- **kanban:** enrich cards, add detail modal, and improve tab navigation
  ([0638ce1](https://github.com/Casys-AI/mcp-erpnext/commit/0638ce185457347f7571796c2e6ad46d78fde43a))
- **kanban:** enrich cards, detail modal, and tab navigation
  ([cb4a938](https://github.com/Casys-AI/mcp-erpnext/commit/cb4a938be4d787de1c69e241077a70580b819414))
- **kanban:** integrate column focus layout for narrow viewports
  ([efbf288](https://github.com/Casys-AI/mcp-erpnext/commit/efbf288274c546606f86200b0cb5ed5a0375aacf))
- **kanban:** proper form controls for each field type in detail modal
  ([2f0bd39](https://github.com/Casys-AI/mcp-erpnext/commit/2f0bd39a8d015c1db71e77b3f9de9565ed8ce887))
- **kanban:** redesign cards, branding, and focus mode UX
  ([4bf5f20](https://github.com/Casys-AI/mcp-erpnext/commit/4bf5f20ed695d9eb09d484240d3c1b581ebb94d4))
- **kanban:** redesign detail modal with Jira-style layout
  ([2c52adf](https://github.com/Casys-AI/mcp-erpnext/commit/2c52adf6f5c8cd8c6383f17d0e99196a68c44a68))
- **kanban:** redesign detail modal with polished form layout
  ([c083487](https://github.com/Casys-AI/mcp-erpnext/commit/c0834876f23bf1bfdbb5a27ae6832387dde07ec5))
- **kpi-viewer:** add drill-down on big number and sparkline click
  ([6e771d0](https://github.com/Casys-AI/mcp-erpnext/commit/6e771d0aaab7ed2465a24808aefeb36cc1d92224))
- **stock-viewer:** add stock detail panel with item info and sendMessage
  ([932e894](https://github.com/Casys-AI/mcp-erpnext/commit/932e894cc5ad21cca001a4524d71c2c3c9138ff9))

### Bug Fixes

- add missing items schema for filters array (closes
  [#2](https://github.com/Casys-AI/mcp-erpnext/issues/2))
  ([40b865f](https://github.com/Casys-AI/mcp-erpnext/commit/40b865fd85cf680abf2b3cb7c217876c2f1ca10b))
- **doclist-viewer:** cap visible columns at 6, prioritize key fields
  ([37b80bc](https://github.com/Casys-AI/mcp-erpnext/commit/37b80bc3b7d8ab1d7e3f17584328acc5ff31281b))
- **funnel-viewer:** replace height:100vh with minHeight to prevent content
  clipping
  ([76e7d9a](https://github.com/Casys-AI/mcp-erpnext/commit/76e7d9ada4bfcbac4f7440fb437f69154d46a95e))
- iframe infinite resize in all viewers and remove invalid Lead source field
  ([25e443e](https://github.com/Casys-AI/mcp-erpnext/commit/25e443e5560d4c95d27b6cdd4353a240ee158b8e))
- import ToolAnnotations from @casys/mcp-server, add structuredContent tests
  ([98d2eb1](https://github.com/Casys-AI/mcp-erpnext/commit/98d2eb1fc43ae226e49a7d91d4f56bc8fce65221))
- **kanban-viewer:** guard detail save tool calls
  ([b8777d9](https://github.com/Casys-AI/mcp-erpnext/commit/b8777d9a9bbd3b49c9242cca1e2b4a6742026785))
- **kanban-viewer:** use shared extractToolResultText for structuredContent
  support
  ([a66f97b](https://github.com/Casys-AI/mcp-erpnext/commit/a66f97b3530eb57c8ba03b39b5524abc7727e61e))
- **kanban:** bump min-height to 600px for better modal display
  ([c591eb1](https://github.com/Casys-AI/mcp-erpnext/commit/c591eb173621b6e4e3002d6de6e9ceaf8dae08bc))
- **kanban:** redesign detail modal and fix save
  ([b829df9](https://github.com/Casys-AI/mcp-erpnext/commit/b829df9b0dc83285a5ff84f98cc20cb76b2eae43))
- **kanban:** remove stale capabilities gate blocking save and actions
  ([b10d35b](https://github.com/Casys-AI/mcp-erpnext/commit/b10d35b264ade49d3cbd0f9d6e33059dda6861c0))
- **kanban:** set min-height 480px so detail modal has room to display
  ([c348cb6](https://github.com/Casys-AI/mcp-erpnext/commit/c348cb6c579f7d89759df62c9025183e8b791d22))
- **kanban:** unwrap doc_get data envelope and fix modal action buttons
  ([b67bf0f](https://github.com/Casys-AI/mcp-erpnext/commit/b67bf0f2aa338d7f02eed35af6e7498c3d66aead))
- pin @casys/mcp-server version constraint for JSR publish
  ([2782e80](https://github.com/Casys-AI/mcp-erpnext/commit/2782e80a5362602704d7468129b3fecbf481eff7))
- remove uiMeta() import from viewer-meta (mcp-compose not on npm)
  ([89d20ff](https://github.com/Casys-AI/mcp-erpnext/commit/89d20ff1a40b344bf9cf14e01fcd9d439b203625))
- structuredContent for all viewer tools + dead code cleanup
  ([b9ab6cc](https://github.com/Casys-AI/mcp-erpnext/commit/b9ab6ccebd2c4f4d18c316cac1c480fdbf9c1b64))
- surface Frappe error messages instead of generic "Tool execution failed"
  ([b4ef624](https://github.com/Casys-AI/mcp-erpnext/commit/b4ef624818ed8f70a1827ccd4382c04ac58c9c3a))
- update build-node.sh to use @casys/mcp-server@^0.12.0
  ([525a084](https://github.com/Casys-AI/mcp-erpnext/commit/525a084aebcac29bfbfae6820f2262564d8231e9))
- use npx jsr add for Node build to resolve JSR transitive deps
  ([fcbaa38](https://github.com/Casys-AI/mcp-erpnext/commit/fcbaa382858e8c15c84021817eb2e970e0b262a6))

### Refactoring

- colocate tests with source files (Deno convention)
  ([35643e9](https://github.com/Casys-AI/mcp-erpnext/commit/35643e9a3622f9fa67c5544ba0d027535dead5cb))
- replace 91 inline _meta with shared viewer-meta constants
  ([076ecba](https://github.com/Casys-AI/mcp-erpnext/commit/076ecba75e499eab5aee8a0004a5303da847ee2e))
- replace 91 inline _meta with shared viewer-meta constants via uiMeta()
  ([dff32fa](https://github.com/Casys-AI/mcp-erpnext/commit/dff32faaeb2ff93923599d40540247a4ce6a1031))
- **sales:** dedupe line item mapping
  ([22774bb](https://github.com/Casys-AI/mcp-erpnext/commit/22774bbc5cf6351327b4f3281c5806c7f528453e))
- use toolErrorMapper and widen tool types for annotations
  ([db4b4ba](https://github.com/Casys-AI/mcp-erpnext/commit/db4b4ba44097c0085e697ae1c2b64744555239de))
- use uiMeta() from @casys/mcp-server in viewer-meta constants
  ([428bb52](https://github.com/Casys-AI/mcp-erpnext/commit/428bb52812ef0d6c9822e2b3c92837de51e3ca0c))

### Documentation

- add v2.1.0 changelog
  ([15527fc](https://github.com/Casys-AI/mcp-erpnext/commit/15527fcd81843a8190e216d86f62e6937ecf589a))
- clarify release workflow
  ([9c3bf88](https://github.com/Casys-AI/mcp-erpnext/commit/9c3bf88796de68f08e2afafbf51fc386eb7a03a8))
- condense README tools section, add docs/tools.md full reference
  ([b109860](https://github.com/Casys-AI/mcp-erpnext/commit/b1098603d60a1f19548299f987f354fa356b582f))
- document ERPNext Cloud compatibility and update env vars
  ([38e9ba0](https://github.com/Casys-AI/mcp-erpnext/commit/38e9ba019cdaae5f71d2fb23ed67adeedfcc5b96))
- mark P0 and P1 refactoring as done in refacto plan
  ([78e57b9](https://github.com/Casys-AI/mcp-erpnext/commit/78e57b98d439f960c8a2a8df1c66936eace543da))
- move project guidelines to AGENTS.md, add versioning conventions
  ([b322a5b](https://github.com/Casys-AI/mcp-erpnext/commit/b322a5b8af90b6c5d4a094040a151da6665861de))
- normalize project documentation
  ([a9184fe](https://github.com/Casys-AI/mcp-erpnext/commit/a9184feb9937c858343c39673567f5e065804245))
- update ROADMAP with TIER 1b cross-viewer navigation (all 7 viewers done)
  ([995a0f1](https://github.com/Casys-AI/mcp-erpnext/commit/995a0f11f8e5ffb5a1a5692d9aee979d4960764c))
- wrap Claude entrypoint
  ([377947c](https://github.com/Casys-AI/mcp-erpnext/commit/377947cc42a9df716c72af1199dfb3369c2b7f85))

## [2.1.0] - 2026-03-23

### Added

- **Cross-viewer navigation** — all 7 viewers now support `sendMessage` for
  drill-down into related documents. Click a row, item, data point, or KPI to
  navigate to another viewer.
- **Inline detail panels** — `doclist-viewer`, `invoice-viewer`, and
  `stock-viewer` expand rows to show full document details with action buttons
  (Submit, Cancel, Payments).
- **Chip filters** — `doclist-viewer` auto-detects status/category columns and
  renders clickable filter chips.
- **Interactive charts** — click bar/pie/line/area data points in `chart-viewer`
  to drill into underlying documents via `sendMessage`.
- **KPI drill-down** — click the big number or sparkline in `kpi-viewer` for
  exception lists or trend charts.
- **Funnel redesign** — trapezoid stages with CSS clip-path, gradient fills,
  ambient glow on hover, conversion badges with colored arrows, and
  click-through navigation.
- **structuredContent** — viewer tools return both `content` (JSON text for LLM)
  and `structuredContent` (data object for MCP Apps viewers). Viewers prefer
  `structuredContent` with fallback.
- **ToolAnnotations** — 95 tools annotated with `readOnlyHint`
  (list/get/analytics) and `destructiveHint` (submit/cancel/delete).
- **Shared components** — `ActionButton` (confirm pattern) and `InfoField`
  (key-value display) in `~/shared/` for reuse across viewers.
- **VS Code Copilot config** — `.vscode/mcp.json` example added to README.
- **ERPNext Cloud docs** — documented compatibility with Frappe Cloud /
  erpnext.com instances.
- **`docs/tools.md`** — full tool reference moved out of README for readability.

### Changed

- **@casys/mcp-server upgraded to 0.12.0** — uses `toolErrorMapper`,
  `MCPToolMeta`, `uiMeta()`, `ToolAnnotations` from the framework.
- **`viewer-meta.ts`** — single source of truth for viewer URIs using `uiMeta()`
  from `@casys/mcp-server`. Replaces 91 inline `_meta` objects.
- **Error handling** — moved from try/catch in `buildHandlersMap()` to
  `toolErrorMapper` in server config. Frappe API errors are surfaced with full
  detail.
- **Doclist column cap** — max 6 visible columns (prioritized: name, status,
  customer, grand_total, dates). Extra fields visible in detail panel.
- **Invoice viewer redesign** — two-column party layout, inline dates,
  `FeedbackBanner`, action loading tracked per key, inspired by mcp-einvoice
  pattern.
- **Node build** — uses `npx jsr add` instead of npm for JSR dependency
  resolution (fixes `@casys/mcp-compose` transitive dep).
- **Tests colocated** — all 22 test files moved from `tests/` to sit next to
  their source (Deno convention).
- **README condensed** — tools section replaced with compact category table.

### Fixed

- **VS Code Copilot schema validation (#2)** — `erpnext_doc_list` filters array
  was missing inner `items` schema. Strict JSON Schema validators no longer
  reject the tool.
- **Error messages** — "Tool execution failed" replaced with actual Frappe API
  error messages (e.g. "UOM 'Nos' not found").
- **Chart currency** — `formatCurrency()` now passes `data.currency` instead of
  defaulting to USD.
- **Funnel height clipping** — replaced `height: 100vh` + `overflow: hidden`
  with `minHeight: 100vh`.
- **Race conditions** — doclist row detail fetch guards against stale responses
  when clicking rows quickly.
- **Invoice item expansion** — keyed by line index instead of `item_code` to
  handle duplicate items.
- **Kanban structuredContent** — replaced inline `extractTextContent` with
  shared `extractToolResultText` that supports `structuredContent`.

## [0.2.0] - 2026-03-20

### Added

- **Kanban card redesign** — accent-colored top strip (column color), tone-aware
  badges (error/warning/success/info/neutral with semantic colors), vertical
  metric layout with micro-caps labels, and integrated action footer with
  column-colored destination dots.
- **Column-colored move buttons** — each move action button shows a 6px colored
  dot matching the destination column's color for instant visual orientation.

### Changed

- **Column focus mode improvements** — drag-and-drop is now disabled in focus
  mode (narrow viewports ≤920px) since only one column is visible. Cards use
  button-based moves exclusively. Removed unused `onDragOver`/`onDrop` handlers
  from the focus panel.
- **Cursor affordance** — draggable cards in multi-column mode now show
  `cursor: grab` (and `grabbing` on drag).

### Fixed

- **Horizontal scroll eliminated** — added `overflow-x: hidden` on `html, body`
  and the `BoardView` root container, plus `minWidth: 0` on flex children (tabs,
  panel) to prevent content overflow in column focus mode.

## [0.1.9] - 2026-03-10

### Added

- **Canonical read-write kanban MCP App** — `kanban-viewer` is now the single
  kanban surface, backed by `erpnext_kanban_get_board` and
  `erpnext_kanban_move_card`.
- **Kanban adapters for three ERPNext DocTypes** — `Task`, `Opportunity`, and
  `Issue` now share the same normalized board contract, explicit transition
  matrices, optimistic reconciliation, and server-authoritative mutation flow.
- **Shared viewer refresh infrastructure** — server-side `refreshRequest`
  injection plus shared viewer refresh helpers now support safe revalidation for
  long-lived MCP Apps.
- **Refresh-aware passive viewers** — `doclist-viewer`, `stock-viewer`,
  `invoice-viewer`, `chart-viewer`, `kpi-viewer`, and `funnel-viewer` now
  support focus refresh and manual fallback refresh actions.
- **Packaged Node distribution fixes** — the npm/Node bundle now serves the
  packaged MCP server and embedded UI resources correctly in HTTP mode.

### Changed

- **MCP App positioning** — the library is now documented and structured around
  the first production-grade read-write ERPNext MCP App flow, rather than around
  a read-only viewer catalog.
- **Kanban scope** — what started as a `Task` validation path is now extended
  through the same architecture to `Opportunity` and `Issue`.
- **Documentation consolidation** — `README.md`, `docs/ROADMAP.md`,
  `docs/coverage.md`, and the kanban design/implementation plans now reflect the
  live server surface and current viewer/tool counts.

### Removed

- **Legacy order pipeline surface** — `order-pipeline-viewer` has been removed.
- **Legacy pipeline tools** — `erpnext_order_pipeline` and
  `erpnext_purchase_pipeline` have been removed in favor of the canonical kanban
  path.

### Fixed

- **JSR viewer packaging** — `src/ui/dist` is now included in JSR publish
  artifacts so MCP App viewers are available for JSR consumers.
- **Publish workflow safety** — npm publish now fails on real registry errors
  and only skips when the version is already published.
- **Windows packaged viewer lookup** — resource path resolution now correctly
  handles Windows file URLs for npm bundle viewer assets.
- **Server metadata version** — MCP server version metadata is aligned to
  `0.1.9`.
