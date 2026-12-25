//go:build !tsnet

package main

import (
	"errors"
	"net"
	"strings"
)

func listenEdge(_ Config, loopbackAddr string) (net.Listener, func(), error) {
	if loopbackAddr == "" {
		return nil, func() {}, errors.New("tsnet listener not compiled in; build with -tags tsnet (after adding tailscale.com/tsnet) or pass -loopback-listen 127.0.0.1:<port> for local testing")
	}
	if !strings.HasPrefix(loopbackAddr, "127.0.0.1:") {
		return nil, func() {}, errors.New("-loopback-listen must bind strictly to 127.0.0.1:<port>")
	}
	ln, err := net.Listen("tcp4", loopbackAddr)
	if err != nil {
		return nil, func() {}, err
	}
	return ln, func() { _ = ln.Close() }, nil
}
