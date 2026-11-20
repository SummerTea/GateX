//go:build unit

package setup

import "testing"

func TestGatexDefaultAdminEmail(t *testing.T) {
	email, err := generateAdminEmail()
	if err != nil || email != "admin@aistack.gatex" {
		t.Fatalf("generateAdminEmail() = (%q, %v), want admin@aistack.gatex", email, err)
	}
	admin := AdminConfig{Password: "12345678"}
	generated, _, err := prepareAdminCredentials(&admin)
	if err != nil || !generated || admin.Email != "admin@aistack.gatex" {
		t.Fatalf("default: email=%q generated=%v err=%v", admin.Email, generated, err)
	}
}

func TestGatexAdminEmailOverrideWins(t *testing.T) {
	admin := AdminConfig{Email: "  Boss@Corp.com ", Password: "12345678"}
	generated, _, err := prepareAdminCredentials(&admin)
	if err != nil || generated || admin.Email != "Boss@Corp.com" {
		t.Fatalf("override: email=%q generated=%v err=%v", admin.Email, generated, err)
	}
}
