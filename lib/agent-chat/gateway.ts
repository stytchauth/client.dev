import { createHash, randomBytes } from "node:crypto";
import type { LookupAllOptions } from "node:dns";
import dns from "node:dns/promises";
import { pinnedPublicTransport } from "./network.ts";

export const CLIENT_ID = "https://client.dev/oauth/metadata.json";
export const REDIRECT_URI = "https://client.dev/oauth/callback";
export const COOKIE_NAME = "cimd_agent_chat";
const MAX_RESPONSE_BYTES = 256 * 1024;
const FLOW_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 60 * 60 * 1000;

export type Tool = { name: string; description?: string };
export type Evidence = {
  label: string;
  kind: "client action" | "measured HTTP response";
  method: string;
  url: string;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
};
export type ChatResult = {
  ok: boolean;
  status: number;
  error?: string;
  message: string;
  connection: "not connected" | "authorization required" | "connected";
  authorizationUrl?: string;
  authorizationFlow?: string;
  tools?: Tool[];
  evidence: Evidence[];
  simulated: false;
};
export type ChatConfig = {
  gatewayBase: string;
  mcpUrl: string;
  gatewayOrigins: string[];
};
export class GatewayProblem extends Error {
  code: string;
  status: number;
  evidence: Evidence[];
  connection?: ChatResult["connection"];
  upstreamStatus?: number;
  constructor(
    code: string,
    message: string,
    status = 400,
    evidence: Evidence[] = [],
    connection?: ChatResult["connection"],
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.evidence = evidence;
    this.connection = connection;
    this.upstreamStatus = evidence[0]?.status;
  }
}
type Fetcher = typeof fetch;
type Pending = {
  verifier: string;
  state: string;
  flow: string;
  tokenEndpoint: string;
  createdAt: number;
};
type Session = {
  pending?: Pending;
  accessToken?: string;
  expiresAt?: number;
  protocolVersion?: string;
  mcpSessionId?: string;
  mcpInitialized?: boolean;
  tools?: Tool[];
  tokenInFlight?: boolean;
  listInFlight?: boolean;
  lastSeen: number;
  createdAt: number;
};

const COMMANDS: Record<string, "connect" | "tools" | "help" | "reset"> = {
  connect: "connect",
  "connect to the gateway": "connect",
  "sign in": "connect",
  tools: "tools",
  "list tools": "tools",
  "what tools can you use": "tools",
  "what tools can you use?": "tools",
  help: "help",
  "what can you do": "help",
  "what can you do?": "help",
  reset: "reset",
  "sign out": "reset",
};
const hasControl = (text: string) =>
  [...text].some((character) => {
    const code = character.codePointAt(0) || 0;
    return code < 32 || (code >= 127 && code <= 159);
  });

export function parseMessage(
  input: unknown,
): "connect" | "tools" | "help" | "reset" {
  if (
    typeof input !== "string" ||
    Buffer.byteLength(input) > 120 ||
    hasControl(input)
  ) {
    throw new GatewayProblem(
      "message",
      "Use one of these short commands: connect, tools, help, or reset.",
    );
  }
  const command = COMMANDS[input.trim().toLowerCase()];
  if (!command)
    throw new GatewayProblem(
      "message",
      "I am a deterministic demo agent, not an LLM. Try connect, tools, help, or reset.",
    );
  return command;
}
export function sessionCookie(
  id = randomBytes(32).toString("base64url"),
  clear = false,
): string {
  return `${COOKIE_NAME}=${clear ? "" : id}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${clear ? 0 : 3600}`;
}
export function readSessionId(id: string | undefined): string {
  if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id))
    throw new GatewayProblem(
      "session",
      "Start the chat in this browser first.",
      401,
    );
  return id;
}
function invalidConfiguration(): never {
  throw new GatewayProblem(
    "configuration",
    "The gateway must be a configured HTTPS application URL.",
    409,
  );
}
export function readChatConfig(
  env: Record<string, string | undefined>,
): ChatConfig {
  if (!env.CIMD_GATEWAY_URL)
    throw new GatewayProblem(
      "configuration",
      "Set CIMD_GATEWAY_URL to the owner-approved HTTPS gateway application before connecting.",
      409,
    );
  let base: URL;
  try {
    base = new URL(env.CIMD_GATEWAY_URL);
  } catch {
    return invalidConfiguration();
  }
  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname === "/"
  )
    invalidConfiguration();
  base.pathname = `${base.pathname.replace(/\/$/, "")}/`;
  const gatewayOrigins = (env.CIMD_GATEWAY_ALLOWED_ORIGINS || base.origin)
    .split(",")
    .filter((origin) => {
      try {
        const url = new URL(origin);
        return (
          url.protocol === "https:" &&
          url.origin === origin &&
          !url.username &&
          !url.password
        );
      } catch {
        return false;
      }
    });
  if (!gatewayOrigins.length) invalidConfiguration();
  return {
    gatewayBase: base.href,
    mcpUrl: new URL("mcp", base).href,
    gatewayOrigins,
  };
}
function safeText(value: unknown, limit = 400): string {
  return typeof value === "string"
    ? value
        .split("")
        .map((character) => (hasControl(character) ? " " : character))
        .join("")
        .trim()
        .slice(0, limit)
    : "";
}
function publicUrl(value: string): string {
  const url = new URL(value);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.href;
}
function publicData(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice(0, 200).map(publicData);
  if (!value || typeof value !== "object")
    return typeof value === "string" ? safeText(value, 2000) : value;
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 100)
      .map(([key, val]) => {
        if (
          /token|secret|password|code|verifier|authorization|cookie/i.test(
            key,
          ) &&
          ![
            "client_id_metadata_document_supported",
            "token_endpoint_auth_method",
            "token_endpoint_auth_methods_supported",
            "code_challenge_methods_supported",
          ].includes(key)
        )
          return [key, "[not shown]"];
        return [safeText(key, 100), publicData(val)];
      }),
  );
}
export function parseGatewayBody(
  text: string,
  contentType: string,
  kind = "JSON",
  responseId?: string,
): unknown {
  if (
    kind === "MCP" &&
    contentType.toLowerCase().includes("text/event-stream")
  ) {
    const events = text
      .split(/(?:\r?\n){2}/)
      .map((event) => {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart());
        return data.length ? JSON.parse(data.join("\n")) : undefined;
      })
      .filter((data) => data !== undefined);
    if (events.length > 50) throw new Error("Too many SSE events");
    const responses = responseId
      ? events.filter(
          (event) =>
            event &&
            typeof event === "object" &&
            !Array.isArray(event) &&
            (event as Record<string, unknown>).id === responseId,
        )
      : events;
    if (responses.length !== 1)
      throw new Error("Expected one matching JSON-RPC SSE response");
    return responses[0];
  }
  return JSON.parse(text);
}
export function failure(error: unknown): ChatResult {
  const problem =
    error instanceof GatewayProblem
      ? error
      : new GatewayProblem(
          "internal",
          "The agent chat could not complete that request.",
          500,
        );
  return {
    ok: false,
    status: problem.status,
    error: problem.code,
    message: problem.message,
    connection: problem.connection || "not connected",
    evidence: problem.evidence,
    simulated: false,
  };
}
const succeed = (fields: Partial<ChatResult>): ChatResult => ({
  ok: true,
  status: 200,
  message: "",
  connection: "not connected",
  evidence: [],
  simulated: false,
  ...fields,
});

export function createChatGateway({
  fetchImpl,
  now = Date.now,
  config,
  pinNetwork = true,
}: {
  fetchImpl?: Fetcher;
  now?: () => number;
  config: ChatConfig;
  pinNetwork?: boolean;
}) {
  const sessions = new Map<string, Session>();
  function getSession(id: string): Session {
    let session = sessions.get(id);
    if (!session) {
      if (sessions.size >= 1000) {
        for (const [key, value] of sessions)
          if (
            now() - value.lastSeen > SESSION_TTL_MS ||
            (now() - value.createdAt > SESSION_TTL_MS &&
              !value.pending &&
              !value.accessToken)
          )
            sessions.delete(key);
        if (sessions.size >= 1000)
          throw new GatewayProblem(
            "capacity",
            "The local demo has too many active sessions. Reset or retry later.",
            503,
          );
      }
      session = { lastSeen: now(), createdAt: now() };
      sessions.set(id, session);
    }
    if (now() - session.lastSeen > SESSION_TTL_MS) {
      sessions.set(id, (session = { lastSeen: now(), createdAt: now() }));
      throw new GatewayProblem(
        "session",
        "This demo session expired. Start again.",
        401,
      );
    }
    session.lastSeen = now();
    if (sessions.size > 500 && session.lastSeen % 100 === 0) {
      for (const [key, value] of sessions)
        if (now() - value.lastSeen > SESSION_TTL_MS && !value.listInFlight)
          sessions.delete(key);
    }
    return session;
  }
  function validateEndpoint(raw: unknown, path: "authorize" | "token"): string {
    try {
      const url = new URL(typeof raw === "string" ? raw : "");
      const expected = new URL(path, config.gatewayBase);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !config.gatewayOrigins.includes(url.origin) ||
        url.pathname !== expected.pathname
      )
        throw new Error();
      return url.href;
    } catch {
      throw new GatewayProblem(
        "metadata",
        `Discovery provided an unsafe or unexpected ${path} endpoint.`,
        502,
      );
    }
  }
  async function request(
    url: string,
    init: RequestInit = {},
    kind = "JSON",
    options: { emptyAccepted?: boolean; responseId?: string } = {},
  ): Promise<{ response: Response; data: unknown; evidence: Evidence }> {
    let response!: Response;
    let buffer: Buffer;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const responsePromise = (async () => {
        const lookup: typeof dns.lookup = ((
          hostname: string,
          options: LookupAllOptions,
        ) => {
          const deadline = new Promise<never>((_, reject) => {
            controller.signal.addEventListener(
              "abort",
              () => reject(controller.signal.reason),
              { once: true },
            );
          });
          return Promise.race([dns.lookup(hostname, options), deadline]);
        }) as never;
        const transport = pinNetwork
          ? await pinnedPublicTransport(new URL(url).hostname, lookup)
          : undefined;
        try {
          const perform = fetchImpl || transport?.fetch || fetch;
          response = await perform(url, {
            ...init,
            ...(transport ? { dispatcher: transport } : {}),
            method: init.method?.toUpperCase() || "GET",
            redirect: "manual",
            signal: controller.signal,
          } as RequestInit);
          if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel();
            throw new GatewayProblem(
              "upstream",
              `The gateway redirected an HTTP request, which this demo does not follow (HTTP ${response.status}).`,
              502,
            );
          }
          const length = Number(response.headers.get("content-length") || "0");
          if (length > MAX_RESPONSE_BYTES) throw new Error("too large");
          const reader = response.body?.getReader();
          if (!reader && !(options.emptyAccepted && response.status === 202))
            throw new Error("missing response body");
          const chunks: Uint8Array[] = [];
          let total = 0;
          while (reader) {
            const part = await reader.read();
            if (part.done) break;
            total += part.value.byteLength;
            if (total > MAX_RESPONSE_BYTES) {
              await reader.cancel();
              throw new Error("too large");
            }
            chunks.push(part.value);
          }
          return Buffer.concat(chunks, total);
        } finally {
          await transport?.close();
        }
      })();
      // Deadline covers DNS, headers and body; cleanup is allowed to finish in background.
      buffer = await responsePromise;
      if (options.emptyAccepted && response.status === 202 && buffer.length)
        throw new Error("non-empty notification response");
    } catch (error) {
      if (error instanceof GatewayProblem) throw error;
      throw new GatewayProblem(
        "upstream",
        "The gateway response was unsafe, too large, incomplete, or timed out.",
        502,
      );
    } finally {
      clearTimeout(timer);
    }
    let data: unknown;
    try {
      if (
        buffer.length === 0 &&
        !(options.emptyAccepted && response.status === 202)
      )
        throw new Error("empty response");
      data =
        options.emptyAccepted && response.status === 202
          ? null
          : parseGatewayBody(
              buffer.toString("utf8"),
              response.headers.get("content-type") || "",
              kind,
              options.responseId,
            );
    } catch {
      throw new GatewayProblem(
        "upstream",
        "The gateway response was not valid JSON or a supported SSE JSON response.",
        502,
      );
    }
    const evidence: Evidence = {
      label: `HTTP ${response.status}`,
      kind: "measured HTTP response",
      method: init.method || "GET",
      url: publicUrl(url),
      status: response.status,
      headers: Object.fromEntries(
        ["content-type", "mcp-session-id", "mcp-protocol-version"]
          .filter((key) => response.headers.has(key))
          .map((key) => [key, safeText(response.headers.get(key), 256)]),
      ),
      body: publicData(data),
    };
    if (!response.ok)
      throw new GatewayProblem(
        response.status === 401
          ? "authorization"
          : response.status === 403
            ? "permission"
            : "upstream",
        `The gateway returned HTTP ${response.status}. No MCP tool was called.`,
        response.status === 401 || response.status === 403
          ? response.status
          : 502,
        [evidence],
      );
    return { response, data, evidence };
  }
  async function begin(id: string): Promise<ChatResult> {
    const session = getSession(id);
    if (session.pending && now() - session.pending.createdAt > FLOW_TTL_MS)
      delete session.pending;
    if (session.listInFlight || session.tokenInFlight || session.pending)
      throw new GatewayProblem(
        "busy",
        "Finish or reset the previous connection request first.",
        409,
      );
    if (session.accessToken && (session.expiresAt || 0) > now())
      throw new GatewayProblem(
        "connected",
        "Already connected. Use tools, or reset before signing in again.",
        409,
        [],
        "connected",
      );
    session.listInFlight = true;
    try {
      const issuerWithoutSlash = config.gatewayBase.replace(/\/$/, "");
      const url = new URL(
        `/.well-known/oauth-authorization-server${new URL(issuerWithoutSlash).pathname}`,
        config.gatewayBase,
      );
      const { data, evidence } = await request(url.href).catch(
        (error: unknown) => {
          if (error instanceof GatewayProblem)
            error.message += ` Discovery request: HTTP ${error.upstreamStatus || "unavailable"}.`;
          throw error;
        },
      );
      if (!data || typeof data !== "object" || Array.isArray(data))
        throw new GatewayProblem(
          "metadata",
          "Discovery did not return an authorization-server object.",
          502,
          [evidence],
        );
      const metadata = data as Record<string, unknown>;
      if (metadata.client_id_metadata_document_supported !== true)
        throw new GatewayProblem(
          "cimd_unavailable",
          "This gateway does not currently advertise CIMD. The agent will not fall back to dynamic client registration. Ask the owner to enable a CIMD-capable gateway door.",
          409,
          [evidence],
        );
      if (
        typeof metadata.issuer !== "string" ||
        metadata.issuer.replace(/\/$/, "") !== issuerWithoutSlash ||
        !Array.isArray(metadata.code_challenge_methods_supported) ||
        !metadata.code_challenge_methods_supported.includes("S256")
      )
        throw new GatewayProblem(
          "metadata",
          "Discovery must match this gateway application and advertise PKCE S256.",
          502,
          [evidence],
        );
      const tokenEndpoint = validateEndpoint(metadata.token_endpoint, "token");
      const authorization = new URL(
        validateEndpoint(metadata.authorization_endpoint, "authorize"),
      );
      if (!config.gatewayOrigins.includes(authorization.origin))
        throw new GatewayProblem(
          "metadata",
          "The authorization endpoint origin is not allowed.",
          502,
        );
      const verifier = randomBytes(32).toString("base64url");
      const state = randomBytes(32).toString("base64url");
      authorization.searchParams.set("client_id", CLIENT_ID);
      authorization.searchParams.set("redirect_uri", REDIRECT_URI);
      authorization.searchParams.set("response_type", "code");
      authorization.searchParams.set("scope", "openid profile email");
      authorization.searchParams.set("state", state);
      authorization.searchParams.set(
        "code_challenge",
        createHash("sha256").update(verifier).digest("base64url"),
      );
      authorization.searchParams.set("code_challenge_method", "S256");
      const flow = crypto.randomUUID();
      session.pending = {
        verifier,
        state,
        flow,
        tokenEndpoint,
        createdAt: now(),
      };
      return succeed({
        message:
          "CIMD identifies this client with client.dev’s approved metadata document. Continue in the gateway sign-in window. Your credentials go only to its identity provider.",
        connection: "authorization required",
        authorizationUrl: authorization.href,
        authorizationFlow: flow,
        evidence: [
          evidence,
          {
            label: "CIMD + PKCE request; verifier and state not shown",
            kind: "client action",
            method: "GET",
            url: publicUrl(authorization.href),
            body: {
              client_id: CLIENT_ID,
              redirect_uri: REDIRECT_URI,
              response_type: "code",
              code_challenge_method: "S256",
            },
          },
        ],
      });
    } finally {
      session.listInFlight = false;
    }
  }
  async function callback(
    id: string,
    query: URLSearchParams,
  ): Promise<ChatResult> {
    const session = getSession(id);
    const pending = session.pending;
    if (
      !pending ||
      session.tokenInFlight ||
      now() - pending.createdAt > FLOW_TTL_MS
    ) {
      delete session.pending;
      throw new GatewayProblem(
        "callback",
        "This authorization is missing, replayed, or expired. Start again.",
        400,
      );
    }
    const code = query.get("code");
    if (
      query.get("flow") !== pending.flow ||
      (code !== null && (code.length < 1 || code.length > 2048)) ||
      query.get("state") !== pending.state
    )
      throw new GatewayProblem(
        "callback",
        "The callback code/state/flow was missing or did not match this browser session.",
        400,
      );
    if (query.get("error")) {
      delete session.pending;
      throw new GatewayProblem(
        "authorization",
        `The gateway sign-in returned ${safeText(query.get("error"), 80)}. Start again.`,
        400,
      );
    }
    if (!code)
      throw new GatewayProblem(
        "callback",
        "The callback did not include an authorization code.",
        400,
      );
    session.tokenInFlight = true;
    try {
      const { data, evidence } = await request(pending.tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: CLIENT_ID,
          redirect_uri: REDIRECT_URI,
          code_verifier: pending.verifier,
        }),
      });
      const token = (data as Record<string, unknown>).access_token;
      if (typeof token !== "string" || !token || token.length > 8192)
        throw new GatewayProblem(
          "token",
          "Token exchange did not return a usable access token.",
          502,
        );
      session.accessToken = token;
      session.expiresAt =
        now() +
        Math.min(
          Math.max(
            Number((data as Record<string, unknown>).expires_in) || 3600,
            1,
          ),
          3600,
        ) *
          1000;
      delete session.pending;
      session.protocolVersion = undefined;
      session.mcpSessionId = undefined;
      session.mcpInitialized = undefined;
      session.tools = undefined;
      return succeed({
        message:
          "CIMD authorization and PKCE exchange succeeded. The app-bound gateway token stays server-side. Ask for tools to perform only initialize and tools/list.",
        connection: "connected",
        evidence: [evidence],
      });
    } catch (error) {
      // A timeout is ambiguous: this code/verifier pair may already have been
      // consumed. A fresh authorization is the only safe retry.
      delete session.pending;
      if (error instanceof GatewayProblem)
        error.connection = session.accessToken ? "connected" : "not connected";
      throw error;
    } finally {
      session.tokenInFlight = false;
    }
  }
  function clearMcpAuthorization(session: Session) {
    delete session.accessToken;
    delete session.protocolVersion;
    delete session.mcpSessionId;
    delete session.mcpInitialized;
    delete session.tools;
  }
  async function mcp(
    id: string,
    method: "initialize" | "notifications/initialized" | "tools/list",
  ): Promise<{ result: Record<string, unknown>; evidence: Evidence }> {
    const session = getSession(id);
    if (!session.accessToken || (session.expiresAt || 0) <= now()) {
      clearMcpAuthorization(session);
      throw new GatewayProblem(
        "authorization",
        "The gateway token is missing or expired. Use connect to sign in again.",
        401,
      );
    }
    const protocolVersion = session.protocolVersion || "2025-06-18";
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${session.accessToken}`,
    };
    const notification = method === "notifications/initialized";
    if (method !== "initialize")
      headers["mcp-protocol-version"] = protocolVersion;
    if (method !== "initialize" && session.mcpSessionId)
      headers["mcp-session-id"] = session.mcpSessionId;
    const { response, data, evidence } = await request(
      config.mcpUrl,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          ...(notification ? {} : { id: method }),
          method,
          ...(notification
            ? {}
            : {
                params:
                  method === "initialize"
                    ? {
                        protocolVersion: "2025-06-18",
                        capabilities: {},
                        clientInfo: {
                          name: "client.dev deterministic CIMD demo agent",
                          version: "1.0.0",
                        },
                      }
                    : {},
              }),
        }),
      },
      "MCP",
      {
        emptyAccepted: notification,
        responseId: notification ? undefined : method,
      },
    ).catch((error: unknown) => {
      if (error instanceof GatewayProblem && error.status === 401)
        clearMcpAuthorization(session);
      throw error;
    });
    if (notification) {
      if (response.status !== 202)
        throw new GatewayProblem(
          "upstream",
          "MCP initialization notification did not return HTTP 202.",
          502,
          [evidence],
        );
      return { result: {}, evidence };
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new GatewayProblem(
        "upstream",
        "The gateway returned an invalid JSON-RPC object.",
        502,
        [evidence],
      );
    const reply = data as Record<string, unknown>;
    if (
      reply.jsonrpc !== "2.0" ||
      reply.id !== method ||
      reply.error ||
      !reply.result ||
      typeof reply.result !== "object" ||
      Array.isArray(reply.result)
    )
      throw new GatewayProblem(
        "upstream",
        "The gateway returned an invalid JSON-RPC result.",
        502,
        [evidence],
      );
    const result = reply.result as Record<string, unknown>;
    if (method === "initialize") {
      const version = safeText(result.protocolVersion, 32);
      if (version !== "2025-06-18")
        throw new GatewayProblem(
          "upstream",
          "MCP initialize did not negotiate the supported 2025-06-18 protocol version.",
          502,
          [evidence],
        );
      session.protocolVersion = version;
      const mcpSessionId = response.headers.get("mcp-session-id");
      if (mcpSessionId && !/^[\x21-\x7e]{1,256}$/.test(mcpSessionId))
        throw new GatewayProblem(
          "upstream",
          "The MCP session identifier was invalid.",
          502,
          [evidence],
        );
      if (mcpSessionId) session.mcpSessionId = mcpSessionId;
    }
    return { result: publicData(result) as Record<string, unknown>, evidence };
  }
  async function initialize(session: Session, id: string): Promise<Evidence[]> {
    const { evidence } = await mcp(id, "initialize");
    const notified = await mcp(id, "notifications/initialized");
    session.mcpInitialized = true;
    return [evidence, notified.evidence];
  }
  async function tools(id: string): Promise<ChatResult> {
    const session = getSession(id);
    if (session.tokenInFlight || session.pending)
      throw new GatewayProblem(
        "authorization",
        "Finish the gateway sign-in before asking for tools.",
        401,
      );
    if (!session.accessToken || (session.expiresAt || 0) <= now()) {
      clearMcpAuthorization(session);
      throw new GatewayProblem(
        "authorization",
        "The gateway token is missing or expired. Use connect to sign in again.",
        401,
      );
    }
    if (session.tools) return succeed({ ...toolMessage(session) });
    if (session.listInFlight)
      throw new GatewayProblem(
        "busy",
        "The previous read-only tool listing is still running.",
        409,
      );
    session.listInFlight = true;
    try {
      const evidence: Evidence[] = [];
      let completedEvidence = false;
      async function listOnce(): Promise<Awaited<ReturnType<typeof mcp>>> {
        if (!session.mcpInitialized)
          evidence.push(...(await initialize(session, id)));
        const listed = await mcp(id, "tools/list");
        evidence.push(listed.evidence);
        return listed;
      }
      try {
        let listed: Awaited<ReturnType<typeof mcp>>;
        try {
          listed = await listOnce();
        } catch (error) {
          if (
            !(error instanceof GatewayProblem) ||
            error.upstreamStatus !== 404 ||
            !session.mcpSessionId
          )
            throw error;
          delete session.mcpSessionId;
          delete session.protocolVersion;
          delete session.mcpInitialized;
          listed = await listOnce();
        }
        completedEvidence = true;
        if (
          !Array.isArray(listed.result.tools) ||
          listed.result.tools.length > 200
        )
          throw new GatewayProblem(
            "upstream",
            "The tool list was missing or too large.",
            502,
          );
        const tools: Tool[] = listed.result.tools.map((item: unknown) => {
          if (!item || typeof item !== "object" || Array.isArray(item))
            throw new GatewayProblem(
              "upstream",
              "A tool entry was malformed.",
              502,
            );
          const name = (item as Record<string, unknown>).name;
          if (typeof name !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(name))
            throw new GatewayProblem(
              "upstream",
              "A tool name was invalid.",
              502,
            );
          const description = safeText(
            (item as Record<string, unknown>).description,
            600,
          );
          return { name, ...(description ? { description } : {}) };
        });
        session.tools = tools;
        return succeed({ ...toolMessage(session), evidence });
      } catch (error) {
        if (error instanceof GatewayProblem) {
          if (!completedEvidence) error.evidence.unshift(...evidence);
          completedEvidence = true;
          error.connection = session.accessToken
            ? "connected"
            : session.pending
              ? "authorization required"
              : "not connected";
        }
        throw error;
      }
    } finally {
      session.listInFlight = false;
    }
  }
  function toolMessage(
    session: Session,
  ): Pick<ChatResult, "message" | "connection" | "tools"> {
    return {
      message: `The gateway’s policy exposed ${session.tools?.length || 0} tools to this signed-in person. I listed them with read-only MCP requests and did not call any tool.`,
      connection: "connected",
      tools: session.tools,
    };
  }
  function status(id: string): ChatResult {
    const session = getSession(id);
    if (session.pending && now() - session.pending.createdAt > FLOW_TTL_MS)
      delete session.pending;
    if (!session.accessToken || (session.expiresAt || 0) <= now())
      clearMcpAuthorization(session);
    const authorized = Boolean(
      session.accessToken && (session.expiresAt || 0) > now(),
    );
    return succeed({
      message: authorized
        ? "Authorization succeeded. Inspect tools for read-only MCP discovery."
        : session.pending
          ? "Authorization is in progress. Complete sign-in in the same browser session."
          : "Connect to start a new CIMD authorization.",
      connection: authorized
        ? "connected"
        : session.pending
          ? "authorization required"
          : "not connected",
      tools: authorized ? session.tools : undefined,
    });
  }
  async function message(id: string, text: string): Promise<ChatResult> {
    const command = parseMessage(text);
    if (command === "connect") return begin(id);
    if (command === "tools") return tools(id);
    if (command === "reset") {
      if (getSession(id).listInFlight || getSession(id).tokenInFlight)
        throw new GatewayProblem(
          "busy",
          "Wait for the current request to finish before resetting this demo session.",
          409,
        );
      sessions.delete(id);
      return succeed({
        message:
          "I cleared this demo session. No tenant configuration or grants were changed.",
      });
    }
    const session = getSession(id);
    return succeed({
      message:
        "I am a deterministic demo agent—not an LLM. CIMD identifies the client; the identity provider signs you in; the gateway’s token and policy decide which tools you may list. Try connect or tools. I never call a tool.",
      connection: session.tools
        ? "connected"
        : session.pending
          ? "authorization required"
          : "not connected",
      tools: session.tools,
    });
  }
  return {
    hasSession: (id: string) => {
      const session = sessions.get(id);
      return Boolean(session && now() - session.lastSeen <= SESSION_TTL_MS);
    },
    message,
    status,
    callback,
    expireSession: (id: string) => {
      const session = sessions.get(id);
      if (session) session.lastSeen = now() - SESSION_TTL_MS - 1;
    },
    reset: (id: string) => {
      const session = sessions.get(id);
      if (session?.listInFlight || session?.tokenInFlight)
        throw new GatewayProblem(
          "busy",
          "Wait for the current request to finish before resetting this demo session.",
          409,
        );
      sessions.delete(id);
    },
  };
}
