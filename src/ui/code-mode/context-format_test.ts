import { assertEquals } from "@std/assert";
import {
  type ContextUpdate,
  supportedContextUpdate,
} from "./context-format.ts";

const update: ContextUpdate = {
  content: [{ type: "text", text: "receipt" }, { type: "image", data: "x" }],
  structuredContent: { erpnextWriteOutcome: { status: "finished" } },
};

Deno.test("a text-only host receives the text receipt without structured content", () => {
  assertEquals(supportedContextUpdate(update, { text: {} }), {
    content: [{ type: "text", text: "receipt" }],
  });
});

Deno.test("a structured-only host receives the structured receipt without text blocks", () => {
  assertEquals(supportedContextUpdate(update, { structuredContent: {} }), {
    content: [],
    structuredContent: update.structuredContent,
  });
});

Deno.test("a host that supports both, or advertises nothing, gets the update unchanged", () => {
  assertEquals(
    supportedContextUpdate(update, {
      text: {},
      image: {},
      structuredContent: {},
    }),
    update,
  );
  assertEquals(supportedContextUpdate(update, undefined), update);
  assertEquals(supportedContextUpdate(update, {}), update);
});
