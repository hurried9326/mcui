package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/hub"
	"github.com/hurried9326/mcui/internal/master/server"
	"github.com/hurried9326/mcui/internal/master/tunnel"
)

var MasterVersion = "dev"

func main() {
	defaultTrustedProxies := "127.0.0.1/32,::1/128"
	if v, ok := os.LookupEnv("MCUI_TRUSTED_PROXIES"); ok {
		defaultTrustedProxies = v
	}
	var (
		dbPath         = flag.String("db", "./data/mcui.db", "Path to SQLite database")
		addr           = flag.String("addr", "127.0.0.1:2053", "HTTP(S) listen address")
		binDir         = flag.String("bin-dir", "./bin", "Directory holding prebuilt mcui-agent binaries")
		tlsCert        = flag.String("tls-cert", "", "Optional TLS certificate PEM path")
		tlsKey         = flag.String("tls-key", "", "Optional TLS private key PEM path")
		trustedProxies = flag.String("trusted-proxies", defaultTrustedProxies, "Comma-separated trusted reverse proxy IPs or CIDRs for X-Forwarded-For / X-Real-IP / X-Forwarded-Proto")
		version        = flag.Bool("version", false, "Print version and exit")
	)
	flag.Parse()
	if *version {
		fmt.Println(MasterVersion)
		return
	}
	tlsEnabled, err := validateTLSOptions(*tlsCert, *tlsKey)
	if err != nil {
		slog.Error("invalid TLS options", "err", err)
		os.Exit(2)
	}

	gdb, err := db.Open(*dbPath)
	if err != nil {
		slog.Error("failed to open database", "err", err)
		os.Exit(1)
	}

	tunnels := tunnel.NewManager()
	wsHub := hub.New()
	srv, err := server.New(gdb, tunnels, wsHub, server.Config{
		BinDir:         *binDir,
		DataDir:        filepath.Dir(*dbPath),
		TrustedProxies: []string{*trustedProxies},
	})
	if err != nil {
		slog.Error("failed to initialize master server", "err", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	srv.StartBackgroundLoop(ctx)

	httpSrv := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(sctx)
	}()

	slog.Info("mcui-master listening", "addr", *addr, "tls", tlsEnabled, "version", MasterVersion)
	if tlsEnabled {
		err = httpSrv.ListenAndServeTLS(*tlsCert, *tlsKey)
	} else {
		err = httpSrv.ListenAndServe()
	}
	if err != nil && err != http.ErrServerClosed {
		slog.Error("server exited with error", "err", err)
		os.Exit(1)
	}
}

func validateTLSOptions(cert, key string) (bool, error) {
	certProvided := cert != ""
	keyProvided := key != ""
	if certProvided != keyProvided {
		return false, errors.New("-tls-cert and -tls-key must be provided together")
	}
	return certProvided, nil
}
