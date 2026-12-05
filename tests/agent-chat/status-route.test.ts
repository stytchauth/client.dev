import assert from "node:assert/strict";
import test from "node:test";
import { agentMessage, agentStatus } from "../../lib/agent-chat/server.ts";
process.env.CIMD_GATEWAY_URL = "https://mcpgw.example.test/app";

function request(message: string, cookie = "") {
  return new Request("https://client.dev/api/agent-chat/message", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify({ message }),
  });
}

test("status is session-bound, no-store, read-only and credential-free", async () => {
  const start = await agentMessage(request("help"));
  const cookie = (start.headers.get("set-cookie") || "").split(";")[0];
  assert.match(cookie, /^cimd_agent_chat=/);
  const status = await agentStatus(
    new Request("https://client.dev/api/agent-chat/status", {
      headers: { cookie },
    }),
  );
  assert.equal(status.status, 200);
  assert.equal(status.headers.get("cache-control"), "no-store");
  const body = await status.text();
  const value = JSON.parse(body);
  assert.deepEqual(value, {
    ok: true,
    status: 200,
    connection: "not connected",
    message: "Connect to start a new CIMD authorization.",
    simulated: false,
  });
  assert.doesNotMatch(
    body,
    /tools|token|verifier|authorizationGranted|evidence|client\.dev\/api/i,
  );
  const other = await agentStatus(
    new Request("https://client.dev/api/agent-chat/status", {
      headers: { cookie: "cimd_agent_chat=" + "x".repeat(43) },
    }),
  );
  assert.equal(other.status, 401);
  assert.equal(
    (await agentStatus(new Request("https://client.dev/api/agent-chat/status")))
      .status,
    401,
  );
});
