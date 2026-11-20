# GateX P1 team system: backend design

This design was done read-only against `feat/gatex-team-foundation` (5c2982a81 = v0.2.24). "Verified" means I read the code at the cited line. "(inferred)" means I could not confirm it from the code.

## 1. P0 facts

**(a) Migrations (verified)**
- The runner globs `*.sql` from the embedded FS (`migrations/migrations.go`, `//go:embed *.sql`), applies `sort.Strings` to the names, and handles each file in turn (`internal/repository/migrations_runner.go:178-183`).
- Each file's checksum is the SHA256 of its trimmed content. An applied file whose checksum changes is a fatal error at startup. The only exception is a hardcoded whitelist (`:198-221`, rules at `:80-100`).
- Applied-ness is checked **per filename** (`:197`). There is no ordering check, so any unapplied file runs on the next start.
- Plain `.sql` files run as a single `Exec` inside one transaction (`:255-277`). `$$` bodies work; 035 uses a `DO $$` block.
- `*_notx.sql` files may contain only `CREATE/DROP INDEX CONCURRENTLY IF [NOT] EXISTS` (`:503-541`).
- A Postgres advisory lock serialises instances (`:147-162`).
- The same runner executes at server boot (`internal/repository/ent.go:136-139`) and at setup (`internal/setup/setup.go:388`).
- The Atlas baseline is just the last sorted filename and is written only when `atlas_schema_revisions` is empty (`:427-437`, `:453-470`). This is cosmetic.

**Naming scheme:** `backend/migrations/gatex_0001_core.sql`, `gatex_0002_….sql`, and so on. These are new files only, and nothing upstream is edited.
- `'g'` (0x67) sorts after every digit, so on a fresh install GateX files always run after all upstream files.
- On an existing install, a future upstream `253_*.sql` runs *after* the already-applied gatex files. So GateX DDL may depend only on objects present at the fork base (`users`, `groups`), and must never be edited after release.
- Use `gatex_NNNN_*_notx.sql` only for concurrent index builds.
- Add `DROP TRIGGER IF EXISTS` before each `CREATE CONSTRAINT TRIGGER` for idempotency, following the README rule in `migrations/README.md`.

**(b) Ent generated code (verified)**
- Generated code is committed: 331 tracked files under `ent/`.
- The nine shared generated files total 72,254 lines (`mutation.go` 57,439; `client.go` 6,891).
- Adding one entity (`UserPlatformQuota`, commit 6b39b344d) changed 24 files (+6,830 lines), about 1,844 of them inside the nine shared files (`client.go` +181, `mutation.go` +1,510, `runtime/runtime.go` +51, …). Adding an entity with edges (e9de839d8) changed `mutation.go` by +11,124/−6,497.
- `mutation.go` has 112 commits and `ent/schema` has 147. `client.go` changed in 24 commits since 2026-01-01.
- Ent's own migrate is unused because SQL files are the source of truth (`ent.go:133-139`).

**(c) Wire (verified)**
- Each layer has its own ProviderSet (`internal/handler/wire.go:237`, `internal/server/http.go:25`). They are aggregated in `cmd/server/wire.go:35-62`.
- `Application` is built via `wire.Struct` (`:27-32`, `:61`).
- `wire_gen.go` is 792 lines and has 330 commits, so on any conflict you regenerate it rather than merge it.
- Smallest hook: add a `gatex.ProviderSet` to `wire.Build` and add an `Application.GateX *gatex.Module` field.
  - The module constructor takes `*gin.Engine` (produced by `ProvideRouter`, `http.go:31-90`) and adds routes before `ListenAndServe`.
  - Global middleware is already attached (`router.go:52-66`), so later-registered routes inherit it.
  - The frontend middleware passes `/api/` through (`internal/web/embed_on.go:364`).

**(d) Tests and lint (verified)**
- There are 1,792 test files under `internal`: 676 tagged `//go:build unit`, 107 tagged `integration`.
- The integration harness is package-private (`internal/repository/integration_harness_test.go`). It uses testcontainers with `postgres:18.1-alpine3.23` and `redis:8.4-alpine` (`:33-34`), skips when Docker is absent unless `CI` is set (`:55-62`), and calls `ApplyMigrations` (`:99`). GateX needs its own copy.
- CI runs `make test-unit`, `make test-integration`, and golangci-lint v2.14.0 on Go 1.27.4 (`.github/workflows/backend-ci.yml:38-44,82`).
- Commands:
  - `go test -tags=unit ./internal/gatex/...`
  - `go test -tags=integration ./internal/gatex/store/...`
  - `golangci-lint run ./internal/gatex/...`
- Lint (`.golangci.yml`):
  - depguard covers only `internal/service` and `internal/handler` (`:17-44`), so GateX is unconstrained. It should still self-impose: handlers must not import redis.
  - errcheck has `check-type-assertions: true` and `disable-default-exclusions: true` (`:63-73`), so use `_ = rows.Close()` explicitly.
  - gosec runs at high severity; staticcheck runs `all` minus the ST10xx comment checks.
  - `unused` has `parameters-are-used`.

## 2. Persistence choice

**Recommendation: hand-written `database/sql` repositories in `internal/gatex/store`, with no Ent entities.**
- Three Ent entities would add about 5.5k lines to the nine hottest generated files. Every upstream schema commit (147 so far) would then conflict, and conflicts can only be resolved by regenerating. Regeneration also requires GateX schema files to live in upstream's `ent/schema/` directory.
- With raw SQL, no upstream file is shared.
- Raw SQL can still join upstream transactions:
  - Repos read `dbent.TxFromContext(ctx)` and use `tx.Client().ExecContext/QueryContext`. The `sql/execquery` feature is enabled (`ent/generate.go:6`), and there is precedent at `internal/repository/affiliate_repo.go:942`.
  - Upstream `userRepository.Create`, `Delete` and `AdjustBalance` already honour a ctx transaction (`user_repo.go:81`, `:470`, `:962`).
- Trade-off: no generated type safety. Each repo needs an integration test.

## 3. Schema (`gatex_0001_core.sql`)

```sql
CREATE TABLE IF NOT EXISTS gatex_users (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(254) NOT NULL CHECK (email = lower(btrim(email))),
  password_hash VARCHAR(255) NOT NULL,           -- bcrypt
  display_name VARCHAR(100) NOT NULL DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_users_email_active_uidx ON gatex_users(email) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS gatex_teams (
  id BIGSERIAL PRIMARY KEY,
  code VARCHAR(64) NOT NULL CHECK (code ~ '^[a-z][a-z0-9_-]{1,63}$'),
  name VARCHAR(100) NOT NULL,
  parent_id BIGINT REFERENCES gatex_teams(id) ON DELETE RESTRICT,
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('root','business')),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  path TEXT NOT NULL,                  -- '/1/7/12/' = ancestor ids incl. self
  depth SMALLINT NOT NULL CHECK (depth BETWEEN 0 AND 8),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  CHECK ((kind = 'root') = (parent_id IS NULL)),
  CHECK (kind <> 'root' OR (deleted_at IS NULL AND status = 'active')));
CREATE UNIQUE INDEX IF NOT EXISTS gatex_teams_code_active_uidx ON gatex_teams(code) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS gatex_teams_single_root_uidx ON gatex_teams(kind) WHERE kind = 'root';
CREATE INDEX IF NOT EXISTS gatex_teams_path_idx ON gatex_teams(path text_pattern_ops) WHERE deleted_at IS NULL;
```

```sql
CREATE TABLE IF NOT EXISTS gatex_members (
  id BIGSERIAL PRIMARY KEY,
  gatex_user_id BIGINT NOT NULL REFERENCES gatex_users(id) ON DELETE RESTRICT,
  team_id BIGINT NOT NULL REFERENCES gatex_teams(id) ON DELETE RESTRICT,
  role VARCHAR(16) NOT NULL CHECK (role IN ('team_admin','team_member')),
  native_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','removed')),
  created_by_member_id BIGINT REFERENCES gatex_members(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_members_native_uidx ON gatex_members(native_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_members_team_user_uidx ON gatex_members(team_id, gatex_user_id);
CREATE INDEX IF NOT EXISTS gatex_members_user_idx ON gatex_members(gatex_user_id);

CREATE TABLE IF NOT EXISTS gatex_team_groups (
  team_id BIGINT NOT NULL REFERENCES gatex_teams(id) ON DELETE CASCADE,
  group_id BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  granted_by_member_id BIGINT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (team_id, group_id));

CREATE TABLE IF NOT EXISTS gatex_balance_transfers (
  id BIGSERIAL PRIMARY KEY, actor_member_id BIGINT, actor_native_user_id BIGINT,
  from_native_user_id BIGINT REFERENCES users(id), to_native_user_id BIGINT REFERENCES users(id),
  amount DECIMAL(20,8) NOT NULL CHECK (amount > 0),     -- matches users.balance (001_init.sql:46)
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('transfer','reclaim','mint')),
  notes TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
```

Plus triggers, in plpgsql:

```sql
CREATE OR REPLACE FUNCTION gatex_check_user_has_team() RETURNS trigger AS $$
DECLARE uid BIGINT;
BEGIN
  IF TG_TABLE_NAME = 'gatex_users' THEN uid := NEW.id; ELSE uid := OLD.gatex_user_id; END IF;
  IF EXISTS (SELECT 1 FROM gatex_users WHERE id = uid AND deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM gatex_members WHERE gatex_user_id = uid
                     AND deleted_at IS NULL AND status <> 'removed') THEN
    RAISE EXCEPTION 'gatex user % must belong to >=1 team', uid USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER gatex_users_has_team AFTER INSERT OR UPDATE ON gatex_users
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gatex_check_user_has_team();
CREATE CONSTRAINT TRIGGER gatex_members_keep_team AFTER UPDATE OR DELETE ON gatex_members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gatex_check_user_has_team();
```

There is also a `BEFORE UPDATE` immutability trigger that raises if any of these columns change:
- `gatex_teams.code` and `gatex_teams.kind`
- `gatex_members.gatex_user_id`, `team_id` and `native_user_id`

**Invariants**
- **Exactly one root:** enforced by the partial unique index on `kind` WHERE `kind='root'`, the CHECK that ties root to `parent_id IS NULL`, and the CHECK that a root can never be soft-deleted or disabled. The bootstrap creates the root, and the app reserves the code `root`.
- **At least one team per GateX user:** enforced by the deferred constraint triggers, checked at commit. This lets "create user, then member" or "remove member, then soft-delete user" run in one transaction.
- **One upstream row belongs to exactly one member:** the unique index on `native_user_id` (full, not partial, so it is never reused).
- **Re-adding a human to a team reactivates the old row:** the unique index on `(team_id, gatex_user_id)` is full, so the old member row, its upstream row, its keys and its history come back.

**Subtree:** I chose a materialised id-path (`path LIKE $scope || '%'` using the `text_pattern_ops` index) over a recursive CTE or a closure table.
- The path only depends on ids, which are immutable.
- A move is a single `UPDATE … SET path = $new || substr(path, length($old)+1)`. Cycles are rejected with `NOT new_parent.path LIKE moved.path||'%'`.
- Tree mutations take `SELECT … FOR UPDATE` on the root row to serialise them; volume is low.
- The `ltree` extension was rejected because it adds an extension dependency.

**Soft delete**
- Removing a member sets `status='removed'`. `deleted_at` is set only when the team is purged.
- Rows are never hard-deleted, so usage attribution survives.

## 4. Auth design

**Verdict: the orchestrator's approach is endorsed, with four amendments.**

Supporting evidence:
- The JWT middleware re-reads the user on every request and rejects users who are inactive or whose token version has changed (`internal/server/middleware/jwt_auth.go:79-104`).
- `RefreshTokenPair` re-reads the user, re-checks status and version, and keeps the family id (`auth_service.go:1807-1893`, `:1887`).

So a pair minted for an upstream row stays scoped to that one row for its whole lifetime.

**Minting.** GateX calls `AuthService.GenerateTokenPair(c.Request.Context(), nativeUser, familyID)` (`auth_service.go:1717`) with a **GateX-generated `familyID`** (16 random bytes, hex).
- `nativeUser` comes from `UserService.GetByID` (`user_service.go:1050`).
- Using the request context keeps session binding: `sessionBindingHashFromContext` uses the global `SessionBindingContext` middleware (`router.go:57`).
- The family id is recorded in the GateX session so that logout cascades through `RevokeSessionFamily` (`:1912`).
- The response mirrors upstream `AuthResponse` (`internal/handler/auth_handler.go:94-100`).

**Amendment 1: a token-issue guard (the critical hook).** Member rows have predictable addresses. `acme-bob@gmail.com` can be registered by anyone. Upstream logs a user in by email in several places:
- `Login` (`:545-574`)
- OAuth `GetByEmail` → login (`:724`)
- password reset (`:1562-1590`, `:1643-1700`)
- passkey and pending-OAuth flows

Rather than patching about 16 call sites (10 handler sites plus `auth_service.go:304,568,669,864`, `auth_email_oauth_auto.go:151`, `auth_oauth_email_flow.go:178,264`), guard the two minting choke points:
- `GenerateToken` (`:1439`): always guarded.
- `GenerateTokenPair` (`:1717`): guarded **only when `familyID == ""`**. Every login path passes `""`; refresh passes the stored family id (`:1887`); GateX passes its own.

The guard is a package-level function pointer, declared in a new file `internal/service/gatex_hook.go` and set by the GateX module. Its logic:
- If `user.Role == admin`, allow.
- Otherwise, if `SELECT 1 FROM gatex_members WHERE native_user_id=$1` finds a row, return `ErrInvalidCredentials`.
- On a database error, deny (fail closed).

Also add a 3-line silent skip in `preparePasswordReset` (`:1562`) so no reset mail is ever sent to a synthetic address.

**Unusable password:** pass 32 random bytes through `SetPassword` (bcrypt, `user.go:102-108`) and discard them. It fails `CheckPassword` (`auth_service.go:1500-1503`) and needs no special hash format.

**Amendment 2: `token_version` has no column.** It is a fingerprint of `email + password_hash` (`auth_service.go:1957-1970`; comment at `:1928-1933`). To force-logout one membership:
- `AdminService.UpdateUser{Password: <new random>}` (`admin_user.go:212-260`) kills access tokens immediately.
- `RevokeAllUserSessions` (`:1921`) kills refresh tokens.

Never rewrite a member's synthetic email except at team purge, because doing so revokes its tokens.

**Amendment 3: backend mode.** `BackendModeUserGuard` blocks every non-admin on user routes (`backend_mode_guard.go:14-27`), and login also checks it (`auth_handler.go:259`). GateX requires `backend_mode_enabled=false`. Select-team returns `409 GATEX_BACKEND_MODE` for non-admin rows. Also run with registration disabled (operational).

**Amendment 4: TOTP.** A GateX login would otherwise bypass upstream TOTP on the admin row. If the target row has `role=admin` and `TotpService.IsTotpEnabledForUser` (`totp_service.go:480`), select-team requires `totp_code` and verifies it with `VerifyCode` (`:332`). For member rows, upstream TOTP and passkeys are inert because the guard blocks any login they would enable. GateX-level 2FA is deferred.

**Self-service endpoints on member rows (verified):**
- `PUT /user/password` and email binding require the current password (`user_service.go:1028`, `auth_email_binding.go:55`). The password is unknown, so both are harmless.
- The profile DTO cannot change the email (`user_handler.go:79-84`).
- Balance-low mail goes only to verified extra addresses (`balance_notify_service.go:310-311`).

**GateX session credential**
- **Format:** opaque `gxs_` + 32 random bytes as hex, following upstream's refresh-token design (`auth_service.go:1753-1800`).
- **Storage:** Redis key `gatex:sess:{sha256}` holding `{gatex_user_id, created_at, binding_hash, families[]}`, plus a set `gatex:usess:{uid}` for revoke-all.
- **TTL:** `cfg.JWT.RefreshTokenExpireDays`, absolute. This is read from the injected config, so no config hook is needed.
- **Transport:** `Authorization: Bearer gxs_…`, only on `/api/v1/gatex/auth/*`.
- **Revocation:** happens on logout, password change, and person disable.
- **Password hashing:** bcrypt via `AuthService.HashPassword/CheckPassword` (`:1491-1503`). Length is 8–72 bytes, matching bcrypt's limit (`setup/handler.go:101`).
- **Rate limiting:** `middleware.NewRateLimiter(redis).LimitWithOptions` (`internal/middleware/rate_limiter.go:73,151`), as `routes/auth.go:26,38` does.

## 5. Authorization design

**Middleware chain on `/api/v1/gatex/team/*`:** upstream `JWTAuthMiddleware`, then `AuditLogMiddleware`, then `gatex.TeamScope`.
- `TeamScope` reads `AuthSubject.UserID` and the role (`auth_subject.go:12-21`).
- If the role is upstream `admin`, scope is `{path:'/<root>/', platform:true}`.
- Otherwise it loads the member by `native_user_id` and requires member, GateX user and team all to be active. It then sets `{member, team, role, scopePath: team.path}`.
- There is no cache, so a demotion takes effect on the next request.
- `team_member` callers may only use `GET /team/context`.

**Target check:** every handler resolves the target team or member, then requires `target.team.path LIKE scope.path||'%'`. On failure it returns **404**, not 403, to avoid enumeration.

**Rules for a team_admin in scope S (S includes its own team):**

| Operation | Rule |
|---|---|
| Create child team | parent ∈ S; depth ≤ 8; code is new and not `root` |
| Rename team | target ∈ S |
| Disable team | target ∈ S and target ≠ own team |
| Move team, delete team | platform only |
| Create member (new or existing human) | team ∈ S. For an existing human, add membership only; never touch the password |
| Change role, disable, remove member | target ∈ S and target ≠ self |
| Grant groups to team T∈S | groups ⊆ grants of the actor's own team, which prevents escalation |
| Balance | transfer from own row → member ∈ S, or reclaim member → own row. Conservation holds and there is no minting |
| Person-level ops (disable human, reset password) | platform only |

**Platform admin:** has root scope for everything above and can also mint balance via `AdminService.UpdateUserBalance` (`admin_user.go:531`).

**Projection:** the effective native status is active only if the member, the GateX user, and the team plus all ancestors are active. A reconciler sets `users.status` through `UpdateUser{Status}`. That call invalidates the auth cache (`admin_user.go:~325-326`); API-key auth checks user status (`api_key_auth.go:163`). The reconciler runs over the affected subtree on every status change.

## 6. API surface

**Recommended prefix:** `/api/v1/gatex/{auth,team,admin}`. Using the separate prefix avoids colliding with upstream's `/admin` group middleware (`routes/admin.go:26-34`).

| Method and path | Auth | Request → response |
|---|---|---|
| POST `/gatex/auth/login` | public, rate-limited | `{email,password,captcha…}` → `{session_token,expires_at,user,memberships[]}` |
| GET `/gatex/auth/memberships` | gxs | → `[{member_id,team{id,code,name,path},role,status}]` |
| POST `/gatex/auth/select-team` | gxs | `{member_id,totp_code?,previous_refresh_token?}` → upstream `AuthResponse` + `{member,team}`. Returns 403 `PASSWORD_CHANGE_REQUIRED` if needed. Switching team calls this again |
| POST `/gatex/auth/logout` | gxs | `{}` → revokes the session and its recorded families |
| POST `/gatex/auth/change-password` | gxs | `{old,new}` → clears `must_change_password`; revokes other sessions; if the person's member rows are `admin` rows, also updates their upstream hash |
| GET / PATCH `/gatex/auth/me` | gxs | `{display_name}` |
| GET `/gatex/team/context` | JWT + scope | `{member,team,role,scope_root}` |
| GET / POST `/gatex/team/teams` | JWT + scope | GET returns the tree; POST takes `{parent_id,code,name}` |
| PATCH `/gatex/team/teams/:id` | JWT + scope | `{name?,status?}` |
| GET / POST `/gatex/team/teams/:id/members` | JWT + scope | GET supports `?subtree=1`. POST takes `{email,display_name,role,temp_password?}` and returns `{member,temp_password?}` (only for a new human) |
| PATCH / DELETE `/gatex/team/members/:id` | JWT + scope | `{role?,status?}`; DELETE removes the member |
| GET `/gatex/team/members/:id/keys` | JWT + scope | paginated keys with the **key value masked**. The upstream DTO exposes the full key (`dto/mappers.go:80-87`) |
| POST `/gatex/team/members/:id/balance` | JWT + scope | `{amount,direction:grant\|reclaim,notes}` |
| GET `/gatex/team/teams/:id/usage` | JWT + scope | `?start&end&subtree=1` → `{total_cost,by_member[]}` |
| GET / PUT `/gatex/team/teams/:id/groups` | JWT + scope | `{group_ids[]}` |
| POST `/gatex/team/teams/:id/move`, DELETE `/gatex/team/teams/:id` | platform only | move takes `{new_parent_id}`; delete requires zero non-purged members and no children |
| GET / PATCH `/gatex/admin/users[/:id]`, POST `…/:id/reset-password`, POST `/gatex/admin/members/:id/balance`, POST `/gatex/admin/reconcile` | upstream `AdminAuthMiddleware` + audit | person-level operations, minting, and projection repair |

**Member lifecycle mapped to upstream services**

- **Create.** One ent transaction:
  1. Insert the GateX user if new.
  2. `UserRepository.Create(txCtx, &User{Email: code+"-"+lower(email), Role:user, Balance:0, Concurrency: settings.GetDefaultConcurrency (setting_features.go:302), AllowedGroups: team grants, RestrictPublicGroups:true})`. This is tx-aware and syncs allowed groups (`user_repo.go:81,162`).
  3. Insert the member row.
  4. Commit. The deferred trigger checks here.
  - **Do not** call `AdminService.CreateUser` inside the transaction. It assigns default subscriptions and quotas through other services (`admin_user.go:158-159`), which may open separate transactions and wait on the uncommitted row (inferred).
  - Reject with 400 if the synthetic email is over 255 characters (`ent/schema/user.go:40-42`).
  - On a unique violation, return 409.
- **Disable / remove.** `UpdateUser{Status:disabled}`, then `RevokeAllUserSessions`, then member status becomes `disabled` or `removed`. Keys remain but are dead (`api_key_auth.go:163`). Usage remains.
- **Team purge.** `AdminService.DeleteUser` (`admin_user.go:374-430`): API keys are deleted with an audit record, and the user is soft-deleted, which frees the email under the partial index. `usage_logs` rows are kept. The member gets `deleted_at`.
  - Do not wrap this in a GateX transaction: it opens its own (`:390-405`).
- **Role change.** GateX table only.
- **Group grants.** Write `gatex_team_groups`, then call `UpdateUser{AllowedGroups, RestrictPublicGroups:true}` for each active member of the team. Gating is `User.CanBindGroup` (`user.go:87-99`).
- **Balance transfer.** One ent transaction: `UserRepository.AdjustBalance(from,-x)`, which is guarded against going negative (`user_repo.go:955-962`), then `AdjustBalance(to,+x)`, plus the ledger row. After commit, run `InvalidateAuthCacheByUserID` and `BillingCacheService.InvalidateUserBalance` for both rows, mirroring `admin_user.go:556-570`.

## 7. Bootstrap

**Fresh install** (`Install` `setup.go:314-360`, `AutoSetupFromEnv` `:629-700`; both run migrations before admin creation, `:340-346`).
- Change `bootstrapAdminUser` (`:423-480`):
  - `db.BeginTx`
  - the existing INSERT gains `RETURNING id`
  - `gatexbootstrap.CreateRoot(ctx, tx, {NativeUserID, Email, PasswordHash: admin.PasswordHash})` inserts root team `{code:'root', kind:'root', path:'/<id>/'}`, the GateX user with the same bcrypt hash, and a `team_admin` membership
  - commit
- `gatexbootstrap` imports only `database/sql`, so there is no import cycle.
- **Default email:** `generateAdminEmail` (`:515-520`) returns `admin@aistack.gatex`. `ADMIN_EMAIL` still overrides it (`:646`).
  - Upstream randomised this address on purpose against brute force (comment at `:483-486`, issue #7850). Login rate limiting stays in place (`routes/auth.go:38`).

**Existing install** (setup is skipped, `NeedsSetup` `:162-180`). The GateX module constructor runs `bootstrap.EnsureBackfill`:
- one transaction with `pg_advisory_xact_lock(<gatex const>)`
- if the root exists, return
- otherwise create the root, and for each `users WHERE role='admin' AND deleted_at IS NULL ORDER BY id`, insert a GateX user and a root `team_admin` member with `ON CONFLICT DO NOTHING`
- with zero admins: log an error and leave GateX auth returning 503

Existing `role=user` rows stay legacy direct-login users; the guard ignores them because they are not members.

## 8. Team-scoped usage

**MVP:**
1. Collect `native_user_id` for **all** members of the team or subtree, including disabled and removed ones, via the path query.
2. Call `DashboardService.GetBatchUserUsageStats(ids, start, end)` (`dashboard_service.go:419`). The SQL is at `usage_log_repo_stats.go:475-540` and uses upstream's success filter and platform semantics.
3. Sum the results in Go and return per-member rows.

Same-human disjointness holds by construction, because each membership has its own `user_id`.

**Query risk:** the query is `user_id = ANY($1) AND created_at >= LEAST(start,today)`, plus LEFT JOINs to `groups` and `accounts`.
- It can use `idx_usage_logs_user_created` (`001_init.sql:172`); partitions on `created_at` prune (035).
- Cost grows linearly with members × days × rows.
- Caps: range ≤ 93 days; ids chunked at 500 per query; endpoint on the `Heavy` rate limiter (`routes/user.go:107` pattern).

**Later:** an incremental `gatex_usage_daily_member(bucket_date, native_user_id, cost, tokens, requests)` with a watermark, following the `usage_dashboard_*` aggregation pattern (`migrations/034_usage_dashboard_aggregation_tables.sql`). Team totals would then be a join on path. Do not join upstream's `usage_dashboard_daily_users` (`:59-63`); it holds presence only, no cost.

## 9. Upstream hook inventory

| File | Location | Change |
|---|---|---|
| `internal/service/auth_service.go` | `GenerateToken` `:1439`, `GenerateTokenPair` `:1717`, `preparePasswordReset` `:1562` | +3 lines each, marked `// GATEX-HOOK` |
| `internal/service/gatex_hook.go` | **new file** in an upstream package | about 25 lines: guard pointer, setter, checker |
| `internal/setup/setup.go` | `bootstrapAdminUser` `:458-479`; `generateAdminEmail` `:515-520` | about 15 lines changed, about 3 lines changed |
| `cmd/server/wire.go` | import, `wire.Build` `:35-62`, `Application` `:27-32`, `wire.Struct` `:61` | +4 lines |
| `cmd/server/wire_gen.go` | regenerated | about 6 lines |
| `backend/migrations/gatex_*.sql` | new files | 0 upstream edits |
| `deploy/config.example.yaml` | optional | document `ADMIN_EMAIL` default and the backend-mode/registration requirements |

Total: about 30 hand-edited upstream lines across 4 files. Everything else lives under `backend/internal/gatex/`.

## 10. Work breakdown

**S1 Foundation (no dependencies)**
- **Owns:** `migrations/gatex_0001_core.sql`, `internal/gatex/domain/**` (code regex, synthetic email, errors), `internal/gatex/store/**`, `internal/gatex/internal/testharness/**`
- **Acceptance (integration tests):**
  - a second root is rejected
  - changing a code raises
  - a duplicate active code fails; a code is reusable after soft delete
  - `native_user_id` cannot be reused
  - committing a user with no member fails; removing the last member fails at commit
  - path subtree queries return correct results
  - repos join an ent transaction

**S2 Bootstrap (needs S1)**
- **Owns:** `internal/gatex/bootstrap/**`, `internal/setup/setup.go`, new `internal/setup/gatex_bootstrap_test.go`
- **Acceptance:**
  - an empty database ends with exactly one admin, root, GateX user and membership
  - a failure injected after the users insert rolls back everything
  - backfill on a database with 2 admins and 5 legacy users is idempotent across 2 runs and concurrent starts
  - the default email is `admin@aistack.gatex`

**S3 Auth and guard (needs S1)**
- **Owns:** `internal/service/gatex_hook.go`, `internal/service/auth_service.go`, `internal/gatex/session/**`, `internal/gatex/authsvc/**`
- **Acceptance:**
  - upstream `/auth/login` for a member row fails even after its password is set by an admin
  - `GenerateTokenPair(ctx, member, "")` fails; refresh of a GateX-minted pair succeeds
  - an admin row can log in upstream
  - selecting someone else's `member_id` returns 404
  - an admin row with TOTP requires the code
  - a reset request for a synthetic email sends no mail
  - logout revokes the families
  - disabling a person kills the session and all native rows
  - an AST test asserts that `generateAccessToken` has only the two guarded callers

**S4 Team and member services (needs S1)**
- **Owns:** `internal/gatex/teamsvc/**`
- **Acceptance:**
  - A-admin cannot get, list, patch, remove, read keys of, transfer to, or grant on team B or B's members (NotFound)
  - a child admin cannot touch the parent or siblings; the parent admin can touch the child
  - a team_admin cannot modify self or escalate groups
  - transfers conserve balance and reject overdraft
  - disabling a team disables descendant native rows
  - keys are masked

**S5 Usage (needs S1)**
- **Owns:** `internal/gatex/usage/**`
- **Acceptance:**
  - a team total equals the sum over its members, including removed ones
  - the same human in A and B: A's total excludes B's logs
  - range and chunk caps are enforced

**S6 HTTP and wiring (needs S3, S4, S5)**
- **Owns:** `internal/gatex/httpapi/**`, `internal/gatex/module.go`, `internal/gatex/wire.go`, `cmd/server/wire.go`, `cmd/server/wire_gen.go`
- **Acceptance (end-to-end router tests):**
  - the same human selects A, then `/api/v1/keys` and `/usage` show only A's data; switching to B shows a disjoint set
  - an A-admin JWT against `/gatex/team/teams/<B>` returns 404
  - a team_member JWT on management endpoints returns 403
  - upstream admin routes reject a team_admin JWT
  - with backend mode on, select-team for a non-admin returns 409

## 11. Open risks and questions

1. **The synthetic email is deliverable and can be registered** (`acme-bob@gmail.com`). The guard neutralises login and reset, but any *future* upstream login path that bypasses `GenerateToken*` reopens the hole; the AST test in S3 is the tripwire. **Please reconsider decision #3's format** (upstream itself uses `.invalid` domains, `domain_constants.go:206-215`). The CLAUDE.md core rule asks me to surface conflicts like this rather than average them away.
2. **Codes containing `-` collide:** team `a-b` + `c@x` and team `a` + `b-c@x` both yield `a-b-c@x`. The second creation gets a 409. Accept this, or forbid `-` in codes?
3. **Balance policy:** I recommended transfer-only for team admins, with minting reserved to the platform admin. Decision #6 says "allots" without naming a source; please confirm.
4. **Default subscriptions and platform quotas** are skipped for members because `CreateUser` is avoided. Should they apply after commit?
5. **Revoking a group grant:** I could not verify whether upstream re-checks `AllowedGroups` for *existing* keys at request time. If it does not, keys already bound to that group keep working.
6. **The upstream admin UI can edit or delete member rows** (email, password, role) and bypass GateX invariants. Options are a reconcile report or hiding these in the frontend.
7. **The platform admin has two password hashes** (GateX user and upstream row). I proposed syncing on GateX password change; direct upstream changes do not sync back.

---

## 编排裁决（2026-11-21）

设计整体采纳。以下为对第 11 节开放问题和个别细节的裁决，实现以此为准。

1. **合成邮箱格式不变**：`<team_code>-<real_email>`，这是产品方明确决定。风险（地址可被他人注册、可投递）由三项措施兜住：发令牌守卫、运行时关闭自助注册、S3 的 AST 绊线测试。风险已向产品方报告。
2. **`-` 冲突**：MVP 接受，冲突时成员创建返回 409，错误信息要说明是合成邮箱冲突。不改 code 规则。
3. **余额**：团队管理员只能在自己的行与范围内成员之间划转和回收，不能凭空增加；增发只有平台管理员能做。
4. **默认订阅与平台配额**：MVP 不给成员行应用，只取默认并发数。
5. **撤销分组授权后已有 Key 是否仍可用**：S4 必须核实上游行为并写测试；如果已绑定的 Key 仍可用，撤销时要把这些 Key 解绑或停用，并在返回里报告数量。
6. **上游管理界面能直接改成员行**：MVP 接受，提供 `/gatex/admin/reconcile` 修复。
7. **平台管理员两份密码哈希**：以 GateX 侧修改为准并同步到上游行；上游侧直接修改不回写。
8. **集成测试的数据库**：本机没有 Docker。测试夹具优先读环境变量 `GATEX_TEST_DATABASE_URL`（本机为 `postgres://qqz@/gatex_test?host=/tmp&sslmode=disable`），没有再退回 testcontainers，两者都没有就跳过。每个测试用独立 schema 或事务隔离，不得连接其他数据库。Redis 用 miniredis（已在 go.mod 中则直接用），不连本机 Redis。
9. **切片编号**：后端切片记为 B1–B6（对应本文 S1–S6），避免和前端的 S1–S5 混淆。
10. **不变量修订（B1 评审后）**：改为"每个未删除且状态为 active 的 GateX 用户至少有一个有效成员关系"。有效成员关系指：成员行未删除且状态不是 removed，所在团队未删除。失去最后一个有效成员关系的用户置为 disabled（不能登录），不做软删除；重新加入时恢复原成员行并把用户置回 active。团队被停用（非删除）时成员关系仍算有效，登录由"有效状态"检查拦截。
11. **集成测试隔离**：采用每个测试一个临时数据库（从已迁移的模板克隆），因为上游迁移写死了 `public.`。裁决 8 中"独立 schema 或事务隔离"的表述作废。
12. **迁移加锁**：`gatex_0001_core.sql` 首行设置 `lock_timeout`，避免在线库上建外键时长时间堵住对 `users` 的写入。
13. **停用原因**：`gatex_users` 增加 `disabled_reason`（`no_team` / `admin`）。重新加入团队只恢复 `no_team` 的用户；被管理员停用的用户保持停用。
14. **TOTP 契约**：`select-team` 需要验证码时返回 HTTP 400、reason `TOTP_REQUIRED`；验证码错误返回 HTTP 400、reason `TOTP_INVALID`。两者都不得使会话失效。
15. **`select-team` 接收 `previous_refresh_token`**：有则吊销上一个团队的令牌族。
16. **`select-team` 响应的 `member` 中必须带 `native_user_id`**（等于响应里 `user.id`），前端用它校验上游身份与当前成员是否一致。
17. **迁移文件定稿**：`gatex_0001_core.sql` 已冻结并提交，SHA-256 `3e63356294772609cd0e53417ff8aff472d8c4e78dc8ae1e1121a302d7a29927`。之后的表结构改动一律新增迁移文件。
18. **B4 安全评审后的规则**：
    - 对非平台操作者，上游角色为 admin 的成员行一律视为范围之外（返回不存在），不能作为划转的来源或去向，也不出现在列表里。
    - 顶级团队的 `team_admin` 只保留给平台管理员，非平台操作者不能在顶级团队授予或持有该角色。
    - 状态以 GateX 为准，`Reconcile` 会把上游收敛到 GateX（包括重新启用被人在上游后台手工停用的行），并在报告里列出。
    - 撤销分组授权和停用一样，先改上游再改 GateX，失败时保持关闭。
    - 余额操作支持幂等键（新增迁移 `gatex_0002_transfer_idempotency.sql`）。
    - MVP 不设"最后一个管理员"规则，团队可以没有管理员，由上级或平台管理。
    - 团队管理员可以在本团队和下级团队创建 `team_admin`（顶级团队除外）。
    - 分组授权不级联，移动团队不重新校验授权，属已知限制。
    - 已知限制：已建立的 OpenAI WebSocket 会话在重连前不受撤销授权和停用的影响；上游开启"未分组 Key 调度"时未分组的 Key 不受分组授权约束，运行时应关闭。
19. **B3/B2 安全评审后的规则**：
    - **回填不再自动映射后来的管理员**（撤销此前"下次启动自动拾取新管理员"的要求）：顶级团队已存在时 `EnsureBackfill` 只报告未映射的管理员行，不创建也不映射；永不复用已存在的 GateX 用户。后来新增的平台管理员需要显式操作来映射。
    - **守卫谓词**：有成员记录的上游行，只有同时满足"上游角色为 admin、所在团队是顶级团队、上游行邮箱等于该人的真实邮箱"才放行，其余一律拒绝，包括被人在后台提升为 admin 的合成邮箱行。没有成员记录的行不受守卫影响。
    - **守卫前移**：上游 OAuth、待定绑定、Passkey、重置密码兑换等路径，在解析出用户之后、任何写入之前就调用守卫，避免先绑定外部身份或发放首绑权益再拒绝。
    - **守卫未安装时关闭**：进程启动最先调用 `RequireGatexTokenGuard()`，此后守卫未安装则拒绝所有签发。
    - **登录限流**：去掉按邮箱的硬封锁（可被用来持续锁死固定的管理员邮箱），保留"邮箱+IP"和"IP"两级封锁；同一邮箱失败过多时给该邮箱的每次登录加固定延时。
    - **密码同步**：本人改密码时 GateX 与其平台管理员行的哈希在同一个事务里更新；管理员重置他人密码时不把临时密码写到上游管理员行，而是置为不可用哈希。
    - **持有平台管理员行的人不能被停用**，降级平台管理员不在 MVP 范围内。
    - **登出后仍有效的凭据**：上游访问令牌到期前有效（默认 24 小时，GateX 部署建议不超过 15 分钟）、MCP 授权 30 天、API Key 长期有效；成员行被停用或哈希轮换时立即失效。
