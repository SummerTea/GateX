// Regenerates src/components/icons/modoDuotone.ts from modo-icon (MIT, the icon library of AIStack).
// Usage: node scripts/extract-modo-icons.mjs <a frontend dir with modo-icon, react and react-dom installed> src/components/icons/modoDuotone.ts Name1 Name2 ...
// The names are modo-icon base names without the Duotone suffix (Magnifier Add Pencil ...).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const [root, out, ...names] = process.argv.slice(2)
const resolve = createRequire(pathToFileURL(`${root}/package.json`)).resolve
const load = async (m) => {
  const mod = await import(pathToFileURL(resolve(m)).href)
  return mod.default ?? mod
}
const React = await load('react')
const { renderToStaticMarkup } = await load('react-dom/server')
const modo = await load('modo-icon')

const lines = []
const missing = []
for (const n of names) {
  const C = modo[`${n}Duotone`]
  if (!C) {
    missing.push(n)
    continue
  }
  const html = renderToStaticMarkup(React.createElement(C))
  const m = html.match(/^<svg[^>]*viewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>$/)
  if (!m) throw new Error(`unexpected markup ${n}`)
  if (m[1] !== '0 0 48 48') throw new Error(`viewBox ${n} ${m[1]}`)
  const key = n[0].toLowerCase() + n.slice(1)
  lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(m[2])},`)
}
if (missing.length) {
  console.error('MISSING', missing.join(' '))
  process.exit(1)
}
const head = `/**
 * Duotone icons (48 x 48 viewBox) generated from modo-icon@1.0.0 (MIT), the icon library of AIStack.
 * Each value is the SVG body of \`<Name>Duotone\`: the 0.25-opacity layer and the solid layer, both currentColor.
 * Regenerate with scripts/extract-modo-icons.mjs instead of editing by hand.
 */
export const modoDuotone = {
${lines.join('\n')}
} as const

export type ModoDuotoneName = keyof typeof modoDuotone
`
fs.writeFileSync(out, head)
console.log('wrote', names.length, 'icons')
