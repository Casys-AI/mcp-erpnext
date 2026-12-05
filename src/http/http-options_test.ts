import { assertEquals, assertInstanceOf } from "@std/assert";
import { HttpGuardConfigError } from "@mcpview/server";
import { HTTP_CONFIG_INVALID, isHttpStartupError } from "./errors.ts";
import {
  ALLOWED_HOSTS_ENV,
  ALLOWED_ORIGINS_ENV,
  parseEnvList,
  readHttpAllowlists,
  toHttpStartupError,
} from "./http-options.ts";

Deno.test("parseEnvList: unset, empty and blank lists fall back to framework defaults", () => {
  assertEquals(parseEnvList(undefined), undefined);
  assertEquals(parseEnvList(""), undefined);
  assertEquals(parseEnvList(" , ,"), undefined);
});

Deno.test("parseEnvList: trims entries and drops empty ones", () => {
  assertEquals(
    parseEnvList(" https://app.example.com ,, http://localhost:5173 "),
    ["https://app.example.com", "http://localhost:5173"],
  );
});

Deno.test("readHttpAllowlists: only the variables that are set appear", () => {
  const vars: Record<string, string> = {
    [ALLOWED_ORIGINS_ENV]: "https://app.example.com",
  };
  assertEquals(readHttpAllowlists((name) => vars[name]), {
    allowedOrigins: ["https://app.example.com"],
  });
  vars[ALLOWED_HOSTS_ENV] = "erpnext-mcp,mcp.example.com:8443";
  assertEquals(readHttpAllowlists((name) => vars[name]), {
    allowedHosts: ["erpnext-mcp", "mcp.example.com:8443"],
    allowedOrigins: ["https://app.example.com"],
  });
  assertEquals(readHttpAllowlists(() => undefined), {});
});

Deno.test("toHttpStartupError: keeps the framework code, context and recovery", () => {
  const err = toHttpStartupError(
    new HttpGuardConfigError(
      "INVALID_ALLOWED_HOST",
      'allowedHosts entry "*" is not a host name',
      { entry: "*" },
      "list exact host names",
    ),
  );
  assertInstanceOf(err, Error);
  assertEquals(isHttpStartupError(err), true);
  assertEquals(err.code, HTTP_CONFIG_INVALID);
  assertEquals(err.context.reason, "INVALID_ALLOWED_HOST");
  assertEquals(err.context.entry, "*");
  assertEquals(err.recovery, "list exact host names");
});
