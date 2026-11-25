package authsvc

import (
	"context"
	"errors"
	"log/slog"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// MemberLookup is the slice of store.Store the guard and the platform-admin
// predicate need.
type MemberLookup interface {
	GetMemberByNativeUserIDRaw(ctx context.Context, nativeUserID int64) (*domain.Member, error)
	GetTeamByIDRaw(ctx context.Context, id int64) (*domain.Team, error)
	GetUserByIDRaw(ctx context.Context, id int64) (*domain.User, error)
}

// rowClass says how an upstream row relates to GateX.
type rowClass int

const (
	rowUnmapped      rowClass = iota // no gatex_members record: legacy / unmapped upstream row
	rowMember                        // synthetic member row (or a promoted one): never loginable upstream
	rowPlatformAdmin                 // the genuine platform-admin row
)

// classify is the single decision function behind the guard, select-team,
// hash sync and force-logout.
func classify(ctx context.Context, lk MemberLookup, native *service.User) (rowClass, error) {
	m, err := lk.GetMemberByNativeUserIDRaw(ctx, native.ID)
	if errors.Is(err, domain.ErrNotFound) {
		return rowUnmapped, nil
	}
	if err != nil {
		return rowMember, err
	}
	if native.Role != service.RoleAdmin || m.Status != domain.StatusActive || m.DeletedAt != nil {
		return rowMember, nil
	}
	team, err := lk.GetTeamByIDRaw(ctx, m.TeamID)
	if err != nil {
		return rowMember, err
	}
	if team.Kind != domain.KindRoot || team.Status != domain.StatusActive || team.DeletedAt != nil {
		return rowMember, nil
	}
	person, err := lk.GetUserByIDRaw(ctx, m.GatexUserID)
	if err != nil {
		return rowMember, err
	}
	if person.Status != domain.StatusActive || person.DeletedAt != nil ||
		domain.NormalizeEmail(native.Email) != domain.NormalizeEmail(person.Email) {
		return rowMember, nil
	}
	return rowPlatformAdmin, nil
}

// IsPlatformAdminRow reports whether native is a genuine platform-admin row: it
// has a gatex_members record, upstream role is admin, the member's team is the
// root team, the row's email equals the GateX person's real email, and
// everything is live: member active and not deleted, person active and not
// deleted, root team active and not deleted. A row failing any of these is a
// plain member row (the guard denies it). A synthetic-address row (even one promoted to admin upstream) is never
// a platform-admin row. Rows without any member record are not platform-admin
// rows either (they are upstream's business). A lookup error is returned; treat
// it as "no".
func IsPlatformAdminRow(ctx context.Context, lk MemberLookup, native *service.User) (bool, error) {
	if native == nil {
		return false, nil
	}
	c, err := classify(ctx, lk, native)
	return c == rowPlatformAdmin, err
}

// NewGuard builds the token-issue guard for service.SetGatexTokenGuard.
//
// Upstream login paths must never mint tokens for a team-member row: its email
// is a guessable synthetic address and its password is unusable by design.
// Rule: a row with no gatex_members record is allowed (legacy rows; but see
// BlockPlatformAdmin below for unmapped admins); a row with one (any status, including removed or deleted)
// is allowed only if it is the genuine platform-admin row (IsPlatformAdminRow);
// everything else, and any lookup failure, is denied with the same error as a
// wrong password.
//
// With BlockPlatformAdmin two more kinds of row are denied: the genuine
// platform-admin row, and any upstream row with role admin that has no member
// record (one created or promoted through the upstream admin user API; GateX
// does not know it and it would otherwise sign in upstream with no GateX
// CAPTCHA). GateX login is then the only way in for administrators. Unmapped
// role=user rows stay allowed. The denial is ALWAYS ErrInvalidCredentials, the
// answer of a wrong password: a distinct error would tell, for a right password,
// that the account exists and is an administrator, and would turn the upstream
// login into a password oracle. The real reason is logged (user id only).
//
// The guard only sees LOGIN-style issues; GateX's own sessions are minted with a
// session family (and so are their refreshes), which the upstream hook never
// guards, so they keep working.
func NewGuard(lk MemberLookup, opts ...GuardOption) service.GatexTokenGuard {
	var cfg guardConfig
	for _, o := range opts {
		o(&cfg)
	}
	return func(ctx context.Context, user *service.User) error {
		if user == nil {
			return ErrInvalidCredentials
		}
		c, err := classify(ctx, lk, user)
		if err != nil {
			slog.Error("gatex token guard lookup failed, denying", "user_id", user.ID, "error", err)
			return ErrInvalidCredentials
		}
		switch {
		case c == rowMember:
			return ErrInvalidCredentials
		case c == rowPlatformAdmin && cfg.blockPlatformAdmin:
			slog.Info("gatex token guard: upstream sign-in of the platform admin refused; sign in through GateX", "user_id", user.ID)
			return ErrInvalidCredentials
		case c == rowUnmapped && user.Role == service.RoleAdmin && cfg.blockPlatformAdmin:
			slog.Warn("gatex token guard: upstream sign-in of an admin row GateX does not manage refused", "user_id", user.ID)
			return ErrInvalidCredentials
		}
		return nil
	}
}

type guardConfig struct{ blockPlatformAdmin bool }

// GuardOption tunes NewGuard.
type GuardOption func(*guardConfig)

// BlockPlatformAdmin also denies upstream's own sign-in to the genuine
// platform-admin row and to unmapped role=admin rows (see NewGuard).
func BlockPlatformAdmin() GuardOption {
	return func(c *guardConfig) { c.blockPlatformAdmin = true }
}

// InstallGuard installs the guard into the upstream auth service.
func InstallGuard(lk MemberLookup, opts ...GuardOption) {
	service.SetGatexTokenGuard(NewGuard(lk, opts...))
}

// MustInstallGuard is what the wiring slice calls at startup: it marks the
// process as a GateX build (an uninstalled guard then denies every login) and
// installs the guard. Call service.RequireGatexTokenGuard() first thing in main
// as well, so even code that runs before this point is covered.
func MustInstallGuard(lk MemberLookup, opts ...GuardOption) {
	if lk == nil {
		panic("authsvc: MustInstallGuard needs a member lookup")
	}
	service.RequireGatexTokenGuard()
	InstallGuard(lk, opts...)
}
