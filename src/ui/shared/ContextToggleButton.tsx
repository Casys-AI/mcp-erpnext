/** @jsxImportSource preact */

import type { JSX } from "preact";
import { useT } from "./i18n-hook.ts";
import { cx } from "./ui.tsx";

/**
 * Bouton contextuel unique (+ Contexte / ✓ Contexte) placé dans un panneau
 * inspecté ou une modale de détail, évitant de surcharger les barres ou lignes
 * avec des épingles individuelles.
 */
export function ContextToggleButton({
  label,
  pinned,
  onToggle,
  compact = false,
  class: klass,
}: {
  label: string;
  pinned: boolean;
  onToggle: () => void;
  compact?: boolean;
  class?: string;
}): JSX.Element {
  const t = useT();
  const ariaLabel = t(
    pinned ? "context.active.clear" : "context.active.select",
    { label },
  );
  return (
    <button
      type="button"
      data-context-toggle
      aria-pressed={pinned}
      aria-label={ariaLabel}
      title={ariaLabel}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      class={cx(
        "inline-flex shrink-0 items-center gap-1 rounded-chip border font-mono text-chip transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
        compact ? "min-h-7 px-2 py-0.5" : "min-h-8 px-2.5 py-1",
        pinned
          ? "border-accent-edge bg-accent/15 font-medium text-accent-text hover:bg-accent/20"
          : "border-line bg-control/70 text-ink-muted hover:border-line-strong hover:text-ink",
        klass,
      )}
    >
      <span aria-hidden="true" class="text-[12px] leading-none">
        {pinned ? "✓" : "+"}
      </span>
      <span>{t("context.active.label")}</span>
    </button>
  );
}
