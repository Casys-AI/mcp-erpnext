import { assertEquals, assertThrows } from "@std/assert";
import { McpApp } from "@mcpview/server";
import { ErpNextToolsClient } from "../client.ts";
import { registerErpNextSnippets } from "../snippets.ts";
import {
  assertSafeRequestBaseUrl,
  resolveFrappeClientForRequest,
} from "./frappe-client.ts";

function withEnvVar(
  key: string,
  value: string | undefined,
  fn: () => void | Promise<void>,
): Promise<void> {
  const prev = Deno.env.get(key);
  if (value === undefined) Deno.env.delete(key);
  else Deno.env.set(key, value);
  return Promise.resolve(fn()).finally(() => {
    if (prev === undefined) Deno.env.delete(key);
    else Deno.env.set(key, prev);
  });
}

Deno.test("resolveFrappeClientForRequest stays disabled unless VIDIMUS_ALLOW_REQUEST_CREDENTIALS=true", async () => {
  await withEnvVar("VIDIMUS_ALLOW_REQUEST_CREDENTIALS", undefined, () => {
    const headers = new Headers({
      "X-Vidimus-Erpnext-Url": "https://erp-a.example.com",
      "X-Vidimus-Erpnext-Api-Key": "key_a",
      "X-Vidimus-Erpnext-Api-Secret": "sec_a",
    });
    assertEquals(resolveFrappeClientForRequest(headers), null);
  });
});

Deno.test("assertSafeRequestBaseUrl blocks SSRF and non-HTTPS targets", () => {
  assertEquals(
    assertSafeRequestBaseUrl("https://acme.frappe.cloud/"),
    "https://acme.frappe.cloud",
  );
  for (
    const bad of [
      "http://acme.frappe.cloud",
      "https://169.254.169.254/latest",
      "https://127.0.0.1:8000",
      "https://localhost:8000",
      "https://10.0.0.5",
      "https://192.168.1.10",
      "https://metadata.google.internal",
      "https://user:pass@acme.frappe.cloud",
    ]
  ) {
    assertThrows(() => assertSafeRequestBaseUrl(bad), TypeError);
  }
});

Deno.test("BYO-Key per-request headers isolate concurrent tenants through McpApp HTTP run_snippet without ERPNEXT_URL", async () => {
  const prevUrl = Deno.env.get("ERPNEXT_URL");
  const prevKey = Deno.env.get("ERPNEXT_API_KEY");
  const prevSec = Deno.env.get("ERPNEXT_API_SECRET");
  const origFetch = globalThis.fetch;

  const seenRequests: Array<{ url: string; auth: string | null }> = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    const auth = new Headers(init?.headers).get("Authorization");
    seenRequests.push({ url, auth });
    const tenantTag = url.startsWith("https://erp-a.example.com")
      ? "BOM-TENANT-A"
      : "BOM-TENANT-B";
    return Promise.resolve(
      new Response(
        JSON.stringify({
          data: [{ name: tenantTag, item: "FRAME-01", is_active: 1 }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
  }) as typeof fetch;

  try {
    Deno.env.delete("ERPNEXT_URL");
    Deno.env.delete("ERPNEXT_API_KEY");
    Deno.env.delete("ERPNEXT_API_SECRET");

    await withEnvVar("VIDIMUS_ALLOW_REQUEST_CREDENTIALS", "true", async () => {
      const app = new McpApp({ name: "mcp-erpnext-test", version: "1.0.0" });
      const toolsClient = new ErpNextToolsClient();
      const handlers = toolsClient.buildHandlersMap();
      app.registerTools(toolsClient.toMCPFormat(), handlers);
      registerErpNextSnippets(app, toolsClient, {
        handlers,
        registeredViewers: new Set(),
      });

      const fetchHandler = await app.getFetchHandler({
        allowedHosts: ["127.0.0.1"],
      });

      const callBomList = (extraHeaders: Record<string, string>) =>
        fetchHandler(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: {
              Host: "127.0.0.1",
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
              "MCP-Protocol-Version": "2026-07-28",
              "Mcp-Method": "tools/call",
              "Mcp-Name": "run_snippet",
              ...extraHeaders,
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: {
                name: "run_snippet",
                arguments: { name: "bom_list", input: { limit: 5 } },
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              },
            }),
          }),
        );

      // Tenant A and Tenant B run against the exact same McpApp instance
      const [resA, resB] = await Promise.all([
        callBomList({
          "X-Vidimus-Erpnext-Url": "https://erp-a.example.com",
          "X-Vidimus-Erpnext-Api-Key": "key_tenant_a",
          "X-Vidimus-Erpnext-Api-Secret": "sec_tenant_a",
        }),
        callBomList({
          "X-Vidimus-Erpnext-Url": "https://erp-b.example.com",
          "X-Vidimus-Erpnext-Api-Key": "key_tenant_b",
          "X-Vidimus-Erpnext-Api-Secret": "sec_tenant_b",
        }),
      ]);

      assertEquals(resA.status, 200);
      assertEquals(resB.status, 200);
      const bodyA = await resA.json() as {
        result: {
          isError?: boolean;
          structuredContent: { value: { data: Array<{ name: string }> } };
        };
      };
      const bodyB = await resB.json() as {
        result: {
          isError?: boolean;
          structuredContent: { value: { data: Array<{ name: string }> } };
        };
      };
      assertEquals(bodyA.result.isError, undefined);
      assertEquals(bodyB.result.isError, undefined);
      assertEquals(
        bodyA.result.structuredContent.value.data[0].name,
        "BOM-TENANT-A",
      );
      assertEquals(
        bodyB.result.structuredContent.value.data[0].name,
        "BOM-TENANT-B",
      );

      // Verify exact per-tenant upstream URL & Authorization token isolation
      const reqA = seenRequests.find((r) =>
        r.url.startsWith("https://erp-a.example.com")
      );
      const reqB = seenRequests.find((r) =>
        r.url.startsWith("https://erp-b.example.com")
      );
      assertEquals(reqA?.auth, "token key_tenant_a:sec_tenant_a");
      assertEquals(reqB?.auth, "token key_tenant_b:sec_tenant_b");

      // SSRF header rejected cleanly as INVALID_INPUT without calling fetch
      const prevCount = seenRequests.length;
      const resSsrf = await callBomList({
        "X-Vidimus-Erpnext-Url": "https://169.254.169.254",
        "X-Vidimus-Erpnext-Api-Key": "k",
        "X-Vidimus-Erpnext-Api-Secret": "s",
      });
      const bodySsrf = await resSsrf.json() as {
        result: {
          isError?: boolean;
          structuredContent?: { error?: { code?: string } };
        };
      };
      assertEquals(bodySsrf.result.isError, true);
      assertEquals(
        bodySsrf.result.structuredContent?.error?.code,
        "INVALID_INPUT",
      );
      assertEquals(seenRequests.length, prevCount);
    });
  } finally {
    globalThis.fetch = origFetch;
    if (prevUrl !== undefined) Deno.env.set("ERPNEXT_URL", prevUrl);
    if (prevKey !== undefined) Deno.env.set("ERPNEXT_API_KEY", prevKey);
    if (prevSec !== undefined) Deno.env.set("ERPNEXT_API_SECRET", prevSec);
  }
});
