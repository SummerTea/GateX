package ratelimit

import "time"

// Source says where a subject's effective policy comes from.
type Source string

const (
	// SourceBinding: the subject is bound to the policy.
	SourceBinding Source = "binding"
	// SourceDefault: a member row without a binding falls back to the global
	// default policy. API keys never fall back: the owner's member row is
	// limited anyway, and both subjects are enforced together.
	SourceDefault Source = "default"
	// SourceNone: no policy applies.
	SourceNone Source = "none"
)

// Policy is a named set of rules.
type Policy struct {
	ID          int64
	Name        string
	Description string
	Rules       Rules
	IsDefault   bool
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

// Effective is the policy that applies to one subject.
type Effective struct {
	Policy *Policy // nil with SourceNone
	Source Source
}

// snapshot is the in-process view the hot path reads. It is immutable once
// built; a reload swaps in a new one.
type snapshot struct {
	policies map[int64]*Policy
	members  map[int64]int64 // upstream user id (member row) -> policy id
	keys     map[int64]int64 // upstream api key id -> policy id
	// active: upstream user ids behind a live (not removed, not deleted)
	// GateX member row; the default policy applies only to these.
	active   map[int64]struct{}
	def      int64 // default policy id, 0 = none
	loadedAt time.Time
}

func emptySnapshot() *snapshot {
	return &snapshot{policies: map[int64]*Policy{}, members: map[int64]int64{}, keys: map[int64]int64{}, active: map[int64]struct{}{}}
}

// forUser resolves a member row: its binding, else the global default (only
// for an upstream user behind a live GateX member row).
func (s *snapshot) forUser(userID int64) Effective {
	if userID <= 0 {
		return Effective{Source: SourceNone}
	}
	if id, ok := s.members[userID]; ok {
		if p := s.policies[id]; p != nil {
			return Effective{Policy: p, Source: SourceBinding}
		}
	}
	if _, member := s.active[userID]; !member {
		return Effective{Source: SourceNone}
	}
	if p := s.policies[s.def]; p != nil && s.def != 0 {
		return Effective{Policy: p, Source: SourceDefault}
	}
	return Effective{Source: SourceNone}
}

// forKey resolves an API key: its binding only.
func (s *snapshot) forKey(keyID int64) Effective {
	if keyID > 0 {
		if id, ok := s.keys[keyID]; ok {
			if p := s.policies[id]; p != nil {
				return Effective{Policy: p, Source: SourceBinding}
			}
		}
	}
	return Effective{Source: SourceNone}
}

// subjects lists the counters a request of (userID, keyID) is checked
// against: the member row and the key, each only when its policy has rules.
func (s *snapshot) subjects(userID, keyID int64) []subject {
	out := make([]subject, 0, 2)
	if e := s.forUser(userID); e.Policy != nil && !e.Policy.Rules.Empty() && userID > 0 {
		out = append(out, subject{kind: subjectMember, id: userID, rules: e.Policy.Rules})
	}
	if e := s.forKey(keyID); e.Policy != nil && !e.Policy.Rules.Empty() {
		out = append(out, subject{kind: subjectKey, id: keyID, rules: e.Policy.Rules})
	}
	return out
}
