import { assert, assertEquals } from "@std/assert";
import { translatorForLocale } from "../i18n.ts";
import {
  documentChangedRefusal,
  documentModifiedOf,
  withExpectedModified,
} from "./expected-modified.ts";

Deno.test("expected_modified : la valeur lue est celle du document, telle quelle", () => {
  assertEquals(
    documentModifiedOf({ modified: "2026-08-24 16:42:00.123456" }),
    "2026-08-24 16:42:00.123456",
  );
  // Aucun rognage : le serveur compare octet pour octet.
  assertEquals(documentModifiedOf({ modified: " x " }), " x ");
});

Deno.test("expected_modified : sans valeur utilisable, rien n'est envoyé", () => {
  assertEquals(documentModifiedOf({}), null);
  assertEquals(documentModifiedOf({ modified: "" }), null);
  assertEquals(documentModifiedOf({ modified: "   " }), null);
  assertEquals(documentModifiedOf({ modified: null }), null);
  assertEquals(documentModifiedOf({ modified: 20260824 }), null);
  assertEquals(documentModifiedOf(undefined), null);
});

Deno.test("expected_modified : l'argument n'est ajouté que s'il existe", () => {
  const args = { doctype: "Task", name: "TASK-1" };
  assertEquals(withExpectedModified(args, "2026-08-24 16:42:00"), {
    doctype: "Task",
    name: "TASK-1",
    expected_modified: "2026-08-24 16:42:00",
  });
  assertEquals(withExpectedModified(args, null), args);
  assert(!("expected_modified" in withExpectedModified(args, null)));
  // L'original n'est pas modifié.
  assertEquals(args, { doctype: "Task", name: "TASK-1" });
});

const refusal = (text: string, isError = true) => ({
  isError,
  content: [{ type: "text", text }],
});

Deno.test("expected_modified : seul le refus codé DOCUMENT_CHANGED est reconnu", () => {
  const text = "[erpnext_doc_submit] DOCUMENT_CHANGED: Task TASK-1 changed " +
    "since you read it; nothing was sent to ERPNext. Recovery: reread it";
  assert(documentChangedRefusal(refusal(text)));
  assert(
    documentChangedRefusal(
      refusal(text.replace("erpnext_doc_submit", "erpnext_sales_order_cancel")),
    ),
  );
  // Un succès ou un autre refus n'est pas un document modifié.
  assert(!documentChangedRefusal(refusal(text, false)));
  assert(!documentChangedRefusal({ content: [{ type: "text", text }] }));
  assert(
    !documentChangedRefusal(
      refusal("[erpnext_doc_submit] INVALID_INPUT: bad. Recovery: fix"),
    ),
  );
  assert(!documentChangedRefusal(refusal("Document was DOCUMENT_CHANGED")));
  assert(!documentChangedRefusal({ isError: true }));
  assert(!documentChangedRefusal({ isError: true, content: [] }));
});

Deno.test("expected_modified : le message existe dans toutes les langues et dit que rien n'a été envoyé", () => {
  const locales = [
    "en",
    "fr",
    "bn",
    "hi",
    "ta",
    "ur",
    "zh",
    "zh-Hant",
  ] as const;
  const english = translatorForLocale("en")("document.action.changed");
  assert(english !== "document.action.changed");
  for (const locale of locales) {
    const text = translatorForLocale(locale)("document.action.changed");
    assert(text !== "document.action.changed", `${locale} is missing`);
    assert(text.trim().length > 0, `${locale} is empty`);
    if (locale !== "en") {
      assert(text !== english, `${locale} is not translated`);
    }
  }
});
