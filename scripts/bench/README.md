# Live test bench

One command that lets an agent check the viewers end to end, alone: the real
server and the real viewers, a fake ERPNext with deterministic made-up data, a
host page for a browser, and a JSON control API. Developer tooling: nothing here
is published (not in `deno.json` `publish.include`, not in the npm bundle).

**Start here when you have no ERPNext credentials** (an agent, CI, a fresh
checkout). The other local host, `deno task ui:dev-host`
([`src/ui/dev-host/README.md`](../../src/ui/dev-host/README.md)), talks to a
real ERPNext through the root `.env`; do not use it without credentials. The
bench needs none and cannot reach a real ERP.

## Start and stop

```bash
deno task ui:build          # once, and after every viewer change (src/ui/node_modules needed: cd src/ui && npm ci)
OUT=$(mktemp -d)            # any folder outside the repo (your scratch folder if you have one)
deno task bench > "$OUT/bench.json" 2> "$OUT/bench.err" &   # keep it running
```

Redirect stdout to a file: it is the only place the ready line appears, and
every later command (and every other shell) reads `pageUrl` and `controlUrl`
from it. Put the file outside the repository, not in the current folder. Wait
until `$OUT/bench.json` is not empty (a first start can take 20 seconds), then:

```bash
CONTROL=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["controlUrl"])' "$OUT/bench.json")
curl -s $CONTROL/status
```

Every route below is relative to `$CONTROL` (`GET /status` means
`GET $CONTROL/status`). Use `pageUrl` as the base of the page URLs. Pass
`--port` and `--erp-port` when several benches run on one machine; without them
free ports are picked.

stdout carries exactly one JSON line, then nothing:

```json
{
  "status": "ready",
  "pageUrl": "http://127.0.0.1:PORT/",
  "controlUrl": "http://127.0.0.1:PORT/control",
  "erpUrl": "...",
  "seedDate": "2026-06-15",
  "seedDateSource": "default",
  "serverCache": false,
  "viewers": ["invoice-viewer", "..."],
  "app": "code-mode",
  "presets": ["invoices", "invoice", "board"],
  "pid": 1,
  "serverPid": 2,
  "runDir": "...",
  "serverLog": "...",
  "docs": "scripts/bench/README.md",
  "warnings": []
}
```

Read that line, then use `pageUrl` and `controlUrl`. Everything else goes to
stderr or to `runDir` (`server.log`).

Each run creates `scripts/bench/.run/<timestamp>-<pid>` inside the repository.
It is ignored by git, the bench can only write there, and it is kept after the
bench exits so you can read `server.log`; a start prunes runs older than a day.
Folders of other runs that you find there belong to other agents: leave them.
Stop with SIGTERM or Ctrl-C (`kill <pid>` with the `pid` of the ready line): the
server and the fake ERP stop with it, exit code 0. If the server dies later, the
bench exits with code 3.

If it cannot start, stdout has one line
`{"status":"error","error":{code,
message,context,recovery}}` and the exit code
is 1:

| code                                          | meaning                                                     | recovery                             |
| --------------------------------------------- | ----------------------------------------------------------- | ------------------------------------ |
| `BENCH_VIEWERS_NOT_BUILT`                     | `src/ui/dist/<name>/index.html` missing (`context.missing`) | `deno task ui:build`                 |
| `BENCH_UI_DEPS_MISSING`                       | no `src/ui/node_modules`                                    | `cd src/ui && npm ci`                |
| `BENCH_HOST_BUILD_FAILED`                     | the host page did not bundle                                | see `context.stderr`                 |
| `BENCH_PORT_IN_USE`                           | `--port` / `--erp-port` taken                               | drop the flag: a free port is picked |
| `BENCH_SANDBOX_NOT_FOUND`                     | the QuickJS engine file is not installed                    | `deno cache server.ts`               |
| `BENCH_SPAWN_FAILED`                          | `deno` or `node` not on PATH                                | install / fix PATH                   |
| `BENCH_SERVER_START_FAILED`                   | the server does not list `execute` or serve the view        | read `context.logFile`               |
| `BENCH_SERVER_EXITED`, `BENCH_SERVER_TIMEOUT` | the server died / did not answer                            | read `context.logFile`               |
| `BENCH_BAD_ARGUMENT`                          | unknown or invalid flag                                     | `context.usage`                      |

A `warnings` entry `VIEWERS_STALE` means a viewer source is newer than
`src/ui/dist`: rebuild with `deno task ui:build` and restart, or you test old
code.

Options (the only ones; no flag, variable or `.env` can point the server at a
real ERP): `--seed-date=YYYY-MM-DD|today`, `--port=N`, `--erp-port=N`,
`--cache`.

## What is real, what is fake

- Real: `server.ts --mode=code-mode` from this checkout over stdio (as Claude
  Desktop runs it in Code Mode), the built viewers and Code Mode app, the
  `execute` tool, write approvals.
- Fake: the ERP (`fake_erp.ts`): Customers, Sales Invoices (10, drafts are
  `ACC-SINV-2026-00007` to `-00009`), Sales Orders (8), Tasks (5). The viewers
  fed by other doctypes (stock, funnel, chart) show empty states.
- Safe by construction: the server runs with a cleared environment, made-up
  keys, `--allow-net` limited to the fake ERP, read limited to the sources (plus
  what Code Mode programs need: the engine's `emscripten-module.wasm` file, and
  the folder of Compose's worker module when `deno.json` links a local checkout
  of it; see `sandbox_access.ts`), write limited to its snippet folder,
  `--no-prompt`. Everything listens on 127.0.0.1; the control API rejects other
  `Host` headers and non-JSON POSTs.
- The server's read cache is off (a change shows on the next read). `--cache`
  turns it on.
- Dates: seeded data is relative to the seed date (default fixed, printed).
  `modified` values come from a logical clock (`2026-06-15 09:00:00.00000N`), so
  a reset restores identical values. The viewers and the server still use the
  real clock for "this month" ranges: the KPI and chart viewers show nothing for
  a fixed seed far from today. Use `--seed-date=today` for those.

## The page

`GET pageUrl` with what to show in the URL:

- `?preset=invoices|invoice|board` the real Code Mode app, fed by the real
  `execute` tool running a built-in program. `invoice` and `board` take
  `&name=ACC-SINV-2026-00007`.
- `?execute=<js>&params=<json>` the same with your own program (`erp.call(...)`
  as in `skills/erpnext-code-mode/SKILL.md`).
- `?viewer=<invoice|doclist|doc|kanban|kpi|...>-viewer` one viewer fed by one
  read-only tool call (`&tool=&args=<json>` to choose the call).
- `&theme=dark`, `&locale=fr-FR`, `&height=900`, `&visibility=real`.

Writes are approved with the app's own buttons (Approve / Cancel). Visibility is
reported as "visible" even in a background tab, so the viewers poll;
`?visibility=real` turns this off.

The page is plain HTTP on 127.0.0.1: open it in any browser you can drive (a
browser pane, a headless browser, Chrome). If your tool has no browser open yet,
open one on the URL itself; a loopback address needs nothing else.

Helpers on the page (run them with the browser's script tool, for example
`javascript_tool`): `await bench.ready` (`bench.state` is
`loading|ready|idle|error`, `bench.error` has code, message, context, recovery),
`bench.text()`, `bench.buttons()`, `bench.click("Submit")`,
`await bench.waitForText("€888.00")`, `bench.focus()` (the focus read),
`bench.visibility("hidden"|"visible")`, `bench.reload()`.

`bench.click(label)` clicks at once and returns `true` if it found an enabled
element whose text contains `label` (case-insensitive), `false` otherwise. It
does not wait for what the click opens: a dialog renders a moment later, so
`await bench.waitForText("Submit the invoice")` (or a short pause) before the
next click, and read `bench.buttons()` to see what is on offer. Approval prompts
are outside the app's list: `bench.click("Approve")` finds them. The only way to
read a message the app shows (a refusal, an error) is `bench.text()`, or
`bench.waitForText(...)` for it.

After `POST /reset` the ERP is back at its first state but a page opened before
it still shows the old data, and its next read mixes the two. Reload the page
(`bench.reload()` or open the URL again) after every reset, before a scenario.

## Control API

All under `controlUrl`, JSON in and out: `{"ok":true,...}` or
`{"ok":false,"error":{code,message,context,recovery}}`.

| route                                                                                                                         | does                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GET /status`                                                                                                                 | state, seed date, ERP document counts, active fault, cursors                                                     |
| `POST /doc/change` `{doctype,name,set:{field:value}}`                                                                         | edit a document as another user: merges raw fields, bumps `modified`; returns `modifiedBefore`, `modifiedAfter`  |
| `GET /doc?doctype=&name=`                                                                                                     | the document as the ERP holds it                                                                                 |
| `POST /fault` `{mode:"fail",status?:500,method?,pathPrefix?,remaining?}` / `{mode:"slow",delayMs?:2000,...}` / `{mode:"off"}` | make `/api/` requests fail or answer slowly (all, or the next `remaining`); see "The fault"                      |
| `POST /reset`                                                                                                                 | reseed the ERP, clear the fault and every log (cursors keep counting, see below)                                 |
| `GET /erp/requests?since=N&wait=MS`                                                                                           | requests the ERP received (`seq`, method, path, query, status, fault, authorized)                                |
| `GET /calls?since=N&wait=MS&maxChars=2000&full=1`                                                                             | tool calls with `source` (`page`/`control`), `arguments`, `isError`, `errorCode`, `confirmationTicket`, `result` |
| `GET /events?since=N&wait=MS`                                                                                                 | what apps sent the host: `model-context`, `message`, `open-link`, `download`, `app-log`                          |
| `POST /tool` `{name,arguments}`                                                                                               | call a tool as an app would (no browser); a write returns a `confirmationTicket`                                 |

`since` is the previous answer's `next`. Sequence numbers (`seq`) of the three
logs count up for the life of the bench and are never reused: `POST /reset`
empties the logs but does not restart the numbers, so a cursor taken before a
reset stays valid, `since=0` returns only what happened after the reset, and the
first `seq` after a reset is not 1 (and differs per log). An answer with nothing
new returns `next` equal to the `since` you sent. `wait` blocks up to that many
ms until something newer exists: wait on an event, do not sleep. `errorCode` is
the `[tool] CODE:` of the error (`DOCUMENT_CHANGED`, ...), `RPC_<n>` for a
protocol error. To approve a write without a browser, call
`erpnext_confirm_write` `{ticket, decision:"approve"|"cancel"}`.

## The fault

`POST /fault` affects only requests to the ERP's `/api/` paths. Defaults: every
method, every `/api/` path, unlimited. `method` (for example `"POST"`) and
`pathPrefix` narrow it; `pathPrefix` is compared with the raw request path, so a
space stays `%20` (`/api/resource/Sales%20Invoice/ACC-SINV-2026-00007`).
`remaining: N` stops it after N matching requests. A refresh of the `board`
preset reads both the list and the invoice, so count requests or narrow with
`pathPrefix`.

The answer is the fault as it applies, with defaults filled in and only the
fields of its mode:
`{"ok":true,"fault":{"mode":"fail","status":500,"method":null,"pathPrefix":"/api/","remaining":null}}`
or, for `slow`, `delayMs` in place of `status`. `remaining` is `null` for
unlimited and counts down in `GET /status` (`erp.fault`); `fault: null` means no
fault. `{"mode":"off"}` and `POST /reset` clear it. Each affected request shows
`fault: "failed"` or `"delayed"` in `GET /erp/requests`.

What a viewer does (checked with the `board` preset): while the ERP fails, a
timer or focus read fails silently, no message appears and the view keeps its
last good data. Once the fault is off, the next read (`bench.focus()` or the 15
s timer) shows the current document. A `slow` fault delays the answer by
`delayMs` and the view updates when it arrives. A write that fails shows the
error in the app (check with `bench.text()` and `GET /calls`).

## Scenario 1: an open view updates by itself

Start the bench as above (`$CONTROL` is its `controlUrl`).

1. Open `pageUrl?preset=board` in your own browser tab. In the tab:
   `await bench.ready; bench.text()` shows the invoice `ACC-SINV-2026-00007`,
   `GRAND TOTAL €199.50`.
2. Change it as another user:
   `curl -s -XPOST $CONTROL/doc/change -H 'content-type: application/json' -d '{"doctype":"Sales Invoice","name":"ACC-SINV-2026-00007","set":{"grand_total":888,"outstanding_amount":888}}'`
3. Trigger the focus read instead of waiting 15 s for the timer:
   `bench.focus(); await bench.waitForText("€888.00")`.
4. Check: `GET /erp/requests?since=N` shows a new
   `GET .../Sales%20Invoice/ACC-SINV-2026-00007`; `GET /calls?since=N` shows the
   page's `erpnext_sales_invoice_get`.

Expected: the view shows €888.00 with no click. Not updating, or no read in the
logs, is a defect. `set` only writes the fields you name: the invoice line keeps
its old amount, which is the fake ERP's doing, not a viewer defect.

## Scenario 2: a Submit refused because the document changed

1. Open `pageUrl?preset=board`; `await bench.ready`.
2. Stop the view from refreshing, then change the document:
   `bench.visibility("hidden")`, then the `doc/change` call of scenario 1.
3. Click three things in order, waiting for each to render:
   `bench.click("Submit")` opens the "Submit this invoice?" dialog,
   `bench.click("Submit the invoice")` confirms it in the dialog, then the
   approval prompt appears and `bench.click("Approve")` approves it.
   (`await bench.waitForText("Approve")` before the last click.)
4. Check: `GET /calls` ends with `erpnext_sales_invoice_submit` (a
   `confirmationTicket`) then `erpnext_confirm_write` with `isError: true` and
   `errorCode: "DOCUMENT_CHANGED"`; `GET /erp/requests` has no `POST` to
   `frappe.client.submit`;
   `GET /doc?doctype=Sales%20Invoice&name=ACC-SINV-2026-00007` still has
   `docstatus: 0`. `bench.text()` shows "This document changed since it was
   shown", "nothing was sent" and the old total (the view was held back by step
   2).
5. Then submit the current version, which is what a user does next:
   `bench.visibility("visible")`. The view reads at once and shows €888.00; the
   refusal notice stays on screen after that read, and Submit is offered again.
   Click Submit, Submit the invoice, Approve again: `GET /calls` ends with a
   successful `erpnext_confirm_write`, a `POST` to `frappe.client.submit` is in
   `GET /erp/requests`, `GET /doc` has `docstatus: 1`, and the notice is gone.

The view refreshes only while visible: with `bench.visibility("hidden")` a
change is not shown (that is how step 2 holds it) until you report "visible"
again (focus is ignored while hidden). With `?visibility=real` a background tab
really is hidden.

Without a browser, `smoke_check.ts` does the same through `POST /tool`.

## Tests

- `deno task bench:smoke` (CI, no browser, needs the built viewers): starts
  `deno task bench`, reads, refused and accepted Submit, a fault, a reset,
  stops, checks no process is left. Waits only on events.
- `deno task test:scripts` includes `bench_test.ts` (seed, fake ERP, journal).

## Files

`main.ts` CLI and lifecycle · `bench.ts` orchestration · `mcp_server.ts` the
confined server child · `fake_erp.ts` + `seed.ts` the ERP · `routes.ts` HTTP ·
`preflight.ts` checks · `host/` page (`host.js` is bundled at start with the
UI's esbuild; `presets.ts` the built-in programs).
