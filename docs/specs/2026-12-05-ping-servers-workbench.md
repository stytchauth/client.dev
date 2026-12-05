# Ping servers workbench spec

**Status:** building; live success verification pending **Owner:** Curtis **Tier:** 2 — live OAuth/MCP gateway

## Goal

Replace `/servers` on our fork with a Ping-oriented, three-step gateway workbench rather than a generic OAuth tester. Verify the complete owner-driven same-tab sign-in and read-only MCP path locally, then publish it for production review. Preserve the original generic OAuth/PKCE tester at `/servers/upstream`.

## Acceptance criteria

1. `/servers` presents exactly the ordered actions **Connect**, **Return from sign-in / inspect tools**, **Reset**, with connection state and measured gateway/MCP evidence. `/servers/upstream` retains the original discovery/OAuth tester.
2. Connect validates RFC 8414 discovery, CIMD and S256 before navigating in the current tab. Its URL uses the configured client document and callback only; no new client, scope, tenant, door, or credential is created.
3. `sessionStorage` holds only the server-generated UUID flow marker and a non-sensitive return-page target. The callback POSTs the authorization response directly to the server with the HttpOnly session cookie, uses no `window.name` or opener, and offers the corresponding **Return to gateway workbench** or **Return to agent chat** action (with an explicit return link after refusal). OAuth and MCP session availability additionally requires the HTTPS front to forward the request path as well as its trusted host/protocol headers. The fixed client.dev callback success in the live path remains pending deployment or another explicit request-routing approval; a forced denial alone cannot demonstrate token exchange success.
4. A successful same-session callback followed by a server status check auto-requests read-only tool listing. A read-only status response contains no authorization code, PKCE verifier, token, credentials, upstream instructions, or internal network address.
5. Wrong, missing, expired, or replayed flow markers and wrong browser sessions are refused; no MCP call occurs. Expired tokens cannot show stale tools. Reset permits no in-flight reset and uses a fresh server-held anonymous session.
6. Only `initialize`, `notifications/initialized`, and `tools/list` may be requested. Tool output is untrusted text, long metadata does not overflow, and nothing provides `tools/call`.
7. A real browser verifies desktop/mobile layout, echo, Reset, and a fresh owner sign-in/read-only return using visible Chrome. UI scans use focus-area-qualified evidence; a failed check is fixed and rerun.

## Unhappy paths

- No gateway configuration, absent CIMD, invalid issuer/endpoints, unsafe network target, HTTP/JSON failure, DNS/header/body timeout, or redirect is labeled as a failed real request; never simulated success.
- Denied sign-in, missing/replayed callback state, absent or expired session, cancelled flow, popup-only script assumptions, refresh/double return, duplicate Connect/Tools, and concurrent reset are explicit and bounded.
- Malformed, oversize, hostile or empty tool metadata is text-only and bounded; failed or hostile responses contain no credential leak.

## Out of scope

- No LLM/chat reasoning, dynamic registration, new dependencies, credentials, agent/key/door/grant/scope/tenant/DNS changes, or MCP tools/call.
- No serverless/multi-instance support: OAuth and MCP state requires exactly one persistent Node process; a shared store would be a separate scope.
- No automatic upstream merge or production deployment. Maintainer authorization, CI, external production gateway configuration, and explicit go-ahead are still required.

## Protected / must not break

- Fixed `https://client.dev/oauth/metadata.json` and `https://client.dev/oauth/callback`, same-site HttpOnly cookie, server-side state/verifier/token/code redemption, strict S256 and issuer match, public network allowlisting, bounded data, redaction, request origins.
- Old generic tester, its `oauth_flow_state` localStorage marker and popup/postMessage delivery, and the original public metadata. `/agent-chat` receives the same callback repair but remains a separate fixed-command page. The baseline tester contains no `response_mode=pi.flow` setting, so this change adds none.

## Verification plan

- Add server tests for status/redaction.session isolation plus browser callback tests using in-app page tests or equivalent deterministic assertions; retain all existing fixtures/guards and Node 24 CI.
- Run full tests, TypeScript, ESLint, Prettier, build, and diff check. Restart only the identified worktree production process without killing unrelated servers or exposing environment values.
- Use owner-visible Chrome at `https://local.ping-devops.com:5251/servers`; check fresh connect, real owner authorization, exact callback POST/status flow, read-only initialization/list, redacted evidence, Reset and the legacy tester. No consumed code is retried or printed.
- **2026-12-05 live checkpoint:** a fresh browser authorization reached the fixed `client.dev/oauth/callback`, but production still served the old callback and reported missing legacy state. No successful exchange or live MCP initialization/list has been observed; the consumed code was not replayed, and no credentials were inspected. Approved local-only routing was attempted without terminating PingOne TLS, but trusted local serving of the fixed `client.dev` origin is not possible without its private key or an owner-controlled routing facility. A disposable Nginx listener was removed; TLS verification was never disabled, and production/DNS/tenant settings were unchanged. Production callback deployment or explicitly approved owner-controlled routing is required to finish live success verification.
- Publish the fork branch after real-browser verification and independent diff review; no production merge until owner says go after CI/host requirements are satisfied.
