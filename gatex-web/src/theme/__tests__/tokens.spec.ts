import { describe, expect, it } from 'vitest'
import resolveConfig from 'tailwindcss/resolveConfig'
import tailwindConfig from '../../../tailwind.config'
import { palette } from '../tokens'

const resolved = resolveConfig(tailwindConfig) as any

describe('tokens -> tailwind', () => {
  it('brand-500 is #2d72d2 and flows into the resolved Tailwind config', () => {
    expect(palette.primary[500]).toBe('#2d72d2')
    expect(resolved.theme.colors.brand['500']).toBe('#2d72d2')
  })

  it('maps ink/semantic colours and layout tokens', () => {
    expect(resolved.theme.colors.ink['50']).toBe('#f6f7f9')
    expect(resolved.theme.colors.fg).toBe('var(--text)')
    expect(resolved.theme.colors['border-strong']).toBe('var(--border-primary)')
    expect(resolved.theme.spacing.ctl).toBe('30px')
    expect(resolved.theme.spacing.tr).toBe('48px')
    expect(resolved.theme.borderRadius.DEFAULT).toBe('4px')
    expect(resolved.theme.width['drawer-lg']).toBe('960px')
    expect(resolved.darkMode).toBe('class')
  })
})
