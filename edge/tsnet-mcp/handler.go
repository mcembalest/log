package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	MaxRequestBodyBytes  = 32 * 1024
	MaxResponseBodyBytes = 1024 * 1024
	MaxHeaderBytes       = 16 * 1024

	DefaultUpstreamTimeout = 10 * time.Second
)

const (
	PathWellKnownRoot = "/.well-known/oauth-protected-resource"
	PathWellKnownMCP  = "/.well-known/oauth-protected-resource/mcp"
	PathMCP           = "/mcp"
)

var (
	mcpVersionPattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	mcpMethodPattern  = regexp.MustCompile(`^[a-z]+/[a-zA-Z0-9_]{1,64}$`)
	mcpNamePattern    = regexp.MustCompile(`^[a-z0-9._-]{1,64}$`)
	bearerPattern     = regexp.MustCompile(`(?i)^Bearer ([A-Za-z0-9._~+/=-]+)$`)
)

// Options allow local tests to override env lookup or timeouts without touching tailnet.
type Options struct {
	Getenv          func(string) string
	UpstreamTimeout time.Duration
	Transport       http.RoundTripper
}

type edgeHandler struct {
	cfg             Config
	getenv          func(string) string
	upstreamTimeout time.Duration
	client          *http.Client
}

// NewHandler constructs a deny-all edge HTTP handler forwarding ONLY to IPv4 loopback.
func NewHandler(cfg Config, opts Options) (http.Handler, error) {
	getenv := opts.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	if err := cfg.NormalizeAndValidate(getenv); err != nil {
		return nil, err
	}
	timeout := opts.UpstreamTimeout
	if timeout <= 0 {
		timeout = DefaultUpstreamTimeout
	}
	rt := opts.Transport
	if rt == nil {
		targetAddr := net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.UpstreamPort))
		dialer := &net.Dialer{Timeout: 2 * time.Second, KeepAlive: 15 * time.Second}
		rt = &http.Transport{
			Proxy: nil, // Never honor HTTP_PROXY/HTTPS_PROXY for loopback upstream.
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return dialer.DialContext(ctx, "tcp4", targetAddr)
			},
			MaxIdleConns:          16,
			MaxConnsPerHost:       32,
			IdleConnTimeout:       15 * time.Second,
			ResponseHeaderTimeout: timeout,
			DisableCompression:    true,
		}
	}
	client := &http.Client{
		Transport: rt,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return &edgeHandler{
		cfg:             cfg,
		getenv:          getenv,
		upstreamTimeout: timeout,
		client:          client,
	}, nil
}

// NewServer wraps the edge handler with strict header, read, write and idle timeouts.
func NewServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		MaxHeaderBytes:    MaxHeaderBytes,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
}

func (e *edgeHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")

	// Reject browser Origin requests and duplicate critical headers at the edge.
	if len(r.Header.Values("Origin")) > 0 {
		writeEmpty(w, http.StatusForbidden)
		return
	}
	for _, h := range []string{"Authorization", "Content-Type", "Content-Length", "Mcp-Protocol-Version", "Mcp-Method", "Mcp-Name"} {
		if len(r.Header.Values(h)) > 1 {
			writeEmpty(w, http.StatusForbidden)
			return
		}
	}
	if !e.matchesInboundHost(r.Host) {
		writeEmpty(w, http.StatusForbidden)
		return
	}

	// Hard deny-all path check against raw request target (rejects query, traversal, percent tricks).
	rawPath, ok := canonicalAllowedPath(r)
	if !ok {
		writeEmpty(w, http.StatusNotFound)
		return
	}
	isWellKnown := rawPath == PathWellKnownRoot || rawPath == PathWellKnownMCP
	if isWellKnown {
		if e.cfg.Mode != ModeOAuthRS {
			writeEmpty(w, http.StatusNotFound)
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			writeEmpty(w, http.StatusMethodNotAllowed)
			return
		}
	} else { // PathMCP
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeEmpty(w, http.StatusMethodNotAllowed)
			return
		}
	}

	var bodyBytes []byte
	var canarySnap string
	var canaryInToken string
	var outboundAuth string

	if rawPath == PathMCP {
		if r.Header.Get("Content-Encoding") != "" {
			writeEmpty(w, http.StatusUnsupportedMediaType)
			return
		}
		ct := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0]))
		if ct != "application/json" {
			writeEmpty(w, http.StatusUnsupportedMediaType)
			return
		}
		if r.ContentLength > MaxRequestBodyBytes {
			writeEmpty(w, http.StatusRequestEntityTooLarge)
			return
		}
		var err error
		bodyBytes, err = readBounded(r.Body, MaxRequestBodyBytes)
		if errors.Is(err, errTooLarge) {
			writeEmpty(w, http.StatusRequestEntityTooLarge)
			return
		}
		if err != nil {
			writeEmpty(w, http.StatusBadRequest)
			return
		}

		if e.cfg.Mode == ModeSyntheticCanary {
			if e.getenv(SyntheticCanaryEnv) != "1" {
				writeEmpty(w, http.StatusServiceUnavailable)
				return
			}
			inToken, ok := parseBearer(r.Header.Get("Authorization"))
			if !ok {
				w.Header().Set("WWW-Authenticate", `Bearer realm="log-mcp-canary"`)
				writeEmpty(w, http.StatusUnauthorized)
				return
			}
			principal, snap, err := loadCanaryPrincipal(e.cfg, inToken, time.Now())
			if err != nil {
				w.Header().Set("WWW-Authenticate", `Bearer realm="log-mcp-canary", error="invalid_token"`)
				writeEmpty(w, http.StatusUnauthorized)
				return
			}
			canaryInToken = inToken
			canarySnap = snap
			outboundAuth = "Bearer " + principal.LocalToken
		} else {
			outboundAuth = r.Header.Get("Authorization")
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), e.upstreamTimeout)
	defer cancel()

	// Build a brand-new loopback request (never a transparent reverse proxy).
	// Origin, Cookie, X-Forwarded-*, Forwarded, X-Real-IP, X-Log-* and unapproved Mcp-* are dropped.
	upstreamURL := fmt.Sprintf("http://127.0.0.1:%d%s", e.cfg.UpstreamPort, rawPath)
	var bodyReader io.Reader
	if rawPath == PathMCP {
		bodyReader = bytes.NewReader(bodyBytes)
	}
	upReq, err := http.NewRequestWithContext(ctx, r.Method, upstreamURL, bodyReader)
	if err != nil {
		writeEmpty(w, http.StatusBadGateway)
		return
	}
	upReq.Host = e.cfg.PinnedUpstreamHost()
	if accept := strings.TrimSpace(r.Header.Get("Accept")); accept != "" && len(accept) <= 256 {
		upReq.Header.Set("Accept", accept)
	}
	if rawPath == PathMCP {
		upReq.Header.Set("Content-Type", "application/json")
		if outboundAuth != "" {
			upReq.Header.Set("Authorization", outboundAuth)
		}
		if e.cfg.ForwardMcpProtocolHeaders {
			if v := r.Header.Get("Mcp-Protocol-Version"); mcpVersionPattern.MatchString(v) {
				upReq.Header.Set("MCP-Protocol-Version", v)
			}
			if v := r.Header.Get("Mcp-Method"); mcpMethodPattern.MatchString(v) {
				upReq.Header.Set("Mcp-Method", v)
			}
			if v := r.Header.Get("Mcp-Name"); mcpNamePattern.MatchString(v) {
				upReq.Header.Set("Mcp-Name", v)
			}
		}
	}

	upResp, err := e.client.Do(upReq)
	if err != nil {
		writeEmpty(w, http.StatusBadGateway)
		return
	}
	defer upResp.Body.Close()

	// Reject unexpected statuses (including 3xx redirects) from loopback.
	if !allowedUpstreamStatus(upResp.StatusCode) {
		writeEmpty(w, http.StatusBadGateway)
		return
	}
	respBody, err := readBounded(upResp.Body, MaxResponseBodyBytes)
	if err != nil {
		writeEmpty(w, http.StatusBadGateway)
		return
	}

	// Re-check canary revocation & TTL after upstream completes so mid-flight revocation drops the response.
	if e.cfg.Mode == ModeSyntheticCanary {
		if e.getenv(SyntheticCanaryEnv) != "1" {
			writeEmpty(w, http.StatusServiceUnavailable)
			return
		}
		_, snapAfter, err := loadCanaryPrincipal(e.cfg, canaryInToken, time.Now())
		if err != nil || snapAfter != canarySnap {
			w.Header().Set("WWW-Authenticate", `Bearer realm="log-mcp-canary", error="invalid_token"`)
			writeEmpty(w, http.StatusUnauthorized)
			return
		}
	}

	for _, h := range []string{"Content-Type", "WWW-Authenticate", "Allow", "Retry-After"} {
		if v := upResp.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	w.WriteHeader(upResp.StatusCode)
	if len(respBody) > 0 && upResp.StatusCode != http.StatusNoContent {
		_, _ = w.Write(respBody)
	}
}

func (e *edgeHandler) matchesInboundHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" || strings.ContainsAny(h, " \t\r\n/@") {
		return false
	}
	if strings.HasSuffix(h, ":443") {
		h = strings.TrimSuffix(h, ":443")
	}
	return h == e.cfg.Hostname
}

func canonicalAllowedPath(r *http.Request) (string, bool) {
	if r.URL == nil || r.URL.RawQuery != "" || r.URL.Fragment != "" || r.URL.RawPath != "" {
		return "", false
	}
	if r.RequestURI != "" {
		lower := strings.ToLower(r.RequestURI)
		if strings.ContainsAny(r.RequestURI, "?#\\") ||
			strings.Contains(r.RequestURI, "..") ||
			strings.Contains(lower, "%2e") ||
			strings.Contains(lower, "%2f") ||
			strings.Contains(lower, "%5c") ||
			strings.Contains(lower, "%00") {
			return "", false
		}
		if r.RequestURI != r.URL.Path {
			return "", false
		}
	}
	switch r.URL.Path {
	case PathWellKnownRoot, PathWellKnownMCP, PathMCP:
		return r.URL.Path, true
	default:
		return "", false
	}
}

func allowedUpstreamStatus(code int) bool {
	switch code {
	case http.StatusOK, http.StatusAccepted, http.StatusNoContent,
		http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden,
		http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusNotAcceptable,
		http.StatusRequestEntityTooLarge, http.StatusUnsupportedMediaType,
		http.StatusTooManyRequests:
		return true
	default:
		return false
	}
}

var errTooLarge = errors.New("body exceeds cap")

func readBounded(r io.Reader, max int64) ([]byte, error) {
	if r == nil {
		return nil, nil
	}
	data, err := io.ReadAll(io.LimitReader(r, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > max {
		return nil, errTooLarge
	}
	return data, nil
}

func parseBearer(auth string) (string, bool) {
	m := bearerPattern.FindStringSubmatch(auth)
	if len(m) != 2 || len(m[1]) < 20 || len(m[1]) > 2048 {
		return "", false
	}
	return m[1], true
}

func digestMatchesHex(token, expectedHex string) bool {
	expected, err := hex.DecodeString(expectedHex)
	if err != nil {
		return false
	}
	actual := sha256.Sum256([]byte(token))
	return len(expected) == len(actual) && subtle.ConstantTimeCompare(actual[:], expected) == 1
}

func writeEmpty(w http.ResponseWriter, status int) {
	w.Header().Set("Connection", "close")
	w.WriteHeader(status)
}
