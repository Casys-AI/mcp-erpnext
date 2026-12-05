import { assert, assertEquals, assertThrows } from "@std/assert";
import { HTTP_AUTH_REQUIRED, isHttpStartupError } from "./errors.ts";
import {
  ALLOW_UNAUTHENTICATED_ENV,
  decideHttpStartup,
  isLoopbackBinding,
} from "./startup-policy.ts";

Deno.test("loopback without auth is allowed, with the no-auth warning", () => {
  for (const hostname of ["127.0.0.1", "::1", "localhost"]) {
    const decision = decideHttpStartup({ hostname, authConfigured: false });
    assertEquals(decision.warnings.length, 1);
    assert(decision.warnings[0].includes("No auth configured"));
  }
});

Deno.test("0.0.0.0 without auth is refused with HTTP_AUTH_REQUIRED", () => {
  for (const hostname of ["0.0.0.0", "::", "192.168.1.10", "mcp.internal"]) {
    const error = assertThrows(() =>
      decideHttpStartup({ hostname, authConfigured: false })
    );
    assert(isHttpStartupError(error), hostname);
    assertEquals(error.code, HTTP_AUTH_REQUIRED);
    assertEquals(error.retryable, false);
    assertEquals(error.context.hostname, hostname);
    assertEquals(error.context.optIn, ALLOW_UNAUTHENTICATED_ENV);
    assert(error.recovery.includes(ALLOW_UNAUTHENTICATED_ENV));
    assert(error.recovery.includes("MCP_AUTH_TOKEN"));
  }
});

Deno.test("the explicit opt-in allows an unauthenticated network bind, loudly", () => {
  const decision = decideHttpStartup({
    hostname: "0.0.0.0",
    authConfigured: false,
    allowUnauthenticatedEnv: "true",
  });
  assertEquals(decision.warnings.length, 3);
  assert(decision.warnings.some((w) => w.includes("WITHOUT authentication")));
  assert(decision.warnings.some((w) => w.includes("exposes the HTTP server")));
});

Deno.test("only the exact value true opts in", () => {
  for (const value of ["1", "yes", "TRUE", "false", "", undefined]) {
    assertThrows(
      () =>
        decideHttpStartup({
          hostname: "0.0.0.0",
          authConfigured: false,
          allowUnauthenticatedEnv: value,
        }),
      Error,
      HTTP_AUTH_REQUIRED,
    );
  }
  // Surrounding whitespace (env_file quirks) is tolerated.
  decideHttpStartup({
    hostname: "0.0.0.0",
    authConfigured: false,
    allowUnauthenticatedEnv: " true ",
  });
});

Deno.test("a network bind with auth configured starts, with the exposure warning only", () => {
  const decision = decideHttpStartup({
    hostname: "0.0.0.0",
    authConfigured: true,
  });
  assertEquals(decision.warnings.length, 1);
  assert(decision.warnings[0].includes("exposes the HTTP server"));
});

Deno.test("loopback with auth has no warning", () => {
  assertEquals(
    decideHttpStartup({ hostname: "127.0.0.1", authConfigured: true })
      .warnings,
    [],
  );
});

Deno.test("isLoopbackBinding", () => {
  assert(isLoopbackBinding("LOCALHOST"));
  assert(isLoopbackBinding("[::1]"));
  assert(!isLoopbackBinding("0.0.0.0"));
  assert(!isLoopbackBinding("127.0.0.2"));
});
