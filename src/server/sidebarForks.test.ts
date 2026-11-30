import { describe, expect, it, vi } from 'vitest'
import { sidebarThreadPage, verifiedForkSummary } from './sidebarForks'

const row = { id: 'fork-1', name: '', cwd: '/project', source: 'vscode', createdAt: 1, updatedAt: 2, preview: '', historyMode: 'paginated' }
const params = { archived: false, sortKey: 'updated_at', modelProviders: [], limit: 2, cursor: null }
const forks = ['fork-1', 'fork-2', 'fork-3', 'fork-4'].map(id => verifiedForkSummary({ ...row, id }, 'parent')!)

describe('sidebar-only fork pages', () => {
  it('requires interactive, persistent fork metadata rather than a title or a subagent relation', () => {
    expect(verifiedForkSummary({ ...row, name: 'Fork: looks real' }, undefined)).toBeUndefined()
    for (const change of [{ parentThreadId: 'agent' }, { source: { subAgent: {} } }, { attachedToThreadId: 'owner' },
      { ephemeral: true }, { forkedFromId: 'other' }, { preview: 'not empty' }, { createdAt: Infinity }]) {
      expect(verifiedForkSummary({ ...row, ...change }, 'parent')).toBeUndefined()
    }
    expect(forks[0]).toMatchObject({ id: 'fork-1', forkedFromId: 'parent', historyMode: 'paginated', webuiHiddenFork: true })
  })

  it('keeps page sizes bounded and resumes the untouched native cursor after the fork pages', async () => {
    const native = vi.fn(async ({ cursor }) => ({ data: [{ id: cursor ? 'last' : 'first' }], nextCursor: cursor ? null : 'native-next' }))
    let cursor: string | null = null
    const ids: string[] = []
    do {
      const page = await sidebarThreadPage({ ...params, cursor }, forks, native) as { data: { id: string }[]; nextCursor: string | null }
      expect(page.data.length).toBeLessThanOrEqual(2)
      ids.push(...page.data.map(item => item.id))
      cursor = page.nextCursor
    } while (cursor)
    expect(ids).toEqual(['first', 'fork-1', 'fork-2', 'fork-3', 'fork-4', 'last'])
    expect(native.mock.calls.map(([page]) => [page.limit, page.cursor])).toEqual([[1, null], [2, 'native-next']])
  })

  it('does not supplement searches, provider filters or native rows already present', async () => {
    const native = vi.fn(async () => ({ data: [{ id: 'fork-1' }], nextCursor: null }))
    for (const extra of [{ searchTerm: 'hidden' }, { modelProviders: ['other'] }, { currentAccountOnly: true }]) {
      expect(await sidebarThreadPage({ ...params, ...extra }, forks, native)).toEqual(await native())
    }
    expect(await sidebarThreadPage(params, forks.slice(0, 1), native)).toEqual(await native())
  })

  it('retains verified lineage when a native archive row becomes visible without its fork metadata', async () => {
    const native = vi.fn(async () => ({ data: [{ id: 'fork-1', name: 'native title', forkedFromId: null }], nextCursor: null }))
    expect(await sidebarThreadPage({ ...params, archived: true }, [], native, () => 'parent'))
      .toEqual({ data: [{ id: 'fork-1', name: 'native title', forkedFromId: 'parent' }], nextCursor: null })
  })
})
