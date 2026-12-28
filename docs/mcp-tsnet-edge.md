# Separate `tsnet` `:443` edge for scoped MCP

Optional, isolated Go `:443` private network transport in [`edge/tsnet-mcp/`](../edge/tsnet-mcp/). Log does not start it, standard Bun Log installs do not require Go, and running it never touches an existing host `tailscale serve` configuration, Funnel, or Log's `:4747` UI / `:4748` embed ports. It serves tailnet-enrolled MCP clients over a dedicated private `tsnet` node; vendor-cloud clients outside the tailnet still require an operator-approved external HTTPS transport into the [OAuth gateway](mcp-gateway.md).

## Topology

```text
External MCP client
  -> independent tsnet node (:443 TLS, dedicated hostname)
     -> 127.0.0.1:4750 (Log OAuth 2.1 RS gateway: scripts/mcp-gateway.ts)
        -> 127.0.0.1:4749 (Log scoped MCP listener: server/scoped-mcp.ts)
```

- Upstream is pinned strictly to `127.0.0.1:<upstreamPort>` (ports `4747` and `4748` are rejected at config load).
- Proxy environment variables and upstream `3xx` redirects are ignored/rejected.

## Hard deny-all allowlist

Every request is checked at the edge before reading the body or dialing loopback:

| Route | Mode | Allowed method | Other methods |
|---|---|---|---|
| `/.well-known/oauth-protected-resource` | `oauth-rs` | `GET` | `405 Allow: GET` |
| `/.well-known/oauth-protected-resource/mcp` | `oauth-rs` | `GET` | `405 Allow: GET` |
| `/mcp` | `oauth-rs`, `synthetic-bearer-canary` | `POST` | `405 Allow: POST` |
| All other paths (`/`, `/api/*`, `/health`, `/mcp/`, query strings, `..`, `%2e`, `%2f`, `%5c`) | any | denied (`404`) | denied (`404`) |

- Rejects `Origin` headers (`403`), inbound `Host` mismatches (`403`), and duplicate critical headers (`403`).
- Constructs a brand-new loopback request: strips `Origin`, `Cookie`, `X-Forwarded-*`, `Forwarded`, `X-Real-IP`, `X-Log-*`, and all `Mcp-*` headers by default (`forwardMcpProtocolHeaders: true` optionally forwards only single-valued, regex-validated `MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name` on `POST /mcp`, which `server/mcp-gateway.ts` also cross-checks against the JSON-RPC body).
- Pins the upstream `Host` header strictly from configuration.
- Enforces `32 KiB` request body cap (`413`), `1 MiB` response body cap (`502`), `application/json` without `Content-Encoding` on `POST /mcp` (`415`), `16 KiB` header cap, and tight read/write/upstream timeouts.

## Primary auth: OAuth 2.1 RS (JWKS + optional RFC 7662 introspection)

Primary authentication stays in `server/mcp-gateway.ts` + `server/mcp-resource-auth.ts` (`log.read` default, opt-in `log.write` / `log.events.webhook`, header-vs-JSON-RPC checks, and SSRF-hardened callbacks):

- **Default (`jwksUri`):** verifies short-lived `at+jwt` access tokens against the approved IdP's HTTPS JWKS.
- **Optional RFC 7662 introspection (`introspection`):** if an approved opaque-token IdP is chosen later, configure `introspection: { endpoint, clientId, clientSecret, profile?: "strict" | "tsidp" }` in the private gateway config:
  - `profile: "strict"` (default): enforces `active === true`, `iss`, single-string `aud === resource`, `sub` + `client_id` binding, `<= 1h` lifetime, `cnf === undefined`, and `scope` intersection with `client.scopes`.
  - `profile: "tsidp"` (opt-in for `tailscale/tsidp v0.0.23`): adapts to `tsidp`'s exact wire format (`aud: [client_id, ...resources]` string array and OIDC-only scopes `openid|email|profile|offline_access`). Requires `config.resource` in `aud` with every audience strictly in `{client_id, config.resource}`, requires `openid` + standard OIDC scopes only, advertises `scopes_supported: ["openid"]` in protected-resource metadata, and derives effective Log scopes (`log.read` default; opt-in `log.write`/`log.events.webhook`) strictly from operator-provisioned local `client.scopes` + `grantsFile`.
  - **`tsidp v0.0.23` operator prerequisites:** pre-register `client_id`/`client_secret` (DCR `/register` returns `401` over Funnel), grant the canonical MCP resource URL via tailnet ACL `tailscale.com/cap/tsidp`, and run user consent on a tailnet device (`/authorize` returns `401` over Funnel while `/token` and `/introspect` serve the client/RS).

## Explicit off-by-default synthetic-only canary mode

For a single-owner read-only synthetic canary (e.g. ChatGPT private custom MCP app `API key -> Bearer` and/or Claude Duet) before wiring a managed OAuth IdP, the edge supports an off-by-default `mode: "synthetic-bearer-canary"` targeting `127.0.0.1:4749`. **Never use this mode with real history, real user threads, or shared org-wide grants.**

All three controls are required:
1. Config sets `"mode": "synthetic-bearer-canary"`, `"syntheticOnlyAck": "SYNTHETIC_ONLY_SINGLE_OWNER_CANARY"`, and absolute paths to mode-`0600` `canaryStateFile` and backend `grantsFile`.
2. Process environment sets `LOG_MCP_EDGE_SYNTHETIC_BEARER=1` (clearing it returns `503` immediately).
3. `canaryStateFile` holds a top-level `enabled` kill-switch and 1–3 distinct synthetic principals (`{ enabled, app, tokenSha256, localToken, expiresAt }`, each with its own mandatory RFC 3339 TTL and never shared across apps). On every request (before and after upstream), the edge re-verifies `canaryStateFile` in constant time, enforces `expiresAt > now`, verifies `grantsFile` (read-only, non-archived, empty `send`, no `webhooks`, at most 2 synthetic threads), swaps the disposable bearer to the principal's local backend token, pins `Host: 127.0.0.1:4749`, and disables `/.well-known/*` (`404`). Deleting `canaryStateFile`, flipping top-level or per-principal `enabled: false`, or passing `expiresAt` revokes access immediately without restarting. When all TTLs expire or the edge receives `SIGINT`/`SIGTERM`, the process auto-shuts down, disables `canaryStateFile`, and removes every canary principal's grant from `grantsFile` so no local bearer grant outlives the canary. Never paste token values into chat or logs; hand off credentials locally on the host only.

## Local mock tests (zero tailnet calls)

```sh
cd edge/tsnet-mcp
go test -v -race ./...
```

And for the OAuth RS gateway (including RFC 7662 opaque introspection):

```sh
node --test server/mcp-resource-auth.test.ts server/mcp-gateway.test.ts
```

## Optional `tsnet` `:443` build (only after operator approval)

`edge/tsnet-mcp` keeps `go.mod` dependency-free for local tests. When an operator approves provisioning an independent `tsnet` hostname and authkey:

```sh
cd edge/tsnet-mcp
go get tailscale.com/tsnet
go build -tags tsnet -o tsnet-mcp-edge .
./tsnet-mcp-edge -config /absolute/private/mcp-tsnet-edge.json
```

See [mcp-tsnet-edge.example.json](mcp-tsnet-edge.example.json) for a sanitized config template (set file mode `0600` outside every repository).
