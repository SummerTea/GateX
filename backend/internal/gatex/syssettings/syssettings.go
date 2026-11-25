// Package syssettings is the small set of upstream switches the GateX 系统设置
// page edits now that the upstream console is hidden. Each write touches only
// the keys it names, and a value is read back the way upstream parses it
// (service.SystemSettings).
//
// Upstream's own PUT /admin/settings is a read-merge-write of the whole object
// on the client side: a console page loaded before one of these writes and
// saved after it stores the old value of the key again (last writer wins).
// With the console hidden (gatex.console off) nothing sends that PUT; an
// operator who turns the console on should not edit these switches in both
// places at once.
package syssettings

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"sync/atomic"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Store is the part of upstream's *service.SettingService used here.
type Store interface {
	GetAllSettings(ctx context.Context) (*service.SystemSettings, error)
	// GatexSetSettingValues writes the keys and answers what it re-read to
	// refresh the caches (nil when that read failed).
	GatexSetSettingValues(ctx context.Context, updates map[string]string) (*service.SystemSettings, error)
}

// Switch is one whitelisted boolean setting.
type Switch struct {
	// Key is the upstream settings key (and the JSON field of the API).
	Key string
	// read is upstream's parsed value (absent and unparsable values included).
	read func(*service.SystemSettings) bool
	// opsRuntime: the ops service keeps its own snapshot of this key.
	opsRuntime bool
}

// Switches is the whitelist, in page order.
var Switches = []Switch{
	{Key: service.SettingKeyModelPlazaEnabled, read: func(s *service.SystemSettings) bool { return s.ModelPlazaEnabled }},
	{Key: service.SettingKeyOpsMonitoringEnabled, read: func(s *service.SystemSettings) bool { return s.OpsMonitoringEnabled }, opsRuntime: true},
	{Key: service.SettingKeyAllowUserViewErrorRequests, read: func(s *service.SystemSettings) bool { return s.AllowUserViewErrorRequests }},
}

// Lookup returns the whitelisted switch named key.
func Lookup(key string) (Switch, bool) {
	for _, s := range Switches {
		if s.Key == key {
			return s, true
		}
	}
	return Switch{}, false
}

// Values maps every whitelisted key to its current value.
type Values map[string]bool

// ErrUnknownKey: the key is not in the whitelist.
var ErrUnknownKey = errors.New("syssettings: unknown setting key")

// ErrEmpty: a write named no key.
var ErrEmpty = errors.New("syssettings: no setting given")

// Service reads and writes the whitelisted switches.
type Service struct {
	store Store
	// locked are the switches a server config overrides (ops.enabled=false turns
	// ops monitoring off whatever the setting says). They are still stored when
	// written; the page shows them disabled.
	locked []string
	// opsRefresh reloads the ops runtime snapshot (OpsService.RefreshRuntimeSettings);
	// nil until set. Without it the snapshot converges on its own refresh loop.
	opsRefresh atomic.Pointer[func(context.Context) error]
}

// New returns the service over upstream's setting service. opsHardOff is
// config ops.enabled=false (upstream's hard switch).
func New(store Store, opsHardOff bool) *Service {
	s := &Service{store: store, locked: []string{}}
	if opsHardOff {
		s.locked = append(s.locked, service.SettingKeyOpsMonitoringEnabled)
	}
	return s
}

// Locked lists the switches the server config overrides, in page order (never
// nil, so the JSON answer has an empty list).
func (s *Service) Locked() []string { return append(make([]string, 0, len(s.locked)), s.locked...) }

// SetOpsRefresher installs the ops runtime reload (nil removes it).
func (s *Service) SetOpsRefresher(f func(context.Context) error) {
	if f == nil {
		s.opsRefresh.Store(nil)
		return
	}
	s.opsRefresh.Store(&f)
}

// Get returns the current value of every whitelisted switch.
func (s *Service) Get(ctx context.Context) (Values, error) {
	all, err := s.store.GetAllSettings(ctx)
	if err != nil {
		return nil, err
	}
	return valuesOf(all), nil
}

func valuesOf(all *service.SystemSettings) Values {
	out := make(Values, len(Switches))
	for _, sw := range Switches {
		out[sw.Key] = sw.read(all)
	}
	return out
}

// Set writes the given switches and nothing else. before is the state just
// ahead of the write (for the audit line); after is every switch as stored
// afterwards, taken from the read the write makes to refresh upstream's caches
// (or, if that read failed, before with the written keys applied). Each key is
// set to the value the caller gave, so concurrent writers of different keys
// cannot undo each other.
func (s *Service) Set(ctx context.Context, changes map[string]bool) (before, after Values, err error) {
	if len(changes) == 0 {
		return nil, nil, ErrEmpty
	}
	updates := make(map[string]string, len(changes))
	ops := false
	for key, v := range changes {
		sw, ok := Lookup(key)
		if !ok {
			return nil, nil, fmt.Errorf("%w: %q", ErrUnknownKey, key)
		}
		updates[key] = strconv.FormatBool(v)
		ops = ops || sw.opsRuntime
	}
	if before, err = s.Get(ctx); err != nil {
		return nil, nil, err
	}
	stored, err := s.store.GatexSetSettingValues(ctx, updates)
	if err != nil {
		return nil, nil, err
	}
	if ops {
		if f := s.opsRefresh.Load(); f != nil {
			// The value is stored; a failed reload only delays the ops snapshot
			// until its own refresh loop runs (30s), so it is not an error here.
			if rerr := (*f)(ctx); rerr != nil {
				slog.Warn("gatex: ops runtime settings not reloaded after a settings write", "error", rerr)
			}
		}
	}
	if stored != nil {
		return before, valuesOf(stored), nil
	}
	after = make(Values, len(before))
	for k, v := range before {
		after[k] = v
	}
	for k, v := range changes {
		after[k] = v
	}
	return before, after, nil
}
