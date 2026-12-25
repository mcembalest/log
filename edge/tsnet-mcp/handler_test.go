package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func loopbackPort(t *testing.T, srv *httptest.Server) int {
	t.Helper()
	return srv.Listener.Addr().(*net.TCPAddr).Port
}

func shaHex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func writePrivateJSON(t *testing.T, path string, v any) {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestConfigValidationAndPermissions(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "edge.json")
	writePrivateJSON(t, cfgPath, Config{Hostname: "mcp-edge.example.ts.net"})

	cfg, err := LoadConfig(cfgPath, func(string) string { return "" })
	if err != nil {
		t.Fatalf("expected valid default config: %v", err)
	}
	if cfg.Mode != ModeOAuthRS || cfg.UpstreamPort != DefaultOAuthRSPort {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if cfg.PinnedUpstreamHost() != "mcp-edge.example.ts.net" {
		t.Fatalf("unexpected pinned host: %q", cfg.PinnedUpstreamHost())
	}

	// Non-0600 permissions must fail closed.
	if err := os.Chmod(cfgPath, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadConfig(cfgPath, func(string) string { return "" }); err == nil {
		t.Fatal("expected mode-0644 config to fail")
	}

	// Forbidden ports (Log UI 4747, embed 4748, privileged <1024) and bad hostnames must fail.
	for _, bad := range []Config{
		{Hostname: "mcp-edge.example.ts.net", UpstreamPort: 4747},
		{Hostname: "mcp-edge.example.ts.net", UpstreamPort: 4748},
		{Hostname: "mcp-edge.example.ts.net", UpstreamPort: 80},
		{Hostname: "localhost"},
		{Hostname: "mcp.example:443"},
		{Hostname: "mcp-edge.example.ts.net", Mode: ModeSyntheticCanary},
	} {
		if err := bad.NormalizeAndValidate(func(string) string { return "" }); err == nil {
			t.Fatalf("expected invalid config to fail: %+v", bad)
		}
	}
}

func TestDenyAllAllowlistAndHeaderStripping(t *testing.T) {
	var upstreamHits atomic.Int32
	var lastReq struct {
		method string
		path   string
		host   string
		header http.Header
		body   string
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		lastReq.method = r.Method
		lastReq.path = r.URL.Path
		lastReq.host = r.Host
		lastReq.header = r.Header.Clone()
		b, _ := io.ReadAll(r.Body)
		lastReq.body = string(b)

		if strings.HasPrefix(r.URL.Path, PathWellKnownRoot) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"resource":"https://mcp-edge.example.ts.net/mcp"}`))
			return
		}
		if r.Header.Get("Authorization") == "" {
			w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="https://mcp-edge.example.ts.net/.well-known/oauth-protected-resource/mcp", scope="log.read"`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"ok":true}}`))
	}))
	defer upstream.Close()

	cfg := Config{
		Hostname:     "mcp-edge.example.ts.net",
		Mode:         ModeOAuthRS,
		UpstreamPort: loopbackPort(t, upstream),
	}
	h, err := NewHandler(cfg, Options{Getenv: func(string) string { return "" }})
	if err != nil {
		t.Fatal(err)
	}
	edge := httptest.NewServer(h)
	defer edge.Close()

	send := func(method, rawTarget string, headers map[string]string, body string) *http.Response {
		req, err := http.NewRequest(method, edge.URL+rawTarget, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Host = "mcp-edge.example.ts.net"
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	// 1. Disallowed paths and traversal / query tricks must 404 at the edge without touching upstream.
	for _, path := range []string{
		"/",
		"/api/health",
		"/api/threads",
		"/health",
		"/mcp/",
		"/mcp/extra",
		"/mcp?token=leak",
		"/mcp/%2e%2e/api/health",
		"/..%2fmcp",
		"/.well-known/openid-configuration",
		"/.well-known/oauth-protected-resource/mcp/",
		"/.well-known/oauth-protected-resource?x=1",
	} {
		resp := send(http.MethodGet, path, nil, "")
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("path %q: want 404, got %d", path, resp.StatusCode)
		}
	}

	// 2. Disallowed methods on allowed paths must 405 with Allow header without touching upstream.
	for _, tc := range []struct {
		method string
		path   string
		allow  string
	}{
		{http.MethodPost, PathWellKnownRoot, "GET"},
		{http.MethodPost, PathWellKnownMCP, "GET"},
		{http.MethodGet, PathMCP, "POST"},
		{http.MethodPut, PathMCP, "POST"},
		{http.MethodDelete, PathMCP, "POST"},
		{http.MethodOptions, PathMCP, "POST"},
	} {
		resp := send(tc.method, tc.path, map[string]string{"Content-Type": "application/json"}, `{}`)
		resp.Body.Close()
		if resp.StatusCode != http.StatusMethodNotAllowed || resp.Header.Get("Allow") != tc.allow {
			t.Fatalf("%s %s: want 405 Allow:%s, got %d Allow:%q", tc.method, tc.path, tc.allow, resp.StatusCode, resp.Header.Get("Allow"))
		}
	}

	// 3. Origin and wrong Host must 403 at edge without touching upstream.
	respOrigin := send(http.MethodPost, PathMCP, map[string]string{
		"Origin":       "https://evil.example",
		"Content-Type": "application/json",
	}, `{}`)
	respOrigin.Body.Close()
	if respOrigin.StatusCode != http.StatusForbidden {
		t.Fatalf("Origin: want 403, got %d", respOrigin.StatusCode)
	}

	reqBadHost, _ := http.NewRequest(http.MethodGet, edge.URL+PathWellKnownMCP, nil)
	reqBadHost.Host = "other.example.ts.net"
	respBadHost, err := http.DefaultClient.Do(reqBadHost)
	if err != nil {
		t.Fatal(err)
	}
	respBadHost.Body.Close()
	if respBadHost.StatusCode != http.StatusForbidden {
		t.Fatalf("bad Host: want 403, got %d", respBadHost.StatusCode)
	}

	if upstreamHits.Load() != 0 {
		t.Fatalf("upstream must never be contacted on edge rejections, got %d hits", upstreamHits.Load())
	}

	// 4. Allowed GET /.well-known/* strips Authorization, forwarding, Cookie, and ALL Mcp-* headers.
	for _, wk := range []string{PathWellKnownRoot, PathWellKnownMCP} {
		resp := send(http.MethodGet, wk, map[string]string{
			"Authorization":        "Bearer should-not-forward",
			"X-Forwarded-For":      "1.2.3.4",
			"X-Forwarded-Host":     "spoof.example",
			"Forwarded":            "for=1.2.3.4",
			"X-Real-IP":            "1.2.3.4",
			"X-Log-App":            "spoof",
			"Cookie":               "session=secret",
			"MCP-Protocol-Version": "2026-07-28",
			"Mcp-Method":           "tools/call",
			"Mcp-Name":             "thread_tree",
			"Mcp-Session-Id":       "spoofed-session",
		}, "")
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s: want 200, got %d", wk, resp.StatusCode)
		}
		if lastReq.host != "mcp-edge.example.ts.net" {
			t.Fatalf("pinned host mismatch: %q", lastReq.host)
		}
		for _, stripped := range []string{
			"Authorization", "Origin", "X-Forwarded-For", "X-Forwarded-Host", "Forwarded",
			"X-Real-Ip", "X-Log-App", "Cookie", "Mcp-Protocol-Version", "Mcp-Method", "Mcp-Name", "Mcp-Session-Id",
		} {
			if got := lastReq.header.Get(stripped); got != "" {
				t.Fatalf("GET %s leaked header %s=%q", wk, stripped, got)
			}
		}
	}

	// 5. Allowed POST /mcp strips spoofed forwarding and ALL Mcp-* headers by default, preserves 401 WWW-Authenticate.
	resp401 := send(http.MethodPost, PathMCP, map[string]string{"Content-Type": "application/json"}, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	resp401.Body.Close()
	if resp401.StatusCode != http.StatusUnauthorized || !strings.Contains(resp401.Header.Get("WWW-Authenticate"), "resource_metadata=") {
		t.Fatalf("expected 401 with resource_metadata challenge, got %d %q", resp401.StatusCode, resp401.Header.Get("WWW-Authenticate"))
	}

	respOK := send(http.MethodPost, PathMCP, map[string]string{
		"Authorization":        "Bearer oauth-token-value-1234567890",
		"Content-Type":         "application/json",
		"Accept":               "application/json, text/event-stream",
		"X-Forwarded-For":      "10.0.0.9",
		"X-Forwarded-Proto":    "http",
		"Forwarded":            "for=10.0.0.9",
		"X-Log-App":            "beta",
		"Cookie":               "a=b",
		"MCP-Protocol-Version": "2026-07-28",
		"Mcp-Method":           "tools/call",
		"Mcp-Name":             "thread_tree",
		"Mcp-Session-Id":       "spoofed",
	}, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"thread_tree"}}`)
	respOK.Body.Close()
	if respOK.StatusCode != http.StatusOK {
		t.Fatalf("POST /mcp: want 200, got %d", respOK.StatusCode)
	}
	for _, stripped := range []string{
		"Origin", "X-Forwarded-For", "X-Forwarded-Proto", "Forwarded", "X-Log-App", "Cookie",
		"Mcp-Protocol-Version", "Mcp-Method", "Mcp-Name", "Mcp-Session-Id",
	} {
		if got := lastReq.header.Get(stripped); got != "" {
			t.Fatalf("POST /mcp leaked header %s=%q", stripped, got)
		}
	}
	if lastReq.header.Get("Authorization") != "Bearer oauth-token-value-1234567890" {
		t.Fatalf("expected Authorization forwarded to OAuth RS, got %q", lastReq.header.Get("Authorization"))
	}
}

func TestOptInModernMcpProtocolHeadersAndBodyTimeoutLimits(t *testing.T) {
	var mu sync.Mutex
	var seenHeaders http.Header
	var mode atomic.Int32 // 0=ok, 1=redirect, 2=slow, 3=oversize
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seenHeaders = r.Header.Clone()
		mu.Unlock()
		switch mode.Load() {
		case 1:
			w.Header().Set("Location", "http://127.0.0.1:4747/api/health")
			w.WriteHeader(http.StatusFound)
		case 2:
			select {
			case <-r.Context().Done():
				return
			case <-time.After(250 * time.Millisecond):
			}
			w.WriteHeader(http.StatusOK)
		case 3:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(strings.Repeat("x", MaxResponseBodyBytes+10)))
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{}}`))
		}
	}))
	defer upstream.Close()

	cfg := Config{
		Hostname:                  "mcp-edge.example.ts.net",
		Mode:                      ModeOAuthRS,
		UpstreamPort:              loopbackPort(t, upstream),
		UpstreamHost:              "127.0.0.1:4750",
		ForwardMcpProtocolHeaders: true,
	}
	h, err := NewHandler(cfg, Options{
		Getenv:          func(string) string { return "" },
		UpstreamTimeout: 80 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	edge := httptest.NewServer(h)
	defer edge.Close()

	post := func(headers map[string]string, body string) *http.Response {
		req, _ := http.NewRequest(http.MethodPost, edge.URL+PathMCP, strings.NewReader(body))
		req.Host = "mcp-edge.example.ts.net:443"
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	// Validated modern MCP headers pass when opted in; arbitrary Mcp-* and bad values are still dropped.
	resp := post(map[string]string{
		"Content-Type":         "application/json",
		"MCP-Protocol-Version": "2026-07-28",
		"Mcp-Method":           "tools/call",
		"Mcp-Name":             "thread_tree",
		"Mcp-Session-Id":       "never-forward",
	}, `{}`)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("want 200, got %d", resp.StatusCode)
	}
	mu.Lock()
	gotHeaders := seenHeaders.Clone()
	mu.Unlock()
	if gotHeaders.Get("Mcp-Protocol-Version") != "2026-07-28" ||
		gotHeaders.Get("Mcp-Method") != "tools/call" ||
		gotHeaders.Get("Mcp-Name") != "thread_tree" ||
		gotHeaders.Get("Mcp-Session-Id") != "" {
		t.Fatalf("unexpected forwarded MCP headers: %+v", gotHeaders)
	}

	// Oversized body (>32 KiB) returns 413 at edge.
	resp413 := post(map[string]string{"Content-Type": "application/json"}, strings.Repeat("a", MaxRequestBodyBytes+1))
	resp413.Body.Close()
	if resp413.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversize body: want 413, got %d", resp413.StatusCode)
	}

	// Content-Encoding and non-JSON Content-Type return 415 at edge.
	respEnc := post(map[string]string{"Content-Type": "application/json", "Content-Encoding": "gzip"}, `{}`)
	respEnc.Body.Close()
	if respEnc.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("Content-Encoding: want 415, got %d", respEnc.StatusCode)
	}
	respCT := post(map[string]string{"Content-Type": "text/plain"}, `{}`)
	respCT.Body.Close()
	if respCT.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("text/plain: want 415, got %d", respCT.StatusCode)
	}

	// Upstream 302 redirect, slow timeout, and >1 MiB response all fail closed with 502.
	for _, m := range []int32{1, 2, 3} {
		mode.Store(m)
		r := post(map[string]string{"Content-Type": "application/json"}, `{}`)
		r.Body.Close()
		if r.StatusCode != http.StatusBadGateway {
			t.Fatalf("upstream fault mode %d: want 502, got %d", m, r.StatusCode)
		}
	}
}

func TestSyntheticBearerCanaryKillSwitchAndInstantRevocation(t *testing.T) {
	dir := t.TempDir()
	canaryFile := filepath.Join(dir, "canary.json")
	grantsFile := filepath.Join(dir, "mcp-grants.json")

	tokenA := "synth_loggpt_canary_token_0123456789abcdef"
	localA := strings.Repeat("a", 64)
	tokenB := "synth_duet_canary_token_fedcba987654321000"
	localB := strings.Repeat("b", 64)
	futureExp := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	pastExp := time.Now().Add(-time.Minute).UTC().Format(time.RFC3339)

	writeState := func(enabled bool, aEnabled, bEnabled bool, bExp string) {
		writePrivateJSON(t, canaryFile, CanaryState{
			Enabled: enabled,
			Principals: []CanaryPrincipal{
				{Enabled: aEnabled, App: "loggpt-synth", TokenSHA256: shaHex(tokenA), LocalToken: localA, ExpiresAt: futureExp},
				{Enabled: bEnabled, App: "duet-synth", TokenSHA256: shaHex(tokenB), LocalToken: localB, ExpiresAt: bExp},
			},
		})
	}
	writeState(true, true, true, futureExp)
	writePrivateJSON(t, grantsFile, []backendGrant{
		{App: "loggpt-synth", SHA256: shaHex(localA), Threads: []int{999991}},
		{App: "duet-synth", SHA256: shaHex(localB), Threads: []int{999991}},
	})

	var mu sync.Mutex
	var seenHost, seenAuth string
	var revokeMidFlight atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seenHost = r.Host
		seenAuth = r.Header.Get("Authorization")
		mu.Unlock()
		if revokeMidFlight.Load() {
			writeState(true, false, true, futureExp)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"threads":[999991]}}`))
	}))
	defer upstream.Close()

	port := loopbackPort(t, upstream)
	cfg := Config{
		Hostname:         "mcp-canary.example.ts.net",
		Mode:             ModeSyntheticCanary,
		UpstreamPort:     port,
		SyntheticOnlyAck: SyntheticCanaryAck,
		CanaryStateFile:  canaryFile,
		GrantsFile:       grantsFile,
	}

	// Kill-switch unset -> NewHandler refuses to start.
	if _, err := NewHandler(cfg, Options{Getenv: func(string) string { return "" }}); err == nil {
		t.Fatal("expected canary mode without env kill-switch to refuse startup")
	}

	killSwitch := "1"
	h, err := NewHandler(cfg, Options{Getenv: func(k string) string {
		if k == SyntheticCanaryEnv {
			return killSwitch
		}
		return ""
	}})
	if err != nil {
		t.Fatalf("canary mode init failed: %v", err)
	}
	edge := httptest.NewServer(h)
	defer edge.Close()

	call := func(method, path, auth string) *http.Response {
		req, _ := http.NewRequest(method, edge.URL+path, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		req.Host = "mcp-canary.example.ts.net"
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
		}
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	// Well-known OAuth metadata must be disabled (404) in canary mode.
	wk := call(http.MethodGet, PathWellKnownMCP, "")
	wk.Body.Close()
	if wk.StatusCode != http.StatusNotFound {
		t.Fatalf("canary mode well-known: want 404, got %d", wk.StatusCode)
	}

	// Wrong disposable token -> 401.
	bad := call(http.MethodPost, PathMCP, "Bearer wrong_disposable_token_0123456789")
	bad.Body.Close()
	if bad.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong token: want 401, got %d", bad.StatusCode)
	}

	// Each distinct disposable principal swaps to its own localToken and pins loopback Host.
	okA := call(http.MethodPost, PathMCP, "Bearer "+tokenA)
	okA.Body.Close()
	if okA.StatusCode != http.StatusOK {
		t.Fatalf("valid principal A: want 200, got %d", okA.StatusCode)
	}
	mu.Lock()
	gotAuthA, gotHostA := seenAuth, seenHost
	mu.Unlock()
	if gotAuthA != "Bearer "+localA || !strings.HasPrefix(gotHostA, "127.0.0.1:") {
		t.Fatalf("principal A swap mismatch: auth=%q host=%q", gotAuthA, gotHostA)
	}

	okB := call(http.MethodPost, PathMCP, "Bearer "+tokenB)
	okB.Body.Close()
	if okB.StatusCode != http.StatusOK {
		t.Fatalf("valid principal B: want 200, got %d", okB.StatusCode)
	}
	mu.Lock()
	gotAuthB := seenAuth
	mu.Unlock()
	if gotAuthB != "Bearer "+localB {
		t.Fatalf("principal B swap mismatch: auth=%q", gotAuthB)
	}

	// Expired principal B TTL is rejected immediately while principal A stays active.
	writeState(true, true, true, pastExp)
	expB := call(http.MethodPost, PathMCP, "Bearer "+tokenB)
	expB.Body.Close()
	if expB.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expired principal B: want 401, got %d", expB.StatusCode)
	}
	stillA := call(http.MethodPost, PathMCP, "Bearer "+tokenA)
	stillA.Body.Close()
	if stillA.StatusCode != http.StatusOK {
		t.Fatalf("principal A after B expired: want 200, got %d", stillA.StatusCode)
	}

	// Escalating backend grant for A with write/send blocks A immediately while leaving B unaffected.
	writeState(true, true, true, futureExp)
	writePrivateJSON(t, grantsFile, []backendGrant{
		{App: "loggpt-synth", SHA256: shaHex(localA), Threads: []int{999991}, Send: []int{999991}},
		{App: "duet-synth", SHA256: shaHex(localB), Threads: []int{999991}},
	})
	escalated := call(http.MethodPost, PathMCP, "Bearer "+tokenA)
	escalated.Body.Close()
	if escalated.StatusCode != http.StatusUnauthorized {
		t.Fatalf("write-capable grant in canary mode: want 401, got %d", escalated.StatusCode)
	}
	okB2 := call(http.MethodPost, PathMCP, "Bearer "+tokenB)
	okB2.Body.Close()
	if okB2.StatusCode != http.StatusOK {
		t.Fatalf("principal B unaffected by A grant escalation: want 200, got %d", okB2.StatusCode)
	}

	// Restore read-only grant, verify mid-flight revocation of A drops response with 401 while B still works.
	writePrivateJSON(t, grantsFile, []backendGrant{
		{App: "loggpt-synth", SHA256: shaHex(localA), Threads: []int{999991}},
		{App: "duet-synth", SHA256: shaHex(localB), Threads: []int{999991}},
	})
	revokeMidFlight.Store(true)
	mid := call(http.MethodPost, PathMCP, "Bearer "+tokenA)
	midBody, _ := io.ReadAll(mid.Body)
	mid.Body.Close()
	if mid.StatusCode != http.StatusUnauthorized || len(midBody) != 0 {
		t.Fatalf("mid-flight revocation: want empty 401, got %d %q", mid.StatusCode, string(midBody))
	}

	// Top-level kill-switch in canaryStateFile revokes all principals immediately.
	revokeMidFlight.Store(false)
	writeState(false, true, true, futureExp)
	globalOff := call(http.MethodPost, PathMCP, "Bearer "+tokenB)
	globalOff.Body.Close()
	if globalOff.StatusCode != http.StatusUnauthorized {
		t.Fatalf("top-level enabled=false: want 401, got %d", globalOff.StatusCode)
	}

	// Env kill-switch flip returns 503 immediately.
	writeState(true, true, true, futureExp)
	killSwitch = "0"
	killed := call(http.MethodPost, PathMCP, "Bearer "+tokenB)
	killed.Body.Close()
	if killed.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("env kill-switch off: want 503, got %d", killed.StatusCode)
	}
}

func TestSyntheticCanaryTTLAutoShutdownAndGrantRemovalOnStop(t *testing.T) {
	dir := t.TempDir()
	canaryFile := filepath.Join(dir, "canary.json")
	grantsFile := filepath.Join(dir, "mcp-grants.json")

	localA := strings.Repeat("a", 64)
	localB := strings.Repeat("b", 64)
	otherLocal := strings.Repeat("c", 64)
	now := time.Now().UTC()

	writePrivateJSON(t, canaryFile, CanaryState{
		Enabled: true,
		Principals: []CanaryPrincipal{
			{Enabled: true, App: "loggpt-synth", TokenSHA256: shaHex("tok-a-0123456789abcdef"), LocalToken: localA, ExpiresAt: now.Add(10 * time.Minute).Format(time.RFC3339)},
			{Enabled: true, App: "duet-synth", TokenSHA256: shaHex("tok-b-0123456789abcdef"), LocalToken: localB, ExpiresAt: now.Add(20 * time.Minute).Format(time.RFC3339)},
		},
	})
	writePrivateJSON(t, grantsFile, []backendGrant{
		{App: "loggpt-synth", SHA256: shaHex(localA), Threads: []int{999991}},
		{App: "duet-synth", SHA256: shaHex(localB), Threads: []int{999991}},
		{App: "unrelated-local", SHA256: shaHex(otherLocal), Threads: []int{1}},
	})

	cfg := Config{
		Hostname:         "mcp-canary.example.ts.net",
		Mode:             ModeSyntheticCanary,
		UpstreamPort:     4749,
		SyntheticOnlyAck: SyntheticCanaryAck,
		CanaryStateFile:  canaryFile,
		GrantsFile:       grantsFile,
	}

	if !HasActiveCanaryPrincipal(cfg, now) {
		t.Fatal("expected active principal at t=0")
	}
	if !HasActiveCanaryPrincipal(cfg, now.Add(15*time.Minute)) {
		t.Fatal("expected duet-synth still active at t+15m")
	}
	if HasActiveCanaryPrincipal(cfg, now.Add(25*time.Minute)) {
		t.Fatal("expected no active principals past all TTLs at t+25m")
	}

	// RevokeCanaryOnStop disables canaryStateFile and removes canary grants from grantsFile
	// while preserving unrelated non-canary grants intact.
	if err := RevokeCanaryOnStop(cfg); err != nil {
		t.Fatalf("RevokeCanaryOnStop failed: %v", err)
	}
	if HasActiveCanaryPrincipal(cfg, now) {
		t.Fatal("expected canary state disabled after RevokeCanaryOnStop")
	}
	info, err := os.Stat(canaryFile)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("expected canaryFile mode 0600 after revoke, got %v %v", info, err)
	}
	rawGrants, err := os.ReadFile(grantsFile)
	if err != nil {
		t.Fatal(err)
	}
	var remaining []backendGrant
	if err := json.Unmarshal(rawGrants, &remaining); err != nil {
		t.Fatal(err)
	}
	if len(remaining) != 1 || remaining[0].App != "unrelated-local" {
		t.Fatalf("expected only unrelated-local grant to remain, got %+v", remaining)
	}
}
