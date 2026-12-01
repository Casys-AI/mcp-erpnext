/**
 * Pure side of the viewers' automatic update: how often a viewer reads what the
 * user is looking at, and when it must not.
 *
 * A server cannot push into a viewer shown in a chat, so every viewer asks the
 * server again on a timer (`VIEWER_POLL_MS`), on top of focus and visibility.
 * The reads themselves are made by `useViewerRefresh.ts` (the document or list
 * on screen) and `usePolledRead.ts` (anything else the screen shows).
 *
 * No Preact and no `@mcpview/view` import, so the root Deno tests can load it.
 */

import { VIEWER_META_KEY } from "./refresh.ts";
import type { ToolResultPayload } from "./refresh.ts";

/** How often a visible viewer reads its data again, in milliseconds. */
export const VIEWER_POLL_MS = 15_000;

let pauses = 0;

/**
 * Nothing polls until the returned function is called: a write, a drag, an
 * upload or a dialog is under way. Calling the release twice is safe.
 */
export function pausePolling(): () => void {
  pauses++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    pauses--;
  };
}

export function pollingPaused(): boolean {
  return pauses > 0;
}

/** What `isEditingField` needs to know about the focused element. */
export interface FocusedElementLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

/** Input types that hold no text a reread could overwrite. */
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "search",
  "submit",
]);

/**
 * Whether the focused element is a field the user is typing into. A search box
 * is not one: a reread never rewrites what the user typed in it.
 */
export function isEditingField(
  element: FocusedElementLike | null | undefined,
): boolean {
  if (!element) return false;
  const tag = element.tagName?.toLowerCase();
  if (tag === "textarea") return true;
  if (tag === "input") {
    const type = (element.type ?? element.getAttribute?.("type") ?? "text")
      .toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return element.isContentEditable === true ||
    element.getAttribute?.("contenteditable") === "true" ||
    element.getAttribute?.("role") === "textbox";
}

/**
 * Whether the user is typing in a field right now: no read may land, whatever
 * woke it, or it could overwrite what they typed.
 */
export function userIsTyping(
  active: FocusedElementLike | null | undefined = (globalThis as {
    document?: { activeElement?: FocusedElementLike | null };
  }).document?.activeElement,
): boolean {
  return isEditingField(active);
}

/** Fields the server stamps on every answer, whatever the data: they say nothing new. */
const VOLATILE_KEYS = new Set(["generatedAt"]);

function withoutVolatile(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutVolatile);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !VOLATILE_KEYS.has(key))
        .map(([key, entry]) => [key, withoutVolatile(entry)]),
    );
  }
  return value;
}

/** A text block holds JSON more often than not: compare it without the stamps. */
function textWithoutVolatile(text: string | undefined): unknown {
  if (text === undefined) return text;
  try {
    return withoutVolatile(JSON.parse(text));
  } catch {
    // Not JSON: it is compared as it is.
    return text;
  }
}

/**
 * What a read answered, as a string: two answers with the same string show the
 * same thing, so the second one is not applied. The time the server generated an
 * answer is left out, or every answer would differ.
 */
export function fingerprintOfResult(result: ToolResultPayload): string {
  return JSON.stringify([
    result.content?.map((
      block,
    ) => [block.type, textWithoutVolatile(block.text)]),
    withoutVolatile(result.structuredContent),
    withoutVolatile(result._meta?.[VIEWER_META_KEY]),
  ]);
}
