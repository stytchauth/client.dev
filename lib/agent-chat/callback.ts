export const AGENT_FLOW_STORAGE = "ping.workbench.authorization-flow";
export const AGENT_RETURN_STORAGE = "ping.workbench.return-target";
const FLOW = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type OAuthCallbackModel =
  | {
      kind: "agent";
      code: string | null;
      state: string;
      flow: string;
      error?: string;
      problem?: string;
    }
  | { kind: "legacy-required" }
  | { kind: "missing-flow"; problem: string };

export function parseCallbackQuery(
  params: Pick<URLSearchParams, "get">,
  storage: Pick<Storage, "getItem" | "removeItem">,
  local: Pick<Storage, "getItem"> = { getItem: () => null },
  key = AGENT_FLOW_STORAGE,
): OAuthCallbackModel {
  const flow = storage.getItem(key) || "";
  if (!FLOW.test(flow)) {
    if (params.get("error")) {
      // The upstream popup has independent sessionStorage but shares its
      // original localStorage. Never copy or expose the saved verifier.
      const legacyFlow = local.getItem("oauth_flow_state");
      if (!legacyFlow)
        return {
          kind: "missing-flow",
          problem:
            "The authorization response has no matching flow. Start again.",
        };
    }
    return { kind: "legacy-required" };
  }
  const code = params.get("code");
  const state = params.get("state") || "";
  const error = params.get("error");
  const problem =
    (!code && !error) || !state || (code && code.length > 2048)
      ? "The Ping authorization response was malformed. Connect again; it was not sent to another flow."
      : undefined;
  storage.removeItem(key);
  return {
    kind: "agent",
    code,
    state,
    flow,
    ...(error ? { error: error.slice(0, 80) } : {}),
    ...(problem ? { problem } : {}),
  };
}
