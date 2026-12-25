package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	cfgPath := flag.String("config", "", "absolute path to mode-0600 edge config JSON")
	loopbackAddr := flag.String("loopback-listen", "", "optional 127.0.0.1:PORT listen address for local testing without tsnet")
	flag.Parse()

	if *cfgPath == "" {
		log.Fatal("tsnet-mcp-edge: -config /absolute/private/edge.json is required")
	}
	cfg, err := LoadConfig(*cfgPath, os.Getenv)
	if err != nil {
		log.Fatalf("tsnet-mcp-edge: invalid config: %v", err)
	}
	handler, err := NewHandler(cfg, Options{})
	if err != nil {
		log.Fatalf("tsnet-mcp-edge: failed to initialize handler: %v", err)
	}
	if cfg.Mode == ModeSyntheticCanary {
		log.Printf("WARNING: SYNTHETIC-ONLY SINGLE-OWNER CANARY MODE ACTIVE (%s -> 127.0.0.1:%d). NEVER GRANT REAL THREADS OR SHARED ORG TOKENS.", cfg.Hostname, cfg.UpstreamPort)
		if !HasActiveCanaryPrincipal(cfg, time.Now()) {
			_ = RevokeCanaryOnStop(cfg)
			log.Fatal("tsnet-mcp-edge: no active unexpired canary principal; revoked and exiting")
		}
	} else {
		log.Printf("tsnet-mcp-edge: mode=oauth-rs host=%s upstream=127.0.0.1:%d pinnedHost=%s", cfg.Hostname, cfg.UpstreamPort, cfg.PinnedUpstreamHost())
	}

	ln, cleanup, err := listenEdge(cfg, *loopbackAddr)
	if err != nil {
		log.Fatalf("tsnet-mcp-edge: listen failed: %v", err)
	}
	defer cleanup()

	srv := NewServer(handler)
	errCh := make(chan error, 1)
	go func() {
		errCh <- srv.Serve(ln)
	}()

	ttlExpired := make(chan struct{})
	if cfg.Mode == ModeSyntheticCanary {
		go func() {
			ticker := time.NewTicker(5 * time.Second)
			defer ticker.Stop()
			for range ticker.C {
				if !HasActiveCanaryPrincipal(cfg, time.Now()) {
					close(ttlExpired)
					return
				}
			}
		}()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	select {
	case sig := <-sigCh:
		log.Printf("tsnet-mcp-edge: shutting down on %s", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
		if err := RevokeCanaryOnStop(cfg); err != nil {
			log.Printf("tsnet-mcp-edge: revoke on stop error: %v", err)
		}
	case <-ttlExpired:
		log.Printf("tsnet-mcp-edge: synthetic canary TTL expired; auto-shutting down and revoking grants")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
		if err := RevokeCanaryOnStop(cfg); err != nil {
			log.Printf("tsnet-mcp-edge: revoke on TTL expiry error: %v", err)
		}
	case err := <-errCh:
		if rErr := RevokeCanaryOnStop(cfg); rErr != nil {
			log.Printf("tsnet-mcp-edge: revoke on exit error: %v", rErr)
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "tsnet-mcp-edge: server exited: %v\n", err)
			os.Exit(1)
		}
	}
}
