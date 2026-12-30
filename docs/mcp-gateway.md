# Scoped MCP OAuth gateway

Local desktop clients use loopback `127.0.0.1:4749/mcp`; tailnet clients can use the isolated [`tsnet` edge](mcp-tsnet-edge.md); vendor-cloud clients outside the tailnet require an operator-approved external HTTPS transport plus OAuth 2.1 verification here (a URL reachable in a local tailnet browser does not prove a vendor cloud can reach the tailnet).

This optional Node process listens on IPv4 loopback. Log does not start it. It accepts OAuth access tokens, maps each verified client and subject pair to a separate existing local grant and sends a fresh POST to the [scoped listener](scoped-mcp.md). The public OAuth token stays at the gateway. The local credential stays on the host. The default example is deliberately unusable until provisioned. Read-only (`log.read`) is the default; write follow-ups (`log.write`) and webhook subscriptions (`log.events.webhook`) are opt-in per client binding and require matching OAuth token scopes plus backend host flags and grants.

The gateway forwards an allowlist of scoped tools. Owner controls, direct job submission, attachment downloads and the legacy `job_events_poll` tool are outside that allowlist. A successful local test establishes only local behavior. Check client discovery, network reachability and the first authorized read separately.

## Run the isolated canary

From a clean checkout with Node 26 and Bun 1.4.5, run

```sh
bun install --frozen-lockfile --ignore-scripts
node --test server/mcp-resource-auth.test.ts server/mcp-gateway.test.ts
```

These tests create disposable fixtures, including two private bindings, ephemeral signing keys, a loopback HTTP JWKS endpoint and a real scoped Log HTTP listener. They exercise access-token verification, 401 discovery, legacy initialize, modern server/discover, tools/list, thread_tree, scoped polling, revocation during a read, denied methods and limits. Only the tests inject a local HTTP key source. No live grant, model credentials or external callback is needed.

## Obtain approval before connecting a real client

1. Choose the dedicated canonical HTTPS resource ending in /mcp and approve its transport. Prefer an authorized [OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) for eligible workspaces. [Claude remote connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) require an eligible enterprise tunnel or a reachable HTTPS endpoint. Tailnet access on a laptop alone does not establish cloud access. An operator must verify that the transport preserves the canonical Host, supports the metadata paths, and presents the same OAuth resource to the client. Do not disable Host validation to compensate for a rewrite.
2. Approve an existing managed OAuth issuer and a distinct authorization-code client with PKCE S256 per connection. Publish issuer discovery, authorization and token endpoints and HTTPS JWKS. Configure the exact HTTPS resource as the API audience, honor the resource parameter on authorization and token requests, and grant only log.read for the canary. Require user authentication and consent. Disable client credentials for this API. Follow the [MCP authorization spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
3. Issue short-lived signed access tokens with typ at+jwt, RS256 or ES256, exact iss, one string aud equal to the resource, integer iat and exp at most one hour apart, stable user sub, client_id and space-separated scope containing log.read. Opaque tokens require an explicitly configured RFC 7662 HTTPS `introspection` endpoint (`{ endpoint, clientId, clientSecret, profile?: "strict" | "tsidp" }`). The default `"strict"` profile enforces the same `active`, `iss`, single-string `aud`, `sub`, `client_id`, `<= 1h` TTL, and `scope` checks. Opt-in `profile: "tsidp"` supports `tailscale/tsidp v0.0.23` (`aud: [client_id, resource]` strictly in `{client_id, resource}`, `openid`-only standard OIDC scopes, `scopes_supported: ["openid"]`, Log scopes derived strictly from local `client.scopes` + `grantsFile`; requires pre-registered `client_id`/`client_secret`, ACL `tailscale.com/cap/tsidp` resource grant, and tailnet-only `/authorize` since `tsidp` returns `401` on `/authorize` and `/register` over Funnel). ID tokens, azp-only profiles, multi-audience tokens (outside `tsidp`'s `{client_id, resource}` check) and proof-bound tokens are unsupported. An existing Auth0 tenant is one candidate. Check [resource parameter compatibility and issuer responses](https://auth0.com/docs/quickstart/mcp/mcp-sdk-javascript) and the [RFC 9068 token profile](https://auth0.com/docs/secure/tokens/access-tokens/access-token-profiles). Verify a single audience without extra userinfo scopes. Do not change shared tenant defaults without approval.
4. In ChatGPT Plugins choose **+ → Add custom MCP server**, select the approved connection, and choose OAuth. Register the **exact redirect URI shown** in the management page. [OpenAI callback modes](https://developers.openai.com/plugins/build/auth) depend on issuer identification. For a predefined Claude client, register https://claude.ai/api/mcp/auth_callback and choose **Your own OAuth client**. Client secrets belong in the approved client setup, never in the gateway. Use a distinct registration for each identity even when accounts share an issuer. If a service cannot provide distinguishable client IDs, leave it disconnected. A display name or prompt is not an identity.
5. Approve one local read-only grant restricted to a synthetic thread. Use a dedicated high-entropy bearer through the host's secret provisioning process. Keep only its SHA-256 digest in the backend grant. Keep send empty, archived false and webhooks absent. Distinct apps must have distinct tokens. No active user data is needed for this test.

## Start privately on the backend host

Copy [the template](mcp-gateway.example.json) outside every repository into a private directory. Use the absolute grants file of the intended listener. Fill the private copy through the host's secret tooling and set file mode 0600. Use a regular, single-link file owned by the process user. Never paste tokens in chat, command arguments or logs. There is space for up to three separate clients. The trusted issuer and JWKS URL are operator inputs and never come from an incoming token. Restart the gateway after changing the config. To revoke immediately remove the corresponding backend grant.

```sh
node scripts/mcp-gateway.ts "$HOME/.config/log/mcp-gateway.json"
```

The template uses gateway port 4750 and backend 4749. The only backend destination is http://127.0.0.1:4749/mcp with that configuration. Never point a tunnel at the UI, ACP or local bearer listener. Do not permit proxy access logs to record headers, bodies or tool results. The gateway disallows browser Origin headers, redirects and other paths. It bounds requests to 32 KiB, responses to 1 MiB and calls to 10 seconds. Rate limits are 240 requests per minute overall and 60 per app with a one-minute burst.

By default each client binding has `scopes: ["log.read"]`, allowing an explicit set of read tools, discovery, initialization, ping and read-only event listing and polling; backend grants with `send` or `webhooks` are rejected on read-only bindings. Operators may opt a specific client binding into `log.write` (`message_submit`, `message_status`) and/or `log.events.webhook` (`events/subscribe`, `events/unsubscribe`). Every privileged call requires both the gateway binding's opt-in scope and the verified JWT's `scope` claim (missing scope returns HTTP 403 with `WWW-Authenticate: Bearer ..., error="insufficient_scope"`), in addition to the backend host env flags (`LOG_MCP_FOLLOW_UP=1`, `LOG_MCP_EVENTS=1`, `LOG_MCP_WEBHOOKS=1`) and backend per-app grants. Protected resource metadata advertises only the scopes configured across the gateway's bindings.

For [Usage by thread](scoped-mcp.md#usage-by-thread), add `log.usage.read` alongside `log.read` on the binding and grant the corresponding token scope. The tsidp profile derives these permissions from the binding. The local grant must separately list eligible IDs in `usage` and `threads`. The gateway rejects a binding that omits the Usage permission when its backend grants Usage. Synthetic bearer canaries cannot carry Usage grants.

## First-call acceptance

Before routing anything, substitute the configured Host below. Both requests use the gateway port. The first must return 200 and identify exactly the expected resource and issuer. The second must return 401 with a Bearer resource_metadata challenge and log.read.

```sh
curl -i -H 'Host: mcp.example.com' http://127.0.0.1:4750/.well-known/oauth-protected-resource/mcp
curl -i -X POST -H 'Host: mcp.example.com' http://127.0.0.1:4750/mcp
```

After explicit transport approval, route only POST /mcp and GET /.well-known/oauth-protected-resource with and without the /mcp suffix (see the optional isolated [`tsnet` `:443` edge wrapper](mcp-tsnet-edge.md) for a separate deny-all edge node). Require a trusted HTTPS edge that preserves the canonical Host, Authorization, Accept, Content-Type, and (only when modern Events are enabled) MCP-Protocol-Version, Mcp-Method and Mcp-Name. Do not forward any other local service. Verify discovery through the chosen transport before consent.

In the [ChatGPT plugin flow](https://developers.openai.com/plugins/deploy/connect-chatgpt), review the target host and scope, create the private plugin, authenticate as the approved subject, and check that exactly six tools appear. In a new conversation select that plugin and ask “Call thread_tree once without archived threads. Return only the IDs.” Expect exactly the synthetic ID. Never use a real thread as a negative fixture. Remove the probe grant, repeat the call, and require rejection before restoring any access. Stop the process and disable its route for rollback. Confirm each additional connector independently before assigning data.
