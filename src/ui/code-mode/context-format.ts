/**
 * Keep a model-context update to the formats the host advertises.
 *
 * `ui/update-model-context` carries text blocks and structured content in one
 * request, and a host that supports only one of them rejects the whole update.
 * The merged update therefore drops what the host did not advertise, so a
 * text-only host still receives the text receipt and a structured-only host
 * the structured one. A host that advertises nothing is left unfiltered.
 */

/** The `updateModelContext` entry of the host capabilities. */
export type ContextModalities = Readonly<Record<string, unknown>>;

export interface ContextUpdate {
  content?: ReadonlyArray<{ type: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
}

export function supportedContextUpdate<T extends ContextUpdate>(
  update: T,
  modalities: ContextModalities | undefined,
): T {
  if (!modalities || !Object.keys(modalities).length) return update;
  const { content, structuredContent, ...rest } = update;
  return {
    ...rest,
    ...(content && {
      content: content.filter((block) => block.type in modalities),
    }),
    ...(structuredContent !== undefined && "structuredContent" in modalities &&
      { structuredContent }),
  } as T;
}
