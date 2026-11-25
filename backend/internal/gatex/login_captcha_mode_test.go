//go:build unit

package gatex_test

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex"
)

func TestParseLoginCaptchaExpire(t *testing.T) {
	for raw, want := range map[string]time.Duration{
		"":      0, // unset: the default, 2m, applied by the service
		"0":     0,
		" ":     0,
		"30s":   30 * time.Second,
		"90s":   90 * time.Second,
		"2m":    2 * time.Minute,
		"2m0s":  2 * time.Minute,
		"10m":   10 * time.Minute,
		"0.5m":  30 * time.Second,
		" 5m  ": 5 * time.Minute,
	} {
		got, err := gatex.ParseLoginCaptchaExpire(raw)
		require.NoError(t, err, raw)
		require.Equal(t, want, got, raw)
	}
	for _, bad := range []string{
		"120",   // a YAML int or env "120" is 120 ns to viper: refused, not silently 1ms-ish
		"1",     // no unit
		"-2m",   // negative
		"29s",   // below the minimum
		"1ms",   // far below
		"11m",   // above the maximum
		"1h",    // far above
		"2mins", // not a duration
		"abc",
	} {
		_, err := gatex.ParseLoginCaptchaExpire(bad)
		require.Error(t, err, bad)
		require.Contains(t, err.Error(), gatex.LoginCaptchaExpireKey, "the error names the key: %s", bad)
	}
}

func TestParseLoginCaptchaMode(t *testing.T) {
	for raw, want := range map[string]gatex.LoginCaptchaMode{
		"":          gatex.LoginCaptchaMath, // the deployed default
		"math":      gatex.LoginCaptchaMath,
		" MATH ":    gatex.LoginCaptchaMath,
		"off":       gatex.LoginCaptchaOff,
		"false":     gatex.LoginCaptchaOff,
		"0":         gatex.LoginCaptchaOff,
		"challenge": gatex.LoginCaptchaChallenge,
		"true":      gatex.LoginCaptchaChallenge, // the former boolean switch
		"1":         gatex.LoginCaptchaChallenge,
	} {
		got, err := gatex.ParseLoginCaptchaMode(raw)
		require.NoError(t, err, raw)
		require.Equal(t, want, got, raw)
	}
	for _, bad := range []string{"maths", "image", "turnstile", "2"} {
		_, err := gatex.ParseLoginCaptchaMode(bad)
		require.Error(t, err, bad)
		require.Contains(t, err.Error(), "gatex.login_captcha")
	}
}
