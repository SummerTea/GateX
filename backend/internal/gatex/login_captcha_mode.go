package gatex

import (
	"fmt"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/gatex/logincaptcha"
)

// ParseLoginCaptchaExpire reads gatex.login_captcha_expire. Unset (or 0) is the
// default, 2 minutes. Any other value must be a Go duration WITH a unit
// ("90s", "2m") between 30 seconds and 10 minutes; a bare number such as 120
// (YAML int, or env "120") is refused because it would mean 120 nanoseconds
// and make every challenge expire at once.
func ParseLoginCaptchaExpire(raw string) (time.Duration, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "0" {
		return 0, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("gatex: %s=%q is not a duration with a unit such as 2m or 90s", LoginCaptchaExpireKey, raw)
	}
	if d < logincaptcha.MinExpire || d > logincaptcha.MaxExpire {
		return 0, fmt.Errorf("gatex: %s=%s must be between %s and %s", LoginCaptchaExpireKey, d, logincaptcha.MinExpire, logincaptcha.MaxExpire)
	}
	return d, nil
}

// LoginCaptchaMode is the CAPTCHA policy of the GateX login
// (config.yaml gatex.login_captcha, env GATEX_LOGIN_CAPTCHA).
type LoginCaptchaMode string

const (
	// LoginCaptchaOff: no CAPTCHA is asked for or verified.
	LoginCaptchaOff LoginCaptchaMode = "off"
	// LoginCaptchaChallenge: upstream's provider (Turnstile, Tencent) is asked for
	// only once an email is under failure pressure (403 GATEX_CHALLENGE_REQUIRED).
	LoginCaptchaChallenge LoginCaptchaMode = "challenge"
	// LoginCaptchaMath: the built-in arithmetic CAPTCHA is required on every
	// login. Upstream's provider is not used for the GateX login then.
	LoginCaptchaMath LoginCaptchaMode = "math"
)

// ParseLoginCaptchaMode reads the setting. An empty value is the deployed
// default, math. The boolean spellings of the former switch keep their meaning:
// true is challenge, false is off.
func ParseLoginCaptchaMode(raw string) (LoginCaptchaMode, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "math":
		return LoginCaptchaMath, nil
	case "off", "false", "0", "no":
		return LoginCaptchaOff, nil
	case "challenge", "true", "1", "yes", "on":
		return LoginCaptchaChallenge, nil
	}
	return "", fmt.Errorf("gatex: %s must be off, challenge or math, got %q", LoginCaptchaKey, raw)
}
