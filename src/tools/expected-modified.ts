/**
 * `expected_modified`: the optional guard of the submit and cancel tools.
 *
 * The caller passes the `modified` value of the document as it read it. The
 * tool compares it, exactly, with `modified` of a fresh uncached read and
 * refuses with `DOCUMENT_CHANGED` when they differ, before any request that
 * could change ERPNext. Omitted, nothing changes.
 *
 * @module lib/erpnext/tools/expected-modified
 */

import type { FrappeClient } from "../api/frappe-client.ts";
import { ToolInputError } from "./errors.ts";

/** Schema property shared by every tool that accepts the guard. */
export const EXPECTED_MODIFIED_PROPERTY = {
  type: "string",
  description:
    "Optional. The `modified` value of the document exactly as you read it " +
    "(from the *_get result). When given, the call refuses with " +
    "DOCUMENT_CHANGED, and sends nothing to ERPNext, if the document has " +
    "been changed since. Reread it, show the user the current values, then " +
    "retry with the new `modified`. Omit it to act on the current document.",
} as const;

/** The sentence every description of a guarded tool ends with. */
export const EXPECTED_MODIFIED_NOTE =
  " Pass expected_modified (the `modified` value you read) to refuse, with " +
  "DOCUMENT_CHANGED, when the document changed since you read it.";

/**
 * `undefined` when the caller did not send the argument; the string otherwise.
 * Present but not a non-blank string is rejected here, before any ERPNext call.
 */
export function parseExpectedModified(
  tool: string,
  value: unknown,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.trim() !== "") return value;
  throw new ToolInputError(
    tool,
    "INVALID_INPUT",
    "'expected_modified' must be the non-empty `modified` string of the " +
      "document as you read it",
    {
      recovery:
        "pass the `modified` value from the document's *_get result, or " +
        "omit expected_modified",
      context: { received: typeof value },
    },
  );
}

/** Throws `DOCUMENT_CHANGED` unless `doc.modified` is exactly `expected`. */
export function assertModifiedMatches(
  tool: string,
  doctype: string,
  name: string,
  expected: string,
  doc: Record<string, unknown>,
): void {
  const current = typeof doc.modified === "string" ? doc.modified : null;
  if (current === expected) return;
  throw new ToolInputError(
    tool,
    "DOCUMENT_CHANGED",
    `${doctype} ${name} changed since you read it (expected_modified ` +
      `${JSON.stringify(expected)}, current modified ${
        current === null ? "unknown" : JSON.stringify(current)
      }); nothing was sent to ERPNext`,
    {
      recovery:
        `reread the document, show the user its current values, then retry ` +
        `with expected_modified set to the new modified value`,
      context: {
        doctype,
        name,
        expected_modified: expected,
        current_modified: current,
      },
    },
  );
}

/**
 * Cancel's check: one fresh uncached read, only when the caller asked for it.
 * Cancel sends no document, so this read is not the one ERPNext then locks on.
 */
export async function verifyBeforeCancel(
  tool: string,
  client: FrappeClient,
  doctype: string,
  name: string,
  expected: string | undefined,
): Promise<void> {
  if (expected === undefined) return;
  const doc = await client.get(doctype, name, { skipCache: true });
  assertModifiedMatches(tool, doctype, name, expected, doc);
}
