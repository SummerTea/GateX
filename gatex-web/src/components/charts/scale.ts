export interface ChartPoint {
  label: string
  value: number
}

export interface Coord {
  x: number
  y: number
  label: string
  value: number
  /** The value is not a number: the line breaks here (a gap, not a zero). */
  gap?: boolean
}

/** One line of a multi-series chart. */
export interface ChartSeries {
  key: string
  label: string
  points: ChartPoint[]
  /** `right`: scaled to its own maximum, which the right edge of the chart names. */
  axis?: 'left' | 'right'
  dashed?: boolean
  /** Index into SERIES_CLASSES (default: the series' own position). */
  colour?: number
  /** Formats this series' values in the tooltip (and the right axis). */
  formatValue?: (n: number) => string
  /** The fixed top of this series' axis (a percentage: 100) instead of its own maximum. */
  max?: number
}

const finite = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0)

/**
 * The top of the value axis: the largest value, whatever its magnitude (costs are often far below 1), and 1
 * when nothing is positive (an all-zero series still has a baseline).
 */
export function axisMax(values: number[]): number {
  const max = Math.max(0, ...values.map(finite))
  return max > 0 ? max : 1
}

export interface NiceAxis {
  /** The top of the axis: the last tick, never below the largest value. */
  max: number
  step: number
  /** 0, step, 2 step ... max. */
  ticks: number[]
}

const STEP_MULTIPLES = [1, 2, 2.5, 5]
const round12 = (n: number): number => Number(n.toPrecision(12))

/**
 * Round ticks for a value axis from 0 to at least `top`: a step of 1, 2, 2.5 or 5 times a power of ten, as few as
 * 3 and as many as 5 intervals (so 4 to 6 ticks with the zero), the axis ending on a tick. Of the steps that fit,
 * the one with the lowest top wins (the least empty room above the data); of those, the one nearest `want`
 * intervals (4 unless the other axis of a chart asks for its own count, so the grid lines serve both).
 * Nothing positive (0, NaN, negative) is an axis of 0..1.
 */
export function niceTicks(top: number, want = 4): NiceAxis {
  const max = Number.isFinite(top) && top > 0 ? top : 1
  const e0 = Math.floor(Math.log10(max))
  const eps = 1e-9 * max
  let best: { step: number; n: number } | null = null
  for (let e = e0 - 2; e <= e0 + 1; e++) {
    for (const m of STEP_MULTIPLES) {
      const step = m * 10 ** e
      const n = Math.ceil(max / step - 1e-9)
      if (n < 3 || n > 5) continue
      const lower = best === null || n * step < best.n * best.step - eps
      const same = best !== null && Math.abs(n * step - best.n * best.step) <= eps
      if (lower || (same && best !== null && Math.abs(n - want) < Math.abs(best.n - want))) best = { step, n }
    }
  }
  // Unreachable for a finite positive value (the steps cover a factor of 10 and each decade holds a fit); a guard for the extremes.
  const { step, n } = best ?? { step: max / 4, n: 4 }
  return { max: round12(n * step), step: round12(step), ticks: Array.from({ length: n + 1 }, (_, i) => round12(i * step)) }
}

/**
 * Screen coordinates of an evenly spaced series inside a `w` x `h` box with `pad` on every side.
 * One point sits in the middle so it can still be drawn.
 */
export function coords(points: ChartPoint[], w: number, h: number, pad = 6, top?: number): Coord[] {
  const max = top ?? axisMax(points.map((p) => p.value))
  const inner = { w: w - pad * 2, h: h - pad * 2 }
  return points.map((p, i) => ({
    x: points.length === 1 ? w / 2 : pad + (inner.w * i) / (points.length - 1),
    y: pad + inner.h - (finite(p.value) / max) * inner.h,
    label: p.label,
    value: p.value,
    ...(Number.isFinite(p.value) ? {} : { gap: true })
  }))
}

/**
 * `M x y L x y ...` for the line, and the same path closed down to the baseline for the area fill.
 * A gap (a value that is not a number) breaks the line: it restarts after the gap, and a point alone between
 * gaps is drawn as a zero-length stroke (a dot, with round caps). The area is drawn over the points that exist.
 */
export function paths(cs: Coord[], h: number, pad = 6): { line: string; area: string } {
  // The runs of points between gaps.
  const runs: Coord[][] = []
  for (const c of cs) {
    if (c.gap) runs.push([])
    else if (runs.length === 0) runs.push([c])
    else runs[runs.length - 1].push(c)
  }
  const drawn = runs.filter((r) => r.length > 0)
  if (drawn.length === 0) return { line: '', area: '' }
  const at = (c: Coord): string => `${c.x.toFixed(1)} ${c.y.toFixed(1)}`
  const base = h - pad
  // A run alone is a zero-length stroke (a dot, with round caps).
  const lineOf = (r: Coord[]): string => (r.length === 1 ? `M${at(r[0])} L${at(r[0])}` : r.map((c, i) => `${i === 0 ? 'M' : 'L'}${at(c)}`).join(' '))
  // Each run is closed down to the baseline on its own: the fill never spans a gap.
  const areaOf = (r: Coord[]): string => `${lineOf(r)} L${r[r.length - 1].x.toFixed(1)} ${base} L${r[0].x.toFixed(1)} ${base} Z`
  return { line: drawn.map(lineOf).join(' '), area: drawn.map(areaOf).join(' ') }
}

/**
 * The same runs as `paths`, drawn as monotone cubic curves (recharts `type="monotone"`, as AIStack's charts are):
 * `M x y C ...` per run; the curve never overshoots between two points, so a flat stretch stays flat.
 */
export function smoothPaths(cs: Coord[], h: number, pad = 6): { line: string; area: string } {
  const runs: Coord[][] = []
  for (const c of cs) {
    if (c.gap) runs.push([])
    else if (runs.length === 0) runs.push([c])
    else runs[runs.length - 1].push(c)
  }
  const drawn = runs.filter((r) => r.length > 0)
  if (drawn.length === 0) return { line: '', area: '' }
  const n = (v: number): string => v.toFixed(1)
  const at = (c: Coord): string => `${n(c.x)} ${n(c.y)}`
  const base = h - pad
  const lineOf = (r: Coord[]): string => {
    if (r.length === 1) return `M${at(r[0])} L${at(r[0])}`
    if (r.length === 2) return `M${at(r[0])} L${at(r[1])}`
    // Fritsch-Carlson tangents.
    const k = r.length
    const dx: number[] = []
    const m: number[] = []
    for (let i = 0; i < k - 1; i++) {
      dx.push(r[i + 1].x - r[i].x)
      m.push(dx[i] === 0 ? 0 : (r[i + 1].y - r[i].y) / dx[i])
    }
    const tangent: number[] = [m[0]]
    for (let i = 1; i < k - 1; i++) tangent.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2)
    tangent.push(m[k - 2])
    for (let i = 0; i < k - 1; i++) {
      if (m[i] === 0) {
        tangent[i] = 0
        tangent[i + 1] = 0
        continue
      }
      const a = tangent[i] / m[i]
      const b = tangent[i + 1] / m[i]
      const q = a * a + b * b
      if (q > 9) {
        const t = 3 / Math.sqrt(q)
        tangent[i] = t * a * m[i]
        tangent[i + 1] = t * b * m[i]
      }
    }
    let d = `M${at(r[0])}`
    for (let i = 0; i < k - 1; i++) {
      const h3 = dx[i] / 3
      d += ` C${n(r[i].x + h3)} ${n(r[i].y + tangent[i] * h3)} ${n(r[i + 1].x - h3)} ${n(r[i + 1].y - tangent[i + 1] * h3)} ${at(r[i + 1])}`
    }
    return d
  }
  const areaOf = (r: Coord[]): string => `${lineOf(r)} L${n(r[r.length - 1].x)} ${base} L${n(r[0].x)} ${base} Z`
  return { line: drawn.map(lineOf).join(' '), area: drawn.map(areaOf).join(' ') }
}

export interface Slice {
  label: string
  value: number
  /** Index into SERIES_CLASSES (default: the slice's own position): a category keeps its colour whichever others are present. */
  colour?: number
}

/** Share (0..1) of each slice; non-positive values count as 0, an empty total gives all 0. */
export function shares(slices: Slice[]): number[] {
  const total = slices.reduce((s, x) => s + finite(x.value), 0)
  return slices.map((x) => (total > 0 ? finite(x.value) / total : 0))
}

/** Categorical colours of the house palette, in order of use (Tailwind classes, light theme). */
export const SERIES_CLASSES = [
  // AIStack dashboard CHART_COLORS / TOKEN_TREND_COLORS shades, keeping the house order (brand, success, warning, danger, …).
  { stroke: 'stroke-brand-500', bg: 'bg-brand-500', fill: 'fill-brand-500', text: 'text-brand-500' },
  { stroke: 'stroke-success-400', bg: 'bg-success-400', fill: 'fill-success-400', text: 'text-success-400' },
  { stroke: 'stroke-warning-400', bg: 'bg-warning-400', fill: 'fill-warning-400', text: 'text-warning-500' },
  { stroke: 'stroke-danger-400', bg: 'bg-danger-400', fill: 'fill-danger-400', text: 'text-danger-400' },
  { stroke: 'stroke-brand-300', bg: 'bg-brand-300', fill: 'fill-brand-300', text: 'text-brand-300' },
  { stroke: 'stroke-success-600', bg: 'bg-success-600', fill: 'fill-success-600', text: 'text-success-600' },
  { stroke: 'stroke-warning-600', bg: 'bg-warning-600', fill: 'fill-warning-600', text: 'text-warning-600' },
  { stroke: 'stroke-danger-300', bg: 'bg-danger-300', fill: 'fill-danger-300', text: 'text-danger-300' },
  /** Index 8: grey, for "the rest" (never reached by cycling in order of use for fewer than nine series). */
  { stroke: 'stroke-ink-400', bg: 'bg-ink-400', fill: 'fill-ink-400', text: 'text-ink-400' }
] as const
