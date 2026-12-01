package guard

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/lib/pq"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

// The guard's five tables are read and written through plain database/sql. The
// package must not import internal/gatex/store: that one builds an Ent client,
// and the engine imports this package on the request path.
//
// Transactions: Store.WithTx carries its own *sql.Tx in the context. That
// transaction is invisible to the upstream Ent transaction (dbent.TxFromContext)
// and the Ent transaction is invisible to it, so the two never share atomicity:
// a caller that needs one atomic unit across both must not mix them, and a guard
// write inside an upstream transaction commits or rolls back on its own.

// executor is the subset of database/sql shared by *sql.DB and *sql.Tx. It is
// unexported on purpose: no exported signature takes one, so it stays an
// internal seam (WithTx is how a caller joins a transaction).
type executor interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// Store is the guard DAO (migration gatex_0017_guard_security.sql).
type Store struct{ db *sql.DB }

// New builds a Store over db.
func New(db *sql.DB) *Store { return &Store{db: db} }

// DB returns the underlying pool (for callers composing their own queries).
func (s *Store) DB() *sql.DB { return s.db }

// txKey is the context key of the guard transaction. It is a private type so no
// other package can plant a *sql.Tx that this one would then trust.
type txKey struct{}

func txFromContext(ctx context.Context) *sql.Tx {
	tx, _ := ctx.Value(txKey{}).(*sql.Tx)
	return tx
}

// WithTx runs fn atomically. If ctx already carries a guard transaction, fn
// joins it (the outer owner commits, and Rollback/Commit are not called here).
// Otherwise a transaction is opened, put into the ctx passed to fn, and
// committed when fn returns nil.
//
// The transaction is a plain *sql.Tx: it is NOT the upstream Ent transaction and
// the upstream Ent transaction is NOT visible here. A caller cannot get one
// atomic unit spanning both, so a guard write and an upstream write in the same
// request are two transactions that can commit independently.
func (s *Store) WithTx(ctx context.Context, fn func(ctx context.Context) error) (err error) {
	if txFromContext(ctx) != nil {
		return fn(ctx)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("guard: begin tx: %w", err)
	}
	done := false
	defer func() {
		if done {
			return
		}
		_ = tx.Rollback()
		if r := recover(); r != nil {
			panic(r)
		}
	}()
	if err = fn(context.WithValue(ctx, txKey{}, tx)); err != nil {
		return err
	}
	done = true
	if err = tx.Commit(); err != nil {
		return mapErr(err)
	}
	return nil
}

// ex resolves the executor for ctx: the guard transaction if one is carried,
// otherwise the pool.
func (s *Store) ex(ctx context.Context) executor {
	if tx := txFromContext(ctx); tx != nil {
		return tx
	}
	return s.db
}

// mapErr translates PostgreSQL errors into guard errors, keeping the original in
// the chain where the caller may want it. It is deliberately separate from
// store.MapErr: the guard's constraint names mean something else.
func mapErr(err error) error {
	var pe *pq.Error
	if err == nil || !errors.As(err, &pe) {
		return err
	}
	switch string(pe.Code) {
	case "23505":
		switch pe.Constraint {
		case "uq_gatex_guard_rules_type_pattern":
			return fmt.Errorf("%w: %w", ErrDuplicateRule, err)
		case "uq_gatex_guard_rules_builtin_code":
			return fmt.Errorf("%w: %w", ErrDuplicateDetectorCode, err)
		}
		return fmt.Errorf("%w: %w", ErrInvalidInput, err)
	case "23514":
		// The chk_guard_builtin_* family is what a write to a builtin row trips:
		// its pattern, its source and its detector code are fixed.
		if strings.HasPrefix(pe.Constraint, "chk_guard_builtin_") {
			return fmt.Errorf("%w: %w", ErrBuiltinRuleProtected, err)
		}
		return fmt.Errorf("%w: %w", ErrInvalidInput, err)
	case "23502", "21000":
		// 23502: a NOT NULL column was left out. 21000: the same key twice in one
		// statement, which a batch must dedupe before it is sent.
		return fmt.Errorf("%w: %w", ErrInvalidInput, err)
	case "40001", "40P01":
		return fmt.Errorf("%w: %w", domain.ErrRetryable, err)
	}
	return err
}

type scanner interface{ Scan(dest ...any) error }

func queryAll[T any](ctx context.Context, ex executor, scan func(scanner) (T, error), q string, args ...any) ([]T, error) {
	rows, err := ex.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, mapErr(err)
	}
	defer func() { _ = rows.Close() }()
	var out []T
	for rows.Next() {
		v, err := scan(rows)
		if err != nil {
			return nil, mapErr(err)
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return out, nil
}

// queryOne returns ErrNotFound when no row matches.
func queryOne[T any](ctx context.Context, ex executor, scan func(scanner) (T, error), q string, args ...any) (T, error) {
	var zero T
	rows, err := queryAll(ctx, ex, scan, q, args...)
	if err != nil {
		return zero, err
	}
	if len(rows) == 0 {
		return zero, ErrNotFound
	}
	return rows[0], nil
}

func queryCount(ctx context.Context, ex executor, q string, args ...any) (int, error) {
	var n int
	if err := ex.QueryRowContext(ctx, q, args...).Scan(&n); err != nil {
		return 0, mapErr(err)
	}
	return n, nil
}

// where renders a WHERE clause from already-parameterised conditions.
func where(conds []string) string {
	if len(conds) == 0 {
		return ""
	}
	return " WHERE " + strings.Join(conds, " AND ")
}

// escapeLike escapes LIKE metacharacters for use with ESCAPE '\'.
func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// nullableInt64 renders an optional foreign key as a SQL parameter.
func nullableInt64(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}

// truncateRunes cuts s to at most n runes. Counting runes, not bytes, is what
// keeps a Chinese excerpt from being cut in the middle of a character.
func truncateRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

const policyCols = `id, enabled, fail_mode, sensitive_level_threshold, sensitive_default_action,
       recalculate_level_after_mask, header_level_enabled, header_level_name, pii_enabled,
       attachment_enabled, attachment_config, block_http_status, block_message, audit_sample_rate,
       audit_retention_days, policy_version, active_snapshot_version, updated_at, updated_by`

// headerLevelNameRe mirrors the CHECK on gatex_guard_policy.header_level_name,
// so a bad name is rejected before it reaches the database.
var headerLevelNameRe = regexp.MustCompile(`^[A-Za-z0-9-]+$`)

func scanPolicy(r scanner) (Policy, error) {
	var (
		p   Policy
		id  int16
		raw []byte
		by  sql.NullInt64
	)
	if err := r.Scan(&id, &p.Enabled, &p.FailMode, &p.SensitiveLevelThreshold, &p.SensitiveDefaultAction,
		&p.RecalculateLevelAfterMask, &p.HeaderLevelEnabled, &p.HeaderLevelName, &p.PIIEnabled,
		&p.AttachmentEnabled, &raw, &p.BlockHTTPStatus, &p.BlockMessage, &p.AuditSampleRate,
		&p.AuditRetentionDays, &p.PolicyVersion, &p.ActiveSnapshotVersion, &p.UpdatedAt, &by); err != nil {
		return Policy{}, err
	}
	if err := json.Unmarshal(raw, &p.Attachment); err != nil {
		return Policy{}, fmt.Errorf("guard: decode attachment_config: %w", err)
	}
	if by.Valid {
		p.UpdatedBy = &by.Int64
	}
	p.UpdatedAt = p.UpdatedAt.UTC()
	return p, nil
}

// GetPolicy reads the single policy row.
func (s *Store) GetPolicy(ctx context.Context) (Policy, error) {
	p, err := queryOne(ctx, s.ex(ctx), scanPolicy, `SELECT `+policyCols+` FROM gatex_guard_policy WHERE id = 1`)
	if errors.Is(err, ErrNotFound) {
		return Policy{}, fmt.Errorf("guard: the policy row is missing (migration gatex_0017 not applied): %w", ErrNotFound)
	}
	return p, err
}

func validatePolicy(p Policy) error {
	switch {
	case !p.FailMode.valid():
		return fmt.Errorf("%w: fail_mode %q", ErrInvalidInput, p.FailMode)
	case p.SensitiveDefaultAction != ActionBlock &&
		p.SensitiveDefaultAction != ActionHardFilter &&
		p.SensitiveDefaultAction != ActionWarn:
		return fmt.Errorf("%w: sensitive_default_action %q", ErrInvalidInput, p.SensitiveDefaultAction)
	case p.SensitiveLevelThreshold < 1 || p.SensitiveLevelThreshold > 7:
		return fmt.Errorf("%w: sensitive_level_threshold %d is not in 1..7", ErrInvalidInput, p.SensitiveLevelThreshold)
	case p.BlockHTTPStatus < 400 || p.BlockHTTPStatus > 499:
		return fmt.Errorf("%w: block_http_status %d is not in 400..499", ErrInvalidInput, p.BlockHTTPStatus)
	case p.AuditSampleRate < 0 || p.AuditSampleRate > 100:
		return fmt.Errorf("%w: audit_sample_rate %d is not in 0..100", ErrInvalidInput, p.AuditSampleRate)
	case p.AuditRetentionDays < 1 || p.AuditRetentionDays > 3650:
		return fmt.Errorf("%w: audit_retention_days %d is not in 1..3650", ErrInvalidInput, p.AuditRetentionDays)
	case !headerLevelNameRe.MatchString(p.HeaderLevelName):
		return fmt.Errorf("%w: header_level_name %q is not a header name", ErrInvalidInput, p.HeaderLevelName)
	case !p.Attachment.Action.valid():
		return fmt.Errorf("%w: attachment action %q", ErrInvalidInput, p.Attachment.Action)
	case p.Attachment.DataLevel < 1 || p.Attachment.DataLevel > 7:
		return fmt.Errorf("%w: attachment data_level %d is not in 1..7", ErrInvalidInput, p.Attachment.DataLevel)
	}
	return nil
}

// UpdatePolicy writes the policy under the optimistic lock expectedVersion and
// returns the row as stored. active_snapshot_version is not in the SET list: it
// belongs to PublishSnapshot, and a console edit must not move it.
func (s *Store) UpdatePolicy(ctx context.Context, p Policy, expectedVersion int64) (Policy, error) {
	if err := validatePolicy(p); err != nil {
		return Policy{}, err
	}
	attachment, err := json.Marshal(p.Attachment)
	if err != nil {
		return Policy{}, fmt.Errorf("guard: encode attachment_config: %w", err)
	}
	var actor any
	if p.UpdatedBy != nil {
		actor = *p.UpdatedBy
	}
	out, err := queryOne(ctx, s.ex(ctx), scanPolicy, `UPDATE gatex_guard_policy
SET enabled = $1, fail_mode = $2, sensitive_level_threshold = $3, sensitive_default_action = $4,
    recalculate_level_after_mask = $5, header_level_enabled = $6, header_level_name = $7,
    pii_enabled = $8, attachment_enabled = $9, attachment_config = $10::jsonb,
    block_http_status = $11, block_message = $12, audit_sample_rate = $13, audit_retention_days = $14,
    policy_version = policy_version + 1, updated_at = NOW(), updated_by = $15
WHERE id = 1 AND policy_version = $16
RETURNING `+policyCols,
		p.Enabled, string(p.FailMode), p.SensitiveLevelThreshold, string(p.SensitiveDefaultAction),
		p.RecalculateLevelAfterMask, p.HeaderLevelEnabled, p.HeaderLevelName, p.PIIEnabled,
		p.AttachmentEnabled, attachment, p.BlockHTTPStatus, p.BlockMessage, p.AuditSampleRate,
		p.AuditRetentionDays, actor, expectedVersion)
	if errors.Is(err, ErrNotFound) {
		return Policy{}, ErrVersionConflict
	}
	return out, err
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const ruleCols = `id, rule_type, category, name, pattern, detector_code, anchor_prefix, match_mode,
       action, mask_style, mask_replacement, data_level, priority, enabled, source, remark, version,
       created_at, updated_at, created_by, updated_by`

// ruleInsertCols is the column list of every rule INSERT; version, created_at and
// updated_at take their column defaults.
const ruleInsertCols = `rule_type, category, name, pattern, detector_code, anchor_prefix, match_mode,
       action, mask_style, mask_replacement, data_level, priority, enabled, source, remark,
       created_by, updated_by`

// ruleInsertColCount is the number of columns in ruleInsertCols.
const ruleInsertColCount = 17

func scanRule(r scanner) (Rule, error) {
	var (
		ru      Rule
		created sql.NullInt64
		updated sql.NullInt64
	)
	if err := r.Scan(&ru.ID, &ru.RuleType, &ru.Category, &ru.Name, &ru.Pattern, &ru.DetectorCode,
		&ru.AnchorPrefix, &ru.MatchMode, &ru.Action, &ru.MaskStyle, &ru.MaskReplacement, &ru.DataLevel,
		&ru.Priority, &ru.Enabled, &ru.Source, &ru.Remark, &ru.Version, &ru.CreatedAt, &ru.UpdatedAt,
		&created, &updated); err != nil {
		return Rule{}, err
	}
	if created.Valid {
		ru.CreatedBy = &created.Int64
	}
	if updated.Valid {
		ru.UpdatedBy = &updated.Int64
	}
	ru.CreatedAt = ru.CreatedAt.UTC()
	ru.UpdatedAt = ru.UpdatedAt.UTC()
	return ru, nil
}

// normalizeRule validates the enums, applies the column defaults and
// canonicalises the pattern. The defaults are applied here, not left to the
// column DEFAULT, because every write path names the column explicitly: an
// empty category would otherwise be stored as ” and an empty mask_replacement
// would make a masking rule delete the text it was meant to hide.
//
// The cross-column invariants mirror the table's CHECK constraints, so a bad
// row is rejected before it can fail a whole batch.
func normalizeRule(r Rule) (Rule, error) {
	switch r.RuleType {
	case RuleTypeKeyword, RuleTypeWhitelist, RuleTypeBuiltin, RuleTypeRegex:
	default:
		return Rule{}, fmt.Errorf("%w: rule_type %q", ErrInvalidInput, r.RuleType)
	}
	if !r.Action.valid() {
		return Rule{}, fmt.Errorf("%w: action %q", ErrInvalidInput, r.Action)
	}
	if r.Action == ActionHardFilter {
		return Rule{}, fmt.Errorf("%w: hard_filter is a policy disposition, not a rule action", ErrInvalidInput)
	}
	if r.Category == "" {
		r.Category = "general"
	}
	if r.MaskReplacement == "" {
		r.MaskReplacement = "***"
	}
	if r.MatchMode == "" {
		r.MatchMode = MatchModeAuto
	}
	if !r.MatchMode.valid() {
		return Rule{}, fmt.Errorf("%w: match_mode %q", ErrInvalidInput, r.MatchMode)
	}
	if r.MaskStyle == "" {
		r.MaskStyle = MaskStyleReplace
	}
	if !r.MaskStyle.valid() {
		return Rule{}, fmt.Errorf("%w: mask_style %q", ErrInvalidInput, r.MaskStyle)
	}
	if r.Source == "" {
		r.Source = RuleSourceManual
		if r.RuleType == RuleTypeBuiltin {
			r.Source = RuleSourceBuiltin
		}
	}
	if !r.Source.valid() {
		return Rule{}, fmt.Errorf("%w: source %q", ErrInvalidInput, r.Source)
	}
	if r.DataLevel < 1 || r.DataLevel > 7 {
		return Rule{}, fmt.Errorf("%w: data_level %d is not in 1..7", ErrInvalidInput, r.DataLevel)
	}
	// Lower wins, so an unset priority must not become 0 and outrank the seeded
	// critical rules (private_key is 1).
	if r.Priority == 0 {
		r.Priority = 100
	}
	if r.Priority < 0 {
		return Rule{}, fmt.Errorf("%w: priority %d is negative", ErrInvalidInput, r.Priority)
	}
	r.Pattern = NormalizePattern(r.RuleType, r.Pattern)
	if r.RuleType == RuleTypeBuiltin {
		if !r.DetectorCode.valid() {
			return Rule{}, fmt.Errorf("%w: detector_code %q", ErrInvalidInput, r.DetectorCode)
		}
		if r.Pattern != "" {
			return Rule{}, fmt.Errorf("%w: a builtin rule has no pattern", ErrInvalidInput)
		}
		if r.AnchorPrefix != "" {
			return Rule{}, fmt.Errorf("%w: only a regex rule has an anchor_prefix", ErrInvalidInput)
		}
		return r, nil
	}
	if r.Pattern == "" {
		return Rule{}, fmt.Errorf("%w: a %s rule needs a pattern", ErrInvalidInput, r.RuleType)
	}
	if n := utf8.RuneCountInString(r.Pattern); n > 500 {
		return Rule{}, fmt.Errorf("%w: pattern is %d characters, the limit is 500", ErrInvalidInput, n)
	}
	if r.AnchorPrefix != "" && r.RuleType != RuleTypeRegex {
		return Rule{}, fmt.Errorf("%w: only a regex rule has an anchor_prefix", ErrInvalidInput)
	}
	if r.RuleType == RuleTypeWhitelist && r.Action != ActionAllow {
		return Rule{}, fmt.Errorf("%w: a whitelist rule must allow", ErrInvalidInput)
	}
	if r.RuleType != RuleTypeWhitelist && r.Action == ActionAllow {
		return Rule{}, fmt.Errorf("%w: only a whitelist rule may allow", ErrInvalidInput)
	}
	return r, nil
}

// GetRule reads one rule.
func (s *Store) GetRule(ctx context.Context, id int64) (Rule, error) {
	return queryOne(ctx, s.ex(ctx), scanRule, `SELECT `+ruleCols+` FROM gatex_guard_rules WHERE id = $1`, id)
}

// ListRules returns one page of the console list and the total number of rows
// the filter matches.
func (s *Store) ListRules(ctx context.Context, filter RuleFilter, page Page) ([]Rule, int, error) {
	var (
		conds []string
		args  []any
	)
	add := func(cond string, v any) {
		args = append(args, v)
		conds = append(conds, fmt.Sprintf(cond, len(args)))
	}
	if filter.RuleType != nil {
		add("rule_type = $%d", string(*filter.RuleType))
	}
	if filter.Category != "" {
		add("category = $%d", filter.Category)
	}
	if filter.Action != nil {
		add("action = $%d", string(*filter.Action))
	}
	if filter.DataLevel != nil {
		add("data_level = $%d", *filter.DataLevel)
	}
	if filter.Enabled != nil {
		add("enabled = $%d", *filter.Enabled)
	}
	if filter.Keyword != "" {
		args = append(args, "%"+escapeLike(filter.Keyword)+"%")
		n := len(args)
		conds = append(conds, fmt.Sprintf("(name ILIKE $%d ESCAPE '\\' OR pattern ILIKE $%d ESCAPE '\\')", n, n))
	}
	ex := s.ex(ctx)
	clause := where(conds)
	total, err := queryCount(ctx, ex, `SELECT COUNT(*) FROM gatex_guard_rules`+clause, args...)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := page.norm()
	args = append(args, limit, offset)
	rows, err := queryAll(ctx, ex, scanRule, `SELECT `+ruleCols+` FROM gatex_guard_rules`+clause+
		fmt.Sprintf(` ORDER BY updated_at DESC, id DESC LIMIT $%d OFFSET $%d`, len(args)-1, len(args)), args...)
	if err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

// ListAllEnabledRules returns every enabled rule in the order a snapshot is
// built from. The order is part of the checksum contract: two instances that
// load the same rows must produce the same payload, so it must never be relaxed
// to an unordered scan.
func (s *Store) ListAllEnabledRules(ctx context.Context) ([]Rule, error) {
	return queryAll(ctx, s.ex(ctx), scanRule,
		`SELECT `+ruleCols+` FROM gatex_guard_rules WHERE enabled ORDER BY rule_type, priority, id`)
}

// CreateRule inserts a rule and returns it as stored.
func (s *Store) CreateRule(ctx context.Context, r Rule) (Rule, error) {
	// Builtin rows are seeded by the migration and bound to a Go recogniser.
	// A hand-made one would be loaded by every instance, match nothing, and
	// could not be deleted afterwards.
	if r.RuleType == RuleTypeBuiltin {
		return Rule{}, fmt.Errorf("%w: builtin rules are seeded by the migration", ErrBuiltinRuleProtected)
	}
	r, err := normalizeRule(r)
	if err != nil {
		return Rule{}, err
	}
	return queryOne(ctx, s.ex(ctx), scanRule, `INSERT INTO gatex_guard_rules (`+ruleInsertCols+`)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
RETURNING `+ruleCols,
		string(r.RuleType), r.Category, r.Name, r.Pattern, string(r.DetectorCode), r.AnchorPrefix,
		string(r.MatchMode), string(r.Action), string(r.MaskStyle), r.MaskReplacement, r.DataLevel,
		r.Priority, r.Enabled, string(r.Source), r.Remark, nullableInt64(r.CreatedBy),
		nullableInt64(r.UpdatedBy))
}

// UpdateRule writes the mutable columns of a rule. rule_type and detector_code
// are immutable: they decide which unique index the row lives under and which
// recogniser a builtin row binds, so changing them is a delete plus a create.
//
// The row is locked FOR UPDATE first, which serialises two editors of the same
// rule; the version check then only has to reject a caller that read the row
// before the other editor committed.
func (s *Store) UpdateRule(ctx context.Context, r Rule) (Rule, error) {
	r, err := normalizeRule(r)
	if err != nil {
		return Rule{}, err
	}
	var out Rule
	err = s.WithTx(ctx, func(ctx context.Context) error {
		ex := s.ex(ctx)
		cur, err := queryOne(ctx, ex, scanRule,
			`SELECT `+ruleCols+` FROM gatex_guard_rules WHERE id = $1 FOR UPDATE`, r.ID)
		if err != nil {
			return err
		}
		if cur.RuleType != r.RuleType || cur.DetectorCode != r.DetectorCode {
			return fmt.Errorf("%w: rule_type and detector_code are immutable", ErrInvalidInput)
		}
		if cur.Version != r.Version {
			return ErrVersionConflict
		}
		// The row lock already serialised the writers, so the UPDATE needs no
		// version guard of its own.
		out, err = queryOne(ctx, ex, scanRule, `UPDATE gatex_guard_rules
SET category = $2, name = $3, pattern = $4, anchor_prefix = $5, match_mode = $6, action = $7,
    mask_style = $8, mask_replacement = $9, data_level = $10, priority = $11, enabled = $12,
    remark = $13, version = version + 1, updated_at = NOW(), updated_by = $14
WHERE id = $1
RETURNING `+ruleCols,
			r.ID, r.Category, r.Name, r.Pattern, r.AnchorPrefix, string(r.MatchMode), string(r.Action),
			string(r.MaskStyle), r.MaskReplacement, r.DataLevel, r.Priority, r.Enabled, r.Remark,
			nullableInt64(r.UpdatedBy))
		return err
	})
	if err != nil {
		return Rule{}, err
	}
	return out, nil
}

// DeleteRule removes a non-builtin rule. A builtin row is reported as protected
// rather than as missing, so the console can tell the two apart.
func (s *Store) DeleteRule(ctx context.Context, id int64) error {
	ex := s.ex(ctx)
	res, err := ex.ExecContext(ctx, `DELETE FROM gatex_guard_rules WHERE id = $1 AND rule_type <> 'builtin'`, id)
	if err != nil {
		return mapErr(err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return mapErr(err)
	}
	if n > 0 {
		return nil
	}
	var ruleType RuleType
	err = ex.QueryRowContext(ctx, `SELECT rule_type FROM gatex_guard_rules WHERE id = $1`, id).Scan(&ruleType)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return mapErr(err)
	}
	return ErrBuiltinRuleProtected
}

// ruleKey is the identity a non-builtin rule is unique under.
type ruleKey struct {
	ruleType RuleType
	pattern  string
}

// BatchUpsertRules imports a word list idempotently: a rule that already exists
// under the same (rule_type, pattern) is updated and its version bumped.
//
// Three things happen in Go before the first statement, because the database
// cannot do them here:
//   - builtin rows are refused. The ON CONFLICT target excludes builtin, so a
//     builtin row would not conflict with anything and would be inserted as a
//     second row for a detector code that must be unique.
//   - duplicates inside the batch are collapsed to the last occurrence. The same
//     key twice in one statement is 21000 and fails the whole batch.
//   - the batch is sorted by (rule_type, pattern). Two concurrent imports that
//     take the same rows in opposite orders deadlock (40P01).
func (s *Store) BatchUpsertRules(ctx context.Context, rules []Rule) (BatchResult, error) {
	var res BatchResult
	if len(rules) == 0 {
		return res, nil
	}
	prepared := make([]Rule, 0, len(rules))
	seen := make(map[ruleKey]int, len(rules))
	for _, r := range rules {
		if r.RuleType == RuleTypeBuiltin {
			return BatchResult{}, fmt.Errorf("%w: rule %q", ErrBuiltinRuleProtected, r.Pattern)
		}
		nr, err := normalizeRule(r)
		if err != nil {
			return BatchResult{}, err
		}
		k := ruleKey{ruleType: nr.RuleType, pattern: nr.Pattern}
		if i, ok := seen[k]; ok {
			prepared[i] = nr // the last occurrence wins
			continue
		}
		seen[k] = len(prepared)
		prepared = append(prepared, nr)
	}
	sort.Slice(prepared, func(i, j int) bool {
		if prepared[i].RuleType != prepared[j].RuleType {
			return prepared[i].RuleType < prepared[j].RuleType
		}
		return prepared[i].Pattern < prepared[j].Pattern
	})
	err := s.WithTx(ctx, func(ctx context.Context) error {
		ex := s.ex(ctx)
		for start := 0; start < len(prepared); start += ruleUpsertBatch {
			end := min(start+ruleUpsertBatch, len(prepared))
			inserted, updated, err := upsertRuleChunk(ctx, ex, prepared[start:end])
			if err != nil {
				return err
			}
			res.Inserted += inserted
			res.Updated += updated
		}
		return nil
	})
	if err != nil {
		return BatchResult{}, err
	}
	return res, nil
}

// ruleUpsertBatch is how many rows one INSERT carries: 17 parameters a row keeps
// the statement well under PostgreSQL's 65535 parameter limit.
const ruleUpsertBatch = 500

// ruleUpsertTail updates every mutable column on conflict. It deliberately has
// no DO UPDATE ... WHERE: a WHERE that skips the update also drops the row from
// RETURNING, and the insert/update counters would then miss it.
const ruleUpsertTail = ` ON CONFLICT (rule_type, pattern) WHERE rule_type <> 'builtin' DO UPDATE SET
  category = EXCLUDED.category, name = EXCLUDED.name, anchor_prefix = EXCLUDED.anchor_prefix,
  match_mode = EXCLUDED.match_mode, action = EXCLUDED.action, mask_style = EXCLUDED.mask_style,
  mask_replacement = EXCLUDED.mask_replacement, data_level = EXCLUDED.data_level,
  priority = EXCLUDED.priority, enabled = EXCLUDED.enabled, source = EXCLUDED.source,
  remark = EXCLUDED.remark, version = gatex_guard_rules.version + 1, updated_at = NOW(),
  updated_by = EXCLUDED.updated_by
RETURNING (xmax = 0)`

// writeRow appends "($n, $n+1, ...)" for cols columns starting at parameter
// first, casting the column at index jsonbCol to jsonb (-1 for none).
func writeRow(sb *strings.Builder, first, cols, jsonbCol int) {
	_, _ = sb.WriteString("(")
	for c := 0; c < cols; c++ {
		if c > 0 {
			_, _ = sb.WriteString(", ")
		}
		_, _ = fmt.Fprintf(sb, "$%d", first+c)
		if c == jsonbCol {
			_, _ = sb.WriteString("::jsonb")
		}
	}
	_, _ = sb.WriteString(")")
}

// upsertRuleChunk writes one statement and counts the rows it inserted (xmax = 0
// marks a freshly inserted tuple) against the rows it updated.
func upsertRuleChunk(ctx context.Context, ex executor, rows []Rule) (inserted, updated int, err error) {
	var (
		sb   strings.Builder
		args []any
	)
	_, _ = sb.WriteString(`INSERT INTO gatex_guard_rules (` + ruleInsertCols + `) VALUES `)
	for i, r := range rows {
		if i > 0 {
			_, _ = sb.WriteString(", ")
		}
		writeRow(&sb, len(args)+1, ruleInsertColCount, -1)
		args = append(args, string(r.RuleType), r.Category, r.Name, r.Pattern, string(r.DetectorCode),
			r.AnchorPrefix, string(r.MatchMode), string(r.Action), string(r.MaskStyle), r.MaskReplacement,
			r.DataLevel, r.Priority, r.Enabled, string(r.Source), r.Remark, nullableInt64(r.CreatedBy),
			nullableInt64(r.UpdatedBy))
	}
	_, _ = sb.WriteString(ruleUpsertTail)
	rs, err := ex.QueryContext(ctx, sb.String(), args...)
	if err != nil {
		return 0, 0, mapErr(err)
	}
	defer func() { _ = rs.Close() }()
	for rs.Next() {
		var isInsert bool
		if err := rs.Scan(&isInsert); err != nil {
			return 0, 0, mapErr(err)
		}
		if isInsert {
			inserted++
		} else {
			updated++
		}
	}
	if err := rs.Err(); err != nil {
		return 0, 0, mapErr(err)
	}
	return inserted, updated, nil
}

// ---------------------------------------------------------------------------
// Key policies
// ---------------------------------------------------------------------------

const keyPolicyCols = `api_key_id, default_data_level, exempt_mode, exempt_categories, remark,
       updated_at, updated_by`

func scanKeyPolicy(r scanner) (KeyPolicy, error) {
	var (
		kp   KeyPolicy
		raw  []byte
		by   sql.NullInt64
		cats []string
	)
	if err := r.Scan(&kp.APIKeyID, &kp.DefaultDataLevel, &kp.ExemptMode, &raw, &kp.Remark,
		&kp.UpdatedAt, &by); err != nil {
		return KeyPolicy{}, err
	}
	if err := json.Unmarshal(raw, &cats); err != nil {
		return KeyPolicy{}, fmt.Errorf("guard: decode exempt_categories: %w", err)
	}
	kp.ExemptCategories = cats
	if by.Valid {
		kp.UpdatedBy = &by.Int64
	}
	kp.UpdatedAt = kp.UpdatedAt.UTC()
	return kp, nil
}

// ListKeyPolicies returns one page of the per-key overrides and the total count.
func (s *Store) ListKeyPolicies(ctx context.Context, page Page) ([]KeyPolicy, int, error) {
	ex := s.ex(ctx)
	total, err := queryCount(ctx, ex, `SELECT COUNT(*) FROM gatex_guard_key_policies`)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := page.norm()
	rows, err := queryAll(ctx, ex, scanKeyPolicy, `SELECT `+keyPolicyCols+` FROM gatex_guard_key_policies
ORDER BY updated_at DESC, api_key_id LIMIT $1 OFFSET $2`, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

// ListAllKeyPolicies returns every override, ordered by key so a caller that
// builds a lookup table gets a stable pass.
func (s *Store) ListAllKeyPolicies(ctx context.Context) ([]KeyPolicy, error) {
	return queryAll(ctx, s.ex(ctx), scanKeyPolicy,
		`SELECT `+keyPolicyCols+` FROM gatex_guard_key_policies ORDER BY api_key_id`)
}

// UpsertKeyPolicy writes the override of one API key.
func (s *Store) UpsertKeyPolicy(ctx context.Context, kp KeyPolicy) (KeyPolicy, error) {
	if !kp.ExemptMode.valid() {
		return KeyPolicy{}, fmt.Errorf("%w: exempt_mode %q", ErrInvalidInput, kp.ExemptMode)
	}
	if kp.DefaultDataLevel < 1 || kp.DefaultDataLevel > 7 {
		return KeyPolicy{}, fmt.Errorf("%w: default_data_level %d is not in 1..7", ErrInvalidInput, kp.DefaultDataLevel)
	}
	if kp.ExemptMode == ExemptModeCategoryExempt && len(kp.ExemptCategories) == 0 {
		return KeyPolicy{}, fmt.Errorf("%w: category_exempt needs at least one category", ErrInvalidInput)
	}
	cats := kp.ExemptCategories
	if cats == nil {
		// json.Marshal would write null, which the column's array check rejects.
		cats = []string{}
	}
	raw, err := json.Marshal(cats)
	if err != nil {
		return KeyPolicy{}, fmt.Errorf("guard: encode exempt_categories: %w", err)
	}
	return queryOne(ctx, s.ex(ctx), scanKeyPolicy, `INSERT INTO gatex_guard_key_policies
  (api_key_id, default_data_level, exempt_mode, exempt_categories, remark, updated_by)
VALUES ($1, $2, $3, $4::jsonb, $5, $6)
ON CONFLICT (api_key_id) DO UPDATE SET
  default_data_level = EXCLUDED.default_data_level,
  exempt_mode = EXCLUDED.exempt_mode,
  exempt_categories = EXCLUDED.exempt_categories,
  remark = EXCLUDED.remark,
  updated_at = NOW(),
  updated_by = EXCLUDED.updated_by
RETURNING `+keyPolicyCols,
		kp.APIKeyID, kp.DefaultDataLevel, string(kp.ExemptMode), raw, kp.Remark, nullableInt64(kp.UpdatedBy))
}

// DeleteKeyPolicy removes the override of one API key.
func (s *Store) DeleteKeyPolicy(ctx context.Context, apiKeyID int64) error {
	res, err := s.ex(ctx).ExecContext(ctx, `DELETE FROM gatex_guard_key_policies WHERE api_key_id = $1`, apiKeyID)
	if err != nil {
		return mapErr(err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return mapErr(err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

const snapshotCols = `version, rule_count, checksum, payload, status, note, published_at,
       published_by, rolled_back_at, rolled_back_by`

// snapshotMetaCols is snapshotCols without the payload. A published rule set is
// tens of megabytes, so the history list reads the metadata only; GetSnapshot
// reads one payload on demand.
const snapshotMetaCols = `version, rule_count, checksum, status, note, published_at,
       published_by, rolled_back_at, rolled_back_by`

// snapshotPublishLockID is the advisory lock that serialises publications
// ("gatexgua" as ASCII). It is a single bigint key, so it cannot collide with the
// two-int4 locks of the catalog and the projector.
const snapshotPublishLockID int64 = 0x6761746578677561

func scanSnapshot(r scanner) (SnapshotRecord, error) {
	var (
		sr      SnapshotRecord
		payload []byte
		by      sql.NullInt64
		backAt  sql.NullTime
		backBy  sql.NullInt64
	)
	if err := r.Scan(&sr.Version, &sr.RuleCount, &sr.Checksum, &payload, &sr.Status, &sr.Note,
		&sr.PublishedAt, &by, &backAt, &backBy); err != nil {
		return SnapshotRecord{}, err
	}
	if payload != nil {
		sr.Payload = json.RawMessage(payload)
	}
	if by.Valid {
		sr.PublishedBy = &by.Int64
	}
	if backAt.Valid {
		t := backAt.Time.UTC()
		sr.RolledBackAt = &t
	}
	if backBy.Valid {
		sr.RolledBackBy = &backBy.Int64
	}
	sr.PublishedAt = sr.PublishedAt.UTC()
	return sr, nil
}

// scanSnapshotMeta reads a row of snapshotMetaCols: the same record without the
// payload, which the history list never loads.
func scanSnapshotMeta(r scanner) (SnapshotRecord, error) {
	var (
		sr     SnapshotRecord
		by     sql.NullInt64
		backAt sql.NullTime
		backBy sql.NullInt64
	)
	if err := r.Scan(&sr.Version, &sr.RuleCount, &sr.Checksum, &sr.Status, &sr.Note,
		&sr.PublishedAt, &by, &backAt, &backBy); err != nil {
		return SnapshotRecord{}, err
	}
	if by.Valid {
		sr.PublishedBy = &by.Int64
	}
	if backAt.Valid {
		t := backAt.Time.UTC()
		sr.RolledBackAt = &t
	}
	if backBy.Valid {
		sr.RolledBackBy = &backBy.Int64
	}
	sr.PublishedAt = sr.PublishedAt.UTC()
	return sr, nil
}

// GetSnapshot reads one published snapshot, payload included. It is the only
// read that loads a payload: a rule set is tens of megabytes, so the history
// list stays on the metadata.
func (s *Store) GetSnapshot(ctx context.Context, version int64) (SnapshotRecord, error) {
	return queryOne(ctx, s.ex(ctx), scanSnapshot,
		`SELECT `+snapshotCols+` FROM gatex_guard_snapshots WHERE version = $1`, version)
}

// PublishSnapshot appends a snapshot and points the policy at it.
//
// Lock order invariant: the advisory lock is always taken before the policy row
// lock, never after. Every writer of the policy row (UpdatePolicy included) takes
// the row lock only, so a publication that took them in the other order could
// deadlock against a console edit. The payload must be serialised before this
// call: building it inside the transaction would hold the advisory lock for the
// whole build and stall every other publisher.
//
// policy_version is deliberately not bumped: active_snapshot_version is itself
// the change signal, and bumping the optimistic lock would make every console
// edit that was open at publication time fail with a false conflict.
func (s *Store) PublishSnapshot(ctx context.Context, ruleCount int, checksum string, payload json.RawMessage, note string, actorID int64) (SnapshotRecord, error) {
	var (
		out        SnapshotRecord
		payloadArg any
		actor      any
	)
	if payload != nil {
		payloadArg = []byte(payload)
	}
	if actorID > 0 {
		actor = actorID
	}
	err := s.WithTx(ctx, func(ctx context.Context) error {
		ex := s.ex(ctx)
		if _, err := ex.ExecContext(ctx, `SELECT pg_advisory_xact_lock($1::int8)`, snapshotPublishLockID); err != nil {
			return fmt.Errorf("guard: snapshot publish lock: %w", err)
		}
		rec, err := queryOne(ctx, ex, scanSnapshot, `INSERT INTO gatex_guard_snapshots
  (rule_count, checksum, payload, note, published_by)
VALUES ($1, $2, $3::jsonb, $4, $5)
RETURNING `+snapshotCols, ruleCount, checksum, payloadArg, note, actor)
		if err != nil {
			return err
		}
		res, err := ex.ExecContext(ctx, `UPDATE gatex_guard_policy
SET active_snapshot_version = $1, updated_at = NOW()
WHERE id = 1`, rec.Version)
		if err != nil {
			return mapErr(err)
		}
		n, err := res.RowsAffected()
		if err != nil {
			return mapErr(err)
		}
		if n != 1 {
			// Without the policy row the snapshot would be published to nobody:
			// fail so the whole transaction rolls back.
			return fmt.Errorf("guard: the policy row is missing (migration gatex_0017 not applied): %w", ErrNotFound)
		}
		out = rec
		return nil
	})
	if err != nil {
		return SnapshotRecord{}, err
	}
	return out, nil
}

// ListSnapshots returns one page of the publication history, newest first, and
// the total count.
func (s *Store) ListSnapshots(ctx context.Context, page Page) ([]SnapshotRecord, int, error) {
	ex := s.ex(ctx)
	total, err := queryCount(ctx, ex, `SELECT COUNT(*) FROM gatex_guard_snapshots`)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := page.norm()
	rows, err := queryAll(ctx, ex, scanSnapshotMeta, `SELECT `+snapshotMetaCols+` FROM gatex_guard_snapshots
ORDER BY version DESC LIMIT $1 OFFSET $2`, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

// ---------------------------------------------------------------------------
// Audit events
// ---------------------------------------------------------------------------

const eventCols = `id, request_id, source, api_key_id, user_id, group_id, protocol, endpoint, model,
       final_action, data_level, sensitive_content, hit_count, hits_json, input_excerpt, latency_us,
       snapshot_version, created_at`

// eventInsertCols is the column list of the event INSERT; id and created_at are
// written explicitly (created_at because a batch may carry the instant the
// request was decided, not the instant it was flushed).
const eventInsertCols = `request_id, source, api_key_id, user_id, group_id, protocol, endpoint, model,
       final_action, data_level, sensitive_content, hit_count, hits_json, input_excerpt, latency_us,
       snapshot_version, created_at`

const (
	// eventInsertColCount is the number of columns in eventInsertCols.
	eventInsertColCount = 17
	// eventHitsJSONCol is the index of hits_json in eventInsertCols.
	eventHitsJSONCol = 12
	// eventBatchSize is how many events one INSERT carries.
	eventBatchSize = 500
	// maxEventHits is the cap the hits_json check enforces; HitCount keeps the
	// true number, so the two may differ.
	maxEventHits = 200
	// maxEventExcerptRunes is the cap the input_excerpt check enforces.
	maxEventExcerptRunes = 1024
)

func scanEvent(r scanner) (AuditEvent, error) {
	var (
		ev   AuditEvent
		raw  []byte
		hits []AuditHit
	)
	if err := r.Scan(&ev.ID, &ev.RequestID, &ev.Source, &ev.APIKeyID, &ev.UserID, &ev.GroupID,
		&ev.Protocol, &ev.Endpoint, &ev.Model, &ev.FinalAction, &ev.DataLevel, &ev.SensitiveContent,
		&ev.HitCount, &raw, &ev.InputExcerpt, &ev.LatencyUS, &ev.SnapshotVersion, &ev.CreatedAt); err != nil {
		return AuditEvent{}, err
	}
	if err := json.Unmarshal(raw, &hits); err != nil {
		return AuditEvent{}, fmt.Errorf("guard: decode hits_json: %w", err)
	}
	ev.Hits = hits
	ev.CreatedAt = ev.CreatedAt.UTC()
	return ev, nil
}

// BatchInsertEvents appends audit events in batches of eventBatchSize.
//
// The caps are applied here rather than left to the database: a request with
// thousands of hits must still be recorded, and a rejected insert would lose the
// whole batch. Hits is truncated to maxEventHits and InputExcerpt to
// maxEventExcerptRunes runes (runes, not bytes: a byte cut would split a Chinese
// character and the column would then hold invalid UTF-8).
func (s *Store) BatchInsertEvents(ctx context.Context, events []AuditEvent) error {
	if len(events) == 0 {
		return nil
	}
	prepared := make([]AuditEvent, len(events))
	for i, ev := range events {
		if !ev.FinalAction.valid() {
			return fmt.Errorf("%w: final_action %q", ErrInvalidInput, ev.FinalAction)
		}
		if ev.Source != EventSourceGateway && ev.Source != EventSourceModerationAPI {
			return fmt.Errorf("%w: source %q", ErrInvalidInput, ev.Source)
		}
		if ev.DataLevel < 1 || ev.DataLevel > 7 {
			return fmt.Errorf("%w: data_level %d is not in 1..7", ErrInvalidInput, ev.DataLevel)
		}
		// request_id is the join key to usage_logs, so it is rejected rather
		// than truncated: a shortened id would silently point at nothing.
		if n := utf8.RuneCountInString(ev.RequestID); n < 1 || n > 128 {
			return fmt.Errorf("%w: request_id is %d characters, the limit is 1..128", ErrInvalidInput, n)
		}
		if ev.CreatedAt.IsZero() {
			ev.CreatedAt = time.Now().UTC()
		}
		if len(ev.Hits) > maxEventHits {
			ev.Hits = ev.Hits[:maxEventHits]
		}
		ev.InputExcerpt = truncateRunes(ev.InputExcerpt, maxEventExcerptRunes)
		prepared[i] = ev
	}
	return s.WithTx(ctx, func(ctx context.Context) error {
		ex := s.ex(ctx)
		for start := 0; start < len(prepared); start += eventBatchSize {
			end := min(start+eventBatchSize, len(prepared))
			if err := insertEventChunk(ctx, ex, prepared[start:end]); err != nil {
				return err
			}
		}
		return nil
	})
}

func insertEventChunk(ctx context.Context, ex executor, rows []AuditEvent) error {
	var (
		sb   strings.Builder
		args []any
	)
	_, _ = sb.WriteString(`INSERT INTO gatex_guard_events (` + eventInsertCols + `) VALUES `)
	for i, ev := range rows {
		hits := ev.Hits
		if hits == nil {
			hits = []AuditHit{}
		}
		raw, err := json.Marshal(hits)
		if err != nil {
			return fmt.Errorf("guard: encode hits_json: %w", err)
		}
		if i > 0 {
			_, _ = sb.WriteString(", ")
		}
		writeRow(&sb, len(args)+1, eventInsertColCount, eventHitsJSONCol)
		args = append(args, ev.RequestID, string(ev.Source), nullableInt64(ev.APIKeyID),
			nullableInt64(ev.UserID), nullableInt64(ev.GroupID), ev.Protocol, ev.Endpoint, ev.Model,
			string(ev.FinalAction), ev.DataLevel, ev.SensitiveContent, ev.HitCount, raw,
			ev.InputExcerpt, ev.LatencyUS, ev.SnapshotVersion, ev.CreatedAt.UTC())
	}
	if _, err := ex.ExecContext(ctx, sb.String(), args...); err != nil {
		return mapErr(err)
	}
	return nil
}

// ListEvents returns one page of the audit trail, newest first, and the total
// count the filter matches.
func (s *Store) ListEvents(ctx context.Context, filter EventFilter, page Page) ([]AuditEvent, int, error) {
	var (
		conds []string
		args  []any
	)
	add := func(cond string, v any) {
		args = append(args, v)
		conds = append(conds, fmt.Sprintf(cond, len(args)))
	}
	if filter.RequestID != "" {
		add("request_id = $%d", filter.RequestID)
	}
	if filter.FinalAction != nil {
		add("final_action = $%d", string(*filter.FinalAction))
	}
	if filter.DataLevel != nil {
		add("data_level = $%d", *filter.DataLevel)
	}
	if filter.APIKeyID != nil {
		add("api_key_id = $%d", *filter.APIKeyID)
	}
	if filter.UserID != nil {
		add("user_id = $%d", *filter.UserID)
	}
	if filter.GroupID != nil {
		add("group_id = $%d", *filter.GroupID)
	}
	if filter.From != nil {
		add("created_at >= $%d", filter.From.UTC())
	}
	if filter.To != nil {
		add("created_at < $%d", filter.To.UTC())
	}
	ex := s.ex(ctx)
	clause := where(conds)
	total, err := queryCount(ctx, ex, `SELECT COUNT(*) FROM gatex_guard_events`+clause, args...)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := page.norm()
	args = append(args, limit, offset)
	rows, err := queryAll(ctx, ex, scanEvent, `SELECT `+eventCols+` FROM gatex_guard_events`+clause+
		fmt.Sprintf(` ORDER BY created_at DESC, id DESC LIMIT $%d OFFSET $%d`, len(args)-1, len(args)), args...)
	if err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

// GetEvent reads one audit event.
func (s *Store) GetEvent(ctx context.Context, id int64) (AuditEvent, error) {
	return queryOne(ctx, s.ex(ctx), scanEvent, `SELECT `+eventCols+` FROM gatex_guard_events WHERE id = $1`, id)
}

const (
	// deleteEventsBatch is how many rows one cleanup transaction deletes.
	deleteEventsBatch = 5000
	// deleteEventsRound caps one call. A writer that keeps inserting rows with an
	// old created_at would otherwise keep the loop alive forever.
	deleteEventsRound = 1_000_000
)

// DeleteEventsBefore deletes the audit events older than cutoff, in batches, and
// returns how many rows it removed.
//
// Each batch is its own transaction with a short lock_timeout, so a cleanup never
// holds locks long enough to block the gateway's inserts. The subquery has no
// ORDER BY on purpose: ordering by id would make the planner walk the primary key
// instead of the created_at index.
func (s *Store) DeleteEventsBefore(ctx context.Context, cutoff time.Time) (int64, error) {
	var total int64
	for total < deleteEventsRound {
		n, err := s.deleteEventBatch(ctx, cutoff)
		if err != nil {
			return total, err
		}
		total += n
		if n < deleteEventsBatch {
			break
		}
	}
	return total, nil
}

func (s *Store) deleteEventBatch(ctx context.Context, cutoff time.Time) (int64, error) {
	var n int64
	err := s.WithTx(ctx, func(ctx context.Context) error {
		ex := s.ex(ctx)
		if _, err := ex.ExecContext(ctx, `SET LOCAL lock_timeout = '5s'`); err != nil {
			return fmt.Errorf("guard: event cleanup lock timeout: %w", err)
		}
		res, err := ex.ExecContext(ctx, `DELETE FROM gatex_guard_events
WHERE id IN (SELECT id FROM gatex_guard_events WHERE created_at < $1 LIMIT $2)`,
			cutoff.UTC(), deleteEventsBatch)
		if err != nil {
			return mapErr(err)
		}
		n, err = res.RowsAffected()
		if err != nil {
			return mapErr(err)
		}
		return nil
	})
	return n, err
}
