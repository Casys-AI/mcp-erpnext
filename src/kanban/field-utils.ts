/**
 * Shared field utilities for kanban card enrichment.
 * Parse Frappe-specific field formats into display-ready values.
 */

/** Extract the first assignee email from Frappe's `_assign` JSON field. */
export function parseFirstAssignee(assign: unknown): string | undefined {
  if (typeof assign !== "string" || assign.length === 0) return undefined;
  try {
    const parsed = JSON.parse(assign) as unknown;
    if (
      Array.isArray(parsed) && parsed.length > 0 &&
      typeof parsed[0] === "string"
    ) {
      return parsed[0];
    }
  } catch {
    // Not valid JSON — ignore
  }
  return undefined;
}

/** Strip HTML tags and &nbsp; entities, then truncate to `maxLen` with trailing ellipsis if needed. */
export function truncateDescription(
  desc: unknown,
  maxLen = 80,
): string | undefined {
  if (typeof desc !== "string" || desc.length === 0) return undefined;
  const plain = desc.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
  if (plain.length === 0) return undefined;
  if (plain.length <= maxLen) return plain;
  return plain.slice(0, maxLen).trimEnd() + "\u2026";
}

/** Check whether a date string (YYYY-MM-DD) is strictly before today. Today's date is NOT considered overdue. Uses string comparison to avoid timezone issues. */
export function isDateOverdue(dateStr: unknown): boolean {
  if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    return false;
  }
  const todayStr = new Date().toISOString().slice(0, 10);
  return dateStr.slice(0, 10) < todayStr;
}

/** Normalize a date or datetime string to `YYYY-MM-DD` when valid. */
export function normalizeIsoDate(dateStr: unknown): string | undefined {
  if (typeof dateStr !== "string") return undefined;
  const trimmed = dateStr.trim();
  if (trimmed.length === 0) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[\sT])/.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() === year &&
      check.getUTCMonth() === month - 1 &&
      check.getUTCDate() === day
    ) {
      return `${match[1]}-${match[2]}-${match[3]}`;
    }
    return undefined;
  }
  const date = new Date(trimmed);
  if (isNaN(date.getTime())) return undefined;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Format a date string for display (e.g. "Mar 20") without UTC day-shift. */
export function formatShortDate(dateStr: unknown): string | undefined {
  if (typeof dateStr !== "string" || dateStr.length === 0) return undefined;
  const iso = normalizeIsoDate(dateStr);
  if (iso) {
    const [year, month, day] = iso.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(
      "en-US",
      { month: "short", day: "numeric", timeZone: "UTC" },
    );
  }
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return undefined;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Build a date metric keeping `value` for backwards compatibility and `isoDate` for UI localization. */
export function buildDateMetric(
  label: string,
  dateStr: unknown,
): { label: string; value: string; isoDate?: string } | undefined {
  const value = formatShortDate(dateStr);
  if (!value) return undefined;
  const isoDate = normalizeIsoDate(dateStr);
  return isoDate ? { label, value, isoDate } : { label, value };
}

/** Map an ERPNext priority string to a badge tone. */
export function priorityTone(
  priority: string,
): "neutral" | "warning" | "error" {
  if (priority === "Urgent") return "error";
  if (priority === "High") return "warning";
  return "neutral";
}
