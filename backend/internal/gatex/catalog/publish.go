package catalog

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Publication (models design §2, slice S2).
//
// Publish and Delist record an intent on the model in one GateX transaction
// (the version is frozen there, under the model row lock, as S1 requires) and
// then run Reconcile. Reconcile computes the whole target state from every
// published model plus every pending intent and writes it upstream, under a
// cluster-wide advisory lock; only when every step succeeded does it move
// published_version_id / status and record the applied summary. A failure
// keeps the intent and published_version_id, records last_publish_error and
// the gateway's last_error, and the next Reconcile (a retry, the next publish
// or 重新对账) converges.
//
// Order: codes leave the group allowlist first, then accounts (1), channel
// (2) and routes (3) are written, and codes enter the allowlist last (4). When
// nothing is added the middle steps run in reverse (routes, channel,
// accounts), as a delist should.

// Publication errors.
var (
	// ErrNotPublishable: the version cannot be served (no enabled source, a
	// price missing); data.field names what.
	ErrNotPublishable = errors.New("gatex catalog: the model cannot be published yet")
	// ErrReconcileFailed: the intent is recorded but upstream did not reach the
	// target state; the model carries last_publish_error and a retry converges.
	ErrReconcileFailed = errors.New("gatex catalog: the public gateway could not be updated")
	// ErrNoUpstream: publication is not wired (no upstream services).
	ErrNoUpstream = errors.New("gatex catalog: publication is not available")
)

// Pending actions.
const (
	PendingPublish = "publish"
	PendingDelist  = "delist"
)

// Names of the upstream objects GateX owns.
const (
	PublicGroupName   = "gatex-public"
	PublicChannelName = "gatex-public"
)

// reconcileLockNamespace / reconcileLockKey: the two-int4 advisory lock that
// serialises reconciliations across instances ("GXCP"; the projection lock is
// "GXPR", store.ProjectionLockNamespace, so the keys cannot collide).
const (
	reconcileLockNamespace int32 = 0x47584350
	reconcileLockKey       int32 = 1
)

// GatewayState is the gatex_public_gateway row.
type GatewayState struct {
	GroupID          *int64
	ChannelID        *int64
	Summary          Summary
	DesiredRev       int64
	AppliedRev       int64
	LastError        string
	LastReconciledAt *time.Time
	// PendingModels counts models with an unapplied intent.
	PendingModels int
}

// ReconcileResult says what one reconciliation did.
type ReconcileResult struct {
	// Changes lists every upstream write, in order ("" none: already converged).
	Changes []string
	// Published / Delisted are the model ids whose intent was applied.
	Published []int64
	Delisted  []int64
}

// Publish queues the model's draft (or, for a delisted model without a newer
// draft, its published version) for publication and reconciles. The version is
// frozen at once, so later edits start a new draft. On a reconciliation
// failure the error wraps ErrReconcileFailed and the model shows
// last_publish_error.
func (s *Service) Publish(ctx context.Context, actorMemberID, id, rowVersion int64) (*Detail, error) {
	if s.up == nil {
		return nil, ErrNoUpstream
	}
	// Account reads happen before the model row is locked (as in S1).
	d, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if d.RowVersion != rowVersion {
		return nil, ErrStale
	}
	v := d.Draft
	if v == nil {
		v = d.Published
	}
	if v == nil {
		return nil, fmt.Errorf("gatex catalog: model %d has no version", id)
	}
	if err := s.publishable(ctx, &d.Model, v); err != nil {
		return nil, err
	}
	err = s.write(ctx, id, rowVersion, actorMemberID, func(tx *sql.Tx, m *Model) (bool, error) {
		vid := m.DraftVersionID
		if vid == nil {
			vid = m.PublishedVersionID
		}
		if vid == nil || *vid != v.ID {
			return false, ErrStale // the draft changed since it was checked
		}
		if _, err := tx.ExecContext(ctx, `UPDATE gatex_model_versions SET frozen_at = NOW() WHERE id = $1 AND frozen_at IS NULL`, *vid); err != nil {
			return false, mapPG(err)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE gatex_models SET pending_action = 'publish', pending_version_id = $2, last_publish_error = ''
WHERE id = $1`, m.ID, *vid); err != nil {
			return false, mapPG(err)
		}
		return true, bumpDesired(ctx, tx)
	})
	if err != nil {
		return nil, err
	}
	return s.afterIntent(ctx, id)
}

// Delist queues the removal of a published model (or cancels a publication
// that never completed) and reconciles.
func (s *Service) Delist(ctx context.Context, actorMemberID, id, rowVersion int64) (*Detail, error) {
	if s.up == nil {
		return nil, ErrNoUpstream
	}
	err := s.write(ctx, id, rowVersion, actorMemberID, func(tx *sql.Tx, m *Model) (bool, error) {
		var pending sql.NullString
		if err := tx.QueryRowContext(ctx, `SELECT pending_action FROM gatex_models WHERE id = $1`, m.ID).Scan(&pending); err != nil {
			return false, mapPG(err)
		}
		switch {
		case m.Status == StatusPublished:
			if _, err := tx.ExecContext(ctx, `UPDATE gatex_models SET pending_action = 'delist', pending_version_id = NULL, last_publish_error = ''
WHERE id = $1`, m.ID); err != nil {
				return false, mapPG(err)
			}
		case pending.String == PendingPublish:
			// Never reached the gateway (or only partly): drop the intent; the
			// reconciliation removes whatever it had written.
			if _, err := tx.ExecContext(ctx, `UPDATE gatex_models SET pending_action = NULL, pending_version_id = NULL, last_publish_error = ''
WHERE id = $1`, m.ID); err != nil {
				return false, mapPG(err)
			}
		default:
			return false, ErrInvalidTransition
		}
		return true, bumpDesired(ctx, tx)
	})
	if err != nil {
		return nil, err
	}
	return s.afterIntent(ctx, id)
}

// afterIntent reconciles and returns the model; a reconciliation failure is
// returned wrapped in ErrReconcileFailed (the intent stays recorded).
func (s *Service) afterIntent(ctx context.Context, id int64) (*Detail, error) {
	_, rerr := s.Reconcile(ctx)
	d, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if rerr != nil {
		return d, rerr
	}
	return d, nil
}

// publishable checks that a version can be served: at least one enabled
// source on a live API key account of the model's platform, and the prices
// upstream needs (a per-request price for per-request/image/video billing; an
// input and output price for token billing, so the channel never bills a
// catalog code by a guessed default). An alias on an account without a
// mapping is refused here too (planMapping), before anything is frozen.
func (s *Service) publishable(ctx context.Context, m *Model, v *Version) error {
	if v.BillingMode == BillingToken {
		if v.Prices.InputPrice == nil {
			return fmt.Errorf("%w: %w", ErrNotPublishable, invalid("prices.input_price", "required to publish"))
		}
		if v.Prices.OutputPrice == nil {
			return fmt.Errorf("%w: %w", ErrNotPublishable, invalid("prices.output_price", "required to publish"))
		}
	} else if v.Prices.PerRequestPrice == nil {
		return fmt.Errorf("%w: %w", ErrNotPublishable, invalid("prices.per_request_price", "required to publish"))
	}
	var srcs []SourceInput
	for _, x := range v.Sources {
		if x.Enabled {
			srcs = append(srcs, SourceInput{AccountID: x.AccountID, UpstreamModel: x.UpstreamModel, Enabled: true})
		}
	}
	if len(srcs) == 0 {
		return fmt.Errorf("%w: %w", ErrNotPublishable, invalid("sources", "an enabled source is required to publish"))
	}
	accs := newAccountSet(s.accounts)
	if err := accs.load(ctx, srcs); err != nil {
		return err
	}
	if err := accs.check(ctx, m.Platform, srcs); err != nil {
		return err
	}
	for _, x := range srcs {
		a := accs.byID[x.AccountID]
		if a == nil {
			continue
		}
		cur := mappingOf(a.Credentials)
		if len(cur) == 0 && x.UpstreamModel != m.Code {
			return sourceErr(x.AccountID, ErrSourceNeedsMapping)
		}
	}
	return nil
}

func bumpDesired(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `UPDATE gatex_public_gateway SET desired_rev = desired_rev + 1, updated_at = NOW() WHERE id = 1`)
	return mapPG(err)
}

/* ---------------- state ---------------- */

// Gateway reads the public gateway row and the number of pending intents.
func (s *Service) Gateway(ctx context.Context) (*GatewayState, error) {
	return readGateway(ctx, s.db)
}

func readGateway(ctx context.Context, q querier) (*GatewayState, error) {
	var st GatewayState
	var gid, cid sql.NullInt64
	var sum []byte
	var at sql.NullTime
	err := q.QueryRowContext(ctx, `SELECT group_id, channel_id, applied_summary, desired_rev, applied_rev, last_error, last_reconciled_at,
  (SELECT COUNT(*) FROM gatex_models WHERE pending_action IS NOT NULL)
FROM gatex_public_gateway WHERE id = 1`).Scan(&gid, &cid, &sum, &st.DesiredRev, &st.AppliedRev, &st.LastError, &at, &st.PendingModels)
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: read public gateway: %w", err)
	}
	st.GroupID, st.ChannelID = nullID(gid), nullID(cid)
	if at.Valid {
		t := at.Time
		st.LastReconciledAt = &t
	}
	if err := json.Unmarshal(sum, &st.Summary); err != nil {
		return nil, fmt.Errorf("gatex catalog: applied summary: %w", err)
	}
	return &st, nil
}

// intent is one model's contribution to the target, as read by Reconcile.
type intent struct {
	modelID   int64
	action    string // "", publish, delist
	versionID int64  // the version served (0 = none)
	pendingID int64  // the pending version (publish)
}

// loadTarget reads the target from the catalog: published models keep their
// published version unless a delist is pending; a pending publish serves the
// pending version.
func loadTarget(ctx context.Context, q querier) (Target, []intent, error) {
	rows, err := q.QueryContext(ctx, `SELECT id, code, platform, access, status, published_version_id, pending_action, pending_version_id
FROM gatex_models WHERE status = 'published' OR pending_action IS NOT NULL ORDER BY code`)
	if err != nil {
		return Target{}, nil, err
	}
	type row struct {
		m        TargetModel
		status   string
		pub, pv  sql.NullInt64
		action   sql.NullString
		versionN int64
	}
	var rs []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.m.ModelID, &r.m.Code, &r.m.Platform, &r.m.Access, &r.status, &r.pub, &r.action, &r.pv); err != nil {
			rows.Close()
			return Target{}, nil, err
		}
		rs = append(rs, r)
	}
	if err := firstErr(rows.Err(), rows.Close()); err != nil {
		return Target{}, nil, err
	}
	var ids []int64
	var intents []intent
	for i := range rs {
		r := &rs[i]
		in := intent{modelID: r.m.ModelID, action: r.action.String}
		switch {
		case r.action.String == PendingDelist:
		case r.action.String == PendingPublish && r.pv.Valid:
			in.versionID, in.pendingID = r.pv.Int64, r.pv.Int64
		case r.status == StatusPublished && r.pub.Valid:
			in.versionID = r.pub.Int64
		}
		r.versionN = in.versionID
		if in.versionID != 0 {
			ids = append(ids, in.versionID)
		}
		intents = append(intents, in)
	}
	vs, err := loadVersions(ctx, q, ids)
	if err != nil {
		return Target{}, nil, err
	}
	var t Target
	for _, r := range rs {
		v := vs[r.versionN]
		if r.versionN == 0 || v == nil {
			continue
		}
		m := r.m
		m.BillingMode, m.Prices = v.BillingMode, v.Prices
		for _, x := range v.Sources {
			if x.Enabled {
				m.Sources = append(m.Sources, TargetSource{AccountID: x.AccountID, Upstream: x.UpstreamModel})
			}
		}
		t.Models = append(t.Models, m)
	}
	sort.Slice(t.Models, func(i, j int) bool { return t.Models[i].Code < t.Models[j].Code })
	return t, intents, nil
}

/* ---------------- reconcile ---------------- */

// Reconcile brings upstream to the target state and records it. Safe to call
// at any time and from several instances (an in-process mutex, then a
// cluster-wide advisory lock on a dedicated connection; upstream's own writes
// use other pooled connections, and only one per process waits for the lock).
func (s *Service) Reconcile(ctx context.Context) (*ReconcileResult, error) {
	if s.up == nil {
		return nil, ErrNoUpstream
	}
	s.reconMu.Lock()
	defer s.reconMu.Unlock()
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: reconcile connection: %w", err)
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, `SELECT pg_advisory_lock($1::int4, $2::int4)`, reconcileLockNamespace, reconcileLockKey); err != nil {
		return nil, fmt.Errorf("gatex catalog: reconcile lock: %w", err)
	}
	defer func() {
		_, _ = conn.ExecContext(context.WithoutCancel(ctx), `SELECT pg_advisory_unlock($1::int4, $2::int4)`, reconcileLockNamespace, reconcileLockKey)
	}()

	st, err := readGateway(ctx, conn)
	if err != nil {
		return nil, err
	}
	target, intents, err := loadTarget(ctx, conn)
	if err != nil {
		return nil, err
	}
	r := &reconciler{s: s, conn: conn, st: st, target: target, res: &ReconcileResult{},
		next: Summary{Routes: map[string]string{}, Pricing: map[string]PricingSummary{}, Accounts: map[string]AccountSummary{}}}
	if rerr := r.run(ctx); rerr != nil {
		s.recordFailure(ctx, conn, intents, rerr)
		return r.res, fmt.Errorf("%w: %w", ErrReconcileFailed, rerr)
	}
	if err := s.recordSuccess(ctx, conn, st.DesiredRev, r.next, intents, r.res); err != nil {
		return r.res, fmt.Errorf("%w: record: %w", ErrReconcileFailed, err)
	}
	return r.res, nil
}

// recordFailure keeps every intent, stamps the error on the models that have
// one and on the gateway. It runs detached from the request's cancellation.
func (s *Service) recordFailure(ctx context.Context, conn *sql.Conn, intents []intent, cause error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	msg := truncate(PublicMessage(cause), 1000)
	if _, err := conn.ExecContext(ctx, `UPDATE gatex_public_gateway SET last_error = $1, updated_at = NOW() WHERE id = 1`, msg); err != nil {
		s.log.Error("gatex catalog: record reconcile failure", "error", err)
	}
	for _, in := range intents {
		if in.action == "" {
			continue
		}
		if _, err := conn.ExecContext(ctx, `UPDATE gatex_models SET last_publish_error = $2 WHERE id = $1 AND pending_action IS NOT NULL`, in.modelID, msg); err != nil {
			s.log.Error("gatex catalog: record publish error", "model_id", in.modelID, "error", err)
		}
	}
	s.log.Error("gatex catalog: reconcile failed", "error", cause)
}

// recordSuccess applies the intents that were part of the target (each only
// if it is still the same intent: a newer one waits for its own run) and the
// summary, in one transaction on the lock connection.
func (s *Service) recordSuccess(ctx context.Context, conn *sql.Conn, desired int64, sum Summary, intents []intent, res *ReconcileResult) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	raw, err := json.Marshal(sum)
	if err != nil {
		return err
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, in := range intents {
		var n int64
		switch in.action {
		case PendingPublish:
			r, err := tx.ExecContext(ctx, `UPDATE gatex_models SET status = 'published', published_version_id = pending_version_id,
  pending_action = NULL, pending_version_id = NULL, last_publish_error = '', published_at = NOW(),
  row_version = row_version + 1, updated_at = NOW()
WHERE id = $1 AND pending_action = 'publish' AND pending_version_id = $2`, in.modelID, in.pendingID)
			if err != nil {
				return mapPG(err)
			}
			if n, _ = r.RowsAffected(); n == 1 {
				res.Published = append(res.Published, in.modelID)
			}
		case PendingDelist:
			r, err := tx.ExecContext(ctx, `UPDATE gatex_models SET status = 'delisted', pending_action = NULL, last_publish_error = '',
  row_version = row_version + 1, updated_at = NOW()
WHERE id = $1 AND pending_action = 'delist'`, in.modelID)
			if err != nil {
				return mapPG(err)
			}
			if n, _ = r.RowsAffected(); n == 1 {
				res.Delisted = append(res.Delisted, in.modelID)
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE gatex_public_gateway SET applied_summary = $1, applied_rev = GREATEST(applied_rev, $2),
  last_error = '', last_reconciled_at = NOW(), updated_at = NOW() WHERE id = 1`, string(raw), desired); err != nil {
		return mapPG(err)
	}
	return tx.Commit()
}

type reconciler struct {
	s      *Service
	conn   *sql.Conn
	st     *GatewayState
	target Target
	next   Summary
	res    *ReconcileResult
	group  *service.Group
}

func (r *reconciler) change(format string, args ...any) {
	r.res.Changes = append(r.res.Changes, fmt.Sprintf(format, args...))
}

func (r *reconciler) run(ctx context.Context) error {
	if err := r.ensureGateway(ctx); err != nil {
		return err
	}
	want := r.target.Allowlist()
	cur := r.group.ModelAllowlist.Models
	// Close first: codes that must leave the allowlist leave before anything
	// they depend on is removed.
	kept := intersect(cur, want)
	if len(kept) == 0 {
		kept = []string{NoModelsSentinel}
	}
	if err := r.setAllowlist(ctx, kept); err != nil {
		return stepErr("group allowlist (close)", err)
	}
	steps := []func(context.Context) error{r.accounts, r.channel, r.routes}
	if !r.adds(cur, want) {
		steps = []func(context.Context) error{r.routes, r.channel, r.accounts}
	}
	for _, step := range steps {
		if err := step(ctx); err != nil {
			return err
		}
	}
	// Open last.
	if err := r.setAllowlist(ctx, want); err != nil {
		return stepErr("group allowlist (open)", err)
	}
	r.next.Allowlist = want
	return nil
}

// adds reports whether the target adds anything: a code to the allowlist, or
// a route, a price or a source account that is not applied yet.
func (r *reconciler) adds(cur, want []string) bool {
	if len(minus(want, cur)) > 0 {
		return true
	}
	prev := r.st.Summary
	for _, m := range r.target.Models {
		if _, ok := prev.Routes[m.Code]; !ok {
			return true
		}
		if p, ok := prev.Pricing[m.Code]; !ok || p.BillingMode != m.BillingMode || !p.Prices.Equal(m.Prices) {
			return true
		}
	}
	for id := range r.target.AccountWants() {
		if _, ok := prev.Accounts[accountKey(id)]; !ok {
			return true
		}
	}
	return false
}

// ensureGateway makes sure the public group and its channel exist with the
// settings publication relies on. The group is created on the first
// reconciliation (never by SQL) and its id stored at once; creating it also
// queues every member row for projection, which adds it to their allowed
// groups (models design §4 M0).
func (r *reconciler) ensureGateway(ctx context.Context) error {
	up := r.s.up
	if r.st.GroupID == nil {
		g, err := up.CreateGroup(ctx, &service.CreateGroupInput{
			Name:                  PublicGroupName,
			Description:           "GateX 模型目录的公共分组，由 GateX 发布对账维护，请勿手工修改。",
			Platform:              service.PlatformComposite,
			RateMultiplier:        1,
			IsExclusive:           true,
			SubscriptionType:      service.SubscriptionTypeStandard,
			AllowMessagesDispatch: true,
			ModelAllowlist:        service.GroupModelAllowlist{Enabled: true, Models: []string{NoModelsSentinel}},
		})
		if err != nil {
			return stepErr("create public group", err)
		}
		if err := r.storeGroup(ctx, g.ID); err != nil {
			return err
		}
		r.change("group %d created", g.ID)
		r.st.GroupID = &g.ID
	}
	gid := *r.st.GroupID
	g, err := up.GetGroup(ctx, gid)
	if err != nil {
		return stepErr(fmt.Sprintf("read public group %d", gid), err)
	}
	if !g.AllowMessagesDispatch || g.RateMultiplier != 1 || g.Status != service.StatusActive || !g.ModelAllowlist.Enabled {
		t, one := true, 1.0
		al := g.ModelAllowlist
		if !al.Enabled || len(al.Models) == 0 {
			al = service.GroupModelAllowlist{Enabled: true, Models: []string{NoModelsSentinel}}
		}
		if g, err = up.UpdateGroup(ctx, gid, &service.UpdateGroupInput{AllowMessagesDispatch: &t, RateMultiplier: &one,
			Status: service.StatusActive, ModelAllowlist: &al}); err != nil {
			return stepErr("public group settings", err)
		}
		r.change("group %d settings restored", gid)
	}
	r.group = g
	r.next.GroupID = gid
	if r.st.ChannelID == nil {
		ch, err := up.CreateChannel(ctx, &service.CreateChannelInput{
			Name:               PublicChannelName,
			Description:        "GateX 模型目录的定价渠道，由 GateX 发布对账维护，请勿手工修改。",
			GroupIDs:           []int64{gid},
			BillingModelSource: service.BillingModelSourceRequested,
			RestrictModels:     true,
		})
		if err != nil {
			return stepErr("create public channel", err)
		}
		if _, err := r.conn.ExecContext(ctx, `UPDATE gatex_public_gateway SET channel_id = $1, updated_at = NOW() WHERE id = 1`, ch.ID); err != nil {
			return stepErr(fmt.Sprintf("store public channel %d", ch.ID), err)
		}
		r.change("channel %d created", ch.ID)
		r.st.ChannelID = &ch.ID
	}
	r.next.ChannelID = *r.st.ChannelID
	return nil
}

// storeGroup records the new group and queues every member row, in one
// transaction on the lock connection.
func (r *reconciler) storeGroup(ctx context.Context, gid int64) error {
	tx, err := r.conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `UPDATE gatex_public_gateway SET group_id = $1, updated_at = NOW() WHERE id = 1`, gid); err != nil {
		return stepErr(fmt.Sprintf("store public group %d", gid), err)
	}
	if err := store.EnqueueAllMembers(ctx, tx, "public_gateway_created"); err != nil {
		return stepErr("queue member projection", err)
	}
	return tx.Commit()
}

func (r *reconciler) setAllowlist(ctx context.Context, models []string) error {
	if sameStringSet(r.group.ModelAllowlist.Models, models) && r.group.ModelAllowlist.Enabled {
		return nil
	}
	al := service.GroupModelAllowlist{Enabled: true, Models: append([]string{}, models...)}
	g, err := r.s.up.UpdateGroup(ctx, r.group.ID, &service.UpdateGroupInput{ModelAllowlist: &al})
	if err != nil {
		return err
	}
	r.group = g
	r.change("group allowlist = %s", strings.Join(models, ","))
	return nil
}

// accounts: every source account carries its catalog entries and is in the
// public group; every other account leaves the group, and GateX's entries on
// accounts that stopped being sources are released.
func (r *reconciler) accounts(ctx context.Context) error {
	up := r.s.up
	gid := r.group.ID
	wants := r.target.AccountWants()
	inGroup, err := r.s.groupAccountIDs(ctx, gid)
	if err != nil {
		return stepErr("read public group accounts", err)
	}
	idset := map[int64]bool{}
	for id := range wants {
		idset[id] = true
	}
	for k := range r.st.Summary.Accounts {
		var id int64
		if _, err := fmt.Sscan(k, &id); err == nil && id > 0 {
			idset[id] = true
		}
	}
	for _, id := range inGroup {
		idset[id] = true
	}
	ids := make([]int64, 0, len(idset))
	for id := range idset {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for _, id := range ids {
		want := wants[id]
		a, err := up.GetAccount(ctx, id)
		if err != nil {
			if errors.Is(err, service.ErrAccountNotFound) {
				if len(want) > 0 {
					r.s.log.Warn("gatex catalog: a source account is gone; its models are served by their other sources", "account_id", id)
				}
				if err := r.persistAccount(ctx, id, AccountSummary{}, false); err != nil {
					return sourceErr(id, stepErr("record account", err))
				}
				continue
			}
			return sourceErr(id, stepErr("read account", err))
		}
		prev := r.st.Summary.Accounts[accountKey(id)]
		next, sum, changed, err := planMapping(mappingOf(a.Credentials), prev, want)
		if err != nil {
			return sourceErr(id, err)
		}
		needs := len(want) > 0
		has := containsID(a.GroupIDs, gid)
		in := &service.UpdateAccountInput{SkipMixedChannelCheck: true}
		if changed {
			in.Credentials = mergeCredentials(a.Credentials, next)
		}
		if has != needs {
			groups := withoutID(a.GroupIDs, gid)
			if needs {
				groups = append(groups, gid)
			}
			in.GroupIDs = &groups
		}
		if in.Credentials != nil || in.GroupIDs != nil {
			if _, err := up.UpdateAccount(ctx, id, in); err != nil {
				return sourceErr(id, stepErr("update account", err))
			}
			r.change("account %d: mapping changed=%v group=%v", id, changed, needs)
		}
		if needs && a.Platform == service.PlatformOpenAI && a.Type == service.AccountTypeAPIKey {
			if on, _ := a.Extra[OpenAIWSExtraKey].(bool); !on {
				if err := up.UpdateAccountExtra(ctx, id, map[string]any{OpenAIWSExtraKey: true}); err != nil {
					return sourceErr(id, stepErr("enable responses websocket", err))
				}
				r.change("account %d: responses websocket on", id)
			}
			sum.WS = true
		}
		if needs {
			r.next.Accounts[accountKey(id)] = sum
		}
		// Record ownership as soon as the account is written: a later step may
		// fail (or the process stop), and the next run must still know which
		// entries are GateX's and what they replaced.
		if err := r.persistAccount(ctx, id, sum, needs); err != nil {
			return sourceErr(id, stepErr("record account", err))
		}
	}
	return nil
}

// persistAccount writes one account's part of the applied summary at once
// (keep=false drops it: the account is no longer a source).
func (r *reconciler) persistAccount(ctx context.Context, id int64, sum AccountSummary, keep bool) error {
	key := accountKey(id)
	if !keep {
		if _, ok := r.st.Summary.Accounts[key]; !ok {
			return nil
		}
		_, err := r.conn.ExecContext(ctx, `UPDATE gatex_public_gateway SET applied_summary = applied_summary #- ARRAY['accounts', $1::text] WHERE id = 1`, key)
		return err
	}
	raw, err := json.Marshal(sum)
	if err != nil {
		return err
	}
	_, err = r.conn.ExecContext(ctx, `UPDATE gatex_public_gateway SET applied_summary = applied_summary ||
  jsonb_build_object('accounts', COALESCE(applied_summary->'accounts', '{}'::jsonb) || jsonb_build_object($1::text, $2::jsonb))
WHERE id = 1`, key, string(raw))
	return err
}

// channel: restricted to the catalog codes, billed by the requested model, one
// pricing entry per code, no channel-level mapping, bound to the group only.
func (r *reconciler) channel(ctx context.Context) error {
	up := r.s.up
	cid := r.next.ChannelID
	ch, err := up.GetChannel(ctx, cid)
	if err != nil {
		return stepErr(fmt.Sprintf("read public channel %d", cid), err)
	}
	want := r.target.Pricing()
	for _, m := range r.target.Models {
		r.next.Pricing[m.Code] = PricingSummary{Platform: m.Platform, BillingMode: m.BillingMode, Prices: m.Prices}
	}
	if channelMatches(ch, r.group.ID, r.next.Pricing) {
		return nil
	}
	t := true
	groups := []int64{r.group.ID}
	if _, err := up.UpdateChannel(ctx, cid, &service.UpdateChannelInput{
		Status: service.StatusActive, GroupIDs: &groups, RestrictModels: &t,
		BillingModelSource: service.BillingModelSourceRequested, ModelPricing: &want,
		ModelMapping: map[string]map[string]string{},
	}); err != nil {
		return stepErr("update public channel", err)
	}
	r.change("channel %d: %d prices", cid, len(want))
	return nil
}

// channelMatches compares a channel with the wanted settings and pricing.
func channelMatches(ch *service.Channel, gid int64, pricing map[string]PricingSummary) bool {
	if ch.Status != service.StatusActive || !ch.RestrictModels || ch.BillingModelSource != service.BillingModelSourceRequested {
		return false
	}
	if len(ch.GroupIDs) != 1 || ch.GroupIDs[0] != gid {
		return false
	}
	for _, m := range ch.ModelMapping {
		if len(m) > 0 {
			return false
		}
	}
	return len(pricingDiff(ch.ModelPricing, pricing)) == 0
}

// pricingDiff lists the codes whose channel pricing differs from the wanted
// one (missing, extra, or other values).
func pricingDiff(have []service.ChannelModelPricing, want map[string]PricingSummary) []string {
	got := map[string]service.ChannelModelPricing{}
	var out []string
	for _, p := range have {
		if len(p.Models) != 1 {
			out = append(out, strings.Join(p.Models, "+"))
			continue
		}
		got[p.Models[0]] = p
	}
	for code, w := range want {
		p, ok := got[code]
		if !ok || p.Platform != w.Platform || string(p.BillingMode) != w.BillingMode || len(p.Intervals) > 0 ||
			!(Prices{InputPrice: p.InputPrice, OutputPrice: p.OutputPrice, CacheWritePrice: p.CacheWritePrice,
				CacheReadPrice: p.CacheReadPrice, PerRequestPrice: p.PerRequestPrice}).Equal(w.Prices) {
			out = append(out, code)
		}
	}
	for code := range got {
		if _, ok := want[code]; !ok {
			out = append(out, code)
		}
	}
	sort.Strings(out)
	return out
}

// routes: one enabled exact route per code to the model's platform (a code
// without a route is a 400 in a composite group); nothing else.
func (r *reconciler) routes(ctx context.Context) error {
	up := r.s.up
	gid := r.group.ID
	have, err := up.ListCompositeRoutes(ctx, gid)
	if err != nil {
		return stepErr("list routes", err)
	}
	want := map[string]string{}
	for _, m := range r.target.Models {
		want[m.Code] = m.Platform
	}
	done := map[string]bool{}
	for _, rt := range have {
		p, ok := want[rt.PublicModel]
		switch {
		case ok && !done[rt.PublicModel] && routeMatches(rt, p):
			done[rt.PublicModel] = true
		case ok && !done[rt.PublicModel]:
			if _, err := up.UpdateCompositeRoute(ctx, gid, rt.ID, routeInput(rt.PublicModel, p)); err != nil {
				return stepErr("update route "+rt.PublicModel, err)
			}
			done[rt.PublicModel] = true
			r.change("route %s updated", rt.PublicModel)
		default:
			if err := up.DeleteCompositeRoute(ctx, gid, rt.ID); err != nil {
				return stepErr("delete route "+rt.PublicModel, err)
			}
			r.change("route %s deleted", rt.PublicModel)
		}
	}
	codes := make([]string, 0, len(want))
	for code := range want {
		codes = append(codes, code)
	}
	sort.Strings(codes)
	for _, code := range codes {
		if done[code] {
			continue
		}
		if _, err := up.CreateCompositeRoute(ctx, gid, routeInput(code, want[code])); err != nil {
			return stepErr("create route "+code, err)
		}
		r.change("route %s created", code)
	}
	for code, p := range want {
		r.next.Routes[code] = p
	}
	return nil
}

func routeInput(code, platform string) service.CompositeRouteInput {
	return service.CompositeRouteInput{PublicModel: code, MatchType: service.CompositeRouteMatchExact, TargetPlatform: platform,
		UpstreamModel: code, Endpoint: service.CompositeRouteEndpointAny, Enabled: true, Notes: "GateX 模型目录"}
}

func routeMatches(rt service.CompositeModelRoute, platform string) bool {
	return rt.MatchType == service.CompositeRouteMatchExact && rt.TargetPlatform == platform && rt.Enabled &&
		rt.UpstreamModel == rt.PublicModel && rt.Endpoint == service.CompositeRouteEndpointAny
}

// groupAccountIDs lists the accounts bound to a group, through upstream's
// account listing (any platform, type and status).
func (s *Service) groupAccountIDs(ctx context.Context, gid int64) ([]int64, error) {
	accs, err := s.accounts.ListAccountsForSchedulerScoreFilter(ctx, "", "", "", "", gid, "")
	if err != nil {
		return nil, err
	}
	out := make([]int64, 0, len(accs))
	for i := range accs {
		out = append(out, accs[i].ID)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out, nil
}

/* ---------------- drift ---------------- */

// Drift compares what the last reconciliation applied with upstream now. It
// never writes. Nothing to compare (no gateway yet) is no drift.
func (s *Service) Drift(ctx context.Context) ([]Drift, error) {
	if s.up == nil {
		return nil, ErrNoUpstream
	}
	st, err := readGateway(ctx, s.db)
	if err != nil {
		return nil, err
	}
	if st.GroupID == nil {
		return []Drift{}, nil
	}
	sum := st.Summary
	out := []Drift{}
	gid := *st.GroupID
	g, err := s.up.GetGroup(ctx, gid)
	if err != nil {
		return append(out, driftf("group", fmt.Sprint(gid), "public group unreadable: %s", PublicMessage(err))), nil
	}
	if g.Status != service.StatusActive {
		out = append(out, driftf("group", fmt.Sprint(gid), "status is %s", g.Status))
	}
	if !g.AllowMessagesDispatch {
		out = append(out, driftf("group", fmt.Sprint(gid), "allow_messages_dispatch is off"))
	}
	if g.RateMultiplier != 1 {
		out = append(out, driftf("group", fmt.Sprint(gid), "rate_multiplier is %v", g.RateMultiplier))
	}
	if sum.Allowlist != nil && (!g.ModelAllowlist.Enabled || !sameStringSet(g.ModelAllowlist.Models, sum.Allowlist)) {
		out = append(out, driftf("group", fmt.Sprint(gid), "allowlist is %v (enabled=%v), applied %v", g.ModelAllowlist.Models, g.ModelAllowlist.Enabled, sum.Allowlist))
	}
	if st.ChannelID != nil {
		ch, err := s.up.GetChannel(ctx, *st.ChannelID)
		switch {
		case err != nil:
			out = append(out, driftf("channel", fmt.Sprint(*st.ChannelID), "public channel unreadable: %s", PublicMessage(err)))
		default:
			if ch.Status != service.StatusActive || !ch.RestrictModels || ch.BillingModelSource != service.BillingModelSourceRequested {
				out = append(out, driftf("channel", fmt.Sprint(ch.ID), "settings changed (status %s, restrict %v, billing source %s)", ch.Status, ch.RestrictModels, ch.BillingModelSource))
			}
			if len(ch.GroupIDs) != 1 || ch.GroupIDs[0] != gid {
				out = append(out, driftf("channel", fmt.Sprint(ch.ID), "bound to groups %v", ch.GroupIDs))
			}
			for p, m := range ch.ModelMapping {
				if len(m) > 0 {
					out = append(out, driftf("channel", fmt.Sprint(ch.ID), "has a %s model mapping", p))
				}
			}
			if sum.Pricing != nil {
				for _, code := range pricingDiff(ch.ModelPricing, sum.Pricing) {
					out = append(out, driftf("pricing", code, "channel price differs from the catalog"))
				}
			}
		}
	}
	if routes, err := s.up.ListCompositeRoutes(ctx, gid); err != nil {
		out = append(out, driftf("route", fmt.Sprint(gid), "routes unreadable: %s", PublicMessage(err)))
	} else {
		seen := map[string]bool{}
		for _, rt := range routes {
			p, ok := sum.Routes[rt.PublicModel]
			switch {
			case !ok:
				out = append(out, driftf("route", rt.PublicModel, "route not made by GateX"))
			case !routeMatches(rt, p) || seen[rt.PublicModel]:
				out = append(out, driftf("route", rt.PublicModel, "route changed"))
			}
			seen[rt.PublicModel] = true
		}
		for code := range sum.Routes {
			if !seen[code] {
				out = append(out, driftf("route", code, "route missing"))
			}
		}
	}
	inGroup, err := s.groupAccountIDs(ctx, gid)
	if err != nil {
		return nil, err
	}
	for _, id := range inGroup {
		if _, ok := sum.Accounts[accountKey(id)]; !ok {
			out = append(out, driftf("account", accountKey(id), "in the public group but not a catalog source"))
		}
	}
	for key, as := range sum.Accounts {
		var id int64
		_, _ = fmt.Sscan(key, &id)
		a, err := s.up.GetAccount(ctx, id)
		if err != nil {
			out = append(out, driftf("account", key, "unreadable: %s", PublicMessage(err)))
			continue
		}
		if !containsID(a.GroupIDs, gid) {
			out = append(out, driftf("account", key, "not in the public group"))
		}
		cur := mappingOf(a.Credentials)
		for code, upm := range as.Mapping {
			if v, ok := cur[code]; !ok || v != upm {
				out = append(out, driftf("account", key, "mapping %s is %q, applied %q", code, v, upm))
			}
		}
		if len(cur) > 0 {
			for _, code := range as.Implicit {
				if _, ok := cur[code]; !ok {
					out = append(out, driftf("account", key, "has a mapping now and no longer serves %s", code))
				}
			}
		}
		if as.WS {
			if on, _ := a.Extra[OpenAIWSExtraKey].(bool); !on {
				out = append(out, driftf("account", key, "responses websocket is off"))
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Kind != out[j].Kind {
			return out[i].Kind < out[j].Kind
		}
		if out[i].Ref != out[j].Ref {
			return out[i].Ref < out[j].Ref
		}
		return out[i].Detail < out[j].Detail
	})
	return out, nil
}

// WatchDrift checks for drift every interval until ctx ends and logs what it
// finds. It never writes.
func (s *Service) WatchDrift(ctx context.Context, interval time.Duration) {
	if s.up == nil {
		return
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		ds, err := s.Drift(ctx)
		if err != nil {
			if ctx.Err() == nil {
				s.log.Error("gatex catalog: drift check failed", "error", err)
			}
			continue
		}
		if len(ds) > 0 {
			s.log.Warn("ALERT: gatex public gateway drift; open 模型目录 and run 重新对账", "count", len(ds), "first", ds[0].Kind+" "+ds[0].Ref+": "+ds[0].Detail)
		}
	}
}

/* ---------------- helpers ---------------- */

func intersect(a, b []string) []string {
	in := map[string]bool{}
	for _, x := range b {
		in[x] = true
	}
	var out []string
	for _, x := range a {
		if in[x] {
			out = append(out, x)
		}
	}
	sort.Strings(out)
	return out
}

func minus(a, b []string) []string {
	in := map[string]bool{}
	for _, x := range b {
		in[x] = true
	}
	var out []string
	for _, x := range a {
		if !in[x] {
			out = append(out, x)
		}
	}
	return out
}

func sameStringSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	return len(minus(a, b)) == 0 && len(minus(b, a)) == 0
}

func containsID(ids []int64, id int64) bool {
	for _, x := range ids {
		if x == id {
			return true
		}
	}
	return false
}

func withoutID(ids []int64, id int64) []int64 {
	out := make([]int64, 0, len(ids))
	for _, x := range ids {
		if x != id {
			out = append(out, x)
		}
	}
	return out
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
