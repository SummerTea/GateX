import { describe, expect, it } from 'vitest'
import { applyPreset, blankModel, blankVendor, sentIndexToRow, validateSelfHosted, blankSelfHosted, validateVendorStep, vendorCreate, vendorField } from '../providers/onboardForm'
import { codeOf, VENDOR_PRESETS } from '../providers/presets'

describe('presets', () => {
  it('ids are valid vendor ids, unique; the CN vendors use upstream native platforms', () => {
    const ids = VENDOR_PRESETS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,32}$/)
    const platformOf = (id: string) => VENDOR_PRESETS.find((p) => p.id === id)!.platform
    expect(['deepseek', 'minimax', 'zhipu', 'zhipu-coding-plan', 'moonshot'].map(platformOf)).toEqual(['deepseek', 'minimax', 'zhipu', 'zhipu', 'kimi'])
    expect(VENDOR_PRESETS.find((p) => p.id === 'zhipu-coding-plan')!.account_mode).toBe('coding')
    for (const p of VENDOR_PRESETS.filter((x) => !['deepseek', 'minimax', 'zhipu', 'kimi'].includes(x.platform))) expect(p.account_mode).toBeUndefined()
    // Every preset model makes a valid code.
    for (const p of VENDOR_PRESETS) for (const m of p.models) expect(codeOf(m.upstream)).toMatch(/^[a-z0-9][a-z0-9._/-]{0,127}$/)
  })

  it('codeOf lower-cases and dashes spaces and colons', () => {
    expect(codeOf(' Qwen/Qwen3-32B ')).toBe('qwen/qwen3-32b')
    expect(codeOf('llama3:70b')).toBe('llama3-70b')
  })
})

describe('vendor form', () => {
  it('a preset fills address, name (while untouched) and models; the body carries the picked models only', () => {
    const f = blankVendor()
    applyPreset(f, 'zhipu-coding-plan', false)
    expect(f.name).toBe('智谱 GLM Coding Plan（套餐）')
    expect(f.base_url).toBe('https://open.bigmodel.cn/api/coding/paas/v4')
    f.api_key = 'k'
    applyPreset(f, 'zhipu', true)
    expect(f.name).toBe('智谱 GLM Coding Plan（套餐）')
    f.models[1].on = false
    const body = vendorCreate(f)
    expect(body).toMatchObject({ kind: 'vendor', platform: 'zhipu', account_mode: 'payg', vendor: 'zhipu', vendor_name: '智谱 GLM（按量 API Key）' })
    expect(body.models.map((m) => m.code)).toEqual(['glm-4.6', 'embedding-3'])
    expect(body.models[1].model_type).toBe('embedding')
    expect(body).not.toHaveProperty('create_drafts')
  })

  it('a server field models.N names the N-th model sent, not the N-th row', () => {
    const f = blankVendor()
    applyPreset(f, 'openai', false)
    f.models[0].on = false
    expect(sentIndexToRow(f, 0)).toBe(1)
    expect(vendorField(f, 'models.1.code')).toBe('models.2.code')
    expect(vendorField(f, 'models.9.code')).toBe('models')
    expect(vendorField(f, 'base_url')).toBe('base_url')
  })

  it('step checks: a preset, codes unique among the picked rows, the gemini rule', () => {
    const f = blankVendor()
    expect(validateVendorStep(f, 1, false, 'openai')).toMatchObject({ preset: 'presetRequired', name: 'nameRequired', base_url: 'urlRequired', api_key: 'apiKeyRequired' })
    expect(validateVendorStep(f, 1, true, 'openai')).not.toHaveProperty('api_key')
    f.models = [
      { ...blankModel(), upstream: 'a', code: 'a' },
      { ...blankModel(), upstream: 'b', code: 'A' },
      { ...blankModel(), upstream: 'c', code: 'a', on: false }
    ]
    expect(validateVendorStep(f, 2, false, 'openai')).toEqual({ 'models.1.code': 'codeTwice' })
    f.models = [{ ...blankModel(), upstream: 'g', code: 'google/g' }]
    expect(validateVendorStep(f, 2, false, 'gemini')).toEqual({ 'models.0.code': 'codeInvalid' })
    f.priority = '-1'
    f.load_factor = '10001'
    expect(validateVendorStep(f, 3, false, 'openai')).toEqual({ priority: 'priorityInvalid', load_factor: 'loadFactorInvalid' })
  })
})

describe('self-hosted form', () => {
  it('needs a key on create only; the metrics address is optional but must be a URL', () => {
    const f = { ...blankSelfHosted(), name: 'x', base_url: 'http://h:8000/v1', model: { ...blankModel(false), upstream: 'm', code: 'm' } }
    expect(validateSelfHosted(f, false)).toEqual({ api_key: 'apiKeyRequired' })
    expect(validateSelfHosted(f, true)).toEqual({})
    expect(validateSelfHosted({ ...f, metrics_url: 'h:9000' }, true)).toEqual({ metrics_url: 'urlInvalid' })
    expect(validateSelfHosted({ ...f, base_url: 'https://u:p@h' }, true)).toEqual({ base_url: 'urlInvalid' })
  })
})
