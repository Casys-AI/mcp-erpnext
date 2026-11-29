import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  fingerprintOfResult,
  isEditingField,
  pausePolling,
  pollingPaused,
  userIsTyping,
  VIEWER_POLL_MS,
} from "./viewer-poll.ts";

Deno.test("the poll period is 15 seconds", () => {
  assertEquals(VIEWER_POLL_MS, 15_000);
});

Deno.test("pausePolling counts pauses and a release is safe twice", () => {
  assertEquals(pollingPaused(), false);
  const first = pausePolling();
  const second = pausePolling();
  assertEquals(pollingPaused(), true);
  first();
  first();
  assertEquals(pollingPaused(), true, "the second pause still holds");
  second();
  assertEquals(pollingPaused(), false);
});

Deno.test("isEditingField: text fields yes, buttons, boxes and search no", () => {
  const field = (tagName: string, type?: string) => ({ tagName, type });
  assert(isEditingField(field("INPUT", "text")));
  assert(isEditingField(field("input", "email")));
  assert(isEditingField(field("INPUT")));
  assert(isEditingField(field("TEXTAREA")));
  assert(isEditingField({ tagName: "DIV", isContentEditable: true }));
  assert(
    isEditingField({
      tagName: "DIV",
      getAttribute: (name) => name === "role" ? "textbox" : null,
    }),
  );
  for (
    const type of ["checkbox", "radio", "button", "submit", "range", "search"]
  ) {
    assertEquals(isEditingField(field("INPUT", type)), false, type);
  }
  assertEquals(isEditingField(field("BUTTON")), false);
  assertEquals(isEditingField(field("SELECT")), false);
  assertEquals(isEditingField(null), false);
  assertEquals(isEditingField(undefined), false);
  assertEquals(userIsTyping(field("TEXTAREA")), true);
  assertEquals(userIsTyping(null), false);
});

Deno.test("fingerprintOfResult: same data same string, other data other string", () => {
  const read = (value: number, extra: object = {}) => ({
    structuredContent: { value, ...extra },
  });
  assertEquals(fingerprintOfResult(read(1)), fingerprintOfResult(read(1)));
  assertNotEquals(fingerprintOfResult(read(1)), fingerprintOfResult(read(2)));
});

Deno.test("fingerprintOfResult ignores the time the server stamped, in data and in text", () => {
  const stamped = (at: string) => ({
    structuredContent: { value: 1, generatedAt: at },
    content: [{
      type: "text",
      text: JSON.stringify({ value: 1, nested: { generatedAt: at } }),
    }],
  });
  assertEquals(
    fingerprintOfResult(stamped("2026-11-29T10:00:00Z")),
    fingerprintOfResult(stamped("2026-11-29T10:00:15Z")),
  );
});

Deno.test("fingerprintOfResult compares text that is not JSON as it is", () => {
  const text = (value: string) => ({
    content: [{ type: "text", text: value }],
  });
  assertNotEquals(
    fingerprintOfResult(text("one")),
    fingerprintOfResult(text("two")),
  );
});
