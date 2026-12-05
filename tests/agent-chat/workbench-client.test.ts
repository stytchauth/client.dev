import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizationNavigation,
  requestWorkbench,
  shouldApplyStatus,
  shouldInspectReturnedSession,
  shouldResetBrowser,
} from "../../lib/agent-chat/workbench-client.ts";

function lifecycle() {
  const state = { inFlight: false, generation: 0, started: 0, finished: 0 };
  return {
    state,
    options(command = "tools" as const) {
      return {
        fetch: (fetchImpl: typeof fetch) => ({
          fetchImpl,
          ...state,
          lock: {
            get current() {
              return state.inFlight;
            },
            set current(value: boolean) {
              state.inFlight = value;
            },
          },
          onStart() {
            state.inFlight = true;
            state.started++;
          },
          onFinish() {
            state.inFlight = false;
            state.finished++;
          },
        }),
        command,
      };
    },
  };
}

test("network and parsing failures release the action lock", async () => {
  const { state, options } = lifecycle();
  for (const failure of [
    new TypeError("offline"),
    new SyntaxError("invalid response"),
  ]) {
    await assert.rejects(
      requestWorkbench("tools", {
        ...options().fetch(async () => {
          if (failure instanceof TypeError) throw failure;
          return new Response("not-json", { status: 200 });
        }),
      }),
      failure.constructor,
    );
    assert.equal(state.inFlight, false);
    assert.equal(state.finished, state.started);
  }
});

test("duplicate commands cannot issue overlapping network requests", async () => {
  const { state, options } = lifecycle();
  let release: ((response: Response) => void) | undefined;
  let calls = 0;
  const operation = options().fetch(async () => {
    calls++;
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  });
  const first = requestWorkbench("tools", operation);
  assert.equal(await requestWorkbench("tools", operation), undefined);
  assert.equal(calls, 1);
  release?.(
    Response.json({ ok: true, message: "listed", connection: "connected" }),
  );
  assert.equal((await first)?.ok, true);
  assert.equal(state.inFlight, false);
});

test("reset refusal preserves the browser session and status cannot overwrite a newer action", () => {
  assert.equal(shouldResetBrowser({ ok: false }), false);
  assert.equal(shouldResetBrowser({ ok: true }), true);
  for (const [mounted, generation, current, expected] of [
    [true, 0, 0, true],
    [false, 0, 0, false],
    [true, 0, 1, false],
  ] as const)
    assert.equal(shouldApplyStatus({ mounted, generation, current }), expected);
});

test("navigation accepts only the measured HTTPS origin and fixed OAuth values", () => {
  const evidence = [
    {
      kind: "client action",
      url: "https://gateway.example/authorize",
    },
  ];
  const flow = crypto.randomUUID();
  const url =
    "https://gateway.example/authorize?client_id=https%3A%2F%2Fclient.dev%2Foauth%2Fmetadata.json&redirect_uri=https%3A%2F%2Fclient.dev%2Foauth%2Fcallback&response_type=code&scope=openid+profile+email&state=opaque&code_challenge=challenge&code_challenge_method=S256";
  assert.deepEqual(authorizationNavigation(url, flow, evidence), { url, flow });
  for (const invalid of [
    "https://attacker.example/authorize",
    "https://gateway.example/authorize?client_id=https%3A%2F%2Fclient.dev%2Foauth%2Fmetadata.json&redirect_uri=https%3A%2F%2Fattacker.example%2Fcallback&response_type=code&scope=openid+profile+email&state=opaque&code_challenge=challenge&code_challenge_method=S256",
    url.replace("code_challenge_method=S256", "code_challenge_method=plain"),
  ])
    assert.throws(() => authorizationNavigation(invalid, flow, evidence));
  assert.throws(() => authorizationNavigation(url, "not-a-uuid", evidence));
  assert.throws(() => authorizationNavigation(url, flow, []));
});

test("only a mounted, idle connected session triggers returned inspection", () => {
  for (const [connection, mounted, inFlight, expected] of [
    ["connected", true, false, true],
    ["not connected", true, false, false],
    ["authorization required", true, false, false],
    ["connected", false, false, false],
    ["connected", true, true, false],
  ] as const)
    assert.equal(
      shouldInspectReturnedSession({ ok: true, connection, mounted, inFlight }),
      expected,
    );
  assert.equal(
    shouldInspectReturnedSession({
      ok: false,
      connection: "connected",
      mounted: true,
      inFlight: false,
    }),
    false,
  );
});
