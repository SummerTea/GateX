import { describe, expect, it } from 'vitest'
import type { OpsAlertEvent, OpsErrorDetail } from '@/api/ops'
import { lifeSeconds, sameSource, severityKey, severityText, severityTone } from '../ops/alerts'
import { categoryOf, categorise } from '../ops/errorCategories'
import { displayModel, hasModelMapping, meaningful, payloadSections, pretty, rootCause, upstreamPreview } from '../ops/errorDetail'
import { bucketLabel, defaultFilters, isCustom, queryOf, rangeMinutes, realtimeWindowsFor, switchQuery } from '../ops/opsFilters'
import { latencyLabel } from '../ops/latency'
import { displayRequestId, usageLinkOf } from '../ops/usageLink'

describe('short labels and ids', () => {
  it('latency buckets lose the unit and write thousands as k; another shape is kept', () => {
    expect(['0-100ms', '100-200ms', '200-500ms', '500-1000ms', '1000-2000ms', '2000ms+'].map(latencyLabel)).toEqual(['0-100', '100-200', '200-500', '500-1k', '1k-2k', '2k+'])
    expect(latencyLabel('1-2s')).toBe('1-2s')
    expect(latencyLabel('')).toBe('')
  })

  it('only the "client:" prefix of a request id is dropped', () => {
    expect(displayRequestId('client:abc-1')).toBe('abc-1')
    expect(displayRequestId('abc-1')).toBe('abc-1')
    expect(displayRequestId('x-client:1')).toBe('x-client:1')
  })
})

describe('error categories (upstream\'s split of the status codes)', () => {
  it('502/503/504 are upstream, 4xx client, 500 system, the rest other', () => {
    expect([502, 503, 504, 400, 429, 499, 500, 529, 200].map(categoryOf)).toEqual(['upstream', 'upstream', 'upstream', 'client', 'client', 'client', 'system', 'other', 'other'])
  })

  it('counts what counts against the SLA, with the codes behind each category, biggest first; business-limited only rows are not an error', () => {
    const d = {
      total: 12,
      items: [
        { status_code: 429, total: 5, sla: 0, business_limited: 5 },
        { status_code: 502, total: 3, sla: 3, business_limited: 0 },
        { status_code: 503, total: 2, sla: 2, business_limited: 0 },
        { status_code: 400, total: 1, sla: 1, business_limited: 0 },
        { status_code: 500, total: 1, sla: 4, business_limited: 0 }
      ]
    }
    expect(categorise(d)).toEqual([
      { category: 'upstream', count: 5, codes: [502, 503] },
      { category: 'system', count: 4, codes: [500] },
      { category: 'client', count: 1, codes: [400] }
    ])
    expect(categorise(null)).toEqual([])
    expect(categorise({ total: 0, items: null })).toEqual([])
  })
})

describe('error detail payloads', () => {
  const base = (o: Partial<OpsErrorDetail> = {}): OpsErrorDetail => ({ id: 1, created_at: '', phase: 'upstream', type: '', error_owner: 'provider', status_code: 502, platform: '', model: 'm', request_id: 'r', message: 'gateway message', user_email: '', account_name: '', group_name: '', error_body: '', ...o })

  it('an empty payload, [] , {} and null say nothing', () => {
    for (const v of ['', '  ', '[]', '{}', 'null', 'NULL', undefined, null]) expect(meaningful(v)).toBe('')
    expect(meaningful(' x ')).toBe('x')
  })

  it('the root cause is the first thing that explains: upstream message, its detail, the gateway message, the body', () => {
    expect(rootCause(base({ upstream_error_message: 'up msg', upstream_error_detail: 'up detail' }))).toBe('up msg')
    expect(rootCause(base({ upstream_error_message: '[]', upstream_error_detail: 'up detail' }))).toBe('up detail')
    expect(rootCause(base())).toBe('gateway message')
    expect(rootCause(base({ message: '', error_body: '{"a":1}' }))).toBe('{"a":1}')
    expect(rootCause(base({ message: '' }))).toBe('')
    expect(rootCause(null)).toBe('')
  })

  it('each distinct payload is one section, in order; equal texts are listed once', () => {
    expect(payloadSections(base({ error_body: 'same', upstream_error_message: 'same', upstream_error_detail: 'd', upstream_errors: '[]' }))).toEqual([
      { key: 'client', value: 'same' },
      { key: 'upstream_detail', value: 'd' }
    ])
    expect(payloadSections(base())).toEqual([])
  })

  it('JSON is shown indented, anything else as it came, nothing as a dash', () => {
    expect(pretty('{"a":1}')).toBe('{\n  "a": 1\n}')
    expect(pretty('plain text')).toBe('plain text')
    // a JSON text inside a JSON text is opened too (the upstream events keep each body so); a broken one stays a string
    expect(pretty('[{"detail":"{\\"error\\":{\\"code\\":\\"x\\"}}","message":"m"}]')).toBe('[\n  {\n    "detail": {\n      "error": {\n        "code": "x"\n      }\n    },\n    "message": "m"\n  }\n]')
    expect(pretty('{"detail":"{not json}"}')).toBe('{\n  "detail": "{not json}"\n}')
    expect(pretty(undefined)).toBe('-')
  })

  it('the preview of an upstream call is its own payload, else the body the gateway kept', () => {
    expect(upstreamPreview(base({ upstream_error_detail: 'detail', error_body: 'body' }))).toBe('detail')
    expect(upstreamPreview(base({ error_body: ' body ' }))).toBe('body')
  })

  it('the model: the mapping when the upstream model differs, else the upstream, requested or logged one', () => {
    expect(hasModelMapping(base({ requested_model: 'a', upstream_model: 'b' }))).toBe(true)
    expect(hasModelMapping(base({ requested_model: 'a', upstream_model: 'a' }))).toBe(false)
    expect(displayModel(base({ requested_model: 'a', upstream_model: 'b' }))).toBe('b')
    expect(displayModel(base({ requested_model: 'a' }))).toBe('a')
    expect(displayModel(base())).toBe('m')
  })
})

describe('alerts', () => {
  const ev = (o: Partial<OpsAlertEvent> = {}): OpsAlertEvent => ({ id: 1, rule_id: 1, severity: 'P0', status: 'firing', fired_at: '2026-11-23T10:00:00Z', ...o })

  it('severity is P0..P3; the older critical / warning / info map onto the same ladder; anything else is shown as it is, grey', () => {
    expect(['P0', 'p1', 'critical', 'warning', 'info', 'P3'].map(severityKey)).toEqual(['P0', 'P1', 'P0', 'P1', 'P2', 'P3'])
    expect(['P0', 'P1', 'P2', 'P3', 'weird'].map(severityTone)).toEqual(['danger', 'warning', 'brand', 'neutral', 'neutral'])
    expect(severityText('weird')).toBe('weird')
    expect(severityText(undefined)).toBe('-')
  })

  it('how long an event lived', () => {
    expect(lifeSeconds(ev({ resolved_at: '2026-11-23T10:05:00Z' }))).toBe(300)
    expect(lifeSeconds(ev(), Date.parse('2026-11-23T10:00:30Z'))).toBe(30)
    expect(lifeSeconds(ev({ fired_at: 'nope' }))).toBeNull()
  })

  it('the history lists the same rule (events carry no scope)', () => {
    expect(sameSource(ev(), ev({ id: 2 }))).toBe(true)
    expect(sameSource(ev(), ev({ id: 2, rule_id: 2 }))).toBe(false)
  })
})

describe('the window of the page', () => {
  it('a preset asks with time_range, a complete custom window with start and end, an incomplete one with the default', () => {
    expect(queryOf(defaultFilters())).toEqual({ time_range: '1h', platform: undefined, group_id: null })
    expect(queryOf({ ...defaultFilters(), range: '6h', platform: 'openai', groupId: 2 })).toEqual({ time_range: '6h', platform: 'openai', group_id: 2 })
    const f = { ...defaultFilters(), range: 'custom' as const, start: '2026-11-23T08:00:00.000Z', end: '2026-11-23T09:30:00.000Z' }
    expect(isCustom(f)).toBe(true)
    expect(queryOf(f)).toMatchObject({ start_time: f.start, end_time: f.end })
    expect(queryOf(f).time_range).toBeUndefined()
    expect(rangeMinutes(f)).toBe(90)
    const half = { ...defaultFilters(), range: 'custom' as const, start: '2026-11-23T08:00:00.000Z' }
    expect(isCustom(half)).toBe(false)
    expect(queryOf(half).time_range).toBe('1h')
  })

  it('the realtime windows that fit in the page window: always one minute, then those not longer than it', () => {
    expect(realtimeWindowsFor({ ...defaultFilters(), range: '5m' })).toEqual(['1min', '5min'])
    expect(realtimeWindowsFor({ ...defaultFilters(), range: '30m' })).toEqual(['1min', '5min', '30min'])
    expect(realtimeWindowsFor({ ...defaultFilters(), range: '24h' })).toEqual(['1min', '5min', '30min', '1h'])
    expect(realtimeWindowsFor({ ...defaultFilters(), range: 'custom', start: '2026-11-23T08:00:00.000Z', end: '2026-11-23T08:00:20.000Z' })).toEqual(['1min'])
  })

  it('the switch-rate chart is always the last five hours, with the platform and group of the page', () => {
    const now = new Date('2026-11-23T12:00:00Z')
    expect(switchQuery({ ...defaultFilters(), platform: 'openai', groupId: 2 }, now)).toEqual({ start_time: '2026-11-23T07:00:00.000Z', end_time: '2026-11-23T12:00:00.000Z', platform: 'openai', group_id: 2 })
  })

  it('a bucket label is the time of day, with the date for a window longer than a day', () => {
    const iso = new Date(2026, 10, 23, 9, 5).toISOString()
    expect(bucketLabel(iso, false)).toBe('09:05')
    expect(bucketLabel(iso, true)).toBe('11-23 09:05')
    expect(bucketLabel('nope', false)).toBe('nope')
  })

  it('the call list link carries the request id and its day', () => {
    const at = new Date(2026, 10, 23, 23, 59).toISOString()
    expect(usageLinkOf('req-1', at)).toEqual({ path: '/usage/all', query: { request: 'req-1', range_from: '2026-11-23', range_to: '2026-11-23' } })
    expect(usageLinkOf('req-1', null)).toEqual({ path: '/usage/all', query: { request: 'req-1' } })
  })
})
