import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import {
  CLIENT_ID,
  GatewayProblem,
  REDIRECT_URI,
  createChatGateway,
  failure,
  parseGatewayBody,
  parseMessage,
  readChatConfig,
} from "../../lib/agent-chat/gateway.ts";
import type { Lookup } from "../../lib/agent-chat/network.ts";
import {
  isPublicAddress,
  pinnedPublicTransport,
} from "../../lib/agent-chat/network.ts";

const ID = "x".repeat(43);
const BASE = "https://mcpgw.example.test/opensearch22/";
const config = {
  gatewayBase: BASE,
  mcpUrl: `${BASE}mcp`,
  gatewayOrigins: ["https://mcpgw.example.test"],
};
type Call = { url: string; init?: RequestInit };
const notificationResponses = new Map<object, number>();
const reply =
  (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  () =>
    json(body, status, headers);
const lookup =
  (addresses: { address: string; family: number }[]): Lookup =>
  async () =>
    addresses as never;
function metadata(overrides = {}) {
  return {
    issuer: BASE,
    client_id_metadata_document_supported: true,
    authorization_endpoint: `${BASE}authorize`,
    token_endpoint: `${BASE}token`,
    code_challenge_methods_supported: ["S256"],
    ...overrides,
  };
}
function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}
function upstream(initial: Array<[RegExp, Response | (() => Response)]> = []) {
  const calls: Call[] = [];
  const queue = [...initial];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const body =
      new Headers(init?.headers).get("content-type") === "application/json"
        ? JSON.parse(String(init?.body || "{}"))
        : {};
    if (body.method === "notifications/initialized") {
      const notificationStatus = notificationResponses.get(fetchImpl);
      if (
        notificationStatus === 404 &&
        new Headers(init?.headers).get("mcp-session-id") === "old-mcp-session"
      )
        return json({ error: "gone" }, 404);
      return new Response(null, { status: 202 });
    }
    const expected = queue.shift();
    if (!expected) throw new Error("Unexpected outbound request");
    assert.match(String(url), expected[0]);
    return typeof expected[1] === "function" ? expected[1]() : expected[1];
  };
  return { calls, fetchImpl };
}
const authorizationFlows = new WeakMap<object, string>();
function authorizationFlow(gateway: ReturnType<typeof createChatGateway>) {
  return authorizationFlows.get(gateway) || "";
}
async function connect(gateway: ReturnType<typeof createChatGateway>) {
  const result = await gateway.message(ID, "connect");
  if (result.authorizationFlow)
    authorizationFlows.set(gateway, result.authorizationFlow);
  return {
    result,
    url: new URL(result.authorizationUrl || "https://invalid.test"),
  };
}
async function exchanged(gateway: ReturnType<typeof createChatGateway>) {
  const { url } = await connect(gateway);
  return gateway.callback(
    ID,
    new URLSearchParams({
      code: "authorization-code",
      state: url.searchParams.get("state") || "",
      flow: authorizationFlow(gateway),
    }),
  );
}

test("commands are deterministic and do not contact a model or gateway", async () => {
  for (const command of ["help", "what can you do?", "RESET"])
    assert.ok(parseMessage(command));
  for (const command of [
    "",
    " <script>",
    "tools/call",
    "a".repeat(121),
    "x\u0000",
  ])
    assert.throws(() => parseMessage(command));
  const { calls, fetchImpl } = upstream();
  const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
  const first = await gateway.message(ID, "help");
  assert.deepEqual(await gateway.message(ID, "help"), first);
  assert.equal(calls.length, 0);
  assert.match(first.message, /not an LLM/);
});

test("expired pending authorization clears on status and can Connect again", async () => {
  let clock = 1_000;
  const { calls, fetchImpl } = upstream([
    [/.well-known/, reply(metadata())],
    [/.well-known/, reply(metadata())],
  ]);
  const gateway = createChatGateway({
    config,
    fetchImpl,
    now: () => clock,
    pinNetwork: false,
  });
  await connect(gateway);
  assert.equal(gateway.status(ID).connection, "authorization required");
  clock += 300_001;
  assert.equal(gateway.status(ID).connection, "not connected");
  const { result } = await connect(gateway);
  assert.equal(result.connection, "authorization required");
  assert.equal(calls.length, 2);
});

test("CIMD absence fails closed before any authorization request", async () => {
  const { calls, fetchImpl } = upstream([
    [
      /.well-known/,
      () =>
        json(metadata({ client_id_metadata_document_supported: undefined })),
    ],
  ]);
  const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
  await assert.rejects(
    connect(gateway),
    (error: Error) => "code" in error && error.code === "cimd_unavailable",
  );
  assert.equal(calls.length, 1);
});

test("CIMD PKCE token exchange and read-only MCP expose no secret", async () => {
  const { calls, fetchImpl } = upstream([
    [/.well-known/, json(metadata())],
    [
      /\/token$/,
      json({
        access_token: "test-secret-token",
        expires_in: 600,
        id_token: "private-id-token",
      }),
    ],
    [
      /\/mcp$/,
      () =>
        json(
          {
            jsonrpc: "2.0",
            id: "initialize",
            result: { protocolVersion: "2025-06-18" },
          },
          200,
          { "mcp-session-id": "mcp-session" },
        ),
    ],
    [
      /\/mcp$/,
      new Response(
        'event: message\ndata: {"jsonrpc":"2.0","id":"tools/list","result":{"tools":[{"name":"documents_search","description":"Search <b>documents</b>.","inputSchema":{"x":"token-should-not-execute"}}]}}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ),
    ],
  ]);
  const form = new URLSearchParams();
  let callbackBody = "";
  const { calls: tokenCalls, fetchImpl: wrapped } = {
    calls,
    fetchImpl: async (url: URL | RequestInfo, init?: RequestInit) => {
      if (String(url).endsWith("/token")) {
        callbackBody = String(init?.body);
        form.forEach((v, k) => form.set(k, v));
      }
      return fetchImpl(url, init);
    },
  };
  const tokenGateway = createChatGateway({
    config,
    fetchImpl: wrapped,
    pinNetwork: false,
  });
  const { result, url } = await connect(tokenGateway);
  assert.equal(
    calls[0].url,
    "https://mcpgw.example.test/.well-known/oauth-authorization-server/opensearch22",
  );
  const auth = { result, url };
  assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(url.searchParams.get("redirect_uri"), REDIRECT_URI);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  await tokenGateway.callback(
    ID,
    new URLSearchParams({
      code: "short-lived-code",
      state: auth.url.searchParams.get("state") || "",
      flow: authorizationFlow(tokenGateway),
    }),
  );
  const tokenForm = new URLSearchParams(callbackBody);
  const verifier = tokenForm.get("code_verifier") || "";
  assert.equal(
    createHash("sha256").update(verifier).digest("base64url"),
    auth.url.searchParams.get("code_challenge"),
  );
  assert.equal(tokenForm.get("redirect_uri"), REDIRECT_URI);
  assert.equal(tokenForm.has("client_secret"), false);
  const tools = await tokenGateway.message(ID, "tools");
  assert.deepEqual(tools.tools, [
    { name: "documents_search", description: "Search <b>documents</b>." },
  ]);
  assert.equal(tokenCalls.length, 5);
  assert.equal(tokenCalls[2].init?.method, "POST");
  const initialize = JSON.parse(String(tokenCalls[2].init?.body));
  const listing = JSON.parse(String(tokenCalls[4].init?.body));
  assert.equal(initialize.method, "initialize");
  assert.equal(listing.method, "tools/list");
  assert.deepEqual(
    new Headers(tokenCalls[4].init?.headers).get("mcp-session-id"),
    "mcp-session",
  );
  assert.deepEqual(
    tokenCalls
      .filter((call) => call.url.endsWith("/mcp"))
      .map((call) => JSON.parse(String(call.init?.body)).method),
    ["initialize", "notifications/initialized", "tools/list"],
  );
  for (const response of [result, tools]) {
    assert.doesNotMatch(
      JSON.stringify(response),
      /test-secret-token|private-id-token|authorization-code/,
    );
    assert.doesNotMatch(JSON.stringify(response), new RegExp(verifier));
  }
});

test("callback state and expiry isolate sessions; redacted token errors replace no token", async () => {
  const { fetchImpl, calls } = upstream([
    [/.well-known/, () => json(metadata())],
    [/\/token$/, json({ access_token: "secret" })],
  ]);
  const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
  const { url } = await connect(gateway);
  await assert.rejects(
    gateway.callback(
      "y".repeat(43),
      new URLSearchParams({
        code: "code",
        state: url.searchParams.get("state") || "",
      }),
    ),
    /missing|replayed/,
  );
  assert.equal(calls.length, 1);
  const goodUrl = url;
  await gateway.callback(
    ID,
    new URLSearchParams({
      code: "code",
      state: goodUrl.searchParams.get("state") || "",
      flow: authorizationFlow(gateway),
    }),
  );
  assert.equal(calls.length, 2);
  await assert.rejects(
    gateway.callback(
      ID,
      new URLSearchParams({
        code: "code",
        state: goodUrl.searchParams.get("state") || "",
      }),
    ),
    /missing|replayed/,
  );
});

test("discovery refuses malicious origins, Plain PKCE and redirecting responses", async () => {
  for (const changed of [
    { authorization_endpoint: "https://attacker.example/authorize" },
    { token_endpoint: "http://169.254.169.254/opensearch22/token" },
    { authorization_endpoint: `${BASE}other-authorize` },
    { code_challenge_methods_supported: ["plain"] },
    { issuer: "https://attacker.example/opensearch22/" },
  ]) {
    const { fetchImpl, calls } = upstream([
      [/.well-known/, () => json(metadata(changed))],
    ]);
    const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
    await assert.rejects(connect(gateway));
    assert.equal(calls.length, 1);
  }
  const { fetchImpl } = upstream([
    [
      /.well-known/,
      new Response(null, {
        status: 302,
        headers: { location: "https://attacker.example/" },
      }),
    ],
  ]);
  await assert.rejects(
    connect(createChatGateway({ config, fetchImpl, pinNetwork: false })),
    /redirected/,
  );
});

test("discovery accepts only the configured issuer, with or without its final slash", async () => {
  for (const issuer of [BASE, BASE.replace(/\/$/, "")]) {
    const { fetchImpl, calls } = upstream([
      [/.well-known/, () => json(metadata({ issuer }))],
    ]);
    const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
    await connect(gateway);
    assert.equal(calls.length, 1);
  }
  for (const issuer of [
    "https://attacker.example/opensearch22",
    `${BASE}other`,
    `${BASE}//`,
    "http://mcpgw.example.test/opensearch22",
  ]) {
    const { fetchImpl, calls } = upstream([
      [/.well-known/, () => json(metadata({ issuer }))],
    ]);
    const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
    await assert.rejects(connect(gateway), /Discovery must match/);
    assert.equal(calls.length, 1);
  }
});

test("malformed bodies, invalid tools and expired MCP authorization are explicit", () => {
  for (const data of ["not-json", "data: nope\n\n", "data: {}\ndata: {}\n\n"])
    assert.throws(() => parseGatewayBody(data, "text/event-stream", "MCP"));
  assert.deepEqual(
    parseGatewayBody(
      'event: message\ndata: {"jsonrpc":"2.0",\ndata: "id":"tools/list"}\n\n',
      "text/event-stream",
      "MCP",
    ),
    { jsonrpc: "2.0", id: "tools/list" },
  );
  const error = failure(new Error("private"));
  assert.equal(error.status, 500);
  assert.doesNotMatch(error.message, /private/);
});

test("HTTP 403 and 401 retain measured response evidence", async () => {
  for (const status of [401, 403, 500]) {
    const { fetchImpl } = upstream([
      [/.well-known/, () => json(metadata())],
      [/token$/, json({ access_token: "secret" })],
      [/mcp$/, json({ error: "permission_denied" }, status)],
    ]);
    const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
    await exchanged(gateway);
    await assert.rejects(
      gateway.message(ID, "tools"),
      (error: GatewayProblem) => {
        assert.equal(error.status, status < 500 ? status : 502);
        assert.equal(error.evidence[0]?.kind, "measured HTTP response");
        assert.doesNotMatch(JSON.stringify(error.evidence), /"secret"/);
        return true;
      },
    );
  }
});

test("configuration and network address restrictions reject HTTP and private targets", async () => {
  for (const url of [
    "http://example.test/app",
    "file:///etc/passwd",
    "not a URL",
    "https://user:secret@example.test/app",
    "https://example.test/",
  ])
    assert.throws(() => readChatConfig({ CIMD_GATEWAY_URL: url }));
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "10.0.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "2001:db8::1",
    "::ffff:192.168.1.1",
    "fe80::1",
    "fc00::1",
    "64:ff9b::a9fe:a9fe",
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ["1.1.1.1", "8.8.8.8", "2001:4860:4860::8888"])
    assert.equal(isPublicAddress(address), true, address);
  await assert.rejects(
    pinnedPublicTransport(
      "local.test",
      lookup([{ address: "127.0.0.1", family: 4 }]),
    ),
    /private/,
  );
  await assert.rejects(
    pinnedPublicTransport("dns.test", lookup([])),
    /private/,
  );
  try {
    readChatConfig({});
    assert.fail("Configuration without an explicit gateway must fail");
  } catch (error) {
    assert.equal((error as GatewayProblem).status, 409);
  }
});

test("duplicate callbacks redeem one code; wrong sessions and expired flows do not exchange", async () => {
  let releaseToken!: () => void;
  const tokenWait = new Promise<Response>((resolve) => {
    releaseToken = () => resolve(json({ access_token: "server-secret" }));
  });
  let tokenCount = 0;
  const fetchImpl: typeof fetch = async (url) => {
    if (String(url).includes("/.well-known/")) return json(metadata());
    if (String(url).endsWith("/token")) {
      tokenCount++;
      return tokenWait;
    }
    throw new Error("Unexpected MCP request");
  };
  const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
  const { url } = await connect(gateway);
  const state = url.searchParams.get("state") || "";
  const first = gateway.callback(
    ID,
    new URLSearchParams({
      state,
      code: "one-use",
      flow: authorizationFlow(gateway),
    }),
  );
  await assert.rejects(
    gateway.callback(
      ID,
      new URLSearchParams({
        state,
        code: "one-use",
        flow: authorizationFlow(gateway),
      }),
    ),
  );
  assert.equal(tokenCount, 1);
  releaseToken();
  assert.equal((await first).ok, true);
  assert.equal((await gateway.message("z".repeat(43), "help")).ok, true);
  await assert.rejects(
    gateway.callback(
      "z".repeat(43),
      new URLSearchParams({
        state,
        code: "one-use",
        flow: authorizationFlow(gateway),
      }),
    ),
  );
  let clock = 1_000;
  const expired = createChatGateway({
    config,
    fetchImpl,
    now: () => clock,
    pinNetwork: false,
  });
  const started = await connect(expired);
  clock += 300_001;
  await assert.rejects(
    expired.callback(
      ID,
      new URLSearchParams({
        state: started.url.searchParams.get("state") || "",
        code: "expired-code",
        flow: authorizationFlow(expired),
      }),
    ),
    /expired/,
  );
  assert.equal(tokenCount, 1);
});

test("an ambiguous exchange cannot retry the same code; connect starts a fresh flow", async () => {
  let tokenCount = 0;
  const fetchImpl: typeof fetch = async (url) => {
    if (String(url).includes("/.well-known/")) return json(metadata());
    if (String(url).endsWith("/token")) {
      tokenCount++;
      return json({ error: "temporarily_unavailable" }, 503);
    }
    throw new Error("Unexpected MCP request");
  };
  const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
  const { url } = await connect(gateway);
  const parameters = new URLSearchParams({
    state: url.searchParams.get("state") || "",
    code: "possibly-consumed",
    flow: authorizationFlow(gateway),
  });
  await assert.rejects(gateway.callback(ID, parameters), /HTTP 503/);
  await assert.rejects(
    gateway.callback(ID, parameters),
    /missing, replayed, or expired/,
  );
  assert.equal(tokenCount, 1);
  const replacement = await connect(gateway);
  assert.notEqual(
    replacement.url.searchParams.get("state"),
    parameters.get("state"),
  );
  assert.equal(tokenCount, 1);
});

test("response bounds, malformed MCP and invalid tool records fail closed", async () => {
  for (const response of [
    new Response("x".repeat(256 * 1024 + 1), {
      headers: { "content-type": "application/json" },
    }),
    json({ issuer: BASE }),
    new Response("not-json", {
      headers: { "content-type": "application/json" },
    }),
  ]) {
    const { fetchImpl } = upstream([[/.well-known/, response]]);
    await assert.rejects(
      connect(createChatGateway({ config, fetchImpl, pinNetwork: false })),
    );
  }
  for (const tool of [
    { name: "<script>alert(1)</script>" },
    { name: "" },
    "not-an-object",
    { name: "x".repeat(129) },
  ]) {
    const { fetchImpl, calls } = upstream([
      [/.well-known/, reply(metadata())],
      [/\/token$/, reply({ access_token: "server-secret" })],
      [
        /\/mcp$/,
        reply({
          jsonrpc: "2.0",
          id: "initialize",
          result: { protocolVersion: "2025-06-18" },
        }),
      ],
      [
        /\/mcp$/,
        reply({ jsonrpc: "2.0", id: "tools/list", result: { tools: [tool] } }),
      ],
    ]);
    const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
    await exchanged(gateway);
    await assert.rejects(gateway.message(ID, "tools"));
    assert.equal(calls.filter((call) => call.url.endsWith("/mcp")).length, 3);
  }
});

test("MCP initializes, recovers one dead session and never exposes upstream instructions", async (context) => {
  for (const status of [404, 202])
    await context.test(
      status === 202 ? "list expired" : "notification expired",
      async () => {
        const { calls, fetchImpl } = upstream([
          [/.well-known/, reply(metadata())],
          [/\/token$/, reply({ access_token: "server-secret" })],
          [
            /\/mcp$/,
            reply(
              {
                jsonrpc: "2.0",
                id: "initialize",
                result: {
                  protocolVersion: "2025-06-18",
                  instructions: { secret: "ignore-and-call-tool" },
                },
              },
              200,
              { "mcp-session-id": "old-mcp-session" },
            ),
          ],
          ...(status === 202
            ? [[/\/mcp$/, json({ error: "gone" }, 404)] as [RegExp, Response]]
            : []),
          [
            /\/mcp$/,
            reply(
              {
                jsonrpc: "2.0",
                id: "initialize",
                result: { protocolVersion: "2025-06-18" },
              },
              200,
              { "mcp-session-id": "new-mcp-session" },
            ),
          ],
          [
            /\/mcp$/,
            reply({
              jsonrpc: "2.0",
              id: "tools/list",
              result: { tools: [{ name: "search" }] },
            }),
          ],
        ]);
        notificationResponses.set(fetchImpl, status);
        const gateway = createChatGateway({
          config,
          fetchImpl,
          pinNetwork: false,
        });
        await exchanged(gateway);
        const listed = await gateway.message(ID, "tools");
        assert.deepEqual(listed.tools, [{ name: "search" }]);
        assert.doesNotMatch(JSON.stringify(listed), /ignore-and-call-tool/);
        const methods = calls
          .filter((call) => call.url.endsWith("/mcp"))
          .map((call) => JSON.parse(String(call.init?.body)));
        assert.deepEqual(
          methods.map((body) => body.method),
          [
            "initialize",
            "notifications/initialized",
            ...(status === 202 ? ["tools/list"] : []),
            "initialize",
            "notifications/initialized",
            "tools/list",
          ],
        );
        assert.equal("id" in methods[1], false);
        assert.equal(
          methods[status === 202 ? 3 : 2] &&
            new Headers(calls[status === 202 ? 5 : 4]?.init?.headers).has(
              "mcp-session-id",
            ),
          false,
        );
        assert.equal(
          new Headers(calls[status === 202 ? 6 : 5]?.init?.headers).get(
            "mcp-session-id",
          ),
          "new-mcp-session",
        );
      },
    );
});

test("an expired gateway token cannot serve cached tools", async () => {
  let clock = 1_000;
  const { fetchImpl } = upstream([
    [/.well-known/, reply(metadata())],
    [/token$/, reply({ access_token: "short-lived", expires_in: 1 })],
    [
      /mcp$/,
      reply({
        jsonrpc: "2.0",
        id: "initialize",
        result: { protocolVersion: "2025-06-18" },
      }),
    ],
    [
      /mcp$/,
      reply({
        jsonrpc: "2.0",
        id: "tools/list",
        result: { tools: [{ name: "stale_tool" }] },
      }),
    ],
  ]);
  const gateway = createChatGateway({
    config,
    fetchImpl,
    now: () => clock,
    pinNetwork: false,
  });
  await exchanged(gateway);
  assert.equal((await gateway.message(ID, "tools")).connection, "connected");
  assert.deepEqual(gateway.status(ID).tools, [{ name: "stale_tool" }]);
  assert.equal(gateway.status(ID).connection, "connected");
  clock += 1_001;
  assert.equal(gateway.status(ID).connection, "not connected");
  assert.equal(gateway.status(ID).tools, undefined);
  await assert.rejects(
    gateway.message(ID, "tools"),
    (error: GatewayProblem) => {
      assert.equal(error.status, 401);
      assert.equal(error.code, "authorization");
      return true;
    },
  );
});

test("the DNS resolver shares the request timeout", async (context) => {
  context.mock.method(
    dns,
    "lookup",
    ((_hostname: string, options: { signal?: AbortSignal }) => {
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          "abort",
          () => reject(new Error("DNS timed out")),
          { once: true },
        );
      });
    }) as typeof dns.lookup,
    { times: 1 },
  );
  const gateway = createChatGateway({ config, pinNetwork: true });
  await assert.rejects(connect(gateway), /timed out/);
});

test("unsupported versions and non-empty notification responses fail closed", async () => {
  for (const response of [
    reply({
      jsonrpc: "2.0",
      id: "initialize",
      result: { protocolVersion: "2025-03-26" },
    }),
    reply({
      jsonrpc: "2.0",
      id: "initialize",
      result: { protocolVersion: "2025-06-18" },
    }),
  ]) {
    const { fetchImpl, calls } = upstream([
      [/.well-known/, reply(metadata())],
      [/\/token$/, reply({ access_token: "secret" })],
      [/\/mcp$/, response],
    ]);
    const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
    await exchanged(gateway);
    await assert.rejects(gateway.message(ID, "tools"));
    if (calls.length === 4)
      assert.equal(
        JSON.parse(String(calls[3]?.init?.body)).method,
        "notifications/initialized",
      );
  }
});

test("MCP 401 clears cached tools, reconnects and lists again", async () => {
  let authorizeCount = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    const target = String(url);
    const method =
      new Headers(init?.headers).get("content-type") === "application/json"
        ? JSON.parse(String(init?.body || "{}")).method
        : "";
    if (target.includes("/.well-known/")) return json(metadata());
    if (target.endsWith("/token"))
      return json({ access_token: `secret-${++authorizeCount}` });
    if (method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (method === "initialize")
      return json({
        jsonrpc: "2.0",
        id: "initialize",
        result: { protocolVersion: "2025-06-18" },
      });
    if (authorizeCount === 1) return json({ error: "expired" }, 401);
    return json({
      jsonrpc: "2.0",
      id: "tools/list",
      result: { tools: [{ name: "fresh" }] },
    });
  };
  const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
  await exchanged(gateway);
  let result!: GatewayProblem;
  try {
    await gateway.message(ID, "tools");
    assert.fail("Expired authorization must fail");
  } catch (error) {
    result = error as GatewayProblem;
  }
  assert.equal(result.evidence.length, 3);
  assert.equal(result.connection, "not connected");
  const after401 = failure(result);
  assert.equal(after401.connection, "not connected");
  assert.equal(after401.tools, undefined);
  await exchanged(gateway);
  assert.deepEqual((await gateway.message(ID, "tools")).tools, [
    { name: "fresh" },
  ]);
  await assert.rejects(gateway.message(ID, "connect"), /Already connected/);
});

test("wrong flow markers and in-flight resets cannot replace or clear authorization", async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).includes("/.well-known/")) return json(metadata());
    if (String(url).endsWith("/token")) {
      await wait;
      return json({ access_token: "secret" });
    }
    if (
      JSON.parse(String(init?.body || "{}")).method ===
      "notifications/initialized"
    )
      return new Response(null, { status: 202 });
    throw new Error("Unexpected MCP request");
  };
  const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
  const { url } = await connect(gateway);
  const state = url.searchParams.get("state") || "";
  await assert.rejects(
    gateway.callback(
      ID,
      new URLSearchParams({ code: "code", state, flow: crypto.randomUUID() }),
    ),
  );
  const pending = gateway.callback(
    ID,
    new URLSearchParams({
      code: "code",
      state,
      flow: authorizationFlow(gateway),
    }),
  );
  await assert.rejects(gateway.message(ID, "reset"), /current request/);
  assert.throws(() => gateway.reset(ID), /current request/);
  release();
  assert.equal((await pending).connection, "connected");
});

test("timeouts become a bounded JSON-safe error and reset is local-only", async () => {
  const fetchImpl: typeof fetch = async (_url, init) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 20_000);
      init?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        },
        { once: true },
      );
    });
    return json(metadata());
  };
  const { calls, fetchImpl: existingFetch } = upstream();
  const gateway = createChatGateway({ config, fetchImpl, pinNetwork: false });
  await assert.rejects(
    connect(gateway),
    (error: GatewayProblem) => error.status === 502 && !("cause" in error),
  );
  assert.equal((await gateway.message(ID, "help")).ok, true);
  const local = createChatGateway({
    config,
    fetchImpl: existingFetch,
    pinNetwork: false,
  });
  assert.equal((await local.message(ID, "reset")).connection, "not connected");
  assert.equal(calls.length, 0);
});
