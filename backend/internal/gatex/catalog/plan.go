package catalog

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// The pure half of publication (slice S2): what the upstream public gateway
// should look like for a set of published models, and how one account's
// model_mapping gets there. No I/O here; reconcile.go applies it.

// NoModelsSentinel is the group allowlist entry used while nothing is
// published. Upstream refuses an enabled allowlist with no entries and treats a
// disabled one as "everything", so the closed state needs an entry that no
// catalog code can equal (':' is not allowed in codes, validCode).
const NoModelsSentinel = "gatex:none"

// OpenAIWSExtraKey is the account extra flag an OpenAI API key account needs to
// serve Responses over WebSocket (S0 finding; openai_ws_protocol_resolver.go).
const OpenAIWSExtraKey = "openai_apikey_responses_websockets_v2_enabled"

// ErrSourceNeedsMapping: the account has no model_mapping, so it serves every
// model under its own name; a catalog code that differs from the upstream
// model would need an entry, and any entry turns the mapping into an allowlist
// that cuts the account's other traffic. Configure the account's mapping (or
// publish under the upstream name) instead.
var ErrSourceNeedsMapping = errors.New("gatex catalog: the account has no model mapping; an alias needs one")

// TargetModel is one model as it should be served.
type TargetModel struct {
	ModelID     int64
	Code        string
	Platform    string
	Access      string
	BillingMode string
	Prices      Prices
	// Sources are the enabled sources, by account.
	Sources []TargetSource
}

// TargetSource is one enabled source of a target model.
type TargetSource struct {
	AccountID int64
	Upstream  string
}

// Target is the whole desired state: every model that is (or is about to be)
// published, sorted by code.
type Target struct {
	Models []TargetModel
}

// Allowlist is the group allowlist of the target: the published codes open to
// everybody. A model restricted to granted members stays out of it, so the
// group allowlist (the fallback when the member-grant hook of slice S3 is not
// in place) fails closed; its routes, pricing and mappings are written all the
// same. Empty -> the sentinel.
func (t Target) Allowlist() []string {
	var out []string
	for _, m := range t.Models {
		if m.Access == AccessAll {
			out = append(out, m.Code)
		}
	}
	if len(out) == 0 {
		return []string{NoModelsSentinel}
	}
	sort.Strings(out)
	return out
}

// Codes is every target code, sorted.
func (t Target) Codes() []string {
	out := make([]string, 0, len(t.Models))
	for _, m := range t.Models {
		out = append(out, m.Code)
	}
	sort.Strings(out)
	return out
}

// AccountWants is, per source account, the code -> upstream model entries the
// target needs on it.
func (t Target) AccountWants() map[int64]map[string]string {
	out := map[int64]map[string]string{}
	for _, m := range t.Models {
		for _, s := range m.Sources {
			if out[s.AccountID] == nil {
				out[s.AccountID] = map[string]string{}
			}
			out[s.AccountID][m.Code] = s.Upstream
		}
	}
	return out
}

// Pricing is the channel model pricing of the target: one entry per model, on
// the model's platform (a composite group's channel prices per concrete
// platform, channel_service.go lookupPricingAcrossPlatforms).
func (t Target) Pricing() []service.ChannelModelPricing {
	out := make([]service.ChannelModelPricing, 0, len(t.Models))
	for _, m := range t.Models {
		out = append(out, service.ChannelModelPricing{
			Platform:        m.Platform,
			Models:          []string{m.Code},
			BillingMode:     service.BillingMode(m.BillingMode),
			InputPrice:      m.Prices.InputPrice,
			OutputPrice:     m.Prices.OutputPrice,
			CacheWritePrice: m.Prices.CacheWritePrice,
			CacheReadPrice:  m.Prices.CacheReadPrice,
			PerRequestPrice: m.Prices.PerRequestPrice,
		})
	}
	return out
}

// Summary is what the last successful reconciliation wrote upstream
// (gatex_public_gateway.applied_summary). It is the record of which upstream
// entries GateX owns, and the reference for drift.
type Summary struct {
	GroupID   int64                     `json:"group_id"`
	ChannelID int64                     `json:"channel_id"`
	Allowlist []string                  `json:"allowlist"`
	Routes    map[string]string         `json:"routes"`   // code -> target platform
	Pricing   map[string]PricingSummary `json:"pricing"`  // code -> pricing
	Accounts  map[string]AccountSummary `json:"accounts"` // account id -> what GateX keeps on it
}

// PricingSummary is one model's channel pricing as applied.
type PricingSummary struct {
	Platform    string `json:"platform"`
	BillingMode string `json:"billing_mode"`
	Prices      Prices `json:"prices"`
}

// AccountSummary is GateX's part of one account.
type AccountSummary struct {
	// Mapping: the model_mapping entries the target needs and GateX wrote (or
	// found already equal).
	Mapping map[string]string `json:"mapping,omitempty"`
	// Prior: the value an entry had before GateX first wrote it (null = absent).
	// Removing the entry restores it.
	Prior map[string]*string `json:"prior,omitempty"`
	// Implicit: codes the account serves without an entry (its mapping is
	// empty, so it passes every model through under its own name).
	Implicit []string `json:"implicit,omitempty"`
	// WS: the OpenAI Responses WebSocket flag is on (GateX turned it on or found
	// it on). Left on after the account stops being a source.
	WS bool `json:"ws,omitempty"`
}

func accountKey(id int64) string { return strconv.FormatInt(id, 10) }

// mappingOf reads credentials.model_mapping as strings (non-strings dropped).
func mappingOf(creds map[string]any) map[string]string {
	out := map[string]string{}
	raw, _ := creds["model_mapping"].(map[string]any)
	for k, v := range raw {
		if s, ok := v.(string); ok {
			out[k] = s
		}
	}
	return out
}

func copyMapping(m map[string]string) map[string]string {
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

func sameMapping(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if w, ok := b[k]; !ok || w != v {
			return false
		}
	}
	return true
}

// planMapping computes an account's next model_mapping from its current one,
// what GateX applied last time (prev) and what the target wants on it.
//
//   - Entries GateX owns and the target no longer wants are removed (their
//     prior value restored), but only while they still hold GateX's value: an
//     entry an admin changed since is left alone.
//   - An account whose mapping, apart from GateX's own entries, is empty
//     passes every model through. GateX keeps it that way: identity entries are
//     served implicitly and nothing is written; an alias (code != upstream) is
//     ErrSourceNeedsMapping, because any entry would turn the mapping into an
//     allowlist and cut the account's other traffic.
//   - Otherwise every wanted entry is written (identity ones too: the mapping
//     is an allowlist), remembering the prior value of each.
//
// changed says whether next differs from cur.
func planMapping(cur map[string]string, prev AccountSummary, want map[string]string) (next map[string]string, sum AccountSummary, changed bool, err error) {
	owned := func(code string) bool {
		v, ok := prev.Mapping[code]
		return ok && cur[code] == v
	}
	base := copyMapping(cur)
	// Release what is no longer wanted.
	for code, v := range prev.Mapping {
		if _, still := want[code]; still || base[code] != v {
			continue
		}
		if p := prev.Prior[code]; p != nil {
			base[code] = *p
		} else {
			delete(base, code)
		}
	}
	// Is the account a pass-through one, apart from GateX's own entries?
	others := 0
	for code := range base {
		if _, w := want[code]; w && owned(code) {
			if p := prev.Prior[code]; p != nil {
				others++
			}
			continue
		}
		others++
	}
	sum = AccountSummary{WS: prev.WS}
	if others == 0 {
		var codes []string
		for code, up := range want {
			if code != up {
				return nil, AccountSummary{}, false, ErrSourceNeedsMapping
			}
			codes = append(codes, code)
			delete(base, code) // a leftover identity entry of GateX's: back to pass-through
		}
		sort.Strings(codes)
		sum.Implicit = codes
		return base, sum, !sameMapping(base, cur), nil
	}
	if len(want) > 0 {
		sum.Mapping = map[string]string{}
		sum.Prior = map[string]*string{}
	}
	for code, up := range want {
		var prior *string
		switch {
		case owned(code):
			prior = prev.Prior[code]
		default:
			if v, ok := base[code]; ok {
				v := v
				prior = &v
			}
		}
		base[code] = up
		sum.Mapping[code] = up
		sum.Prior[code] = prior
	}
	return base, sum, !sameMapping(base, cur), nil
}

// mergeCredentials returns a copy of creds with model_mapping replaced (an
// empty mapping removes the key, which is what "no mapping" is upstream).
func mergeCredentials(creds map[string]any, mapping map[string]string) map[string]any {
	out := make(map[string]any, len(creds)+1)
	for k, v := range creds {
		out[k] = v
	}
	if len(mapping) == 0 {
		delete(out, "model_mapping")
		return out
	}
	mm := make(map[string]any, len(mapping))
	for k, v := range mapping {
		mm[k] = v
	}
	out["model_mapping"] = mm
	return out
}

// StepError names the reconciliation step that failed.
type StepError struct {
	Step string
	Err  error
}

func (e *StepError) Error() string { return e.Step + ": " + e.Err.Error() }

func (e *StepError) Unwrap() error { return e.Err }

func stepErr(step string, err error) error { return &StepError{Step: step, Err: err} }

// PublicMessage is what a reconciliation failure shows on the model and the
// gateway: the step, the account, and the cause only when it is a typed
// client-side upstream error or a catalog error. Anything else (a driver or
// network error, whose text may carry hosts or credentials) reads "upstream
// error"; the full error is in the server log.
func PublicMessage(err error) string {
	var parts []string
	for e := err; e != nil; {
		switch x := e.(type) {
		case *StepError:
			parts = append(parts, x.Step)
			e = x.Err
			continue
		case *SourceError:
			parts = append(parts, "account "+accountKey(x.AccountID))
			e = x.Err
			continue
		}
		var ae *infraerrors.ApplicationError
		switch {
		case errors.As(e, &ae) && ae.Code >= 400 && ae.Code < 500 && ae.Message != "":
			parts = append(parts, ae.Message)
		case errors.Is(e, ErrSourceNeedsMapping):
			parts = append(parts, ErrSourceNeedsMapping.Error())
		default:
			parts = append(parts, "upstream error")
		}
		break
	}
	return strings.Join(parts, ": ")
}

// Drift is one difference between the applied summary and upstream.
type Drift struct {
	Kind   string `json:"kind"`   // group, channel, route, pricing, account
	Ref    string `json:"ref"`    // code, account id or object id
	Detail string `json:"detail"` // what differs
}

func driftf(kind, ref, format string, args ...any) Drift {
	return Drift{Kind: kind, Ref: ref, Detail: fmt.Sprintf(format, args...)}
}
