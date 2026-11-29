/**
 * `expected_modified` côté viewer : la protection des outils de soumission et
 * d'annulation contre un document modifié après son affichage.
 *
 * La valeur est le `modified` du document que l'utilisateur regardait quand il
 * a demandé l'action (l'ouverture de la feuille de confirmation), jamais celui
 * que la surface tient au moment de confirmer. Sans `modified` sur le document
 * affiché, l'argument est omis et l'appel reste ce qu'il était : pas de
 * protection, mais pas de refus à tort non plus. Le serveur compare octet pour
 * octet, donc rien n'est rogné ni reformaté ici.
 *
 * Sans Preact ni import serveur : testé seul (`expected-modified_test.ts`).
 */

import { extractToolResultText, type ToolResultPayload } from "../refresh.ts";

/** Le code que le serveur met dans `[outil] DOCUMENT_CHANGED: … Recovery: …`. */
const DOCUMENT_CHANGED_PATTERN = /^\[[^\]]+\]\s+DOCUMENT_CHANGED:/;

/** Le `modified` d'un document, tel quel, ou `null` s'il n'en a pas d'exploitable. */
export function documentModifiedOf(
  document: Readonly<Record<string, unknown>> | null | undefined,
): string | null {
  const modified = document?.modified;
  return typeof modified === "string" && modified.trim() !== ""
    ? modified
    : null;
}

/** Les arguments de l'action, avec la version vue quand il y en a une. */
export function withExpectedModified(
  args: Record<string, unknown>,
  expectedModified: string | null,
): Record<string, unknown> {
  return expectedModified === null
    ? args
    : { ...args, expected_modified: expectedModified };
}

/**
 * Le serveur a refusé parce que le document a changé depuis son affichage :
 * rien n'a été envoyé à ERPNext. Seul le refus codé compte, jamais un autre
 * échec ni un texte qui mentionne le code.
 */
export function documentChangedRefusal(result: ToolResultPayload): boolean {
  if (result.isError !== true) return false;
  const text = result.content?.find((entry) => entry.type === "text")?.text ??
    extractToolResultText(result);
  return typeof text === "string" &&
    DOCUMENT_CHANGED_PATTERN.test(text.trim());
}
