package service

import (
	"context"
	"log/slog"
)

// GATEX-HOOK: per-key settings writes for the GateX system settings page
// (internal/gatex/syssettings). Upstream's PUT /admin/settings writes the whole
// object; this writes only the keys given.

// GatexSetSettingValues writes exactly the given keys (one upsert; no other key
// is touched) and then refreshes the in-process caches from storage, as a
// partial UpdateSettingsOmitting does: the setting caches, the onUpdate callback
// (HTML cache of the injected public settings) and the channel monitor
// listeners. It answers the settings it re-read for that refresh. A failed
// re-read is logged only and answers nil: the write has landed and the caches
// converge on their TTLs.
func (s *SettingService) GatexSetSettingValues(ctx context.Context, updates map[string]string) (*SystemSettings, error) {
	if len(updates) == 0 {
		return nil, nil
	}
	if err := s.settingRepo.SetMultiple(ctx, updates); err != nil {
		return nil, err
	}
	stored, err := s.GetAllSettings(ctx)
	if err != nil {
		slog.Warn("gatex: settings written but the caches were not refreshed", "error", err)
		if s.onUpdate != nil {
			s.onUpdate()
		}
		return nil, nil
	}
	s.refreshCachedSettings(stored)
	return stored, nil
}
