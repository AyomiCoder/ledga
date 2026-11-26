package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadDotEnv(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, ".env")
	body := "# comment\nLEDJAH_T_A=one\nexport LEDJAH_T_B=\"two words\"\nLEDJAH_T_C=three # note\nLEDJAH_T_SET=from-file\nnot a line\n"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("LEDJAH_T_SET", "from-env")
	for _, k := range []string{"LEDJAH_T_A", "LEDJAH_T_B", "LEDJAH_T_C"} {
		os.Unsetenv(k)
		t.Cleanup(func() { os.Unsetenv(k) })
	}
	if err := LoadDotEnv(path); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"LEDJAH_T_A": "one", "LEDJAH_T_B": "two words", "LEDJAH_T_C": "three", "LEDJAH_T_SET": "from-env"}
	for k, v := range want {
		if got := os.Getenv(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	if err := LoadDotEnv(filepath.Join(dir, "missing")); err != nil {
		t.Errorf("missing file should be fine, got %v", err)
	}
}
