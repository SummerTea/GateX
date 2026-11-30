import { describe, expect, it } from 'vitest'
import { fromPlatformRecord, fromTeamRecord, type PlatformUsageRecordRaw, type TeamUsageRecordRaw } from '../usageRecords'
import { imageParts } from '@/views/usage/usageLabels'

const team: TeamUsageRecordRaw = {
  id: 1,
  request_id: 'req_1',
  created_at: '2026-11-30T10:00:00Z',
  model: 'gpt-image-1',
  service_tier: null,
  inbound_endpoint: '/v1/responses',
  group_id: null,
  group_name: '',
  api_key_id: 3,
  api_key_name: 'k',
  input_tokens: 497,
  output_tokens: 128,
  cache_creation_tokens: 0,
  cache_read_tokens: 0,
  total_tokens: 625,
  input_cost: 0,
  output_cost: 0.000512,
  cache_creation_cost: 0,
  cache_read_cost: 0,
  total_cost: 0.001009,
  actual_cost: 0.001009,
  rate_multiplier: 1,
  billing_type: 0,
  billing_mode: 'token',
  request_type: 'sync',
  stream: false,
  openai_ws_mode: false,
  duration_ms: 900,
  first_token_ms: null,
  ip_address: null,
  user_agent: null,
  member_id: 4,
  member_email: 'bob@gatex.dev',
  member_display_name: 'Bob',
  member_status: 'active',
  team_id: 2,
  team_code: 'rd',
  team_name: '研发'
}
const withImage = { ...team, image_input_tokens: 1183, image_input_cost: 0.000497, image_output_tokens: 0, image_output_cost: 0 }
const platform = (r: TeamUsageRecordRaw): PlatformUsageRecordRaw => ({
  ...r,
  user_id: 9,
  user_email: 'u@x',
  account_id: null,
  account_name: '',
  upstream_model: null,
  upstream_endpoint: null,
  reasoning_effort: null,
  image_count: 0,
  upstream_model_mismatch: null,
  upstream_response_model: null
})

describe('the image part of a record, in every scope', () => {
  it('the team and platform answers carry it over; the parts then add up to the total', () => {
    for (const r of [fromTeamRecord(withImage), fromPlatformRecord(platform(withImage))]) {
      expect(imageParts(r)).toEqual({ inputTokens: 1183, inputCost: 0.000497, outputTokens: 0, outputCost: 0 })
      const parts = r.input_cost + r.output_cost + r.cache_creation_cost + r.cache_read_cost + imageParts(r).inputCost + imageParts(r).outputCost
      expect(parts).toBeCloseTo(r.total_cost, 9)
    }
  })

  it('an older answer without the fields reads as no image', () => {
    for (const r of [fromTeamRecord(team), fromPlatformRecord(platform(team))]) {
      expect(imageParts(r)).toEqual({ inputTokens: 0, inputCost: 0, outputTokens: 0, outputCost: 0 })
    }
    // an own record (upstream's GET /usage, used as it comes) without them, too
    expect(imageParts({ ...fromTeamRecord(team), image_input_tokens: undefined, image_input_cost: undefined })).toEqual({ inputTokens: 0, inputCost: 0, outputTokens: 0, outputCost: 0 })
  })
})
