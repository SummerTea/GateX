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
