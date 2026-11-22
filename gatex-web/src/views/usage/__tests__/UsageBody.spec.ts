import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { LOSSY_JSON, setMockRequestLog } from '@/api/mock/teamUsageData'
import { useSessionStore } from '@/stores/session'
import { $, $$, btn, click, spyConsole, waitFor } from '../../team/__tests__/helpers'
import { cellsOf, openUsage, readBlob, tableRows } from './usageHelpers'

vi.setConfig({ testTimeout: 20000 })

/*
 * The mock stores a different document per record (api/mock/teamUsageData.ts). Bob is member 4, so his
 * records are 4001 + i, and the own list shows them newest first: row i of the first page is record 4001 + i.
 */
let page: Awaited<ReturnType<typeof openUsage>>
let con: ReturnType<typeof spyConsole>

const BODY = /^\/gatex\/team\/usage-records\/\d+\/body$/
const bodyCalls = () => page.get(BODY)
const drawer = () => $('[data-test=usage-detail-body]')!
const tabLabels = () => $$('[data-test=usage-detail-body] [role=tab]').map((b) => b.textContent!.trim())
const text = () => $('[data-test=body-text]')?.textContent ?? null

async function open(email = 'bob@gatex.dev', url = '/usage', index = 0, setup?: () => void | Promise<void>) {
  page = await openUsage(email, url, index, setup)
  await waitFor(() => tableRows().length > 0)
  await flushPromises()
  return page
}
/** Opens the detail of row `i` of the list. */
async function detail(i: number) {
  click($$('[data-test=usage-detail]')[i])
  await waitFor(() => !!$('[data-test=usage-detail-body]'))
  await flushPromises()
}
/** Opens a body tab and waits for the read to settle. */
async function tab(key: 'request' | 'response' | 'overview') {
  click($(`[data-test=usage-detail-body] #tab-${key}`))
  await flushPromises()
  if (key !== 'overview') await waitFor(() => !!$(`[data-test=body-${key}]`) && !$(`[data-test=body-${key}] .animate-pulse`))
  await flushPromises()
}
/** The 格式化 / 合并 / 原始 switch of the body on screen. */
const modeLabels = () => $$('[data-test=body-view-mode] button').map((b) => b.textContent!.trim())
const pressed = () => $('[data-test=body-view-mode] [aria-pressed=true]')?.textContent!.trim() ?? null
async function mode(value: 'merged' | 'formatted' | 'raw') {
  click($(`[data-test=body-view-mode] [data-value=${value}]`))
  await flushPromises()
}
const fault = (status: number, reason: string, headers?: Record<string, string>, times = 1) =>
  setMockFault({ method: 'GET', path: '/gatex/team/usage-records/:id/body', status, body: { code: status, message: `server says ${reason}`, reason }, headers, times })

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  page?.cap.stop()
  con.restore()
  cleanup()
  vi.restoreAllMocks()
})

describe('usage detail: 概览 / 请求 / 响应', () => {
  it('nothing is read until a body tab is opened, and one read serves both tabs', async () => {
    await open()
    await detail(0)
    expect(tabLabels()).toEqual(['概览', '请求', '响应'])
    await waitFor(() => page.get(/^\/usage\/\d+$/).length === 1) // the record itself is refreshed
    expect(bodyCalls()).toHaveLength(0)
    expect(drawer().textContent).toContain('请求 ID')

    await tab('request')
    expect(bodyCalls()).toHaveLength(1)
    expect(bodyCalls()[0].url).toBe('/gatex/team/usage-records/4001/body')
    await tab('response')
    await tab('overview')
    await tab('request')
    expect(bodyCalls()).toHaveLength(1)
  })

  it('another record is another read; closing drops the document', async () => {
    await open()
    await detail(0)
    await tab('request')
    click($('[role=dialog] button[aria-label]')) // the close button of the drawer
    await waitFor(() => !$('[data-test=usage-detail-body]'))
    await detail(4)
    expect(tabLabels()).toEqual(['概览', '请求', '响应'])
    expect($('[data-test=body-request]')).toBeNull() // back on 概览
    expect(bodyCalls()).toHaveLength(1)
    await tab('response')
    expect(bodyCalls()).toHaveLength(2)
    expect(bodyCalls()[1].url).toBe('/gatex/team/usage-records/4005/body')
  })

  it('请求: the line, the headers as a list and the JSON body indented, with its size', async () => {
    await open()
    await detail(0)
    await tab('request')
    const view = $('[data-test=body-request]')!
    expect(view.textContent).toContain('POST /v1/chat/completions')
    expect(view.textContent).toContain('application/json')
    const heads = $$('[data-test=body-request] [data-test=body-headers] dt').map((d) => d.textContent!.trim())
    expect(heads).toEqual(['accept', 'content-type', 'user-agent'])
    expect($$('[data-test=body-request] [data-test=body-headers] dd').map((d) => d.textContent!.trim())).toContain('mock-client/1.0')
    expect(text()).toContain('{\n  "model": "gpt-4o",\n  "stream": false,\n  "messages": [')
    expect($('[data-test=body-size]')!.textContent).toMatch(/^\d+ 字节$/)
    expect($('[data-test=body-truncated]')).toBeNull()
    expect(modeLabels()).toEqual(['格式化', '原始'])
    expect(pressed()).toBe('格式化')
    expect(view.querySelector('[data-test=copy-button]')).not.toBeNull()
  })

  it('JSON is re-indented without changing a literal; 原始 is the stored text; copy is ALWAYS the stored text', async () => {
    const copied: string[] = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async (s: string) => void copied.push(s)) } })
    await open()
    await detail(12)
    await tab('response')
    // every literal as stored: the 20-digit integer, both "a" keys, 1.0, 1e400
    expect(text()).toBe('{\n  "seed": 12345678901234567890,\n  "a": 1,\n  "a": 2,\n  "t": 1.0,\n  "x": 1e400\n}')
    expect(text()!.replace(/\s+/g, '')).toBe(LOSSY_JSON)
    click($('[data-test=body-response] [data-test=copy-button]'))
    await waitFor(() => copied.length === 1)
    expect(copied[0]).toBe(LOSSY_JSON) // not the indented view

    await mode('raw')
    expect(text()).toBe(LOSSY_JSON)
    click($('[data-test=body-response] [data-test=copy-button]'))
    await waitFor(() => copied.length === 2)
    expect(copied[1]).toBe(LOSSY_JSON)

    // the request side of the same record, formatted: copy is still the stored (compact) text
    await tab('request')
    expect(pressed()).toBe('格式化')
    const shown = text()!
    click($('[data-test=body-request] [data-test=copy-button]'))
    await waitFor(() => copied.length === 3)
    expect(copied[2]).not.toBe(shown)
    expect(copied[2].startsWith('{"model":"gpt-4o","stream":false,"messages":[')).toBe(true)
    expect(shown.replace(/\n\s*/g, '').replace(/": /g, '":')).toBe(copied[2])
  })

  it('a stream is recognised by the response Content-Type, not by the stream flag of the request', async () => {
    await open()
    // a streaming request answered with a JSON error: shown as JSON, with no "could not parse the stream" notice
    await detail(17)
    await tab('response')
    expect($('[data-test=body-response]')!.textContent).toContain('状态码429')
    expect($('[data-test=sse-fallback]')).toBeNull()
    expect(modeLabels()).toEqual(['格式化', '原始'])
    expect(text()).toBe('{\n  "type": "error",\n  "error": {\n    "type": "rate_limit_error",\n    "message": "slow down"\n  }\n}')
    click($('[role=dialog] button[aria-label]'))
    await waitFor(() => !$('[data-test=usage-detail-body]'))
    // no Content-Type at all: the stream flag decides (and bare-CR line ends are read)
    await detail(18)
    await tab('response')
    expect(modeLabels()).toEqual(['合并', '原始'])
    expect(text()).toBe('没有类型头')
  })

  it('an OpenAI chat stream with two answers (n = 2): one block per choice, the first choice first', async () => {
    await open()
    await detail(10)
    await tab('response')
    expect($$('[data-test=body-response] [data-test=body-choice]').map((c) => c.textContent)).toEqual(['回答 1', '回答 2'])
    expect($$('[data-test=body-response] [data-test=body-text]').map((c) => c.textContent)).toEqual(['第一个回答', '第二个回答'])
    await mode('raw')
    expect($$('[data-test=body-response] [data-test=body-text]')).toHaveLength(1)
    expect($$('[data-test=body-response] [data-test=body-choice]')).toHaveLength(0)
    expect(text()).toContain('"index":1')
  })

  it('a body is characters, never markup: <img onerror> and <b> stay text', async () => {
    await open()
    await detail(0)
    await tab('request')
    expect(text()).toContain('你好 <img src=x onerror=alert(1)> #0')
    expect(document.querySelector('img[src=x]')).toBeNull()
    expect($('[data-test=body-text]')!.children).toHaveLength(0)
    expect($('[data-test=body-text]')!.innerHTML).toContain('&lt;img src=x onerror=alert(1)&gt;')
    await tab('response')
    expect(text()).toContain('"content": "回答 #0 <b>不是标签</b>"')
    expect($('[data-test=body-response] b')).toBeNull()
    expect($('[data-test=body-text]')!.children).toHaveLength(0)
  })

  it('响应 of a non-stream call: status, duration and the JSON indented', async () => {
    await open()
    await detail(0)
    await tab('response')
    const view = $('[data-test=body-response]')!.textContent!
    expect(view).toContain('状态码200')
    expect(view).toContain('类型同步')
    expect(view).toMatch(/耗时[\d.]+ (毫秒|秒)/)
    expect(text()).toContain('{\n  "id": "chatcmpl-4001",')
    expect($$('[data-test=body-response] [data-test=body-headers] dt').map((d) => d.textContent!.trim())).toEqual(['content-type', 'x-request-id'])
    // no credential among the stored headers of either side
    await tab('request')
    expect($('[data-test=body-request] [data-test=body-headers]')!.textContent!.toLowerCase()).not.toMatch(/authorization|x-api-key|bearer/)
  })

  it.each([
    ['Anthropic messages', 1, '你好，世界 #1', 'event: content_block_delta'],
    ['OpenAI responses', 2, '你好，世界 #2', 'event: response.output_text.delta'],
    ['OpenAI chat completions', 6, '你好，世界 #6', '"object":"chat.completion.chunk"']
  ])('a streamed response (%s): 合并 is the text of the deltas, 原始 the events as stored', async (_n, row, merged, rawMark) => {
    await open()
    await detail(row)
    await tab('response')
    expect(modeLabels()).toEqual(['合并', '原始'])
    expect(pressed()).toBe('合并')
    expect(text()).toBe(merged)
    expect($('[data-test=sse-fallback]')).toBeNull()
    expect($('[data-test=body-choice]')).toBeNull() // one answer: no caption
    await mode('raw')
    expect(pressed()).toBe('原始')
    expect(text()).toContain(rawMark)
    expect(text()).toContain('data: ')
    await mode('merged')
    expect(text()).toBe(merged)
    // the request of a stream is plain JSON: its switch is 格式化 / 原始
    await tab('request')
    expect(modeLabels()).toEqual(['格式化', '原始'])
    expect(text()).toContain('"stream": true')
  })

  it('a stream in no known format falls back to the stored text and says so', async () => {
    await open()
    await detail(14)
    await tab('response')
    expect($('[data-test=sse-fallback]')!.textContent).toBe('未能按已知的流式格式解析，以下为原始内容。')
    expect($('[data-test=body-view-mode]')).toBeNull()
    expect(text()).toBe('data: hello\n\ndata: world\n\n')
  })

  it('a truncated stream: the marker with the original size, the merged head, and the end as its own block', async () => {
    await open()
    await detail(13)
    await tab('response')
    expect($('[data-test=body-truncated]')!.textContent).toBe('已截断（原始大小 1.00 MB）')
    expect($('[data-test=body-size]')!.textContent).toBe('1.00 MB')
    expect(text()).toBe('你好，') // the third delta was cut off
    const tail = $('[data-test=body-tail]')!
    expect(tail.textContent).toContain('event: message_stop')
    expect(tail.previousElementSibling!.textContent).toBe('结尾')
    // never spliced: the head block does not hold the tail, in either view
    expect(text()).not.toContain('message_stop')
    await mode('raw')
    expect(text()).not.toContain('message_stop')
    expect(text()).toContain('event: message_start')
    expect($('[data-test=body-tail]')!.textContent).toContain('event: message_stop')
  })

  it('a truncated request: the marker, and the cut-off JSON shown as it is', async () => {
    await open()
    await detail(8)
    await tab('request')
    expect($('[data-test=body-truncated]')!.textContent).toBe('已截断（原始大小 257.2 KB）')
    expect($('[data-test=body-view-mode]')).toBeNull() // a cut-off body has no formatted view
    expect(text()).toBe('{"model":"gemini-2.5-pro","stream":false')
    await tab('response')
    expect($('[data-test=body-truncated]')).toBeNull()
    expect($('[data-test=body-tail]')).toBeNull()
  })

  it('an omitted body is explained in plain words', async () => {
    await open()
    await detail(16)
    await tab('request')
    expect($('[data-test=body-omitted]')!.textContent).toBe('内容是表单上传（multipart），未保存。')
    expect($('[data-test=body-text]')).toBeNull()
    expect($('[data-test=body-download]')).toBeNull()
    expect($('[data-test=body-request]')!.textContent).toContain('multipart/form-data')
  })

  it('download hands out the body as stored (not the indented view), named after the request', async () => {
    const blobs: Blob[] = []
    const names: string[] = []
    URL.createObjectURL = vi.fn((b: Blob) => (blobs.push(b), 'blob:mock')) as never
    URL.revokeObjectURL = vi.fn()
    const realClick = HTMLElement.prototype.click
    vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(function (this: HTMLElement) {
      if (this instanceof HTMLAnchorElement && this.download) names.push(this.download)
      else realClick.call(this)
    })
    await open()
    await detail(13)
    await tab('request')
    click($('[data-test=body-request] [data-test=body-download]'))
    await waitFor(() => blobs.length === 1)
    expect(names[0]).toBe('req_4_0014-request.txt')
    expect(await readBlob(blobs[0])).toBe('{"model":"claude-sonnet-4","stream":true,"messages":[{"role":"user","content":"你好 <img src=x onerror=alert(1)> #13"}]}')
    expect(blobs[0].type).toContain('text/plain')

    await tab('response')
    click($('[data-test=body-response] [data-test=body-download]'))
    await waitFor(() => blobs.length === 2)
    expect(names[1]).toBe('req_4_0014-response.txt')
    const file = await readBlob(blobs[1])
    expect(file.startsWith('event: message_start')).toBe(true)
    // the tail comes after a line that says the body was cut
    const [head, tail] = file.split('\n\n----- 已截断，以下为结尾部分 -----\n')
    expect(head).not.toContain('message_stop')
    expect(tail).toContain('event: message_stop')
    expect(bodyCalls()).toHaveLength(1)
  })
})

describe('usage detail: what the body endpoint can answer instead', () => {
  const message = () => $('[data-test=body-error] p')?.textContent!.replace(/\s+/g, ' ').trim()
  const reason = () => $('[data-test=body-error]')!.getAttribute('data-reason')

  it('a kind of request that has no detail (WebSocket): said so, nothing to retry', async () => {
    await open()
    await detail(3)
    await tab('request')
    expect(reason()).toBe('GATEX_REQUEST_LOG_NO_DETAIL')
    expect(message()).toBe('这类请求不保存请求内容。')
    expect($('[data-test=body-retry]')).toBeNull()
    await tab('response')
    expect(message()).toBe('这类请求不保存请求内容。')
    expect(bodyCalls()).toHaveLength(1) // a final answer is not asked for twice
  })

  it('nothing was recorded for this request', async () => {
    await open()
    await detail(9)
    await tab('response')
    expect(reason()).toBe('GATEX_REQUEST_LOG_NOT_RECORDED')
    expect(message()).toBe('这次请求没有保存内容（可能未被采集，或已过保存期）。')
    expect($('[data-test=body-retry]')).toBeNull()
  })

  it.each([
    ['GATEX_NOT_FOUND', '记录不存在，或你无权查看它的请求内容。'],
    ['GATEX_REQUEST_LOG_DISABLED', '请求内容记录未开启。']
  ])('404 %s', async (code, textWanted) => {
    await open()
    await detail(0)
    fault(404, code)
    await tab('request')
    expect(reason()).toBe(code)
    expect(message()).toBe(textWanted)
    expect($('[data-test=body-retry]')).toBeNull()
    expect($('[data-test=body-text]')).toBeNull()
  })

  it('503 GATEX_REQUEST_LOG_UNAVAILABLE: retry stays off until Retry-After has passed, with the countdown as the reason', async () => {
    await open()
    await detail(0)
    fault(503, 'GATEX_REQUEST_LOG_UNAVAILABLE', { 'retry-after': '7' })
    // Only the clock and the interval are faked: requests and the test's own polling keep real timers.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      await tab('request')
      const retry = () => $('[data-test=body-retry]') as HTMLButtonElement
      const waitText = () => $('[data-test=body-retry-wait]')?.textContent ?? null
      expect(reason()).toBe('GATEX_REQUEST_LOG_UNAVAILABLE')
      expect(message()).toBe('请求内容存储暂时不可用。')
      expect(retry().disabled).toBe(true)
      expect(waitText()).toBe('请在 7 秒后重试。')
      click(retry()) // a disabled button asks nothing
      await flushPromises()
      expect(bodyCalls()).toHaveLength(1) // and nothing was replayed behind the user's back

      vi.advanceTimersByTime(3000)
      await flushPromises()
      expect(waitText()).toMatch(/^请在 [34] 秒后重试。$/)
      expect(retry().disabled).toBe(true)

      vi.advanceTimersByTime(4100)
      await flushPromises()
      expect(waitText()).toBeNull()
      expect(retry().disabled).toBe(false)
      click(retry())
      await waitFor(() => !!$('[data-test=body-text]'))
      expect(bodyCalls()).toHaveLength(2)
      expect(text()).toContain('"model": "gpt-4o"')
    } finally {
      vi.useRealTimers()
    }
  })

  it('503 without a Retry-After can be retried at once', async () => {
    await open()
    await detail(0)
    fault(503, 'GATEX_REQUEST_LOG_UNAVAILABLE')
    await tab('request')
    expect(($('[data-test=body-retry]') as HTMLButtonElement).disabled).toBe(false)
    expect($('[data-test=body-retry-wait]')).toBeNull()
  })

  it('a reason this view has no text for goes through the shared error mapper, not the server\'s English', async () => {
    await open()
    await detail(0)
    fault(503, 'GATEX_UNAVAILABLE')
    await tab('request')
    expect(message()).toBe('团队系统暂不可用，请稍后重试')
    expect($('[data-test=body-error]')!.textContent).not.toContain('server says')
    click($('[role=dialog] button[aria-label]'))
    await waitFor(() => !$('[data-test=usage-detail-body]'))
    await detail(0)
    setMockFault({ method: 'GET', path: '/gatex/team/usage-records/:id/body', status: 429, body: { code: 429, message: 'rate limit exceeded' }, times: 1 })
    await tab('response')
    expect(message()).toBe('请求过于频繁，请稍后再试')
  })

  it('503 GATEX_REQUEST_LOG_AUDIT_FAILED: the body was withheld because the read could not be audited', async () => {
    await open()
    await detail(0)
    fault(503, 'GATEX_REQUEST_LOG_AUDIT_FAILED')
    await tab('response')
    expect(message()).toBe('这次查看未能写入审计记录，内容没有返回，请重试。')
    expect($('[data-test=body-text]')).toBeNull()
    click(btn('重试', $('[data-test=body-error]')!))
    await waitFor(() => !!$('[data-test=body-text]'))
    expect(bodyCalls()).toHaveLength(2)
  })

  it('an answer without a reason shows the server message and can be retried', async () => {
    await open()
    await detail(0)
    setMockFault({ method: 'GET', path: '/gatex/team/usage-records/:id/body', status: 500, body: { code: 500, message: 'upstream exploded' }, times: 1 })
    await tab('request')
    expect(message()).toBe('upstream exploded')
    expect($('[data-test=body-retry]')).not.toBeNull()
  })
})

describe('usage detail: who is offered the body tabs (request_log of the team context)', () => {
  /** The operator's switches, picked up the way the app does: with the next read of the team context. */
  const switches = async (patch: Parameters<typeof setMockRequestLog>[0]) => {
    setMockRequestLog(patch)
    await useSessionStore().refreshTeamContext()
  }

  it('request log off: no tabs, and nothing is ever asked', async () => {
    const { session } = await open('bob@gatex.dev', '/usage', 0, () => switches({ enabled: false }))
    expect(session.member!.request_log).toEqual({ enabled: false, can_read_team: false })
    await detail(0)
    expect(tabLabels()).toEqual([])
    expect(drawer().textContent).toContain('请求 ID')
    expect(bodyCalls()).toHaveLength(0)
  })

  it('a member: own records have the tabs (can_read_team is false, and is not needed)', async () => {
    const { session } = await open()
    expect(session.member!.request_log).toEqual({ enabled: true, can_read_team: false })
    await detail(0)
    expect(tabLabels()).toEqual(['概览', '请求', '响应'])
  })

  it('the tabs follow the capability, not a guess about whose row it is: a refusal is the server\'s typed answer', async () => {
    // A platform row of someone else, opened by the platform admin: offered, asked once, and the 404 is shown as such.
    await open('admin@gatex.dev', '/usage/all')
    await detail(0)
    expect(tabLabels()).toEqual(['概览', '请求', '响应'])
    expect(bodyCalls()).toHaveLength(0)
    fault(404, 'GATEX_NOT_FOUND')
    await tab('request')
    expect(bodyCalls()).toHaveLength(1)
    expect($('[data-test=body-error]')!.getAttribute('data-reason')).toBe('GATEX_NOT_FOUND')
    expect($('[data-test=body-error] p')!.textContent).toBe('记录不存在，或你无权查看它的请求内容。')
    expect($('[data-test=body-retry]')).toBeNull()
  })

  const rowOf = (email: string) => tableRows().findIndex((r) => cellsOf(r)[1].includes(email))

  it('a team admin who may read the team: a member\'s record has the tabs and the read goes through', async () => {
    const { session } = await open('alice@gatex.dev', '/usage/team')
    expect(session.member!.request_log).toEqual({ enabled: true, can_read_team: true })
    await detail(rowOf('dave@gatex.dev'))
    expect(tabLabels()).toEqual(['概览', '请求', '响应'])
    expect(bodyCalls()).toHaveLength(0)
    await tab('request')
    expect(bodyCalls()).toHaveLength(1)
    expect(bodyCalls()[0].url).toMatch(/^\/gatex\/team\/usage-records\/110\d\d\/body$/)
    expect(text()).toContain('"model"')
  })

  it('a team admin while the operator has team reading off: no tabs in the team list and no request; the own list keeps them', async () => {
    const { session, router } = await open('alice@gatex.dev', '/usage/team', 0, () => switches({ teamAdminRead: false }))
    expect(session.member!.request_log).toEqual({ enabled: true, can_read_team: false })
    // another member's row
    await detail(rowOf('dave@gatex.dev'))
    expect(tabLabels()).toEqual([])
    expect($('#tab-request')).toBeNull()
    expect(drawer().textContent).toContain('请求 ID')
    click($('[role=dialog] button[aria-label]'))
    await waitFor(() => !$('[data-test=usage-detail-body]'))
    // the admin's own row in the team list: the same (their own calls are read under 我的)
    await detail(rowOf('alice@gatex.dev'))
    expect(tabLabels()).toEqual([])
    click($('[role=dialog] button[aria-label]'))
    await waitFor(() => !$('[data-test=usage-detail-body]'))
    expect(bodyCalls()).toHaveLength(0)

    await router.push('/usage')
    await waitFor(() => page.get(/^\/usage$/).length === 1 && tableRows().length > 0)
    await detail(0)
    expect(tabLabels()).toEqual(['概览', '请求', '响应'])
    await tab('request')
    expect(bodyCalls()).toHaveLength(1)
    expect(bodyCalls()[0].url).toMatch(/^\/gatex\/team\/usage-records\/20\d\d\/body$/)
    expect(text()).toContain('"model"')
  })

  it('the platform admin in the platform-wide list: tabs on every row; the typed answer of the read is shown', async () => {
    await open('admin@gatex.dev', '/usage/all')
    await detail(0)
    expect(tabLabels()).toEqual(['概览', '请求', '响应'])
    fault(404, 'GATEX_REQUEST_LOG_NOT_RECORDED')
    await tab('request')
    expect($('[data-test=body-error]')!.textContent).toContain('这次请求没有保存内容')
  })
})
