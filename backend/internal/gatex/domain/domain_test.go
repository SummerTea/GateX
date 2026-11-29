//go:build unit

package domain

import (
	"errors"
	"math"
	"strings"
	"testing"
)

func TestValidateTeamCode(t *testing.T) {
	cases := []struct {
		code string
		ok   bool
	}{
		{"ab", true}, {"a1", true}, {"a-b_c9", true}, {"root", true},
		{strings.Repeat("a", 64), true},
		{strings.Repeat("a", 65), false},
		{"a", false}, {"", false}, {"1ab", false}, {"-ab", false}, {"_ab", false},
		{"Ab", false}, {"aB", false}, {"a b", false}, {"a.b", false}, {"a@b", false},
		{"ab\n", false}, {"团队", false},
	}
	for _, c := range cases {
		err := ValidateTeamCode(c.code)
		if (err == nil) != c.ok {
			t.Errorf("ValidateTeamCode(%q) err=%v, want ok=%v", c.code, err, c.ok)
		}
		if err != nil && !errors.Is(err, ErrInvalidTeamCode) {
			t.Errorf("ValidateTeamCode(%q) wrong error type %v", c.code, err)
		}
	}
}

func TestValidateNewTeamCodeReserved(t *testing.T) {
	if err := ValidateNewTeamCode("root"); !errors.Is(err, ErrReservedTeamCode) {
		t.Fatalf("want ErrReservedTeamCode, got %v", err)
	}
	if err := ValidateNewTeamCode("acme"); err != nil {
		t.Fatal(err)
	}
	if err := ValidateNewTeamCode("Acme"); !errors.Is(err, ErrInvalidTeamCode) {
		t.Fatalf("want ErrInvalidTeamCode, got %v", err)
	}
}

func TestNormalizeEmail(t *testing.T) {
	if got := NormalizeEmail("  Bob@Example.COM \t"); got != "bob@example.com" {
		t.Fatalf("got %q", got)
	}
}

func TestValidateEmail(t *testing.T) {
	for _, e := range []string{"a@b.c", "Bob@Example.com", " x@y.z ", "用户@例子.cn"} {
		if err := ValidateEmail(e); err != nil {
			t.Errorf("%q: %v", e, err)
		}
	}
	for _, e := range []string{"", "bob", "@x.com", "bob@", "a@b@c", "a b@c.com", "a@b", "a@.com", "a@b.", "a\u200b@b.com", "a@b\u00a0.com", "a\ufeff@b.com", "a\x00@b.com", "a\t@b.com", "a@b.com\u2028x", "a\u200d@b.com", strings.Repeat("a", 251) + "@b.c"} {
		if err := ValidateEmail(e); !errors.Is(err, ErrInvalidEmail) {
			t.Errorf("%q: want ErrInvalidEmail got %v", e, err)
		}
	}
}

func TestSyntheticEmail(t *testing.T) {
	got, err := SyntheticEmail("acme", " Bob@Gmail.com ")
	if err != nil || got != "acme-bob@gmail.com" {
		t.Fatalf("got %q err %v", got, err)
	}
	if _, err := SyntheticEmail("Bad", "a@b.c"); !errors.Is(err, ErrInvalidTeamCode) {
		t.Fatalf("got %v", err)
	}
	if _, err := SyntheticEmail("acme", "nope"); !errors.Is(err, ErrInvalidEmail) {
		t.Fatalf("got %v", err)
	}

	// Limit: len(code)+1+len(email) <= 255. Real email max is 254.
	code := "abcd" // 4 + 1 + 250 = 255 ok, 256 too long
	local := func(total int) string { return strings.Repeat("x", total-len("@b.co")) + "@b.co" }
	ok := local(250)
	if s, err := SyntheticEmail(code, ok); err != nil || len(s) != 255 {
		t.Fatalf("255 boundary: len=%d err=%v", len(s), err)
	}
	if _, err := SyntheticEmail(code, local(251)); !errors.Is(err, ErrEmailTooLong) {
		t.Fatalf("256: want ErrEmailTooLong got %v", err)
	}
}

func TestPathHelpers(t *testing.T) {
	root := RootPath(1)
	if root != "/1/" {
		t.Fatal(root)
	}
	p := ChildPath(ChildPath(root, 7), 12)
	if p != "/1/7/12/" {
		t.Fatal(p)
	}
	if PathDepth(root) != 0 || PathDepth(p) != 2 || PathDepth("bad") != -1 {
		t.Fatal("depth")
	}
	ids, err := PathIDs(p)
	if err != nil || len(ids) != 3 || ids[0] != 1 || ids[2] != 12 {
		t.Fatalf("ids %v %v", ids, err)
	}
	for _, bad := range []string{"", "/", "//", "/1", "1/", "/a/", "/1//2/", "/01/", "/-1/", "/0/", "/1/01/", "/1/0/"} {
		if ValidatePath(bad) == nil {
			t.Errorf("ValidatePath(%q) should fail", bad)
		}
		if InScope(bad, "/1/") || InScope("/1/", bad) {
			t.Errorf("InScope with invalid %q must be false", bad)
		}
	}
}

func TestInScope(t *testing.T) {
	cases := []struct {
		scope, target string
		want          bool
	}{
		{"/1/", "/1/", true},
		{"/1/", "/1/7/", true},
		{"/1/", "/1/7/12/", true},
		{"/1/", "/12/", false}, // string-prefix id must not match
		{"/1/", "/12/3/", false},
		{"/1/7/", "/1/", false},
		{"/1/7/", "/1/70/", false},
		{"/1/7/", "/1/7/8/", true},
		{"/1/7/", "/1/8/", false},
	}
	for _, c := range cases {
		if got := InScope(c.scope, c.target); got != c.want {
			t.Errorf("InScope(%q,%q)=%v want %v", c.scope, c.target, got, c.want)
		}
	}
	if IsStrictDescendant("/1/", "/1/") || !IsStrictDescendant("/1/", "/1/2/") {
		t.Error("IsStrictDescendant")
	}
}

func TestRebasePath(t *testing.T) {
	got, err := RebasePath("/1/7/12/", "/1/7/", "/1/3/9/")
	if err != nil || got != "/1/3/9/12/" {
		t.Fatalf("got %q %v", got, err)
	}
	if _, err := RebasePath("/1/8/", "/1/7/", "/1/3/"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("got %v", err)
	}
}

func TestNormalizeEmailNFC(t *testing.T) {
	// "e" + combining acute vs precomposed U+00E9 normalise equal.
	if NormalizeEmail("e\u0301@x.com") != NormalizeEmail("\u00e9@x.com") {
		t.Fatal("NFC not applied")
	}
}

func TestValidateNames(t *testing.T) {
	if ValidateTeamName("") == nil || ValidateTeamName("  ") == nil {
		t.Fatal("empty team name must fail")
	}
	if err := ValidateTeamName(strings.Repeat("团", 100)); err != nil {
		t.Fatal(err)
	}
	if err := ValidateTeamName(strings.Repeat("a", 101)); !errors.Is(err, ErrInvalidName) {
		t.Fatal(err)
	}
	if ValidateDisplayName("") != nil || ValidateDisplayName(strings.Repeat("a", 101)) == nil {
		t.Fatal("display name bounds")
	}
}

func TestValidateTransfer(t *testing.T) {
	ok := []float64{0.00000001, 1, 12.5, 1e9, 0.1}
	for _, a := range ok {
		if err := ValidateTransfer(TransferKindTransfer, a); err != nil {
			t.Errorf("%v: %v", a, err)
		}
	}
	bad := []float64{0, -1, 1e9 + 1, 0.000000001, 1.123456789, math.NaN(), math.Inf(1), math.Inf(-1)}
	for _, a := range bad {
		if err := ValidateTransfer(TransferKindMint, a); !errors.Is(err, ErrInvalidAmount) {
			t.Errorf("%v: want ErrInvalidAmount got %v", a, err)
		}
	}
	if err := ValidateTransfer("gift", 1); !errors.Is(err, ErrInvalidKind) {
		t.Fatal(err)
	}
	// every ledger kind is valid, deduct (a platform administrator's 扣减余额) included
	for _, k := range []string{TransferKindTransfer, TransferKindReclaim, TransferKindMint, TransferKindDeduct} {
		if err := ValidateTransfer(k, 1); err != nil {
			t.Errorf("%s: %v", k, err)
		}
	}
}
