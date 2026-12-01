/**
 * The extra read access the Code Mode sandbox needs when the server runs under
 * Deno's permission flags. A program runs in a worker that inherits the
 * server's permissions and loads the QuickJS engine's WebAssembly file by
 * path.
 *
 * - the engine file, `emscripten-module.wasm` of the npm package
 *   `@jitl/quickjs-wasmfile-release-sync`, which Deno installs in
 *   `<root>/node_modules/.deno/` (`nodeModulesDir: "auto"`): without it a
 *   program fails with `SANDBOX_UNAVAILABLE`;
 * - the folder of the `@mcpview/compose` worker module when the import map
 *   resolves it to a local checkout (the `links` entry of deno.json): the
 *   worker and its local imports are loaded from that one folder, and without the grant a program fails with `SANDBOX_FAILED`.
 *   A Compose loaded from JSR is imported from Deno's cache and needs nothing.
 *
 * The worker module of this repository, `src/code-mode/sandbox-worker.ts`, is
 * under `<root>/src`, which the server may already read.
 */
import { BenchError } from "./errors.ts";

const ENGINE_PACKAGE = "@jitl+quickjs-wasmfile-release-sync@";
const ENGINE_FILE =
  "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm";
const COMPOSE_WORKER = "@mcpview/compose/code-mode/sandbox-worker";

/** Where the import map puts the Compose worker module, as a URL. */
export type ResolveComposeWorker = () => string;

const resolveComposeWorker: ResolveComposeWorker = () =>
  import.meta.resolve(COMPOSE_WORKER);

/**
 * The folder that holds the Compose worker module and its local imports, or
 * null when Compose is not a local checkout. Nothing above it is granted.
 */
export function composeWorkerDir(workerUrl: string): string | null {
  const url = new URL(workerUrl);
  if (url.protocol !== "file:") return null;
  const path = decodeURIComponent(url.pathname);
  return path.slice(0, path.lastIndexOf("/"));
}

/**
 * The paths the server must be allowed to read, beyond its own sources, to run
 * a Code Mode program.
 */
export async function sandboxReadGrants(
  root: string,
  resolveWorker: ResolveComposeWorker = resolveComposeWorker,
): Promise<string[]> {
  const grants: string[] = [];
  const compose = composeWorkerDir(resolveWorker());
  if (compose !== null) grants.push(compose);

  const store = `${root}/node_modules/.deno`;
  const engines: string[] = [];
  try {
    for await (const entry of Deno.readDir(store)) {
      if (entry.isDirectory && entry.name.startsWith(ENGINE_PACKAGE)) {
        engines.push(`${store}/${entry.name}/${ENGINE_FILE}`);
      }
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  const present: string[] = [];
  for (const file of engines.sort()) {
    try {
      await Deno.stat(file);
      present.push(file);
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
  if (present.length === 0) {
    throw new BenchError(
      "BENCH_SANDBOX_NOT_FOUND",
      "The QuickJS engine file is not installed; programs could not run",
      {
        context: { searched: `${store}/${ENGINE_PACKAGE}*/${ENGINE_FILE}` },
        recovery: "run `deno cache server.ts` once from the repository root " +
          "to install the dependencies, then start the bench again",
      },
    );
  }
  return [...grants, ...present];
}
