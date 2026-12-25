package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

const (
	ModeOAuthRS        = "oauth-rs"
	ModeSyntheticCanary = "synthetic-bearer-canary"

	SyntheticCanaryEnv = "LOG_MCP_EDGE_SYNTHETIC_BEARER"
	SyntheticCanaryAck = "SYNTHETIC_ONLY_SINGLE_OWNER_CANARY"

	DefaultOAuthRSPort        = 4750
	DefaultSyntheticCanaryPort = 4749

	MaxConfigBytes = 65536
)

var (
	hostnamePattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$`)
	sha256Pattern   = regexp.MustCompile(`^[a-f0-9]{64}$`)
	appPattern      = regexp.MustCompile(`^[a-z0-9_-]{1,64}$`)
	tokenPattern    = regexp.MustCompile(`^[A-Za-z0-9_-]{32,128}$`)
)

// Config defines the narrow separate tsnet :443 edge proxy.
// It proxies strictly to IPv4 loopback (never Log's UI :4747 or embed :4748).
type Config struct {
	Hostname                  string `json:"hostname"`
	StateDir                  string `json:"stateDir,omitempty"`
	Mode                      string `json:"mode,omitempty"`
	UpstreamPort              int    `json:"upstreamPort,omitempty"`
	UpstreamHost              string `json:"upstreamHost,omitempty"`
	ForwardMcpProtocolHeaders bool   `json:"forwardMcpProtocolHeaders,omitempty"`

	// Explicit opt-in fields for ModeSyntheticCanary only (off by default).
	SyntheticOnlyAck string `json:"syntheticOnlyAck,omitempty"`
	CanaryStateFile  string `json:"canaryStateFile,omitempty"`
	GrantsFile       string `json:"grantsFile,omitempty"`
}

// CanaryPrincipal is one disposable synthetic-only bearer binding with its own
// explicit TTL and per-principal revocation toggle (max 3 distinct principals).
type CanaryPrincipal struct {
	Enabled     bool   `json:"enabled"`
	App         string `json:"app"`
	TokenSHA256 string `json:"tokenSha256"`
	LocalToken  string `json:"localToken"`
	ExpiresAt   string `json:"expiresAt"`
}

// CanaryState is re-read on every request so deleting the file, flipping
// top-level enabled=false, disabling one principal, or passing expiresAt
// revokes access immediately without restart.
type CanaryState struct {
	Enabled    bool              `json:"enabled"`
	Principals []CanaryPrincipal `json:"principals"`
}

type backendGrant struct {
	App      string          `json:"app"`
	SHA256   string          `json:"sha256"`
	Threads  []int           `json:"threads"`
	Send     []int           `json:"send"`
	Archived bool            `json:"archived"`
	Webhooks json.RawMessage `json:"webhooks"`
}

func (c *Config) NormalizeAndValidate(getenv func(string) string) error {
	c.Hostname = strings.ToLower(strings.TrimSpace(c.Hostname))
	if c.Hostname == "" || len(c.Hostname) > 253 || !hostnamePattern.MatchString(c.Hostname) {
		return errors.New("hostname must be a canonical lowercase DNS name without port")
	}
	if c.Hostname == "localhost" || strings.HasSuffix(c.Hostname, ".localhost") {
		return errors.New("hostname must not be localhost")
	}
	if c.StateDir != "" && !filepath.IsAbs(c.StateDir) {
		return errors.New("stateDir must be an absolute path")
	}
	if c.Mode == "" {
		c.Mode = ModeOAuthRS
	}
	switch c.Mode {
	case ModeOAuthRS:
		if c.UpstreamPort == 0 {
			c.UpstreamPort = DefaultOAuthRSPort
		}
		if c.SyntheticOnlyAck != "" || c.CanaryStateFile != "" {
			return errors.New("synthetic canary fields are disallowed in oauth-rs mode")
		}
	case ModeSyntheticCanary:
		if getenv(SyntheticCanaryEnv) != "1" {
			return fmt.Errorf("synthetic-bearer-canary mode refused: set %s=1 explicitly", SyntheticCanaryEnv)
		}
		if c.SyntheticOnlyAck != SyntheticCanaryAck {
			return fmt.Errorf("synthetic-bearer-canary mode requires syntheticOnlyAck=%q", SyntheticCanaryAck)
		}
		if !filepath.IsAbs(c.CanaryStateFile) || !filepath.IsAbs(c.GrantsFile) {
			return errors.New("synthetic-bearer-canary mode requires absolute canaryStateFile and grantsFile")
		}
		if c.UpstreamPort == 0 {
			c.UpstreamPort = DefaultSyntheticCanaryPort
		}
	default:
		return fmt.Errorf("unsupported mode %q", c.Mode)
	}
	if c.UpstreamPort < 1024 || c.UpstreamPort > 65535 || c.UpstreamPort == 4747 || c.UpstreamPort == 4748 {
		return errors.New("upstreamPort must be 1024..65535 and never 4747 or 4748")
	}
	if c.UpstreamHost != "" {
		if strings.ContainsAny(c.UpstreamHost, " \t\r\n/@?#") {
			return errors.New("upstreamHost contains invalid characters")
		}
	}
	return nil
}

// PinnedUpstreamHost returns the exact Host header sent to loopback.
// Client Host values are never forwarded verbatim without matching cfg.Hostname.
func (c Config) PinnedUpstreamHost() string {
	if c.Mode == ModeSyntheticCanary {
		return fmt.Sprintf("127.0.0.1:%d", c.UpstreamPort)
	}
	if c.UpstreamHost != "" {
		return c.UpstreamHost
	}
	return c.Hostname
}

// LoadPrivateFile reads a regular, single-link, mode-0600 file owned by current UID.
func LoadPrivateFile(path string) ([]byte, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("private file path must be absolute")
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > MaxConfigBytes {
		return nil, errors.New("private file must be a regular bounded file")
	}
	if info.Mode().Perm()&0o077 != 0 {
		return nil, errors.New("private file must have mode 0600 (no group/other access)")
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		if st.Nlink != 1 || int(st.Uid) != os.Getuid() {
			return nil, errors.New("private file must be single-link and owned by current user")
		}
	}
	return io.ReadAll(io.LimitReader(f, MaxConfigBytes+1))
}

func LoadConfig(path string, getenv func(string) string) (Config, error) {
	raw, err := LoadPrivateFile(path)
	if err != nil {
		return Config{}, err
	}
	var cfg Config
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		return Config{}, err
	}
	if err := cfg.NormalizeAndValidate(getenv); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

func loadCanaryPrincipal(cfg Config, inboundToken string, now time.Time) (*CanaryPrincipal, string, error) {
	rawState, err := LoadPrivateFile(cfg.CanaryStateFile)
	if err != nil {
		return nil, "", err
	}
	var state CanaryState
	dec := json.NewDecoder(strings.NewReader(string(rawState)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&state); err != nil {
		return nil, "", err
	}
	if !state.Enabled || len(state.Principals) == 0 || len(state.Principals) > 3 {
		return nil, "", errors.New("canary disabled or invalid principal count")
	}
	seenApps := make(map[string]struct{}, len(state.Principals))
	seenDigests := make(map[string]struct{}, len(state.Principals))
	seenLocals := make(map[string]struct{}, len(state.Principals))
	var matchedPrincipal *CanaryPrincipal
	for i := range state.Principals {
		p := &state.Principals[i]
		if !appPattern.MatchString(p.App) || !sha256Pattern.MatchString(p.TokenSHA256) || !tokenPattern.MatchString(p.LocalToken) {
			return nil, "", errors.New("invalid canary principal entry")
		}
		if _, dup := seenApps[p.App]; dup {
			return nil, "", errors.New("duplicate canary principal app")
		}
		if _, dup := seenDigests[p.TokenSHA256]; dup {
			return nil, "", errors.New("duplicate canary principal tokenSha256")
		}
		if _, dup := seenLocals[p.LocalToken]; dup {
			return nil, "", errors.New("duplicate canary principal localToken")
		}
		seenApps[p.App] = struct{}{}
		seenDigests[p.TokenSHA256] = struct{}{}
		seenLocals[p.LocalToken] = struct{}{}

		// Evaluate every principal in constant time to avoid timing leaks across slots.
		if digestMatchesHex(inboundToken, p.TokenSHA256) {
			matchedPrincipal = p
		}
	}
	if matchedPrincipal == nil || !matchedPrincipal.Enabled {
		return nil, "", errors.New("principal unauthorized or disabled")
	}
	exp, err := time.Parse(time.RFC3339, matchedPrincipal.ExpiresAt)
	if err != nil || !exp.After(now) {
		return nil, "", errors.New("principal TTL missing or expired")
	}
	rawGrants, err := os.ReadFile(cfg.GrantsFile)
	if err != nil || len(rawGrants) > MaxConfigBytes {
		return nil, "", errors.New("grants unavailable")
	}
	var grants []backendGrant
	if err := json.Unmarshal(rawGrants, &grants); err != nil {
		return nil, "", err
	}
	localSum := sha256.Sum256([]byte(matchedPrincipal.LocalToken))
	localHex := hex.EncodeToString(localSum[:])
	var matched *backendGrant
	for i := range grants {
		g := &grants[i]
		if g.App == matchedPrincipal.App || g.SHA256 == localHex {
			if matched != nil {
				return nil, "", errors.New("ambiguous grant")
			}
			matched = g
		}
	}
	// Synthetic-only canary guard: strictly read-only, non-archived, <=2 synthetic threads, no send/webhooks.
	if matched == nil || matched.App != matchedPrincipal.App || matched.SHA256 != localHex ||
		matched.Archived || len(matched.Threads) == 0 || len(matched.Threads) > 2 ||
		len(matched.Send) > 0 || (len(matched.Webhooks) > 0 && string(matched.Webhooks) != "null") {
		return nil, "", errors.New("grant does not satisfy read-only synthetic canary bounds")
	}
	snapBytes, _ := json.Marshal(struct {
		Enabled   bool            `json:"e"`
		Principal CanaryPrincipal `json:"p"`
		Grant     backendGrant    `json:"g"`
	}{Enabled: state.Enabled, Principal: *matchedPrincipal, Grant: *matched})
	return matchedPrincipal, string(snapBytes), nil
}

// HasActiveCanaryPrincipal reports whether at least one enabled principal has a future TTL.
func HasActiveCanaryPrincipal(cfg Config, now time.Time) bool {
	rawState, err := LoadPrivateFile(cfg.CanaryStateFile)
	if err != nil {
		return false
	}
	var state CanaryState
	dec := json.NewDecoder(strings.NewReader(string(rawState)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&state); err != nil || !state.Enabled {
		return false
	}
	for _, p := range state.Principals {
		if !p.Enabled {
			continue
		}
		if exp, err := time.Parse(time.RFC3339, p.ExpiresAt); err == nil && exp.After(now) {
			return true
		}
	}
	return false
}

// RevokeCanaryOnStop disables the synthetic canary state file and removes all
// canary principals from grantsFile so no local bearer grant outlives the edge.
func RevokeCanaryOnStop(cfg Config) error {
	if cfg.Mode != ModeSyntheticCanary {
		return nil
	}
	rawState, err := LoadPrivateFile(cfg.CanaryStateFile)
	if err != nil {
		return err
	}
	var state CanaryState
	dec := json.NewDecoder(strings.NewReader(string(rawState)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&state); err != nil {
		return err
	}
	revokeApps := make(map[string]struct{}, len(state.Principals))
	revokeDigests := make(map[string]struct{}, len(state.Principals))
	state.Enabled = false
	for i := range state.Principals {
		state.Principals[i].Enabled = false
		revokeApps[state.Principals[i].App] = struct{}{}
		if state.Principals[i].LocalToken != "" {
			sum := sha256.Sum256([]byte(state.Principals[i].LocalToken))
			revokeDigests[hex.EncodeToString(sum[:])] = struct{}{}
		}
	}
	if err := writePrivateJSONAtomic(cfg.CanaryStateFile, state); err != nil {
		return err
	}
	rawGrants, err := os.ReadFile(cfg.GrantsFile)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var all []json.RawMessage
	if err := json.Unmarshal(rawGrants, &all); err != nil {
		return err
	}
	kept := make([]json.RawMessage, 0, len(all))
	for _, item := range all {
		var g struct {
			App    string `json:"app"`
			SHA256 string `json:"sha256"`
		}
		if err := json.Unmarshal(item, &g); err != nil {
			kept = append(kept, item)
			continue
		}
		if _, matchApp := revokeApps[g.App]; matchApp {
			continue
		}
		if _, matchSum := revokeDigests[g.SHA256]; matchSum {
			continue
		}
		kept = append(kept, item)
	}
	return writePrivateJSONAtomic(cfg.GrantsFile, kept)
}

func writePrivateJSONAtomic(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	b = append(b, '\n')
	tmp := fmt.Sprintf("%s.tmp.%d", path, os.Getpid())
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
