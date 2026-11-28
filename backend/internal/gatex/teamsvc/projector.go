package teamsvc

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"testing"
	"time"

	dbent "github.com/Wei-Shaw/sub2api/ent"
	"github.com/Wei-Shaw/sub2api/internal/gatex/authsvc"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// The projector is the ONLY code in this package that writes an upstream user
// row's status, allowed groups, role or password (a unit test parses the package
// and fails otherwise). Every operation changes GateX state in its own
// transaction and then calls projectRow for each affected row.
//
// Contract of projectRow(ctx, nativeUserID, opts):
//
//   - Lock. A session-level Postgres advisory lock on the two-int4 key
//     (store.ProjectionLockNamespace, native user id), held for the whole read-truth -> write ->
//     verify sequence on a dedicated connection. The two-int4 form lives in a
//     different key space from the bigint locks (bootstrap 0x4741544558000001,
//     the migration runner's lock, upstream's hashed keys), so it can collide
//     with none of them. The lock, the connection and the semaphore slot are
//     released by defer, so a panic cannot leak them.
//   - POOL RULE. Never acquire the row lock (or the semaphore) while holding a
//     GateX transaction or any pooled connection: the pool is shared with the
//     gateway, so a holder waiting for a second connection can deadlock it and no
//     pool size is safe. lockRow therefore refuses (panics under `go test`, returns
//     ErrLockInTransaction otherwise) when ctx carries a transaction, for every
//     entry point. Code inside a transaction must not call upstream repositories
//     that open their own connection either (use store.GetNativeRole instead).
//   - Pool sizing. The semaphore holds at most min(16, max(1, (MaxOpenConns-2)/2))
//     locks (16 for an unlimited pool); New refuses a pool of fewer than 4
//     connections. A projection needs the lock connection plus at most ONE more at
//     a time: the truth reads run on the lock connection itself (store.
//     ReadMemberTruth), so only upstream's own GetByID/UpdateUser use another one.
//     The limit is reported by Preflight. The pool size must be FINAL before
//     teamsvc.New: the limit is computed once, and a pool shrunk afterwards
//     reintroduces the self-deadlock (Preflight warns pool_shrunk; an unlimited
//     pool warns pool_unlimited).
//   - Deadlocks. The upstream call's transaction only takes row locks on
//     users/user_allowed_groups and never waits for an advisory lock; no caller
//     holds GateX or upstream row locks while projecting.
//   - Read. Inside the lock: the member (status, deleted), the person, the team
//     and every ancestor (status, deleted) and the team's CURRENT group grants,
//     then the upstream row (role, status, allowed groups, restrict flag).
//   - Desired state. status = active iff member, person, team and all ancestors
//     are live and active (removed members are disabled); AllowedGroups = the
//     team's current grants; RestrictPublicGroups = true. Options: forceDisable
//     (status disabled) and groups, an override that can only REMOVE groups:
//     the written set is truth.grants ∩ override, so a group the truth does not
//     grant is never written (never a union).
//   - Write. One UpdateUser call carrying status AND allowed groups AND the
//     restrict flag, only when something differs; never status alone.
//   - Verify. The loop re-reads the truth and the upstream row; it ends when they
//     agree, which also absorbs GateX changes made while the upstream call ran.
//     The bound is projectBound passes.
//   - Failure behaviour (fail closed). If the write fails, or the bound is hit,
//     the row is disabled with an EMPTY allowed-group set under
//     context.WithoutCancel with its own timeout (a cancelled request cannot turn
//     containment into exposure). The result says Contained and the error matches
//     ErrProjectionIncomplete. If even that fails: Exposed and ErrRevocationOpen.
//   - Admin rows. A row whose upstream role is admin is never written on behalf
//     of a non-platform actor (Skipped, no error). A PROTECTED row, i.e. a
//     root-team membership whose upstream email is not that membership's synthetic
//     address (protectedAdminRow), is never demoted, disabled or otherwise written
//     by anyone, whatever the auth slice's classification says: it is the platform
//     admin's own row, and email drift must not make it demotable. The one
//     exception is its GROUP fields (projectAdminGroups): once the public gateway
//     group exists and the row is a genuine platform-admin row (no
//     adminRowAnomaly), AllowedGroups becomes the UNION of what it holds and the
//     truth grants (groups are only added) and RestrictPublicGroups = true, so the
//     admin no longer sees upstream's default public group. No status, role or
//     password is written, never fail-closed; the result stays Skipped with
//     GroupsChanged set; forceDisable and group overrides do not apply.
//     On behalf of the PLATFORM (opts.platform) any other admin row (a business-team row, or a root-team row at its synthetic
//     address) is a promoted member row: it is first DEMOTED with
//     UpdateUser{Role: user} (a separate call: upstream refuses to disable an
//     admin in the same call; its last-admin guard, ensureNotLastAdmin in
//     admin_user.go, only protects the last admin) and then projected normally.
//     Reconcile reports protected rows that the auth slice does not classify as
//     genuine under AdminRowAnomalies, never acting on them.
//   - Pending queue. The queue row (gatex_projection_pending) is read before the
//     truth and deleted (compare-and-delete on its version) after a confirmed full
//     projection or a confirmed skip; a failure bumps attempts/last_error. Partial
//     projections (force-disable, group override) never clear it.
//   - Sessions. After the lock is released, a row that ends disabled (or was
//     force-disabled) has its upstream refresh sessions revoked.
//
// authsvc.ForceLogout rotates member-row passwords OUTSIDE this lock. That is
// safe: upstream UpdateUser writes only the columns whose input field is set (a
// UserUpdateFields mask), so a password rotation can neither clobber a concurrent
// status/groups write nor be clobbered by one.
//
// projectRow must not be called with a transaction in ctx.
const (
	projectBound   = 4
	maxProjections = 16
	poolReserve    = 2
	minPool        = 4
	// containTimeout bounds the fail-closed containment write.
	containTimeout = 10 * time.Second
)

// ErrLockInTransaction: a row lock was requested while holding a transaction.
var ErrLockInTransaction = errors.New("teamsvc: internal error: row lock requested while holding a transaction")

// Why rows are skipped.
const (
	skipAdminRow  = "admin row"
	skipNotMember = "not a member row"
	skipMissing   = "upstream row missing"
)

type projOpts struct {
	forceDisable bool
	groups       *[]int64
	// platform: the projection acts for the platform admin, which may demote a
	// tampered (non-genuine) admin row.
	platform bool
}

// RowProjection is the outcome of projecting one upstream row.
type RowProjection struct {
	MemberID     int64
	NativeUserID int64
	From, To     string // upstream status before and after
	// StatusChanged / GroupsChanged compare the final state with the first one observed.
	StatusChanged bool
	GroupsChanged bool
	Demoted       bool // a tampered admin row was demoted to user
	// Tampered: a tampered (non-protected) admin row was found but NOT written
	// because the projection did not act for the platform; it stays queued.
	Tampered   bool
	Skipped    bool
	SkipReason string
	Contained  bool // failed, then fail-closed (disabled, no groups)
	Exposed    bool // failed and could not be contained
	Unsettled  bool // the loop bound was hit
}

func (r RowProjection) changed() bool { return r.StatusChanged || r.GroupsChanged || r.Demoted }

// poolLimit derives the projection concurrency from the pool size.
func poolLimit(db *sql.DB) (int, error) {
	max := db.Stats().MaxOpenConnections
	if max == 0 {
		return maxProjections, nil
	}
	if max < minPool {
		return 0, fmt.Errorf("teamsvc: the database pool allows %d connections; at least %d are needed to project upstream rows safely", max, minPool)
	}
	n := (max - poolReserve) / 2
	if n < 1 {
		n = 1
	}
	if n > maxProjections {
		n = maxProjections
	}
	return n, nil
}

// forbidTx enforces the pool rule.
func forbidTx(ctx context.Context) error {
	if dbent.TxFromContext(ctx) == nil {
		return nil
	}
	if testing.Testing() {
		panic(ErrLockInTransaction)
	}
	return ErrLockInTransaction
}

// rowLock is a held per-row projection lock: the store's advisory-lock handle
// plus the semaphore slot that bounds how many are held at once.
type rowLock struct {
	s    *Service
	h    *store.RowLock
	once sync.Once
}

func (l *rowLock) ex() store.Executor { return l.h.Executor() }

// release unlocks, closes the connection and frees the semaphore slot; it is
// idempotent and safe to defer.
func (l *rowLock) release() {
	l.once.Do(func() {
		l.h.Release()
		<-l.s.projSem
	})
}

// lockRow takes the per-row advisory lock on a dedicated connection.
func (s *Service) lockRow(ctx context.Context, nativeID int64) (*rowLock, error) {
	if err := forbidTx(ctx); err != nil {
		return nil, err
	}
	select {
	case s.projSem <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	h, err := s.st.AcquireRowLock(ctx, nativeID)
	if err != nil {
		<-s.projSem
		return nil, err
	}
	return &rowLock{s: s, h: h}, nil
}

// withRowLock runs fn holding the row lock (released by defer).
func (s *Service) withRowLock(ctx context.Context, nativeID int64, fn func(lk *rowLock) error) error {
	lk, err := s.lockRow(ctx, nativeID)
	if err != nil {
		return fmt.Errorf("%w: lock row: %w", ErrProjectionIncomplete, err)
	}
	defer lk.release()
	return fn(lk)
}

// projectMember projects the upstream row of a member.
func (s *Service) projectMember(ctx context.Context, memberID int64, o projOpts) (RowProjection, error) {
	m, err := s.st.GetMemberByIDRaw(ctx, memberID)
	if err != nil {
		return RowProjection{}, err
	}
	return s.projectRow(ctx, m.NativeUserID, o)
}

// alreadyProjected is the lock-free fast path. It only SKIPS WORK for a caller
// that does not need the queue: when no queue entry exists for the row and the
// upstream row (not an admin row) already equals the desired state computed from
// a truth read, nothing needs writing and no lock or semaphore slot is taken
// (only transient pooled connections). It never touches the queue: when an entry
// exists the row always takes the locked path, because an entry may be deleted
// only while holding the row lock (see store.ClearPending, which takes the lock
// handle). A match against a slightly older truth cannot hide a change: whoever
// changes the truth enqueues the row and projects it under the lock.
func (s *Service) alreadyProjected(ctx context.Context, nativeID int64, o projOpts) (RowProjection, bool) {
	if o.forceDisable || o.groups != nil {
		return RowProjection{}, false
	}
	if _, hasPV, err := s.st.PendingVersion(ctx, nil, nativeID); err != nil || hasPV {
		return RowProjection{}, false
	}
	t, err := s.st.ReadMemberTruth(ctx, nil, nativeID)
	if err != nil {
		return RowProjection{}, false
	}
	up, err := s.d.Users.GetByID(ctx, nativeID)
	if err != nil || up.Role == service.RoleAdmin {
		return RowProjection{}, false
	}
	want := desiredStatus(t.Detail.Member, t.Detail.User, t.ChainActive)
	if up.Status != want || !up.RestrictPublicGroups || !sameSet(up.AllowedGroups, t.Grants) {
		return RowProjection{}, false
	}
	return RowProjection{MemberID: t.Detail.ID, NativeUserID: nativeID, From: up.Status, To: up.Status}, true
}

func (s *Service) projectRow(ctx context.Context, nativeID int64, o projOpts) (RowProjection, error) {
	if err := forbidTx(ctx); err != nil {
		return RowProjection{NativeUserID: nativeID}, err
	}
	if res, ok := s.alreadyProjected(ctx, nativeID, o); ok {
		return res, nil
	}
	var res RowProjection
	var err error
	lerr := s.withRowLock(ctx, nativeID, func(lk *rowLock) error {
		res, err = s.projectLocked(ctx, lk, nativeID, o)
		return nil
	})
	if lerr != nil {
		return RowProjection{NativeUserID: nativeID}, lerr
	}
	if res.To == service.StatusDisabled && !res.Skipped && (res.StatusChanged || o.forceDisable || res.Contained || res.Demoted) {
		// The row is disabled and its queue entry may already be cleared, so
		// nothing would retry this: it never depends on the request's cancellation.
		rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), containTimeout)
		defer cancel()
		if rerr := s.d.Sessions.RevokeAllUserSessions(rctx, nativeID); rerr != nil && err == nil {
			err = fmt.Errorf("%w: revoke sessions: %w", ErrProjectionIncomplete, rerr)
		}
	}
	return res, err
}

// readTruth reads the GateX truth of a row on the lock connection.
func (s *Service) readTruth(ctx context.Context, lk *rowLock, nativeID int64) (*truth, error) {
	t, err := s.st.ReadMemberTruth(ctx, lk.ex(), nativeID)
	if err != nil {
		return nil, err
	}
	return &truth{md: &t.Detail, chain: t.ChainActive, grants: t.Grants, publicGroup: t.PublicGroup}, nil
}

// truth is the GateX side of one row, read under the row lock.
type truth struct {
	md     *domain.MemberDetail
	chain  bool
	grants []int64
	// publicGroup is the live public gateway group id, 0 until it is published.
	publicGroup int64
}

func intersectSets(a, b []int64) []int64 {
	inB := make(map[int64]struct{}, len(b))
	for _, v := range b {
		inB[v] = struct{}{}
	}
	out := []int64{}
	for _, v := range sortedUnique(a) {
		if _, ok := inB[v]; ok {
			out = append(out, v)
		}
	}
	return out
}

// demote turns a tampered admin row into a normal user row.
func (s *Service) demote(ctx context.Context, nativeID int64) error {
	if _, err := s.d.Admin.UpdateUser(ctx, nativeID, &service.UpdateUserInput{Role: service.RoleUser}); err != nil {
		return fmt.Errorf("demote tampered admin row: %w", err)
	}
	return nil
}

// tamperedAdminError is the last_error of a queue row whose upstream row is a
// tampered admin row that this (non-platform) projection must not write.
const tamperedAdminError = "tampered admin row: needs containment"

// projectLocked projects one row under its lock and keeps the pending queue
// honest: the queue version is read BEFORE the truth, and the queue row is
// removed (compare-and-delete, holding the lock) only after a confirmed full
// projection, so an enqueue that raced the projection survives. A failure, a
// panic or a tampered admin row leaves the row queued with attempts/last_error
// and a backoff, which is what guarantees convergence.
func (s *Service) projectLocked(ctx context.Context, lk *rowLock, nativeID int64, o projOpts) (RowProjection, error) {
	pv, hasPV, _ := s.st.PendingVersion(ctx, lk.ex(), nativeID)
	seen := int64(0)
	if hasPV {
		seen = pv
	}
	finished := false
	defer func() {
		if finished {
			return
		}
		// a panic is unwinding: record the failure, then let it continue
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), containTimeout)
		defer cancel()
		_ = s.st.MarkPendingFailed(dctx, lk.ex(), nativeID, "projection", "panic during projection", seen)
	}()
	res, err := s.projectCore(ctx, lk, nativeID, o)
	finished = true
	dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), containTimeout)
	defer cancel()
	switch {
	case err != nil:
		_ = s.st.MarkPendingFailed(dctx, lk.ex(), nativeID, "projection", err.Error(), seen)
	case res.Tampered:
		_ = s.st.MarkPendingFailed(dctx, lk.ex(), nativeID, "projection", tamperedAdminError, seen)
	case hasPV && o.groups == nil && !o.forceDisable:
		_, _ = s.st.ClearPending(dctx, lk.h, pv)
	}
	return res, err
}

// protectedAdminRow reports whether a role=admin upstream row of a member must
// be treated as a platform-admin row that GateX never writes: it is the
// membership of a root-team team_admin whose upstream email is NOT that
// membership's synthetic address. A row in a business team, a root-team
// team_member row, or a row at the synthetic address of a root-team membership is
// a promoted (tampered) MEMBER row and may be demoted by the platform. This
// deliberately does not depend on the email matching the person's (a drifted
// genuine admin stays protected).
func protectedAdminRow(tr *truth, up *service.User) bool {
	team := tr.md.Team
	if team.Kind != domain.KindRoot || tr.md.Role != domain.RoleTeamAdmin {
		return false
	}
	syn, err := domain.SyntheticEmail(team.Code, tr.md.User.Email)
	if err == nil && domain.NormalizeEmail(up.Email) == syn {
		return false
	}
	return true
}

// adminRowAnomaly explains why a protected row is not classified as a genuine
// platform-admin row by the auth slice ("" when it is genuine). Never acted on.
func (s *Service) adminRowAnomaly(ctx context.Context, tr *truth, up *service.User) string {
	if ok, err := authsvc.IsPlatformAdminRow(ctx, s.st, up); err == nil && ok {
		return ""
	}
	switch {
	case tr.md.Status != domain.StatusActive:
		return "membership is " + tr.md.Status
	case tr.md.User.Status != domain.StatusActive:
		return "person is " + tr.md.User.Status
	case tr.md.Role != domain.RoleTeamAdmin:
		return "member role is " + tr.md.Role
	case domain.NormalizeEmail(up.Email) != domain.NormalizeEmail(tr.md.User.Email):
		return "upstream email differs from the person's email"
	}
	return "not classified as a platform-admin row"
}

func (s *Service) projectCore(ctx context.Context, lk *rowLock, nativeID int64, o projOpts) (RowProjection, error) {
	res := RowProjection{NativeUserID: nativeID}
	var origStatus string
	var origGroups []int64
	var origRestrict, haveOrig bool
	for pass := 0; pass < projectBound; pass++ {
		tr, err := s.readTruth(ctx, lk, nativeID)
		if errors.Is(err, domain.ErrNotFound) {
			res.Skipped, res.SkipReason = true, skipNotMember
			return res, nil
		}
		if err != nil {
			return res, fmt.Errorf("%w: read truth: %w", ErrProjectionIncomplete, err)
		}
		res.MemberID = tr.md.ID
		up, err := s.d.Users.GetByID(ctx, nativeID)
		if errors.Is(err, service.ErrUserNotFound) {
			res.Skipped, res.SkipReason = true, skipMissing
			return res, nil
		}
		if err != nil {
			return res, fmt.Errorf("%w: read upstream row: %w", ErrProjectionIncomplete, err)
		}
		if up.Role == service.RoleAdmin {
			if protectedAdminRow(tr, up) {
				return s.projectAdminGroups(ctx, res, nativeID, tr, up)
			}
			if !o.platform {
				res.Skipped, res.SkipReason, res.Tampered = true, skipAdminRow, true
				return res, nil
			}
			if derr := s.demote(ctx, nativeID); derr != nil {
				res.Exposed = true
				return res, fmt.Errorf("%w: %w", ErrProjectionIncomplete, derr)
			}
			res.Demoted = true
			continue // re-read: the row is an ordinary user row now
		}
		if !haveOrig {
			haveOrig, origStatus, origGroups, origRestrict = true, up.Status, append([]int64{}, up.AllowedGroups...), up.RestrictPublicGroups
			res.From = up.Status
		}
		want := desiredStatus(tr.md.Member, tr.md.User, tr.chain)
		if o.forceDisable {
			want = service.StatusDisabled
		}
		wantGroups := tr.grants
		if o.groups != nil {
			wantGroups = intersectSets(tr.grants, *o.groups) // an override only removes
		}
		res.To = up.Status
		if up.Status == want && up.RestrictPublicGroups && sameSet(up.AllowedGroups, wantGroups) {
			res.StatusChanged = origStatus != up.Status
			res.GroupsChanged = !origRestrict || !sameSet(origGroups, up.AllowedGroups)
			return res, nil
		}
		ids := append([]int64{}, wantGroups...)
		restrict := true
		if _, err := s.d.Admin.UpdateUser(ctx, nativeID, &service.UpdateUserInput{
			Status: want, AllowedGroups: &ids, RestrictPublicGroups: &restrict,
		}); err != nil {
			return s.failClosed(ctx, res, nativeID, fmt.Errorf("write upstream row: %w", err))
		}
	}
	res.Unsettled = true
	return s.failClosed(ctx, res, nativeID, errors.New("row did not settle"))
}

// projectAdminGroups is the ONLY write GateX ever makes on a protected platform
// admin row: AllowedGroups = UNION(held, truth grants) (only ever adds) and
// RestrictPublicGroups = true. Nothing is written until the public gateway group
// exists and is among the grants (restricting the admin to nothing before the
// first publish would lock it out of every group), nor when the row is not a
// genuine platform-admin row (adminRowAnomaly). It is a no-op when restrict is
// already true and the grants are all held. The input carries no Status, Role or
// Password, so upstream leaves those columns alone (UserUpdateFields mask).
// Accepted consequence: existing admin keys bound to a public group that is not
// granted get GROUP_NOT_ALLOWED once restrict is on. The result stays
// Skipped/skipAdminRow so callers that count protected rows are unchanged;
// GroupsChanged reports the write. A failed write (or a failed read-back) returns
// ErrProjectionIncomplete and deliberately does NOT call failClosed: an admin row
// is never disabled or emptied, the row stays queued.
func (s *Service) projectAdminGroups(ctx context.Context, res RowProjection, nativeID int64, tr *truth, up *service.User) (RowProjection, error) {
	res.Skipped, res.SkipReason = true, skipAdminRow
	res.From, res.To = up.Status, up.Status
	if tr.publicGroup == 0 || !containsID(tr.grants, tr.publicGroup) {
		return res, nil
	}
	if up.RestrictPublicGroups && subsetOf(tr.grants, up.AllowedGroups) {
		return res, nil
	}
	if s.adminRowAnomaly(ctx, tr, up) != "" {
		return res, nil
	}
	ids := sortedUnique(append(append([]int64{}, up.AllowedGroups...), tr.grants...))
	restrict := true
	if _, err := s.d.Admin.UpdateUser(ctx, nativeID, &service.UpdateUserInput{
		AllowedGroups: &ids, RestrictPublicGroups: &restrict,
	}); err != nil {
		return res, fmt.Errorf("%w: write admin row groups: %w", ErrProjectionIncomplete, err)
	}
	got, err := s.d.Users.GetByID(ctx, nativeID)
	if err != nil {
		return res, fmt.Errorf("%w: re-read admin row: %w", ErrProjectionIncomplete, err)
	}
	if !got.RestrictPublicGroups || !subsetOf(tr.grants, got.AllowedGroups) {
		return res, fmt.Errorf("%w: admin row groups not applied", ErrProjectionIncomplete)
	}
	res.GroupsChanged = true
	return res, nil
}

func containsID(ids []int64, id int64) bool {
	for _, v := range ids {
		if v == id {
			return true
		}
	}
	return false
}

// subsetOf reports whether every id of sub is in all.
func subsetOf(sub, all []int64) bool {
	for _, v := range sub {
		if !containsID(all, v) {
			return false
		}
	}
	return true
}

// failClosed leaves the row disabled with no allowed groups. It runs detached
// from the request's cancellation, with its own timeout.
func (s *Service) failClosed(ctx context.Context, res RowProjection, nativeID int64, cause error) (RowProjection, error) {
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), containTimeout)
	defer cancel()
	up, err := s.d.Users.GetByID(cctx, nativeID)
	if err == nil && up.Status == service.StatusDisabled && len(up.AllowedGroups) == 0 {
		res.Contained, res.To = true, up.Status
		return res, fmt.Errorf("%w: %w", ErrProjectionIncomplete, cause)
	}
	if err == nil && up.Role == service.RoleAdmin {
		res.Skipped, res.SkipReason = true, skipAdminRow
		return res, nil
	}
	none := []int64{}
	restrict := true
	if _, werr := s.d.Admin.UpdateUser(cctx, nativeID, &service.UpdateUserInput{
		Status: service.StatusDisabled, AllowedGroups: &none, RestrictPublicGroups: &restrict,
	}); werr != nil {
		res.Exposed = true
		return res, fmt.Errorf("%w: %w: %w (containment failed: %v)", ErrRevocationOpen, ErrProjectionIncomplete, cause, werr)
	}
	res.Contained, res.To = true, service.StatusDisabled
	return res, fmt.Errorf("%w: %w", ErrProjectionIncomplete, cause)
}

// rotateLocked gives the row a new random unusable password (kills issued access
// tokens through the fingerprint change). The caller holds the row lock. Admin
// rows are not touched.
func (s *Service) rotateLocked(ctx context.Context, nativeID int64) error {
	up, err := s.d.Users.GetByID(ctx, nativeID)
	if err != nil {
		return err
	}
	if up.Role == service.RoleAdmin {
		return nil
	}
	pw, err := randomHex(32)
	if err != nil {
		return err
	}
	if _, err := s.d.Admin.UpdateUser(ctx, nativeID, &service.UpdateUserInput{Password: pw}); err != nil {
		return fmt.Errorf("rotate upstream password: %w", err)
	}
	return nil
}

// writeRowLimits changes ONLY the concurrency and/or RPM limit of an upstream
// row (SetMemberLimits). It lives here because this file is the one place that
// writes upstream rows. No row lock is needed: upstream's UpdateUser writes just
// the columns whose input field is set, so it can neither clobber a concurrent
// status/groups projection nor be clobbered by one (the same argument as for
// authsvc.ForceLogout above), and neither column is part of the projected truth.
//
// UpdateUser stores the row and THEN invalidates the auth cache, in one call. A
// request that is already gone starts nothing; once started the call ignores the
// caller's cancellation (bounded by cleanupTimeout), so a client that disconnects
// between the two steps cannot leave the old limit cached.
//
// actorAdminID is upstream's UpdateUserInput.ActorAdminID. Upstream uses it only
// in its role-change audit line, which a limits change never emits; the
// "admin_concurrency" redeem_codes row it writes for a concurrency change has no
// actor column at all (used_by is the TARGET user), so who changed a limit is
// recorded by the audited GateX route, not there. The value passed is the
// platform admin's own upstream row when the platform admin acts, and 0 for a
// team admin: upstream means "an upstream admin's user id", and a team admin's
// row is not one, so 0 ("no upstream admin") is the honest value.
func (s *Service) writeRowLimits(ctx context.Context, nativeID int64, concurrency, rpmLimit *int, actorAdminID int64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	ctx, cancel := detach(ctx)
	defer cancel()
	_, err := s.d.Admin.UpdateUser(ctx, nativeID, &service.UpdateUserInput{Concurrency: concurrency, RPMLimit: rpmLimit, ActorAdminID: actorAdminID})
	return err
}

// invalidateRowQuotas drops the row's cached quota state for every platform, as
// upstream's handler does after a quota write (a replacement can soft-delete a
// platform that the request did not name). A failure is logged, not returned:
// the write is stored and the cache expires by itself (up to an hour).
func (s *Service) invalidateRowQuotas(ctx context.Context, nativeID int64, platforms []string) {
	for _, p := range platforms {
		if err := s.d.QuotaCache.DeleteUserPlatformQuotaCache(ctx, nativeID, p); err != nil {
			slog.Error("ALERT: gatex quota cache invalidation failed; the change may take up to 1h to apply",
				"native_user_id", nativeID, "platform", p, "err", err)
		}
	}
}

// writeRowQuotas replaces the per-platform cost quotas of an upstream row and
// invalidates its quota cache, in upstream's order. Detached like writeRowLimits:
// once started, the write and its invalidation are not cut short by the request.
func (s *Service) writeRowQuotas(ctx context.Context, nativeID int64, records []service.UserPlatformQuotaRecord) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	ctx, cancel := detach(ctx)
	defer cancel()
	if err := s.d.Quotas.UpsertForUser(ctx, nativeID, records); err != nil {
		return err
	}
	s.invalidateRowQuotas(ctx, nativeID, service.AllowedQuotaPlatforms)
	return nil
}

// resetRowQuotaWindow zeroes one window's usage of one platform quota of an
// upstream row and invalidates that platform's cache, in upstream's order.
func (s *Service) resetRowQuotaWindow(ctx context.Context, nativeID int64, platform, window string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	ctx, cancel := detach(ctx)
	defer cancel()
	if err := s.d.Quotas.ResetExpiredWindow(ctx, nativeID, platform, window, time.Now().UTC()); err != nil {
		return err
	}
	s.invalidateRowQuotas(ctx, nativeID, []string{platform})
	return nil
}

// writeKeyStatus stores a new status on an upstream API key (SetKeyStatus),
// through the repository's field mask: only the status column is written. A key
// is not a users row and is not projected; the write sits here with the other
// upstream writes.
func (s *Service) writeKeyStatus(ctx context.Context, key *service.APIKey, status string) error {
	key.Status = status
	return s.d.APIKeys.Update(ctx, key, service.APIKeyUpdateFields{Status: true})
}

// ContainResult says what ContainTamperedAdminRow did.
type ContainResult struct {
	Demoted         bool   // the row had upstream role admin and was demoted to user
	Status          string // upstream status afterwards
	SessionsRevoked bool
	PasswordRotated bool
}

// containTampered demotes (when needed), projects, rotates the password and
// revokes the upstream sessions of one member row. A protected platform-admin row
// (see protectedAdminRow) is refused (ErrPlatformAdminHolder). Callers authorise.
func (s *Service) containTampered(ctx context.Context, memberID int64) (*ContainResult, error) {
	m, err := s.st.GetMemberByIDRaw(ctx, memberID)
	if err != nil {
		return nil, notFound(err)
	}
	nid := m.NativeUserID
	out := &ContainResult{}
	err = s.withRowLock(ctx, nid, func(lk *rowLock) error {
		up, err := s.d.Users.GetByID(ctx, nid)
		if err != nil {
			return err
		}
		if up.Role == service.RoleAdmin {
			tr, terr := s.readTruth(ctx, lk, nid)
			if terr != nil {
				return notFound(terr)
			}
			if protectedAdminRow(tr, up) {
				return errHolder()
			}
		}
		p, perr := s.projectLocked(ctx, lk, nid, projOpts{platform: true})
		out.Demoted, out.Status = p.Demoted, p.To
		if perr != nil {
			return perr
		}
		if p.Skipped {
			return nil
		}
		if err := s.rotateLocked(ctx, nid); err != nil {
			return err
		}
		out.PasswordRotated = true
		return nil
	})
	if err != nil {
		return out, err
	}
	if err := s.d.Sessions.RevokeAllUserSessions(ctx, nid); err != nil {
		return out, fmt.Errorf("revoke sessions: %w", err)
	}
	out.SessionsRevoked = true
	return out, nil
}

// projectEach projects the given rows with bounded parallelism and calls fn for
// each result (serialised).
func (s *Service) projectEach(ctx context.Context, members []domain.MemberDetail, o projOpts, fn func(m domain.MemberDetail, p RowProjection, err error)) {
	workers := cap(s.projSem) // the semaphore is the real bound
	if workers < 1 {
		workers = 1
	}
	jobs := make(chan domain.MemberDetail)
	var wg sync.WaitGroup
	var mu sync.Mutex
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for m := range jobs {
				p, err := s.projectRow(ctx, m.NativeUserID, o)
				mu.Lock()
				fn(m, p, err)
				mu.Unlock()
			}
		}()
	}
	for _, m := range members {
		jobs <- m
	}
	close(jobs)
	wg.Wait()
}
