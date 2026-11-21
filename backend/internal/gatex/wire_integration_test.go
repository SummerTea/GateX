//go:build integration

package gatex

import (
	"context"
	"testing"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/stretchr/testify/require"

	dbent "github.com/Wei-Shaw/sub2api/ent"
	_ "github.com/Wei-Shaw/sub2api/ent/runtime"
	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/gatex/internal/testharness"
	"github.com/Wei-Shaw/sub2api/internal/repository"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// The challenge info exposes public values only: never a secret key.
func TestCaptchaAdapterInfoPublicValuesOnly(t *testing.T) {
	db := testharness.New(t)
	ent := dbent.NewClient(dbent.Driver(entsql.OpenDB(dialect.Postgres, db.DB)))
	t.Cleanup(func() { _ = ent.Close() })
	svc := service.NewSettingService(repository.NewSettingRepository(ent), &config.Config{})
	a := &captchaAdapter{settings: svc}
	set := func(k, v string) {
		_, err := db.Exec(`INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, k, v)
		require.NoError(t, err)
	}
	require.Equal(t, "", a.Info(context.Background()).Provider)

	set(service.SettingKeyTencentCaptchaEnabled, "true")
	set(service.SettingKeyTencentCaptchaAppID, "190000001")
	set(service.SettingKeyTencentCaptchaAppSecretKey, "tencent-app-secret")
	set(service.SettingKeyTencentCaptchaCloudSecretKey, "tencent-cloud-secret")
	set(service.SettingKeyTencentCaptchaRegion, "intl")
	info := a.Info(context.Background())
	require.Equal(t, "tencent", info.Provider)
	require.Equal(t, "190000001", info.SiteKey)
	require.Equal(t, map[string]string{"region": "intl"}, info.Extra)
	require.NotContains(t, info.SiteKey+info.Extra["region"], "secret")
}
