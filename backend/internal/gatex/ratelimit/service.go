package ratelimit

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/redis/go-redis/v9"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Options tune the snapshot refresh. The zero value selects the defaults.
type Options struct {
	// PollInterval: how often an instance checks the shared change counter in
	// Redis and reloads when another instance changed a policy (default 2s).
	PollInterval time.Duration
	// RefreshInterval: unconditional reload period, the fallback when Redis
	// misses a change (default 60s).
	RefreshInterval time.Duration
	// Now is the clock of the windows (default time.Now).
	Now    func() time.Time
	Logger *slog.Logger
}

func (o *Options) defaults() {
	if o.PollInterval <= 0 {
		o.PollInterval = 2 * time.Second
	}
	if o.RefreshInterval <= 0 {
		o.RefreshInterval = 60 * time.Second
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
}

// versionKey is bumped on every change so the other instances reload.
const versionKey = "gatex:rl:version"

// warnEvery bounds the fail-open warnings of the hot path.
const warnEvery = 30 * time.Second

// Service manages the policies and enforces them. It implements
// service.GatexRateLimiter.
type Service struct {
	st   *pgStore
	ctr  *counter
	rdb  *redis.Client
	opt  Options
	log  *slog.Logger
	snap atomic.Pointer[snapshot]

	reloadMu    sync.Mutex
	seenVersion string

	warnAt   atomic.Int64
	warnSkip atomic.Int64

	cancel context.CancelFunc
	done   chan struct{}
}

// New builds the service with an empty snapshot; Start loads it.
func New(db *sql.DB, rdb *redis.Client, opt Options) *Service {
	opt.defaults()
	s := &Service{st: &pgStore{db: db}, ctr: &counter{rdb: rdb, now: opt.Now}, rdb: rdb, opt: opt, log: opt.Logger}
	s.snap.Store(emptySnapshot())
	return s
}

// Start loads the snapshot (bounded by ctx) and starts the refresh loop. A
// failed first load leaves no limits in force until a later reload succeeds.
func (s *Service) Start(ctx context.Context) {
	if err := s.Reload(ctx); err != nil {
		s.log.Error("gatex: rate-limit policies could not be loaded; no limits apply until a reload succeeds", "error", err)
	}
	bg, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.done = make(chan struct{})
	go s.loop(bg)
}

// Stop ends the refresh loop (bounded by ctx).
func (s *Service) Stop(ctx context.Context) {
	if s == nil || s.cancel == nil {
		return
	}
	s.cancel()
	select {
	case <-s.done:
	case <-ctx.Done():
	}
}

func (s *Service) loop(ctx context.Context) {
	defer close(s.done)
	poll := time.NewTicker(s.opt.PollInterval)
	defer poll.Stop()
	last := s.opt.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-poll.C:
		}
		due := s.opt.Now().Sub(last) >= s.opt.RefreshInterval
		if !due {
			v, err := s.rdb.Get(ctx, versionKey).Result()
			if err != nil && !errors.Is(err, redis.Nil) {
				continue
			}
			s.reloadMu.Lock()
			due = v != s.seenVersion
			s.reloadMu.Unlock()
		}
		if !due {
			continue
		}
		if err := s.Reload(ctx); err != nil {
			if ctx.Err() == nil {
				s.log.Warn("gatex: rate-limit policy reload failed; keeping the previous snapshot", "error", err)
			}
			continue
		}
		last = s.opt.Now()
	}
}

// Reload rebuilds the snapshot from the database.
func (s *Service) Reload(ctx context.Context) error {
	s.reloadMu.Lock()
	defer s.reloadMu.Unlock()
	// Read the version first: a change committed after this read bumps it
	// again, so the next poll reloads once more.
	v, err := s.rdb.Get(ctx, versionKey).Result()
	if err != nil && !errors.Is(err, redis.Nil) {
		v = s.seenVersion
	}
	snap, err := s.st.loadSnapshot(ctx)
	if err != nil {
		return err
	}
	snap.loadedAt = s.opt.Now()
	s.snap.Store(snap)
	s.seenVersion = v
	return nil
}

// changed publishes a committed change: reload here, tell the others.
func (s *Service) changed(ctx context.Context) {
	if err := s.rdb.Incr(ctx, versionKey).Err(); err != nil {
		s.log.Warn("gatex: rate-limit change counter not bumped; other instances reload within the refresh interval", "error", err)
	}
	if err := s.Reload(ctx); err != nil {
		s.log.Error("gatex: rate-limit policy reload after a change failed", "error", err)
	}
}

// ---------------------------------------------------------------------------
// Enforcement (service.GatexRateLimiter)

// Admit counts one request of the member row userID through key apiKeyID
// against both subjects' request windows, after checking that no request or
// token window is spent. A refusal is a 429 service.ErrGatexRateLimited.
// Redis failures let the request through.
func (s *Service) Admit(ctx context.Context, userID, apiKeyID int64) error {
	subs := s.snap.Load().subjects(userID, apiKeyID)
	if len(subs) == 0 {
		return nil
	}
	v, err := s.ctr.admit(ctx, subs)
	if err != nil {
		s.warnFailOpen("admit", userID, apiKeyID, err)
		return nil
	}
	if v.Kind == "" {
		return nil
	}
	return refusal(v)
}

// AddTokens adds the tokens of a billed request to both subjects' token
// windows. Failures are logged and dropped.
func (s *Service) AddTokens(ctx context.Context, userID, apiKeyID, tokens int64) {
	if tokens <= 0 {
		return
	}
	subs := s.snap.Load().subjects(userID, apiKeyID)
	if len(subs) == 0 {
		return
	}
	if err := s.ctr.addTokens(ctx, subs, tokens); err != nil {
		s.warnFailOpen("add_tokens", userID, apiKeyID, err)
	}
}

func refusal(v Verdict) error {
	who := "member"
	if v.Subject == subjectKey {
		who = "API key"
	}
	unit := "requests"
	if v.Kind == KindToken {
		unit = "tokens"
	}
	// The prefix is what the ops error log recognises as a local limit.
	msg := fmt.Sprintf("%s: %s %s, %d per %ds", service.GatexRateLimitMessagePrefix, who, unit, v.Rule.Limit, v.Rule.WindowSeconds)
	return infraerrors.New(http.StatusTooManyRequests, service.ErrGatexRateLimited.Reason, msg).WithMetadata(map[string]string{
		"retry_after":    strconv.Itoa(v.RetryAfter),
		"kind":           v.Kind,
		"subject":        v.Subject,
		"limit":          strconv.FormatInt(v.Rule.Limit, 10),
		"window_seconds": strconv.Itoa(v.Rule.WindowSeconds),
	})
}

func (s *Service) warnFailOpen(op string, userID, keyID int64, err error) {
	now := time.Now().UnixNano()
	last := s.warnAt.Load()
	if now-last < int64(warnEvery) || !s.warnAt.CompareAndSwap(last, now) {
		s.warnSkip.Add(1)
		return
	}
	s.log.Warn("gatex: rate-limit counter unavailable; request let through", "op", op, "user_id", userID,
		"api_key_id", keyID, "suppressed", s.warnSkip.Swap(0), "error", err)
}

// ---------------------------------------------------------------------------
// Administration

// Limits of the writable fields.
const (
	maxNameLen = 100
	maxDescLen = 500
)

func (in PolicyInput) normalize() (PolicyInput, error) {
	in.Name = strings.TrimSpace(in.Name)
	in.Description = strings.TrimSpace(in.Description)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > maxNameLen {
		return in, fmt.Errorf("%w: name must be 1 to %d characters", ErrInvalidPolicy, maxNameLen)
	}
	if utf8.RuneCountInString(in.Description) > maxDescLen {
		return in, fmt.Errorf("%w: description must be at most %d characters", ErrInvalidPolicy, maxDescLen)
	}
	r, err := in.Rules.Normalize()
	if err != nil {
		return in, err
	}
	in.Rules = r
	return in, nil
}

// ListPolicies lists every policy with its binding counts, default first.
func (s *Service) ListPolicies(ctx context.Context) ([]PolicyUse, error) {
	return s.st.listPolicies(ctx)
}

// GetPolicy returns one policy.
func (s *Service) GetPolicy(ctx context.Context, id int64) (*PolicyUse, error) {
	return s.st.getPolicy(ctx, id)
}

// CreatePolicy adds a policy. IsDefault moves the default flag to it.
func (s *Service) CreatePolicy(ctx context.Context, in PolicyInput) (*PolicyUse, error) {
	in, err := in.normalize()
	if err != nil {
		return nil, err
	}
	id, err := s.st.savePolicy(ctx, 0, in)
	if err != nil {
		return nil, err
	}
	s.changed(ctx)
	return s.st.getPolicy(ctx, id)
}

// UpdatePolicy replaces a policy's fields. The counters of its subjects are
// kept: a lowered limit applies at once to the running windows.
func (s *Service) UpdatePolicy(ctx context.Context, id int64, in PolicyInput) (*PolicyUse, error) {
	if id <= 0 {
		return nil, ErrPolicyNotFound
	}
	in, err := in.normalize()
	if err != nil {
		return nil, err
	}
	if _, err := s.st.savePolicy(ctx, id, in); err != nil {
		return nil, err
	}
	s.changed(ctx)
	return s.st.getPolicy(ctx, id)
}

// DeletePolicy removes a policy without bindings (ErrPolicyInUse otherwise).
func (s *Service) DeletePolicy(ctx context.Context, id int64) error {
	if err := s.st.deletePolicy(ctx, id); err != nil {
		return err
	}
	s.changed(ctx)
	return nil
}

// ListBindings lists bindings, most recently changed first.
func (s *Service) ListBindings(ctx context.Context, f BindingFilter, limit, offset int) ([]Binding, int, error) {
	if f.TargetType != "" && f.TargetType != TargetMember && f.TargetType != TargetAPIKey {
		return nil, 0, ErrInvalidTarget
	}
	return s.st.listBindings(ctx, f, limit, offset)
}

// Bind binds a member (GateX member id) or an API key (upstream key id) to a
// policy, replacing its earlier binding.
func (s *Service) Bind(ctx context.Context, targetType string, targetID, policyID int64) (*Binding, error) {
	t, err := s.st.resolveTarget(ctx, targetType, targetID)
	if err != nil {
		return nil, err
	}
	if policyID <= 0 {
		return nil, ErrPolicyNotFound
	}
	id, err := s.st.bind(ctx, targetType, t, policyID)
	if err != nil {
		return nil, err
	}
	s.changed(ctx)
	return s.st.getBinding(ctx, id)
}

// Unbind removes a binding: the member falls back to the default policy, the
// key to none.
func (s *Service) Unbind(ctx context.Context, id int64) error {
	if err := s.st.unbind(ctx, id); err != nil {
		return err
	}
	s.changed(ctx)
	return nil
}

// SubjectView is the effective policy of one subject as the gateway applies it
// (this instance's snapshot), with the usage of its running windows.
type SubjectView struct {
	Type         string // TargetMember or TargetAPIKey
	ID           int64  // GateX member id (0 for an upstream row without one) or API key id
	NativeUserID int64
	Policy       *Policy
	Source       Source
	BindingID    int64
	Request      []RuleUsage
	Token        []RuleUsage
	// UsageUnavailable: Redis could not be read; the rules are shown without usage.
	UsageUnavailable bool
}

// EffectiveView answers the effective-policy lookup. For a key both subjects
// are shown: the key's own policy and its owner's member row, which apply
// together.
type EffectiveView struct {
	Member *SubjectView
	APIKey *SubjectView
}

// Effective resolves the target and the policies that apply to it.
func (s *Service) Effective(ctx context.Context, targetType string, id int64) (*EffectiveView, error) {
	t, err := s.st.resolveTarget(ctx, targetType, id)
	if err != nil {
		return nil, err
	}
	snap := s.snap.Load()
	out := &EffectiveView{}
	memberID := t.memberID
	if targetType == TargetAPIKey {
		if memberID, err = s.st.memberOfNative(ctx, t.nativeUserID); err != nil {
			return nil, err
		}
		b, err := s.st.bindingOf(ctx, TargetAPIKey, t.keyID)
		if err != nil {
			return nil, err
		}
		out.APIKey = s.subjectView(ctx, TargetAPIKey, t.keyID, t.nativeUserID, snap.forKey(t.keyID), b)
	}
	var mb *Binding
	if memberID > 0 {
		if mb, err = s.st.bindingOf(ctx, TargetMember, memberID); err != nil {
			return nil, err
		}
	}
	out.Member = s.subjectView(ctx, TargetMember, memberID, t.nativeUserID, snap.forUser(t.nativeUserID), mb)
	return out, nil
}

func (s *Service) subjectView(ctx context.Context, typ string, id, native int64, e Effective, b *Binding) *SubjectView {
	v := &SubjectView{Type: typ, ID: id, NativeUserID: native, Policy: e.Policy, Source: e.Source,
		Request: []RuleUsage{}, Token: []RuleUsage{}}
	if b != nil {
		v.BindingID = b.ID
	}
	if e.Policy == nil {
		return v
	}
	kind, sid := subjectMember, native
	if typ == TargetAPIKey {
		kind, sid = subjectKey, id
	}
	req, tok, err := s.ctr.usage(ctx, subject{kind: kind, id: sid, rules: e.Policy.Rules})
	v.Request, v.Token = req, tok
	if err != nil {
		v.UsageUnavailable = true
	}
	return v
}
