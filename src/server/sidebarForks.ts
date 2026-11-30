export type SidebarFork = {
  id: string
  webuiHiddenFork: true
  forkedFromId: string
  name: string
  cwd: string
  preview: ''
  createdAt: number
  updatedAt: number
  historyMode: 'paginated' | 'legacy'
}

const PREFIX = 'webui:forks:'

export function verifiedForkSummary(row: Record<string, unknown>, parent: string | undefined): SidebarFork | undefined {
  if (!parent || parent === row.id || (row.forkedFromId != null && row.forkedFromId !== parent)) return
  if (typeof row.source !== 'string' || !['cli', 'vscode', 'appServer'].includes(row.source) ||
    row.parentThreadId || row.attachedToThreadId || row.ephemeral) return
  if (row.preview !== '' || typeof row.id !== 'string' || typeof row.cwd !== 'string') return
  const { createdAt, updatedAt } = row
  if (typeof createdAt !== 'number' || typeof updatedAt !== 'number' ||
    !Number.isFinite(new Date(createdAt * 1000).getTime()) || !Number.isFinite(new Date(updatedAt * 1000).getTime())) return
  return {
    id: row.id, webuiHiddenFork: true, forkedFromId: parent, name: typeof row.name === 'string' ? row.name.slice(0, 512) : '',
    cwd: row.cwd, preview: '', createdAt, updatedAt, historyMode: row.historyMode === 'paginated' ? 'paginated' : 'legacy',
  }
}

export async function sidebarThreadPage(
  params: Record<string, unknown>,
  forks: readonly SidebarFork[],
  nativeList: (params: Record<string, unknown>) => Promise<unknown>,
  forkParent: (id: string) => string | undefined = () => undefined,
): Promise<unknown> {
  const cursor = params.cursor
  const limit = params.limit
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200 ||
    Object.keys(params).some(key => !['archived', 'limit', 'sortKey', 'modelProviders', 'cursor'].includes(key)) ||
    params.sortKey !== 'updated_at' || !Array.isArray(params.modelProviders) || params.modelProviders.length) return nativeList(params)

  if (typeof cursor === 'string' && cursor.startsWith(PREFIX)) {
    const [archived, after, nextNative] = JSON.parse(cursor.slice(PREFIX.length))
    if (archived !== params.archived || typeof after !== 'string' || (nextNative !== null && typeof nextNative !== 'string')) throw new Error('Invalid sidebar cursor')
    let start = 0, end = forks.length
    while (start < end) {
      const middle = Math.floor((start + end) / 2)
      if (forks[middle]!.id > after) end = middle
      else start = middle + 1
    }
    const data = forks.slice(start, start + limit)
    return { data, nextCursor: start + limit < forks.length
      ? PREFIX + JSON.stringify([archived, data[data.length - 1]!.id, nextNative]) : nextNative }
  }
  const first = cursor ? [] : forks.slice(0, Math.floor(limit / 2))
  const page = await nativeList(first.length ? { ...params, limit: limit - first.length } : params) as {
    data: Array<{ id: string; forkedFromId?: string | null }>; nextCursor?: string | null
  }
  if (!page || !Array.isArray(page.data)) return page
  const nativeRows = page.data.map(row => {
    const parent = !row.forkedFromId && forkParent(row.id)
    return parent ? { ...row, forkedFromId: parent } : row
  })
  if (cursor || !forks.length) return { ...page, data: nativeRows }
  const listed = new Set(page.data.map(row => row.id))
  return {
    ...page, data: [...nativeRows, ...first.filter(row => !listed.has(row.id))],
    nextCursor: first.length < forks.length ? PREFIX + JSON.stringify([params.archived, first.at(-1)?.id ?? '', page.nextCursor ?? null]) : page.nextCursor,
  }
}
