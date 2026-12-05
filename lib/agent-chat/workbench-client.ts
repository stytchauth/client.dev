export type WorkbenchCommand = "connect" | "tools" | "reset" | "help";
export type WorkbenchResponse = {
  ok: boolean;
  message: string;
  connection: "not connected" | "authorization required" | "connected";
  [key: string]: unknown;
};

export async function requestWorkbench(
  command: WorkbenchCommand,
  options: {
    fetchImpl?: typeof fetch;
    lock: { current: boolean };
    generation: number;
    onStart(generation: number): void;
    onFinish(): void;
  },
): Promise<WorkbenchResponse | undefined> {
  if (options.lock.current) return undefined;
  options.lock.current = true;
  options.onStart(++options.generation);
  try {
    const response = await (options.fetchImpl || fetch)(
      "/api/agent-chat/message",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: command }),
      },
    );
    return (await response.json()) as WorkbenchResponse;
  } finally {
    options.lock.current = false;
    options.onFinish();
  }
}

export function shouldResetBrowser(result: { ok: boolean }): boolean {
  return result.ok;
}

export function shouldApplyStatus(result: {
  mounted: boolean;
  generation: number;
  current: number;
}): boolean {
  return result.mounted && result.generation === result.current;
}

export function authorizationNavigation(
  destination: string,
  flow: string,
  evidence: Array<{ kind?: string; url?: string }>,
): { url: string; flow: string } {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(flow)
  )
    throw new Error("The server did not return a valid flow marker.");
  const url = new URL(destination);
  const measured = evidence.find(
    (item): item is { kind: "client action"; url: string } =>
      item.kind === "client action" && typeof item.url === "string",
  )?.url;
  const expected: Record<string, string> = {
    client_id: "https://client.dev/oauth/metadata.json",
    redirect_uri: "https://client.dev/oauth/callback",
    response_type: "code",
    scope: "openid profile email",
    code_challenge_method: "S256",
  };
  if (
    url.protocol !== "https:" ||
    !measured ||
    url.origin !== new URL(measured).origin ||
    Object.entries(expected).some(
      ([key, value]) => url.searchParams.get(key) !== value,
    ) ||
    !url.searchParams.get("state") ||
    !url.searchParams.get("code_challenge")
  )
    throw new Error(
      "The authorization response does not match the measured fixed-client request.",
    );
  return { url: destination, flow };
}

export function shouldInspectReturnedSession(result: {
  ok: boolean;
  connection: string;
  mounted: boolean;
  inFlight: boolean;
}): boolean {
  return (
    result.mounted &&
    result.ok &&
    result.connection === "connected" &&
    !result.inFlight
  );
}
