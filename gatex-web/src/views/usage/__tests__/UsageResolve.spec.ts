import { describe, expect, it } from 'vitest'
import type { UsageRecord } from '@/api/usageRecords'
import { usageCsv } from '../usageExport'

// The platform list no longer resolves upstream users in the browser: GET /gatex/admin/usage-records attaches the
// member and team on the server (PlatformUsage.spec.ts). The export keeps its person / upstream-address columns.

describe('usageCsv: the platform list', () => {
  const row = (over: Partial<UsageRecord>): UsageRecord =>
    ({ id: 1, request_id: 'r1', api_key_id: 1, group_id: null, model: 'm', input_tokens: 1, output_tokens: 2, cache_creation_tokens: 0, cache_read_tokens: 0, input_cost: 0, output_cost: 0, cache_creation_cost: 0, cache_read_cost: 0, total_cost: 0.1, actual_cost: 0.1, rate_multiplier: 1, billing_type: 0, request_type: 'sync', stream: false, duration_ms: 10, first_token_ms: null, image_count: 0, created_at: '2026-11-22T00:00:00Z', ...over }) as UsageRecord

  it('writes the person, their e-mail and team, and the upstream address; an unknown user has only the last', () => {
    const csv = usageCsv(
      [
        row({ user: { id: 1004, email: 'platform-bob@gatex.dev' }, who: { name: 'Bob', email: 'bob@gatex.dev', team_code: 'platform', team_name: '平台组', member_status: 'active' } }),
        row({ id: 2, user: { id: 9001, email: 'legacy@upstream.invalid' } })
      ],
      ['user', 'account']
    )
    // The file starts with a byte-order mark (written as a code point: no invisible character in this source).
    expect(csv.codePointAt(0)).toBe(0xfeff)
    const [head, a, b] = csv.slice(1).split('\r\n')
    expect(head.split(',').slice(0, 6)).toEqual(['时间', '用户', '用户邮箱', '用户团队', '上游用户', '上游账号'])
    expect(a.split(',').slice(1, 5)).toEqual(['Bob', 'bob@gatex.dev', '平台组（platform）', 'platform-bob@gatex.dev'])
    expect(b.split(',').slice(1, 5)).toEqual(['', '', '', 'legacy@upstream.invalid'])
  })

  it('a row whose resolve failed says 未解析 in the 用户 column, so it is not read as "nobody in GateX"', () => {
    const csv = usageCsv([row({ user: { id: 1004, email: 'platform-bob@gatex.dev' }, whoFailed: true })], ['user', 'account'])
    expect(csv.slice(1).split('\r\n')[1].split(',').slice(1, 5)).toEqual(['未解析', '', '', 'platform-bob@gatex.dev'])
  })
})
