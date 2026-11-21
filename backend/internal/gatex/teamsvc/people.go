package teamsvc

import (
	"context"
	"errors"
	"fmt"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Person-level operations are platform only and have no target scope, so a
// team admin gets ErrPlatformOnly rather than ErrNotFound.

// ListPeople pages all humans.
func (s *Service) ListPeople(ctx context.Context, a Actor, f store.ListUsersFilter, p store.Page) ([]PersonInfo, int, error) {
	if err := a.requirePlatform(); err != nil {
		return nil, 0, err
	}
	rows, total, err := s.st.ListUsers(ctx, f, p)
	if err != nil {
		return nil, 0, err
	}
	out := make([]PersonInfo, len(rows))
	for i, u := range rows {
		out[i] = personInfo(u)
	}
	return out, total, nil
}

func (s *Service) livePerson(ctx context.Context, id int64) (*domain.User, error) {
	u, err := s.st.GetUserByIDRaw(ctx, id)
	if err != nil {
		return nil, notFound(err)
	}
	if u.DeletedAt != nil {
		return nil, domain.ErrNotFound
	}
	return u, nil
}

// PersonStatusResult is the outcome of SetPersonStatus.
type PersonStatusResult struct {
	// AdminRowUntouched is ForceLogout's report: a genuine platform-admin row
	// kept its hash, so access tokens already issued for it stay valid.
	AdminRowUntouched bool
	// SkippedProtected counts upstream admin rows the projector never writes.
	SkippedProtected int
}

// SetPersonStatus disables (reason admin) or enables a human and projects the
// change onto all of their upstream rows across teams.
//
// Disabling first refuses (ErrPlatformAdminHolder, nothing changed) a person who
// holds a genuine platform-admin row. Then: (1) the person is flipped in GateX
// (bounded retries; on failure nothing was changed); (2) the memberships are
// projected until a pass changes nothing, which also catches rows created
// concurrently; (3) PersonCredentials.ForceLogout ends all GateX sessions and upstream token
// families and rotates every non-admin row's password. Enabling flips first and
// then projects each row from the truth. A person disabled by hand upstream is
// re-enabled by Reconcile (GateX is the source of truth).
func (s *Service) SetPersonStatus(ctx context.Context, a Actor, userID int64, status string) (*PersonStatusResult, error) {
	if err := a.requirePlatform(); err != nil {
		return nil, err
	}
	u, err := s.livePerson(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := &PersonStatusResult{}
	skipped := map[int64]struct{}{}
	pass := func() (changed int, ferr error) {
		ms, err := s.st.ListMembersByUser(ctx, u.ID, store.NonRemoved)
		if err != nil {
			return 0, err
		}
		failed := 0
		for _, m := range ms {
			p, perr := s.projectRow(ctx, m.NativeUserID, projOpts{platform: true})
			if p.Skipped && p.SkipReason == skipAdminRow {
				skipped[m.ID] = struct{}{}
			}
			if p.changed() {
				changed++
			}
			if perr != nil {
				failed++
			}
		}
		return changed, projectionErr(failed)
	}
	switch status {
	case domain.StatusDisabled:
		holder, err := s.holdsProtectedRow(ctx, u.ID)
		if err != nil {
			return nil, err
		}
		if holder {
			return nil, errHolder()
		}
		if err := s.flipPerson(ctx, u.ID, status); err != nil {
			return nil, err
		}
		for i := 0; ; i++ {
			n, err := pass()
			if err != nil {
				out.SkippedProtected = len(skipped)
				return out, recorded(err)
			}
			if n == 0 {
				break
			}
			if i >= 4 {
				break // churn from concurrent operations, each of which projects itself
			}
		}
		out.SkippedProtected = len(skipped)
		fl, err := s.d.PersonSessions.ForceLogout(ctx, u.ID)
		out.AdminRowUntouched = fl.AdminRowUntouched
		return out, err
	case domain.StatusActive:
		if err := s.flipPerson(ctx, u.ID, status); err != nil {
			return nil, err
		}
		for i := 0; i < 4; i++ {
			n, err := pass()
			if err != nil {
				out.SkippedProtected = len(skipped)
				return out, recorded(err)
			}
			if n == 0 {
				break
			}
		}
		out.SkippedProtected = len(skipped)
		return out, nil
	default:
		return nil, fmt.Errorf("%w: status must be active or disabled", ErrInvalidInput)
	}
}

// ResetPersonPassword sets a new temporary password (must change on next
// login) through PersonCredentials.AdminResetPassword, which stores the hash,
// syncs upstream admin rows and ends every session and upstream token family of
// the person; every row's upstream refresh sessions are revoked as well. The
// password is returned once.
func (s *Service) ResetPersonPassword(ctx context.Context, a Actor, userID int64, tempPassword string) (string, error) {
	if err := a.requirePlatform(); err != nil {
		return "", err
	}
	u, err := s.livePerson(ctx, userID)
	if err != nil {
		return "", err
	}
	if tempPassword == "" {
		if tempPassword, err = newTempPassword(); err != nil {
			return "", err
		}
	} else if err := validateTempPassword(tempPassword); err != nil {
		return "", err
	}
	if err := s.d.PersonSessions.AdminResetPassword(ctx, u.ID, tempPassword, true); err != nil {
		return "", err
	}
	ms, err := s.st.ListMembersByUser(ctx, u.ID, store.AllStatuses)
	if err != nil {
		return "", err
	}
	var errs []error
	for _, m := range ms {
		errs = append(errs, s.d.Sessions.RevokeAllUserSessions(ctx, m.NativeUserID))
	}
	if err := errors.Join(errs...); err != nil {
		return "", fmt.Errorf("password was changed but revoking upstream sessions failed: %w", err)
	}
	return tempPassword, nil
}

// flipPerson changes the person's status and enqueues their member rows for
// projection in ONE transaction (with bounded retries; on failure nothing changed).
func (s *Service) flipPerson(ctx context.Context, userID int64, status string) error {
	return s.retryWrite(ctx, func(ctx context.Context) error {
		return s.st.WithTx(ctx, func(txCtx context.Context) error {
			if err := s.st.SetUserStatus(txCtx, userID, status); err != nil {
				return err
			}
			return s.st.EnqueueProjectionUser(txCtx, userID, "person_status")
		})
	})
}

// holdsProtectedRow reports whether the person has a protected platform-admin
// upstream row (see protectedAdminRow); such a person cannot be disabled. It uses
// the same definition as every other admin-row decision in this package.
func (s *Service) holdsProtectedRow(ctx context.Context, userID int64) (bool, error) {
	ms, err := s.st.ListMembersByUser(ctx, userID, store.AllStatuses)
	if err != nil {
		return false, err
	}
	for i := range ms {
		up, err := s.d.Users.GetByID(ctx, ms[i].NativeUserID)
		if errors.Is(err, service.ErrUserNotFound) {
			continue
		}
		if err != nil {
			return false, err
		}
		if up.Role == service.RoleAdmin && protectedAdminRow(&truth{md: &ms[i]}, up) {
			return true, nil
		}
	}
	return false, nil
}
