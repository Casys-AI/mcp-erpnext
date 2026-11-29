import { assertEquals, assertStringIncludes } from "@std/assert";
import { canRefreshDoclistRoot } from "./capabilities.ts";

const REQUEST = {
  toolName: "erpnext_sales_invoice_list",
  arguments: { limit: 20 },
};

Deno.test("doclist refresh capability : proxy et outil exact affichent le contrôle", () => {
  assertEquals(
    canRefreshDoclistRoot({}, ["erpnext_sales_invoice_list"], REQUEST),
    true,
  );
});

Deno.test("doclist refresh capability : message-only, nom absent ou requête absente masquent le contrôle", () => {
  assertEquals(
    canRefreshDoclistRoot(
      undefined,
      ["erpnext_sales_invoice_list"],
      REQUEST,
    ),
    false,
  );
  assertEquals(canRefreshDoclistRoot({}, ["erpnext_doc_get"], REQUEST), false);
  assertEquals(
    canRefreshDoclistRoot({}, ["erpnext_sales_invoice_list"], null),
    false,
  );
});

Deno.test("doclist root : une nouvelle racine démonte les gestes en attente", async () => {
  const source = await Deno.readTextFile(
    new URL("./DoclistViewer.tsx", import.meta.url),
  );
  assertStringIncludes(source, "<DoclistBody\n          key={rootKey}");
});

Deno.test("doclist refresh : la relecture passe par le hook partagé, sans déclencheur ni appel maison", async () => {
  const source = await Deno.readTextFile(
    new URL("./DoclistViewer.tsx", import.meta.url),
  );
  assertStringIncludes(source, "acceptedTools: DOCLIST_REFRESH_TOOLS");
  assertStringIncludes(
    source,
    "refresher.hostResult(consumeToolResult(result), result);",
  );
  // Le bouton n'est pas forcé : il rejoint la lecture en cours.
  assertStringIncludes(source, "onRefresh={() => void refresher.manual()}");
  assertStringIncludes(
    source,
    "onMutationRefresh={() => void refresher.afterWrite()}",
  );
  assertStringIncludes(source, "onMutationHold={refresher.hold}");
  assertEquals(
    /addEventListener\("(focus|visibilitychange)"|app\.callServerTool\(/.test(
      source,
    ),
    false,
  );
});

Deno.test("doclist inline row : la relecture différée tient la lecture racine jusqu'à la relance", async () => {
  const source = await Deno.readTextFile(
    new URL("../../shared/doclist/DoclistBody.tsx", import.meta.url),
  );
  const start = source.indexOf("async function canonicalRereadSameRow");
  const end = source.indexOf("async function handleDetailAction");
  const body = source.slice(start, end);
  const hold = body.indexOf("onMutationHold?.()");
  const invalidate = body.indexOf("onMutationInvalidate?.()");
  const delay = body.indexOf("CANONICAL_READBACK_DELAY_MS");
  const refresh = body.indexOf("onMutationRefresh?.()");
  const release = body.indexOf("release?.()");
  assertEquals(
    hold > 0 && hold < invalidate && invalidate < delay && delay < refresh &&
      refresh < release,
    true,
  );
  assertStringIncludes(body, "} finally {");
});
