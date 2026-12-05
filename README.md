# Client ID Metadata Documents Microsite

This repository contains a public-facing website that showcases [OAuth Client ID Metadata Documents](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/). The website explains how CIMD works for servers and for clients, and contains tools to validate your server/client implementations.

## Local Development

```bash
nvm use
npm install
npm run dev
```

Visit `http://localhost:3000` to see the site. Development and CI use Node.js 24 or later.

## Agent workbench deployment

`/agent-chat` is an opt-in local/single-server demonstration. Its OAuth and MCP state is held only in server memory, so it requires exactly **one persistent Node.js process**, not a multi-instance or ephemeral/serverless deployment. Configure `CIMD_GATEWAY_URL` to an owner-approved HTTPS gateway application. With no gateway configured, agent requests fail closed without contacting an identity provider.

Set `CIMD_GATEWAY_ALLOWED_ORIGINS` only to a comma-separated allowlist of explicitly approved HTTPS gateway origins if discovery uses an alternate gateway hostname. Use the public CIMD document `https://client.dev/oauth/metadata.json` and callback `https://client.dev/oauth/callback`; no client secret is configured.

The agent uses PKCE S256 and permits only MCP initialization and read-only tool listing. It does not invoke tools. Fresh live-browser authorization and read-only MCP verification remain required before deployment. The machine-specific PingFederate tester settings and local HTTPS routing are not part of the public branch.
