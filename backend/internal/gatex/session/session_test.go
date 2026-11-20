//go:build unit

package session_test

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/session"
)

const ttl = 7 * 24 * time.Hour

func newStore(t *testing.T) (*session.Store, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = rdb.Close() })
	s, err := session.New(rdb, ttl)
	require.NoError(t, err)
	return s, mr
}

func TestCreateGetAndStorageIsHashed(t *testing.T) {
	s, mr := newStore(t)
	ctx := context.Background()
	tok, sess, err := s.Create(ctx, 42, "bind", "ep")
	require.NoError(t, err)
	require.Regexp(t, `^gxs_[0-9a-f]{64}$`, tok)

	got, err := s.Get(ctx, tok)
	require.NoError(t, err)
	require.Equal(t, int64(42), got.GatexUserID)
	require.Equal(t, "bind", got.BindingHash)
	require.Equal(t, sess.ID, got.ID)

	for _, k := range mr.Keys() {
		require.NotContains(t, k, tok)
		v, err := mr.Get(k)
		if err == nil {
			require.NotContains(t, v, tok)
		}
		for _, m := range mustMembers(mr, k) {
			require.NotContains(t, m, tok)
		}
	}
	require.True(t, mr.Exists("gatex:sess:"+session.HashToken(tok)))
}

func mustMembers(mr *miniredis.Miniredis, k string) []string {
	m, err := mr.Members(k)
	if err != nil {
		return nil
	}
	return m
}

func TestAbsoluteTTLNotSliding(t *testing.T) {
	s, mr := newStore(t)
	ctx := context.Background()
	tok, _, err := s.Create(ctx, 1, "", "")
	require.NoError(t, err)
	key := "gatex:sess:" + session.HashToken(tok)
	require.Equal(t, ttl, mr.TTL(key))

	mr.FastForward(time.Hour)
	require.NoError(t, s.AddFamily(ctx, tok, "f1"))
	_, err = s.Get(ctx, tok)
	require.NoError(t, err)
	require.Equal(t, ttl-time.Hour, mr.TTL(key), "use must not extend the lifetime")
	require.Equal(t, ttl-time.Hour, mr.TTL(key+":fam"), "families expire with the session")

	mr.FastForward(ttl)
	_, err = s.Get(ctx, tok)
	require.ErrorIs(t, err, session.ErrNotFound)
	require.ErrorIs(t, s.AddFamily(ctx, tok, "f2"), session.ErrNotFound)
}

func TestMalformedTokensAreNotFound(t *testing.T) {
	s, _ := newStore(t)
	for _, tok := range []string{"", "gxs_", "gxs_zz", "abc", "gxs_" + string(make([]byte, 64))} {
		_, err := s.Get(context.Background(), tok)
		require.ErrorIs(t, err, session.ErrNotFound, tok)
	}
}

func TestRevokeReturnsFamiliesAndBlocksFurtherAdds(t *testing.T) {
	s, mr := newStore(t)
	ctx := context.Background()
	tok, _, _ := s.Create(ctx, 5, "", "")
	require.NoError(t, s.AddFamily(ctx, tok, "a"))
	require.NoError(t, s.AddFamily(ctx, tok, "b"))
	fams, err := s.Revoke(ctx, tok)
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"a", "b"}, fams)
	require.ErrorIs(t, s.AddFamily(ctx, tok, "c"), session.ErrNotFound)
	_, err = s.Get(ctx, tok)
	require.ErrorIs(t, err, session.ErrNotFound)
	for _, k := range mr.Keys() {
		require.NotContains(t, k, ":fam", "no orphaned family set")
	}
	fams, err = s.Revoke(ctx, tok)
	require.NoError(t, err)
	require.Empty(t, fams)
}

func TestRevokeUserExceptCurrent(t *testing.T) {
	s, _ := newStore(t)
	ctx := context.Background()
	a, _, _ := s.Create(ctx, 9, "", "")
	b, _, _ := s.Create(ctx, 9, "", "")
	other, _, _ := s.Create(ctx, 10, "", "")
	require.NoError(t, s.AddFamily(ctx, a, "fa"))
	require.NoError(t, s.AddFamily(ctx, b, "fb"))
	require.NoError(t, s.AddFamily(ctx, other, "fo"))

	fams, err := s.RevokeUser(ctx, 9, a)
	require.NoError(t, err)
	require.Equal(t, []string{"fb"}, fams)
	_, err = s.Get(ctx, a)
	require.NoError(t, err)
	_, err = s.Get(ctx, b)
	require.ErrorIs(t, err, session.ErrNotFound)
	_, err = s.Get(ctx, other)
	require.NoError(t, err, "other people are untouched")

	fams, err = s.RevokeUser(ctx, 9, "")
	require.NoError(t, err)
	require.Equal(t, []string{"fa"}, fams)
}

func TestFamilyCap(t *testing.T) {
	s, _ := newStore(t)
	ctx := context.Background()
	tok, _, _ := s.Create(ctx, 1, "", "")
	for i := 0; i < session.MaxFamilies; i++ {
		require.NoError(t, s.AddFamily(ctx, tok, fmt.Sprintf("f%d", i)))
	}
	require.ErrorIs(t, s.AddFamily(ctx, tok, "over"), session.ErrTooManyFamilies)
	require.NoError(t, s.AddFamily(ctx, tok, "f0"), "re-adding a known family is idempotent")
}

// Parallel adds must all land: the family list is never corrupted or lost.
func TestConcurrentAddFamilyKeepsEveryFamily(t *testing.T) {
	s, _ := newStore(t)
	ctx := context.Background()
	tok, _, _ := s.Create(ctx, 1, "", "")
	const n = 100
	var wg sync.WaitGroup
	errs := make(chan error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs <- s.AddFamily(ctx, tok, fmt.Sprintf("fam-%03d", i))
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		require.NoError(t, err)
	}
	got, err := s.Get(ctx, tok)
	require.NoError(t, err)
	require.Len(t, got.Families, n)
}

// Racing revoke against adds: every add either fails or its family is returned
// by a revoke, so no recorded family is ever left behind unrevoked.
func TestRevokeRacingAddsLeavesNoOrphans(t *testing.T) {
	for round := 0; round < 20; round++ {
		s, _ := newStore(t)
		ctx := context.Background()
		tok, _, _ := s.Create(ctx, 1, "", "")
		const n = 30
		var mu sync.Mutex
		added := map[string]bool{}
		var wg sync.WaitGroup
		for i := 0; i < n; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				f := fmt.Sprintf("f%d", i)
				if err := s.AddFamily(ctx, tok, f); err == nil {
					mu.Lock()
					added[f] = true
					mu.Unlock()
				}
			}(i)
		}
		var revoked []string
		wg.Add(1)
		go func() {
			defer wg.Done()
			revoked, _ = s.Revoke(ctx, tok)
		}()
		wg.Wait()
		late, _ := s.Revoke(ctx, tok)
		all := map[string]bool{}
		for _, f := range append(revoked, late...) {
			all[f] = true
		}
		for f := range added {
			require.True(t, all[f], "family %s recorded but never returned by a revoke", f)
		}
	}
}

func TestSetEpochKeepsTTLAndNeverResurrects(t *testing.T) {
	s, mr := newStore(t)
	ctx := context.Background()
	tok, _, err := s.Create(ctx, 3, "b", "old")
	require.NoError(t, err)
	got, err := s.Get(ctx, tok)
	require.NoError(t, err)
	require.Equal(t, "old", got.Epoch)

	mr.FastForward(time.Hour)
	require.NoError(t, s.SetEpoch(ctx, tok, "new"))
	got, err = s.Get(ctx, tok)
	require.NoError(t, err)
	require.Equal(t, "new", got.Epoch)
	require.Equal(t, "b", got.BindingHash)
	require.Equal(t, ttl-time.Hour, mr.TTL("gatex:sess:"+session.HashToken(tok)), "lifetime unchanged")

	_, err = s.Revoke(ctx, tok)
	require.NoError(t, err)
	require.ErrorIs(t, s.SetEpoch(ctx, tok, "again"), session.ErrNotFound)
	_, err = s.Get(ctx, tok)
	require.ErrorIs(t, err, session.ErrNotFound, "a revoked session is not resurrected")
}
