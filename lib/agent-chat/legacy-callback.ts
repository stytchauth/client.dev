type StorageValue = Pick<Storage, "getItem">;
type LegacyResult = {
  status: "success" | "error";
  legacy: true;
  message: string;
};

/** Only for the preserved upstream tester's independent popup/localStorage flow. */
export function legacyCallback(
  params: Pick<URLSearchParams, "get">,
  context: { local: StorageValue; opener?: (message: unknown) => void },
): LegacyResult {
  let flow: { state?: unknown } | undefined;
  try {
    const stored = context.local.getItem("oauth_flow_state");
    flow = stored ? JSON.parse(stored) : undefined;
  } catch {
    // The exact state comparison below rejects malformed storage.
  }
  if (
    !flow ||
    typeof flow !== "object" ||
    typeof flow.state !== "string" ||
    flow.state !== params.get("state")
  )
    return {
      status: "error",
      legacy: true,
      message:
        "State mismatch or no legacy OAuth flow. Please restart authorization.",
    };

  const error = params.get("error");
  if (error) {
    const message = `OAuth error: ${error.slice(0, 80)}${params.get("error_description") ? ` - ${(params.get("error_description") || "").slice(0, 160)}` : ""}`;
    context.opener?.({ type: "oauth-callback", error: message });
    return { status: "error", legacy: true, message };
  }
  const code = params.get("code");
  if (!code || code.length > 2048)
    return {
      status: "error",
      legacy: true,
      message: "No valid authorization code received. Start again.",
    };

  // The original tester retains this verifier until it posts the complete
  // result to its opener. Never discard it merely because that opener closed.
  context.opener?.({
    type: "oauth-callback",
    code,
    state: flow.state,
    flowState: flow,
  });
  return {
    status: "success",
    legacy: true,
    message: context.opener
      ? "Authorization returned to the upstream tester."
      : "Authorization received. Return to the upstream tester and start a fresh authorization if its popup was closed.",
  };
}
