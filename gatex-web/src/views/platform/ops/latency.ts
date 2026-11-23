/**
 * A bucket of the latency histogram is named by the server `0-100ms`, `500-1000ms`, `2000ms+`. The axis has room for
 * about seven characters a bucket on a phone, so the unit goes to the title (毫秒) and thousands are written `k`:
 * `0-100`, `500-1k`, `2k+`. A name of another shape is kept as it is.
 */
export function latencyLabel(range: string): string {
  const m = /^(\d+)(?:-(\d+))?ms(\+)?$/.exec(range.trim())
  if (!m) return range
  const k = (n: string): string => (Number(n) >= 1000 && Number(n) % 1000 === 0 ? `${Number(n) / 1000}k` : n)
  const [, from, to, open] = m
  return to !== undefined ? `${k(from)}-${k(to)}` : open ? `${k(from)}+` : k(from)
}
