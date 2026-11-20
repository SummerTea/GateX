// Package session stores GateX person sessions on Redis.
//
// A session is an opaque bearer credential ("gxs_" + 32 random bytes, hex).
// Only sha256(token) is ever stored or logged. Every session has an absolute
// lifetime (no sliding renewal) and records the upstream refresh-token
// families that were minted through it, so logout and revocation can cascade.
//
// Redis layout (h = hex sha256 of the token):
//
//	gatex:sess:{h}       JSON {gatex_user_id, created_at, binding_hash}, absolute TTL
//	gatex:sess:{h}:fam   set of upstream family ids minted through the session
//	gatex:usess:{uid}    set of session hashes of one person, for revoke-all
//
// The family list lives in its own set rather than inside the JSON record so
// that concurrent additions are single atomic Redis operations (see AddFamily)
// instead of a read-modify-write.
package session

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	// TokenPrefix marks GateX session credentials.
	TokenPrefix = "gxs_"
	// MaxFamilies bounds the families recorded per session.
	MaxFamilies = 200

	tokenHexLen = 64
)

var (
	// ErrNotFound means the credential is malformed, unknown, expired or revoked.
	ErrNotFound = errors.New("gatex session: not found")
	// ErrTooManyFamilies means the session already records MaxFamilies families.
	ErrTooManyFamilies = errors.New("gatex session: too many families")
)

// Session is a live session record.
type Session struct {
	// ID is sha256(token) in hex; safe to log.
	ID          string
	GatexUserID int64
	CreatedAt   time.Time
	// ExpiresAt is CreatedAt plus the absolute TTL.
	ExpiresAt   time.Time
	BindingHash string
	// Epoch fingerprints the person's password at login (see authsvc.PasswordEpoch).
	Epoch string
	// Families are the upstream refresh-token families minted through it.
	Families []string
}

type record struct {
	GatexUserID int64     `json:"gatex_user_id"`
	CreatedAt   time.Time `json:"created_at"`
	BindingHash string    `json:"binding_hash,omitempty"`
	Epoch       string    `json:"epoch,omitempty"`
}

// Store is the Redis-backed session store.
type Store struct {
	rdb redis.Cmdable
	ttl time.Duration
}

// New returns a Store whose sessions live for exactly ttl.
func New(rdb redis.Cmdable, ttl time.Duration) (*Store, error) {
	if rdb == nil {
		return nil, errors.New("gatex session: nil redis client")
	}
	if ttl <= 0 {
		return nil, errors.New("gatex session: ttl must be positive")
	}
	return &Store{rdb: rdb, ttl: ttl}, nil
}

// TTL is the absolute session lifetime.
func (s *Store) TTL() time.Duration { return s.ttl }

// HashToken returns the storage identifier of a credential.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func validToken(token string) bool {
	if len(token) != len(TokenPrefix)+tokenHexLen || token[:len(TokenPrefix)] != TokenPrefix {
		return false
	}
	_, err := hex.DecodeString(token[len(TokenPrefix):])
	return err == nil
}

func sessKey(h string) string  { return "gatex:sess:" + h }
func famKey(h string) string   { return "gatex:sess:" + h + ":fam" }
func userKey(uid int64) string { return "gatex:usess:" + strconv.FormatInt(uid, 10) }

// Create stores a new session for a person and returns the credential, which
// is not recoverable afterwards.
func (s *Store) Create(ctx context.Context, gatexUserID int64, bindingHash, epoch string) (string, *Session, error) {
	buf := make([]byte, tokenHexLen/2)
	if _, err := rand.Read(buf); err != nil {
		return "", nil, fmt.Errorf("gatex session: random: %w", err)
	}
	token := TokenPrefix + hex.EncodeToString(buf)
	h := HashToken(token)
	now := time.Now().UTC()
	val, err := json.Marshal(record{GatexUserID: gatexUserID, CreatedAt: now, BindingHash: bindingHash, Epoch: epoch})
	if err != nil {
		return "", nil, fmt.Errorf("gatex session: marshal: %w", err)
	}
	pipe := s.rdb.TxPipeline()
	pipe.Set(ctx, sessKey(h), val, s.ttl)
	pipe.SAdd(ctx, userKey(gatexUserID), h)
	pipe.Expire(ctx, userKey(gatexUserID), s.ttl)
	if _, err := pipe.Exec(ctx); err != nil {
		return "", nil, fmt.Errorf("gatex session: store: %w", err)
	}
	return token, &Session{
		ID: h, GatexUserID: gatexUserID, CreatedAt: now,
		ExpiresAt: now.Add(s.ttl), BindingHash: bindingHash, Epoch: epoch,
	}, nil
}

// Get loads the live session for a credential.
func (s *Store) Get(ctx context.Context, token string) (*Session, error) {
	if !validToken(token) {
		return nil, ErrNotFound
	}
	return s.getByHash(ctx, HashToken(token))
}

func (s *Store) getByHash(ctx context.Context, h string) (*Session, error) {
	raw, err := s.rdb.Get(ctx, sessKey(h)).Bytes()
	if errors.Is(err, redis.Nil) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("gatex session: get: %w", err)
	}
	var r record
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, fmt.Errorf("gatex session: decode: %w", err)
	}
	fams, err := s.rdb.SMembers(ctx, famKey(h)).Result()
	if err != nil {
		return nil, fmt.Errorf("gatex session: families: %w", err)
	}
	return &Session{
		ID: h, GatexUserID: r.GatexUserID, CreatedAt: r.CreatedAt,
		ExpiresAt: r.CreatedAt.Add(s.ttl), BindingHash: r.BindingHash, Epoch: r.Epoch, Families: fams,
	}, nil
}

// SetEpoch replaces the epoch of a live session without touching its lifetime.
// A revoked or expired session is not resurrected (ErrNotFound).
func (s *Store) SetEpoch(ctx context.Context, token, epoch string) error {
	sess, err := s.Get(ctx, token)
	if err != nil {
		return err
	}
	val, err := json.Marshal(record{GatexUserID: sess.GatexUserID, CreatedAt: sess.CreatedAt, BindingHash: sess.BindingHash, Epoch: epoch})
	if err != nil {
		return fmt.Errorf("gatex session: marshal: %w", err)
	}
	ok, err := s.rdb.SetArgs(ctx, sessKey(sess.ID), val, redis.SetArgs{Mode: "XX", KeepTTL: true}).Result()
	if errors.Is(err, redis.Nil) || (err == nil && ok != "OK") {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("gatex session: set epoch: %w", err)
	}
	return nil
}

var addFamilyScript = redis.NewScript(`
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 0 and redis.call('SCARD', KEYS[2]) >= tonumber(ARGV[2]) then return -1 end
redis.call('SADD', KEYS[2], ARGV[1])
local t = redis.call('PTTL', KEYS[1])
if t > 0 then redis.call('PEXPIRE', KEYS[2], t) end
return 1
`)

// AddFamily records an upstream family as minted through the session. It is
// atomic with the session's existence: a revoked or expired session returns
// ErrNotFound, so nothing can be recorded after revocation.
func (s *Store) AddFamily(ctx context.Context, token, familyID string) error {
	if !validToken(token) || familyID == "" {
		return ErrNotFound
	}
	h := HashToken(token)
	n, err := addFamilyScript.Run(ctx, s.rdb, []string{sessKey(h), famKey(h)}, familyID, MaxFamilies).Int()
	if err != nil {
		return fmt.Errorf("gatex session: add family: %w", err)
	}
	switch n {
	case 1:
		return nil
	case -1:
		return ErrTooManyFamilies
	default:
		return ErrNotFound
	}
}

// RemoveFamily forgets a family (after it was revoked upstream).
func (s *Store) RemoveFamily(ctx context.Context, token, familyID string) error {
	if !validToken(token) {
		return nil
	}
	if err := s.rdb.SRem(ctx, famKey(HashToken(token)), familyID).Err(); err != nil {
		return fmt.Errorf("gatex session: remove family: %w", err)
	}
	return nil
}

var revokeScript = redis.NewScript(`
local f = redis.call('SMEMBERS', KEYS[2])
redis.call('DEL', KEYS[1], KEYS[2])
redis.call('SREM', KEYS[3], ARGV[1])
return f
`)

// Revoke deletes the session and returns the families recorded on it, which the
// caller must revoke upstream. An unknown session yields no families.
func (s *Store) Revoke(ctx context.Context, token string) ([]string, error) {
	if !validToken(token) {
		return nil, nil
	}
	return s.revokeByHash(ctx, HashToken(token))
}

func (s *Store) revokeByHash(ctx context.Context, h string) ([]string, error) {
	sess, err := s.getByHash(ctx, h)
	if errors.Is(err, ErrNotFound) {
		// Possibly an orphaned family set; drop it so it cannot linger.
		fams, e := s.rdb.SMembers(ctx, famKey(h)).Result()
		if e != nil {
			return nil, fmt.Errorf("gatex session: revoke: %w", e)
		}
		if len(fams) > 0 {
			_ = s.rdb.Del(ctx, famKey(h)).Err()
		}
		return fams, nil
	}
	if err != nil {
		return nil, err
	}
	fams, err := revokeScript.Run(ctx, s.rdb, []string{sessKey(h), famKey(h), userKey(sess.GatexUserID)}, h).StringSlice()
	if err != nil && !errors.Is(err, redis.Nil) {
		return nil, fmt.Errorf("gatex session: revoke: %w", err)
	}
	return fams, nil
}

// RevokeUser deletes every session of a person except the one whose credential
// is exceptToken (empty keeps none), returning the union of their families.
func (s *Store) RevokeUser(ctx context.Context, gatexUserID int64, exceptToken string) ([]string, error) {
	except := ""
	if exceptToken != "" {
		except = HashToken(exceptToken)
	}
	hashes, err := s.rdb.SMembers(ctx, userKey(gatexUserID)).Result()
	if err != nil {
		return nil, fmt.Errorf("gatex session: list user sessions: %w", err)
	}
	seen := map[string]struct{}{}
	var out []string
	for _, h := range hashes {
		if h == except {
			continue
		}
		fams, err := s.revokeByHash(ctx, h)
		if err != nil {
			return out, err
		}
		_ = s.rdb.SRem(ctx, userKey(gatexUserID), h).Err() // drop stale index entries
		for _, f := range fams {
			if _, ok := seen[f]; !ok {
				seen[f] = struct{}{}
				out = append(out, f)
			}
		}
	}
	return out, nil
}
