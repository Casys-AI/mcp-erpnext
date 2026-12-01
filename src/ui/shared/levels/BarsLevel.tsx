/**
 * Mini-graphe des niveaux imbriqués, sans embarquer Recharts dans les sept
 * viewers. Il conserve les séries composées, leurs axes et leurs stacks.
 */

import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  activateNearestChartMark,
  useChartGestures,
} from "./use-chart-gestures.ts";
import { ContextToggleButton } from "../ContextToggleButton.tsx";
import { DetailToggleButton } from "../DetailToggleButton.tsx";
import { CONTEXT_PINNED_STATUS_ID } from "../document/visual-row-props.ts";
import { formatCurrency, formatNumber, formatPercent } from "../format";
import { useT } from "../i18n-hook";
import { type BarsBody, type BarsSeries, chartSeriesFormat } from "./bodies";
import { nestedChartModel, type NestedPoint } from "./nested-chart-model.ts";

const SERIES_COLORS = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
  "var(--color-cat-7)",
  "var(--color-cat-8)",
] as const;

function seriesColor(series: BarsSeries, index: number, total: number): string {
  if (series.color) return series.color;
  if (total === 1) return "var(--color-accent)";
  return SERIES_COLORS[Math.min(index, SERIES_COLORS.length - 1)];
}

function nearestLabelIndex(
  clientX: number,
  left: number,
  width: number,
  count: number,
): number {
  if (count <= 1 || width <= 0) return 0;
  const ratio = Math.min(0.999999, Math.max(0, (clientX - left) / width));
  return Math.floor(ratio * count);
}

export function BarsLevel(
  {
    chart,
    activeIndex,
    contextEnabled,
    selectionMode,
    onExitSelectionMode,
    isPointSelected,
    isPointDetailEnabled,
    onPointContext,
    onPointRange,
    onPointDetail,
    caption,
    narrow,
  }: {
    chart: BarsBody;
    activeIndex?: number;
    contextEnabled?: boolean;
    selectionMode?: boolean;
    onExitSelectionMode?: () => void;
    isPointSelected?: (labelIndex: number, seriesIndex: number) => boolean;
    isPointDetailEnabled?: (
      labelIndex: number,
      seriesIndex: number,
    ) => boolean;
    onPointContext?: (
      labelIndex: number,
      seriesIndex: number,
    ) => void;
    onPointRange?: (points: readonly [number, number][]) => void;
    onPointDetail?: (labelIndex: number, seriesIndex: number) => void;
    caption?: string;
    narrow?: boolean;
  },
) {
  const t = useT();
  const { labels, datasets } = chart;
  const model = nestedChartModel(chart);
  const [preview, setPreview] = useState<
    {
      labelIndex: number;
      seriesIndex: number;
    } | null
  >(null);
  const [currentPoint, setCurrentPoint] = useState<
    {
      labelIndex: number;
      seriesIndex: number;
      label: string;
      series: string;
    } | null
  >(null);
  const totals = labels.map((_, index) =>
    datasets.reduce(
      (total, dataset) => total + Math.abs(dataset.values[index] ?? 0),
      0,
    )
  );
  const fallbackActive = Math.max(0, totals.indexOf(Math.max(...totals)));
  const requestedActive = activeIndex ?? fallbackActive;
  const defaultActive = Math.min(
    Math.max(0, requestedActive),
    Math.max(0, labels.length - 1),
  );
  const inspected =
    currentPoint && labels[currentPoint.labelIndex] === currentPoint.label &&
      datasets[currentPoint.seriesIndex]?.label === currentPoint.series
      ? currentPoint
      : null;
  const visiblePreview = preview && labels[preview.labelIndex] !== undefined &&
      datasets[preview.seriesIndex]
    ? preview
    : null;
  const activePoint = inspected ?? visiblePreview ?? {
    labelIndex: defaultActive,
    seriesIndex: 0,
  };
  const active = activePoint.labelIndex;
  const multiSeries = datasets.length > 1;

  const valueLabel = (series: BarsSeries, value: number) => {
    const format = chartSeriesFormat(chart, series);
    if (format.currency) return formatCurrency(value, format.currency);
    if (format.unit === "%") {
      return formatPercent(value, value % 1 === 0 ? 0 : 1);
    }
    return `${formatNumber(value, value % 1 === 0 ? 0 : 1)}${
      format.unit ? ` ${format.unit}` : ""
    }`;
  };

  const pointLabel = (labelIndex: number, seriesIndex: number) => {
    const dataset = datasets[seriesIndex];
    const value = valueLabel(dataset, dataset.values[labelIndex] ?? 0);
    return `${labels[labelIndex]} · ${
      dataset.label || `#${seriesIndex + 1}`
    } · ${value}`;
  };

  const canOpenPoint = (labelIndex: number, seriesIndex: number) =>
    Boolean(
      onPointDetail &&
        isPointDetailEnabled?.(labelIndex, seriesIndex),
    );
  const canUsePoint = (labelIndex: number, seriesIndex: number) =>
    labels[labelIndex] !== undefined && datasets[seriesIndex] !== undefined;

  // Un bouton visible sous l’étiquette complète l’activation directe
  // de chaque barre qui a un détail. Chaque série garde son emplacement sous
  // l'étiquette (un vide quand elle n'a pas de détail) pour que le bouton reste
  // aligné sur sa barre ; la largeur du graphe, défilable, s'y ajuste.
  const hasDetailButtons = labels.some((_, labelIndex) =>
    datasets.some((_, seriesIndex) => canOpenPoint(labelIndex, seriesIndex))
  );
  const detailSlotCount = hasDetailButtons ? datasets.length : 0;
  const detailButtonSize = narrow ? 40 : 28;
  const chartWidth = Math.max(
    100,
    labels.length * Math.max(
      42,
      26 + datasets.length * 5,
      detailSlotCount > 0 ? detailSlotCount * (detailButtonSize + 4) + 8 : 0,
    ),
  );

  const viewportRef = useRef<HTMLDivElement>(null);
  const [overflowsHorizontally, setOverflowsHorizontally] = useState(false);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () =>
      setOverflowsHorizontally(chartWidth > viewport.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [chartWidth]);

  const inspectPoint = (labelIndex: number, seriesIndex: number) => {
    if (!canUsePoint(labelIndex, seriesIndex)) return;
    setPreview(null);
    setCurrentPoint({
      labelIndex,
      seriesIndex,
      label: labels[labelIndex],
      series: datasets[seriesIndex].label,
    });
  };
  const previewPoint = (labelIndex: number, seriesIndex: number) =>
    setPreview({ labelIndex, seriesIndex });
  const openPointDetail = (labelIndex: number, seriesIndex: number) => {
    inspectPoint(labelIndex, seriesIndex);
    if (canOpenPoint(labelIndex, seriesIndex)) {
      onPointDetail?.(labelIndex, seriesIndex);
    }
  };
  const chartRoot = useChartGestures<HTMLDivElement>({
    selectionMode,
    onExitSelectionMode,
    onActivate(id) {
      const [label, series] = id.split(":").map(Number);
      openPointDetail(label, series);
    },
    onToggle: onPointContext && ((id) => {
      const [label, series] = id.split(":").map(Number);
      onPointContext(label, series);
    }),
    onAdd: onPointRange && ((ids) => {
      onPointRange(ids.map((id) => {
        const [label, series] = id.split(":").map(Number);
        return [label, series];
      }));
    }),
  });
  const keyDownPoint = (
    labelIndex: number,
    seriesIndex: number,
    event: JSX.TargetedKeyboardEvent<HTMLButtonElement>,
  ) => {
    let label = labelIndex;
    let series = seriesIndex;
    switch (event.key) {
      case "ArrowLeft":
        label--;
        break;
      case "ArrowRight":
        label++;
        break;
      case "ArrowUp":
        series--;
        break;
      case "ArrowDown":
        series++;
        break;
      default:
        return;
    }
    event.preventDefault();
    label = (label + labels.length) % labels.length;
    series = (series + datasets.length) % datasets.length;
    const graph = event.currentTarget.closest("[data-nested-chart]");
    graph?.querySelector<HTMLButtonElement>(`[data-point="${label}:${series}"]`)
      ?.focus();
    inspectPoint(label, series);
  };

  const pointStyle = (point: NestedPoint) => ({
    left: `${point.x}%`,
    bottom: `${point.y}%`,
  });

  return (
    <div ref={chartRoot} class="flex min-h-0 flex-1 flex-col">
      <div class={narrow ? "px-3.5 pb-3 pt-4" : "px-4 pb-3 pt-[18px]"}>
        {(chart.yAxisLabel || chart.rightAxisLabel) && (
          <div class="mb-2 flex justify-between font-mono text-nano text-ink-faint">
            <span>{chart.yAxisLabel}</span>
            <span>{chart.rightAxisLabel}</span>
          </div>
        )}
        {multiSeries && (
          <div
            class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5"
            role="list"
          >
            {datasets.map((dataset, index) => {
              const kind = model.series[index].kind;
              return (
                <span
                  key={`${dataset.label}-${index}`}
                  class="inline-flex min-w-0 items-center gap-1.5 font-mono text-chip text-ink-muted"
                  role="listitem"
                >
                  <span
                    class={kind === "line"
                      ? "h-0.5 w-2.5 shrink-0 rounded-full"
                      : kind === "area"
                      ? "h-2 w-2.5 shrink-0 rounded-[2px] opacity-45"
                      : "size-2 shrink-0 rounded-[2px]"}
                    style={{
                      background: seriesColor(dataset, index, datasets.length),
                    }}
                    aria-hidden="true"
                  />
                  <span class="truncate">
                    {dataset.label || `#${index + 1}`}
                  </span>
                </span>
              );
            })}
          </div>
        )}
        <div ref={viewportRef} class="overflow-x-auto pb-1" data-nested-chart>
          <div style={{ minWidth: `${chartWidth}px` }}>
            <div
              class={`relative h-[132px] select-none ${
                onPointRange && !overflowsHorizontally ? "touch-pan-y" : ""
              }`}
              data-visual-selection-surface={onPointRange ? "" : undefined}
              onMouseLeave={() => setPreview(null)}
            >
              <span
                class="pointer-events-none absolute inset-x-0 border-t border-line-soft"
                style={{ bottom: `${model.zero}%` }}
                aria-hidden="true"
              />

              {model.series.map((seriesModel) => {
                const dataset = datasets[seriesModel.seriesIndex];
                const color = seriesColor(
                  dataset,
                  seriesModel.seriesIndex,
                  datasets.length,
                );
                if (seriesModel.kind === "bar") {
                  return seriesModel.points.map((point) => {
                    const interactive = canUsePoint(
                      point.labelIndex,
                      point.seriesIndex,
                    );
                    const selected =
                      inspected?.labelIndex === point.labelIndex &&
                      inspected.seriesIndex === point.seriesIndex;
                    const shared = isPointSelected?.(
                      point.labelIndex,
                      point.seriesIndex,
                    );
                    const bottom = Math.min(point.y, point.baseY);
                    const height = Math.abs(point.y - point.baseY);
                    return (
                      <button
                        key={`${point.seriesIndex}-${point.labelIndex}`}
                        type="button"
                        disabled={!interactive}
                        aria-current={selected}
                        aria-pressed={selectionMode && contextEnabled
                          ? Boolean(shared)
                          : undefined}
                        aria-describedby={shared
                          ? CONTEXT_PINNED_STATUS_ID
                          : undefined}
                        data-point={`${point.labelIndex}:${point.seriesIndex}`}
                        data-visual-item={`${point.labelIndex}:${point.seriesIndex}`}
                        data-visual-pinned={shared ? "true" : undefined}
                        data-visual-selection-start
                        aria-keyshortcuts={contextEnabled
                          ? "ArrowLeft ArrowRight ArrowUp ArrowDown Shift+Space"
                          : "ArrowLeft ArrowRight ArrowUp ArrowDown"}
                        aria-label={pointLabel(
                          point.labelIndex,
                          point.seriesIndex,
                        )}
                        onKeyDown={(event) =>
                          keyDownPoint(
                            point.labelIndex,
                            point.seriesIndex,
                            event,
                          )}
                        onMouseEnter={() =>
                          previewPoint(point.labelIndex, point.seriesIndex)}
                        onFocus={(event) => {
                          if (event.currentTarget.matches(":focus-visible")) {
                            inspectPoint(point.labelIndex, point.seriesIndex);
                          }
                        }}
                        onBlur={() => setPreview(null)}
                        class={`absolute min-h-px rounded-[2px] border-0 p-0 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
                          interactive ? "cursor-pointer" : "cursor-default"
                        } ${
                          narrow && interactive
                            ? "after:absolute after:left-1/2 after:top-1/2 after:size-10 after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']"
                            : ""
                        }`}
                        style={{
                          background: color,
                          bottom: `${bottom}%`,
                          height: `${height}%`,
                          left: `${point.barLeft}%`,
                          width: `${point.barWidth}%`,
                          opacity: selected
                            ? 1
                            : point.labelIndex === active
                            ? 0.9
                            : 0.65,
                          boxShadow: shared
                            ? "0 0 0 1px var(--color-accent)"
                            : undefined,
                        }}
                      />
                    );
                  });
                }

                const hasInteractivePoint = seriesModel.points.some((point) =>
                  canUsePoint(point.labelIndex, point.seriesIndex)
                );
                const activateFromPath = (
                  event: MouseEvent & { currentTarget: SVGPathElement },
                ) => {
                  event.stopPropagation();
                  const svg = event.currentTarget.ownerSVGElement;
                  if (!svg?.parentElement) return;
                  const rect = svg.getBoundingClientRect();
                  const labelIndex = nearestLabelIndex(
                    event.clientX,
                    rect.left,
                    rect.width,
                    labels.length,
                  );
                  activateNearestChartMark(
                    svg.parentElement,
                    `${labelIndex}:${seriesModel.seriesIndex}`,
                    event,
                  );
                };
                return (
                  <svg
                    key={seriesModel.seriesIndex}
                    class="pointer-events-none absolute inset-0 size-full overflow-visible"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    {seriesModel.areaPath && (
                      <path
                        d={seriesModel.areaPath}
                        fill={color}
                        fill-opacity="0.16"
                        stroke="none"
                        class={hasInteractivePoint
                          ? "pointer-events-auto cursor-pointer"
                          : undefined}
                        onClick={hasInteractivePoint
                          ? activateFromPath
                          : undefined}
                      />
                    )}
                    <path
                      d={seriesModel.linePath}
                      fill="none"
                      stroke={color}
                      stroke-width="2"
                      stroke-dasharray={dataset.strokeStyle === "dashed"
                        ? "6 3"
                        : undefined}
                      vector-effect="non-scaling-stroke"
                      class={hasInteractivePoint
                        ? "pointer-events-auto cursor-pointer"
                        : undefined}
                      onClick={hasInteractivePoint
                        ? activateFromPath
                        : undefined}
                    />
                  </svg>
                );
              })}

              {model.series.flatMap((seriesModel) => {
                if (seriesModel.kind === "bar") return [];
                const dataset = datasets[seriesModel.seriesIndex];
                const color = seriesColor(
                  dataset,
                  seriesModel.seriesIndex,
                  datasets.length,
                );
                return seriesModel.points.map((point) => {
                  const interactive = canUsePoint(
                    point.labelIndex,
                    point.seriesIndex,
                  );
                  const selected = inspected?.labelIndex === point.labelIndex &&
                    inspected.seriesIndex === point.seriesIndex;
                  const shared = isPointSelected?.(
                    point.labelIndex,
                    point.seriesIndex,
                  );
                  return (
                    <button
                      key={`point-${point.seriesIndex}-${point.labelIndex}`}
                      type="button"
                      disabled={!interactive}
                      aria-current={selected}
                      aria-pressed={selectionMode && contextEnabled
                        ? Boolean(shared)
                        : undefined}
                      aria-describedby={shared
                        ? CONTEXT_PINNED_STATUS_ID
                        : undefined}
                      data-point={`${point.labelIndex}:${point.seriesIndex}`}
                      data-visual-item={`${point.labelIndex}:${point.seriesIndex}`}
                      data-visual-pinned={shared ? "true" : undefined}
                      data-visual-selection-start
                      aria-keyshortcuts={contextEnabled
                        ? "ArrowLeft ArrowRight ArrowUp ArrowDown Shift+Space"
                        : "ArrowLeft ArrowRight ArrowUp ArrowDown"}
                      aria-label={pointLabel(
                        point.labelIndex,
                        point.seriesIndex,
                      )}
                      onKeyDown={(event) =>
                        keyDownPoint(
                          point.labelIndex,
                          point.seriesIndex,
                          event,
                        )}
                      onMouseEnter={() =>
                        previewPoint(point.labelIndex, point.seriesIndex)}
                      onFocus={(event) => {
                        if (event.currentTarget.matches(":focus-visible")) {
                          inspectPoint(point.labelIndex, point.seriesIndex);
                        }
                      }}
                      onBlur={() => setPreview(null)}
                      class={`absolute grid -translate-x-1/2 translate-y-1/2 place-items-center rounded-full border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-accent ${
                        narrow ? "size-10" : "size-6"
                      } ${interactive ? "cursor-pointer" : "cursor-default"}`}
                      style={pointStyle(point)}
                    >
                      <span
                        aria-hidden="true"
                        data-chart-geometry
                        class={dataset.showDots === false && !shared &&
                            !selected
                          ? "size-1.5 rounded-full opacity-0"
                          : shared
                          ? "size-2 rounded-full ring-2 ring-accent ring-offset-1 ring-offset-surface"
                          : selected
                          ? "size-2 rounded-full ring-1 ring-accent ring-offset-1 ring-offset-surface"
                          : "size-1.5 rounded-full"}
                        style={{ background: color }}
                      />
                    </button>
                  );
                });
              })}
            </div>
            <div class="mt-2.5 flex gap-2 border-t border-line-soft pt-2">
              {labels.map((label, index) => (
                <span
                  key={index}
                  title={label}
                  class={`min-w-0 flex-1 truncate text-center font-mono text-[9.5px] ${
                    index === active ? "text-accent" : "text-ink-faint"
                  }`}
                >
                  {label}
                </span>
              ))}
            </div>
            {hasDetailButtons && (
              <div class="mt-0.5 flex gap-2">
                {labels.map((label, labelIndex) => (
                  <div
                    key={labelIndex}
                    class="flex min-w-0 flex-1 items-center justify-center gap-1"
                  >
                    {datasets.map((dataset, seriesIndex) =>
                      canOpenPoint(labelIndex, seriesIndex)
                        ? (
                          <DetailToggleButton
                            key={seriesIndex}
                            label={multiSeries
                              ? `${label} · ${
                                dataset.label || `#${seriesIndex + 1}`
                              }`
                              : label}
                            hint={t("interaction.detail.button_hint")}
                            hintSide={labelIndex < labels.length / 2
                              ? "right"
                              : "left"}
                            touch={narrow}
                            onToggle={() =>
                              openPointDetail(labelIndex, seriesIndex)}
                          />
                        )
                        : (
                          <span
                            key={seriesIndex}
                            aria-hidden="true"
                            class={narrow
                              ? "size-10 shrink-0"
                              : "size-7 shrink-0"}
                          />
                        )
                    )}
                  </div>
                ))}
              </div>
            )}
            {chart.xAxisLabel && (
              <div class="mt-1.5 text-right font-mono text-nano text-ink-faint">
                {chart.xAxisLabel}
              </div>
            )}
          </div>
        </div>
      </div>
      {labels.length > 0 && datasets.length > 0 && (
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line bg-sunken px-4 py-2.5">
          <span class="font-mono text-[11px] font-medium text-accent">
            {labels[active]}
          </span>
          {datasets.map((dataset, index) => (
            <span
              key={`${dataset.label}-${index}`}
              class="inline-flex items-center gap-1.5 font-mono text-meta text-ink"
            >
              {multiSeries && (
                <span class="text-ink-muted">
                  {dataset.label || `#${index + 1}`}:
                </span>
              )}
              {valueLabel(dataset, dataset.values[active] ?? 0)}
            </span>
          ))}
          {caption && (
            <span class="font-sans text-note text-ink-dim">{caption}</span>
          )}
          {contextEnabled && inspected && onPointContext && (
            <ContextToggleButton
              compact
              class="ml-auto"
              label={`${labels[inspected.labelIndex]} · ${
                datasets[inspected.seriesIndex]?.label ||
                `#${inspected.seriesIndex + 1}`
              }`}
              pinned={Boolean(
                isPointSelected?.(inspected.labelIndex, inspected.seriesIndex),
              )}
              onToggle={() =>
                onPointContext(inspected.labelIndex, inspected.seriesIndex)}
            />
          )}
        </div>
      )}
    </div>
  );
}
