import { mintBalance as mint, transferBalance as transfer } from '@/api/team'

/** Ledger rows written through the mock API as the signed-in user (the page tests seed their data with these). */
export const transferBalance = (memberId: number, amount: number, key: string, notes = '') => transfer(memberId, { amount, direction: 'grant', ...(notes ? { notes } : {}) }, key)
export const reclaimBalance = (memberId: number, amount: number, key: string, notes = '') => transfer(memberId, { amount, direction: 'reclaim', ...(notes ? { notes } : {}) }, key)
export const mintBalance = (memberId: number, amount: number, key: string, notes = '') => mint(memberId, { amount, ...(notes ? { notes } : {}) }, key)
