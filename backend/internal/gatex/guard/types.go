// Package guard is the data layer of the enterprise in-process security guard:
// the global policy, the rule store (keyword / whitelist / builtin / regex),
// the per-API-key level overrides, the published rule snapshots and the bypass
// audit events.
//
// It is a plain database/sql DAO over the gatex_guard_* tables (migration
// gatex_0017_guard_security.sql). It holds no detection logic: no AC automaton,
// no text normalisation, no regex or PII matching, no masking and no Redis
// subscription. Those belong to the engine.
//
// Boundary with upstream's own content safety: upstream keeps
// prompt_audit_jobs / prompt_audit_events and content_moderation_logs for
// prompt content moderation. The guard owns data grading, PII/secret
// recognition, the enterprise word lists and compliance routing. The two never
// share an event table and never write each other's rows.
package guard

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

// RuleType is how a rule recognises text.
type RuleType string

const (
	// RuleTypeKeyword is a single word-list entry (sensitive words, business
	// classification words, prompt-injection markers), told apart by Category.
	RuleTypeKeyword RuleType = "keyword"
	// RuleTypeWhitelist is a covering word: a legitimate long word that must
	// win over a shorter keyword. Its action is always allow.
	RuleTypeWhitelist RuleType = "whitelist"
	// RuleTypeBuiltin is a Go recogniser bound by DetectorCode. It cannot be
	// deleted.
	RuleTypeBuiltin RuleType = "builtin"
	// RuleTypeRegex is a custom RE2 expression for enterprise identifiers.
	RuleTypeRegex RuleType = "regex"
)

// Action is what the guard does with a hit. The values form a total order from
// least to most severe (see ActionSeverity), which is what lets the engine
// arbitrate several hits into one final action.
type Action string

const (
	// ActionAllow lets the request through untouched (whitelist hits).
	ActionAllow Action = "allow"
	// ActionShadow records the hit and changes nothing.
	ActionShadow Action = "shadow"
	// ActionWarn records the hit and raises an alert.
	ActionWarn Action = "warn"
	// ActionMask masks the hit in place and lets the request through.
	ActionMask Action = "mask"
	// ActionHardFilter lets the request through but routes it to the internal
	// compliance model instead of the public one. It is a policy disposition
	// (the sensitive threshold and attachments), never a rule action.
	ActionHardFilter Action = "hard_filter"
	// ActionBlock rejects the request with the policy's status and message.
	ActionBlock Action = "block"
)

// ActionSeverity orders actions from least (0) to most (5) severe. An unknown
// action is -1. The engine keeps the most severe action of a request: a routed
// request is contained more than a masked one, and a rejected one more than
// both.
func ActionSeverity(a Action) int {
	switch a {
	case ActionAllow:
		return 0
	case ActionShadow:
		return 1
	case ActionWarn:
		return 2
	case ActionMask:
		return 3
	case ActionHardFilter:
		return 4
	case ActionBlock:
		return 5
	}
	return -1
}

func (a Action) valid() bool { return ActionSeverity(a) >= 0 }

// MaskStyle is how a masked hit is rewritten.
type MaskStyle string

const (
	MaskStyleReplace    MaskStyle = "replace"
	MaskStyleKeep34     MaskStyle = "keep_3_4"
	MaskStyleKeepLast4  MaskStyle = "keep_last_4"
	MaskStyleKeepDomain MaskStyle = "keep_domain"
)

func (m MaskStyle) valid() bool {
	switch m {
	case MaskStyleReplace, MaskStyleKeep34, MaskStyleKeepLast4, MaskStyleKeepDomain:
		return true
	}
	return false
}

// MatchMode is how a keyword is matched against text.
type MatchMode string

const (
	MatchModeAuto         MatchMode = "auto"
	MatchModeWordBoundary MatchMode = "word_boundary"
	MatchModeSubstring    MatchMode = "substring"
)

func (m MatchMode) valid() bool {
	switch m {
	case MatchModeAuto, MatchModeWordBoundary, MatchModeSubstring:
		return true
	}
	return false
}

// FailMode is what the guard does when it cannot decide.
type FailMode string

const (
	FailModeOpen   FailMode = "fail_open"
	FailModeClosed FailMode = "fail_closed"
)

func (f FailMode) valid() bool { return f == FailModeOpen || f == FailModeClosed }

// ExemptMode is how an API key is exempted from the guard.
type ExemptMode string

const (
	ExemptModeNone           ExemptMode = "none"
	ExemptModeFullBypass     ExemptMode = "full_bypass"
	ExemptModeShadowOnly     ExemptMode = "shadow_only"
	ExemptModeCategoryExempt ExemptMode = "category_exempt"
)

func (e ExemptMode) valid() bool {
	switch e {
	case ExemptModeNone, ExemptModeFullBypass, ExemptModeShadowOnly, ExemptModeCategoryExempt:
		return true
	}
	return false
}

// DetectorCode names a builtin Go recogniser.
type DetectorCode string

const (
	DetectorCodePhoneCN    DetectorCode = "phone_cn"
	DetectorCodeIDCardCN   DetectorCode = "id_card_cn"
	DetectorCodeBankCard   DetectorCode = "bank_card"
	DetectorCodeEmail      DetectorCode = "email"
	DetectorCodePrivateKey DetectorCode = "private_key"
	DetectorCodeCloudAKSK  DetectorCode = "cloud_ak_sk"
)

// valid reports whether the code names a recogniser the engine actually has.
// A builtin rule bound to an unknown code would be loaded by every instance and
// then silently match nothing.
func (d DetectorCode) valid() bool {
	switch d {
	case DetectorCodePhoneCN, DetectorCodeIDCardCN, DetectorCodeBankCard,
		DetectorCodeEmail, DetectorCodePrivateKey, DetectorCodeCloudAKSK:
		return true
	}
	return false
}

// RuleSource records where a rule came from.
type RuleSource string

const (
	RuleSourceManual  RuleSource = "manual"
	RuleSourceImport  RuleSource = "import"
	RuleSourceBuiltin RuleSource = "builtin"
)

func (s RuleSource) valid() bool {
	return s == RuleSourceManual || s == RuleSourceImport || s == RuleSourceBuiltin
}

// EventSource records which entry produced an audit event.
type EventSource string

const (
	EventSourceGateway       EventSource = "gateway"
	EventSourceModerationAPI EventSource = "moderation_api"
)

// SnapshotStatus is the lifecycle of a published rule snapshot.
type SnapshotStatus string

const (
	SnapshotStatusPublished  SnapshotStatus = "published"
	SnapshotStatusRolledBack SnapshotStatus = "rolled_back"
)

// Keys the guard reads from the upstream accounts.extra JSONB. They need no
// DDL: an absent key means the default.
const (
	// ExtraKeyGuardMaxDataLevel is an int in 1..7; absent means 1.
	ExtraKeyGuardMaxDataLevel = "guard_max_data_level"
	// ExtraKeyGuardIsInternal is a bool; absent means false.
	ExtraKeyGuardIsInternal = "guard_is_internal"
)

// Errors. The not-found and conflict cases wrap the shared GateX errors, so a
// caller may test either the guard error or the domain one.
var (
	ErrNotFound              = fmt.Errorf("guard: %w", domain.ErrNotFound)
	ErrDuplicateRule         = fmt.Errorf("guard: duplicate rule: %w", domain.ErrConflict)
	ErrDuplicateDetectorCode = fmt.Errorf("guard: duplicate builtin detector code: %w", domain.ErrConflict)
	ErrVersionConflict       = fmt.Errorf("guard: version conflict: %w", domain.ErrConflict)
	ErrBuiltinRuleProtected  = errors.New("guard: builtin rules cannot be deleted or imported")
	ErrInvalidInput          = errors.New("guard: invalid input")

	// Service-level errors. They are declared here so the HTTP layer can map
	// every guard failure from one table.
	ErrInvalidRegex            = errors.New("guard: invalid regular expression")
	ErrTooManyUnanchoredRegex  = errors.New("guard: too many enabled regex rules without an anchor prefix")
	ErrBatchTooLarge           = errors.New("guard: batch is too large")
	ErrAccountNotFound         = fmt.Errorf("guard: account: %w", domain.ErrNotFound)
	ErrAPIKeyNotFound          = fmt.Errorf("guard: api key: %w", domain.ErrNotFound)
	ErrAccountStoreUnavailable = errors.New("guard: the account store is not configured")
	ErrAccountUpdateFailed     = errors.New("guard: the account could not be updated")
)

// AccountCompliance is the guard's view of an upstream account: the two keys it
// owns in accounts.extra, plus the rest of that map so a write can preserve it.
type AccountCompliance struct {
	AccountID    int64
	MaxDataLevel int16
	IsInternal   bool
	// Configured reports whether either guard key is present in Extra.
	Configured bool
	// Extra is the account's whole extra map, copied by the caller before it
	// writes the two guard keys back.
	Extra map[string]any
}

// AccountStore reads and writes the guard keys of an upstream account. The
// adapter lives in the composition root: this package must not import
// internal/service.
type AccountStore interface {
	GetAccountCompliance(ctx context.Context, id int64) (AccountCompliance, error)
	// UpdateAccountExtra merges updates into accounts.extra at key level: keys
	// the map does not carry are left untouched.
	UpdateAccountExtra(ctx context.Context, id int64, updates map[string]any) error
}

// APIKeyLookup reports whether an API key exists. It returns (false, nil) only
// when the key is absent; a database failure must come back as an error.
type APIKeyLookup interface {
	Exists(ctx context.Context, apiKeyID int64) (bool, error)
}

// PolicyInput is the editable part of the policy. The version, the active
// snapshot and the audit columns are not here: they belong to the store.
type PolicyInput struct {
	Enabled                   bool
	FailMode                  FailMode
	SensitiveLevelThreshold   int16
	SensitiveDefaultAction    Action
	RecalculateLevelAfterMask bool
	HeaderLevelEnabled        bool
	HeaderLevelName           string
	PIIEnabled                bool
	AttachmentEnabled         bool
	Attachment                AttachmentConfig
	BlockHTTPStatus           int
	BlockMessage              string
	AuditSampleRate           int16
	AuditRetentionDays        int
}

// RuleInput is the editable part of a rule. Version is read by UpdateRule only.
type RuleInput struct {
	RuleType        RuleType
	Category        string
	Name            string
	Pattern         string
	DetectorCode    DetectorCode
	AnchorPrefix    string
	MatchMode       MatchMode
	Action          Action
	MaskStyle       MaskStyle
	MaskReplacement string
	DataLevel       int16
	Priority        int16
	Enabled         bool
	Remark          string
	Version         int64
}

// AttachmentConfig is the attachment recognition policy. It is the only source
// of the attachment action and level: attachments are not text rules and never
// appear in gatex_guard_rules.
type AttachmentConfig struct {
	MIMEPrefixes []string `json:"mime_prefixes"`
	Extensions   []string `json:"extensions"`
	Action       Action   `json:"action"`
	DataLevel    int16    `json:"data_level"`
}

// Policy is the single global policy row (id = 1).
type Policy struct {
	Enabled                   bool
	FailMode                  FailMode
	SensitiveLevelThreshold   int16
	SensitiveDefaultAction    Action
	RecalculateLevelAfterMask bool
	HeaderLevelEnabled        bool
	HeaderLevelName           string
	PIIEnabled                bool
	AttachmentEnabled         bool
	Attachment                AttachmentConfig
	BlockHTTPStatus           int
	BlockMessage              string
	AuditSampleRate           int16
	AuditRetentionDays        int
	// PolicyVersion is the optimistic lock. UpdatePolicy bumps it.
	PolicyVersion int64
	// ActiveSnapshotVersion is the published snapshot every instance aligns on.
	// It is written by PublishSnapshot only, never by UpdatePolicy, and 0 means
	// "nothing published yet". It carries no foreign key on purpose: snapshots
	// are append-only and the 0 sentinel has no row to point at.
	ActiveSnapshotVersion int64
	UpdatedAt             time.Time
	UpdatedBy             *int64
}

// Rule is one row of the rule store.
type Rule struct {
	ID              int64
	RuleType        RuleType
	Category        string
	Name            string
	Pattern         string
	DetectorCode    DetectorCode
	AnchorPrefix    string
	MatchMode       MatchMode
	Action          Action
	MaskStyle       MaskStyle
	MaskReplacement string
	DataLevel       int16
	// Priority: a lower number wins when two rules disagree.
	Priority int16
	Enabled  bool
	Source   RuleSource
	Remark   string
	// Version is the optimistic lock. UpdateRule bumps it.
	Version   int64
	CreatedAt time.Time
	UpdatedAt time.Time
	CreatedBy *int64
	UpdatedBy *int64
}

// KeyPolicy is the per-API-key default level and exemption.
type KeyPolicy struct {
	APIKeyID         int64
	DefaultDataLevel int16
	ExemptMode       ExemptMode
	ExemptCategories []string
	Remark           string
	UpdatedAt        time.Time
	UpdatedBy        *int64
}

// SnapshotRecord is one published rule snapshot.
type SnapshotRecord struct {
	Version   int64
	RuleCount int
	Checksum  string
	// Payload is the rule set as published, so a version can be restored.
	Payload     json.RawMessage
	Status      SnapshotStatus
	Note        string
	PublishedAt time.Time
	PublishedBy *int64
	// RolledBackAt and RolledBackBy are set when this version is rolled back.
	RolledBackAt *time.Time
	RolledBackBy *int64
}

// AuditHit is one hit inside an audit event. Preview is already masked.
type AuditHit struct {
	RuleID    int64     `json:"rule_id"`
	RuleType  RuleType  `json:"rule_type"`
	Category  string    `json:"category"`
	Action    Action    `json:"action"`
	MaskStyle MaskStyle `json:"mask_style"`
	DataLevel int16     `json:"data_level"`
	Offset    int       `json:"offset"`
	Length    int       `json:"length"`
	Preview   string    `json:"preview"`
}

// AuditEvent is one bypass audit row.
type AuditEvent struct {
	ID               int64
	RequestID        string
	Source           EventSource
	APIKeyID         *int64
	UserID           *int64
	GroupID          *int64
	Protocol         string
	Endpoint         string
	Model            string
	FinalAction      Action
	DataLevel        int16
	SensitiveContent bool
	// HitCount is the true number of hits; Hits is capped, so the two may differ.
	HitCount        int
	Hits            []AuditHit
	InputExcerpt    string
	LatencyUS       int
	SnapshotVersion int64
	CreatedAt       time.Time
}

// BatchResult counts what BatchUpsertRules did.
type BatchResult struct {
	Inserted int
	Updated  int
}

// Page is a LIMIT / OFFSET window. A zero Limit means DefaultPageSize.
type Page struct {
	Limit  int
	Offset int
}

const (
	// DefaultPageSize applies when Page.Limit is zero.
	DefaultPageSize = 50
	// MaxPageSize caps Page.Limit.
	MaxPageSize = 500
)

func (p Page) norm() (limit, offset int) {
	limit, offset = p.Limit, p.Offset
	if limit <= 0 {
		limit = DefaultPageSize
	}
	if limit > MaxPageSize {
		limit = MaxPageSize
	}
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}

// RuleFilter selects rules for the admin console. A nil field does not filter.
type RuleFilter struct {
	RuleType  *RuleType
	Category  string
	Action    *Action
	DataLevel *int16
	Enabled   *bool
	// Keyword matches the name or the pattern, case-insensitively.
	Keyword string
}

// EventFilter selects audit events. A nil field does not filter.
type EventFilter struct {
	RequestID   string
	FinalAction *Action
	DataLevel   *int16
	APIKeyID    *int64
	UserID      *int64
	GroupID     *int64
	From        *time.Time
	To          *time.Time
}

// NormalizePattern is the canonical form a pattern is stored in. keyword and
// whitelist entries are trimmed and lower-cased, so the engine must lower-case
// the text before matching them; regex patterns are only trimmed, because a
// regular expression is case-sensitive by design.
func NormalizePattern(t RuleType, pattern string) string {
	p := strings.TrimSpace(pattern)
	if t == RuleTypeKeyword || t == RuleTypeWhitelist {
		return strings.ToLower(p)
	}
	return p
}
