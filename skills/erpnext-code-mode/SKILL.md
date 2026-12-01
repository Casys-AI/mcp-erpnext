---
name: erpnext-code-mode
description: Use ERPNext Code Mode to query or update records, open interactive invoices, and save, find, inspect or rerun ERPNext programs across chats.
---

Use the ERPNext connection's `execute` tool. Its `code` argument is the body of
an asynchronous JavaScript function. Inside that function, `erp.catalog` lists
the currently available business operations, with their names, descriptions and
input schemas. Use it when choosing an operation or checking accepted arguments.
The catalogue reflects this server's enabled categories and exclusions.

For example, find the sales invoice operations and their parameters:

```js
return erp.catalog.filter((op) => op.name.includes("sales_invoice"));
```

Use `await erp.call(name, args)` to work with the connected ERP. To open the
business result for the user, return the original result. For a calculation,
return the computed value and its units. A programme may make several reads. Use
the document's exact ERPNext identifier for a detail request. If the server
reports an ambiguous name, ask the user to choose from the candidates.

List the first page of overdue sales invoices:

```js
return await erp.call("erpnext_sales_invoice_list", {
  status: "Overdue",
  limit: 20,
});
```

Open an invoice, substituting the identifier supplied by the user or a preceding
read:

```js
return await erp.call("erpnext_sales_invoice_get", { name: "SINV-00042" });
```

To show several existing business views in one response, select each original
result with `erp.panel(result, title)` in the requested display order. A
programme can use the output of an operation without displaying it. Return a
short summary after selecting the panels. For example, show a customer's overdue
list alongside the invoice whose exact name the user supplied in
`execute.params.invoice`:

```js
const rows = await erp.call("erpnext_sales_invoice_list", {
  status: "Overdue",
  customer: erp.params.customer,
  limit: 20,
});
const invoice = await erp.call("erpnext_sales_invoice_get", {
  name: erp.params.invoice,
});
erp.panel(rows, "Overdue invoices");
erp.panel(invoice, "Invoice details");
return { invoice: erp.params.invoice };
```

If the user wants the invoice detail to follow selections in the list, add this
line after both `erp.panel` calls and before the return:

```js
erp.sync({
  from: rows,
  event: "invoice.selected",
  to: invoice,
  action: "invoice.focus",
});
```

The source is a Sales Invoice list from `erpnext_sales_invoice_list` or
`erpnext_doc_list` with `doctype: "Sales Invoice"` and the `name` field. The
target is an original result from `erpnext_sales_invoice_get`. Use the exact
requested invoice as the initial detail, or the first row when the user asks to
start with the first invoice. Clicking a row opens that invoice immediately in
the linked panel. `Cmd/Ctrl+click`, Selection Mode (`Select` / `Done`), long
press, or the contextual `+ Context` button toggles that invoice in the
conversation context. Dragging a rectangle adds the rows it covers on the
visible page. The basket preserves records the user has already joined from
other pages. When answering questions about pinned records, use the host's
current context and respect any reported limit on the number of records it
contains. Show just the list if there is no invoice to open.

To let the user recalculate gross margin for a month in the Sales Order revenue
series, link the cards as shown below. Clicking a monthly bar updates the margin
immediately for that month. `Cmd/Ctrl+click`, Selection Mode (`Select` /
`Done`), long press, or the contextual `+ Context` button adds or removes that
month from context, even while the margin shows a different month. Drag a
rectangle over several bars to add those months together. Start the margin at
the current month to date and keep any requested company or valuation options in
the original margin call.

```js
const revenue = await erp.call("erpnext_kpi_revenue", {});
const margin = await erp.call("erpnext_kpi_gross_margin", {
  ...revenue.sparklinePeriods.at(-1),
});
erp.panel(revenue, "Sales Order revenue");
erp.panel(margin, "Estimated gross margin");
erp.sync({
  from: revenue,
  event: "kpi.period.selected",
  to: margin,
  action: "kpi.period.apply",
});
return { shown: 2 };
```

## How a program runs and fails

A program runs in its own worker thread, so a long computation does not block
the server. The limits are 12 ERP calls (`erp.call` and `erp.callWithInput`),
1.5 s of CPU (the wait for ERPNext is not counted), 60 s of wall time, 16 MiB of
memory, and 1 MiB of JSON for each value that enters or leaves the program. A
program may make at most 256 `erp.panel` and `erp.sync` calls. `code` is 1 to
16384 characters.

`erp` is a parameter of the function, so `const erp = ...` or `let erp` is a
SyntaxError, `globalThis.erp` is `undefined` and `erp.call` cannot be replaced.
`erp.catalog` and `erp.params` are the program's own copies. `this` is
`undefined`.

A program must end with `return` and a JSON value. `return null` is a valid
result. Ending without `return`, or returning something that is not JSON, fails
with `RESULT_INVALID`. One exception: a program that selected views with
`erp.panel` may end without `return`.

Await every call. Once the program has finished, nothing more is sent to
ERPNext: a read left behind is ignored, but a write left behind fails the run
with `UNAWAITED_OPERATION`, which names it and says it was not sent. Tell the
user nothing was changed, then run the program again with `await`.

ERP calls run one at a time, in the order the program started them.
`Promise.all` and `Promise.race` start all their calls. When one of them fails
or wins, the others are still waiting for their turn: they are not sent if the
program finishes right away, but they are sent, in their turn, if the program
goes on to await another call. So do not put a write in a `Promise.race`, and
use `Promise.allSettled` when one call of a group may fail.

```js
// Wrong: the write is never sent, and the run fails.
erp.call("erpnext_doc_update", { doctype: "Task", name: "TASK-1", data: {} });
return { done: true };
```

`erp.panel` and `erp.sync` take effect in the order they are written and need no
`await`. They return a promise, but a selection the server refuses (something
that is not an original result, a bad title, a route between results that are
not both selected) ends the program with `PANEL_INVALID` or `SYNC_INVALID`, and
`try`/`catch` cannot stop it. Do not wrap them in `try`/`catch`. Pass
`erp.panel` the result of an awaited `erp.call`, unchanged, and call `erp.sync`
only after both panels are selected. As for `erp.call`, a value that is not JSON
and a call over the budget (256 for these two) are refused on the line of the
call, with `ARGUMENT_INVALID` or `OPERATION_LIMIT`.

A call of the wrong shape fails when it is awaited, not on the line where it was
written: `erp.call(name)` without an argument object, a name that is not a
string, or `erp.callWithInput` when `execute` has no `input` all give
`ARGUMENT_INVALID`. Arguments that are not JSON, or over 1 MiB, are refused on
the line of the call instead. A call refused for its shape still counts as one
of the 12 calls. Every argument crosses as JSON, an extra one included: a
`toJSON` is used, and properties that are not JSON (`undefined`, functions) are
dropped.

A failed ERP call rejects with an error that has the name `CodeModeError`, a
`code`, a `recovery` and a `message`. The tool's own code and recovery are kept,
so for `[erpnext_doc_list] INVALID_FILTER: …` the program reads
`"INVALID_FILTER"` in `error.code`. A failure with no code of its own has the
code `OPERATION_FAILED`, with its text kept on one line, up to 400 characters.
When the failed call is a write that may have reached ERPNext, its recovery says
to read the record first: the change may have been applied. A read whose result
the program has no memory left for fails with `RESOURCE_LIMIT`, which the
program can catch.

```js
try {
  return await erp.call("erpnext_doc_list", {
    doctype: "Sales Invoice",
    filters: [["status", "=", "Overdue"]],
    limit: 20,
  });
} catch (error) {
  if (error.code !== "INVALID_FILTER") throw error;
  return { code: error.code, recovery: error.recovery };
}
```

To let a failure out, rethrow the error itself (`throw error`): the agent then
sees its code. A copy such as `throw new Error(error.message)` is reported as
`GUEST_ERROR`. Never catch a write error to run the write again: read the record
first.

When a program fails, the `execute` error starts with `[execute] CODE:`, then
says what happened and ends with a `Recovery:` sentence. What each code means
and what to do:

| Code                                    | Meaning                                                                                                                                                                                     | What to do                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `GUEST_ERROR`                           | The program threw, or has a syntax error: "The program threw <Name>: <message>".                                                                                                            | Read the message, fix the program, run it again.                                                             |
| `RESULT_INVALID`                        | The program returned nothing (and selected no view), or something that is not JSON within 1 MiB.                                                                                            | End with `return` and a small JSON value.                                                                    |
| `RESOURCE_LIMIT`                        | The program used too much memory or stack.                                                                                                                                                  | Process less data per run; avoid deep recursion.                                                             |
| `GUEST_STALLED`                         | The program waits on a promise nothing will resolve.                                                                                                                                        | Await only `erp` calls and promises the program resolves itself.                                             |
| `INVALID_INPUT`                         | `[execute] INVALID_INPUT`: `code` is empty or longer than 16384 characters. An ERP tool uses the same code for bad arguments, with its own name in the brackets.                            | Read the name in the brackets: fix the program's length, or the arguments of that call.                      |
| `TIME_LIMIT`                            | The program ran out of time. The message says which: 1.5 s of computing ("CPU time"), or 60 s in all.                                                                                       | Do less work per run, or split it.                                                                           |
| `INTERRUPTED`                           | The program or an operation was stopped before it finished.                                                                                                                                 | Run it again if the result is still needed (read the record first if a write may have reached ERPNext).      |
| `OPERATION_LIMIT`                       | More than 12 ERP calls (a call refused for its shape counts), or more than 256 `erp.panel` and `erp.sync` calls.                                                                            | Fewer calls: use an aggregate or a list operation, or split the work.                                        |
| `UNAWAITED_OPERATION`                   | A write was not awaited, or was still waiting for its turn when the program finished. The message names it.                                                                                 | Nothing was sent. Add `await` and run again.                                                                 |
| `ARGUMENT_INVALID`                      | `erp.call` or `erp.callWithInput` was used with the wrong shape, or a call (`erp.panel` and `erp.sync` included) was given a value that is not JSON within 1 MiB.                           | Use `erp.call(name, argsObject)`; `callWithInput` only with `execute.input`; pass plain JSON values.         |
| `PANEL_INVALID`                         | `erp.panel` was given something other than an original result, or a bad title.                                                                                                              | Pass an awaited result unchanged, with a title of 1 to 120 characters.                                       |
| `SYNC_INVALID`                          | `erp.sync` was used wrongly.                                                                                                                                                                | Select both results with `erp.panel` first, then `erp.sync({from, event, to, action})`.                      |
| `OPERATION_FAILED`                      | An ERP failure that carried no code of its own (its text is kept on one line), a code the sandbox keeps for itself (it opens the text), or a read that returned something that is not JSON. | Follow its recovery. A write that may have reached ERPNext: read the record first, it may have been applied. |
| `RECEIPT_TOO_LARGE`                     | A read returned more than 1 MiB. The program can catch it.                                                                                                                                  | Ask for fewer fields or rows, or use an aggregate.                                                           |
| `PARAMS_INVALID`                        | `params` is not a JSON object, or is over 1 MiB.                                                                                                                                            | Pass a smaller plain object.                                                                                 |
| `SANDBOX_UNAVAILABLE`, `SANDBOX_FAILED` | The sandbox itself could not run.                                                                                                                                                           | Not a mistake in the program. Tell the user, and do not loop.                                                |
| `UNKNOWN_OPERATION`                     | `erp.call` named an operation that is not in `erp.catalog`.                                                                                                                                 | Look the name up in `erp.catalog`.                                                                           |
| `CHANGE_CANCELLED`                      | The user declined a write; earlier approved writes may stand.                                                                                                                               | Report what was and was not done. Do not retry.                                                              |
| `WRITE_APPLIED_THEN_FAILED`             | An approved write completed, then the program or its views failed.                                                                                                                          | Check the record in ERPNext. Do not repeat the write.                                                        |
| `PROGRAM_FAILED`                        | A program that asked for writes could not finish and no write reached ERPNext.                                                                                                              | Read the journal in the message, then decide.                                                                |

When reporting totals, prefer the corresponding ERP aggregate. A page of rows
may be only part of the result. Check currencies before adding amounts and use
the currency returned by the operation.

When a request includes a threshold, date, or other value the user may change,
pass it in `execute.params` and read it from `erp.params` in the program. For
example, to show overdue invoices with at least EUR 1000 outstanding, pass
`{"minimum":1000}` as `params` and return the filtered ERP list directly:

```js
return await erp.call("erpnext_doc_list", {
  doctype: "Sales Invoice",
  fields: ["name", "customer", "due_date", "outstanding_amount", "currency"],
  filters: [["status", "=", "Overdue"], ["currency", "=", "EUR"], [
    "outstanding_amount",
    ">=",
    erp.params.minimum,
  ]],
  order_by: "outstanding_amount desc",
  limit: 20,
});
```

For an interactive list, send the filters in the ERP operation. Filtering the
returned rows in JavaScript produces a new value without the list's actions.

When the user asks to keep a program, such as “save this for Monday”, use the
execution reference from that successful result. Call `execute` with
`{"save":{"runId":"<execution reference>","name":"monday-invoices","description":"Overdue EUR invoices by minimum outstanding balance"}}`.
The save command displays a receipt with the saved name. The ordinary ERP result
displays the business view. Scheduling is a separate request. To run it again at
EUR 3000, call the same tool with
`{"snippet":"monday-invoices","params":{"minimum":3000}}`. In a new
conversation, when the user refers to a saved procedure, first call `execute`
with `{"snippets":true}` to find its actual name, description, and parameter
keys. If several match, ask which one to use. Call the selected snippet with the
new values. Save only on request.

For a dashboard, the saved program can also remember the panel order and widths
chosen in Compose. When the user asks to keep an edited layout, read the latest
`snippetLayout` receipt from the dashboard's current model context. Use its
exact `runId` and `revision` when its status is `ready`.

- For a first save, include that revision in the normal `save` command.
- For “update my Monday snippet”, call the same `execute` with
  `{"update":{"name":"<saved name>","runId":"<receipt runId>","revision":<receipt revision>}}`.
  If needed, find the saved name with `{"snippets":true}`. Use the dashboard the
  user edited. Running it again opens a fresh board.
- If the receipt is pending, wait for it to be ready. If it failed, tell the
  user the layout has not been saved and that the dashboard offers a retry.
  Confirm an update only after `execute` returns the update receipt.

Replay the snippet normally in a new chat. It fetches current ERP data, rebuilds
the links between panels and restores the saved layout. The conversation basket
belongs to the current chat. Use its acknowledged selections to answer questions
about records or months the user has attached.

When the user asks to browse their saved programs, call `execute` with
`{"snippets":true}`. The library supports searching by name or description. When
the user asks to see one script, use `{"inspectSnippet":"monday-invoices"}` with
its actual name. This returns its saved JavaScript in a read-only view. Run a
saved program only when the user asks to execute it.

For changes, use the document’s exact ERPNext ID and the operation from the
catalogue and the record and values the user requested. The server presents the
proposed change and its arguments for approval. Wait for the user to approve or
cancel. Report success only when ERPNext returns the completed result. If a
response is interrupted, check the record's state before starting a fresh
program that would repeat the change.

A write started from an opened view is approved in that view, with its Approve
and Cancel buttons. A write your program starts is approved the way the host
supports it: a confirmation form, or those same buttons.

An opened view keeps itself current. While it is visible it re-reads its
documents every 15 seconds and when the window regains focus, without a click. A
refresh does not interrupt a confirmation or typing, and a view the user cannot
see updates when it is shown again. The Submit and Cancel buttons of an invoice
or document view send `expected_modified`, the `modified` value of the version
the user was looking at. If someone changed the document since, nothing is
changed: the call fails with `DOCUMENT_CHANGED` and the view says that the
document changed since it was shown and nothing was sent. Tell the user nothing
was submitted or cancelled, that the view now shows the current values, and ask
them to check those values and submit again. When you call submit or cancel
yourself from a program, pass `expected_modified` the same way if you read the
document earlier; on `DOCUMENT_CHANGED`, read the document again and ask the
user before retrying.

When a caller already has a large argument object such as an attachment, the
optional `input` field on `execute` can carry that object. The JavaScript
program calls `return await erp.callWithInput("erpnext_file_upload")`. ERPNext
receives the original input through the usual validation and approval flow. The
confirmation shows the filename, destination, byte length and SHA-256 digest.
