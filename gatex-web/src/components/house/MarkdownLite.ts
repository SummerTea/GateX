import { defineComponent, h, type PropType, type VNode } from 'vue'

/**
 * Text written by an administrator (an announcement, the price note of the model catalogue), shown safely.
 *
 * Upstream's console renders such text as Markdown through `marked` + DOMPurify into `v-html`. Here nothing
 * is ever inserted as HTML: the text is read into a small fixed set of elements built as virtual nodes
 * (paragraphs, headings, lists, fenced code, **bold**, `code`, and links to http(s) addresses), and every
 * piece of content is a text node. Anything else, HTML tags included, stays the characters it is.
 * So `<img onerror=...>` or `<script>` in a text is shown as that text, and a `javascript:` link is no link.
 */

type Inline = string | VNode

const SAFE_URL = /^https?:\/\/[^\s<>"']+$/i

/** Characters of one line that are read for markers; what follows on that line is shown as it is. */
export const MARKDOWN_LINE_LIMIT = 10000

/**
 * **bold**, `code`, [label](https://...). Unmatched markers are literal.
 * Read line by line (no marker spans lines) and only up to MARKDOWN_LINE_LIMIT characters of a line, so the
 * work is bounded whatever an author pastes; the label class excludes `[` so a run of `[` is not rescanned
 * from every one of them.
 */
function inline(text: string): Inline[] {
  const out: Inline[] = []
  text.split('\n').forEach((line, i) => {
    if (i > 0) out.push('\n')
    out.push(...inlineLine(line.slice(0, MARKDOWN_LINE_LIMIT)))
    if (line.length > MARKDOWN_LINE_LIMIT) out.push(line.slice(MARKDOWN_LINE_LIMIT))
  })
  return out
}

function inlineLine(text: string): Inline[] {
  const out: Inline[] = []
  const re = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^[\]\n]+)\]\(([^)\s]{1,2048})\)/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    if (m[1] !== undefined) out.push(h('strong', { class: 'font-medium text-fg' }, m[1]))
    else if (m[2] !== undefined) out.push(h('code', { class: 'rounded bg-canvas px-1 font-mono text-caption' }, m[2]))
    else if (SAFE_URL.test(m[4])) out.push(h('a', { href: m[4], target: '_blank', rel: 'noopener noreferrer nofollow', class: 'text-brand-500 underline hover:text-brand-600' }, m[3]))
    else out.push(m[0])
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function blocks(source: string): VNode[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const out: VNode[] = []
  let para: string[] = []
  let list: { ordered: boolean; items: string[] } | null = null
  const flushPara = () => {
    if (para.length) out.push(h('p', { class: 'whitespace-pre-wrap break-words' }, inline(para.join('\n'))))
    para = []
  }
  const flushList = () => {
    if (list) out.push(h(list.ordered ? 'ol' : 'ul', { class: [list.ordered ? 'list-decimal' : 'list-disc', 'space-y-1 pl-5'] }, list.items.map((x) => h('li', { class: 'break-words' }, inline(x)))))
    list = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^```/.test(line)) {
      flushPara()
      flushList()
      const code: string[] = []
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i])
      out.push(h('pre', { class: 'overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-canvas p-3 font-mono text-caption' }, code.join('\n')))
      continue
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line)
    const item = /^\s*(?:([-*])|(\d+)[.)])\s+(.+)$/.exec(line)
    if (heading) {
      flushPara()
      flushList()
      out.push(h(`h${Math.min(heading[1].length + 2, 6)}`, { class: 'font-medium text-fg' }, inline(heading[2])))
    } else if (item) {
      flushPara()
      const ordered = item[2] !== undefined
      if (list && list.ordered !== ordered) flushList()
      list ??= { ordered, items: [] }
      list.items.push(item[3])
    } else if (line.trim() === '') {
      flushPara()
      flushList()
    } else {
      flushList()
      para.push(line)
    }
  }
  flushPara()
  flushList()
  return out
}

export default defineComponent({
  name: 'MarkdownLite',
  props: { source: { type: String as PropType<string>, default: '' } },
  setup(props) {
    return () => h('div', { class: 'space-y-2 text-body text-fg', 'data-test': 'markdown' }, blocks(props.source))
  }
})
