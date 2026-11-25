package service

import (
	"context"
	"log/slog"
)

// GATEX-HOOK: per-key settings access for the GateX system settings page
// (internal/gatex/syssettings). Upstream's PUT /admin/settings writes the whole
// object; these write only the keys given.

// GatexGetSettingValues returns the stored values of keys. A key that is not
// stored is absent from the map.
func (s *SettingService) GatexGetSettingValues(ctx context.Context, keys []string) (map[string]string, error) {
	return s.settingRepo.GetMultiple(ctx, keys)
}

// GatexSetSettingValues writes exactly the given keys (one upsert; no other key
// is touched) and then refreshes the in-process caches from storage, as a
// partial UpdateSettingsOmitting does: the setting caches, the onUpdate callback
// (HTML cache of the injected public settings) and the channel monitor
// listeners. A failed cache refresh is logged only: the write has landed and
// the caches converge on their TTLs.
func (s *SettingService) GatexSetSettingValues(ctx context.Context, updates map[string]string) error {
	if len(updates) == 0 {
		return nil
	}
	if err := s.settingRepo.SetMultiple(ctx, updates); err != nil {
		return err
	}
	stored, err := s.GetAllSettings(ctx)
	if err != nil {
		slog.Warn("gatex: settings written but the caches were not refreshed", "error", err)
		if s.onUpdate != nil {
			s.onUpdate()
		}
		return nil
	}
	s.refreshCachedSettings(stored)
	return nil
}
