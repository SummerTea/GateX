// Package providers onboards model providers (docs/gatex/models-catalog-design.md
// §3, slice S4): upstream API key accounts created and edited from a vendor's
// point of view, in two kinds.
//
//   - A private deployment (self_hosted) serves one model: one account, one
//     model_mapping entry {public code -> upstream model id}.
//   - A vendor credential (vendor) serves many models: one account, one entry per
//     model. Concurrency, 429s and error states are per credential, so the models
//     share the account rather than each getting their own.
//
// Accounts are created through upstream's admin service with no group: a new
// account serves nobody until catalog publication (S2) adds it to the public
// group. What upstream has no field for (kind, vendor, per-model type and
// context window, metrics address) lives in gatex_providers. An account without
// a row is external: listed, its scheduling fields editable, its credentials
// read-only; an external API key account can be claimed as a vendor.
//
// The model_mapping keys GateX manages are exactly the codes in the row's models;
// an edit replaces those and keeps every other key (publication may add its own).
package providers

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Wei-Shaw/sub2api/internal/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/catalog"
)

// Kinds.
const (
	KindSelfHosted = "self_hosted"
	KindVendor     = "vendor"
	// KindExternal is an account without a gatex_providers row.
	KindExternal = "external"
)

// Account modes of upstream's native CN platforms (credentials.account_mode).
const (
	ModePayG   = domain.AccountModePayG
	ModeCoding = domain.AccountModeCoding
)

// Limits.
const (
	MaxNameLen       = 100
	MaxVendorNameLen = 64
	MaxURLLen        = 500
	MaxAPIKeyLen     = 2000
	MaxModels        = 100
	MaxConcurrency   = 10000
	MaxLoadFactor    = 10000
	MaxPriority      = 10000
)

// SelfHostedPlatforms are the protocols a private deployment can speak.
var SelfHostedPlatforms = []string{domain.PlatformOpenAI, domain.PlatformAnthropic, domain.PlatformGemini}

// VendorPlatforms are the platforms a vendor credential can be on: the three
// generic protocols plus upstream's native CN platforms.
var VendorPlatforms = []string{domain.PlatformOpenAI, domain.PlatformAnthropic, domain.PlatformGemini,
	domain.PlatformKimi, domain.PlatformZhipu, domain.PlatformDeepseek, domain.PlatformMiniMax}

var (
	// ErrNotFound: no account with this id.
	ErrNotFound = errors.New("gatex providers: account not found")
	// ErrInvalidInput: a field is invalid (see InputError for which).
	ErrInvalidInput = errors.New("gatex providers: invalid input")
	// ErrExternalReadOnly: an external account's credentials and models are
	// upstream's; only its scheduling fields can be changed here.
	ErrExternalReadOnly = errors.New("gatex providers: an external account's credentials are read-only")
	// ErrAlreadyManaged: the account is already onboarded (claim).
	ErrAlreadyManaged = errors.New("gatex providers: the account is already a provider")
	// ErrNotClaimable: only an API key account (not a shadow) can be claimed.
	ErrNotClaimable = errors.New("gatex providers: only API key accounts can be claimed")
	// ErrCreateIncomplete: upstream created the account but its provider row
	// could not be stored and the account could not be removed again.
	ErrCreateIncomplete = errors.New("gatex providers: the account was created but not recorded")
)

// InputError names the invalid field; it wraps ErrInvalidInput.
type InputError struct {
	Field  string
	Reason string
}

func (e *InputError) Error() string {
	return fmt.Sprintf("gatex providers: invalid %s: %s", e.Field, e.Reason)
}

func (e *InputError) Unwrap() error { return ErrInvalidInput }

func invalid(field, reason string) error { return &InputError{Field: field, Reason: reason} }

// ModelMeta is GateX's metadata of one model_mapping key.
type ModelMeta struct {
	Code          string `json:"code"`
	ModelType     string `json:"model_type"`
	ContextWindow int    `json:"context_window"`
}

// Row is a gatex_providers row.
type Row struct {
	AccountID  int64
	Kind       string
	Vendor     string
	VendorName string
	Models     []ModelMeta
	MetricsURL string
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

// Model is one model of a provider as shown: the mapping key, what it is sent
// upstream as, and GateX's metadata (empty for an external account).
type Model struct {
	Code          string
	Upstream      string
	ModelType     string
	ContextWindow int
}

// ModelInput is one model of a create or edit.
type ModelInput struct {
	Code          string
	Upstream      string
	ModelType     string
	ContextWindow int
}

// Schedule are the scheduling fields; nil = unchanged (edit) or the default (create).
type Schedule struct {
	Priority    *int
	Concurrency *int
	// LoadFactor 0 clears it.
	LoadFactor *int
}

// CreateInput onboards an account.
type CreateInput struct {
	Kind        string
	Name        string
	Platform    string
	AccountMode string
	Vendor      string
	VendorName  string
	BaseURL     string
	APIKey      string
	MetricsURL  string
	Models      []ModelInput
	Schedule    Schedule
	// CreateDrafts also creates one catalog draft per model code, with the new
	// account as its source.
	CreateDrafts bool
}

// UpdateInput edits an onboarded account. APIKey empty keeps the stored key.
// For an external account only Schedule may be set (Credentials false).
type UpdateInput struct {
	// Credentials says the body carries the credential and model fields below
	// (false: a scheduling-only edit).
	Credentials bool
	Name        string
	AccountMode string
	Vendor      string
	VendorName  string
	BaseURL     string
	APIKey      string
	MetricsURL  string
	Models      []ModelInput
	Schedule    Schedule
}

// ClaimInput turns an external API key account into a vendor.
type ClaimInput struct {
	Vendor     string
	VendorName string
}

// DraftResult is the outcome of one catalog draft (CreateDrafts).
type DraftResult struct {
	Code    string
	ModelID int64
	Err     error
}

// codeRe mirrors the catalog's code rule (catalog.go codeRe): a mapping key
// GateX writes is a catalog code candidate.
var codeRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._/-]{0,127}$`)

var vendorRe = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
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

func validName(s string) error {
	if s == "" {
		return invalid("name", "required")
	}
	if utf8.RuneCountInString(s) > MaxNameLen || hasControl(s) {
		return invalid("name", "at most 100 characters")
	}
	return nil
}

// validURL accepts an absolute http(s) URL without spaces or credentials.
func validURL(field, s string, required bool) error {
	if s == "" {
		if required {
			return invalid(field, "required")
		}
		return nil
	}
	if len(s) > MaxURLLen || hasControl(s) || strings.ContainsAny(s, " \t") {
		return invalid(field, "an http(s) URL of at most 500 characters")
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return invalid(field, "an http(s) URL")
	}
	return nil
}

func validAPIKey(s string, required bool) error {
	if s == "" {
		if required {
			return invalid("api_key", "required")
		}
		return nil
	}
	if len(s) > MaxAPIKeyLen || hasControl(s) || strings.ContainsAny(s, " \t") {
		return invalid("api_key", "no spaces, at most 2000 characters")
	}
	return nil
}

func validVendor(kind, vendor, name string) error {
	if kind == KindSelfHosted {
		if vendor != "" || name != "" {
			return invalid("vendor", "a private deployment has no vendor")
		}
		return nil
	}
	if !vendorRe.MatchString(vendor) {
		return invalid("vendor", "required: lower-case letters, digits and - only")
	}
	if utf8.RuneCountInString(name) > MaxVendorNameLen || hasControl(name) {
		return invalid("vendor_name", "at most 64 characters")
	}
	return nil
}

// validMode checks the account mode against the platform: the native CN
// platforms take payg (default) or coding; DeepSeek has pay-as-you-go only.
func validMode(platform, mode string) (string, error) {
	if !domain.IsCNProviderPlatform(platform) {
		if mode != "" {
			return "", invalid("account_mode", "only for kimi, zhipu, deepseek and minimax")
		}
		return "", nil
	}
	switch mode {
	case "":
		return ModePayG, nil
	case ModePayG:
		return mode, nil
	case ModeCoding:
		if platform == domain.PlatformDeepseek {
			return "", invalid("account_mode", "deepseek has pay-as-you-go only")
		}
		return mode, nil
	}
	return "", invalid("account_mode", "payg or coding")
}

func validSchedule(s Schedule) error {
	switch {
	case s.Priority != nil && (*s.Priority < 0 || *s.Priority > MaxPriority):
		return invalid("priority", "0 to 10000")
	case s.Concurrency != nil && (*s.Concurrency < 1 || *s.Concurrency > MaxConcurrency):
		return invalid("concurrency", "1 to 10000")
	case s.LoadFactor != nil && (*s.LoadFactor < 0 || *s.LoadFactor > MaxLoadFactor):
		return invalid("load_factor", "0 (none) to 10000")
	}
	return nil
}

// normalizeModels trims, lower-cases the codes and checks the list: at least
// one model (exactly one for a private deployment), unique codes, valid fields.
func normalizeModels(kind, platform string, in []ModelInput) ([]ModelInput, error) {
	if len(in) == 0 {
		return nil, invalid("models", "at least one model")
	}
	if kind == KindSelfHosted && len(in) != 1 {
		return nil, invalid("models", "a private deployment serves exactly one model")
	}
	if len(in) > MaxModels {
		return nil, invalid("models", "at most 100 models")
	}
	out := make([]ModelInput, 0, len(in))
	seen := make(map[string]bool, len(in))
	for i, m := range in {
		m.Code = catalog.NormalizeCode(m.Code)
		m.Upstream = strings.TrimSpace(m.Upstream)
		m.ModelType = strings.TrimSpace(m.ModelType)
		field := fmt.Sprintf("models.%d", i)
		if m.ModelType == "" {
			m.ModelType = catalog.ModelTypes[0]
		}
		switch {
		case !codeRe.MatchString(m.Code):
			return nil, invalid(field+".code", "lower-case letters, digits and . _ / - only, at most 128 characters")
		case platform == domain.PlatformGemini && strings.Contains(m.Code, "/"):
			return nil, invalid(field+".code", "no / on gemini")
		case m.Upstream == "" || utf8.RuneCountInString(m.Upstream) > catalog.MaxUpstreamLen || hasControl(m.Upstream) || strings.ContainsAny(m.Upstream, " \t*"):
			return nil, invalid(field+".upstream", "required, at most 200 characters, no spaces or *")
		case !contains(catalog.ModelTypes, m.ModelType):
			return nil, invalid(field+".model_type", "unknown model type")
		case m.ContextWindow < 0 || m.ContextWindow > catalog.MaxContextWindow:
			return nil, invalid(field+".context_window", "out of range")
		case seen[m.Code]:
			return nil, invalid(field+".code", "used twice")
		}
		seen[m.Code] = true
		out = append(out, m)
	}
	return out, nil
}

// normalizeCreate trims and checks a create; it returns the account mode to store.
func (in *CreateInput) normalize() (string, error) {
	in.Kind = strings.TrimSpace(in.Kind)
	in.Name = strings.TrimSpace(in.Name)
	in.Platform = strings.TrimSpace(in.Platform)
	in.Vendor = strings.TrimSpace(in.Vendor)
	in.VendorName = strings.TrimSpace(in.VendorName)
	in.BaseURL = strings.TrimSpace(in.BaseURL)
	in.APIKey = strings.TrimSpace(in.APIKey)
	in.MetricsURL = strings.TrimSpace(in.MetricsURL)
	switch in.Kind {
	case KindSelfHosted:
		if !contains(SelfHostedPlatforms, in.Platform) {
			return "", invalid("platform", "openai, anthropic or gemini")
		}
	case KindVendor:
		if !contains(VendorPlatforms, in.Platform) {
			return "", invalid("platform", "unsupported platform")
		}
	default:
		return "", invalid("kind", "self_hosted or vendor")
	}
	mode, err := validMode(in.Platform, strings.TrimSpace(in.AccountMode))
	if err != nil {
		return "", err
	}
	if err := firstErr(validName(in.Name), validVendor(in.Kind, in.Vendor, in.VendorName), validURL("base_url", in.BaseURL, true),
		validAPIKey(in.APIKey, true), validURL("metrics_url", in.MetricsURL, false), validSchedule(in.Schedule)); err != nil {
		return "", err
	}
	models, err := normalizeModels(in.Kind, in.Platform, in.Models)
	if err != nil {
		return "", err
	}
	in.Models = models
	return mode, nil
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

/* ---------------- credentials and mapping ---------------- */

// mappingOf reads credentials.model_mapping as strings (non-string values are
// dropped).
func mappingOf(creds map[string]any) map[string]string {
	raw, _ := creds["model_mapping"].(map[string]any)
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		if s, ok := v.(string); ok {
			out[k] = s
		}
	}
	return out
}

// mergeMapping replaces the keys GateX manages: the previously managed codes
// are removed, the new models are written, every other key is kept.
func mergeMapping(current map[string]any, previous []ModelMeta, models []ModelInput) map[string]any {
	out := make(map[string]any, len(current)+len(models))
	for k, v := range current {
		out[k] = v
	}
	for _, m := range previous {
		delete(out, m.Code)
	}
	for _, m := range models {
		out[m.Code] = m.Upstream
	}
	return out
}

func metasOf(models []ModelInput) []ModelMeta {
	out := make([]ModelMeta, 0, len(models))
	for _, m := range models {
		out = append(out, ModelMeta{Code: m.Code, ModelType: m.ModelType, ContextWindow: m.ContextWindow})
	}
	return out
}

// modelsOf is what a provider serves: for an onboarded account its managed
// codes (with their current upstream model; "" when the key was removed
// upstream), for an external one the concrete keys of its mapping.
func modelsOf(row *Row, creds map[string]any) []Model {
	mapping := mappingOf(creds)
	if row != nil && row.Kind != KindExternal {
		out := make([]Model, 0, len(row.Models))
		for _, m := range row.Models {
			out = append(out, Model{Code: m.Code, Upstream: mapping[m.Code], ModelType: m.ModelType, ContextWindow: m.ContextWindow})
		}
		return out
	}
	out := make([]Model, 0, len(mapping))
	for k, v := range mapping {
		if strings.TrimSpace(k) == "" || strings.Contains(k, "*") {
			continue
		}
		up := strings.TrimSpace(v)
		if up == "" || strings.Contains(up, "*") {
			up = k
		}
		out = append(out, Model{Code: k, Upstream: up})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out
}

// claimMetas derives the managed models of a claimed account from its mapping:
// the concrete keys that are valid codes (others stay unmanaged).
func claimMetas(platform string, creds map[string]any) []ModelMeta {
	var out []ModelMeta
	for _, m := range modelsOf(nil, creds) {
		if !codeRe.MatchString(m.Code) || (platform == domain.PlatformGemini && strings.Contains(m.Code, "/")) {
			continue
		}
		out = append(out, ModelMeta{Code: m.Code, ModelType: catalog.ModelTypes[0]})
	}
	if out == nil {
		out = []ModelMeta{}
	}
	return out
}

// isOfficialOpenAI reports whether a base URL is OpenAI's own API host.
func isOfficialOpenAI(baseURL string) bool {
	u, err := url.Parse(strings.TrimSpace(baseURL))
	return err == nil && strings.EqualFold(u.Hostname(), "api.openai.com")
}

// OpenAI API key extras (upstream service/account.go, openai_ws_protocol_resolver.go).
const (
	extraResponsesMode = "openai_responses_mode"
	extraWSv2          = "openai_apikey_responses_websockets_v2_enabled"
	modeChatOnly       = "force_chat_completions"
)

// openAIExtra sets the Responses handling of an OpenAI API key account: OpenAI's
// own API speaks Responses and its WebSocket mode (S0: required for WS through
// the public group); any other OpenAI-compatible server (vLLM, SGLang, Qwen,
// Doubao, ...) gets Chat Completions, which they all serve. Upstream probes this
// only when an account is created through its own handler.
func openAIExtra(extra map[string]any, baseURL string) map[string]any {
	out := make(map[string]any, len(extra)+2)
	for k, v := range extra {
		out[k] = v
	}
	if isOfficialOpenAI(baseURL) {
		delete(out, extraResponsesMode)
		out[extraWSv2] = true
	} else {
		out[extraResponsesMode] = modeChatOnly
		delete(out, extraWSv2)
	}
	return out
}
