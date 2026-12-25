//go:build tsnet

package main

import (
	"errors"
	"net"
	"strings"

	"tailscale.com/tsnet"
)

// listenEdge starts an independent tsnet node on :443 ONLY.
// It never modifies the host Tailscale daemon, tailscale serve, Funnel, or Log :4747.
func listenEdge(cfg Config, loopbackAddr string) (net.Listener, func(), error) {
	if loopbackAddr != "" {
		if !strings.HasPrefix(loopbackAddr, "127.0.0.1:") {
			return nil, func() {}, errors.New("-loopback-listen must bind strictly to 127.0.0.1:<port>")
		}
		ln, err := net.Listen("tcp4", loopbackAddr)
		if err != nil {
			return nil, func() {}, err
		}
		return ln, func() { _ = ln.Close() }, nil
	}
	if cfg.StateDir == "" {
		return nil, func() {}, errors.New("stateDir is required when running with -tags tsnet")
	}
	// TS_AUTHKEY (if any) is supplied via private operator environment only when approved.
	shortName := strings.SplitN(cfg.Hostname, ".", 2)[0]
	s := &tsnet.Server{
		Hostname: shortName,
		Dir:      cfg.StateDir,
	}
	ln, err := s.ListenTLS("tcp", ":443")
	if err != nil {
		_ = s.Close()
		return nil, func() {}, err
	}
	return ln, func() {
		_ = ln.Close()
		_ = s.Close()
	}, nil
}
