# Isolated Synthetic MCP Canary & Edge Proxy

Pure TypeScript/Node fail-closed edge reverse-proxy (`server/mcp-edge.ts`) and isolated synthetic canary harness (`scripts/mcp-synthetic-canary.ts`) built to sit behind a dedicated userspace `tailscaled` `:443` Funnel node without touching live Log (`:4747`), live scoped MCP (`:4749`), real SQLite history, or existing `Tailscale.app` Serve bindings.

## Edge guarantees (`server/mcp-edge.ts`)

- **Hard deny-all allowlist:** admits only `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-protected-resource/mcp` (OAuth RS mode only; `404` in synthetic canary mode), and `POST /mcp`. Every other path (`/`, `/api/*`, `/health`, `/mcp/`, query strings, `..`, `%2e`, `%2f`, `%5c`) returns `404` at the edge; wrong methods return `405` with `Allow`.
- **Header & Host hygiene:** rejects `Origin` (`403`), host mismatch (`403`), and duplicate critical headers (`403`); constructs a fresh loopback request stripping `Origin`, `Cookie`, `X-Forwarded-*`, `Forwarded`, `X-Real-IP`, `X-Log-*`, and all `Mcp-*` headers by default (`forwardMcpProtocolHeaders: true` optionally forwards only regex-validated `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` on `POST /mcp`). Pins `Host` strictly from config.
- **Bounds:** `32 KiB` request cap (`413`), `1 MiB` response cap (`502`), rejects `Content-Encoding` and non-JSON `Content-Type` on `POST /mcp` (`415`), refuses `3xx` redirects (`502`), and enforces `10 s` upstream timeout (`502`).
- **Two modes:**
  - `oauth-rs` (default): proxies strictly to `127.0.0.1:4750` (PR #12 OAuth 2.1 RS gateway -> `127.0.0.1:4749`). Rejects ports `4747` and `4748`.
  - `synthetic-bearer-canary` (explicit opt-in only): requires `LOG_MCP_EDGE_SYNTHETIC_BEARER=1`, `syntheticOnlyAck: "SYNTHETIC_ONLY_CANARY_NO_REAL_DATA"`, mode-`0600` per-principal TTL state, and isolated synthetic grants. **Never use with real history or shared org-wide grants.**

## Run the isolated synthetic canary (local only)

```sh
LOG_MCP_EDGE_SYNTHETIC_BEARER=1 bun scripts/mcp-synthetic-canary.ts start \
  --state-dir /absolute/private/canary-state \
  --hostname mcp-canary.example.ts.net \
  --edge-port 4760 \
  --backend-port 4761 \
  --ttl-minutes 30
```

- Creates a dedicated temp SQLite DB with one synthetic thread (`Synthetic MCP Canary`) and three distinct disposable mode-`0600` principals (`dot-canary`, `duet-canary`, `muse-canary`).
- Never prints token values to stdout or logs; inspect locally on the host via `<stateDir>/tokens.private.json` (mode `0600`) only.
- Auto-shuts down on TTL expiry (`--ttl-minutes`), disables `canary-state.json`, clears `mcp-grants.json` to `[]`, and deletes `tokens.private.json`.

## Instant revoke / stop / rollback

- **Revoke one principal immediately (no restart):**
  ```sh
  bun scripts/mcp-synthetic-canary.ts revoke --state-dir /absolute/private/canary-state --app dot-canary
  ```
- **Revoke all principals, wipe grants/tokens, and stop the canary:**
  ```sh
  bun scripts/mcp-synthetic-canary.ts revoke --state-dir /absolute/private/canary-state
  ```
- **Check non-secret status:**
  ```sh
  bun scripts/mcp-synthetic-canary.ts status --state-dir /absolute/private/canary-state
  ```
- **Disable external Funnel ingress on the isolated node (if enabled later):**
  ```sh
  /opt/homebrew/bin/tailscale --socket /absolute/private/ts-canary/tailscaled.sock funnel reset
  ```

## Local fail-closed tests

```sh
node --test server/mcp-edge.test.ts
bun run check
bash scripts/check-public.sh
```
