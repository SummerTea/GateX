import { describe, expect, it } from 'vitest'
import { displayStatus, showEmailUnder } from '../memberStatus'

describe('displayStatus', () => {
  it('is the server\'s display_status: a removed membership reads removed whatever its effective status', () => {
    expect(displayStatus({ status: 'removed', effective_status: 'disabled', display_status: 'removed' })).toBe('removed')
    expect(displayStatus({ status: 'active', effective_status: 'disabled', display_status: 'disabled' })).toBe('disabled')
    expect(displayStatus({ status: 'active', effective_status: 'active', display_status: 'active' })).toBe('active')
  })

  it('a server that does not send the field yet: removed for a removed row, otherwise the effective status', () => {
    expect(displayStatus({ status: 'removed', effective_status: 'disabled' })).toBe('removed')
    expect(displayStatus({ status: 'active', effective_status: 'disabled' })).toBe('disabled')
    expect(displayStatus({ status: 'disabled', effective_status: 'disabled', display_status: '' })).toBe('disabled')
  })
})

describe('showEmailUnder: one rule for the e-mail line under a name', () => {
  it('shown when there is a display name and it differs from the e-mail', () => {
    expect(showEmailUnder('Bob', 'bob@gatex.dev')).toBe(true)
  })

  it.each([
    ['the name IS the e-mail', 'bob@gatex.dev', 'bob@gatex.dev'],
    ['no name', '', 'bob@gatex.dev'],
    ['null name', null, 'bob@gatex.dev'],
    ['no e-mail', 'Bob', ''],
    ['undefined e-mail', 'Bob', undefined]
  ])('not shown: %s', (_n, name, email) => {
    expect(showEmailUnder(name, email)).toBe(false)
  })
})
