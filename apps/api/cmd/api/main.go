// Command api runs the Ledjah HTTP API.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"ledjah/api/internal/auth"
	"ledjah/api/internal/billing"
	"ledjah/api/internal/config"
	"ledjah/api/internal/db"
	"ledjah/api/internal/httpapi"
	"ledjah/api/internal/sms"
)

func main() {
	if err := run(); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run() error {
	// A .env next to where the API runs fills in anything the environment doesn't set.
	if err := config.LoadDotEnv(".env"); err != nil {
		return err
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	var handler slog.Handler = slog.NewJSONHandler(os.Stdout, nil)
	if cfg.IsDev() {
		handler = slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelDebug})
	}
	log := slog.New(handler)
	slog.SetDefault(log)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool, log); err != nil {
		return err
	}

	var sender sms.Sender = sms.LogSender{Log: log}
	if !cfg.IsDev() {
		if cfg.OTPEnabled {
			log.Warn("no SMS provider configured: OTP requests will fail")
		}
		sender = sms.Unconfigured{}
	}

	srv := &httpapi.Server{
		DB: pool,
		Auth: &auth.Service{
			DB: pool, SMS: sender, Pepper: cfg.OTPPepper, Log: log, Dev: cfg.IsDev(),
		},
		// TODO: real Paystack/Monnify adapter for prod.
		Payments:   billing.FakeProvider{WebhookSecret: cfg.PaymentWebhookSecret},
		Log:        log,
		CORSOrigin: cfg.CORSOrigin,
		OTPEnabled: cfg.OTPEnabled,
	}

	httpSrv := &http.Server{
		Addr:              fmt.Sprintf(":%d", cfg.Port),
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	errc := make(chan error, 1)
	go func() {
		log.Info("listening", "addr", httpSrv.Addr, "env", cfg.Env)
		errc <- httpSrv.ListenAndServe()
	}()
	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
		log.Info("shutting down")
		shutCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		return httpSrv.Shutdown(shutCtx)
	}
	return nil
}
