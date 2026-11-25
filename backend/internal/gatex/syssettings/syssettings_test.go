//go:build unit

package syssettings_test

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/syssettings"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// fakeStore keeps raw values and parses them as upstream does for the three switches.
type fakeStore struct {
	values  map[string]string
	writes  []map[string]string
	readErr error
}

func (f *fakeStore) GetAllSettings(context.Context) (*service.SystemSettings, error) {
	if f.readErr != nil {
		return nil, f.readErr
	}
	return &service.SystemSettings{
		ModelPlazaEnabled:          f.values[service.SettingKeyModelPlazaEnabled] == "true",
		OpsMonitoringEnabled:       f.values[service.SettingKeyOpsMonitoringEnabled] != "false",
		AllowUserViewErrorRequests: f.values[service.SettingKeyAllowUserViewErrorRequests] == "true",
	}, nil
}

func (f *fakeStore) GatexSetSettingValues(_ context.Context, u map[string]string) error {
	f.writes = append(f.writes, u)
	for k, v := range u {
		f.values[k] = v
	}
	return nil
}

func TestWhitelist(t *testing.T) {
	keys := make([]string, 0, len(syssettings.Switches))
	for _, s := range syssettings.Switches {
		keys = append(keys, s.Key)
	}
	require.Equal(t, []string{"model_plaza_enabled", "ops_monitoring_enabled", "allow_user_view_error_requests"}, keys)
	_, ok := syssettings.Lookup("openai_advanced_scheduler_enabled")
	require.False(t, ok)
}

func TestGetReadsUpstreamParse(t *testing.T) {
	st := &fakeStore{values: map[string]string{}}
	v, err := syssettings.New(st).Get(context.Background())
	require.NoError(t, err)
	// Absent keys: plaza off, ops on (upstream's default), error view off.
	require.Equal(t, syssettings.Values{"model_plaza_enabled": false, "ops_monitoring_enabled": true, "allow_user_view_error_requests": false}, v)
}

func TestSetWritesOnlyGivenKeys(t *testing.T) {
	st := &fakeStore{values: map[string]string{"site_name": "x"}}
	svc := syssettings.New(st)
	opsCalls := 0
	svc.SetOpsRefresher(func(context.Context) error { opsCalls++; return nil })

	before, after, err := svc.Set(context.Background(), map[string]bool{"model_plaza_enabled": true})
	require.NoError(t, err)
	require.False(t, before["model_plaza_enabled"])
	require.True(t, after["model_plaza_enabled"])
	require.Equal(t, []map[string]string{{"model_plaza_enabled": "true"}}, st.writes)
	require.Equal(t, "x", st.values["site_name"])
	require.Zero(t, opsCalls, "the ops snapshot is reloaded only for its own key")

	_, after, err = svc.Set(context.Background(), map[string]bool{"ops_monitoring_enabled": false})
	require.NoError(t, err)
	require.False(t, after["ops_monitoring_enabled"])
	require.Equal(t, 1, opsCalls)
}

func TestSetOpsRefreshFailureIsNotAnError(t *testing.T) {
	st := &fakeStore{values: map[string]string{}}
	svc := syssettings.New(st)
	svc.SetOpsRefresher(func(context.Context) error { return errors.New("db down") })
	_, after, err := svc.Set(context.Background(), map[string]bool{"ops_monitoring_enabled": false})
	require.NoError(t, err)
	require.False(t, after["ops_monitoring_enabled"])
}

func TestSetRejects(t *testing.T) {
	st := &fakeStore{values: map[string]string{}}
	svc := syssettings.New(st)

	_, _, err := svc.Set(context.Background(), nil)
	require.ErrorIs(t, err, syssettings.ErrEmpty)

	_, _, err = svc.Set(context.Background(), map[string]bool{"model_plaza_enabled": true, "backend_mode_enabled": true})
	require.ErrorIs(t, err, syssettings.ErrUnknownKey)
	require.Empty(t, st.writes, "nothing is written when any key is refused")

	st.readErr = errors.New("db down")
	_, _, err = svc.Set(context.Background(), map[string]bool{"model_plaza_enabled": true})
	require.Error(t, err)
	require.Empty(t, st.writes)
}
