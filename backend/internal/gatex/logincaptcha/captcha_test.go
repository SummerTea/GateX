//go:build unit

package logincaptcha_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image/png"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/logincaptcha"
)

func newSvc(t *testing.T, expire time.Duration) (*logincaptcha.Service, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = rdb.Close() })
	s, err := logincaptcha.New(rdb, "unit-test-secret", expire)
	require.NoError(t, err)
	return s, mr
}

func TestCreateAndVerify(t *testing.T) {
	s, mr := newSvc(t, 0)
	ctx := context.Background()
	ch, answer, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	require.NotEmpty(t, answer)
	require.Equal(t, logincaptcha.DefaultExpire, ch.ExpiresIn)

	// A PNG data URL; the answer is not in the response text, nor stored in clear.
	require.True(t, strings.HasPrefix(ch.Image, "data:image/png;base64,"))
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(ch.Image, "data:image/png;base64,"))
	require.NoError(t, err)
	img, err := png.Decode(bytes.NewReader(raw))
	require.NoError(t, err)
	require.Positive(t, img.Bounds().Dx())
	require.NotContains(t, ch.ID, answer+answer, "the id is opaque")
	for _, k := range mr.Keys() {
		v, _ := mr.Get(k)
		if strings.HasPrefix(k, "gatex:captcha:") && !strings.Contains(k, ":ip:") {
			require.NotEqual(t, answer, v, "only a digest of the answer is stored")
			require.NotContains(t, v, answer+" ")
			require.Len(t, v, 64)
			require.NotEqual(t, answer, strings.TrimPrefix(k, "gatex:captcha:"))
			require.Positive(t, mr.TTL(k), "the entry has a lifetime")
		}
	}

	require.NoError(t, s.Verify(ctx, ch.ID, answer))
	// Spent: the same id never verifies again, right answer or not.
	require.ErrorIs(t, s.Verify(ctx, ch.ID, answer), logincaptcha.ErrInvalid)
}

func TestWrongAnswerSpendsTheChallenge(t *testing.T) {
	s, _ := newSvc(t, 0)
	ctx := context.Background()
	ch, answer, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	require.ErrorIs(t, s.Verify(ctx, ch.ID, answer+"1"), logincaptcha.ErrInvalid)
	require.ErrorIs(t, s.Verify(ctx, ch.ID, answer), logincaptcha.ErrInvalid, "no second guess at the same challenge")
}

func TestMissingUnknownAndExpired(t *testing.T) {
	s, mr := newSvc(t, 30*time.Second)
	ctx := context.Background()
	require.ErrorIs(t, s.Verify(ctx, "", "12"), logincaptcha.ErrRequired)
	require.ErrorIs(t, s.Verify(ctx, "abc", ""), logincaptcha.ErrRequired)
	require.ErrorIs(t, s.Verify(ctx, "  ", " "), logincaptcha.ErrRequired)
	require.ErrorIs(t, s.Verify(ctx, "no-such-id", "12"), logincaptcha.ErrInvalid)
	require.ErrorIs(t, s.Verify(ctx, strings.Repeat("a", 129), "12"), logincaptcha.ErrInvalid)

	ch, answer, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	mr.FastForward(31 * time.Second)
	require.ErrorIs(t, s.Verify(ctx, ch.ID, answer), logincaptcha.ErrInvalid, "expired")

	// Whitespace around a right answer is tolerated.
	ch, answer, err = s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	require.NoError(t, s.Verify(ctx, " "+ch.ID+" ", " "+answer+" "))
}

func TestAnswerIsBoundToItsId(t *testing.T) {
	s, _ := newSvc(t, 0)
	ctx := context.Background()
	a, ansA, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	b, ansB, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	_ = a
	if ansA != ansB {
		require.ErrorIs(t, s.Verify(ctx, b.ID, ansA), logincaptcha.ErrInvalid)
	}
}

func TestCreationIsRateLimitedPerIP(t *testing.T) {
	s, mr := newSvc(t, 0)
	ctx := context.Background()
	for i := 0; i < logincaptcha.PerMinute; i++ {
		_, err := s.Create(ctx, "10.0.0.1")
		require.NoError(t, err, i)
	}
	_, err := s.Create(ctx, "10.0.0.1")
	var limited *logincaptcha.RateLimitedError
	require.True(t, errors.As(err, &limited), "%v", err)
	require.Positive(t, limited.RetryAfter)
	require.LessOrEqual(t, limited.RetryAfter, time.Minute)

	// Another client is not affected.
	_, err = s.Create(ctx, "10.0.0.2")
	require.NoError(t, err)

	// A minute later the window is over (the hourly bucket still has room).
	mr.FastForward(time.Minute + time.Second)
	_, err = s.Create(ctx, "10.0.0.1")
	require.NoError(t, err)
}

func TestHourlyLimit(t *testing.T) {
	s, mr := newSvc(t, 0)
	ctx := context.Background()
	made := 0
	for made < logincaptcha.PerHour {
		for i := 0; i < logincaptcha.PerMinute && made < logincaptcha.PerHour; i++ {
			_, err := s.Create(ctx, "10.0.0.9")
			require.NoError(t, err)
			made++
		}
		mr.FastForward(time.Minute + time.Second)
	}
	_, err := s.Create(ctx, "10.0.0.9")
	var limited *logincaptcha.RateLimitedError
	require.True(t, errors.As(err, &limited), "%v", err)
	require.Greater(t, limited.RetryAfter, time.Minute, "the hourly window is the one that applies")
}

func TestStoreFailureFailsClosed(t *testing.T) {
	s, mr := newSvc(t, 0)
	ctx := context.Background()
	ch, answer, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	mr.Close()
	require.ErrorIs(t, s.Verify(ctx, ch.ID, answer), logincaptcha.ErrUnavailable, "a right answer is not let through")
	_, err = s.Create(ctx, "10.0.0.1")
	require.ErrorIs(t, err, logincaptcha.ErrUnavailable)
}

func TestRenderAllGlyphs(t *testing.T) {
	for _, q := range []string{"49 + 49 = ?", "9 x 9 = ?", "1 + 1 = ?", "0123456789 + x = ?"} {
		raw, err := logincaptcha.RenderForTest(q)
		require.NoError(t, err, q)
		img, err := png.Decode(bytes.NewReader(raw))
		require.NoError(t, err, q)
		require.Equal(t, 64, img.Bounds().Dy())
	}
}

// Requests refused by the minute window must not use up the hourly window.
func TestRefusedRequestsDoNotCountTowardsTheHour(t *testing.T) {
	s, mr := newSvc(t, 0)
	ctx := context.Background()
	for i := 0; i < logincaptcha.PerMinute; i++ {
		_, err := s.Create(ctx, "10.0.0.1")
		require.NoError(t, err)
	}
	for i := 0; i < 40; i++ {
		_, err := s.Create(ctx, "10.0.0.1")
		var limited *logincaptcha.RateLimitedError
		require.True(t, errors.As(err, &limited), i)
	}
	counts := map[string]string{}
	for _, k := range mr.Keys() {
		if strings.Contains(k, ":ip:") {
			v, _ := mr.Get(k)
			counts[k[strings.Index(k, ":ip:")+4:strings.Index(k, ":ip:")+5]] = v
		}
	}
	require.Equal(t, map[string]string{"m": "30", "h": "30"}, counts, "only issued challenges are counted, in both windows")
}

func TestNewChecksTheLifetime(t *testing.T) {
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = rdb.Close() })
	for _, ok := range []time.Duration{0, logincaptcha.MinExpire, 2 * time.Minute, logincaptcha.MaxExpire} {
		s, err := logincaptcha.New(rdb, "s", ok)
		require.NoError(t, err, ok)
		if ok == 0 {
			require.Equal(t, logincaptcha.DefaultExpire, s.Expire())
		}
	}
	for _, bad := range []time.Duration{-time.Second, time.Nanosecond, 120, time.Millisecond, logincaptcha.MinExpire - 1, logincaptcha.MaxExpire + 1, time.Hour} {
		_, err := logincaptcha.New(rdb, "s", bad)
		require.Error(t, err, bad)
	}
}

func TestMalformedIDNeverReachesTheStore(t *testing.T) {
	s, mr := newSvc(t, 0)
	ctx := context.Background()
	ch, answer, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	require.Len(t, ch.ID, 48)
	mr.Close() // a store failure would be ErrUnavailable
	for _, id := range []string{"abc", strings.ToUpper(ch.ID), ch.ID + "0", ch.ID[:47], strings.Repeat("g", 48), "../" + ch.ID[3:]} {
		require.ErrorIs(t, s.Verify(ctx, id, answer), logincaptcha.ErrInvalid, id)
	}
	require.ErrorIs(t, s.Verify(ctx, ch.ID, answer), logincaptcha.ErrUnavailable, "a well-formed id does go to the store")
}

func TestAnswerIsAnIntegerOfASCIIDigits(t *testing.T) {
	s, _ := newSvc(t, 0)
	ctx := context.Background()
	s.SetGeneratorForTest(func() (string, string, error) { return "3 + 4 = ?", "7", nil })
	solve := func(answer string) error {
		ch, _, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
		require.NoError(t, err)
		return s.Verify(ctx, ch.ID, answer)
	}
	for _, ok := range []string{"7", "07", "007", " 7 "} {
		require.NoError(t, solve(ok), ok)
	}
	for _, bad := range []string{"8", "-7", "+7", "7.0", "7,0", "0x7", "1 2", "七", "７", "٧", "7a", "00000000000000007"} {
		require.ErrorIs(t, solve(bad), logincaptcha.ErrInvalid, bad)
	}
}

func TestOnlyOneConcurrentVerifySucceeds(t *testing.T) {
	s, _ := newSvc(t, 0)
	ctx := context.Background()
	ch, answer, err := s.CreateWithAnswerForTest(ctx, "10.0.0.1")
	require.NoError(t, err)
	const n = 24
	errs := make([]error, n)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			errs[i] = s.Verify(ctx, ch.ID, answer)
		}(i)
	}
	close(start)
	wg.Wait()
	okCount := 0
	for _, e := range errs {
		if e == nil {
			okCount++
		} else {
			require.ErrorIs(t, e, logincaptcha.ErrInvalid)
		}
	}
	require.Equal(t, 1, okCount)
}

func TestCreateWithAnswerForTestIsConcurrencySafe(t *testing.T) {
	s, _ := newSvc(t, 0)
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ch, answer, err := s.CreateWithAnswerForTest(context.Background(), "10.0.1."+strconv.Itoa(i))
			if assert.NoError(t, err) {
				assert.NoError(t, s.Verify(context.Background(), ch.ID, answer))
			}
		}(i)
	}
	wg.Wait()
}

func TestNewRejectsBadArguments(t *testing.T) {
	_, err := logincaptcha.New(nil, "s", 0)
	require.Error(t, err)
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = rdb.Close() })
	_, err = logincaptcha.New(rdb, "  ", 0)
	require.Error(t, err)
}
