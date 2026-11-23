package config

import "testing"

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestLoad(t *testing.T) {
	c, err := load(env(map[string]string{"DATABASE_URL": "postgres://x"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.Port != 8080 || c.Env != "dev" || c.CORSOrigin != "http://localhost:5173" || c.PaymentWebhookSecret == "" {
		t.Fatalf("defaults: %+v", c)
	}
	if _, err := load(env(map[string]string{})); err == nil {
		t.Fatal("missing DATABASE_URL accepted")
	}
	if _, err := load(env(map[string]string{"DATABASE_URL": "x", "APP_ENV": "prod"})); err == nil {
		t.Fatal("prod without secrets accepted")
	}
	if _, err := load(env(map[string]string{"DATABASE_URL": "x", "PORT": "abc"})); err == nil {
		t.Fatal("bad PORT accepted")
	}
}
