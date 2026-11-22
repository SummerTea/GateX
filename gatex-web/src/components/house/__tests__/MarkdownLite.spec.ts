import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import MarkdownLite, { MARKDOWN_LINE_LIMIT } from '../MarkdownLite'

afterEach(cleanup)

const render = (source: string): HTMLElement => {
  mountReal(MarkdownLite, { props: { source } })
  return document.querySelector('[data-test=markdown]') as HTMLElement
}
const tags = (root: Element) => [...root.querySelectorAll('*')].map((e) => e.tagName.toLowerCase())

describe('MarkdownLite: the small set of Markdown it reads', () => {
  it('headings, paragraphs, lists, fenced code, bold, inline code and http(s) links', () => {
    const el = render(['# 标题', '', '第一段 **重点** 和 `code`。', '第二行', '', '- 甲', '- 乙 [链接](https://example.invalid/a?b=1)', '', '1. 一', '2. 二', '', '```', 'const a = "<b>"', '```'].join('\n'))
    expect(tags(el)).toEqual(['h3', 'p', 'strong', 'code', 'ul', 'li', 'li', 'a', 'ol', 'li', 'li', 'pre'])
    expect(el.querySelector('h3')!.textContent).toBe('标题')
    expect(el.querySelector('p')!.textContent).toBe('第一段 重点 和 code。\n第二行')
    expect(el.querySelector('pre')!.textContent).toBe('const a = "<b>"')
    const a = el.querySelector('a')!
    expect([a.textContent, a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')]).toEqual(['链接', 'https://example.invalid/a?b=1', '_blank', 'noopener noreferrer nofollow'])
  })

  it('unmatched markers stay the characters they are', () => {
    const el = render('2 * 3 ** 4 和 `未闭合')
    expect(tags(el)).toEqual(['p'])
    expect(el.textContent).toBe('2 * 3 ** 4 和 `未闭合')
  })
})

describe('MarkdownLite: nothing an author writes becomes markup or script', () => {
  const win = window as unknown as Record<string, unknown>

  it('HTML is shown as text: no element, no handler, no script runs', async () => {
    const source = '<script>window.__md_pwned = 1</script>\n\n<img src=x onerror="window.__md_pwned = 2">\n\n<b onclick="window.__md_pwned = 3">粗</b> <iframe src="javascript:window.__md_pwned=4"></iframe>\n\n<svg onload="window.__md_pwned=5"></svg>'
    const el = render(source)
    expect(tags(el).every((t) => t === 'p')).toBe(true)
    for (const bad of ['script', 'img', 'b', 'iframe', 'svg']) expect(el.querySelector(bad)).toBeNull()
    expect([...el.querySelectorAll('*')].flatMap((e) => e.getAttributeNames()).filter((n) => n.startsWith('on'))).toEqual([])
    expect(el.textContent).toContain('<script>window.__md_pwned = 1</script>')
    expect(el.textContent).toContain('<img src=x onerror="window.__md_pwned = 2">')
    await new Promise((r) => setTimeout(r, 20))
    expect(win.__md_pwned).toBeUndefined()
  })

  it('a link is a link only to http(s): javascript:, data:, vbscript: and relative targets stay text', () => {
    const el = render(['[a](javascript:window.__md_pwned=6)', '[b](data:text/html,<script>1</script>)', '[c](vbscript:x)', '[d](/console/admin)', '[e](JaVaScRiPt:alert(1))', '[f](https://ok.example.invalid/"onmouseover="x)', '[g](http://ok.example.invalid/)'].join('\n\n'))
    const anchors = [...el.querySelectorAll('a')]
    expect(anchors.map((a) => a.getAttribute('href'))).toEqual(['http://ok.example.invalid/'])
    expect(el.textContent).toContain('[a](javascript:window.__md_pwned=6)')
    expect(el.textContent).toContain('[f](https://ok.example.invalid/"onmouseover="x)')
    expect(win.__md_pwned).toBeUndefined()
  })

  it('protocol-relative, scheme-less and space-led targets are no links either', () => {
    const source = ['[a](//evil.example.invalid/x)', '[b]( javascript:window.__md_pwned=7)', '[c](\tjavascript:alert(1))', '[d](evil.example.invalid)', '[e](https:evil.example.invalid)', '[f](http://ok.example.invalid/a)'].join('\n\n')
    const el = render(source)
    expect([...el.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['http://ok.example.invalid/a'])
    expect(el.textContent).toContain('[a](//evil.example.invalid/x)')
    expect(el.textContent).toContain('[b]( javascript:window.__md_pwned=7)')
    expect(win.__md_pwned).toBeUndefined()
  })

  it('pathological input is read in bounded time: 50 000 "[" on one line, and unclosed links one after another', () => {
    for (const source of ['['.repeat(50000), '[a](x'.repeat(10000), '*a'.repeat(25000),'[a]('.repeat(12500)]) {
      const start = performance.now()
      const el = render(source)
      const took = performance.now() - start
      expect(took).toBeLessThan(500)
      expect(el.textContent).toBe(source)
      expect(el.querySelector('a')).toBeNull()
      cleanup()
    }
  })

  it('markers past the per-line limit are left as text; the next line is read again', () => {
    const el = render(`${'x'.repeat(MARKDOWN_LINE_LIMIT)}**late**\n**early**`)
    expect([...el.querySelectorAll('strong')].map((s) => s.textContent)).toEqual(['early'])
    expect(el.textContent).toBe(`${'x'.repeat(MARKDOWN_LINE_LIMIT)}**late**\nearly`)
  })

  it('markup inside bold, code, list items and headings is text too', () => {
    const el = render('# <img src=x onerror=alert(1)>\n\n- **<script>1</script>**\n- `<svg onload=1>`')
    expect(tags(el)).toEqual(['h3', 'ul', 'li', 'strong', 'li', 'code'])
    expect(el.querySelector('strong')!.textContent).toBe('<script>1</script>')
    expect(el.querySelector('h3')!.textContent).toBe('<img src=x onerror=alert(1)>')
  })
})
