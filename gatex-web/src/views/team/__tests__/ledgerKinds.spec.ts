import { describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import { actionLabel, KNOWN_ACTIONS } from '@/views/platform/auditActions'
import { TRANSFER_KINDS, transferKindLabel, transferNote } from '../transferNotes'

const { t, te } = i18n.global

describe('ledger kinds', () => {
  it('every kind the ledgers can hold has its name; deduct is 扣减', () => {
    expect(TRANSFER_KINDS.map((k) => transferKindLabel(k, t, te))).toEqual(['调拨', '收回', '发放', '扣减'])
  })

  it('a kind this console does not know is shown as sent, never as a raw i18n key', () => {
    expect(transferKindLabel('refund', t, te)).toBe('refund')
  })

  it('system notes are still named', () => {
    expect(transferNote('gatex:settle', t)).toBe('结清')
    expect(transferNote('退款', t)).toBe('退款')
  })
})

describe('audit action of the deduct route', () => {
  it('POST /gatex/admin/members/:id/deduct is 扣减余额, next to the mint route\'s 发放余额, and in the filter', () => {
    expect(actionLabel('gatex.admin.members.deduct.create')).toBe('扣减余额')
    expect(actionLabel('gatex.admin.members.mint.create')).toBe('发放余额')
    expect(KNOWN_ACTIONS).toContainEqual({ value: 'gatex.admin.members.deduct.create', label: '扣减余额' })
  })
})
