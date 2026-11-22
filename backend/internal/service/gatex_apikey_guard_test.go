//go:build unit

package service

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"
)

// The two key guards are plain package state: every test here leaves them
// uninstalled, which is what every other test of this package expects.
func resetGatexAPIKeyGuards(t *testing.T) {
	t.Helper()
	SetGatexAPIKeyStatusGuard(nil)
	SetGatexAPIKeyDeleteGuard(nil)
	t.Cleanup(func() {
		SetGatexAPIKeyStatusGuard(nil)
		SetGatexAPIKeyDeleteGuard(nil)
	})
}

func gatexGuardService() (*APIKeyService, *apiKeyRepoStub, *apiKeyCacheStub) {
	repo := &apiKeyRepoStub{apiKey: &APIKey{ID: 42, UserID: 7, Key: "k", Status: StatusAPIKeyDisabled}}
	cache := &apiKeyCacheStub{}
	return &APIKeyService{apiKeyRepo: repo, cache: cache}, repo, cache
}

func gatexStatus(s string) *string { return &s }

// With no guard installed the checks are no-ops: Update and Delete behave
// exactly as upstream's.
func TestGatexAPIKeyGuards_NotInstalled(t *testing.T) {
	resetGatexAPIKeyGuards(t)
	ctx := context.Background()
	require.NoError(t, checkGatexAPIKeyStatusGuard(ctx, 42, StatusActive))
	require.NoError(t, checkGatexAPIKeyDeleteGuard(ctx, 42))

	svc, repo, cache := gatexGuardService()
	got, err := svc.Update(ctx, 42, 7, UpdateAPIKeyRequest{Status: gatexStatus(StatusActive)})
	require.NoError(t, err)
	require.Equal(t, StatusActive, got.Status)
	require.Len(t, repo.updatedKeys, 1)
	require.Equal(t, StatusActive, repo.updatedKeys[0].Status)
	require.Equal(t, []string{svc.authCacheKey("k")}, cache.deleteAuthKeys)

	svc, repo, cache = gatexGuardService()
	require.NoError(t, svc.Delete(ctx, 42, 7))
	require.Equal(t, []int64{42}, repo.deletedIDs)
	require.Equal(t, []string{svc.authCacheKey("k")}, cache.deleteAuthKeys)
}

// An installed status guard is asked with the key and the requested status; its
// refusal is what Update returns, and nothing is written or invalidated.
func TestGatexAPIKeyStatusGuard_RefusalPropagates(t *testing.T) {
	resetGatexAPIKeyGuards(t)
	ctx := context.Background()
	refused := errors.New("locked by an administrator")
	type call struct {
		id     int64
		status string
	}
	var calls []call
	SetGatexAPIKeyStatusGuard(func(_ context.Context, keyID int64, newStatus string) error {
		calls = append(calls, call{keyID, newStatus})
		if newStatus == StatusActive {
			return refused
		}
		return nil
	})

	svc, repo, cache := gatexGuardService()
	got, err := svc.Update(ctx, 42, 7, UpdateAPIKeyRequest{Status: gatexStatus(StatusActive)})
	require.ErrorIs(t, err, refused)
	require.Nil(t, got)
	require.Empty(t, repo.updatedKeys, "nothing is written")
	require.Empty(t, cache.deleteAuthKeys)
	require.Equal(t, []call{{42, StatusActive}}, calls)

	// A status the guard allows goes through.
	got, err = svc.Update(ctx, 42, 7, UpdateAPIKeyRequest{Status: gatexStatus(StatusAPIKeyDisabled)})
	require.NoError(t, err)
	require.Equal(t, StatusAPIKeyDisabled, got.Status)
	require.Len(t, repo.updatedKeys, 1)
	require.Equal(t, []call{{42, StatusActive}, {42, StatusAPIKeyDisabled}}, calls)

	// An update that does not ask for a status does not ask the guard.
	name := "renamed"
	_, err = svc.Update(ctx, 42, 7, UpdateAPIKeyRequest{Name: &name})
	require.NoError(t, err)
	require.Len(t, calls, 2)

	// Somebody else's key: upstream's own refusal comes first, the guard is not asked.
	_, err = svc.Update(ctx, 42, 8, UpdateAPIKeyRequest{Status: gatexStatus(StatusActive)})
	require.ErrorIs(t, err, ErrInsufficientPerms)
	require.Len(t, calls, 2)

	// Uninstalled again, the same request is upstream's.
	SetGatexAPIKeyStatusGuard(nil)
	got, err = svc.Update(ctx, 42, 7, UpdateAPIKeyRequest{Status: gatexStatus(StatusActive)})
	require.NoError(t, err)
	require.Equal(t, StatusActive, got.Status)
}

// An installed delete guard's refusal is what Delete returns: the key is not
// deleted and its cache entry stays.
func TestGatexAPIKeyDeleteGuard_RefusalPropagates(t *testing.T) {
	resetGatexAPIKeyGuards(t)
	ctx := context.Background()
	refused := errors.New("locked by an administrator")
	var asked []int64
	deny := true
	SetGatexAPIKeyDeleteGuard(func(_ context.Context, keyID int64) error {
		asked = append(asked, keyID)
		if deny {
			return refused
		}
		return nil
	})

	svc, repo, cache := gatexGuardService()
	require.ErrorIs(t, svc.Delete(ctx, 42, 7), refused)
	require.Empty(t, repo.deletedIDs, "nothing is deleted")
	require.Empty(t, cache.deleteAuthKeys)
	require.Equal(t, []int64{42}, asked)

	// Not the owner, or no such key: upstream's own answers, the guard is not asked.
	require.ErrorIs(t, svc.Delete(ctx, 42, 8), ErrInsufficientPerms)
	missing := &APIKeyService{apiKeyRepo: &apiKeyRepoStub{getByIDErr: ErrAPIKeyNotFound}, cache: cache}
	require.ErrorIs(t, missing.Delete(ctx, 99, 7), ErrAPIKeyNotFound)
	require.Equal(t, []int64{42}, asked)

	// The status guard has no say in a delete, and a guard that allows lets it through.
	SetGatexAPIKeyStatusGuard(func(context.Context, int64, string) error { return refused })
	deny = false
	require.NoError(t, svc.Delete(ctx, 42, 7))
	require.Equal(t, []int64{42}, repo.deletedIDs)
	require.Equal(t, []string{svc.authCacheKey("k")}, cache.deleteAuthKeys)
}
