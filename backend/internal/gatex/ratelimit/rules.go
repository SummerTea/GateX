// Package ratelimit is the GateX rate-limit policy system: named policies of
// request rules (RPM-like) and token rules (TPM-like), bound to a member row
// (one upstream user) or to an API key, plus one optional global default
// policy for member rows without a binding of their own.
//
// The gateway enforces them through the hooks in upstream's billing service
// (service.GatexRateLimiter): one pre-check per request that counts the request
// against both subjects and refuses when a token window is already spent, and
// one post-billing step that adds the request's tokens. The hot path reads an
// in-process snapshot of the bindings (no database) and keeps its counters in
// Redis fixed windows (Lua). Redis failures let the request through.
package ratelimit

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
)

// Bounds of a rule (the same as AIStack's API key traffic rules).
const (
	MaxRulesPerKind  = 5
	MinWindowSeconds = 1
	MaxWindowSeconds = 86400
	MaxRequestLimit  = int64(2147483647)
	MaxTokenLimit    = int64(9007199254740991) // 2^53-1: exact in JSON numbers
)

// Rule is one fixed window: at most Limit per WindowSeconds.
type Rule struct {
	Limit         int64 `json:"limit"`
	WindowSeconds int   `json:"window_seconds"`
}

// Rules are the two rule lists of a policy. Both may be empty: a policy without
// rules exempts its subjects (useful to exempt a member from the default).
type Rules struct {
	Request []Rule `json:"request_rules"`
	Token   []Rule `json:"token_rules"`
}

// Empty reports whether no rule is set.
func (r Rules) Empty() bool { return len(r.Request) == 0 && len(r.Token) == 0 }

// ErrInvalidPolicy wraps every validation failure of a policy (name or rules).
var ErrInvalidPolicy = errors.New("ratelimit: invalid policy")

// Normalize validates both lists and returns them sorted by window (never nil).
func (r Rules) Normalize() (Rules, error) {
	req, err := normalizeKind(r.Request, MaxRequestLimit, "request")
	if err != nil {
		return Rules{}, err
	}
	tok, err := normalizeKind(r.Token, MaxTokenLimit, "token")
	if err != nil {
		return Rules{}, err
	}
	return Rules{Request: req, Token: tok}, nil
}

func normalizeKind(rules []Rule, maxLimit int64, kind string) ([]Rule, error) {
	if len(rules) > MaxRulesPerKind {
		return nil, fmt.Errorf("%w: at most %d %s rules", ErrInvalidPolicy, MaxRulesPerKind, kind)
	}
	out := make([]Rule, 0, len(rules))
	seen := make(map[int]bool, len(rules))
	for _, rule := range rules {
		if rule.Limit <= 0 || rule.Limit > maxLimit {
			return nil, fmt.Errorf("%w: %s limit must be between 1 and %d", ErrInvalidPolicy, kind, maxLimit)
		}
		if rule.WindowSeconds < MinWindowSeconds || rule.WindowSeconds > MaxWindowSeconds {
			return nil, fmt.Errorf("%w: %s window_seconds must be between %d and %d", ErrInvalidPolicy, kind, MinWindowSeconds, MaxWindowSeconds)
		}
		if seen[rule.WindowSeconds] {
			return nil, fmt.Errorf("%w: two %s rules with the same window", ErrInvalidPolicy, kind)
		}
		seen[rule.WindowSeconds] = true
		out = append(out, rule)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].WindowSeconds < out[j].WindowSeconds })
	return out, nil
}

// marshalRules renders a list for a JSONB column ("[]" for none).
func marshalRules(rules []Rule) ([]byte, error) {
	if rules == nil {
		rules = []Rule{}
	}
	return json.Marshal(rules)
}

// unmarshalRules reads a JSONB column. A stored list that no longer validates
// (edited by hand) is dropped rather than half-applied.
func unmarshalRules(raw []byte) ([]Rule, error) {
	var rules []Rule
	if len(raw) == 0 {
		return []Rule{}, nil
	}
	if err := json.Unmarshal(raw, &rules); err != nil {
		return nil, err
	}
	if rules == nil {
		rules = []Rule{}
	}
	return rules, nil
}

// bucket returns the fixed window that contains unix second now: its index
// (windows are aligned to the Unix epoch) and the seconds left until it ends
// (1..window).
func bucket(now int64, window int) (index int64, remaining int) {
	w := int64(window)
	return now / w, int(w - now%w)
}
