// Package sms sends text messages. Real providers (Termii etc.) come later.
package sms

import (
	"context"
	"errors"
	"log/slog"
)

type Sender interface {
	Send(ctx context.Context, phone, message string) error
}

// LogSender "sends" by logging the message. Dev only: it logs OTP codes.
type LogSender struct {
	Log *slog.Logger
}

func (s LogSender) Send(ctx context.Context, phone, message string) error {
	s.Log.InfoContext(ctx, "sms (dev log sender)", "to", phone, "message", message)
	return nil
}

// Unconfigured is used in prod until a real provider is wired in; it fails
// loudly instead of silently logging codes.
type Unconfigured struct{}

func (Unconfigured) Send(context.Context, string, string) error {
	return errors.New("sms: no provider configured")
}
