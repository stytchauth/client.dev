import assert from "node:assert/strict";
import test from "node:test";
import {
  agentMessage,
  agentCallback,
  agentTestAdapter,
} from "../../lib/agent-chat/server.ts";
process.env.CIMD_GATEWAY_URL = "https://mcpgw.example.test/opensearch22";

function post(body: string, headers: Record<string, string> = {}) {
  return new Request("https://local.agent.test:5251/api/agent-chat/message", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}
test("HTTP routes issue an opaque fresh session and no credential", async () => {
  const response = await agentMessage(
    post(JSON.stringify({ message: "help" })),
  );
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie") || "";
  assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
  const id = /cimd_agent_chat=([^;]+)/.exec(cookie)?.[1];
  assert.match(id || "", /^[A-Za-z0-9_-]{43}$/);
  const first = await response.json();
  assert.equal(first.ok, true);
  assert.match(first.message, /deterministic/);
  const second = await (
    await agentMessage(
      post(JSON.stringify({ message: "help" }), {
        cookie: `cimd_agent_chat=${id}`,
      }),
    )
  ).json();
  assert.deepEqual(first, second);
  assert.doesNotMatch(
    JSON.stringify(first),
    /access_token|code_verifier|password/i,
  );
});
test("an expired cookie is replaced by a usable fresh session", async () => {
  const original = await agentMessage(
    post(JSON.stringify({ message: "help" })),
  );
  const oldId = /cimd_agent_chat=([^;]+)/.exec(
    original.headers.get("set-cookie") || "",
  )?.[1];
  assert.ok(oldId);
  agentTestAdapter.expireSession(oldId);
  const reset = await agentMessage(
    post(JSON.stringify({ message: "reset" }), {
      cookie: `cimd_agent_chat=${oldId}`,
    }),
  );
  assert.equal(reset.status, 200);
  const newId = /cimd_agent_chat=([^;]+)/.exec(
    reset.headers.get("set-cookie") || "",
  )?.[1];
  assert.ok(newId && newId !== oldId);
  assert.equal((await reset.json()).message.includes("cleared"), true);
  for (const command of ["help", "reset"]) {
    const response = await agentMessage(
      post(JSON.stringify({ message: command }), {
        cookie: `cimd_agent_chat=${newId}`,
      }),
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
  }
});

function forwardedRequest() {
  return new Request("http://127.0.0.1:3000/api/agent-chat/message", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-host": "local.agent.test:5251",
      "x-forwarded-proto": "https",
      origin: "https://local.agent.test:5251",
    },
    body: JSON.stringify({ message: "help" }),
  });
}
test("forwarded HTTPS is ignored without a configured origin", async () => {
  delete process.env.CIMD_LOCAL_PROXY_ORIGIN;
  assert.equal((await agentMessage(forwardedRequest())).status, 403);
  process.env.CIMD_LOCAL_PROXY_ORIGIN = "http://local.agent.test:5251";
  assert.equal((await agentMessage(forwardedRequest())).status, 403);
  delete process.env.CIMD_LOCAL_PROXY_ORIGIN;
});

test("a configured loopback front accepts forwarded HTTPS and refutes spoofed origins", async () => {
  process.env.CIMD_LOCAL_PROXY_ORIGIN = "https://local.agent.test:5251";
  const front = forwardedRequest();
  const replay = front.clone();
  assert.equal((await agentMessage(front)).status, 200);
  assert.equal(
    (
      await agentMessage(
        new Request(replay, {
          headers: {
            ...Object.fromEntries(front.headers),
            origin: "https://attacker.example",
          },
        }),
      )
    ).status,
    403,
  );
  delete process.env.CIMD_LOCAL_PROXY_ORIGIN;
});
test("HTTP write guards preserve content type, origin, body and session boundaries", async () => {
  assert.equal(
    (
      await agentMessage(
        post(JSON.stringify({ message: "help" }), {
          origin: "https://attacker.example",
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (await agentMessage(post("help", { "content-type": "text/plain" }))).status,
    415,
  );
  assert.equal((await agentMessage(post("not json"))).status, 400);
  assert.equal(
    (
      await agentMessage(
        post(JSON.stringify({ message: "help", token: "not-allowed" })),
      )
    ).status,
    400,
  );
  assert.equal(
    (await agentMessage(post(JSON.stringify({ message: "a".repeat(5000) }))))
      .status,
    413,
  );
  assert.equal(
    (await agentMessage(post(JSON.stringify({ message: "tools/call" }))))
      .status,
    400,
  );
  assert.equal(
    (await agentMessage(post(JSON.stringify({ message: "reset" })))).status,
    200,
  );
  const callback = await agentCallback(
    new Request("https://local.agent.test:5251/api/agent-chat/callback", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `cimd_agent_chat=${"x".repeat(43)}`,
      },
      body: JSON.stringify({
        code: "untrusted-code",
        state: "wrong-state",
        flow: crypto.randomUUID(),
      }),
    }),
  );
  assert.equal(callback.status, 401);
  assert.doesNotMatch(await callback.text(), /untrusted-code/);
});
