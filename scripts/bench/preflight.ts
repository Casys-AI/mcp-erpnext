/** Checks made before anything is started, so a failure names its recovery. */
import { BenchError } from "./errors.ts";
import { UI_VIEWERS } from "../../src/ui/viewers.ts";

/** Every viewer HTML the server serves, plus the Code Mode shell. */
export const BUILT_VIEWERS = [...UI_VIEWERS, "code-mode"] as const;

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

export async function assertViewersBuilt(root: string): Promise<void> {
  const missing: string[] = [];
  for (const name of BUILT_VIEWERS) {
    if (!await exists(`${root}/src/ui/dist/${name}/index.html`)) {
      missing.push(name);
    }
  }
  if (missing.length > 0) {
    throw new BenchError(
      "BENCH_VIEWERS_NOT_BUILT",
      "The viewers are not built; the server would announce none of them",
      {
        context: { missing, expectedAt: "src/ui/dist/<name>/index.html" },
        recovery: "run `deno task ui:build` (after `cd src/ui && npm ci` if " +
          "src/ui/node_modules is missing), then start the bench again",
      },
    );
  }
}

export async function assertUiDependencies(root: string): Promise<void> {
  if (!await exists(`${root}/src/ui/node_modules/esbuild/package.json`)) {
    throw new BenchError(
      "BENCH_UI_DEPS_MISSING",
      "src/ui/node_modules is missing; the host page cannot be bundled",
      {
        context: { expectedAt: "src/ui/node_modules/esbuild" },
        recovery: "run `cd src/ui && npm ci`, then start the bench again",
      },
    );
  }
}

const SOURCE_EXTENSIONS = /\.(tsx?|css|html|mjs|json)$/;
const TEST_FILES = /(_test|\.test)\.tsx?$/;
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  ".build-meta",
  "dev-host",
]);

async function newestSource(
  directory: string,
  newest: { path: string; mtime: number },
): Promise<void> {
  for await (const entry of Deno.readDir(directory)) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) {
        await newestSource(path, newest);
      }
    } else if (
      entry.isFile && SOURCE_EXTENSIONS.test(entry.name) &&
      !TEST_FILES.test(entry.name)
    ) {
      const mtime = (await Deno.stat(path)).mtime?.getTime() ?? 0;
      if (mtime > newest.mtime) {
        newest.path = path;
        newest.mtime = mtime;
      }
    }
  }
}

/** A warning (not an error) when a viewer source is newer than the built HTML. */
export async function viewersStaleWarning(
  root: string,
): Promise<Record<string, unknown> | null> {
  let oldestBuild = Infinity;
  for (const name of BUILT_VIEWERS) {
    const stat = await Deno.stat(`${root}/src/ui/dist/${name}/index.html`);
    oldestBuild = Math.min(oldestBuild, stat.mtime?.getTime() ?? 0);
  }
  const newest = { path: "", mtime: 0 };
  await newestSource(`${root}/src/ui`, newest);
  if (newest.mtime <= oldestBuild) return null;
  return {
    code: "VIEWERS_STALE",
    message: "A viewer source is newer than the built viewers",
    context: {
      newerSource: newest.path.slice(root.length + 1),
      sourceModifiedAt: new Date(newest.mtime).toISOString(),
      builtAt: new Date(oldestBuild).toISOString(),
    },
    recovery: "run `deno task ui:build` and restart the bench to test the " +
      "current sources",
  };
}
