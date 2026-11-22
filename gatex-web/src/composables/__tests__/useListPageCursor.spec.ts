import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { textField } from '../listFields'
import { useListPage, type ListQuery } from '../useListPage'

interface Row {
  id: number
}
const fields = { q: textField() }
type Q = ListQuery<typeof fields>

let api: ReturnType<typeof useListPage<typeof fields, Row>>
let mounted: VueWrapper | null = null

/** Keyset pages of 2 rows over ids 1..5: the cursor is the last id seen ('c2', 'c4'), the last page has none. */
const keyset = (calls: Q[]) => async (q: Q) => {
  calls.push(q)
  const from = q.cursor ? Number(q.cursor.slice(1)) : 0
  const ids = [1, 2, 3, 4, 5].filter((i) => i > from).slice(0, 2)
  const last = ids[ids.length - 1]
  return { items: ids.map((id) => ({ id })), nextCursor: last < 5 ? `c${last}` : null }
}

async function setup(fetch: (q: Q) => Promise<{ items: Row[]; total?: number; nextCursor?: string | null }>, url = '/list') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/list',
        component: defineComponent({
          setup: () => {
            api = useListPage({ fields, fetch, paging: 'cursor' })
            return () => h('div')
          }
        })
      }
    ]
  })
  await router.push(url)
  await router.isReady()
  mounted = mount(RouterView, { global: { plugins: [router] } })
  await flushPromises()
  return router
}

afterEach(() => {
  mounted?.unmount()
  mounted = null
})

const ids = () => api.items.value.map((r) => r.id)

describe('useListPage cursor paging', () => {
  it('the first request carries a null cursor; the response cursor is what the next page sends', async () => {
    const calls: Q[] = []
    await setup(keyset(calls))
    expect(calls).toHaveLength(1)
    expect(calls[0].cursor).toBeNull()
    expect(ids()).toEqual([1, 2])
    expect(api.hasNext.value).toBe(true)
    expect(api.hasPrev.value).toBe(false)

    await api.nextPage()
    expect(calls[1].cursor).toBe('c2')
    expect(ids()).toEqual([3, 4])
    expect(api.page.value).toBe(2)
    expect(api.hasPrev.value).toBe(true)

    await api.nextPage()
    expect(calls[2].cursor).toBe('c4')
    expect(ids()).toEqual([5])
    expect(api.hasNext.value).toBe(false)
  })

  it('there is no way past the last page, and no jumping ahead', async () => {
    const calls: Q[] = []
    await setup(keyset(calls))
    await api.setPage(4)
    expect(calls).toHaveLength(1)
    await api.nextPage()
    await api.nextPage()
    await api.nextPage() // hasNext is false
    expect(calls).toHaveLength(3)
    expect(api.page.value).toBe(3)
  })

  it('back reuses the cursor of the page already visited', async () => {
    const calls: Q[] = []
    await setup(keyset(calls))
    await api.nextPage()
    await api.nextPage()
    await api.prevPage()
    expect(calls[3].cursor).toBe('c2')
    expect(ids()).toEqual([3, 4])
    await api.prevPage()
    expect(calls[4].cursor).toBeNull()
    expect(ids()).toEqual([1, 2])
    await api.prevPage() // already first
    expect(calls).toHaveLength(5)
  })

  it('a filter change starts again from the first page with a null cursor', async () => {
    const calls: Q[] = []
    await setup(keyset(calls))
    await api.nextPage()
    await api.apply({ q: 'gpt' })
    const last = calls[calls.length - 1]
    expect(last.cursor).toBeNull()
    expect(last.page).toBe(1)
    expect(last.filters.q).toBe('gpt')
    expect(api.page.value).toBe(1)
  })

  it('page size change and reload behave: size resets the cursors, reload keeps the page', async () => {
    const calls: Q[] = []
    await setup(keyset(calls))
    await api.nextPage()
    await api.reload()
    expect(calls[calls.length - 1].cursor).toBe('c2')
    await api.setPageSize(api.pageSize.value === 10 ? 20 : 10)
    expect(calls[calls.length - 1].cursor).toBeNull()
    expect(api.page.value).toBe(1)
  })

  it('the page number is never written to the URL, and a ?page= in it is ignored', async () => {
    const calls: Q[] = []
    const router = await setup(keyset(calls), '/list?page=3')
    expect(calls[0].page).toBe(1)
    expect(calls[0].cursor).toBeNull()
    await api.nextPage()
    expect(router.currentRoute.value.query.page).toBeUndefined()
  })

  it('without a total, total is the size of the page; an error clears the pager', async () => {
    let fail = false
    await setup(async (q) => {
      if (fail) throw new Error('boom')
      return { items: [{ id: q.page }], nextCursor: 'next' }
    })
    expect(api.total.value).toBe(1)
    expect(api.hasNext.value).toBe(true)
    fail = true
    await api.reload()
    expect(api.error.value).toBe('boom')
    expect(api.hasNext.value).toBe(false)
  })

  it('a double click on next moves one page: the second click waits for the cursor it would need', async () => {
    const calls: Q[] = []
    await setup(keyset(calls))
    const first = api.nextPage()
    const second = api.nextPage() // the response with the cursor of page 3 has not arrived
    expect(api.loading.value).toBe(true)
    await Promise.all([first, second])
    expect(calls.map((c) => c.cursor)).toEqual([null, 'c2'])
    expect(api.page.value).toBe(2)
    expect(ids()).toEqual([3, 4])
    // the stack is intact: the next click continues from page 2, back returns to page 1
    await api.nextPage()
    expect(calls[2].cursor).toBe('c4')
    expect(api.page.value).toBe(3)
    expect(ids()).toEqual([5])
    await api.prevPage()
    await api.prevPage()
    expect(calls.map((c) => c.cursor)).toEqual([null, 'c2', 'c4', 'c2', null])
    expect(ids()).toEqual([1, 2])
  })

  it('no move in either direction while a page is loading', async () => {
    const calls: Q[] = []
    await setup(keyset(calls))
    await api.nextPage()
    const reload = api.reload()
    // all three in the same tick as the reload: its response cannot have arrived
    void api.prevPage()
    void api.nextPage()
    void api.setPage(1)
    await reload
    await flushPromises()
    expect(calls.map((c) => c.cursor)).toEqual([null, 'c2', 'c2'])
    expect(api.page.value).toBe(2)
  })

  it('a filter change resets the cursor stack: the old cursors are never sent again', async () => {
    const calls: Q[] = []
    // Cursors are issued per filter: 'c2' under no filter, 'gpt-c2' under q=gpt.
    await setup(async (q) => {
      calls.push(q)
      const prefix = q.filters.q ? `${q.filters.q}-c` : 'c'
      const from = q.cursor ? Number(q.cursor.slice(prefix.length)) : 0
      return { items: [{ id: from + 1 }, { id: from + 2 }], nextCursor: from < 4 ? `${prefix}${from + 2}` : null }
    })
    await api.nextPage()
    await api.nextPage()
    expect(calls.map((c) => c.cursor)).toEqual([null, 'c2', 'c4'])
    expect(api.page.value).toBe(3)

    const applied = api.apply({ q: 'gpt' })
    await api.nextPage() // ignored: the first page of the new filter is still loading
    await applied
    expect(calls).toHaveLength(4)
    expect(calls[3]).toMatchObject({ cursor: null, page: 1 })
    expect(api.page.value).toBe(1)
    expect(api.hasPrev.value).toBe(false)

    await api.setPage(3) // page 3 was visited under the old filter; its cursor is gone
    expect(calls).toHaveLength(4)
    await api.nextPage()
    expect(calls[4]).toMatchObject({ cursor: 'gpt-c2', page: 2 })
    expect(calls[4].filters.q).toBe('gpt')
    await api.prevPage()
    expect(calls[5].cursor).toBeNull()
  })

  it('a failed page keeps the cursors leading to it: retry asks for the same page, back still works', async () => {
    const calls: Q[] = []
    let fail = false
    const ok = keyset(calls)
    await setup(async (q) => {
      if (fail) {
        calls.push(q)
        throw new Error('boom')
      }
      return ok(q)
    })
    await api.nextPage()
    fail = true
    await api.nextPage()
    expect(api.error.value).toBe('boom')
    expect(api.page.value).toBe(3)
    await api.nextPage() // nothing after a page that did not load
    expect(calls).toHaveLength(3)
    fail = false
    await api.reload()
    expect(calls[3].cursor).toBe('c4')
    expect(ids()).toEqual([5])
    await api.prevPage()
    expect(calls[4].cursor).toBe('c2')
  })

  it('a cursor the server no longer accepts (GATEX_INVALID_CURSOR) restarts from the first page instead of offering a retry with it', async () => {
    const calls: Q[] = []
    let dead = false
    const ok = keyset(calls)
    await setup(async (q) => {
      if (dead && q.cursor !== null) {
        calls.push(q)
        throw { status: 400, reason: 'GATEX_INVALID_CURSOR', message: 'invalid cursor' }
      }
      return ok(q)
    })
    await api.nextPage()
    dead = true
    await api.nextPage()
    expect(calls.map((c) => c.cursor)).toEqual([null, 'c2', 'c4', null])
    expect(api.page.value).toBe(1)
    expect(api.error.value).toBeNull()
    expect(ids()).toEqual([1, 2])
    expect(api.hasPrev.value).toBe(false)
    expect(api.hasNext.value).toBe(true)
  })

  it('GATEX_INVALID_CURSOR on a first page (no cursor was sent) is an ordinary error: no loop', async () => {
    const fetch = vi.fn(async () => {
      throw { status: 400, reason: 'GATEX_INVALID_CURSOR', message: 'invalid cursor' }
    })
    await setup(fetch)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(api.error.value).toBe('翻页位置已失效，请重新查询')
  })

  it('stale responses lose: only the latest request writes state', async () => {
    const resolvers: Array<() => void> = []
    const fetch = vi.fn((q: Q) => new Promise<{ items: Row[]; nextCursor: string | null }>((resolve) => resolvers.push(() => resolve({ items: [{ id: q.filters.q === 'a' ? 1 : 2 }], nextCursor: null }))))
    await setup(fetch)
    void api.apply({ q: 'a' })
    void api.apply({ q: 'b' })
    resolvers.forEach((r) => r())
    await flushPromises()
    expect(ids()).toEqual([2])
  })
})
