import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  buildHttpGuardPolicy,
  checkHttpRequest,
  HTTP_HOST_REJECTED,
  HTTP_ORIGIN_REJECTED,
  type HttpGuardPolicy,
  normalizeHost,
  withBoundPort,
  withHttpGuard,
} from "./origin-guard.ts";
import { HTTP_CONFIG_INVALID, isHttpStartupError } from "./errors.ts";

const PORT = 7654;

function policy(
  overrides: Partial<Parameters<typeof buildHttpGuardPolicy>[0]> = {},
): HttpGuardPolicy {
  return buildHttpGuardPolicy({
    port: PORT,
    hostname: "127.0.0.1",
    authenticated: false,
    ...overrides,
  });
}

function req(
  headers: Record<string, string>,
  method = "POST",
): Request {
  // `Request` accepts a Host header in Deno; build it explicitly each time.
  return new Request("http://127.0.0.1:7654/mcp", { method, headers });
}

async function rejection(
  response: Response | null,
): Promise<
  { code: string; context: Record<string, string | null>; recovery: string }
> {
  assert(response !== null, "expected a rejection");
  assertEquals(response.status, 403);
  assertEquals(response.headers.get("content-type"), "application/json");
  const body = await response.json();
  return body.error;
}

Deno.test("Origin evil.example is rejected with HTTP_ORIGIN_REJECTED", async () => {
  const error = await rejection(checkHttpRequest(
    req({ host: "127.0.0.1:7654", origin: "https://evil.example" }),
    policy(),
  ));
  assertEquals(error.code, HTTP_ORIGIN_REJECTED);
  assertEquals(error.context.origin, "https://evil.example");
  assert(error.recovery.includes("MCP_HTTP_ALLOWED_ORIGINS"));
});

Deno.test('Origin "null" (sandboxed iframe, file:) is rejected', async () => {
  const error = await rejection(checkHttpRequest(
    req({ host: "127.0.0.1:7654", origin: "null" }),
    policy(),
  ));
  assertEquals(error.code, HTTP_ORIGIN_REJECTED);
});

Deno.test("an absent Origin is accepted (non-browser client)", () => {
  assertEquals(
    checkHttpRequest(req({ host: "127.0.0.1:7654" }), policy()),
    null,
  );
});

Deno.test("an empty Origin is rejected, not treated as absent", async () => {
  const error = await rejection(checkHttpRequest(
    req({ host: "127.0.0.1:7654", origin: "" }),
    policy(),
  ));
  assertEquals(error.code, HTTP_ORIGIN_REJECTED);
});

Deno.test("a rebinding Host (evil.example) is rejected with HTTP_HOST_REJECTED", async () => {
  const error = await rejection(checkHttpRequest(
    req({ host: "evil.example:7654" }),
    policy(),
  ));
  assertEquals(error.code, HTTP_HOST_REJECTED);
  assertEquals(error.context.host, "evil.example:7654");
  assert(error.recovery.includes("MCP_HTTP_ALLOWED_HOSTS"));
});

Deno.test("a missing Host is rejected, whatever placeholder authority the URL carries", async () => {
  // Node bridge shape: no Host header, reserved placeholder authority.
  const request = new Request("http://host.invalid/mcp", { method: "POST" });
  request.headers.delete("host");
  const error = await rejection(checkHttpRequest(request, policy()));
  assertEquals(error.code, HTTP_HOST_REJECTED);
  assertEquals(error.context.host, null);
});

Deno.test("Host is mandatory: an allowed URL authority does not stand in for a missing Host", async () => {
  // Deno synthesizes http://localhost:<port>/ when Host is missing (and exposes
  // the h2c :authority only there): neither may be accepted in place of Host.
  for (
    const url of [
      "http://127.0.0.1:7654/health",
      "http://localhost:7654/health",
      "http://[::1]:7654/health",
    ]
  ) {
    const request = new Request(url);
    request.headers.delete("host");
    const error = await rejection(checkHttpRequest(request, policy()));
    assertEquals(error.code, HTTP_HOST_REJECTED, url);
    assertEquals(error.context.host, null, url);
  }

  // The Host header is what counts, whatever the URL says.
  const mismatch = req({ host: "evil.example" });
  assertEquals(
    (await rejection(checkHttpRequest(mismatch, policy()))).code,
    HTTP_HOST_REJECTED,
  );
  const evilUrl = new Request("http://evil.example:7654/health", {
    headers: { host: "127.0.0.1:7654" },
  });
  assertEquals(checkHttpRequest(evilUrl, policy()), null);
});

Deno.test("withBoundPort adds the actual port for loopback and the bound host only", () => {
  const p = policy({
    port: 0,
    hostname: "mcp.internal",
    allowedHostsEnv: "extra.example",
  });
  assertEquals(
    checkHttpRequest(req({ host: "127.0.0.1:41234" }), p)?.status,
    403,
  );

  const bound = withBoundPort(p, 41234);
  for (
    const host of [
      "127.0.0.1:41234",
      "localhost:41234",
      "[::1]:41234",
      "mcp.internal:41234",
    ]
  ) {
    assertEquals(checkHttpRequest(req({ host }), bound), null, host);
  }
  // Operator-listed hosts do not inherit the bound port.
  for (const host of ["extra.example:41234"]) {
    assertEquals(checkHttpRequest(req({ host }), bound)?.status, 403, host);
  }
  assertEquals(
    checkHttpRequest(req({ host: "evil.example:41234" }), bound)?.status,
    403,
  );
  // Pure: the original policy is untouched.
  assertEquals(
    checkHttpRequest(req({ host: "127.0.0.1:41234" }), p)?.status,
    403,
  );
});

Deno.test("withHttpGuard reads a policy function on every request", async () => {
  let current = policy();
  const guarded = withHttpGuard(() => new Response("ok"), () => current);
  assertEquals((await guarded(req({ host: "127.0.0.1:9999" }))).status, 403);
  current = withBoundPort(current, 9999);
  assertEquals((await guarded(req({ host: "127.0.0.1:9999" }))).status, 200);
});

Deno.test("with auth configured, Host is not checked (any name, missing, malformed)", () => {
  const p = policy({ hostname: "0.0.0.0", authenticated: true });
  for (
    const headers of [
      { host: "mcp-erpnext:7654" } as Record<string, string>,
      { host: "erp-mcp.internal" },
      { host: "evil.example" },
      { host: "not a host" },
      {},
    ]
  ) {
    assertEquals(
      checkHttpRequest(req(headers), p),
      null,
      JSON.stringify(headers),
    );
  }
});

Deno.test("with auth configured, Origin is still checked", async () => {
  const p = policy({ hostname: "0.0.0.0", authenticated: true });
  const { code } = await rejection(
    checkHttpRequest(
      req({ host: "mcp-erpnext:7654", origin: "https://evil.example" }),
      p,
    ),
  );
  assertEquals(code, HTTP_ORIGIN_REJECTED);
});

Deno.test("loopback origins on any port are allowed when bound to loopback", () => {
  for (const hostname of ["127.0.0.1", "localhost", "::1"]) {
    const p = policy({ hostname });
    for (
      const origin of [
        "http://localhost:5173",
        "http://127.0.0.1:6274",
        "https://localhost",
        "http://[::1]:3000",
        "HTTP://LOCALHOST:5173",
      ]
    ) {
      assertEquals(
        checkHttpRequest(req({ host: "127.0.0.1:7654", origin }), p),
        null,
        `${hostname} ${origin}`,
      );
    }
  }
});

Deno.test("loopback look-alike origins are rejected", async () => {
  const p = policy();
  for (
    const origin of [
      "http://localhost.evil.example",
      "http://127.0.0.1.nip.io:7654",
      "http://evil.example#localhost",
      "http://localhost:5173/",
      "http://user@localhost:5173",
      "file://localhost",
      "null",
    ]
  ) {
    const { code } = await rejection(
      checkHttpRequest(req({ host: "127.0.0.1:7654", origin }), p),
    );
    assertEquals(code, HTTP_ORIGIN_REJECTED, origin);
  }
});

Deno.test("loopback origins are rejected when not bound to loopback", async () => {
  for (
    const p of [
      policy({ hostname: "0.0.0.0" }),
      policy({ hostname: "0.0.0.0", authenticated: true }),
    ]
  ) {
    const { code } = await rejection(
      checkHttpRequest(
        req({ host: "127.0.0.1:7654", origin: "http://localhost:5173" }),
        p,
      ),
    );
    assertEquals(code, HTTP_ORIGIN_REJECTED);
  }
});

Deno.test("a remapped published port is not allowed until configured", () => {
  const p = policy({ hostname: "0.0.0.0" });
  assertEquals(
    checkHttpRequest(req({ host: "localhost:8080" }), p)?.status,
    403,
  );
  const configured = policy({
    hostname: "0.0.0.0",
    allowedHostsEnv: "localhost:8080",
  });
  assertEquals(
    checkHttpRequest(req({ host: "localhost:8080" }), configured),
    null,
  );
});

Deno.test("Host is checked before Origin", async () => {
  const error = await rejection(checkHttpRequest(
    req({ host: "evil.example", origin: "https://evil.example" }),
    policy(),
  ));
  assertEquals(error.code, HTTP_HOST_REJECTED);
});

Deno.test("Host case, trailing dot and IPv6 brackets are normalized", () => {
  const p = policy();
  for (
    const host of [
      "LOCALHOST:7654",
      "localhost.:7654",
      "localhost.",
      "127.0.0.1",
      "[::1]:7654",
      "[::1]",
      "LocalHost",
    ]
  ) {
    assertEquals(checkHttpRequest(req({ host }), p), null, host);
  }
});

Deno.test("a different port is rejected", async () => {
  for (const host of ["localhost:9999", "127.0.0.1:80", "[::1]:1"]) {
    const error = await rejection(checkHttpRequest(req({ host }), policy()));
    assertEquals(error.code, HTTP_HOST_REJECTED, host);
  }
});

Deno.test("malformed Host values are rejected", () => {
  const p = policy();
  for (
    const host of [
      "localhost:",
      "localhost:99999",
      "localhost:7654:1",
      "http://localhost",
      "user@localhost",
      "localhost/evil",
      "::1",
      "*",
      "localhost..",
    ]
  ) {
    const response = checkHttpRequest(req({ host }), p);
    assertEquals(response?.status, 403, host);
  }
});

Deno.test("OPTIONS preflight from a non-allowed origin is rejected", async () => {
  const error = await rejection(checkHttpRequest(
    req({
      host: "127.0.0.1:7654",
      origin: "https://evil.example",
      "access-control-request-method": "POST",
    }, "OPTIONS"),
    policy(),
  ));
  assertEquals(error.code, HTTP_ORIGIN_REJECTED);
});

Deno.test("the guard applies to /health too", () => {
  const request = new Request("http://127.0.0.1:7654/health", {
    headers: { host: "evil.example" },
  });
  assertEquals(checkHttpRequest(request, policy())?.status, 403);
  const ok = new Request("http://127.0.0.1:7654/health", {
    headers: { host: "127.0.0.1:7654" },
  });
  assertEquals(checkHttpRequest(ok, policy()), null);
});

Deno.test("an allowed origin passes; others stay rejected", async () => {
  const p = policy({
    allowedOriginsEnv: "https://App.Example.com/, http://localhost:5173",
  });
  assertEquals([...p.allowedOrigins].sort(), [
    "http://localhost:5173",
    "https://app.example.com",
  ]);
  assertEquals(
    checkHttpRequest(
      req({ host: "127.0.0.1:7654", origin: "https://app.example.com" }),
      p,
    ),
    null,
  );
  assertEquals(
    checkHttpRequest(
      req({ host: "127.0.0.1:7654", origin: "HTTPS://APP.EXAMPLE.COM" }),
      p,
    ),
    null,
  );
  for (
    const origin of [
      "https://app.example.com:8443",
      "http://app.example.com",
      "https://app.example.com.evil.example",
      "https://app.example.com/",
    ]
  ) {
    const error = await rejection(checkHttpRequest(
      req({ host: "127.0.0.1:7654", origin }),
      p,
    ));
    assertEquals(error.code, HTTP_ORIGIN_REJECTED, origin);
  }
});

Deno.test("default ports are dropped when an origin is configured", () => {
  const p = policy({ allowedOriginsEnv: "https://app.example.com:443" });
  assertEquals([...p.allowedOrigins], ["https://app.example.com"]);
});

Deno.test("default policy: loopback hosts with and without port, no origins", () => {
  const p = policy();
  assertEquals(
    [...p.allowedHosts].sort(),
    [
      "127.0.0.1",
      "127.0.0.1:7654",
      "[::1]",
      "[::1]:7654",
      "localhost",
      "localhost:7654",
    ],
  );
  assertEquals(p.allowedOrigins.size, 0);
});

Deno.test("the bound hostname is allowed unless it is a wildcard address", () => {
  assert(
    policy({ hostname: "mcp.internal" }).allowedHosts.has("mcp.internal:7654"),
  );
  assert(policy({ hostname: "::1" }).allowedHosts.has("[::1]:7654"));
  for (const hostname of ["0.0.0.0", "::", "[::]", ""]) {
    assertEquals(policy({ hostname }).allowedHosts.size, 6, hostname);
  }
});

Deno.test("MCP_HTTP_ALLOWED_HOSTS entries extend the allowed hosts", () => {
  const p = policy({
    hostname: "0.0.0.0",
    allowedHostsEnv: ' mcp-erpnext:7654 , "MCP.Example.com." ,, ',
  });
  assert(p.allowedHosts.has("mcp-erpnext:7654"));
  assert(p.allowedHosts.has("mcp.example.com"));
  assertEquals(
    checkHttpRequest(req({ host: "mcp-erpnext:7654" }), p),
    null,
  );
  assertEquals(
    checkHttpRequest(req({ host: "mcp-erpnext:9999" }), p)?.status,
    403,
  );
});

Deno.test("invalid configuration fails with HTTP_CONFIG_INVALID", () => {
  const invalid: Array<Partial<Parameters<typeof buildHttpGuardPolicy>[0]>> = [
    { allowedOriginsEnv: "*" },
    { allowedOriginsEnv: "https://*.example.com" },
    { allowedOriginsEnv: "not a url" },
    { allowedOriginsEnv: "app.example.com" },
    { allowedOriginsEnv: "ftp://app.example.com" },
    { allowedOriginsEnv: "https://app.example.com/path" },
    { allowedOriginsEnv: "https://user:pw@app.example.com" },
    { allowedOriginsEnv: "https://ok.example, null" },
    { allowedHostsEnv: "*" },
    { allowedHostsEnv: "https://mcp.example.com" },
    { allowedHostsEnv: "mcp.example.com/path" },
    { allowedHostsEnv: "mcp.example.com:99999" },
    { hostname: "mcp.example.com:7654" },
    { hostname: "bad host" },
  ];
  for (const input of invalid) {
    const error = assertThrows(() => policy(input));
    assert(isHttpStartupError(error), JSON.stringify(input));
    assertEquals(error.code, HTTP_CONFIG_INVALID);
    assertEquals(error.retryable, false);
    assert(error.recovery.length > 0);
    assert(Object.keys(error.context).length > 0);
  }
});

Deno.test("invalid entry error names the variable and the entry", () => {
  const error = assertThrows(() => policy({ allowedOriginsEnv: "*" }));
  assert(isHttpStartupError(error));
  assertEquals(error.context.env, "MCP_HTTP_ALLOWED_ORIGINS");
  assertEquals(error.context.entry, "*");
});

Deno.test("normalizeHost", () => {
  assertEquals(normalizeHost("Example.COM.:8080"), "example.com:8080");
  assertEquals(normalizeHost("[::1]:80"), "[::1]:80");
  assertEquals(normalizeHost("a_b-c.d"), "a_b-c.d");
  assertEquals(normalizeHost(""), null);
  assertEquals(normalizeHost(" "), null);
  assertEquals(normalizeHost("-bad"), null);
});

Deno.test("withHttpGuard short-circuits rejected requests and forwards the others", async () => {
  let calls = 0;
  const guarded = withHttpGuard(() => {
    calls++;
    return new Response("ok");
  }, policy());

  const blocked = await guarded(
    req({ host: "127.0.0.1:7654", origin: "https://evil.example" }),
  );
  assertEquals(blocked.status, 403);
  assertEquals(calls, 0);

  const passed = await guarded(req({ host: "127.0.0.1:7654" }));
  assertEquals(await passed.text(), "ok");
  assertEquals(calls, 1);
});
