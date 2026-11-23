package teamsvc

import (
	"context"
	"errors"
	"log/slog"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// RowFailure is a row the service could not bring into the wanted state.
type RowFailure struct {
	MemberID     int64
	NativeUserID int64
	Reason       string
	// Disabled: a failed group revocation was contained by disabling the row.
	Disabled bool
	// Exposed: a failed group revocation could not be contained; the row still
	// carries the revoked group.
	Exposed bool
}

// DanglingGrant is a removed team grant of a deleted group.
type DanglingGrant = store.DanglingGrant

// RowChange is a repaired upstream status.
type RowChange struct {
	MemberID     int64
	NativeUserID int64
	From, To     string
}

// Tamper is an upstream row edited behind GateX's back. It is only reported.
type Tamper struct {
	MemberID     int64
	NativeUserID int64
	Field        string // email | role | row
	Expected     string
	Actual       string
}

// AdminRow is a member whose upstream row has role=admin.
type AdminRow struct {
	MemberID     int64
	TeamID       int64
	TeamCode     string
	NativeUserID int64
	Email        string // the upstream row's email
	InRootTeam   bool
	MemberRole   string
	// Suspicious: not a root-team team_admin, i.e. not what bootstrap creates.
	Suspicious bool
}

// AdminRowAnomaly is a protected platform-admin row (a root-team admin row) that
// the auth slice does not classify as genuine, e.g. because its upstream email
// drifted, the person is disabled or the membership was removed. It is only
// reported, never acted on.
type AdminRowAnomaly struct {
	MemberID     int64
	NativeUserID int64
	TeamCode     string
	Reason       string
}

// ReconcileReport is the outcome of Reconcile.
type ReconcileReport struct {
	Scanned     int
	StatusFixed []RowChange
	// OverriddenUpstreamDisable lists rows an upstream admin had disabled by
	// hand although GateX says they must be active; Reconcile re-enabled them
	// (GateX is the source of truth).
	OverriddenUpstreamDisable []RowChange
	GroupsFixed               []int64 // member ids whose upstream allowed groups were repaired
	// DanglingGrants are the team grants removed because their group was
	// soft-deleted upstream (housekeeping only: upstream's group deletion already
	// took the group out of the members' allowed groups, and GateX's readers
	// ignore such grants). Members are not re-projected for them.
	DanglingGrants []DanglingGrant
	Purged         []int64 // member ids whose interrupted purge was finished
	Failed         []RowFailure
	Tampered       []Tamper
	// AdminRowAnomalies lists protected admin rows that are not genuine (see AdminRowAnomaly).
	AdminRowAnomalies []AdminRowAnomaly
	// ContainedTampered lists member rows demoted by ReconcileOptions.ContainTampered.
	ContainedTampered []int64
	// AdminRows lists every member row with upstream role=admin, suspicious
	// ones flagged. Roles are never changed automatically.
	AdminRows []AdminRow
}

// Reconcile re-projects the effective status and team grants onto the upstream
// rows under scopePath, reports rows edited behind GateX's back (email, role,
// missing; reported only, never "fixed") and finishes interrupted team purges.
// Platform only.
//
// GateX is the source of truth for status: Reconcile converges upstream TO
// GateX, which includes re-enabling a row that an upstream admin disabled by
// hand (listed in OverriddenUpstreamDisable). Every member row whose upstream
// role is admin is listed in AdminRows; the ones that are not a root-team
// team_admin are flagged Suspicious and logged at error level.
func (s *Service) Reconcile(ctx context.Context, a Actor, scopePath string) (*ReconcileReport, error) {
	return s.ReconcileWith(ctx, a, scopePath, ReconcileOptions{})
}

// ReconcileOptions tunes ReconcileWith.
type ReconcileOptions struct {
	// ContainTampered runs ContainTamperedAdminRow for every member row whose
	// upstream role is admin without being a genuine platform-admin row (demote,
	// project, revoke sessions, rotate the password). Default false: such rows
	// are only reported.
	ContainTampered bool
}

// ReconcileWith is Reconcile with options. Platform only.
func (s *Service) ReconcileWith(ctx context.Context, a Actor, scopePath string, o ReconcileOptions) (*ReconcileReport, error) {
	if err := a.requirePlatform(); err != nil {
		return nil, err
	}
	if !domain.InScope(a.scope, scopePath) {
		return nil, domain.ErrNotFound
	}
	return s.sweep(ctx, scopePath, o)
}

// sweep visits every non-deleted member under scopePath (Reconcile only;
// status settling elsewhere uses settleScope). Every upstream write is made by
// the projector, which writes status and the team's current grants together and
// fails closed, so a row whose groups could not be written is never enabled.
func (s *Service) sweep(ctx context.Context, scopePath string, o ReconcileOptions) (*ReconcileReport, error) {
	_, subtree, err := s.loadIndex(ctx, scopePath, true)
	if err != nil {
		return nil, err
	}
	rep := &ReconcileReport{}
	// Grants of deleted groups first: they are not part of any member's truth
	// (the projector reads grants of live groups only), so this changes no row.
	dangling, err := s.st.DeleteDanglingTeamGroups(ctx, scopePath)
	if err != nil {
		return rep, err
	}
	rep.DanglingGrants = dangling
	for _, g := range dangling {
		// The reconcile route is written to the audit log by the request-level
		// audit middleware; the rows themselves are logged here (the startup
		// reconcile has no request).
		slog.Info("gatex reconcile: removed team grant of a deleted group", "team_id", g.TeamID, "group_id", g.GroupID)
	}
	for _, t := range subtree {
		if t.DeletedAt != nil {
			// interrupted purge: finish the leftover members of a deleted team
			left, err := s.purgeCandidates(ctx, &t)
			if err != nil {
				return rep, err
			}
			for _, m := range left {
				rep.Scanned++
				if err := s.purgeMember(ctx, m); err != nil {
					rep.Failed = append(rep.Failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: err.Error()})
				} else {
					rep.Purged = append(rep.Purged, m.ID)
				}
			}
			continue
		}
		members, err := s.collectMembers(ctx, t.ID)
		if err != nil {
			return rep, err
		}
		for _, m := range members {
			rep.Scanned++
			p, perr := s.projectRow(ctx, m.NativeUserID, projOpts{})
			switch {
			case p.Skipped && p.SkipReason == skipMissing:
				rep.Tampered = append(rep.Tampered, Tamper{MemberID: m.ID, NativeUserID: m.NativeUserID, Field: "row", Expected: "present", Actual: "missing"})
				continue
			case p.Skipped && p.SkipReason == skipNotMember:
				continue
			}
			if perr != nil {
				rep.Failed = append(rep.Failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: perr.Error(),
					Disabled: p.Contained, Exposed: p.Exposed})
			}
			if p.StatusChanged {
				ch := RowChange{MemberID: m.ID, NativeUserID: m.NativeUserID, From: p.From, To: p.To}
				rep.StatusFixed = append(rep.StatusFixed, ch)
				if p.From == domain.StatusDisabled && p.To == domain.StatusActive {
					rep.OverriddenUpstreamDisable = append(rep.OverriddenUpstreamDisable, ch)
				}
			}
			if p.GroupsChanged && m.Status != domain.StatusRemoved {
				rep.GroupsFixed = append(rep.GroupsFixed, m.ID)
			}
			u, err := s.d.Users.GetByID(ctx, m.NativeUserID)
			if err != nil {
				continue
			}
			if u.Role == service.RoleAdmin {
				row := AdminRow{MemberID: m.ID, TeamID: t.ID, TeamCode: t.Code, NativeUserID: m.NativeUserID, Email: u.Email,
					InRootTeam: t.Kind == domain.KindRoot, MemberRole: m.Role}
				row.Suspicious = !row.InRootTeam || m.Role != domain.RoleTeamAdmin
				rep.AdminRows = append(rep.AdminRows, row)
				if tr := (&truth{md: &m}); protectedAdminRow(tr, u) {
					if reason := s.adminRowAnomaly(ctx, tr, u); reason != "" {
						rep.AdminRowAnomalies = append(rep.AdminRowAnomalies, AdminRowAnomaly{MemberID: m.ID, NativeUserID: m.NativeUserID, TeamCode: t.Code, Reason: reason})
						slog.Error("gatex reconcile: protected admin row is not a genuine platform-admin row", "member_id", m.ID, "team_code", t.Code, "reason", reason)
					}
				}
				if o.ContainTampered {
					switch cr, cerr := s.containTampered(ctx, m.ID); {
					case errors.Is(cerr, ErrPlatformAdminHolder):
						// a genuine platform-admin row is never touched
					case cerr != nil:
						rep.Failed = append(rep.Failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: cerr.Error()})
					case cr.Demoted:
						rep.ContainedTampered = append(rep.ContainedTampered, m.ID)
					}
				}
				if row.Suspicious {
					slog.Error("gatex reconcile: suspicious upstream admin row", "member_id", m.ID, "team_id", t.ID,
						"team_code", t.Code, "native_user_id", m.NativeUserID, "member_role", m.Role, "in_root_team", row.InRootTeam)
				} else {
					continue // a bootstrap admin row keeps its real email and role
				}
			}
			if want, err := domain.SyntheticEmail(t.Code, m.User.Email); err == nil && u.Email != want {
				rep.Tampered = append(rep.Tampered, Tamper{MemberID: m.ID, NativeUserID: m.NativeUserID, Field: "email", Expected: want, Actual: u.Email})
			}
			if u.Role != service.RoleUser {
				rep.Tampered = append(rep.Tampered, Tamper{MemberID: m.ID, NativeUserID: m.NativeUserID, Field: "role", Expected: service.RoleUser, Actual: u.Role})
			}
		}
	}
	return rep, nil
}
