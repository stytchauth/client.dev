import { NextResponse } from "next/server.js";
import {
  COOKIE_NAME,
  GatewayProblem,
  createChatGateway,
  failure,
  readChatConfig,
  parseMessage,
  readSessionId,
  sessionCookie,
} from "./gateway.ts";
import { statusJson } from "./status.ts";

let gateway: ReturnType<typeof createChatGateway> | undefined;
function getAgentGateway() {
  if (!gateway)
    gateway = createChatGateway({ config: readChatConfig(process.env) });
  return gateway;
}
function json(
  result:
    | ReturnType<typeof failure>
    | Awaited<ReturnType<ReturnType<typeof createChatGateway>["message"]>>,
  newId?: string,
) {
  return NextResponse.json(result, {
    status: result.status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(newId ? { "set-cookie": sessionCookie(newId) } : {}),
    },
  });
}
function sameOriginWrite(request: Request) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const internal = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(
    url.host,
  );
  const forwardedHost = request.headers.get("x-forwarded-host");
  // Opt-in local verification only: next start MUST bind loopback, and the
  // explicitly configured HTTPS proxy must supply matching forwarded values.
  let localProxyOrigin: string | undefined;
  try {
    const configured = process.env.CIMD_LOCAL_PROXY_ORIGIN;
    const candidate = configured ? new URL(configured) : undefined;
    if (
      candidate?.protocol === "https:" &&
      !candidate.username &&
      !candidate.password &&
      !candidate.search &&
      !candidate.hash &&
      candidate.pathname.replace(/\/$/, "") === ""
    )
      localProxyOrigin = candidate.origin;
  } catch {
    // An invalid optional proxy origin is not trusted; use the request origin.
  }
  const trustedFront =
    internal &&
    localProxyOrigin === `https://${forwardedHost}` &&
    request.headers.get("x-forwarded-proto") === "https";
  const expectedOrigin = trustedFront ? `https://${forwardedHost}` : url.origin;
  if (origin && origin !== expectedOrigin)
    throw new GatewayProblem("origin", "Cross-origin writes are refused.", 403);
  if (Number(request.headers.get("content-length") || "0") > 4096)
    throw new GatewayProblem("message", "The request is too large.", 413);
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("application/json"))
    throw new GatewayProblem("message", "Expected a JSON request.", 415);
}
async function boundedJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (Buffer.byteLength(text) > 4096)
    throw new GatewayProblem("message", "The request is too large.", 413);
  try {
    return JSON.parse(text);
  } catch {
    throw new GatewayProblem("message", "The request body must be valid JSON.");
  }
}
function currentSession(headers: Headers) {
  const cookie = headers.get("cookie") || "";
  const value = cookie
    .split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${COOKIE_NAME}=`))
    ?.slice(COOKIE_NAME.length + 1);
  return readSessionId(value);
}
function newSessionId() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}
export const agentTestAdapter = {
  expireSession: (id: string) => getAgentGateway().expireSession(id),
};

export async function agentStatus(request: Request) {
  try {
    const id = currentSession(request.headers);
    if (!getAgentGateway().hasSession(id))
      throw new GatewayProblem("session", "Start the workbench again.", 401);
    return new Response(statusJson(getAgentGateway().status(id)), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    return json(failure(error));
  }
}

export async function agentMessage(request: Request) {
  try {
    sameOriginWrite(request);
    const body = await boundedJson(request);
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      !("message" in body)
    )
      throw new GatewayProblem("message", "Send exactly one message string.");
    const message = (body as Record<string, unknown>).message;
    const command = parseMessage(message);
    let id: string;
    let newId = "";
    try {
      id = currentSession(request.headers);
    } catch {
      id = newSessionId();
      newId = id;
    }
    if (!getAgentGateway().hasSession(id)) {
      id = newSessionId();
      newId = id;
    }
    if (command === "reset") {
      getAgentGateway().reset(id);
      const resetId = newSessionId();
      return json(await getAgentGateway().message(resetId, "reset"), resetId);
    }
    return json(await getAgentGateway().message(id, message as string), newId);
  } catch (error) {
    return json(failure(error));
  }
}
export async function agentCallback(request: Request) {
  try {
    sameOriginWrite(request);
    const id = currentSession(request.headers);
    if (!getAgentGateway().hasSession(id))
      throw new GatewayProblem(
        "session",
        "This browser has no existing agent authorization session.",
        401,
      );
    const callbackValue = await boundedJson(request);
    if (
      !callbackValue ||
      typeof callbackValue !== "object" ||
      Array.isArray(callbackValue)
    )
      throw new GatewayProblem(
        "callback",
        "The callback must be a JSON object.",
      );
    const callback = callbackValue as Record<string, unknown>;
    if (
      ![3, 4].includes(Object.keys(callback).length) ||
      (callback.code !== null && typeof callback.code !== "string") ||
      typeof callback.state !== "string" ||
      typeof callback.flow !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        callback.flow,
      ) ||
      ("error" in callback &&
        (typeof callback.error !== "string" || callback.error.length > 80))
    )
      throw new GatewayProblem(
        "callback",
        "The callback must contain exactly a code, state, and flow marker.",
      );
    const query = new URLSearchParams({
      code: callback.code as string,
      state: callback.state as string,
      flow: callback.flow as string,
      ...(typeof callback.error === "string" ? { error: callback.error } : {}),
    });
    return json(await getAgentGateway().callback(id, query));
  } catch (error) {
    return json(failure(error));
  }
}
