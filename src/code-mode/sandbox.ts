/**
 * Runs one ERP program in the Code Mode sandbox of `@mcpview/compose`: QuickJS
 * in a worker, with the framework's limits, lazy calls and coded errors.
 *
 * This module declares what an ERP program sees (`erp`) and maps its four
 * operations onto the ERP host. It holds no engine code: isolation, time and
 * memory limits, and the errors of the sandbox itself are the framework's.
 *
 * @module lib/erpnext/code-mode/sandbox
 */

import {
  CodeModeError as SandboxError,
  runSandboxProgram,
  SandboxHostError,
  type SandboxInvoke,
  SandboxResultReference,
  type SandboxSurface,
  type SandboxUnsentCall,
} from "@mcpview/compose/code-mode/sandbox";
import { bounded, codeModeMessage, wasNotSent } from "./errors.ts";
import { parseToolInputError, renderErrorText } from "../tools/errors.ts";

/** ERP calls (`erp.call`, `erp.callWithInput`) one program may make. */
const MAX_CALLS = 12;
/** `erp.panel` and `erp.sync` calls one program may make: far above any real board. */
const MAX_BOARD_CALLS = 256;
/** Routes `erp.sync` can declare: every ordered pair of the results a program can read. */
const MAX_ROUTES = MAX_CALLS * (MAX_CALLS - 1);
const MAX_TITLE = 120;
/** JSON text of one value crossing into or out of the program, in UTF-16 code units. */
const MAX_JSON = 1024 * 1024;
const LIMITS = {
  cpuMs: 1_500,
  wallMs: 60_000,
  memoryBytes: 16 * 1024 * 1024,
  stackBytes: 256 * 1024,
  valueLength: MAX_JSON,
} as const;

/**
 * The worker module of this server. The source and the JSR package ship it as
 * `.ts` beside this module; the npm bundle ships it as `.mjs` beside itself.
 */
const WORKER = new URL(
  import.meta.url.endsWith(".ts")
    ? "./sandbox-worker.ts"
    : "./sandbox-worker.mjs",
  import.meta.url,
);

/** A trusted host suspension: it ends the program at once, past its catch handlers. */
export class SuspendCodeMode extends Error {}

/**
 * The program or its views failed after an approved write reached ERPNext.
 * `cause` is the original failure: a caller that keeps a journal of the
 * approved writes rebuilds the message from it, so every write is reported.
 */
export class ProgramFailedAfterWrite extends SuspendCodeMode {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
  }
}

export interface SelectedErpResult<T> {
  readonly native: T;
  readonly name: string;
  readonly title: string;
}
export interface SelectedErpSync<T> {
  /** The very object of `panels` the route starts from. */
  readonly from: SelectedErpResult<T>;
  readonly event: string;
  readonly to: SelectedErpResult<T>;
  readonly action: string;
}
type ProgramResult<T> =
  | { native: T }
  | { value: unknown }
  | {
    panels: SelectedErpResult<T>[];
    sync: SelectedErpSync<T>[];
    value: unknown;
  };

/** What an ERP program receives: `erp.catalog`, `erp.params` and four operations. */
function erpSurface(
  catalog: readonly unknown[],
  params: Record<string, unknown>,
): SandboxSurface {
  return {
    namespace: "erp",
    constants: { catalog, params },
    operations: {
      call: { budget: "ERP" },
      // A program does not wait for these two: they take effect where they are
      // written, and designate the very result an earlier call returned.
      panel: {
        budget: "board",
        start: "on-call",
        resultArguments: "reference",
      },
      sync: { budget: "board", start: "on-call", resultArguments: "reference" },
      callWithInput: { budget: "ERP" },
    },
    // Named for the text of the framework's limit error: "at most 12 ERP calls".
    budgets: { ERP: MAX_CALLS, board: MAX_BOARD_CALLS },
    // Returning the very result of a call selects its native receipt.
    returnedResult: "reference",
  };
}

/**
 * `member` is the member of `erp` that was misused; `operation` the ERP
 * operation it named, when it named one.
 */
function argumentInvalid(
  member: string,
  detail: string,
  recovery: string,
  operation?: string,
): SandboxError {
  return new SandboxError("ARGUMENT_INVALID", detail, recovery, {
    context: { member, ...(operation !== undefined && { operation }) },
  });
}

function panelInvalid(detail: string): SandboxError {
  return new SandboxError(
    "PANEL_INVALID",
    detail,
    "Pass the result of an awaited erp.call, then an optional title of 1 to 120 characters",
  );
}

function syncInvalid(detail: string): SandboxError {
  return new SandboxError(
    "SYNC_INVALID",
    detail,
    "Select both results with erp.panel first, then call erp.sync({from, event, to, action})",
  );
}

/**
 * An ERP failure as the program reads it. A failure that carries a code keeps
 * it, with its `[operation] CODE: …. Recovery: …` text as the message, so a
 * catch handler reads `error.code` and `error.recovery`. Any other failure is
 * the framework's `OPERATION_FAILED`, with its text on one line, bounded; so
 * is one whose code the sandbox keeps for its own errors, its code then
 * opening the detail. The recovery depends on what failed. A write that may
 * have reached ERPNext is never to be tried again blindly. Anything else (a
 * read, a write that sent no request) keeps the tool's own recovery when it
 * gave one.
 */
function hostError(
  cause: unknown,
  operation: string,
  mayHaveApplied: boolean,
): Error {
  const text = renderErrorText(cause, operation);
  const coded = parseToolInputError(text);
  if (coded) {
    try {
      return new SandboxHostError(coded.code, text, coded.recovery, { cause });
    } catch {
      // A code the sandbox keeps for its own errors: reported as a plain failure.
    }
  }
  return new SandboxError(
    "OPERATION_FAILED",
    bounded(coded ? `${coded.code}: ${coded.message}` : text),
    mayHaveApplied
      ? "Read the record in ERPNext before trying again: this change may have been applied"
      : coded?.recovery ?? "Check the arguments, then retry once",
    { context: { operation } },
  );
}

/** True for a JSON object within the limit a value may have in a program. */
function isJsonObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return false;
  }
  return text !== undefined && text.length <= MAX_JSON;
}

/**
 * Run one ERP program. Only detached JSON crosses into the program. The host
 * keeps the native receipt of each call, so returning or selecting the very
 * result of a call designates that receipt, and a computed object never does.
 *
 * Failures of the sandbox itself are the framework's `CodeModeError`s
 * (`GUEST_ERROR`, `TIME_LIMIT`, `OPERATION_LIMIT`, `UNAWAITED_OPERATION`…). An
 * ERP error the program lets out leaves as an `Error` whose message is its
 * coded text. A `SuspendCodeMode` thrown by `call` ends the program and leaves
 * unchanged.
 */
export async function runCodeProgram<T extends { readonly data: unknown }>(
  code: unknown,
  catalog: readonly unknown[],
  call: (name: string, args: Record<string, unknown>) => Promise<T>,
  mutations: ReadonlySet<string> = new Set(),
  input?: Record<string, unknown>,
  params: Record<string, unknown> = {},
): Promise<ProgramResult<T>> {
  if (!isJsonObject(params)) {
    throw new SandboxError(
      "PARAMS_INVALID",
      `params must be a JSON object within ${MAX_JSON} characters`,
      "Pass a smaller plain object",
      { context: { limit: MAX_JSON } },
    );
  }
  /** The native receipt of each call that returned, by the sandbox's call number. */
  const receipts = new Map<number, { native: T; name: string }>();
  /** Selected results by their call, in the order they were first selected. */
  const panels = new Map<number, SelectedErpResult<T>>();
  /** Routes between two selected results, each named by its call. */
  const routes: Array<
    { from: number; event: string; to: number; action: string }
  > = [];
  /** Aborted with a `SuspendCodeMode`: the run then rejects with that very object. */
  const suspension = new AbortController();
  const suspend = (reason: SuspendCodeMode): Promise<never> => {
    suspension.abort(reason);
    // The run is over: nothing is handed back to the program.
    return new Promise<never>(() => {});
  };
  const isWrite = (operation: string, args: readonly unknown[]): boolean =>
    (operation === "call" || operation === "callWithInput") &&
    typeof args[0] === "string" && mutations.has(args[0]);

  async function erpCall(
    operation: string,
    args: unknown[],
    id: number,
  ): Promise<unknown> {
    const [name, given] = args;
    if (typeof name !== "string") {
      throw argumentInvalid(
        operation,
        `erp.${operation} needs the name of an operation`,
        "Pass a name listed in erp.catalog",
      );
    }
    let inputs: Record<string, unknown>;
    if (operation === "callWithInput") {
      if (!input) {
        throw argumentInvalid(
          operation,
          "erp.callWithInput needs an input object in the execute arguments",
          "Supply input in the execute arguments, or use erp.call(name, args)",
          name,
        );
      }
      // External inputs such as attachments never enter the program; each call
      // gets its own copy, so a host that changes its arguments affects no other.
      inputs = structuredClone(input);
    } else {
      if (typeof given !== "object" || given === null || Array.isArray(given)) {
        throw argumentInvalid(
          operation,
          `erp.call("${bounded(name)}", args) needs an argument object`,
          "Pass the operation name, then one JSON object",
          name,
        );
      }
      inputs = given as Record<string, unknown>;
    }
    let receipt: T;
    try {
      receipt = await call(name, inputs);
    } catch (cause) {
      if (cause instanceof SuspendCodeMode) return await suspend(cause);
      // A failure marked as never sent changed nothing, whatever the operation.
      throw hostError(cause, name, mutations.has(name) && !wasNotSent(cause));
    }
    if (typeof receipt !== "object" || receipt === null) {
      // The host answered with something that is no receipt. For a read that
      // is a failed operation. A write is already in ERPNext: a failure the
      // program could catch would let it repeat the write, so the program
      // ends instead. A runner that keeps a journal of the approved writes
      // rebuilds the message from the cause, so every write is named.
      if (!mutations.has(name)) {
        throw hostError(
          new Error(`${name} returned no result`),
          name,
          false,
        );
      }
      return await suspend(
        new ProgramFailedAfterWrite(
          codeModeMessage(
            "WRITE_APPLIED_THEN_FAILED",
            `ERPNext completed ${name}, but its result could not be passed to the program`,
            "Check the record in ERPNext before retrying, and do not repeat this write",
          ),
          new Error(`the result of ${name} could not be passed to the program`),
        ),
      );
    }
    receipts.set(id, { native: receipt, name });
    // Whether the data fits the program is the sandbox's rule, the same for
    // every call. For a write, declared irreversible below, a result that
    // cannot be handed over ends the program.
    return receipt.data;
  }

  /** The receipt a reference designates: a result of this run, and nothing else. */
  const receiptOf = (value: unknown) =>
    value instanceof SandboxResultReference
      ? receipts.get(value.call)
      : undefined;

  function selectPanel(args: unknown[]): void {
    const [target, title] = args;
    if (args.length < 1 || args.length > 2) {
      throw panelInvalid("Use erp.panel(originalResult, optionalTitle)");
    }
    const receipt = receiptOf(target);
    if (!receipt) {
      throw panelInvalid("Select an original result from this ERP execution");
    }
    // Only an omitted title is the default: one that is given must be text
    // (an undefined one crosses as null, and is refused like null).
    const titled = args.length === 2;
    if (titled && typeof title !== "string") {
      throw panelInvalid("Supply a text panel title");
    }
    const label = titled ? title as string : receipt.name;
    if (!label.trim() || label.length > MAX_TITLE) {
      throw panelInvalid("Supply a panel title of 1 to 120 characters");
    }
    // Selecting a result again renames its panel and keeps its place.
    panels.set((target as SandboxResultReference).call, {
      ...receipt,
      title: label,
    });
  }

  function linkPanels(args: unknown[]): void {
    const [options] = args;
    const fields = ["from", "event", "to", "action"];
    if (
      args.length !== 1 || typeof options !== "object" || options === null ||
      Array.isArray(options) || options instanceof SandboxResultReference ||
      Object.keys(options).length !== fields.length ||
      !fields.every((field) => Object.hasOwn(options, field))
    ) {
      throw syncInvalid("Use erp.sync({from, event, to, action})");
    }
    const { from: source, event, to: target, action } = options as Record<
      string,
      unknown
    >;
    const from = source instanceof SandboxResultReference
      ? source.call
      : undefined;
    const to = target instanceof SandboxResultReference
      ? target.call
      : undefined;
    const origin = from === undefined ? undefined : panels.get(from);
    const destination = to === undefined ? undefined : panels.get(to);
    if (
      from === undefined || to === undefined || !origin || !destination ||
      origin.native === destination.native
    ) {
      throw syncInvalid(
        "Select two distinct original results with erp.panel before calling erp.sync",
      );
    }
    if (typeof event !== "string" || typeof action !== "string") {
      throw syncInvalid("Supply an event and action as strings");
    }
    if (
      !event || !action || event.length > MAX_TITLE || action.length > MAX_TITLE
    ) {
      throw syncInvalid("Supply event and action names of 1 to 120 characters");
    }
    if (
      routes.some((route) =>
        route.from === from && route.event === event && route.to === to &&
        route.action === action
      )
    ) return;
    if (routes.length >= MAX_ROUTES) {
      throw syncInvalid("Too many ERP synchronization routes");
    }
    routes.push({ from, event, to, action });
  }

  const invoke: SandboxInvoke = async (
    operation,
    args,
    _signal,
    _stopped,
    id,
  ) => {
    if (operation === "panel") {
      selectPanel(args);
      return null;
    }
    if (operation === "sync") {
      linkPanels(args);
      return null;
    }
    return await erpCall(operation, args, id);
  };

  /**
   * What a program that finished owes for the calls it did not wait for. None
   * of them ran. A read that was not sent changes nothing, so the program's
   * result stands. A write that was not sent would let the agent report a
   * change that never reached ERPNext, so the run fails and names it.
   */
  function onUnsentCalls(calls: readonly SandboxUnsentCall[]): void {
    const writes = calls.filter(({ operation, args }) =>
      isWrite(operation, args)
    )
      .map(({ args }) => args[0] as string);
    if (!writes.length) return;
    throw new SandboxError(
      "UNAWAITED_OPERATION",
      `The program finished before awaiting ${
        writes.join(", ")
      }. These changes were not sent to ERPNext`,
      "Put await before each erp.call that changes ERPNext, then run the program again",
      { context: { count: writes.length, notSent: writes } },
    );
  }

  let value = await runSandboxProgram(
    code as string,
    erpSurface(catalog, params),
    invoke,
    suspension.signal,
    {
      limits: LIMITS,
      // An approved write cannot be undone: it is awaited to its end, and a
      // result the program cannot be given ends the run, instead of handing
      // it an error it could answer by writing again.
      irreversible: isWrite,
      onUnsentCalls,
      worker: WORKER,
    },
  );

  const returned = receiptOf(value);
  if (returned && !panels.size) return { native: returned.native };
  if (returned) value = JSON.parse(JSON.stringify(returned.native.data));
  if (panels.size) {
    // A route names its panels as they are now: one renamed after the route
    // was declared carries its new title there too.
    const sync = routes.map(({ from, event, to, action }) => ({
      from: panels.get(from)!,
      event,
      to: panels.get(to)!,
      action,
    }));
    return { panels: [...panels.values()], sync, value: value ?? null };
  }
  if (value === undefined) {
    throw new SandboxError(
      "RESULT_INVALID",
      "The program returned nothing",
      "End the program with return and a JSON value",
    );
  }
  return { value };
}
