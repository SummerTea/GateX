import type { RouteLocationRaw } from 'vue-router'
import { formatDate } from '@/components/house'

/**
 * A request that succeeded is listed under the client's request id with a `client:` prefix (as the server
 * writes it): shown and copied without the prefix. The call list's filter still takes the full value.
 */
export const displayRequestId = (id: string): string => (id.startsWith('client:') ? id.slice('client:'.length) : id)

/**
 * 调用明细 · 全平台 opened on one request: its id (the list's `request` filter is an exact match) and the day it
 * happened (the list otherwise shows the last seven days, which an older failure would fall out of).
 */
export function usageLinkOf(requestId: string, at?: string | null): RouteLocationRaw {
  const day = at && !Number.isNaN(new Date(at).getTime()) ? formatDate(new Date(at)) : ''
  return { path: '/usage/all', query: { request: requestId, ...(day ? { range_from: day, range_to: day } : {}) } }
}
