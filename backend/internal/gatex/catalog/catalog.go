// Package catalog is the GateX model catalog (docs/gatex/models-catalog-design.md
// §2): public model codes, their versioned content (display fields, prices) and
// the upstream accounts that serve them.
//
// Slice S1 keeps everything local: drafts, versions and sources are edited, a
// model can be delisted and relisted as a status, and nothing is written
// upstream. Publication (S2) freezes a version and projects the published set
// onto the public group and channel; member grants (S3) use Model.Access.
//
// A version is edited in place until it is frozen; a write that needs a draft
// while the draft is frozen or absent first copies the newest version (copy on
// write), so a published snapshot never changes. Every write names the
// model's row_version it was based on and fails with ErrStale when another
// write came first.
package catalog

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Model statuses.
const (
	StatusDraft     = "draft"
	StatusPublished = "published"
	StatusDelisted  = "delisted"
)

// Access says who may use a published model (decision 2: everybody by default;
// granted = only the members it is granted to, slice S3).
const (
	AccessAll     = "all"
	AccessGranted = "granted"
)

// Billing modes (upstream service.BillingMode values).
const (
	BillingToken      = "token"
	BillingPerRequest = "per_request"
	BillingImage      = "image"
)

// Model types.
var ModelTypes = []string{"chat", "embedding", "rerank", "image", "audio", "video"}

// Source health, derived from the upstream account at read time.
const (
	HealthHealthy       = "healthy"
	HealthUnschedulable = "unschedulable"
	HealthError         = "error"
	HealthDisabled      = "disabled"
	HealthMissing       = "missing"
)

// Limits.
const (
	MaxCodeLen        = 128
	MaxDisplayNameLen = 100
	MaxVendorLen      = 64
	MaxDescriptionLen = 2000
	MaxUpstreamLen    = 200
	MaxContextWindow  = 100_000_000
	MaxSources        = 50
	// MaxTokenPrice is USD per token (1000 USD per million tokens).
	MaxTokenPrice = 0.001
	// MaxRequestPrice is USD per request.
	MaxRequestPrice = 1000
)

var (
	// ErrModelNotFound: no live model with this id.
	ErrModelNotFound = errors.New("gatex catalog: model not found")
	// ErrStale: the row_version the write was based on is not the current one.
	ErrStale = errors.New("gatex catalog: the model was changed in the meantime")
	// ErrCodeTaken: another live model has this code.
	ErrCodeTaken = errors.New("gatex catalog: model code already in use")
	// ErrCodeLocked: code and platform are fixed once the model was published.
	ErrCodeLocked = errors.New("gatex catalog: code and platform are fixed after publication")
	// ErrInvalidInput: a field is invalid (see InputError for which).
	ErrInvalidInput = errors.New("gatex catalog: invalid input")
	// ErrSourceExists: the draft already has a source on this account.
	ErrSourceExists = errors.New("gatex catalog: the account is already a source")
	// ErrSourceNotFound: the draft has no source on this account.
	ErrSourceNotFound = errors.New("gatex catalog: source not found")
	// ErrTooManySources: more than MaxSources sources on one version.
	ErrTooManySources = errors.New("gatex catalog: too many sources")
	// ErrAccountNotFound: a source names an account that does not exist.
	ErrAccountNotFound = errors.New("gatex catalog: account not found")
	// ErrAccountUnsupported: only API key accounts (not shadows) can be sources.
	ErrAccountUnsupported = errors.New("gatex catalog: only API key accounts can be sources")
	// ErrPlatformMismatch: a source account is on another platform than the model.
	ErrPlatformMismatch = errors.New("gatex catalog: the account's platform differs from the model's")
	// ErrNotDeletable: only a model that was never published can be deleted.
	ErrNotDeletable = errors.New("gatex catalog: only a never-published draft can be deleted")
	// ErrInvalidTransition: the status change is not allowed from the current status.
	ErrInvalidTransition = errors.New("gatex catalog: invalid status change")
)

// InputError names the invalid field; it wraps ErrInvalidInput.
type InputError struct {
	Field  string
	Reason string
}

func (e *InputError) Error() string {
	return fmt.Sprintf("gatex catalog: invalid %s: %s", e.Field, e.Reason)
}

func (e *InputError) Unwrap() error { return ErrInvalidInput }

func invalid(field, reason string) error { return &InputError{Field: field, Reason: reason} }

// Prices of one version. Keys and units are those of upstream's channel model
// pricing (service/channel.go:90-113, model_pricing_resolver.go: InputPrice ->
// InputPricePerToken): token prices in USD per token, PerRequestPrice in USD per
// request. Nil = not set.
type Prices struct {
	InputPrice      *float64 `json:"input_price,omitempty"`
	OutputPrice     *float64 `json:"output_price,omitempty"`
	CacheWritePrice *float64 `json:"cache_write_price,omitempty"`
	CacheReadPrice  *float64 `json:"cache_read_price,omitempty"`
	PerRequestPrice *float64 `json:"per_request_price,omitempty"`
}

// Model is one catalog entry.
type Model struct {
	ID                 int64
	Code               string
	Platform           string
	Status             string
	Access             string
	DraftVersionID     *int64
	PublishedVersionID *int64
	LastPublishError   string
	RowVersion         int64
	CreatedAt          time.Time
	UpdatedAt          time.Time
}

// Version is one snapshot of a model's content.
type Version struct {
	ID            int64
	ModelID       int64
	No            int
	DisplayName   string
	Vendor        string
	ModelType     string
	ContextWindow int
	Description   string
	BillingMode   string
	Prices        Prices
	FrozenAt      *time.Time
	CreatedAt     time.Time
	UpdatedAt     time.Time
	Sources       []Source
}

// Source is one upstream account serving a version.
type Source struct {
	AccountID     int64
	UpstreamModel string
	Enabled       bool
	CreatedAt     time.Time
	// Read-time view of the account (zero when it no longer exists).
	AccountName     string
	AccountPlatform string
	AccountStatus   string
	Health          string
}

// Detail is a model with its draft and published versions (nil when absent;
// the same pointer when the draft is the published version).
type Detail struct {
	Model
	Draft     *Version
	Published *Version
}

// ListItem is one row of the catalog list. Version (with its sources) is the
// published version when there is one, else the draft; PendingDraft says a
// draft differs from it.
type ListItem struct {
	Model
	Version      *Version
	PendingDraft bool
}

// ListFilter narrows List. Empty fields do not filter.
type ListFilter struct {
	Search   string
	Platform string
	Status   string
}

// Page is a LIMIT / OFFSET window.
type Page struct {
	Limit, Offset int
}

// VersionInput is the editable content of a draft.
type VersionInput struct {
	DisplayName   string
	Vendor        string
	ModelType     string
	ContextWindow int
	Description   string
	BillingMode   string
	Prices        Prices
}

// SourceInput names an account and the model it is asked for upstream.
type SourceInput struct {
	AccountID     int64
	UpstreamModel string
	Enabled       bool
}

// CreateInput creates a draft model.
type CreateInput struct {
	Code     string
	Platform string
	Access   string
	Version  VersionInput
	Sources  []SourceInput
}

// UpdateInput replaces the draft. Sources nil keeps the draft's sources.
type UpdateInput struct {
	RowVersion int64
	Code       string
	Platform   string
	Access     string
	Version    VersionInput
	Sources    *[]SourceInput
}

// Candidate is an API key account that can serve catalog models: its model
// mapping keys (Name) and what each is sent upstream as (Upstream).
type Candidate struct {
	AccountID   int64
	Name        string
	Platform    string
	Status      string
	Schedulable bool
	Health      string
	Models      []CandidateModel
}

// CandidateModel is one concrete key of an account's model mapping.
type CandidateModel struct {
	Name     string
	Upstream string
}

var (
	codeRe     = regexp.MustCompile(`^[a-z0-9][a-z0-9._:/-]{0,127}$`)
	platformRe = regexp.MustCompile(`^[a-z][a-z0-9_]{1,31}$`)
)

// NormalizeCode lower-cases and trims a model code.
func NormalizeCode(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func validCode(code string) error {
	if !codeRe.MatchString(code) {
		return invalid("code", "lower-case letters, digits and . _ : / - only, at most 128 characters")
	}
	return nil
}

func validPlatform(p string) error {
	if !platformRe.MatchString(p) || p == "composite" {
		return invalid("platform", "unknown platform")
	}
	return nil
}

func validAccess(a string) error {
	if a != AccessAll && a != AccessGranted {
		return invalid("access", "must be all or granted")
	}
	return nil
}

func validStatus(s string) bool {
	return s == StatusDraft || s == StatusPublished || s == StatusDelisted
}

// normalize trims the text fields and fills the defaults (model type chat,
// billing mode token).
func (v *VersionInput) normalize() {
	v.DisplayName = strings.TrimSpace(v.DisplayName)
	v.Vendor = strings.TrimSpace(v.Vendor)
	v.Description = strings.TrimSpace(v.Description)
	if v.ModelType == "" {
		v.ModelType = ModelTypes[0]
	}
	if v.BillingMode == "" {
		v.BillingMode = BillingToken
	}
}

func (v *VersionInput) validate() error {
	switch {
	case utf8.RuneCountInString(v.DisplayName) > MaxDisplayNameLen || hasControl(v.DisplayName):
		return invalid("display_name", "at most 100 characters")
	case utf8.RuneCountInString(v.Vendor) > MaxVendorLen || hasControl(v.Vendor):
		return invalid("vendor", "at most 64 characters")
	case utf8.RuneCountInString(v.Description) > MaxDescriptionLen || !utf8.ValidString(v.Description) || strings.ContainsRune(v.Description, 0):
		return invalid("description", "at most 2000 characters")
	case v.ContextWindow < 0 || v.ContextWindow > MaxContextWindow:
		return invalid("context_window", "out of range")
	}
	if !contains(ModelTypes, v.ModelType) {
		return invalid("model_type", "unknown model type")
	}
	return validPrices(v.BillingMode, v.Prices)
}

// validPrices checks the prices against the billing mode: token mode takes the
// four token prices, per_request and image take the per-request price only.
// Drafts may leave prices unset; completeness is checked at publication.
func validPrices(mode string, p Prices) error {
	token := map[string]*float64{"input_price": p.InputPrice, "output_price": p.OutputPrice,
		"cache_write_price": p.CacheWritePrice, "cache_read_price": p.CacheReadPrice}
	switch mode {
	case BillingToken:
		if p.PerRequestPrice != nil {
			return invalid("prices.per_request_price", "not used in token billing")
		}
		for k, v := range token {
			if err := validPrice("prices."+k, v, MaxTokenPrice); err != nil {
				return err
			}
		}
	case BillingPerRequest, BillingImage:
		for k, v := range token {
			if v != nil {
				return invalid("prices."+k, "not used in per-request billing")
			}
		}
		return validPrice("prices.per_request_price", p.PerRequestPrice, MaxRequestPrice)
	default:
		return invalid("billing_mode", "must be token, per_request or image")
	}
	return nil
}

func validPrice(field string, v *float64, max float64) error {
	if v == nil {
		return nil
	}
	if math.IsNaN(*v) || math.IsInf(*v, 0) || *v < 0 || *v > max {
		return invalid(field, "out of range")
	}
	return nil
}

// normalizeSources trims and checks the source list: unique accounts, a
// non-empty upstream model, at most MaxSources.
func normalizeSources(in []SourceInput) ([]SourceInput, error) {
	if len(in) > MaxSources {
		return nil, ErrTooManySources
	}
	out := make([]SourceInput, 0, len(in))
	seen := make(map[int64]bool, len(in))
	for _, s := range in {
		s.UpstreamModel = strings.TrimSpace(s.UpstreamModel)
		if err := validSource(s); err != nil {
			return nil, err
		}
		if seen[s.AccountID] {
			return nil, ErrSourceExists
		}
		seen[s.AccountID] = true
		out = append(out, s)
	}
	return out, nil
}

func validSource(s SourceInput) error {
	if s.AccountID <= 0 {
		return invalid("sources.account_id", "required")
	}
	if s.UpstreamModel == "" || utf8.RuneCountInString(s.UpstreamModel) > MaxUpstreamLen || hasControl(s.UpstreamModel) || strings.ContainsAny(s.UpstreamModel, " \t") {
		return invalid("sources.upstream_model", "required, at most 200 characters, no spaces")
	}
	return nil
}

func hasControl(s string) bool {
	if !utf8.ValidString(s) {
		return true
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
