package catalog

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// The pure half of publication (slice S2): what the upstream public gateway
// should look like for a set of published models, and whether each source
// account can serve its part. No I/O here; publish.go applies it.
//
// Every source account is a model provider (a gatex_providers row,
// ownership.go): its credentials and extras belong to the provider record and
// the catalog never writes them. A source works when the mapping already sends
// the code to the source's upstream model.

// NoModelsSentinel is the group allowlist entry used while nothing is
// published. Upstream refuses an enabled allowlist with no entries and treats a
// disabled one as "everything", so the closed state needs an entry that no
// catalog code can equal (':' is not allowed in codes, validCode).
const NoModelsSentinel = "gatex:none"

// ErrNotInProviderMapping: the provider account's model_mapping does not send
// the code to the source's upstream model. The catalog writes no mapping; add
// the model to the provider first.
var ErrNotInProviderMapping = errors.New("gatex catalog: the provider account's model mapping does not serve this code as the source names it")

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
	// Pending: this is a queued publication (the pending version), not yet
	// applied. Fallback is the published version it replaces (nil: the model
	// was never served); a failed pending version falls back to it.
	Pending  bool
	Fallback *TargetModel
}

// TargetSource is one enabled source of a target model.
type TargetSource struct {
	AccountID int64
	Upstream  string
}

// Target is the whole desired state: every model that is (or is about to be)
// served upstream, sorted by code, whatever its access (routes, prices and the
// account binding exist for granted models too). Who may call a granted model
// is decided per request by the member grants hook
// (server/middleware/gatex_model_grants.go), which replaces the group
// allowlist with the caller's own.
type Target struct {
	Models []TargetModel
}

// Allowlist is the group allowlist of the target: the codes open to everybody
// only. It is the fail-closed backstop: where the hook is absent or bypassed
// (an upstream listing that reads the group directly), a granted code is not
// on it. Empty -> the sentinel.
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
// target needs its mapping to hold.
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

// Summary is what the last reconciliation applied upstream
// (gatex_public_gateway.applied_summary): the reference for drift.
type Summary struct {
	GroupID   int64                     `json:"group_id"`
	ChannelID int64                     `json:"channel_id"`
	Allowlist []string                  `json:"allowlist"`
	Routes    map[string]string         `json:"routes"`   // code -> target platform
	Pricing   map[string]PricingSummary `json:"pricing"`  // code -> pricing
	Accounts  map[string]AccountSummary `json:"accounts"` // account id -> what the catalog relies on
}

// PricingSummary is one model's channel pricing as applied.
type PricingSummary struct {
	Platform    string `json:"platform"`
	BillingMode string `json:"billing_mode"`
	Prices      Prices `json:"prices"`
}

// AccountSummary is the catalog's part of one source account: it is in the
// public group, and nothing else of it is written.
type AccountSummary struct {
	// Uses: the provider mapping entries the catalog relies on (code ->
	// upstream model). The provider owns them; drift reports a change.
	Uses map[string]string `json:"uses,omitempty"`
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

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// accountPlan is what planAccount decided for one source account.
type accountPlan struct {
	sum AccountSummary
	// failed: wanted codes the account cannot serve, with the reason.
	failed map[string]error
}

// planAccount checks one account against what the target wants of it: it
// must be a provider account (managed), and its mapping must send each wanted
// code to the source's upstream model. Nothing is planned to be written but
// the group membership.
func planAccount(cur map[string]string, managed bool, want map[string]string) accountPlan {
	p := accountPlan{failed: map[string]error{}}
	for _, code := range sortedKeys(want) {
		switch v, ok := cur[code]; {
		case !managed:
			p.failed[code] = ErrAccountNotProvider
		case !ok || v != want[code]:
			p.failed[code] = ErrNotInProviderMapping
		default:
			if p.sum.Uses == nil {
				p.sum.Uses = map[string]string{}
			}
			p.sum.Uses[code] = want[code]
		}
	}
	return p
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
		if errors.As(e, &ae) && ae.Code >= 400 && ae.Code < 500 && ae.Message != "" {
			parts = append(parts, ae.Message)
			break
		}
		msg := "upstream error"
		for _, known := range publicErrors {
			if errors.Is(e, known) {
				msg = known.Error()
				break
			}
		}
		parts = append(parts, msg)
		break
	}
	return strings.Join(parts, ": ")
}

// publicErrors are the catalog's own reconciliation errors; their text is
// safe to show.
var publicErrors = []error{ErrNotInProviderMapping, ErrAccountNotProvider, ErrForeignPublicObject, ErrAccessConflict, context.DeadlineExceeded}

// Drift is one difference between the applied summary and upstream.
type Drift struct {
	Kind   string `json:"kind"`   // group, channel, route, pricing, account
	Ref    string `json:"ref"`    // code, account id or object id
	Detail string `json:"detail"` // what differs
}

func driftf(kind, ref, format string, args ...any) Drift {
	return Drift{Kind: kind, Ref: ref, Detail: fmt.Sprintf(format, args...)}
}
