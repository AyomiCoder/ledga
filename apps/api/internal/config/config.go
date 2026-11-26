// Package config loads server configuration from the environment.
package config

import (
	"errors"
	"fmt"
	"os"
	"strconv"
)

type Config struct {
	DatabaseURL          string
	Port                 int
	Env                  string // "dev" or "prod"
	PaymentWebhookSecret string
	CORSOrigin           string
	// OTPPepper is mixed into OTP hashes so a leaked otp_codes table can't be
	// brute-forced offline. Required in prod.
	OTPPepper string
	// OTPEnabled turns on sign-in by SMS code. Off until an SMS provider is set up;
	// then people sign up and sign in with phone + password only.
	OTPEnabled bool
}

func (c Config) IsDev() bool { return c.Env == "dev" }

// Load reads configuration from environment variables.
func Load() (Config, error) {
	return load(os.Getenv)
}

func load(getenv func(string) string) (Config, error) {
	c := Config{
		DatabaseURL:          getenv("DATABASE_URL"),
		Env:                  getenv("APP_ENV"),
		PaymentWebhookSecret: getenv("PAYMENT_WEBHOOK_SECRET"),
		CORSOrigin:           getenv("CORS_ORIGIN"),
		OTPPepper:            getenv("OTP_PEPPER"),
		Port:                 8080,
		OTPEnabled:           getenv("OTP_ENABLED") == "true",
	}
	if c.Env == "" {
		c.Env = "dev"
	}
	if c.Env != "dev" && c.Env != "prod" {
		return c, fmt.Errorf("APP_ENV must be dev or prod, got %q", c.Env)
	}
	if c.CORSOrigin == "" {
		c.CORSOrigin = "http://localhost:5180"
	}
	if p := getenv("PORT"); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n <= 0 || n > 65535 {
			return c, fmt.Errorf("invalid PORT %q", p)
		}
		c.Port = n
	}
	if c.DatabaseURL == "" {
		return c, errors.New("DATABASE_URL is required")
	}
	if c.IsDev() {
		if c.PaymentWebhookSecret == "" {
			c.PaymentWebhookSecret = "dev-webhook-secret"
		}
		if c.OTPPepper == "" {
			c.OTPPepper = "dev-otp-pepper"
		}
	} else {
		if c.PaymentWebhookSecret == "" {
			return c, errors.New("PAYMENT_WEBHOOK_SECRET is required in prod")
		}
		if c.OTPPepper == "" {
			return c, errors.New("OTP_PEPPER is required in prod")
		}
	}
	return c, nil
}
