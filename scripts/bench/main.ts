/**
 * `deno task bench`: starts the live test bench and keeps it up until stopped.
 *
 * stdout carries exactly one JSON line: `{"status":"ready",...}` once
 * everything answers, or `{"status":"error","error":{code,message,context,
 * recovery}}` when it cannot start. Everything else goes to stderr or to the
 * log files under scripts/bench/.run/. Exit codes: 0 stopped on request, 1
 * could not start, 3 the server died after the bench was ready.
 */
import { Bench, type BenchOptions } from "./bench.ts";
import { BenchError, type BenchErrorBody, isBenchError } from "./errors.ts";
import { DEFAULT_SEED_DATE, parseSeedDate } from "./seed.ts";

const USAGE = [
  "--seed-date=YYYY-MM-DD|today  anchor of every seeded date (default " +
  `${DEFAULT_SEED_DATE})`,
  "--port=<n>                    port of the page and control API (default: free port)",
  "--erp-port=<n>                port of the fake ERP (default: free port)",
  "--cache                       keep the server's own read cache (default: off)",
];

export function parseArguments(args: string[]): BenchOptions {
  const options: BenchOptions = {
    seedDate: DEFAULT_SEED_DATE,
    seedDateSource: "default",
    port: 0,
    erpPort: 0,
    cache: false,
  };
  const bad = (message: string, context: Record<string, unknown>) =>
    new BenchError("BENCH_BAD_ARGUMENT", message, {
      context: { ...context, usage: USAGE },
      recovery: "fix the argument; no other option exists (the bench never " +
        "accepts an ERP URL or credentials)",
    });
  const port = (flag: string, value: string) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      throw bad(`${flag} must be a port between 1 and 65535`, {
        flag,
        received: value,
      });
    }
    return n;
  };
  for (const arg of args) {
    const [flag, value] = arg.split(/=(.*)/s, 2);
    if (flag === "--cache" && value === undefined) options.cache = true;
    else if (flag === "--seed-date" && value !== undefined) {
      if (value !== "today" && !parseSeedDate(value)) {
        throw bad("--seed-date must be a real YYYY-MM-DD date or `today`", {
          flag,
          received: value,
        });
      }
      options.seedDate = value;
      options.seedDateSource = value === "today" ? "today" : "flag";
    } else if (flag === "--port" && value !== undefined) {
      options.port = port(flag, value);
    } else if (flag === "--erp-port" && value !== undefined) {
      options.erpPort = port(flag, value);
    } else throw bad(`Unknown argument ${arg}`, { received: arg });
  }
  return options;
}

function fail(error: BenchErrorBody, exitCode: number): never {
  console.log(JSON.stringify({ status: "error", error }));
  console.error(`[bench] ${error.code}: ${error.message}`);
  Deno.exit(exitCode);
}

async function main() {
  let bench: Bench;
  try {
    bench = await Bench.start(parseArguments(Deno.args));
  } catch (error) {
    if (isBenchError(error)) fail(error.toJSON(), 1);
    throw error;
  }
  console.log(JSON.stringify(bench.readyInfo()));
  console.error(`[bench] ready: ${bench.pageUrl} (Ctrl-C or SIGTERM to stop)`);

  const stopped = new Promise<"signal">((resolve) => {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      try {
        Deno.addSignalListener(signal, () => resolve("signal"));
      } catch {
        // Not every platform has every signal.
      }
    }
  });
  const reason = await Promise.race([stopped, bench.failed]);
  await bench.stop();
  if (reason === "signal") Deno.exit(0);
  console.error(`[bench] ${reason.code}: ${reason.message}`);
  console.error(JSON.stringify({ status: "error", error: reason }));
  Deno.exit(3);
}

if (import.meta.main) await main();
