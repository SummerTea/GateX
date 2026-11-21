<template>
  <div class="space-y-3 text-body leading-6 text-fg" data-test="legal-text">
    <template v-for="(b, i) in blocks" :key="i">
      <h2 v-if="b.kind === 'h1'" class="text-emphasis font-semibold">{{ b.text }}</h2>
      <h3 v-else-if="b.kind === 'h2'" class="pt-2 font-semibold">{{ b.text }}</h3>
      <h4 v-else-if="b.kind === 'h3'" class="font-medium">{{ b.text }}</h4>
      <ol v-else-if="b.kind === 'ol'" class="list-decimal space-y-1 pl-6">
        <li v-for="(item, j) in b.items" :key="j">{{ item }}</li>
      </ol>
      <ul v-else-if="b.kind === 'ul'" class="list-disc space-y-1 pl-6">
        <li v-for="(item, j) in b.items" :key="j">{{ item }}</li>
      </ul>
      <p v-else>{{ b.text }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

interface Block {
  kind: 'h1' | 'h2' | 'h3' | 'p' | 'ol' | 'ul'
  text: string
  items: string[]
}

/** Just enough Markdown for a statement: headings, paragraphs, lists. Everything is rendered as text. */
const props = defineProps<{ source: string }>()

const plain = (s: string): string => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1')

const blocks = computed<Block[]>(() => {
  const out: Block[] = []
  for (const raw of props.source.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '') continue
    const heading = /^(#{1,3})\s+(.*)$/.exec(line)
    const ordered = /^\d+[.、]\s+(.*)$/.exec(line)
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    const last = out[out.length - 1]
    if (heading) out.push({ kind: `h${heading[1].length}` as Block['kind'], text: plain(heading[2]), items: [] })
    else if (ordered || bullet) {
      const kind = ordered ? 'ol' : 'ul'
      const text = plain((ordered ?? bullet)![1])
      if (last?.kind === kind) last.items.push(text)
      else out.push({ kind, text: '', items: [text] })
    } else out.push({ kind: 'p', text: plain(line), items: [] })
  }
  return out
})
</script>
