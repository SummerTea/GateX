# GateX P2: design for the new frontend shell

## Summary
Put the new app in **`gatex-web/`** at the repo root. It builds to `backend/internal/web/gatexdist` with `base:/`. The upstream app keeps building to its usual `backend/internal/web/dist`; the only difference is the build-time CLI flag `--base=/console/`. Nothing under `frontend/` changes.

New Go files in `internal/web` serve both apps:
- `/console/*` goes to the upstream `FrontendServer` with the prefix stripped.
- A short list of upstream-only paths gets a 302 to `/console/…`.
- Everything else goes to the new app.

Both apps share a session through upstream's four localStorage keys and its Web-Lock refresh protocol. A non-admin who opens `/console/` is sent back to `/` by a small script that Go injects into the console page. This is a UX guard only. The real security boundary is still upstream `adminAuth` on the admin API (`router.go:130`).

Outside `frontend/`, upstream files need small edits: `router.go` (1 line), `.gitignore`, `.dockerignore`, `Makefile`, both Dockerfiles and `release.yml`. Section 8 lists them.

---

## 1. Serving two SPAs

**Facts found:**
- Upstream build output: `frontend/vite.config.ts:103-104` (`outDir`, `emptyOutDir: true`), no `base`.
- Go embed: `embed_on.go:29`.
- SPA fallback: `:103`.
- Override directory lookup (`data/public`), only for files that exist in dist: `:75`, `:109`, `:131-143`.
- Bypass list: `:362-396`.
- Settings and nonce are injected into `index.html`: `:211-225`, `:164`, `:200`.
- HTML is sent no-cache (`html_cache_headers.go:12-18`). Hashed files under `assets/` are sent immutable (`static_cache.go:16-53`).

**Recommended mechanism:**

| | Upstream console | New app |
|---|---|---|
| Source | `frontend/` (untouched) | `gatex-web/` (new) |
| Build | `pnpm --dir frontend run build --base=/console/` (pnpm appends the flag to the script, so it lands on `vite build`; this is an inference to check with an acceptance grep) | `base:'/'`, `outDir:'../backend/internal/web/gatexdist'` |
| Embed dir | `web/dist` (unchanged; keeps Docker, release and `.gitignore` paths) | `web/gatexdist` (separate dir, so the two `emptyOutDir` wipes cannot collide) |
| URL | `/console/*` | `/*` |
| `data/public` override | `data/public/console/<path>` | `data/public/<path>` |

**Go changes (new files only, no edits to `embed_on.go` or `embed_off.go`):**
- `web/gatex_frontend.go` (`//go:build embed`):
  - `//go:embed all:gatexdist`.
  - `NewGateXFrontendServer(settings)` builds two `*FrontendServer` values with struct literals. This works because the fields are unexported in the same package (`embed_on.go:38-45`).
  - The console server's `baseHTML` gets `<script src="/gatex/console-guard.js"></script>` injected before `</head>`.
  - `InvalidateCache()` calls both servers' caches.
  - `Middleware()` order:
    1. `shouldBypassEmbeddedFrontend`: call `c.Next()`.
    2. `/console`: 301 to `/console/`.
    3. `/console/…`: set `URL.Path` to the remainder, clear `RawPath`, then call `console.Middleware()`. The SPA fallback, `assets/` immutable caching and the nonce then work unchanged.
    4. Forward-list match: 302 to `/console`+path+`?`+query.
    5. Otherwise: `app.Middleware()`.
  - If `gatexdist/index.html` is missing, fall back: serve the console and send `/` to `/console/`.
- `web/gatex_routes.go` (`//go:build embed || unit`): pure functions `isConsolePath` and `consoleForward(path)`, plus a table test. This lets them run under `make test-unit` (`-tags=unit`, `backend/Makefile`).
- `web/gatex_frontend_off.go` (`//go:build !embed`): a stub that returns an error.
- `web/gatexdist/.keep` (tracked).
- The guard is an external, non-module script rather than an inline one. Same-origin scripts are allowed by `script-src 'self'` (`config.go:38`). This avoids a nonce problem: the fallback paths at `embed_on.go:182` and `:191` serve raw `baseHTML` without replacing the nonce placeholder.

**Absolute-path audit.** Search terms: `window\.location(\.href)?\s*=`, `location\.(assign|replace)\(`, `window\.open\(`, `location\.origin`, `location\.pathname`, `baseURL`, `(src|href)="/`, `logo.svg`, `serviceWorker|registerSW`, `BASE_URL|import.meta.url|new Worker`, `fetch\(['\`]/`, `url\(/`, `'/(register|login|…)\?'`.

| Location | Assumption | Handled by `--base`? | Mitigation |
|---|---|---|---|
| `index.html:5` `/logo.svg`, `:11` `/src/main.ts` | absolute | Yes. Vite rewrites these (inference; check `dist/index.html`) | — |
| `router/index.ts:756` `createWebHistory(BASE_URL)`, all `router.push` / `router-link` | base-relative | Yes | — |
| `api/url.ts:1` `/api/v1`; `VersionBadge.vue:882` `/health` | API, meant to be absolute | n/a (correct) | — |
| `:src="siteLogo \|\| '/logo.svg'"` in `AppSidebar.vue:17`, `AuthLayout.vue:36`, `HomeView.vue:25,73,123`, `KeyUsageView.vue:8`, `LegalDocumentView.vue:8`, `PlazaNavBar.vue:12` | root asset | **No** | `gatex-web/public/logo.svg` serves `/logo.svg` |
| `api/client.ts:229,260`; `AdminComplianceDialog.vue:182`; `SetupWizardView.vue:670` → `'/login'` | root route | **No** | Lands on the new app's login, which is the behaviour we want |
| `api/client.ts:141-142` `/admin/ops` check, then `/admin/settings` | pathname | **No** | Check never matches, so it is harmless. Forward `/admin*` |
| `api/adminUIRequest.ts:72-73` admin header based on pathname | pathname | **No** | Affects only Server-Timing classification (`servertiming/collector.go:15`) |
| `StripePaymentInline.vue:182`, `StripePaymentView.vue:207,266`, `StripePopupView.vue:144`, `AirwallexPaymentView.vue:56` → `origin+'/payment/result'` | root | **No** | Forward `/payment/` |
| `AffiliateView.vue:167` `/register?aff=`, `PromoCodesView.vue:670` `/register?promo=` | root | **No** | Forward `/register` (effectively dead for GateX; see section 10) |
| `PaymentView.vue:480-482,846,1073` send origin to the backend | root | **No** | Backend returns paths (next table) |
| `KeysView.vue:2046`, `UseKeyModal.vue:740` origin as gateway URL | gateway | n/a (correct) | — |

No service worker, `new Worker` or CSS `url(/…)` was found.

**Backend-generated SPA links:**

| Kind | Where |
|---|---|
| OAuth frontend callbacks | `auth_linuxdo_oauth.go:42-43`, `auth_oidc_oauth.go:44-45`, `auth_dingtalk_oauth.go:62-63`, `auth_wechat_oauth.go:35-36,44`, `auth_email_oauth.go:30,107`, `config.go:481,2248,2286,2303`, `setting_service.go:285,291,296`, `setting_parse.go:116`, `admin/setting_handler_update.go:1082,1125` |
| Admin Gemini OAuth | `admin/gemini_oauth_handler.go:129` (`/auth/callback`) |
| Payment | `payment_resume_service.go:21`, `payment_order.go:799-830` (`/purchase`), `wxpay.go:32`, `auth_wechat_oauth.go:1298-1301` |
| Email | `auth_service.go:1588` (`/reset-password`) |
| MCP OAuth | `mcp_oauth_handler.go:110` (`/oauth/mcp/authorize`) |

**Forward list** (Go 302 to `/console…`). These are upstream's public routes from `router/index.ts:23-186`, plus admin:
- `/auth/`, `/payment/`, `/purchase`, `/orders`
- `/reset-password`, `/forgot-password`, `/email-verify`, `/register`
- `/setup` (exact match; `/setup/` is the API bypass, `embed_on.go:372`)
- `/oauth/mcp/authorize`, `/key-usage`, `/legal/`, `/home`, `/model-plaza`
- `/admin`, `/admin/`

The new app must not own any of these prefixes.

---

## 2. Shared session

**Upstream facts:**
- Keys: `auth_token`, `refresh_token`, `token_expires_at` (absolute milliseconds), `auth_user` (JSON `User`, needs at least `id` and `role`). See `stores/auth.ts:17-20`, `api/auth.ts:74-92,143`.
- A session is restored only if `auth_token` and `auth_user` both exist (`stores/auth.ts:116`). That check runs once, on the first navigation (`router/index.ts:811-815`).
- Refresh: `POST /api/v1/auth/refresh {refresh_token}` with a rotating one-time token (`tokenRefresh.ts:145-149`).
- The refresh token is written last and acts as the commit marker (`:127-132`).
- Tabs are serialised by the Web Lock `sub2api-auth-token-refresh` (`:9`, `:200-201`). A tab adopts a peer's refreshed pair only if the user id still matches (`:74`, `:155-163`).
- A proactive refresh runs 120 s before expiry (`stores/auth.ts:23,174-194`).
- There is no `storage`-event listener anywhere (grep for `'storage'` found none).
- `/auth/me` is polled every 60 s (`:22,147-157`).
- Logout revokes the refresh token through `/auth/logout` (`api/auth.ts:204-217`).

**What the new app writes after `select-team`:**
1. Call `GET /api/v1/auth/me` with the new access token.
2. Write `auth_token`, then `token_expires_at` (`Date.now()+expires_in*1000`), then `auth_user` (the `/auth/me` result without `run_mode`, mirroring `stores/auth.ts:445`).
3. Write `refresh_token` last.

Its own state goes in `gatex:session` (`{session_token, user, memberships}`) and `gatex:member`. It never writes `theme` or `sub2api_locale` (`main.ts:26`, `i18n/index.ts:7`).

**Copy `api/tokenRefresh.ts` unchanged** (229 lines; it depends only on `url.ts` and the `ApiResponse` type). Keeping the same lock name means the two apps coordinate refreshes with each other.

**Enforcing admin-only on `/console/`:**
- Upstream's client guard only blocks admin routes (`router/index.ts:910-913`). A team member could still use `/console/keys`, `/console/dashboard` and the rest.
- A server-side guard is not feasible. Document requests carry no token, because the token lives in localStorage and I found no auth cookie in the client. The console assets are public open-source code anyway.
- So enforce it with `/gatex/console-guard.js`, which ships in `gatex-web/public` and runs before upstream's module script:
  - No `auth_token`, or `auth_user` is unreadable: `location.replace('/login?redirect='+path)`.
  - `role !== 'admin'`: `location.replace('/403?from=console')`.
  - Allowlist: `/console/{setup,auth/,payment/,legal/,key-usage,reset-password,email-verify}`.
- The new app's login accepts `redirect` values that start with `/console/` and sends them with `location.assign`.

---

## 3. Token port

`gatex-web/src/theme/tokens.ts` is a verbatim copy of AIStack's `palette` and `fontScale` (`tokens.ts:6-104,122-126`). It is the single source for Tailwind and Chart.js.

```ts
// gatex-web/tailwind.config.ts
import { palette as p, fontScale as f } from './src/theme/tokens'
const fs = (k: keyof typeof f) => [`${f[k].size}px`, { lineHeight: `${f[k].lineHeight}px` }]
export default { content: ['./index.html','./src/**/*.{vue,ts}'], darkMode: 'class',
  theme: { extend: {
    colors: { brand: p.primary, info: p.info, ink: p.neutral, success: p.success,
      warning: p.warning, danger: p.danger,
      border: 'var(--border)', 'border-strong': 'var(--border-primary)',
      canvas: 'var(--bg)', 'canvas-hover': 'var(--bg-hover)', surface: 'var(--surface)',
      fg: 'var(--text)', 'fg-muted': 'var(--text-muted)', icon: 'var(--icon)' },
    borderRadius: { sm:'2px', DEFAULT:'4px', md:'4px', lg:'6px', xl:'4px', full:'9999px' },
    fontSize: { caption: fs('caption'), body: fs('body'), emphasis: fs('emphasis') },
    boxShadow: { card:'0 1px 2px 0 rgb(27 33 39 / 0.04)', modal:'0 6px 16px rgb(17 20 24 / 0.08)' },
    fontFamily: { sans:['"Inter"','"PingFang SC"','"Microsoft YaHei"','system-ui','sans-serif'],
                  mono:['"JetBrains Mono"','Menlo','monospace'] },
    spacing: { sidebar:'240px', logo:'54px', topbar:'48px', 'ctl-sm':'24px', ctl:'30px',
               'ctl-lg':'40px', th:'36px', tr:'48px' },
    width: { 'drawer-sm':'400px', drawer:'600px', 'drawer-lg':'960px',
             'modal-sm':'400px', modal:'520px', 'modal-lg':'720px' },
  } } }
```

```css
/* src/styles/tokens.css (values = AIStack globals.css:21-36) */
:root { --bg:#f6f7f9; --bg-hover:#edeff2; --surface:#fff; --surface-2:#edeff2;
  --border:rgba(197,203,211,.5); --border-primary:rgba(17,20,24,.15);
  --text:#111418; --text-muted:#5f6b7c; --icon:#4a5562; --brand:#2d72d2;
  --scrollbar-thumb:rgba(17,20,24,.16); --page-size-default:20; }
/* html.dark { …AIStack globals.css:38-55… }  — left commented out for the MVP */
html { font-size:13px; line-height:20px; color:var(--text); background:var(--bg); }
```

The shadow and size values come from `tailwind.config.ts:38-46` and `design-system.md:206,234`.

**Fonts:**
- Fact: AIStack never loads Inter. It only declares the family name (`globals.css:13`), with no `@font-face` or `next/font`.
- Recommendation: bundle `@fontsource-variable/inter` so it is served from our own origin, which `font-src 'self'` already allows (`config.go:38`). `unicode-range` means only the Latin file downloads. Do not bundle PingFang SC; use the system font with a YaHei fallback.

**Keeping dark mode possible:**
- Components use the semantic classes (`bg-surface`, `text-fg`, `border-border`) for surfaces and text, never raw `ink-*`.
- Strip upstream's teal `dark:` classes while restyling.
- Dark mode later is then a `html.dark` variable block plus a toggle.

---

## 4. Component plan

Upstream common components are 39 files, about 8.2k lines (`wc -l components/common/*`). Coupling below was found by grepping imports.

| Component | Source | Work needed | Lines (approx.) | AIStack reference |
|---|---|---|---|---|
| DataTable | copy `common/DataTable.vue` (1152) + `types.ts` | 36 px header / 48 px rows, remove 33 `dark:` classes, keep `@tanstack/vue-virtual` (`:267`) and `t()` | 1150 | `ui/DataTable.tsx` |
| Pagination | copy (247) + `composables/usePersistedPageSize.ts` (33) + `utils/tablePreferences.ts` (73) | default page size 20, 24 px controls | 350 | DataTable footer |
| Select | copy (639) | two scoped style blocks, 30 px trigger | 640 | antd Select look |
| DateRangePicker → RangePicker | copy (438) | add presets (today / 7d / 30d / this month) | 500 | `ui/RangePicker.tsx` (362) |
| BaseDialog → Modal | copy (167) | port the `.modal-overlay` and `.modal-content` global classes; widths 400/520/720 | 200 | `ui/Modal.tsx` (200) |
| ConfirmDialog, Input, TextArea, Toggle, SearchInput, Skeleton, LoadingSpinner, StatusBadge, HelpTooltip→Tooltip | copy | restyle only; Input/TextArea/Toggle/SearchInput/Skeleton/StatusBadge/HelpTooltip have no store or i18n imports | 700 | — |
| EmptyState, StatCard | copy (80, 81) | restyle | 160 | `ui/EmptyState.tsx`, `ui/StatCard.tsx` |
| Toast → Feedback | copy (153) | decouple from `useAppStore` (`Toast.vue:82`) into the `ui` store | 200 | `ui/Feedback.tsx` |
| Button | **new**; upstream has only global `.btn*` classes (`style.css:73-165`) | sizes 24/30/40, variants primary/default/danger/link | 80 | antd button tokens |
| Dropdown / Menu | new | used by the "more" menu and the switcher | 140 | — |
| Drawer | new (upstream has none) | widths 400/600/960, 48 px header, 200 ms slide | 160 | `design-system.md:206` |
| QueryFilter | new | fields grid; order: reset → more → search | 300 | `ui/QueryFilter.tsx` (656) |
| PageHeader (+ TabBar) | new | back / scope / tabs / primary action | 150 | `ui/PageHeader.tsx` (189) |
| Page | new | `px-5 py-4` | 40 | `ui/Page.tsx` (41) |
| RowActions | new | one inline action + "more" | 80 | DataTable action column |
| AppSidebar, TopBar, TeamSwitcher | new | 240 px sidebar / 54 px logo strip / 48 px top bar; team tree from `team.path` | 550 | `WorkspaceSidebar.tsx`, `SidebarSection.tsx`, `TopBar.tsx`, `ContextSwitcher.tsx` (208) |

**Do not copy** (tied to upstream stores, APIs or features):
- AnnouncementBell / AnnouncementPopup (`stores/announcements`)
- GroupBadge, GroupOptionItem, GroupSelector (`stores/app`, peak-rate)
- SubscriptionProgressMini, VersionBadge (`api/admin/system`)
- ProxySelector (`api/admin`), MonitorQuotaView, PlatformTypeBadge, IpGeo*, LocaleSwitcher

For the keys page, write a small new `GroupTag` instead.

**Icons:**
- Upstream uses a hand-written SVG registry (`components/icons/Icon.vue:1-25`, 151 lines) and borrows paths from `@lobehub/icons`.
- Recommendation: a `GxIcon.vue` built the same way (a name → SVG map, size follows `1em`, colour from `var(--icon)`). Seed it with the roughly 40 needed modo-icon Duotone SVGs. AIStack's guide says to prefer modo-icon (`frontend-style-guide.md:84`).
- Fallback: `@ant-design/icons-svg`, which is plain SVG data, framework-agnostic and tree-shakeable, rendered through `GxIcon`. No Vue icon component library.

---

## 5. App architecture

```
gatex-web/{index.html,package.json,pnpm-lock.yaml,.npmrc,vite.config.ts,tailwind.config.ts,tsconfig*.json,vitest.config.ts}
public/{logo.svg,gatex/console-guard.js}
src/main.ts App.vue
  theme/tokens.ts  styles/{tokens,base,components}.css  i18n/{index.ts,zh-CN.ts}
  api/{http.ts,tokenRefresh.ts(verbatim),gatexAuth.ts,keys.ts,groups.ts,usage.ts,types.ts}
  session/storage.ts        # the only module that touches localStorage keys
  stores/{session.ts,team.ts,ui.ts}
  router/{index.ts,routes.ts,guards.ts}  navigation/menu.ts
  layouts/{AuthLayout,AppLayout,AppSidebar,TopBar,TeamSwitcher}.vue
  components/{base/*,house/{Page,PageHeader,QueryFilter,Drawer,RowActions}}.vue  components/icons/GxIcon.vue
  views/{auth/{Login,SelectTeam},errors/{Forbidden,NotFound},dashboard/Dashboard,keys/{Keys,KeyFormDrawer}}View.vue
```

**Routes:**
- `meta: { titleKey, access: 'public'|'session'|'member', roles?: Role[], layout: 'auth'|'app' }`, where `Role = 'platform_admin'|'team_admin'|'team_member'`.
- Guard order:
  1. Restore from storage once.
  2. `public` passes.
  3. No session: `/login?redirect=`.
  4. `member` access with no `auth_token`: `/select-team`.
  5. Roles not met: `/403`.
- Role sources: `platform_admin` is `auth_user.role==='admin'`; team roles come from `gatex:member.role`.

**Stores:**
- `session`: human user, `session_token`, memberships, login and logout, the 120 s proactive-refresh timer, and a `storage` listener that reloads when the user id or member changes. Upstream has no such listener.
- `team`: current member and team, `switchTeam(member_id)`, and a tree built from `path`.
- `ui`: sidebar state, toasts, title override.

**HTTP (`http.ts`, one axios instance, `baseURL` from `/api/v1`):**
- Request side, mirroring upstream:
  - Bearer token from `auth_token`.
  - `Accept-Language: zh-CN` (`client.ts:51`).
  - A `timezone` query parameter on GETs (`client.ts:55-60`).
- Response envelope is `{code,message,data}` (`types/index.ts:479-483`). `code===0` unwraps to `data` (`client.ts:92-96`). Otherwise reject with `{status,code,message,reason,metadata,retry_after_seconds}` (`client.ts:98-105,264-273`).
- Lists come back as `{items,total,page,page_size,pages}` (`types/index.ts:491-497`).
- On 401:
  - From a `/gatex/auth/*` call: clear everything and go to `/login`.
  - Otherwise: run `refreshAuthTokens` and retry once.
    - If the refresh fails with 0, 429 or 5xx, show the error and keep the session (as in `client.ts:210-219`).
    - If it fails with a 4xx, clear the four keys, call `select-team(member_id)` once silently, and if that also fails go to `/select-team`.
- `gatexAuth.ts` is the only file that knows the provisional gatex contract.

**Menu:**
`{ key, labelKey, icon, to?: RouteLocationRaw, href?: \`/console/${string}\`, roles?, children? }`. Entries with `href` render as plain `<a>` (a full page load into the other app) and are shown only to `platform_admin`. Examples: "上游控制台 → 账号", which links to `/console/admin/accounts`.

**i18n readiness:**
- Install vue-i18n with one `zh-CN` messages file, using the same runtime-only alias as upstream for CSP (`vite.config.ts:96-99`).
- Copied components keep their `t()` calls; the keys they use go into `zh-CN.ts`.
- Route titles and menu labels are keys, not text.

---

## 6. MVP page list

| Route | Components | API calls (upstream file to mirror) |
|---|---|---|
| `/login` (public, auth layout) | Input, Button, Feedback | `POST /gatex/auth/login` (new) |
| `/select-team` (session) | list or tree, Button | `POST /gatex/auth/select-team`, then `GET /auth/me` (`api/auth.ts:195-197`) |
| layout shell | AppSidebar, TeamSwitcher, TopBar, Dropdown | `GET /gatex/auth/me`; logout calls `POST /auth/logout` (`api/auth.ts:204-217`) and then `/gatex/auth/logout` |
| `/403`, `/:pathMatch(.*)*` | EmptyState, Button | — |
| `/dashboard` (member) | Page, PageHeader, StatCard ×4 | `getDashboardStats` → `/usage/dashboard/stats` (`api/usage.ts:260`) |
| `/keys` (member) — reference implementation of the house pattern (top-bar title, `DataTable` + `QueryFilter` with the primary action 新建 in its `#extra` slot, inline action + "more") | Page, PageHeader (scope text only), QueryFilter (search, status, group; `#extra`: 新建), DataTable, Pagination (20), RowActions (inline 编辑; more: 启用/停用, 删除), KeyFormDrawer (600), ConfirmDialog, GroupTag | `list` (`api/keys.ts:17-36`), `create` (`:60-99`), `update` (`:109`), `toggleStatus` (`:156`), `deleteKey` (`:145`), `getAvailable` → `/groups/available` (`api/groups.ts:16`) |

---

## 7. Build and CI

**Lockfile:** use a separate `gatex-web/pnpm-lock.yaml` and **no** root `pnpm-workspace.yaml`. A workspace root would make pnpm resolve `frontend/` against the root lockfile, which would break upstream's `frontend/pnpm-lock.yaml` installs (`Dockerfile:32-34`, `backend-ci.yml:59-62`, `release.yml:97-99`). Pin pnpm 9 to match `deploy/Dockerfile:25`.

**Makefile:**
- `build-frontend` runs `build-console` then `build-gatex-web`.
- `build-console` is `pnpm --dir frontend run build --base=/console/` followed by `grep -q '/console/assets/' backend/internal/web/dist/index.html`.
- `build-gatex-web` is `pnpm --dir gatex-web run build`.
- `test-frontend` also runs the gatex-web lint, typecheck and vitest.

**Dockerfile:**
- `:44` becomes `pnpm run build --base=/console/`.
- Add a `gatex-web-builder` stage (copy `package.json` and the lockfile, install, copy `gatex-web/`, build).
- After `:84`, add `COPY --from=gatex-web-builder /app/backend/internal/web/gatexdist ./internal/web/gatexdist`.
- `deploy/Dockerfile` gets the same changes at `:38` and `:68`.

**`release.yml`:** `:100` gets `--base=/console/`. Add a gatex-web build and a `gatex-web-dist` artifact at `:102-105`, and download it at `:131-133`.

**New workflow** `.github/workflows/gatex-web-ci.yml` (a new file, so no merge conflict):
- gatex-web lint, typecheck, vitest and build.
- `go build -tags embed ./cmd/server`.
- A route-drift check that compares upstream top-level public paths (`router/index.ts`) against the forward list.

**Ignore files:**
- `.gitignore`: add `backend/internal/web/gatexdist/*` and `!…/.keep`, modelled on `:101-104`.
- `.dockerignore`: add `gatex-web/node_modules/`. The existing `node_modules/` pattern at `:36` only matches the root.

**`go build` with missing dist directories:**
- Without `-tags embed` (the default in `backend/Makefile:7`), `embed_off.go` is used and nothing is required.
- With `-tags embed`, a missing directory is a compile error ("no matching files"). That is why `gatexdist/.keep` must be tracked.
- Fact: upstream's `dist/.keep` is anticipated by `.gitignore:99-104` but is **not tracked** in this checkout (`git ls-files` shows nothing). So `-tags embed` without a frontend build already fails today.

---

## 8. Upstream hook inventory (zero files under `frontend/`)

| File | Change | Lines |
|---|---|---|
| `backend/internal/server/router.go:75` | `web.NewFrontendServer` → `web.NewGateXFrontendServer` | 1 |
| `.gitignore` | gatexdist rules | +4 |
| `.dockerignore` | `gatex-web/node_modules/` | +1 |
| `Makefile` | console base flag, gatex-web targets, tests | about +12 |
| `Dockerfile` | `--base`, new stage, COPY | about +15 |
| `deploy/Dockerfile` | same | about +15 |
| `.github/workflows/release.yml` | `--base`, second build and artifact | about +12 |

Everything else is new files: `backend/internal/web/gatex_*.go` (plus tests), `gatexdist/.keep`, `gatex-web/**`, `gatex-web-ci.yml`.

---

## 9. Work breakdown

| Slice | Owns | Depends on | Acceptance checks |
|---|---|---|---|
| **S1 Go dual serving** | `backend/internal/web/gatex_*.go` + tests, `gatexdist/.keep`, `router.go:75`, `.gitignore` | — | `go build ./...` (no tags) and `go build -tags embed` with only `.keep` both pass; the second runs in degraded mode. Unit table test for the forward list. Embed test: `/console` gives 301; `/console/admin/accounts` gives console `index.html`; `/console/assets/x-12345678.js` is immutable; `/keys` gives the new app's `index.html`; `/payment/result?x=1` gives a 302 to `/console/payment/result?x=1`; `/api/*` is bypassed. `data/public/console/logo.svg` overrides. |
| **S2 Build/CI** | `Makefile`, `Dockerfile`, `deploy/Dockerfile`, `release.yml`, `gatex-web-ci.yml`, `.dockerignore` | S1 paths, S3 `package.json` | `make build-frontend`; the grep finds `/console/assets/`; `docker build` works; `git diff --quiet v0.2.24 -- frontend/` |
| **S3 Scaffold, tokens, base components** | `gatex-web/` config files, `src/{theme,styles,i18n,components/base,components/icons}`, `public/logo.svg` | — | typecheck and vitest pass; a token showcase page shows 13/20 text, 4 px radius, 30 px controls |
| **S4 Session, HTTP, router, layout** | `src/{api/http.ts,api/tokenRefresh.ts,api/gatexAuth.ts,session,stores,router,navigation,layouts}`, `views/{auth,errors}`, `public/gatex/console-guard.js` | S3; backend contract (mock until it exists) | An admin logs in at `/`, opens `/console/admin/accounts` and is already authenticated. A team member opening `/console/` is sent to `/403`. Anonymous `/console/keys` goes to `/login?redirect=…`. A refresh race between the two apps does not log anyone out (shared lock). Refreshing a deep link works in both apps. Switching team in one tab reloads the other new-app tabs. |
| **S5 House components and pages** | `src/components/house/*`, `views/{dashboard,keys}`, `api/{keys,groups,usage}.ts` | S3, S4 | `/keys` list, filter (reset → more → search), page size 20, create/edit drawer at 600 px, one inline action + "more", delete confirm; dashboard stats show |

---

## 10. Risks and questions for the orchestrator

1. **Platform-admin identity.** Does a platform admin need a team membership to get an upstream JWT? After first-run setup, `SetupWizardView.vue:670` sends the admin to `/login`, which is now the gatex login. The backend contract must let that admin log in.
2. **Refresh compatibility.** `select-team` must return a refresh token that upstream's `/api/v1/auth/refresh` accepts (`tokenRefresh.ts:145`). Otherwise console sessions die when the access token expires.
3. **Team switch with a console tab open.** The console tab's refresh fails with `AUTH_SESSION_CHANGED` (`client.ts:199-207`) and its UI stays stale until reload. Accept this, or have the guard script also listen for storage events (it can do so without editing upstream).
4. **Logout from the console.** It clears the four keys but leaves `gatex:session`, so the user lands on `/select-team`. Recommendation: accept this for the MVP, or revoke the gatex session when the new app sees the keys vanish. Needs a decision.
5. **Upstream user features become unreachable for team members.** This covers payments, affiliate and promo `/register` links, and OAuth login. Confirm this is intended.
6. **The console guard is UX only.** The API `adminAuth` is the actual security boundary.
7. **modo-icon.** Its SVG source and licence must be available for extraction.
8. **Two inferences to verify in S2.** That `pnpm run build --base=…` appends the flag to `vite build`, and that Vite rewrites `/logo.svg` in `index.html`. If either fails, use explicit `pnpm exec vue-tsc -b && pnpm exec vite build --base=/console/`.
9. **Route drift.** New upstream public routes must be added to the forward list. The CI drift check covers this.
10. **Coupling to private fields.** S1 builds `FrontendServer` from its unexported fields (`embed_on.go:38-45`). An upstream rename breaks compilation loudly, which is the intended way to detect it.

## Files to start from
- `/Users/qqz/work/ai-workspace/DIG/GateX/backend/internal/web/embed_on.go`
- `/Users/qqz/work/ai-workspace/DIG/GateX/backend/internal/server/router.go`
- `/Users/qqz/work/ai-workspace/DIG/GateX/frontend/src/api/client.ts`
- `/Users/qqz/work/ai-workspace/DIG/GateX/frontend/src/api/tokenRefresh.ts`
- `/Users/qqz/work/ai-workspace/DIG/GateX/frontend/src/stores/auth.ts`
- `/Users/qqz/work/ai-workspace/DIG/GateX/frontend/src/router/index.ts`
- `/Users/qqz/work/ai-workspace/DIG/AIStack/aistack-tcl/frontend/src/theme/tokens.ts`
- `/Users/qqz/work/ai-workspace/DIG/AIStack/aistack-tcl/frontend/src/app/globals.css`

---

## 编排裁决（2026-11-21）

1. **根字号**：不改 `html` 的字号，13px/20px 放在 `body` 上（AIStack 本身也没有改根字号）。
2. **控制台守卫放行名单**（修订第 2 节）：非管理员和匿名访问者只能进入无需管理员会话也必须可用的页面：`setup`、`auth/`、`legal/`、`key-usage`、`reset-password`、`forgot-password`、`email-verify`、`oauth/mcp/authorize`、`payment/`。`register`、`purchase`、`orders`、`home`、`model-plaza` 不放行。按路径段边界匹配。Go 的转发名单不变。
3. **守卫覆盖前端路由跳转**：除页面加载外，还要在 `pushState`、`replaceState`、`popstate` 时检查。守卫只是界面层拦截，安全边界仍是后端管理接口鉴权。
4. **浮层**：统一的浮层栈管理层叠顺序、Esc 和滚动锁。
5. **窄屏**：768px 以下侧栏改为抽屉式。
