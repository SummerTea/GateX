//go:build integration

package gatex_test

import (
	"context"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex"
	"github.com/Wei-Shaw/sub2api/internal/gatex/authsvc"
)

const captchaTestIP = "198.51.100.7"

// mathEnv is an environment whose login requires the built-in arithmetic CAPTCHA.
func mathEnv(t *testing.T, opt gatex.Options) *env {
	t.Helper()
	opt.LoginCaptcha = gatex.LoginCaptchaMath
	return newEnv(t, envOpts{opt: opt})
}

// challenge makes a solvable challenge (the test hook knows the answer).
func (e *env) challenge() (id, answer string) {
	e.t.Helper()
	ch, ans, err := e.module.LoginCaptchaForTest().CreateWithAnswerForTest(context.Background(), captchaTestIP)
	require.NoError(e.t, err)
	return ch.ID, ans
}

func (e *env) loginCaptcha(email, pw, id, answer string) *reply {
	e.t.Helper()
	return e.do("POST", base+"/auth/login", "", gin.H{"email": email, "password": pw, "captcha_id": id, "captcha_answer": answer})
}

// solvedLogin logs in with a fresh, right CAPTCHA.
func (e *env) solvedLogin(email, pw string) *reply {
	e.t.Helper()
	id, ans := e.challenge()
	return e.loginCaptcha(email, pw, id, ans)
}

func TestMathCaptchaLoginFlow(t *testing.T) {
	e := mathEnv(t, gatex.Options{})

	// The login page learns up front that a CAPTCHA is required.
	opts := e.do("GET", base+"/auth/login-options", "", nil)
	require.Equal(t, 200, opts.Status, opts.raw)
	var o struct {
		Captcha map[string]any `json:"captcha"`
	}
	opts.into(t, &o)
	require.Equal(t, map[string]any{"provider": "math", "required": true, "expire_seconds": float64(120)}, o.Captcha)

	// The public endpoint issues a PNG; the response has no question text and no answer.
	cr := e.do("POST", base+"/auth/captcha", "", nil)
	require.Equal(t, 201, cr.Status, cr.raw)
	require.Equal(t, "no-store", cr.Header.Get("Cache-Control"))
	var ch map[string]any
	cr.into(t, &ch)
	require.Equal(t, []string{"captcha_id", "expires_in", "image"}, jsonKeys(ch))
	require.Equal(t, float64(120), ch["expires_in"])
	require.True(t, strings.HasPrefix(ch["image"].(string), "data:image/png;base64,"))
	require.NotEmpty(t, ch["captcha_id"])
	require.NotContains(t, strings.ToLower(cr.raw), "answer")

	// No CAPTCHA at all: refused before the password is looked at.
	missing := e.login(adminEmail, adminPW)
	require.Equal(t, []any{400, "GATEX_CAPTCHA_REQUIRED", "captcha_required"}, []any{missing.Status, missing.Reason, missing.Meta["type"]}, missing.raw)
	empty := e.loginCaptcha(adminEmail, adminPW, "x", "")
	require.Equal(t, "GATEX_CAPTCHA_REQUIRED", empty.Reason)

	// A solved CAPTCHA logs in.
	id, ans := e.challenge()
	ok := e.loginCaptcha(adminEmail, adminPW, id, ans)
	require.Equal(t, 200, ok.Status, ok.raw)

	// Replay of the same, right pair: spent.
	replay := e.loginCaptcha(adminEmail, adminPW, id, ans)
	require.Equal(t, []any{400, "GATEX_CAPTCHA_INVALID", "invalid_captcha"}, []any{replay.Status, replay.Reason, replay.Meta["type"]}, replay.raw)

	// A wrong answer is refused and spends the challenge: the right answer then fails too.
	id, ans = e.challenge()
	wrong := e.loginCaptcha(adminEmail, adminPW, id, ans+"7")
	require.Equal(t, []any{400, "GATEX_CAPTCHA_INVALID"}, []any{wrong.Status, wrong.Reason})
	require.Equal(t, "GATEX_CAPTCHA_INVALID", e.loginCaptcha(adminEmail, adminPW, id, ans).Reason)

	// Unknown id, and a non-numeric answer.
	require.Equal(t, "GATEX_CAPTCHA_INVALID", e.loginCaptcha(adminEmail, adminPW, "0123456789abcdef", "12").Reason)
	id, _ = e.challenge()
	require.Equal(t, "GATEX_CAPTCHA_INVALID", e.loginCaptcha(adminEmail, adminPW, id, "abc").Reason)

	// A wrong password with a right CAPTCHA is the usual 401, and the CAPTCHA is spent.
	id, ans = e.challenge()
	bad := e.loginCaptcha(adminEmail, "wrong-password-1", id, ans)
	require.Equal(t, []any{401, "INVALID_CREDENTIALS"}, []any{bad.Status, bad.Reason}, bad.raw)
	require.Equal(t, "GATEX_CAPTCHA_INVALID", e.loginCaptcha(adminEmail, adminPW, id, ans).Reason)

	// Oversized fields are a plain request error.
	require.Equal(t, 400, e.loginCaptcha(adminEmail, adminPW, strings.Repeat("a", 129), "1").Status)
	require.Equal(t, 400, e.loginCaptcha(adminEmail, adminPW, "x", strings.Repeat("1", 17)).Status)
}

// A refused CAPTCHA is not a login failure: it must neither lock the (email, IP)
// pair out nor count towards the throttle.
func TestMathCaptchaFailuresAreNotLoginFailures(t *testing.T) {
	e := mathEnv(t, gatex.Options{})
	for i := 0; i < 12; i++ { // the default pair limit is 5 failures
		r := e.loginCaptcha(adminEmail, adminPW, "nope-"+strconv.Itoa(i), "1")
		require.Equal(t, "GATEX_CAPTCHA_INVALID", r.Reason, i)
	}
	require.Equal(t, 200, e.solvedLogin(adminEmail, adminPW).Status)
}

// Upstream's Turnstile/Tencent fields are ignored in math mode, and the
// failure-pressure challenge never fires: every login carries a CAPTCHA.
func TestMathCaptchaReplacesTheProviderChallenge(t *testing.T) {
	e := mathEnv(t, gatex.Options{Throttle: authsvc.ThrottleConfig{
		Window: time.Minute, PerPair: 100, PerIP: 100, EmailDelayAfter: 1000, EmailDelay: time.Millisecond, ChallengeAfter: 3, MaxInFlight: 8}})
	e.captcha.provider = "turnstile"
	e.captcha.accept.Store(true)

	// A provider proof does not stand in for the CAPTCHA, and is never verified.
	r := e.do("POST", base+"/auth/login", "", gin.H{"email": adminEmail, "password": adminPW, "turnstile_token": "tok"})
	require.Equal(t, "GATEX_CAPTCHA_REQUIRED", r.Reason, r.raw)
	require.Zero(t, e.captcha.verified.Load())

	// login-options still says math, whatever upstream has configured.
	var o struct {
		Captcha map[string]any `json:"captcha"`
	}
	e.do("GET", base+"/auth/login-options", "", nil).into(t, &o)
	require.Equal(t, "math", o.Captcha["provider"])

	// Push the email far beyond ChallengeAfter with real failures; a solved CAPTCHA
	// still gets through to the password check and succeeds.
	for i := 0; i < 6; i++ {
		require.Equal(t, 401, e.solvedLogin(adminEmail, "wrong-password-"+strconv.Itoa(i)).Status)
	}
	ok := e.solvedLogin(adminEmail, adminPW)
	require.Equal(t, 200, ok.Status, ok.raw)
	require.NotEqual(t, "GATEX_CHALLENGE_REQUIRED", ok.Reason)
	require.Zero(t, e.captcha.verified.Load())
}

func TestMathCaptchaCreationIsRateLimited(t *testing.T) {
	e := mathEnv(t, gatex.Options{})
	for i := 0; i < 30; i++ {
		require.Equal(t, 201, e.do("POST", base+"/auth/captcha", "", nil).Status, i)
	}
	r := e.do("POST", base+"/auth/captcha", "", nil)
	require.Equal(t, []any{429, "GATEX_CAPTCHA_RATE_LIMITED", "captcha_rate_limited"}, []any{r.Status, r.Reason, r.Meta["type"]}, r.raw)
	retry, err := strconv.Atoi(r.Header.Get("Retry-After"))
	require.NoError(t, err)
	require.True(t, retry >= 1 && retry <= 60, retry)
}

func TestMathCaptchaFailsClosedWithoutRedis(t *testing.T) {
	// No route limiter, so the request reaches the login handler with Redis down.
	e := newEnv(t, envOpts{noLoginLimit: true, opt: gatex.Options{LoginCaptcha: gatex.LoginCaptchaMath}})
	id, ans := e.challenge()
	e.mr.Close()
	cr := e.do("POST", base+"/auth/captcha", "", nil)
	require.Equal(t, []any{503, "GATEX_CAPTCHA_UNAVAILABLE", "captcha_unavailable"}, []any{cr.Status, cr.Reason, cr.Meta["type"]}, cr.raw)
	lr := e.loginCaptcha(adminEmail, adminPW, id, ans)
	require.Equal(t, []any{503, "GATEX_CAPTCHA_UNAVAILABLE", "captcha_unavailable"}, []any{lr.Status, lr.Reason, lr.Meta["type"]},
		"a right CAPTCHA is not let through while the store is down: %s", lr.raw)
}

func TestMathCaptchaExpiresOverHTTP(t *testing.T) {
	e := mathEnv(t, gatex.Options{})
	id, ans := e.challenge()
	e.mr.FastForward(119 * time.Second)
	still, ans2 := e.challenge() // a fresh one made now is unaffected by the later jump
	r := e.loginCaptcha(adminEmail, adminPW, id, ans)
	require.Equal(t, 200, r.Status, "just inside the lifetime: %s", r.raw)
	e.mr.FastForward(121 * time.Second)
	gone := e.loginCaptcha(adminEmail, adminPW, still, ans2)
	require.Equal(t, []any{400, "GATEX_CAPTCHA_INVALID", "invalid_captcha"}, []any{gone.Status, gone.Reason, gone.Meta["type"]}, gone.raw)
}

func TestMathCaptchaAnswerWithoutIDOverHTTP(t *testing.T) {
	e := mathEnv(t, gatex.Options{})
	r := e.loginCaptcha(adminEmail, adminPW, "", "12")
	require.Equal(t, []any{400, "GATEX_CAPTCHA_REQUIRED", "captcha_required"}, []any{r.Status, r.Reason, r.Meta["type"]}, r.raw)
	r = e.do("POST", base+"/auth/login", "", gin.H{"email": adminEmail, "password": adminPW, "captcha_answer": "12"})
	require.Equal(t, "GATEX_CAPTCHA_REQUIRED", r.Reason, r.raw)
}

func TestMathCaptchaHourlyLimitOverHTTP(t *testing.T) {
	e := mathEnv(t, gatex.Options{})
	for window := 0; window < 10; window++ {
		for i := 0; i < 30; i++ {
			require.Equal(t, 201, e.do("POST", base+"/auth/captcha", "", nil).Status, "window %d, challenge %d", window, i)
		}
		e.mr.FastForward(61 * time.Second) // the minute window is over, the hourly one is not
	}
	r := e.do("POST", base+"/auth/captcha", "", nil)
	require.Equal(t, []any{429, "GATEX_CAPTCHA_RATE_LIMITED", "captcha_rate_limited"}, []any{r.Status, r.Reason, r.Meta["type"]}, r.raw)
	retry, err := strconv.Atoi(r.Header.Get("Retry-After"))
	require.NoError(t, err)
	require.True(t, retry > 60 && retry <= 3600, "the hourly window applies: %d", retry)
}

// Two logins racing for the same challenge: only one can spend it.
func TestMathCaptchaSingleUseUnderConcurrency(t *testing.T) {
	e := mathEnv(t, gatex.Options{})
	id, ans := e.challenge()
	const n = 8
	replies := make([]*reply, n)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			replies[i] = e.loginCaptcha(adminEmail, adminPW, id, ans)
		}(i)
	}
	close(start)
	wg.Wait()
	ok, invalid := 0, 0
	for _, r := range replies {
		switch {
		case r.Status == 200:
			ok++
		case r.Reason == "GATEX_CAPTCHA_INVALID":
			invalid++
		}
	}
	require.Equal(t, []int{1, n - 1}, []int{ok, invalid})
}

func TestLoginCaptchaOffAndChallengeModes(t *testing.T) {
	off := newEnv(t, envOpts{})
	var o struct {
		Captcha map[string]any `json:"captcha"`
	}
	r := off.do("GET", base+"/auth/login-options", "", nil)
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &o)
	require.Equal(t, map[string]any{"provider": "none", "required": false}, o.Captcha)
	nc := off.do("POST", base+"/auth/captcha", "", nil)
	require.Equal(t, []any{404, "GATEX_CAPTCHA_DISABLED"}, []any{nc.Status, nc.Reason}, nc.raw)
	require.Equal(t, 200, off.login(adminEmail, adminPW).Status, "off: no CAPTCHA fields needed")
	require.Equal(t, 200, off.loginCaptcha(adminEmail, adminPW, "ignored", "ignored").Status, "off: the fields are ignored")

	ch := newEnv(t, envOpts{opt: gatex.Options{LoginCaptcha: gatex.LoginCaptchaChallenge}})
	ch.captcha.provider = "turnstile"
	r = ch.do("GET", base+"/auth/login-options", "", nil)
	r.into(t, &o)
	require.Equal(t, map[string]any{"provider": "turnstile", "required": false, "site_key": "site-key-1"}, o.Captcha)
	nc = ch.do("POST", base+"/auth/captcha", "", nil)
	require.Equal(t, 404, nc.Status)
	require.Equal(t, 200, ch.login(adminEmail, adminPW).Status, "challenge: no CAPTCHA up front")
}
