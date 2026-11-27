package authsvc

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// ErrClientIPRequired is returned (as a plain internal error, HTTP 500) when the
// HTTP layer passes no usable client IP. The throttle is keyed by IP, so an
// empty value must never fall into a shared bucket. B6 must pass the trusted
// client IP (the one the reverse-proxy setup vouches for), not a raw header.
var ErrClientIPRequired = errors.New("authsvc: a trusted client ip is required")

// NormalizeClientIP returns the throttle key of an address: IPv4 as is,
// IPv4-mapped IPv6 unmapped, other IPv6 grouped by its /64 prefix. It is
// idempotent: the HTTP layer normalizes once and Login normalizes again, so an
// IPv6 key it produced ("2001:db8::/64") must come back unchanged.
func NormalizeClientIP(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if p, err := netip.ParsePrefix(raw); err == nil {
		if a := p.Addr(); a.Is6() && !a.Is4In6() && p.Bits() == 64 && p.Masked() == p {
			return p.String(), nil
		}
		return "", ErrClientIPRequired
	}
	a, err := netip.ParseAddr(raw)
	if err != nil {
		return "", ErrClientIPRequired
	}
	a = a.Unmap().WithZone("")
	if a.Is4() {
		return a.String(), nil
	}
	p, err := a.Prefix(64)
	if err != nil {
		return "", ErrClientIPRequired
	}
	return p.String(), nil
}

// ThrottleConfig sets the login brute-force policy (fixed windows, failures
// only).
//
//   - Hard blocks: PerPair failures for one (email, IP) block that pair; PerIP
//     failures from one IP block that IP. A window starts at the first failure
//     and is never extended; blocked attempts are rejected before any password
//     check and are not counted, so blocks always end.
//   - Soft pressure per email: once an email has more than EmailDelayAfter
//     failures in the window (from any IP), EVERY attempt for it, successful or
//     not, is delayed by EmailDelay. There is no per-email hard block, so
//     failures sprayed from many IPs cannot lock the real owner out; the delay
//     only slows guessing. LoginPressure exposes the counter so the HTTP layer
//     can demand a CAPTCHA.
//   - Challenge: once an email has more than ChallengeAfter failures in the
//     window, Login refuses with ErrChallengeRequired unless the HTTP layer set
//     LoginInput.ChallengePassed after verifying a CAPTCHA. The refusal happens
//     before any password check, is not counted as a failure, and is identical
//     for unknown emails. Without a CAPTCHA provider the HTTP layer never sets
//     ChallengePassed, so the threshold becomes a per-email lockout for the rest
//     of the window: an accepted trade-off, tune ChallengeAfter accordingly.
//   - While delayed, at most MaxInFlight attempts per email may be in progress
//     (parked in the delay or checking the password) at once; further ones get
//     ErrTooManyAttempts. This bounds parked goroutines and the parallel
//     guessing rate (about MaxInFlight attempts per EmailDelay) per email.
//   - A success clears only its own pair counter.
//
// ChallengeAfter and MaxInFlight default to 50 and 8 when zero.
type ThrottleConfig struct {
	Window          time.Duration
	PerPair         int
	PerIP           int
	EmailDelayAfter int
	EmailDelay      time.Duration
	ChallengeAfter  int
	MaxInFlight     int
}

// DefaultThrottle is used when ThrottleConfig is the zero value.
var DefaultThrottle = ThrottleConfig{
	Window: 15 * time.Minute, PerPair: 5, PerIP: 30,
	EmailDelayAfter: 20, EmailDelay: 750 * time.Millisecond,
	ChallengeAfter: 50, MaxInFlight: 8,
}

// Pressure is the per-email failure state for the HTTP layer.
type Pressure struct {
	EmailFailures int
	// Delayed is true when logins for the email are currently being delayed.
	Delayed bool
	// ChallengeRequired is true when Login currently demands a passed challenge,
	// so the HTTP layer can render the CAPTCHA proactively.
	ChallengeRequired bool
}

type limit struct {
	key string
	max int
}

type throttle struct {
	rdb    redis.Cmdable
	window time.Duration
}

var failScript = redis.NewScript(`
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n
`)

func sum(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:16])
}

func emailKey(email string) string { return "gatex:thr:email:" + sum(email) }

func loginLimits(c ThrottleConfig, email, ip string) []limit {
	return []limit{
		{"gatex:thr:pair:" + sum(email) + ":" + ip, c.PerPair},
		{"gatex:thr:ip:" + ip, c.PerIP},
	}
}

func (t *throttle) count(ctx context.Context, key string) (int, error) {
	n, err := t.rdb.Get(ctx, key).Int()
	if errors.Is(err, redis.Nil) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("throttle: %w", err)
	}
	return n, nil
}

// blockedFor returns how long until every reached counter has expired (the
// moment another attempt is allowed), or 0 when no counter reached its limit.
// A blocked counter without a TTL reports one second so the result stays > 0.
func (t *throttle) blockedFor(ctx context.Context, ls []limit) (time.Duration, error) {
	var wait time.Duration
	for _, l := range ls {
		n, err := t.count(ctx, l.key)
		if err != nil {
			return 0, err
		}
		if n < l.max {
			continue
		}
		ttl, err := t.rdb.PTTL(ctx, l.key).Result()
		if err != nil {
			return 0, fmt.Errorf("throttle: %w", err)
		}
		if ttl <= 0 {
			ttl = time.Second
		}
		wait = max(wait, ttl)
	}
	return wait, nil
}

// tooManyAttempts is ErrTooManyAttempts carrying the wait as metadata
// "retry_after_seconds". errors.Is(err, ErrTooManyAttempts) keeps matching
// (upstream's ApplicationError.Is compares code and reason).
func tooManyAttempts(wait time.Duration) error {
	secs := int64((wait + time.Second - 1) / time.Second)
	if secs < 1 {
		secs = 1
	}
	return ErrTooManyAttempts.WithMetadata(map[string]string{RetryAfterMetadataKey: strconv.FormatInt(secs, 10)})
}

func (t *throttle) fail(ctx context.Context, keys ...string) error {
	for _, k := range keys {
		if err := failScript.Run(ctx, t.rdb, []string{k}, t.window.Milliseconds()).Err(); err != nil {
			return fmt.Errorf("throttle: %w", err)
		}
	}
	return nil
}

func (t *throttle) clear(ctx context.Context, key string) {
	_ = t.rdb.Del(ctx, key).Err()
}

func inflightKey(email string) string { return "gatex:thr:inflight:" + sum(email) }

var acquireScript = redis.NewScript(`
local n = redis.call('INCR', KEYS[1])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
if n > tonumber(ARGV[1]) then redis.call('DECR', KEYS[1]) return 0 end
return n
`)

// acquire takes one in-flight slot for key; ok is false when max are taken. The
// counter has a safety TTL so a crashed process cannot leak slots for long.
func (t *throttle) acquire(ctx context.Context, key string, max int) (release func(), ok bool, err error) {
	n, err := acquireScript.Run(ctx, t.rdb, []string{key}, max, time.Minute.Milliseconds()).Int()
	if err != nil {
		return nil, false, fmt.Errorf("throttle: %w", err)
	}
	if n == 0 {
		return nil, false, nil
	}
	return func() {
		c, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		_ = t.rdb.Decr(c, key).Err()
	}, true, nil
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	tm := time.NewTimer(d)
	defer tm.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-tm.C:
		return nil
	}
}
