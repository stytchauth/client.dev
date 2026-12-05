# Deterministic agent chat with live CIMD and MCP

**Status:** agreed, building locally. **Owner:** Curtis. **Process tier:** 2 (live gateway); no commit, deployment, or tenant write without approval.

## Goal

Add a local client.dev chat whose deterministic agent identifies itself with the already-allowlisted `https://client.dev/oauth/metadata.json`, asks the gateway to authorize with PKCE, and then lists read-only MCP tools through the real Ping MCP gateway. Make the difference between client authorization, the person's sign-in, and the subsequent MCP credential explicit.

## Design

- Add `/agent-chat` to client.dev. Use the existing typography and cards; add a compact transcript, one text composer, a connection state, and redacted request/response evidence.
- Built-in Node test runner, no new dependency. Core gateway logic lives in an importable TypeScript module; Next routes only adapt HTTP requests to it.
- `POST /api/agent-chat/message` accepts one bounded string. The demo agent responds deterministically; it never calls a model. `help` explains the commands; `connect` begins the gateway connection. Empty/control-heavy, overlong, unknown commands, and duplicate in-flight messages have defined responses.
- All OAuth secrets stay in server memory, keyed by a generated opaque session cookie. The browser never receives the code, PKCE verifier, access token, or refresh token. No database, logs of secrets, or client-provided bearer.
- Start obtains authorization-server metadata at the one configured gateway app origin. CIMD must be explicitly `true`; endpoints must use exactly the configured expected paths on an allowed same-tenant gateway origin. Never use arbitrary metadata URLs, follow redirects, or silently fall back to DCR. Pin server-side connections to the address selected by the SSRF check.
- Start returns the exact `https://client.dev/oauth/metadata.json` authorization request to open in a new browser window. The browser never receives a verifier. Its callback documents the exact approved redirect `https://client.dev/oauth/callback`; local browser checks route that URI to the loopback front without changing DNS or metadata.
- Callback accepts one code, validates state and the server-generated session cookie, and exchanges at the discovered token endpoint without a client secret. A second/replayed/wrong-state/expired callback fails without replacing an existing token. Token metadata returned to the browser contains no token value.
- The first MCP requests are `initialize` and `tools/list`, read-only. Handle JSON and SSE responses, request ids, session-id constraints, status and body limits. Tool instructions and schemas are untrusted data rendered as text. Do not call a tool.
- Return evidence tagged `measured HTTP response` (actual status and sanitized headers/body) or `client action` (generated request with secrets redacted), never `simulated`. A 302 or callback proves OAuth progression, not permission to call MCP. A tool list proves only that this signed-in person received those tools.
- Unset configuration gives a 409 setup message. Gateway/network errors give bounded JSON errors and never blank or leak internal paths/secrets. Reset revokes local session state; it makes no tenant changes.

## Acceptance criteria

1. A test sends a chat message and gets the same deterministic reply every time; no LLM package, environment setting, or outbound model call exists.
2. A mocked CIMD gateway produces an authorize URL with the exact public client_id/redirect, `response_type=code`, and S256. Browser and API responses never contain a code verifier/access token/refresh token.
3. Callback + token exchange followed by initialize + notifications/initialized + tools/list shows measured evidence and a deterministic summary of tool names. Discovery CIMD/method/issuer/endpoint/refusal cannot be bypassed.
4. CIMD absent/false refuses before an authorize redirect; a wrong endpoint origin/path, http/private destination, redirecting discovery, oversized or malformed body, expired flow, token failure, MCP 401/403/404/500/timeout/malformed SSE all produce explicit JSON/UI error outcomes.
5. Concurrent chat submissions cannot race callback/token or issue a second authorization; repeated callbacks cannot redeem twice.
6. `node --test tests/agent-chat/*.test.ts`, `npx tsc --noEmit`, `npm run lint`, and `npm run build` pass with no new package.
7. Browser verification at desktop and 375px: deterministic messages, disabled in-flight composer, CIMD unavailable state, errors, reset, long tool names/descriptions, and no raw token. Preserve the pre-existing local `/servers` PF changes and verify PF callback compatibility with both flows.
8. **Live verification outstanding:** discovery now advertises CIMD and S256, but an owner-driven authorization returned to the callback without completing the local token exchange. A same-tab return flow is the next task; do not present this checkpoint as live-authorization-ready. Deployment still awaits separate owner approval after the live callback and read-only MCP verification.

## Unhappy paths

- Missing CIMD configuration/metadata, missing/expired OAuth credentials, wrong state, missing code, parser/body overflow, malicious metadata or tool text, unavailable upstream. No automatic retries that repeat token redemption or tool calls.
- Current live observation (2026-12-03): `opensearch22` and `opensearch-hitl` discovery did not advertise CIMD, although 2026-11-05 notes measured it on `opensearch22`. This is a live blocker, not evidence of failure of the implementation.

## Out of scope

LLM inference, agent access-key/federated-identity provisioning, dynamic client registration fallback, tools/call or state-changing calls, changing CIMD documents or tenant policy, changes to the CIMD lab's `pi.flow`/FloatingDialog, upstream push or public deployment.

## Protected / must not break

`app/servers/tabexplore.tsx` already contains owner-approved local endpoint, client identity and `/local-token` changes for the separate local PF tester; preserve those edits. They are not part of the agent-chat implementation. The shared callback must route only a `cimd-agent:<server-issued UUID>` popup to the agent API and preserve the existing PF stored-state branch for its named popup.Existing client.dev local metadata, callback scope and PingFederate token proxy; credentials remain user-entered. HTTPS trusted fronts, loopback-only local listening, exact origin/redirect/state/PKCE handling. Keep all changes local/uncommitted and do not add any credential to files or transcripts.

## Verification plan

Unit/HTTP tests first; typecheck, lint and production build; real browser with stubbed gateway, then owner sign-in for a CIMD-capable live gateway. Independent diff review before any merge. Do not use the unrelated CIMD worktree or alter its running container.
