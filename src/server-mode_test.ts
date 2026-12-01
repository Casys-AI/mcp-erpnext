import { assertEquals, assertThrows } from "@std/assert";
import {
  DEFAULT_SERVER_MODE,
  isServerModeError,
  readServerMode,
  SERVER_MODE_ERROR_CODE,
  ServerModeError,
} from "./server-mode.ts";

const envOf = (map: Record<string, string | undefined>) => (key: string) =>
  map[key];

Deno.test("readServerMode defaults to standard when unset or blank", () => {
  assertEquals(readServerMode([], envOf({})), {
    mode: DEFAULT_SERVER_MODE,
    source: "default",
  });
  assertEquals(
    readServerMode([], envOf({ ERPNEXT_MODE: "   " })),
    { mode: "standard", source: "default" },
  );
});

Deno.test("readServerMode reads ERPNEXT_MODE from env", () => {
  assertEquals(
    readServerMode([], envOf({ ERPNEXT_MODE: "code-mode" })),
    { mode: "code-mode", source: "env" },
  );
  assertEquals(
    readServerMode([], envOf({ ERPNEXT_MODE: " standard " })),
    { mode: "standard", source: "env" },
  );
});

Deno.test("readServerMode lets CLI --mode override ERPNEXT_MODE", () => {
  assertEquals(
    readServerMode(["--mode=code-mode"], envOf({ ERPNEXT_MODE: "standard" })),
    { mode: "code-mode", source: "cli" },
  );
  assertEquals(
    readServerMode(["--mode=standard"], envOf({ ERPNEXT_MODE: "code-mode" })),
    { mode: "standard", source: "cli" },
  );
  // Even an invalid env var is overridden when CLI explicitly passes a valid mode.
  assertEquals(
    readServerMode(["--mode=standard"], envOf({ ERPNEXT_MODE: "bogus" })),
    { mode: "standard", source: "cli" },
  );
});

Deno.test("readServerMode rejects bare --mode without equals sign", () => {
  const err = assertThrows(
    () => readServerMode(["--mode", "code-mode"], envOf({})),
    ServerModeError,
  );
  assertEquals(isServerModeError(err), true);
  assertEquals(err.code, SERVER_MODE_ERROR_CODE);
  assertEquals(err.reason, "MALFORMED_FLAG");
  assertEquals(err.context.received, "--mode code-mode");
});

Deno.test("readServerMode rejects duplicate --mode flags", () => {
  const err = assertThrows(
    () => readServerMode(["--mode=standard", "--mode=code-mode"], envOf({})),
    ServerModeError,
  );
  assertEquals(err.reason, "DUPLICATE_FLAG");
});

Deno.test("readServerMode rejects empty --mode=", () => {
  const err = assertThrows(
    () => readServerMode(["--mode="], envOf({})),
    ServerModeError,
  );
  assertEquals(err.reason, "EMPTY_VALUE");
});

Deno.test("readServerMode rejects unknown mode in CLI or env", () => {
  const cliErr = assertThrows(
    () => readServerMode(["--mode=codemode"], envOf({})),
    ServerModeError,
  );
  assertEquals(cliErr.reason, "UNKNOWN_MODE");
  assertEquals(cliErr.context.source, "cli");
  assertEquals(cliErr.context.received, "codemode");

  const envErr = assertThrows(
    () => readServerMode([], envOf({ ERPNEXT_MODE: "beta" })),
    ServerModeError,
  );
  assertEquals(envErr.reason, "UNKNOWN_MODE");
  assertEquals(envErr.context.source, "env");
  assertEquals(envErr.context.received, "beta");
});
