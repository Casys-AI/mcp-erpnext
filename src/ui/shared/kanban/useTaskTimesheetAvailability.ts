import { useCallback, useEffect, useState } from "preact/hooks";
import type { ToolHost } from "../jumps";
import { usePolledRead } from "../usePolledRead";
import {
  canCheckTaskTimesheets,
  loadTaskTimesheetAvailability,
  startTaskTimesheetAvailabilityCheck,
  type TaskTimesheetAvailability,
} from "./task-timesheet-availability";

interface TaskTimesheetAvailabilityOptions {
  host: ToolHost;
  taskId: string | null;
  serverTools: unknown;
  availableTools: readonly string[] | undefined;
  disabled?: boolean;
  revalidationKey?: unknown;
}

interface AvailabilityRead {
  taskId: string | null;
  revalidationKey: unknown;
  retry: number;
  availability: TaskTimesheetAvailability;
}

export function useTaskTimesheetAvailability({
  host,
  taskId,
  serverTools,
  availableTools,
  disabled = false,
  revalidationKey,
}: TaskTimesheetAvailabilityOptions): {
  availability: TaskTimesheetAvailability;
  recheck: () => void;
} {
  const [retry, setRetry] = useState(0);
  const [read, setRead] = useState<AvailabilityRead>({
    taskId: null,
    revalidationKey: undefined,
    retry: 0,
    availability: { status: "unavailable" },
  });
  const enabled = !disabled &&
    canCheckTaskTimesheets(taskId, serverTools, availableTools);

  useEffect(() => {
    if (!enabled || !taskId) {
      setRead({
        taskId,
        revalidationKey,
        retry,
        availability: { status: "unavailable" },
      });
      return;
    }
    const check = startTaskTimesheetAvailabilityCheck(
      host,
      taskId,
      (availability) =>
        setRead({ taskId, revalidationKey, retry, availability }),
    );
    return check.cancel;
  }, [host, taskId, enabled, revalidationKey, retry]);

  // Once known, the answer is read again without a word: the screen goes from
  // "loading" to a result only the first time. A read that fails keeps it.
  usePolledRead<TaskTimesheetAvailability>({
    key: `${taskId}|${retry}`,
    enabled,
    read: taskId && read.taskId === taskId && read.retry === retry &&
        Object.is(read.revalidationKey, revalidationKey) &&
        (read.availability.status === "present" ||
          read.availability.status === "empty")
      ? async () => {
        const availability = await loadTaskTimesheetAvailability(host, taskId);
        if (
          availability.status !== "present" && availability.status !== "empty"
        ) throw new Error("timesheet poll gave no answer");
        return availability;
      }
      : undefined,
    onResult: (availability) =>
      setRead((current) =>
        current.taskId === taskId && current.retry === retry &&
          Object.is(current.revalidationKey, revalidationKey) &&
          JSON.stringify(current.availability) === JSON.stringify(availability)
          ? current
          : { ...current, availability }
      ),
  });

  const recheck = useCallback(() => setRetry((value) => value + 1), []);
  // A newly opened task must not display the preceding task's empty state.
  const availability: TaskTimesheetAvailability = !enabled
    ? { status: "unavailable" }
    : read.taskId !== taskId ||
        !Object.is(read.revalidationKey, revalidationKey) ||
        read.retry !== retry ||
        read.availability.status === "unavailable"
    ? { status: "loading" }
    : read.availability;
  return { availability, recheck };
}
