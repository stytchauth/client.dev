import assert from "node:assert/strict";
import test from "node:test";
import { readCallbackModel } from "../../lib/agent-chat/callback-client.ts";
import { legacyCallback } from "../../lib/agent-chat/legacy-callback.ts";
import { callbackSuccess } from "../../lib/agent-chat/callback-response.ts";
import { statusJson } from "../../lib/agent-chat/status.ts";

const FLOW = crypto.randomUUID();
class StorageStub {
  private entries = new Map<string, string>();
  getItem(key: string) {
    return this.entries.get(key) || null;
  }
  removeItem(key: string) {
    this.entries.delete(key);
  }
  setItem(key: string, value: string) {
    this.entries.set(key, value);
  }
}

test("same-tab callbacks use an opaque flow marker once", () => {
  const storage = new StorageStub();
  storage.setItem("ping.workbench.authorization-flow", FLOW);
  const query = new URLSearchParams({
    code: "one-time-code",
    state: "opaque-state",
  });
  assert.deepEqual(readCallbackModel(query, storage), {
    kind: "agent",
    code: "one-time-code",
    state: "opaque-state",
    flow: FLOW,
  });
  assert.deepEqual(readCallbackModel(query, storage), {
    kind: "legacy-required",
  });
});

test("missing markers stay explicit and malformed Ping responses never become legacy flows", () => {
  const storage = new StorageStub();
  assert.deepEqual(
    readCallbackModel(
      new URLSearchParams({ code: "wrong-session", state: "stolen" }),
      storage,
    ),
    { kind: "legacy-required" },
  );
  storage.setItem("ping.workbench.authorization-flow", FLOW);
  const malformed = readCallbackModel(
    new URLSearchParams({ code: "no-state" }),
    storage,
  );
  assert.equal(malformed.kind, "agent");
  assert.match(
    malformed.kind === "agent" ? malformed.problem || "" : "",
    /malformed/,
  );
  assert.equal(storage.getItem("ping.workbench.authorization-flow"), null);
  assert.deepEqual(
    readCallbackModel(
      new URLSearchParams({ code: "domain-code", state: "expected" }),
      storage,
    ),
    { kind: "legacy-required" },
  );
});

test("legacy callback delivery supports popup and opener-less returns without exposing Ping state", () => {
  const flow = JSON.stringify({
    tokenEndpoint: "https://issuer.example/token",
    codeVerifier: "legacy-verifier",
    codeChallenge: "legacy-challenge",
    state: "expected-state",
    clientId: "legacy-client",
    redirectUri: "https://client.dev/oauth/callback",
    timestamp: 1,
  });
  for (const hasOpener of [true, false]) {
    const messages: unknown[] = [];
    const local: StorageStub = new StorageStub();
    local.setItem("oauth_flow_state", flow);
    const result = legacyCallback(
      new URLSearchParams({ code: "legacy-code", state: "expected-state" }),
      {
        local,
        opener: hasOpener
          ? (message: unknown) => messages.push(message)
          : undefined,
      },
    );
    assert.equal(result.status, "success");
    assert.equal(result.legacy, true);
    assert.equal(messages.length, hasOpener ? 1 : 0);
    assert.equal(local.getItem("oauth_flow_state"), flow);
    if (!hasOpener) assert.match(result.message, /start a fresh authorization/);
  }
  const wrong = legacyCallback(
    new URLSearchParams({ code: "wrong", state: "wrong" }),
    { local: new StorageStub() },
  );
  assert.equal(wrong.status, "error");
  assert.match(wrong.message, /State mismatch/);
});

test("denial forwards a bounded error, not an invented response", () => {
  const storage = new StorageStub();
  storage.setItem("ping.workbench.authorization-flow", FLOW);
  const result = readCallbackModel(
    new URLSearchParams({
      error: "access_denied",
      state: "state",
      error_description: "ignored",
    }),
    storage,
  );
  assert.deepEqual(result, {
    kind: "agent",
    code: null,
    state: "state",
    flow: FLOW,
    error: "access_denied",
  });
});

test("a denial replay without its consumed marker cannot become a legacy flow", () => {
  assert.deepEqual(
    readCallbackModel(
      new URLSearchParams({ error: "access_denied", state: "replayed" }),
      new StorageStub(),
    ),
    {
      kind: "missing-flow",
      problem: "The authorization response has no matching flow. Start again.",
    },
  );
});

test("a valid upstream denial uses localStorage in its separate popup", () => {
  const session = new StorageStub();
  // The upstream popup does not have the originating tab's agent marker.
  const local = new StorageStub();
  local.setItem("oauth_flow_state", JSON.stringify({ state: "upstream" }));
  const model = readCallbackModel(
    new URLSearchParams({ error: "access_denied", state: "upstream" }),
    session,
    local,
  );
  assert.deepEqual(model, { kind: "legacy-required" });
  assert.equal(session.getItem("oauth_flow_state"), null);
  const messages: unknown[] = [];
  const result = legacyCallback(
    new URLSearchParams({ error: "access_denied", state: "upstream" }),
    { local, opener: (message) => messages.push(message) },
  );
  assert.equal(result.status, "error");
  assert.match(result.message, /access_denied/);
  assert.deepEqual(messages, [
    { type: "oauth-callback", error: "OAuth error: access_denied" },
  ]);
  assert.match(local.getItem("oauth_flow_state") || "", /upstream/);
});

test("callback exchange success rejects conflicting HTTP and payload values", () => {
  assert.equal(
    callbackSuccess(new Response(), { ok: true, message: "Connected." }),
    true,
  );
  for (const [status, body] of [
    [500, { ok: true, message: "Connected." }],
    [200, { ok: "true", message: "Connected." }],
    [200, { ok: true }],
  ] as const) {
    assert.equal(callbackSuccess(new Response(null, { status }), body), false);
  }
});

test("the agent return marker and legacy tester storage remain separate", () => {
  const storage = new StorageStub();
  storage.setItem(
    "oauth_flow_state",
    JSON.stringify({ state: "pi-flow-state" }),
  );
  const result = readCallbackModel(
    new URLSearchParams({ code: "legacy-code", state: "pi-flow-state" }),
    storage,
  );
  assert.equal(result.kind, "legacy-required");
  assert.match(storage.getItem("oauth_flow_state") || "", /pi-flow-state/);
});

test("status cannot include tools, secrets, authorization URLs or internal evidence", () => {
  const json = statusJson({
    ok: true,
    status: 200,
    message: "Connected.",
    connection: "connected",
    simulated: false,
    tools: [{ name: "tool1" }],
    authorizationUrl: "https://example.test/?client_secret=invalid",
    evidence: [
      {
        label: "do not expose",
        kind: "measured HTTP response",
        method: "POST",
        url: "http://169.254.169.254/",
        body: { access_token: "no", code_verifier: "no" },
      },
    ],
  });
  const value = JSON.parse(json);
  assert.deepEqual(Object.keys(value), [
    "ok",
    "status",
    "connection",
    "message",
    "simulated",
  ]);
  assert.doesNotMatch(
    json,
    /tool1|access_token|code_verifier|169\.254|authorizationUrl|evidence/,
  );
});
