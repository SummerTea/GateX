/** teamsvc.RemovalReclaimNote and teamsvc.SettleNote: the notes of ledger rows GateX writes itself, by i18n key. */
const SYSTEM_NOTES = new Map([
  ['gatex:removed_member', 'team.transfers.note.removedMember'],
  ['gatex:settle', 'team.transfers.note.settle']
])

/** A note the system wrote is named; a note somebody typed is shown as typed. */
export function transferNote(notes: string, t: (key: string) => string): string {
  const key = SYSTEM_NOTES.get(notes)
  return key ? t(key) : notes
}

/**
 * The ledger kinds (domain.TransferKind*), in the order the kind filters offer them: transfer / reclaim between an
 * administrator and a member, mint (a platform administrator creates balance: no `from`) and deduct (a platform
 * administrator takes balance off a member: no `to`, the money leaves the system).
 */
export const TRANSFER_KINDS = ['transfer', 'reclaim', 'mint', 'deduct'] as const
export type KnownTransferKind = (typeof TRANSFER_KINDS)[number]

/** 调拨 / 收回 / 发放 / 扣减; a kind this console does not know yet is shown as the server sent it. */
export function transferKindLabel(kind: string, t: (key: string) => string, te: (key: string) => boolean): string {
  return te(`team.transfers.kind.${kind}`) ? t(`team.transfers.kind.${kind}`) : kind
}
