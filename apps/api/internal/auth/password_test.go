package auth

import "testing"

func TestPasswordHash(t *testing.T) {
	h, err := HashPassword("market123")
	if err != nil {
		t.Fatal(err)
	}
	if !CheckPassword(h, "market123") {
		t.Error("right password should match")
	}
	if CheckPassword(h, "market124") || CheckPassword("garbage", "market123") {
		t.Error("wrong password or bad hash should not match")
	}
	h2, _ := HashPassword("market123")
	if h == h2 {
		t.Error("salts should differ")
	}
	if _, err := HashPassword("12345"); err != ErrWeakPassword {
		t.Errorf("short password: got %v", err)
	}
}
