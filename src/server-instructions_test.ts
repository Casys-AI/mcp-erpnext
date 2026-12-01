import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ACTIVE_CONTEXT_INSTRUCTIONS,
  CODE_MODE_INSTRUCTIONS,
  serverInstructions,
} from "./server-instructions.ts";
import {
  ACTIVE_CONTEXT_SCHEMA,
  ACTIVE_CONTEXT_VERSION,
} from "./ui/shared/active-context.ts";

for (
  const [label, text] of [
    ["standard", ACTIVE_CONTEXT_INSTRUCTIONS],
    ["code-mode", CODE_MODE_INSTRUCTIONS],
  ] as const
) {
  Deno.test(`${label} server instructions describe active context in under 900 characters`, () => {
    assertStringIncludes(text, ACTIVE_CONTEXT_SCHEMA);
    assertStringIncludes(text, `version ${ACTIVE_CONTEXT_VERSION}`);
    assertStringIncludes(text, "{id, view, label, value?, fields?, query?}");
    assertStringIncludes(text, "version 3");
    assertStringIncludes(text, "compact record");
    assertStringIncludes(text, "query.tool");
    assertStringIncludes(text, "query.args");
    assertStringIncludes(text, "truncated: true");
    assertStringIncludes(text, "includedCount");
    assertStringIncludes(text, "record:<doctype>:<name>");
    assertStringIncludes(text, "name argument");
    assertStringIncludes(text, "*_get");
    assertStringIncludes(text, "erpnext_doc_get");
    assert(text.length < 900);
  });
}

Deno.test("serverInstructions switches cleanly between standard and code-mode", () => {
  assertEquals(serverInstructions("standard"), ACTIVE_CONTEXT_INSTRUCTIONS);
  assertEquals(serverInstructions("code-mode"), CODE_MODE_INSTRUCTIONS);
  assert(!ACTIVE_CONTEXT_INSTRUCTIONS.includes("Use execute for ERPNext"));
  assertStringIncludes(
    ACTIVE_CONTEXT_INSTRUCTIONS,
    "call query.tool with query.args",
  );
  assertStringIncludes(CODE_MODE_INSTRUCTIONS, "Use execute for ERPNext");
  assertStringIncludes(
    CODE_MODE_INSTRUCTIONS,
    "erp.call(query.tool, query.args)",
  );
});

Deno.test("server.ts passes mode-selected instructions to McpApp", async () => {
  // Le bootstrap démarre le serveur à l'import ; son câblage est vérifié à la source.
  const source = await Deno.readTextFile(
    new URL("../server.ts", import.meta.url),
  );
  assert(
    /import\s*\{\s*serverInstructions\s*\}\s*from\s*"\.\/src\/server-instructions\.ts"/
      .test(source),
  );
  assert(
    /new McpApp\(\{[^}]*instructions:\s*serverInstructions\(serverMode\.mode\)\s*[,}]/s
      .test(source),
  );
});
