const pad = (n: number) => String(n).padStart(2, '0')

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** `2026-11-21` from an ISO timestamp (local time). */
export function formatDay(iso: string | null | undefined): string {
  return iso ? formatDateTime(iso).slice(0, 10) : ''
}

/** `YYYY-MM-DD` of a Date in local time. */
export function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** `$1,234.50`, `-$3.20`. Never prints `-$0.00`. */
export function formatMoney(n: number, digits = 2): string {
  const v = Number.isFinite(n) ? n : 0
  const text = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const negative = v < 0 && Number(text.replace(/,/g, '')) !== 0
  return `${negative ? '-' : ''}$${text}`
}

const UNITS: Array<[number, string]> = [
  [1e3, 'K'],
  [1e6, 'M'],
  [1e9, 'B']
]
const round1 = (x: number) => Math.round(x * 10) / 10

/** `999`, `1.2K`, `3.4M`, `1B`: one decimal, trailing `.0` dropped, promotes a unit when rounding reaches the next one. */
export function formatCompact(n: number): string {
  const v = Number.isFinite(n) ? n : 0
  const abs = Math.abs(v)
  if (abs < 1e3) return String(Math.round(v))
  let i = abs >= 1e9 ? 2 : abs >= 1e6 ? 1 : 0
  let scaled = round1(abs / UNITS[i][0])
  if (scaled >= 1000 && i < UNITS.length - 1) {
    i++
    scaled = round1(abs / UNITS[i][0])
  }
  return `${v < 0 ? '-' : ''}${scaled.toFixed(1).replace(/\.0$/, '')}${UNITS[i][1]}`
}
