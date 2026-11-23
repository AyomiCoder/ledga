package auth

import (
	"errors"
	"strings"
)

var ErrInvalidPhone = errors.New("not a valid Nigerian mobile number")

// NormalizePhone turns the ways Nigerians write mobile numbers ("08031234567",
// "8031234567", "2348031234567", "+234 803 123 4567") into E.164
// ("+2348031234567"). The national number must be 10 digits starting 7, 8 or 9.
func NormalizePhone(raw string) (string, error) {
	var b strings.Builder
	for i, r := range strings.TrimSpace(raw) {
		switch {
		case r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == ' ' || r == '-' || r == '(' || r == ')' || r == '.':
			// separators people type
		case r == '+' && i == 0:
		default:
			return "", ErrInvalidPhone
		}
	}
	d := b.String()
	var national string
	switch {
	case len(d) == 13 && strings.HasPrefix(d, "234"):
		national = d[3:]
	case len(d) == 14 && strings.HasPrefix(d, "2340"): // "+234 0803..." is common
		national = d[4:]
	case len(d) == 11 && d[0] == '0':
		national = d[1:]
	case len(d) == 10:
		national = d
	default:
		return "", ErrInvalidPhone
	}
	if national[0] != '7' && national[0] != '8' && national[0] != '9' {
		return "", ErrInvalidPhone
	}
	return "+234" + national, nil
}
