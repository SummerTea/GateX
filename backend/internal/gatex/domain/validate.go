package domain

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

var teamCodeRe = regexp.MustCompile(`^[a-z][a-z0-9_-]{1,63}$`)

// ValidateTeamCode checks the code format only (the reserved code passes).
func ValidateTeamCode(code string) error {
	if !teamCodeRe.MatchString(code) {
		return fmt.Errorf("%w: %q", ErrInvalidTeamCode, code)
	}
	return nil
}

// ValidateNewTeamCode is ValidateTeamCode plus the reserved-code rule for
// every team other than the bootstrap root.
func ValidateNewTeamCode(code string) error {
	if err := ValidateTeamCode(code); err != nil {
		return err
	}
	if code == RootCode {
		return fmt.Errorf("%w: %q", ErrReservedTeamCode, code)
	}
	return nil
}

// NormalizeEmail returns lower(trim(NFC(email))).
func NormalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(norm.NFC.String(email)))
}

// ValidateEmail checks an address after normalisation: at most MaxEmailLen
// bytes, exactly one '@', a non-empty local part, a domain containing a dot,
// and no control, space, format (zero-width, BOM) or other invisible characters.
func ValidateEmail(email string) error {
	n := NormalizeEmail(email)
	if n == "" || len(n) > MaxEmailLen || !utf8.ValidString(n) {
		return fmt.Errorf("%w: length", ErrInvalidEmail)
	}
	for _, r := range n {
		if unicode.IsControl(r) || unicode.IsSpace(r) || unicode.Is(unicode.Cf, r) ||
			unicode.Is(unicode.Zs, r) || unicode.Is(unicode.Zl, r) || unicode.Is(unicode.Zp, r) ||
			r == utf8.RuneError {
			return fmt.Errorf("%w: invisible or control character U+%04X", ErrInvalidEmail, r)
		}
	}
	at := strings.IndexByte(n, '@')
	if at <= 0 || at != strings.LastIndexByte(n, '@') || at == len(n)-1 {
		return fmt.Errorf("%w: shape", ErrInvalidEmail)
	}
	if d := n[at+1:]; !strings.Contains(d, ".") || d[0] == '.' || d[len(d)-1] == '.' {
		return fmt.Errorf("%w: domain", ErrInvalidEmail)
	}
	return nil
}

// SyntheticEmail builds the upstream-row email "<team_code>-<real_email>"
// from a real email. It fails when the result exceeds 255 chars.
func SyntheticEmail(teamCode, realEmail string) (string, error) {
	if err := ValidateTeamCode(teamCode); err != nil {
		return "", err
	}
	if err := ValidateEmail(realEmail); err != nil {
		return "", err
	}
	s := teamCode + "-" + NormalizeEmail(realEmail)
	if len(s) > MaxNativeEmailLen {
		return "", fmt.Errorf("%w: %d", ErrEmailTooLong, len(s))
	}
	return s, nil
}

// ValidateTeamName requires 1-100 characters after trimming.
func ValidateTeamName(name string) error {
	n := utf8.RuneCountInString(strings.TrimSpace(name))
	if n < 1 || n > MaxNameLen || !utf8.ValidString(name) {
		return fmt.Errorf("%w: team name must be 1-%d characters", ErrInvalidName, MaxNameLen)
	}
	return nil
}

// ValidateDisplayName allows empty, at most 100 characters.
func ValidateDisplayName(name string) error {
	if utf8.RuneCountInString(name) > MaxNameLen || !utf8.ValidString(name) {
		return fmt.Errorf("%w: display name must be at most %d characters", ErrInvalidName, MaxNameLen)
	}
	return nil
}

// ValidTransferKind reports whether k is a known ledger kind.
func ValidTransferKind(k string) bool {
	return k == TransferKindTransfer || k == TransferKindReclaim || k == TransferKindMint || k == TransferKindDeduct
}

// ValidateTransfer checks kind and amount (> 0, finite, <= MaxTransferAmount,
// at most 8 decimal places).
func ValidateTransfer(kind string, amount float64) error {
	if !ValidTransferKind(kind) {
		return fmt.Errorf("%w: %q", ErrInvalidKind, kind)
	}
	if math.IsNaN(amount) || math.IsInf(amount, 0) || amount <= 0 || amount > MaxTransferAmount {
		return fmt.Errorf("%w: %v", ErrInvalidAmount, amount)
	}
	s := strconv.FormatFloat(amount, 'f', -1, 64)
	if i := strings.IndexByte(s, '.'); i >= 0 && len(s)-i-1 > 8 {
		return fmt.Errorf("%w: more than 8 decimal places: %s", ErrInvalidAmount, s)
	}
	return nil
}
