/**
 * Mock of the GateX team API (`/gatex/team/*`, `/gatex/admin/members/:id/mint`). Shapes, reasons, status
 * codes and rules mirror backend/internal/gatex/httpapi (dto.go, handlers_team.go, errors.go) and
 * teamsvc (actor.go, teams.go, members.go, balance.go, groups.go) and usage/usage.go.
 *
 * Triggers for the awkward outcomes (a team whose CODE contains the word, or a member e-mail):
 *  - `pending`: group / status changes and member creation answer 202 GATEX_PROJECTION_PENDING;
 *  - `failing`: group changes answer 500 GATEX_REVOCATION_OPEN, deletion 500 GATEX_PURGE_INCOMPLETE,
 *    both with a `failed[]` report.
 */
import { GROUPS, keysOf } from './userData'
import { people, teams as seedTeams } from './seed'
import type {
  CreateMemberResult,
  GrantResult,
  LedgerRow,
  MemberKey,
  MemberRole,
  MemberRow,
  MemberStatus,
  MemberView,
  PaginatedResponse,
  PersonInfo,
  RowFailure,
  TeamGroup,
  TeamNode,
  TeamUsageResult,
  TransferRow,
  UsageMetrics
} from '../types'

export class MockReply {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>
  ) {}
}

export interface TeamActor {
  memberId: number
  nativeId: number
  platform: boolean
  role: MemberRole
  teamId: number
}

export interface TeamCtx {
  actor: (config: Req) => TeamActor
  fail: (status: number, reason: string, message: string, data?: unknown) => never
  pending: (data: unknown) => MockReply
}

interface Req {
  url?: string
  headers: unknown
  params?: unknown
}
type Handler = (config: Req, body: unknown) => unknown

interface MTeam extends TeamNode {
  deleted: boolean
}
interface MPerson extends PersonInfo {}
interface MMember extends MemberRow {
  /** Soft-deleted after a team purge: no list shows it, its usage is the unlisted bucket. */
  purged?: boolean
}

const NOW = () => new Date().toISOString()
const DAY = 86400000

let teams: MTeam[] = []
let persons: MPerson[] = []
let members: MMember[] = []
let grants: TeamGroup[] = []
let balances = new Map<number, number>()
let ledger: Array<TransferRow & { key?: string; actorNative: number; sig: string }> = []
let seq = { team: 100, person: 100, member: 100, ledger: 1 }

const nativeOf = (memberId: number) => 1000 + memberId

export function resetTeamData(): void {
  const iso = new Date(Date.now() - 30 * DAY).toISOString()
  teams = Object.values(seedTeams).map((t) => ({
    id: t.id,
    code: t.code,
    name: t.name,
    parent_id: t.id === 1 ? null : Number(t.path.split('/').filter(Boolean).slice(-2)[0]),
    kind: t.id === 1 ? 'root' : 'business',
    status: 'active',
    path: t.path,
    depth: t.path.split('/').filter(Boolean).length - 1,
    created_at: iso,
    updated_at: iso,
    deleted: false
  }))
  persons = people.map((p) => ({
    id: p.id,
    email: p.email,
    display_name: p.display_name,
    status: 'active',
    must_change_password: p.must_change_password,
    last_login_at: new Date(Date.now() - p.id * 3600_000).toISOString()
  }))
  members = people.flatMap((p) =>
    p.members.map((m) => ({
      id: m.member_id,
      team_id: m.team_id,
      gatex_user_id: p.id,
      role: m.role,
      status: 'active' as MemberStatus,
      native_user_id: nativeOf(m.member_id),
      created_at: iso,
      updated_at: iso
    }))
  )
  // Extra people who cannot log in: they only fill the lists.
  const extra: Array<[number, string, string, number, MemberRole, MemberStatus]> = [
    [10, 'carol@gatex.dev', 'Carol', 3, 'team_member', 'active'],
    [11, 'dave@gatex.dev', 'Dave', 2, 'team_member', 'active'],
    [12, 'erin@gatex.dev', 'Erin', 4, 'team_member', 'disabled'],
    [13, 'frank@gatex.dev', 'Frank', 3, 'team_member', 'removed'],
    [14, 'gone@gatex.dev', 'Gone', 3, 'team_member', 'removed']
  ]
  for (const [id, email, name, teamId, role, status] of extra) {
    persons.push({ id, email, display_name: name, status: 'active', must_change_password: false })
    members.push({ id: id, team_id: teamId, gatex_user_id: id, role, status, native_user_id: nativeOf(id), created_at: iso, updated_at: iso, purged: id === 14 })
  }
  grants = [
    { team_id: 1, group_id: 1, granted_by_member_id: null, created_at: iso },
    { team_id: 1, group_id: 2, granted_by_member_id: null, created_at: iso },
    { team_id: 1, group_id: 3, granted_by_member_id: null, created_at: iso },
    { team_id: 2, group_id: 1, granted_by_member_id: 1, created_at: iso },
    { team_id: 2, group_id: 2, granted_by_member_id: 1, created_at: iso },
    { team_id: 4, group_id: 1, granted_by_member_id: 1, created_at: iso }
  ]
  balances = new Map([
    [nativeOf(1), 1000],
    [nativeOf(2), 500],
    [nativeOf(3), 200],
    [nativeOf(4), 50],
    [nativeOf(10), 12.5],
    [nativeOf(11), 0]
  ])
  ledger = []
  seq = { team: 100, person: 100, member: 100, ledger: 1 }
}
resetTeamData()

/** The people of the mock (gatex_users) for the platform admin routes in adminData.ts. */
export const mockPersons = (): PersonInfo[] => persons

const team = (id: number) => teams.find((t) => t.id === id && !t.deleted)
const liveTeams = () => teams.filter((t) => !t.deleted)
const inScope = (scope: string, path: string) => path.startsWith(scope)
const person = (id: number) => persons.find((p) => p.id === id)!
const memberById = (id: number) => members.find((m) => m.id === id)

/** Every membership of a person in live teams (any status), by team path: GET /gatex/admin/users/:id/memberships. */
export const mockMembershipsOf = (personId: number): MemberView[] =>
  members
    .filter((m) => m.gatex_user_id === personId && team(m.team_id))
    .sort((a, b) => (team(a.team_id)!.path < team(b.team_id)!.path ? -1 : team(a.team_id)!.path > team(b.team_id)!.path ? 1 : a.id - b.id))
    .map(view)

function chainActive(t: MTeam): boolean {
  return t.path
    .split('/')
    .filter(Boolean)
    .every((id) => team(Number(id))?.status === 'active')
}

function view(m: MMember): MemberView {
  const t = team(m.team_id) ?? teams.find((x) => x.id === m.team_id)!
  const p = person(m.gatex_user_id)
  const eff = m.status !== 'active' ? m.status : chainActive(t) && p.status === 'active' ? 'active' : 'disabled'
  const { deleted: _d, ...tn } = t
  void _d
  return { ...m, person: p, team: tn, effective_status: eff, balance: balances.get(m.native_user_id) ?? 0 }
}

const isPlatformRow = (m: MMember) => m.team_id === 1 && m.role === 'team_admin'

function paginate<T>(rows: T[], q: Record<string, string>): PaginatedResponse<T> {
  const num = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : NaN)
  const page = num(q.page) > 0 ? num(q.page) : 1
  const size = num(q.page_size) > 0 ? Math.min(num(q.page_size), 100) : 20
  return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, page_size: size, pages: Math.max(1, Math.ceil(rows.length / size)) }
}

const q = (c: Req) => (c.params ?? {}) as Record<string, string>
const idOf = (c: Req, after: string): number => {
  const m = new RegExp(`/${after}/(\\d+)`).exec(String(c.url))
  return Number(m?.[1])
}

const CODE = /^[a-z][a-z0-9_-]{1,63}$/

function failedRows(teamId: number, exposed: boolean): RowFailure[] {
  return members
    .filter((m) => m.team_id === teamId && m.status !== 'removed')
    .slice(0, 2)
    .map((m) => ({
      member_id: m.id,
      native_user_id: m.native_user_id,
      reason: exposed ? 'REVOCATION_NOT_CONTAINED' : 'PROJECTION_FAILED',
      disabled: !exposed,
      exposed
    }))
}

/** Deterministic usage per member row. Carol has requests but no billed rows (cost 0). */
function metricsOf(memberId: number): UsageMetrics & { cost: number } {
  const n = (memberId * 37) % 11 + 1
  const requests = n * 120
  const input = requests * 400
  const output = requests * 120
  const cc = memberId % 3 === 0 ? requests * 10 : 0
  const cr = requests * 30
  return {
    requests,
    input_tokens: input,
    output_tokens: output,
    cache_creation_tokens: cc,
    cache_read_tokens: cr,
    total_tokens: input + output + cc + cr,
    cost: memberId === 10 ? 0 : +(requests * 0.0123).toFixed(4)
  }
}
const zero = (): UsageMetrics => ({ requests: 0, input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0, total_tokens: 0 })
const addM = (a: UsageMetrics, b: UsageMetrics): UsageMetrics => ({
  requests: a.requests + b.requests,
  input_tokens: a.input_tokens + b.input_tokens,
  output_tokens: a.output_tokens + b.output_tokens,
  cache_creation_tokens: a.cache_creation_tokens + b.cache_creation_tokens,
  cache_read_tokens: a.cache_read_tokens + b.cache_read_tokens,
  total_tokens: a.total_tokens + b.total_tokens
})
const pickMetrics = (m: UsageMetrics): UsageMetrics => ({
  requests: m.requests,
  input_tokens: m.input_tokens,
  output_tokens: m.output_tokens,
  cache_creation_tokens: m.cache_creation_tokens,
  cache_read_tokens: m.cache_read_tokens,
  total_tokens: m.total_tokens
})

export function teamRoutes(ctx: TeamCtx): Record<string, Handler> {
  const fail: TeamCtx['fail'] = ctx.fail

  /** RequireTeamAdmin + scope: members of the team role never reach the handlers. */
  const admin = (c: Req) => {
    const a = ctx.actor(c)
    if (!a.platform && a.role !== 'team_admin') fail(403, 'GATEX_NOT_TEAM_ADMIN', 'team administrator required')
    const own = team(a.teamId)!
    return { a, scope: a.platform ? '/1/' : own.path, own }
  }
  const scopedTeam = (c: Req, id: number) => {
    const { a, scope } = admin(c)
    const t = team(id)
    if (!t || !inScope(scope, t.path)) fail(404, 'GATEX_NOT_FOUND', 'not found')
    return { a, scope, t }
  }
  const scopedMember = (c: Req, id: number) => {
    const { a, scope } = admin(c)
    const m = memberById(id)
    const t = m && team(m.team_id)
    if (!m || !t || !inScope(scope, t.path) || (!a.platform && isUpstreamAdmin(m))) fail(404, 'GATEX_NOT_FOUND', 'not found')
    return { a, m }
  }
  const target = (c: Req, id: number) => {
    const r = scopedMember(c, id)
    if (r.a.memberId === r.m.id && !r.a.platform) fail(403, 'GATEX_SELF_TARGET', 'you cannot target yourself')
    return r
  }
  const isUpstreamAdmin = (m: MMember) => people.some((p) => p.upstream_role === 'admin' && p.members.some((x) => x.member_id === m.id))
  const holder = (m: MMember) => isUpstreamAdmin(m) && isPlatformRow(m)

  const toTeam = (t: MTeam): TeamNode => {
    const { deleted: _d, ...rest } = t
    void _d
    return rest
  }

  const range = (c: Req) => {
    const p = q(c)
    const day = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : /^\d{4}-\d{2}-\d{2}T/.test(s) ? Date.parse(s) : NaN)
    if (!p.start && !p.end) return { start: Date.now() - 30 * DAY, end: Date.now() }
    if (!p.start || !p.end) fail(400, 'GATEX_INVALID_REQUEST', 'start and end go together')
    const start = day(p.start)
    let end = day(p.end)
    if (Number.isNaN(start)) fail(400, 'GATEX_INVALID_REQUEST', 'invalid start')
    if (Number.isNaN(end)) fail(400, 'GATEX_INVALID_REQUEST', 'invalid end')
    if (/^\d{4}-\d{2}-\d{2}$/.test(p.end)) end += DAY
    if (end <= start) fail(400, 'GATEX_INVALID_RANGE', 'end must be after start')
    if (end - start > 93 * DAY) fail(400, 'GATEX_RANGE_TOO_LARGE', 'the time range exceeds 93 days')
    return { start, end }
  }

  /**
   * from / to are NATIVE user ids (teamsvc/balance.go TransferView). An id outside the viewer's scope (or not a
   * GateX member at all) is masked: null plus the matching *_external flag.
   */
  const transferRows = (rows: typeof ledger, c: Req, a: TeamActor, scopePath: string) => {
    const p = q(c)
    let out = rows
    if (p.from) out = out.filter((r) => Date.parse(r.created_at) >= Date.parse(p.from))
    if (p.to) out = out.filter((r) => Date.parse(r.created_at) < Date.parse(p.to) + (/^\d{4}-\d{2}-\d{2}$/.test(p.to) ? DAY : 0))
    const visible = (nid: number | null): boolean => {
      if (nid === null) return true
      const m = memberOfNative(nid)
      if (!m) return false
      return a.platform || inScope(scopePath, team(m.team_id)?.path ?? '')
    }
    const mask = out
      .slice()
      .sort((x, y) => y.id - x.id)
      .map(({ key: _k, actorNative: _a, sig: _s, ...r }) => {
        void _k
        void _a
        void _s
        return {
          ...r,
          from: r.from !== null && visible(r.from) ? r.from : null,
          to: r.to !== null && visible(r.to) ? r.to : null,
          from_external: r.from !== null && !visible(r.from),
          to_external: !visible(r.to)
        }
      })
    return paginate(mask, p)
  }

  const memberOfNative = (nid: number) => members.find((m) => m.native_user_id === nid)

  function movement(c: Req, body: Record<string, unknown>, kind: 'transfer' | 'reclaim' | 'mint', memberId: number): LedgerRow {
    const { a, m } = kind === 'mint' ? { a: ctx.actor(c), m: memberById(memberId) } : target(c, memberId)
    if (!m) fail(404, 'GATEX_NOT_FOUND', 'not found')
    const amount = body.amount
    if (typeof amount !== 'number' || !(amount > 0) || amount > 1e9) fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request: amount')
    if (Math.abs(Math.round(amount * 1e8) - amount * 1e8) > 1e-3) fail(400, 'GATEX_INVALID_AMOUNT', 'invalid amount')
    const notes = String(body.notes ?? '').trim()
    if (notes.length > 500) fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request: notes')
    const hdr = (c.headers as { get?: (n: string) => unknown; [k: string]: unknown })
    const key = String((typeof hdr.get === 'function' ? hdr.get('Idempotency-Key') : undefined) ?? hdr['Idempotency-Key'] ?? '').trim()
    const from = kind === 'reclaim' ? m.native_user_id : kind === 'mint' ? null : a.nativeId
    const to = kind === 'reclaim' ? a.nativeId : m.native_user_id
    const sig = `${kind}|${from}|${to}|${amount}|${notes}`
    if (key) {
      const prior = ledger.find((r) => r.key === key && r.actorNative === a.nativeId)
      if (prior) {
        if (prior.sig !== sig) fail(409, 'GATEX_IDEMPOTENCY_CONFLICT', 'the idempotency key was used with different parameters')
        return ledgerRow(prior, a.nativeId)
      }
    }
    if (kind !== 'mint') {
      if (a.nativeId === m.native_user_id) fail(403, 'GATEX_SELF_TARGET', 'you cannot target yourself')
      if (m.status === 'removed') fail(409, 'GATEX_INVALID_STATE', 'invalid state transition')
    }
    const bal = (id: number | null) => (id === null ? Infinity : balances.get(id) ?? 0)
    if (from !== null && bal(from) < amount) fail(409, 'GATEX_INSUFFICIENT_BALANCE', 'insufficient balance')
    if (bal(to) < 0 && bal(to) + amount < 0) fail(409, 'GATEX_RECIPIENT_BALANCE_NEGATIVE', "the recipient's balance would remain negative")
    if (from !== null) balances.set(from, +(bal(from) - amount).toFixed(8))
    balances.set(to, +(bal(to) + amount).toFixed(8))
    const row = {
      id: seq.ledger++,
      kind,
      amount,
      notes,
      created_at: NOW(),
      actor_member_id: a.memberId || null,
      from,
      to,
      actor_external: false,
      from_external: false,
      to_external: false,
      key: key || undefined,
      actorNative: a.nativeId,
      sig
    }
    ledger.push(row)
    return ledgerRow(row, a.nativeId)
  }
  const ledgerRow = (r: (typeof ledger)[number], actorNative: number): LedgerRow => ({
    id: r.id,
    kind: r.kind,
    amount: r.amount,
    notes: r.notes,
    created_at: r.created_at,
    actor_member_id: r.actor_member_id,
    from_native_user_id: r.from,
    to_native_user_id: r.to,
    actor_native_user_id: actorNative
  })

  return {
    'GET /gatex/team/teams': (c) => {
      const { a, scope } = admin(c)
      return liveTeams()
        .filter((t) => inScope(scope, t.path))
        .sort((x, y) => x.depth - y.depth || x.id - y.id)
        .map((t) => ({ ...toTeam(t), member_count: members.filter((m) => m.team_id === t.id && m.status !== 'removed' && !m.purged && (a.platform || !isUpstreamAdmin(m))).length }))
    },
    'POST /gatex/team/teams': (c, raw) => {
      const body = (raw ?? {}) as { parent_id?: number; code?: string; name?: string }
      const { t: parent } = scopedTeam(c, Number(body.parent_id))
      const code = String(body.code ?? '').trim()
      const name = String(body.name ?? '').trim()
      if (!code || code.length > 64 || !name || name.length > 100) fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request')
      if (code === 'root') fail(400, 'GATEX_RESERVED_TEAM_CODE', 'this team code is reserved')
      if (!CODE.test(code)) fail(400, 'GATEX_INVALID_TEAM_CODE', 'invalid team code')
      if (parent.depth + 1 > 8) fail(400, 'GATEX_DEPTH_EXCEEDED', 'team depth exceeds the maximum')
      if (parent.status !== 'active') fail(409, 'GATEX_TEAM_DISABLED', 'the team is disabled')
      if (liveTeams().some((t) => t.code === code)) fail(409, 'GATEX_CONFLICT', 'conflict')
      const id = seq.team++
      const created: MTeam = {
        id, code, name, parent_id: parent.id, kind: 'business', status: 'active', path: `${parent.path}${id}/`, depth: parent.depth + 1,
        created_at: NOW(), updated_at: NOW(), deleted: false
      }
      teams.push(created)
      return toTeam(created)
    },
    'GET /gatex/team/teams/:id': (c) => toTeam(scopedTeam(c, idOf(c, 'teams')).t),
    'PATCH /gatex/team/teams/:id': (c, raw) => {
      const body = (raw ?? {}) as { name?: string; status?: string }
      const { a, t } = scopedTeam(c, idOf(c, 'teams'))
      if ((body.name === undefined) === (body.status === undefined)) fail(400, 'GATEX_INVALID_REQUEST', 'provide exactly one of name or status')
      if (body.name !== undefined) {
        const name = body.name.trim()
        if (!name || name.length > 100) fail(400, 'GATEX_INVALID_NAME', 'invalid name')
        t.name = name
        t.updated_at = NOW()
        return toTeam(t)
      }
      if (body.status !== 'active' && body.status !== 'disabled') fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request: status')
      if (a.teamId === t.id && !a.platform) fail(403, 'GATEX_OWN_TEAM', 'you cannot target your own team')
      if (t.kind === 'root') fail(403, 'GATEX_ROOT_IMMUTABLE', 'operation not allowed on the root team')
      t.status = body.status
      t.updated_at = NOW()
      // handlers_team.go: a 202 GATEX_PROJECTION_PENDING carries no data (`{}`), a 200 the team.
      return t.code.includes('pending') ? ctx.pending({}) : { ...toTeam(t) }
    },
    'POST /gatex/team/teams/:id/move': (c, raw) => {
      const { a, t } = scopedTeam(c, idOf(c, 'teams'))
      if (!a.platform) fail(403, 'GATEX_PLATFORM_ONLY', 'platform administrator only')
      const { t: parent } = scopedTeam(c, Number((raw as { new_parent_id?: number })?.new_parent_id))
      if (t.kind === 'root') fail(403, 'GATEX_ROOT_IMMUTABLE', 'operation not allowed on the root team')
      if (parent.path.startsWith(t.path)) fail(400, 'GATEX_CYCLE', 'a team cannot be moved under itself or its descendant')
      const subtree = liveTeams().filter((x) => x.path.startsWith(t.path))
      const height = Math.max(...subtree.map((x) => x.depth)) - t.depth
      if (parent.depth + 1 + height > 8) fail(400, 'GATEX_DEPTH_EXCEEDED', 'team depth exceeds the maximum')
      const oldPath = t.path
      const newPath = `${parent.path}${t.id}/`
      for (const x of teams.filter((y) => y.path.startsWith(oldPath))) {
        x.path = newPath + x.path.slice(oldPath.length)
        x.depth = x.path.split('/').filter(Boolean).length - 1
        x.updated_at = NOW()
      }
      t.parent_id = parent.id
      return {}
    },
    'DELETE /gatex/team/teams/:id': (c) => {
      const { a, t } = scopedTeam(c, idOf(c, 'teams'))
      if (!a.platform) fail(403, 'GATEX_PLATFORM_ONLY', 'platform administrator only')
      if (t.kind === 'root') fail(403, 'GATEX_ROOT_IMMUTABLE', 'operation not allowed on the root team')
      if (members.some((m) => m.team_id === t.id && m.status !== 'removed')) fail(409, 'GATEX_HAS_MEMBERS', 'the team has members')
      if (liveTeams().some((x) => x.parent_id === t.id)) fail(409, 'GATEX_HAS_CHILDREN', 'the team has child teams')
      const purged = members.filter((m) => m.team_id === t.id).map((m) => m.id)
      if (t.code.includes('failing')) {
        const report = { purged: [], failed: purged.slice(0, 1).map((id) => ({ member_id: id, native_user_id: nativeOf(id), reason: 'PROJECTION_FAILED', disabled: false, exposed: false })) }
        fail(500, 'GATEX_PURGE_INCOMPLETE', 'the team purge is incomplete; run it again or reconcile', report)
      }
      t.deleted = true
      return { purged, failed: [] }
    },
    'GET /gatex/team/teams/:id/counts': (c) => {
      const { t } = scopedTeam(c, idOf(c, 'teams'))
      const sub = ['1', 'true'].includes(String(q(c).subtree))
      const rows = members.filter((m) => {
        const mt = team(m.team_id)
        return !m.purged && mt && (sub ? mt.path.startsWith(t.path) : mt.id === t.id)
      })
      const out: Record<string, number> = {}
      for (const m of rows) out[m.status] = (out[m.status] ?? 0) + 1
      return out
    },
    'GET /gatex/team/teams/:id/groups': (c) => {
      const { t } = scopedTeam(c, idOf(c, 'teams'))
      return grants.filter((g) => g.team_id === t.id)
    },
    'PUT /gatex/team/teams/:id/groups': (c, raw) => {
      const { a, t } = scopedTeam(c, idOf(c, 'teams'))
      const ids = (raw as { group_ids?: unknown })?.group_ids
      if (!Array.isArray(ids) || ids.length > 1000 || ids.some((x) => !Number.isInteger(x) || x <= 0)) fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request: group_ids')
      const want = [...new Set(ids as number[])].sort((x, y) => x - y)
      // teamsvc SetTeamGroups checks the escalation first; the store rejects unknown ids afterwards.
      if (!a.platform) {
        const held = new Set(grants.filter((g) => g.team_id === a.teamId).map((g) => g.group_id))
        if (want.some((id) => !held.has(id))) fail(403, 'GATEX_ESCALATION', "groups exceed your own team's grants")
      }
      if (want.some((id) => !GROUPS.some((g) => g.id === id))) fail(400, 'GATEX_INVALID_GROUPS', 'some groups do not exist or are deleted')
      const old = grants.filter((g) => g.team_id === t.id).map((g) => g.group_id)
      const result: GrantResult = {
        granted: want.filter((id) => !old.includes(id)),
        revoked: old.filter((id) => !want.includes(id)),
        members_synced: members.filter((m) => m.team_id === t.id && m.status !== 'removed').length,
        failed: []
      }
      if (t.code.includes('failing')) {
        result.failed = failedRows(t.id, true)
        fail(500, 'GATEX_REVOCATION_OPEN', 'a revoked grant is still active on some rows; see the report', result)
      }
      grants = grants.filter((g) => g.team_id !== t.id).concat(want.map((group_id) => ({ team_id: t.id, group_id, granted_by_member_id: a.memberId || null, created_at: NOW() })))
      return t.code.includes('pending') ? ctx.pending(result) : result
    },
    'GET /gatex/team/teams/:id/members': (c) => {
      const { a, t } = scopedTeam(c, idOf(c, 'teams'))
      const p = q(c)
      const sub = ['1', 'true'].includes(String(p.subtree))
      if (p.status && !['all', 'active', 'disabled', 'removed'].includes(p.status)) fail(400, 'GATEX_INVALID_REQUEST', 'invalid status')
      // handlers_team.go: `q` (trimmed, at most 100 characters) and `role` are validated, then applied server side.
      const query = String(p.q ?? '').trim()
      if ([...query].length > 100) fail(400, 'GATEX_INVALID_REQUEST', 'invalid q')
      if (p.role && p.role !== 'team_admin' && p.role !== 'team_member') fail(400, 'GATEX_INVALID_REQUEST', 'invalid role')
      const needle = query.toLowerCase()
      let rows = members.filter((m) => {
        const mt = team(m.team_id)
        if (!mt || !(sub ? mt.path.startsWith(t.path) : mt.id === t.id)) return false
        if (m.purged || (!a.platform && isUpstreamAdmin(m))) return false
        if (p.role && m.role !== p.role) return false
        if (needle) {
          const who = person(m.gatex_user_id)
          if (!who.email.toLowerCase().includes(needle) && !who.display_name.toLowerCase().includes(needle)) return false
        }
        return p.status === 'all' ? true : p.status ? m.status === p.status : m.status !== 'removed'
      })
      rows = rows.sort((x, y) => x.id - y.id)
      return paginate(rows.map(view), p)
    },
    'POST /gatex/team/teams/:id/members': (c, raw) => {
      const body = (raw ?? {}) as { email?: string; display_name?: string; role?: string }
      const { a, t } = scopedTeam(c, idOf(c, 'teams'))
      const role = (body.role || 'team_member') as MemberRole
      if (role !== 'team_admin' && role !== 'team_member') fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request: role')
      if (t.kind === 'root' && role === 'team_admin' && !a.platform) fail(403, 'GATEX_PLATFORM_ONLY', 'platform administrator only')
      const email = String(body.email ?? '').trim().toLowerCase()
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, 'GATEX_INVALID_EMAIL', 'invalid email')
      if (t.status !== 'active') fail(409, 'GATEX_TEAM_DISABLED', 'the team is disabled')
      let p = persons.find((x) => x.email === email)
      let created: MMember
      let res: CreateMemberResult
      const make = (personId: number): MMember => {
        const id = seq.member++
        const m: MMember = { id, team_id: t.id, gatex_user_id: personId, role, status: 'active', native_user_id: nativeOf(id), created_at: NOW(), updated_at: NOW() }
        members.push(m)
        balances.set(m.native_user_id, 0)
        return m
      }
      if (p) {
        const existing = members.find((m) => m.team_id === t.id && m.gatex_user_id === p!.id)
        if (existing && existing.status !== 'removed') fail(409, 'GATEX_CANNOT_ADD_PERSON', 'this person cannot be added to the team')
        if (existing) {
          existing.status = 'active'
          existing.role = role
          created = existing
          res = { member: existing, person: p, new_person: false, reactivated: true }
        } else {
          created = make(p.id)
          res = { member: created, person: p, new_person: false, reactivated: false }
        }
      } else {
        p = { id: seq.person++, email, display_name: String(body.display_name ?? '').trim(), status: 'active', must_change_password: true }
        persons.push(p)
        created = make(p.id)
        res = { member: created, person: p, new_person: true, reactivated: false, temp_password: `Tmp-${Math.random().toString(36).slice(2, 10)}A1` }
      }
      return email.includes('pending') || t.code.includes('pending') ? ctx.pending(res) : new MockReply(201, { code: 0, message: 'success', data: res })
    },
    'GET /gatex/team/members/:id': (c) => view(scopedMember(c, idOf(c, 'members')).m),
    'PATCH /gatex/team/members/:id': (c, raw) => {
      const body = (raw ?? {}) as { role?: string; status?: string }
      const { m } = target(c, idOf(c, 'members'))
      if ((body.role === undefined) === (body.status === undefined)) fail(400, 'GATEX_INVALID_REQUEST', 'provide exactly one of role or status')
      const a = ctx.actor(c)
      if (body.role !== undefined) {
        if (body.role !== 'team_admin' && body.role !== 'team_member') fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request: role')
        if (team(m.team_id)!.kind === 'root' && body.role === 'team_admin' && !a.platform) fail(403, 'GATEX_PLATFORM_ONLY', 'platform administrator only')
        if (holder(m)) fail(409, 'GATEX_PLATFORM_ADMIN_HOLDER', 'a platform administrator cannot be demoted, disabled or removed through GateX')
        if (m.status === 'removed') fail(409, 'GATEX_INVALID_STATE', 'invalid state transition')
        m.role = body.role
      } else {
        if (body.status !== 'active' && body.status !== 'disabled') fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request: status')
        if (holder(m)) fail(409, 'GATEX_PLATFORM_ADMIN_HOLDER', 'a platform administrator cannot be demoted, disabled or removed through GateX')
        if (m.status === 'removed') fail(409, 'GATEX_INVALID_STATE', 'invalid state transition')
        m.status = body.status
      }
      m.updated_at = NOW()
      return view(m)
    },
    'DELETE /gatex/team/members/:id': (c) => {
      const { m } = target(c, idOf(c, 'members'))
      if (m.status === 'removed') fail(409, 'GATEX_INVALID_STATE', 'invalid state transition')
      if (holder(m)) fail(409, 'GATEX_PLATFORM_ADMIN_HOLDER', 'a platform administrator cannot be demoted, disabled or removed through GateX')
      m.status = 'removed'
      m.updated_at = NOW()
      const last = !members.some((x) => x.gatex_user_id === m.gatex_user_id && x.id !== m.id && x.status !== 'removed')
      return { person_disabled: last, admin_row_untouched: false }
    },
    'POST /gatex/team/members/:id/force-logout': (c) => {
      target(c, idOf(c, 'members'))
      return {}
    },
    'GET /gatex/team/members/:id/keys': (c) => {
      const { m } = scopedMember(c, idOf(c, 'members'))
      const rows: MemberKey[] = keysOf(m.id).map((k) => ({
        id: k.id,
        name: k.name,
        masked_key: `${k.key.slice(0, 7)}…${k.key.slice(-4)}`,
        group_id: k.group_id,
        status: k.status,
        last_used_at: k.last_used_at,
        created_at: k.created_at,
        expires_at: k.expires_at,
        quota: k.quota,
        quota_used: k.quota_used
      }))
      return paginate(rows, q(c))
    },
    'POST /gatex/team/members/:id/balance': (c, raw) => {
      const body = (raw ?? {}) as Record<string, unknown>
      if (body.direction !== 'grant' && body.direction !== 'reclaim') fail(400, 'GATEX_INVALID_REQUEST', 'Invalid request: direction')
      return movement(c, body, body.direction === 'grant' ? 'transfer' : 'reclaim', idOf(c, 'members'))
    },
    'GET /gatex/team/members/:id/transfers': (c) => {
      const { a, m } = scopedMember(c, idOf(c, 'members'))
      const { scope } = admin(c)
      return transferRows(ledger.filter((r) => r.from === m.native_user_id || r.to === m.native_user_id || r.actor_member_id === m.id), c, a, scope)
    },
    'GET /gatex/team/teams/:id/transfers': (c) => {
      const { a, scope, t } = scopedTeam(c, idOf(c, 'teams'))
      const natives = new Set(members.filter((m) => m.team_id === t.id).map((m) => m.native_user_id))
      return transferRows(ledger.filter((r) => (r.from !== null && natives.has(r.from)) || (r.to !== null && natives.has(r.to))), c, a, scope)
    },
    'GET /gatex/team/teams/:id/usage': (c) => {
      const { a, t } = scopedTeam(c, idOf(c, 'teams'))
      const { start, end } = range(c)
      const sub = ['1', 'true'].includes(String(q(c).subtree))
      const span = Math.max(1, Math.round((end - start) / DAY)) / 30
      const scoped = (m: MMember) => {
        const mt = teams.find((x) => x.id === m.team_id)!
        return (sub ? mt.path.startsWith(t.path) : mt.id === t.id) && (a.platform || !isUpstreamAdmin(m))
      }
      const all = members.filter(scoped)
      const listed = all
      const scale = (x: UsageMetrics & { cost?: number }) => ({
        ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'cost' ? +((v as number) * span).toFixed(4) : Math.round((v as number) * span)]))
      }) as unknown as UsageMetrics & { cost: number }
      // usage.go: every member row of the team(s) is listed, removed ones included (member_status says so);
      // only soft-deleted (purged) rows have no row of their own and sum up in unlisted_*.
      const byMember = listed
        .filter((m) => !m.purged)
        .map((m) => {
          const x = scale(metricsOf(m.id))
          const mt = team(m.team_id)!
          const p = person(m.gatex_user_id)
          return { member_id: m.id, native_user_id: m.native_user_id, gatex_user_id: m.gatex_user_id, email: p.email, display_name: p.display_name, team_id: mt.id, team_code: mt.code, member_status: m.status, today_cost: +(x.cost / 30).toFixed(4), ...x }
        })
      const purged = listed.filter((m) => m.purged).map((m) => scale(metricsOf(m.id)))
      const unlistedUsage = purged.reduce<UsageMetrics>((acc, r) => addM(acc, pickMetrics(r)), zero())
      const unlistedCost = +purged.reduce((acc, r) => acc + r.cost, 0).toFixed(4)
      const total = byMember.reduce<UsageMetrics>((acc, r) => addM(acc, pickMetrics(r)), unlistedUsage)
      const totalCost = +(byMember.reduce((acc, r) => acc + r.cost, 0) + unlistedCost).toFixed(4)
      const res: TeamUsageResult = {
        total_cost: totalCost,
        today_cost: +(totalCost / 30).toFixed(4),
        unlisted_cost: unlistedCost,
        unlisted_usage: unlistedUsage,
        by_member: byMember,
        member_count: all.filter((m) => !m.purged).length,
        ...total
      }
      if (sub) {
        res.by_team = liveTeams()
          .filter((x) => x.path.startsWith(t.path))
          .sort((x, y) => x.depth - y.depth || x.id - y.id)
          .map((x) => {
            const own = byMember.filter((r) => r.team_id === x.id)
            const m = own.reduce<UsageMetrics>((acc, r) => addM(acc, pickMetrics(r)), zero())
            const cost = +own.reduce((acc, r) => acc + r.cost, 0).toFixed(4)
            const subCost = +byMember.filter((r) => team(r.team_id)!.path.startsWith(x.path)).reduce((acc, r) => acc + r.cost, 0).toFixed(4)
            return { team_id: x.id, code: x.code, name: x.name, path: x.path, cost, today_cost: +(cost / 30).toFixed(4), subtree_cost: subCost, ...m }
          })
      }
      return res
    },
    'POST /gatex/admin/members/:id/mint': (c, raw) => {
      const a = ctx.actor(c)
      if (!a.platform) fail(403, 'GATEX_FORBIDDEN', 'forbidden')
      const body = (raw ?? {}) as Record<string, unknown>
      return movement(c, body, 'mint', idOf(c, 'members'))
    },
    'GET /admin/groups/all': (c) => {
      if (!ctx.actor(c).platform) fail(403, 'FORBIDDEN', 'Admin access required')
      return GROUPS.map((g) => ({ id: g.id, name: g.name, platform: g.platform }))
    },
    /** Test hook: the balance of an upstream row. */
    'GET /__mock/balance': () => Object.fromEntries(balances)
  }
}

/* ---- for the usage-record, trend and model routes (teamUsageData.ts) ---- */

export interface MockUsageMember {
  member_id: number
  native_user_id: number
  email: string
  display_name: string
  status: string
  team: { id: number; code: string; name: string; path: string }
  /** The row is an upstream administrator's (hidden from team admins). */
  upstreamAdmin: boolean
}

const upstreamAdminRow = (m: MMember) => people.some((p) => p.upstream_role === 'admin' && p.members.some((x) => x.member_id === m.id))

function usageMember(m: MMember): MockUsageMember {
  const t = teams.find((x) => x.id === m.team_id)!
  const p = person(m.gatex_user_id)
  return { member_id: m.id, native_user_id: m.native_user_id, email: p.email, display_name: p.display_name, status: m.status, team: { id: t.id, code: t.code, name: t.name, path: t.path }, upstreamAdmin: upstreamAdminRow(m) }
}

/** The path where the actor's scope starts. */
export const mockScopePath = (a: TeamActor): string => (a.platform ? '/1/' : team(a.teamId)?.path ?? '/-/')

/**
 * usage.scopeIDs: the member rows a usage query of `teamId` covers (removed ones included; upstream-admin
 * rows only for the platform). `null` = the team does not exist or lies outside the actor's scope.
 */
export function mockUsageScope(a: TeamActor, teamId: number, subtree: boolean): MockUsageMember[] | null {
  const t = team(teamId)
  if (!t || !inScope(mockScopePath(a), t.path)) return null
  return members
    .filter((m) => {
      const mt = teams.find((x) => x.id === m.team_id)!
      return !m.purged && (subtree ? mt.path.startsWith(t.path) : mt.id === t.id) && (a.platform || !upstreamAdminRow(m))
    })
    .map(usageMember)
}

/** Every member row (the platform-wide list), and one by id. */
export const mockAllUsageMembers = (): MockUsageMember[] => members.filter((m) => !m.purged).map(usageMember)
export const mockUsageMember = (memberId: number): MockUsageMember | null => {
  const m = memberById(memberId)
  return m ? usageMember(m) : null
}

/** The actor's own balance (upstream /auth/me `balance`). */
export const balanceOf = (nativeId: number): number => balances.get(nativeId) ?? 0
export const teamPlatformRow = (memberId: number): boolean => isPlatformRow(memberById(memberId)!)
