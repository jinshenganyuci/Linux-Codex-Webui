import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed } from 'vue'
import {
  buildWorkspaceRootsProjectOrderState,
  collectWorkspaceRootPathsForProjectRemoval,
  capUtf8Tail,
  filterGroupsByWorkspaceRoots,
  findAdjacentThreadId,
  removeThreadFromGroups,
  isThreadUnreadByLastRead,
  useDesktopState,
} from './useDesktopState'
import type { ActivePlanSnapshot, ReasoningEffort, UiModelCapability, UiProjectGroup, UiRequestUserInputSummary, UiTurnProgress } from '../types/codex'
import type { WorkspaceRootsState } from '../api/codexGateway'
import { EMPTY_NATIVE_CAPABILITIES } from '../nativeThreadControls'

const nativeGatewayMocks = vi.hoisted(() => ({ getNativeCapabilities: vi.fn(), getNativeThreadState: vi.fn(), invalidateNativeCapabilities: vi.fn() }))
vi.mock('../api/nativeThreadGateway', () => nativeGatewayMocks)

const gatewayMocks = vi.hoisted(() => ({
  archiveThread: vi.fn(),
  permanentlyDeleteThread: vi.fn(),
  forkThread: vi.fn(),
  getAccountRateLimits: vi.fn(),
  getAgentProgress: vi.fn(),
  getAgentResult: vi.fn(),
  getAvailableCollaborationModes: vi.fn(),
  getAvailableModels: vi.fn(),
  getCurrentModelConfig: vi.fn(),
  getCodexRuntimeConfig: vi.fn(),
  setCodexRuntimeConfig: vi.fn(),
  getNewChatDefaults: vi.fn(),
  getPendingServerRequests: vi.fn(),
  getSkillsList: vi.fn(),
  getThreadDetail: vi.fn(),
  getThreadSummary: vi.fn(),
  getThreadHistoryDetail: vi.fn(),
  getOlderThreadHistoryPage: vi.fn(),
  getThreadTurnItemsPage: vi.fn(),
  getThreadGroupsPage: vi.fn(),
  getOlderThreadMessages: vi.fn(),
  getRequestUserInputHistory: vi.fn(),
  getPlanSummaryHistory: vi.fn(),
  getThreadModelPreferences: vi.fn(),
  getThreadCollaborationPreferences: vi.fn(),
  getThreadRuntimeStates: vi.fn(),
  getThreadQueueState: vi.fn(),
  getThreadTitleCache: vi.fn(),
  getWorkspaceRootsState: vi.fn(),
  generateThreadTitle: vi.fn(),
  interruptThreadTurn: vi.fn(),
  normalizeAgentProgressSnapshot: vi.fn((value) => value),
  persistThreadTitle: vi.fn(),
  persistThreadModelPreference: vi.fn(),
  persistThreadSpeedMode: vi.fn(),
  persistRequestUserInputSummary: vi.fn(),
  patchNewChatDefaults: vi.fn(),
  patchThreadCollaborationPreferences: vi.fn(),
  renameThread: vi.fn(),
  replyToServerRequest: vi.fn(),
  resumeThread: vi.fn(),
  revertThreadFileChanges: vi.fn(),
  rollbackThread: vi.fn(),
  revertThread: vi.fn(),
  getThreadHistoryMutationCapabilities: vi.fn(),
  setCodexSpeedMode: vi.fn(),
  setThreadQueueState: vi.fn(),
  setWorkspaceRootsState: vi.fn(),
  startThread: vi.fn(),
  startThreadWithTurn: vi.fn(),
  startThreadTurn: vi.fn(),
  steerThreadTurn: vi.fn(),
  buildNativeTurnInput: vi.fn(),
  subscribeCodexNotifications: vi.fn(),
}))

vi.mock('../api/codexGateway', () => ({
  ...gatewayMocks,
  getBackgroundThreadListLimit: vi.fn(() => 100),
  pickCodexRateLimitSnapshot: vi.fn(() => null),
}))

function thread(
  id: string,
  cwd: string,
  options: { hasWorktree?: boolean; inProgress?: boolean; historyMode?: 'legacy' | 'paginated' } = {},
) {
  return {
    id,
    title: id,
    projectName: cwd ? cwd.split('/').at(-1) || cwd : 'Projectless',
    cwd,
    hasWorktree: options.hasWorktree ?? false,
    createdAtIso: '2026-04-28T00:00:00.000Z',
    updatedAtIso: '2026-04-28T00:00:00.000Z',
    preview: '',
    unread: false,
    inProgress: options.inProgress ?? false,
    historyMode: options.historyMode ?? 'legacy',
  }
}

function modelCapabilities(
  ...entries: Array<string | {
    id: string
    supportedReasoningEfforts?: ReasoningEffort[]
    defaultReasoningEffort?: ReasoningEffort | null
    supportsFastMode?: boolean
  }>
): UiModelCapability[] {
  return entries.map((entry) => {
    const normalized = typeof entry === 'string' ? { id: entry } : entry
    return {
      id: normalized.id,
      displayName: normalized.id,
      supportedReasoningEfforts: normalized.supportedReasoningEfforts ?? [],
      defaultReasoningEffort: normalized.defaultReasoningEffort ?? null,
      supportsFastMode: normalized.supportsFastMode ?? false,
    }
  })
}

function progressSnapshot(input: {
  threadId?: string
  turnId: string
  status: 'running' | 'completed' | 'interrupted'
  updatedAtMs: number
  childStatus?: 'running' | 'completed' | 'interrupted'
}): UiTurnProgress {
  const threadId = input.threadId ?? 'thread-a'
  const childStatus = input.childStatus ?? 'completed'
  return {
    rootThreadId: threadId,
    turnId: input.turnId,
    status: input.status,
    phase: input.status === 'running' ? 'reasoning' : input.status,
    startedAtMs: input.updatedAtMs - 2_000,
    lastActivityAtMs: input.updatedAtMs,
    mainLastActivityAtMs: input.updatedAtMs,
    updatedAtMs: input.updatedAtMs,
    agents: [{
      threadId: 'child-a',
      parentThreadId: threadId,
      path: '/root/child-a',
      nickname: '',
      depth: 1,
      taskSummary: '',
      model: 'gpt-5.6-sol',
      reasoningEffort: 'ultra',
      status: childStatus,
      startedAtMs: input.updatedAtMs - 1_500,
      lastActivityAtMs: input.updatedAtMs,
      completedAtMs: childStatus === 'running' ? null : input.updatedAtMs,
      currentActivity: childStatus === 'running' ? 'working' : '',
      resultAvailable: childStatus === 'completed',
    }],
    events: [],
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function installTestWindow(initialStorage: Record<string, string> = {}) {
  const store = new Map(Object.entries(initialStorage))
  vi.stubGlobal('window', {
    localStorage: {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        store.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        store.delete(key)
      }),
    },
    setTimeout: vi.fn(),
    clearTimeout: vi.fn(),
    setInterval: vi.fn(),
    clearInterval: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  nativeGatewayMocks.getNativeCapabilities.mockResolvedValue({ ...EMPTY_NATIVE_CAPABILITIES })
  nativeGatewayMocks.getNativeThreadState.mockResolvedValue({ mode: 'legacy', settings: null })
  gatewayMocks.getCodexRuntimeConfig.mockResolvedValue({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' })
  gatewayMocks.setCodexRuntimeConfig.mockResolvedValue(undefined)
  gatewayMocks.getThreadHistoryMutationCapabilities.mockResolvedValue({ rollback: true, revert: true, fork: true })
  gatewayMocks.revertThread.mockResolvedValue(undefined)
  gatewayMocks.rollbackThread.mockResolvedValue([])
  gatewayMocks.archiveThread.mockResolvedValue(undefined)
  gatewayMocks.permanentlyDeleteThread.mockResolvedValue(undefined)
  gatewayMocks.getThreadDetail.mockResolvedValue({
    model: '',
    modelProvider: '',
    messages: [],
    inProgress: false,
    activeTurnId: '',
    hasMoreOlder: false,
    turnIndexByTurnId: {},
  })
  gatewayMocks.getThreadSummary.mockImplementation(async (threadId: string) => thread(threadId, ''))
  gatewayMocks.getThreadHistoryDetail.mockImplementation(async (threadId: string, historyMode: 'legacy' | 'paginated') => {
    const detail = await gatewayMocks.getThreadDetail(threadId)
    return {
      ...detail,
      historyMode,
      turnIds: [],
      olderCursor: null,
      resumed: historyMode === 'paginated',
      materialized: historyMode === 'paginated',
    }
  })
  gatewayMocks.getOlderThreadHistoryPage.mockImplementation(async (
    threadId: string,
    options: { historyMode: 'legacy' | 'paginated'; beforeTurnId?: string; cursor?: string | null; limit?: number },
  ) => {
    const page = await gatewayMocks.getOlderThreadMessages(
      threadId,
      options.beforeTurnId ?? options.cursor ?? '',
      options.limit,
    )
    return {
      ...page,
      historyMode: options.historyMode,
      turnIds: [],
      olderCursor: null,
    }
  })
  gatewayMocks.getThreadTurnItemsPage.mockResolvedValue({ messages: [], nextCursor: null })
  gatewayMocks.getThreadQueueState.mockResolvedValue({})
  gatewayMocks.getThreadModelPreferences.mockResolvedValue({})
  gatewayMocks.getThreadCollaborationPreferences.mockResolvedValue({
    version: 1,
    revision: 1,
    persisted: true,
    modes: {},
  })
  gatewayMocks.getRequestUserInputHistory.mockResolvedValue([])
  gatewayMocks.getPlanSummaryHistory.mockResolvedValue([])
  gatewayMocks.getNewChatDefaults.mockResolvedValue({ version: 1, revision: 0, providers: {} })
  gatewayMocks.getThreadRuntimeStates.mockResolvedValue([])
  gatewayMocks.getAgentProgress.mockResolvedValue(null)
  gatewayMocks.getAgentResult.mockResolvedValue({ threadId: '', text: '', truncated: false })
  gatewayMocks.normalizeAgentProgressSnapshot.mockImplementation((value) => value)
  gatewayMocks.persistThreadModelPreference.mockImplementation(async (_threadId, preference) => preference)
  gatewayMocks.persistThreadSpeedMode.mockImplementation(async (_threadId, preference) => preference)
  gatewayMocks.persistRequestUserInputSummary.mockImplementation(async (summary) => summary)
  gatewayMocks.patchNewChatDefaults.mockImplementation(async (patch) => ({
    version: 1,
    revision: 1,
    providers: {
      [patch.providerId]: {
        ...(patch.model ? { model: patch.model } : {}),
        ...(patch.reasoningEffort ? { reasoningEffort: patch.reasoningEffort } : {}),
      },
    },
  }))
  gatewayMocks.patchThreadCollaborationPreferences.mockImplementation(async (patch) => ({
    applied: true,
    preferences: {
      version: 1,
      revision: 2,
      persisted: true,
      modes: Object.fromEntries(
        Object.entries(patch.modes ?? {}).filter((entry) => entry[1] === 'plan'),
      ),
    },
  }))
  gatewayMocks.setThreadQueueState.mockResolvedValue(undefined)
  gatewayMocks.getThreadTitleCache.mockResolvedValue({ titles: {} })
  gatewayMocks.getWorkspaceRootsState.mockResolvedValue({ order: [], active: [], labels: {}, projectOrder: [] })
})

describe('planning clarification history', () => {
  function installNotificationHandler(): {
    read: () => ((notification: { method: string; params?: unknown; generation?: number }) => void)
  } {
    let handler: ((notification: { method: string; params?: unknown; generation?: number }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((nextHandler) => {
      handler = nextHandler as typeof handler
      return vi.fn()
    })
    return {
      read: () => {
        if (!handler) throw new Error('notification handler was not installed')
        return handler
      },
    }
  }

  function requestNotification() {
    return {
      method: 'server/request',
      params: {
        id: 41,
        generation: 9,
        method: 'item/tool/requestUserInput',
        receivedAtIso: '2026-08-25T10:00:00.000Z',
        params: {
          threadId: 'thread-a',
          turnId: 'turn-a',
          itemId: 'item-a',
          questions: [{ id: 'scope', header: 'Scope', question: 'What should ship first?' }],
        },
      },
    }
  }

  it('keeps nonblocking questions separate from normal composer messages', async () => {
    installTestWindow()
    const notifications = installNotificationHandler()
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startNotificationStream()
    const event = requestNotification()
    notifications.read()({ ...event, params: { ...event.params, params: { ...event.params.params, isBlocking: false } } })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-6-astra', modelProvider: 'myproxy', messages: [], inProgress: false, activeTurnId: '' })
    gatewayMocks.startThreadTurn.mockResolvedValue('regular-turn')
    await state.sendMessageToSelectedThread('normal composer message')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.replyToServerRequest).not.toHaveBeenCalled()
    expect(state.selectedThreadServerRequests.value).toHaveLength(1)
    state.stopPolling()
  })

  it('clears native resolutions with string ids only for the matching generation and thread', () => {
    installTestWindow()
    const notifications = installNotificationHandler()
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startNotificationStream()
    const event = requestNotification()
    notifications.read()({ ...event, params: { ...event.params, id: 'question-41' } })
    const stale = { method: 'serverRequest/resolved', generation: 8, params: { threadId: 'thread-a', requestId: 'question-41' } }
    notifications.read()(stale)
    expect(state.selectedThreadServerRequests.value).toHaveLength(1)
    notifications.read()({ ...stale, params: { ...stale.params, threadId: 'other' }, generation: 9 })
    expect(state.selectedThreadServerRequests.value).toHaveLength(1)
    notifications.read()({ ...stale, generation: 9 })
    expect(state.selectedThreadServerRequests.value).toHaveLength(0)
    notifications.read()({ ...stale, generation: 9 })
    expect(state.selectedThreadServerRequests.value).toHaveLength(0)
    state.stopPolling()
  })

  it('replaces the answered form with a persistent compact summary', async () => {
    installTestWindow()
    const notifications = installNotificationHandler()
    gatewayMocks.replyToServerRequest.mockResolvedValue(undefined)
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startNotificationStream()
    notifications.read()(requestNotification())

    await expect(state.respondToPendingServerRequest({
      id: 41,
      generation: 9,
      result: { answers: { scope: { answers: ['MVP'] } } },
    })).resolves.toBe(true)

    expect(state.selectedThreadServerRequests.value).toHaveLength(0)
    expect(gatewayMocks.persistRequestUserInputSummary).not.toHaveBeenCalled()
    expect(state.messages.value).toEqual([
      expect.objectContaining({
        messageType: 'requestUserInput.summary',
        requestUserInputSummary: expect.objectContaining({ status: 'answered' }),
      }),
    ])
  })

  it('restores saved summaries independently of Codex thread history', async () => {
    installTestWindow()
    const saved: UiRequestUserInputSummary = {
      id: 'request-user-input:9:41',
      threadId: 'thread-a',
      turnId: 'turn-a',
      itemId: 'item-a',
      requestId: 41,
      generation: 9,
      status: 'answered',
      questions: [{ id: 'scope', header: 'Scope', question: 'What should ship first?', answers: ['MVP'], isSecret: false }],
      requestedAtIso: '2026-08-25T10:00:00.000Z',
      resolvedAtIso: '2026-08-25T10:00:10.000Z',
    }
    gatewayMocks.getRequestUserInputHistory.mockResolvedValue([saved])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: '',
      modelProvider: '',
      messages: [{ id: 'user-a', role: 'user', text: 'Plan it', turnId: 'turn-a' }],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-a': 0 },
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadMessages('thread-a')

    await vi.waitFor(() => {
      expect(state.messages.value.map((message) => message.id)).toEqual([
        'user-a',
        'request-user-input:9:41',
      ])
    })
    expect(gatewayMocks.getRequestUserInputHistory).toHaveBeenCalledTimes(1)
  })

  it('preserves an invalidated form as unanswered', async () => {
    installTestWindow()
    const notifications = installNotificationHandler()
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startNotificationStream()
    notifications.read()(requestNotification())
    notifications.read()({
      method: 'server/requests/invalidated',
      params: { generation: 9, requestIds: [41], reason: 'turn interrupted' },
    })

    await vi.waitFor(() => {
      expect(gatewayMocks.persistRequestUserInputSummary).toHaveBeenCalledWith(expect.objectContaining({
        id: 'request-user-input:9:41',
        status: 'unanswered',
      }))
    })
    expect(state.messages.value[0]?.requestUserInputSummary?.status).toBe('unanswered')
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('filterGroupsByWorkspaceRoots', () => {
  it('keeps projectless chats visible when workspace roots are configured', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'Projectless',
        threads: [thread('projectless-chat', '')],
      },
      {
        projectName: 'allowed-project',
        threads: [thread('allowed-chat', '/tmp/allowed-project')],
      },
      {
        projectName: 'other-project',
        threads: [thread('other-chat', '/tmp/other-project')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/allowed-project'],
      labels: {},
      active: ['/tmp/allowed-project'],
      projectOrder: [],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      'Projectless',
      'allowed-project',
    ])
  })

  it('keeps workspace roots with the same folder name as separate projects', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'api',
        threads: [
          thread('first-api-chat', '/tmp/first/api'),
          thread('second-api-chat', '/tmp/second/api'),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/first/api', '/tmp/second/api'],
      labels: {},
      active: ['/tmp/first/api', '/tmp/second/api'],
      projectOrder: [],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      '/tmp/first/api',
      '/tmp/second/api',
    ])
  })

  it('uses Codex project-order when workspace roots are hydrated', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('alpha-chat', '/tmp/alpha')],
      },
      {
        projectName: 'beta',
        threads: [thread('beta-chat', '/tmp/beta')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/alpha', '/tmp/beta'],
      labels: {},
      active: ['/tmp/alpha'],
      projectOrder: ['/tmp/beta', '/tmp/alpha'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      'beta',
      'alpha',
    ])
  })

  it('keeps empty duplicate workspace roots visible in Codex project order', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'TestChat',
        threads: [thread('testchat-chat', '/Users/igor/temp/TestChat')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
      labels: {},
      active: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
      projectOrder: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.length])).toEqual([
      ['/Users/igor/Documents/New project 2/TestChat', 0],
      ['/Users/igor/temp/TestChat', 1],
    ])
  })

  it('keeps remote projects from Codex project order visible as empty project rows', () => {
    const groups: UiProjectGroup[] = []
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/local-project'],
      labels: {},
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
      remoteProjects: [{
        id: 'remote-project-id',
        hostId: 'remote-ssh-discovered:a1',
        remotePath: '/home/ubuntu',
        label: 'ubuntu',
      }],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.length])).toEqual([
      ['remote-project-id', 0],
      ['local-project', 0],
    ])
  })

  it('keeps managed worktree threads under the matching workspace root project', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('worktree-chat', '/Users/igor/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Git-projects/codex-web-local'],
      labels: {},
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['codex-web-local', ['main-chat', 'worktree-chat']],
    ])
  })

  it('keeps unregistered managed worktrees under the main root when another managed worktree root is registered', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('registered-worktree-chat', '/Users/igor/.codex/worktrees/a77f/codex-web-local', { hasWorktree: true }),
          thread('unregistered-worktree-chat', '/Users/igor/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: [
        '/Users/igor/Git-projects/codex-web-local',
        '/Users/igor/.codex/worktrees/a77f/codex-web-local',
      ],
      labels: {
        '/Users/igor/.codex/worktrees/a77f/codex-web-local': 'codex-web-local2',
      },
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/igor/Git-projects/codex-web-local', ['main-chat', 'unregistered-worktree-chat']],
      ['/Users/igor/.codex/worktrees/a77f/codex-web-local', ['registered-worktree-chat']],
    ])
  })

  it('does not group unrelated git worktrees under a same-leaf workspace root project', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('other-git-worktree-chat', '/tmp/other/.git/worktrees/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Git-projects/codex-web-local'],
      labels: {},
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/igor/Git-projects/codex-web-local', ['main-chat']],
    ])
  })
})

describe('removeThreadFromGroups', () => {
  it('removes an archived thread and drops the now-empty project group', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
      {
        projectName: 'archived-project',
        threads: [thread('archive-me', '/tmp/archived-project')],
      },
      {
        projectName: 'beta',
        threads: [thread('keep-beta', '/tmp/beta')],
      },
      {
        projectName: 'empty-workspace-root',
        threads: [],
      },
    ]

    expect(removeThreadFromGroups(groups, 'archive-me').map((group) => [
      group.projectName,
      group.threads.map((row) => row.id),
    ])).toEqual([
      ['alpha', ['keep-alpha']],
      ['beta', ['keep-beta']],
      ['empty-workspace-root', []],
    ])
  })

  it('preserves referential identity when the thread is absent', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
    ]

    expect(removeThreadFromGroups(groups, 'missing-thread')).toBe(groups)
  })
})

describe('workspace roots project persistence helpers', () => {
  it('collects duplicate-path project roots by full path when removing a project', () => {
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/first/api', '/tmp/second/api'],
      labels: {
        '/tmp/first/api': 'First API',
        '/tmp/second/api': 'Second API',
      },
      active: ['/tmp/first/api'],
      projectOrder: ['/tmp/first/api', '/tmp/second/api'],
    }

    expect([...collectWorkspaceRootPathsForProjectRemoval(rootsState, '/tmp/first/api')]).toEqual([
      '/tmp/first/api',
    ])
  })

  it('preserves remote project ids in explicit project order when persisting workspace roots', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'local-project',
        threads: [thread('local-chat', '/tmp/local-project')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/local-project'],
      labels: {},
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
      remoteProjects: [{
        id: 'remote-project-id',
        hostId: 'remote-ssh-discovered:a1',
        remotePath: '/home/ubuntu',
        label: 'ubuntu',
      }],
    }

    expect(buildWorkspaceRootsProjectOrderState(rootsState, ['remote-project-id', 'local-project'], groups)).toEqual({
      order: ['/tmp/local-project'],
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
    })
  })
})

describe('thread unread state helpers', () => {
  const cutoffIso = '2026-05-01T12:00:00.000Z'

  it('uses the initialization cutoff when a thread has no read state', () => {
    expect(isThreadUnreadByLastRead('2026-05-01T11:59:59.000Z', undefined, cutoffIso)).toBe(false)
    expect(isThreadUnreadByLastRead('2026-05-01T12:00:01.000Z', undefined, cutoffIso)).toBe(true)
  })

  it('uses per-thread read state instead of the global cutoff after a thread is read', () => {
    expect(isThreadUnreadByLastRead(
      '2026-05-01T12:30:00.000Z',
      '2026-05-01T12:45:00.000Z',
      cutoffIso,
    )).toBe(false)
    expect(isThreadUnreadByLastRead(
      '2026-05-01T12:50:00.000Z',
      '2026-05-01T12:45:00.000Z',
      cutoffIso,
    )).toBe(true)
  })
})

describe('collaboration mode selection', () => {
  it('can prime an empty selected thread without clearing persisted selection', () => {
    installTestWindow({
      'codex-web-local.selected-thread-id.v1': 'thread-a',
    })

    const state = useDesktopState()

    expect(state.selectedThreadId.value).toBe('thread-a')

    state.primeSelectedThread('', { persist: false })

    expect(state.selectedThreadId.value).toBe('')
    expect(window.localStorage.getItem('codex-web-local.selected-thread-id.v1')).toBe('thread-a')
  })

  it('does not carry plan mode from new chats into existing threads', () => {
    installTestWindow({
      'codex-web-local.collaboration-mode.v1': 'plan',
    })

    const state = useDesktopState()

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.setSelectedCollaborationMode('plan')

    expect(state.selectedCollaborationMode.value).toBe('plan')
    expect(window.localStorage.getItem('codex-web-local.collaboration-mode-by-context.v1')).toBe(null)

    state.primeSelectedThread('thread-a')

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.setSelectedCollaborationMode('plan')
    state.primeSelectedThread('thread-b')

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.primeSelectedThread('thread-a')

    expect(state.selectedCollaborationMode.value).toBe('plan')
  })

  it('migrates the old browser cache only when the backend has no state', async () => {
    installTestWindow({
      'codex-web-local.selected-thread-id.v1': 'thread-a',
      'codex-web-local.collaboration-mode-by-context.v1': JSON.stringify({ 'thread-a': 'plan' }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadCollaborationPreferences.mockResolvedValue({
      version: 1,
      revision: 0,
      persisted: false,
      modes: {},
    })
    gatewayMocks.patchThreadCollaborationPreferences.mockImplementation(async (patch) => ({
      applied: true,
      preferences: {
        version: 1,
        revision: 1,
        persisted: true,
        modes: patch.modes ?? {},
      },
    }))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })

    expect(gatewayMocks.patchThreadCollaborationPreferences).toHaveBeenCalledWith({
      initializeOnly: true,
      modes: { 'thread-a': 'plan' },
    })
    expect(state.selectedCollaborationMode.value).toBe('plan')
  })

  it('leaves backend migration open when this browser has no saved Plan threads', async () => {
    installTestWindow({ 'codex-web-local.selected-thread-id.v1': 'thread-a' })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadCollaborationPreferences.mockResolvedValue({
      version: 1,
      revision: 0,
      persisted: false,
      modes: {},
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })

    expect(gatewayMocks.patchThreadCollaborationPreferences).not.toHaveBeenCalled()
    expect(state.selectedCollaborationMode.value).toBe('default')
  })

  it('uses backend state as authoritative across browsers', async () => {
    installTestWindow({
      'codex-web-local.selected-thread-id.v1': 'thread-a',
      'codex-web-local.collaboration-mode-by-context.v1': JSON.stringify({ 'thread-a': 'plan' }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadCollaborationPreferences.mockResolvedValue({
      version: 1,
      revision: 7,
      persisted: true,
      modes: { 'thread-b': 'plan' },
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })

    expect(gatewayMocks.patchThreadCollaborationPreferences).not.toHaveBeenCalled()
    expect(state.selectedCollaborationMode.value).toBe('default')
    state.primeSelectedThread('thread-b')
    expect(state.selectedCollaborationMode.value).toBe('plan')
    expect(window.localStorage.getItem('codex-web-local.collaboration-mode-by-context.v1'))
      .toBe(JSON.stringify({ 'thread-b': 'plan' }))
  })

  it('writes each explicit thread mode change to the backend', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.setSelectedCollaborationMode('plan')
    await vi.waitFor(() => {
      expect(gatewayMocks.patchThreadCollaborationPreferences).toHaveBeenCalledWith({
        modes: { 'thread-a': 'plan' },
      })
    })

    state.setSelectedCollaborationMode('default')
    await vi.waitFor(() => {
      expect(gatewayMocks.patchThreadCollaborationPreferences).toHaveBeenLastCalledWith({
        modes: { 'thread-a': 'default' },
      })
    })
  })
})

describe('immediate sent-message rendering', () => {
  it('reads a thread without resuming it and resumes only when the user sends', async () => {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.5', modelProvider: 'openai' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-after-read')

    const state = useDesktopState()
    state.primeSelectedThread('thread-read-only')

    await state.loadMessages('thread-read-only')

    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledWith('thread-read-only')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()

    await state.sendMessageToSelectedThread('start only now')

    expect(gatewayMocks.resumeThread).toHaveBeenCalledWith('thread-read-only')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread.mock.invocationCallOrder[0]).toBeLessThan(
      gatewayMocks.startThreadTurn.mock.invocationCallOrder[0],
    )
  })

  it('shows an existing-thread user message and thinking state before start-turn resolves', async () => {
    installTestWindow()
    const startedTurn = deferred<string>()
    gatewayMocks.resumeThread.mockResolvedValue({ model: '', modelProvider: '' })
    gatewayMocks.startThreadTurn.mockReturnValue(startedTurn.promise)

    const state = useDesktopState()
    state.primeSelectedThread('thread-immediate')
    const sendPromise = state.sendMessageToSelectedThread('show this now')

    await vi.waitFor(() => {
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    })
    expect(state.messages.value).toEqual([
      expect.objectContaining({
        role: 'user',
        text: 'show this now',
        timestampIso: expect.any(String),
        messageType: 'userMessage.optimistic',
      }),
    ])
    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking activity',
      errorText: '',
    })

    startedTurn.resolve('turn-immediate')
    await sendPromise
  })

  it('replaces an optimistic screenshot message when history also records its image as a file attachment', async () => {
    installTestWindow()
    const imagePath = '/tmp/pasted-image.png'
    const imageUrl = `/codex-local-image?path=${encodeURIComponent(imagePath)}`
    let serverMessages: Array<Record<string, unknown>> = []
    gatewayMocks.getThreadDetail.mockImplementation(async () => ({
      model: '',
      modelProvider: '',
      messages: serverMessages,
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    }))
    gatewayMocks.resumeThread.mockResolvedValue({ model: '', modelProvider: '' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-screenshot')

    const state = useDesktopState()
    state.primeSelectedThread('thread-screenshot')
    await state.loadMessages('thread-screenshot')
    await state.sendMessageToSelectedThread('请看截图', [imageUrl])

    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.messages.value).toEqual([
      expect.objectContaining({
        role: 'user',
        text: '请看截图',
        images: [imageUrl],
        messageType: 'userMessage.optimistic',
      }),
    ])

    serverMessages = [{
      id: 'user-screenshot',
      role: 'user',
      text: '请看截图',
      images: [imageUrl],
      fileAttachments: [{ label: 'pasted-image.png', path: imagePath }],
      messageType: 'userMessage',
      turnId: 'turn-screenshot',
    }]
    await state.loadMessages('thread-screenshot', { force: true })

    expect(state.messages.value).toEqual([
      expect.objectContaining({
        id: 'user-screenshot',
        role: 'user',
        text: '请看截图',
        images: [imageUrl],
        fileAttachments: [{ label: 'pasted-image.png', path: imagePath }],
        messageType: 'userMessage',
      }),
    ])
    expect(state.messages.value.filter((message) => message.text === '请看截图')).toHaveLength(1)
  })

  it('reveals an optimistic message immediately while the selected thread is still loading', async () => {
    installTestWindow()
    const threadDetail = deferred<{
      messages: Array<{ id: string; role: 'assistant'; text: string; messageType: string }>
      inProgress: boolean
      activeTurnId: string
      turnIndexByTurnId: Record<string, number>
      hasMoreOlder: boolean
      model: string
      modelProvider: string
    }>()
    gatewayMocks.getThreadDetail.mockReturnValue(threadDetail.promise)
    gatewayMocks.resumeThread.mockResolvedValue({ model: '', modelProvider: '' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-after-load')

    const state = useDesktopState()
    state.primeSelectedThread('thread-loading')
    const loadPromise = state.loadMessages('thread-loading')
    expect(state.isLoadingMessages.value).toBe(true)

    const sendPromise = state.sendMessageToSelectedThread('visible during load')
    await vi.waitFor(() => {
      expect(state.messages.value.some((message) => message.text === 'visible during load')).toBe(true)
    })
    expect(state.isLoadingMessages.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toMatchObject({ activityLabel: 'Thinking activity' })

    threadDetail.resolve({
      messages: [{ id: 'assistant-old', role: 'assistant', text: 'Previous response', messageType: 'agentMessage' }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
      model: 'gpt-5.5',
      modelProvider: 'openai',
    })
    await Promise.all([loadPromise, sendPromise])
    expect(state.messages.value.filter((message) => message.text === 'visible during load')).toHaveLength(1)
  })

  it('replaces stale completed progress with a fresh thinking state on send', async () => {
    installTestWindow()
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ id: 'assistant-old', role: 'assistant', text: 'Previous response', messageType: 'agentMessage' }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
      model: 'gpt-5.5',
      modelProvider: 'openai',
    })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.5', modelProvider: 'openai' })
    gatewayMocks.getAgentProgress.mockResolvedValue(progressSnapshot({
      threadId: 'thread-completed-progress',
      turnId: 'turn-completed',
      status: 'completed',
      updatedAtMs: 1_000,
    }))
    const startedTurn = deferred<string>()
    gatewayMocks.startThreadTurn.mockReturnValue(startedTurn.promise)

    const state = useDesktopState()
    state.primeSelectedThread('thread-completed-progress')
    await state.loadMessages('thread-completed-progress')
    await vi.waitFor(() => {
      expect(state.selectedLiveOverlay.value?.turnProgress?.status).toBe('completed')
    })

    const sendPromise = state.sendMessageToSelectedThread('start fresh')
    await vi.waitFor(() => {
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    })
    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking activity',
      turnProgress: null,
    })

    startedTurn.resolve('turn-fresh')
    await sendPromise
  })

  it('shows an in-progress steer message before the steer request resolves', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue({ model: '', modelProvider: '' })
    const startedTurn = deferred<string>()
    gatewayMocks.startThreadTurn.mockReturnValue(startedTurn.promise)

    const state = useDesktopState()
    state.primeSelectedThread('thread-steer')
    state.startPolling()
    notificationHandler({
      method: 'turn/started',
      params: { threadId: 'thread-steer', turn: { id: 'turn-running' } },
    })

    await state.sendMessageToSelectedThread('steer immediately', [], [], 'steer')

    expect(state.messages.value).toEqual([
      expect.objectContaining({
        role: 'user',
        text: 'steer immediately',
        messageType: 'userMessage.optimistic',
      }),
    ])
    startedTurn.resolve('turn-steer')
  })

  it('keeps queue-mode messages in the queue instead of the conversation', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-queue', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.primeSelectedThread('thread-queue')
    await state.sendMessageToSelectedThread('queue only', [], [], 'queue')

    expect(state.messages.value).toEqual([])
    expect(state.selectedThreadQueuedMessages.value).toEqual([
      expect.objectContaining({ text: 'queue only' }),
    ])
  })

  it('keeps one visible owner for a claimed queue message through the user-message render commit', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-queue', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    const queued = {
      id: 'queue-1',
      text: 'identical queued text',
      imageUrls: [],
      skills: [],
      fileAttachments: [],
      collaborationMode: 'default' as const,
    }
    gatewayMocks.getThreadQueueState.mockResolvedValue({ 'thread-queue': [queued] })

    const state = useDesktopState()
    state.primeSelectedThread('thread-queue')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    expect(state.selectedThreadQueuedMessages.value).toEqual([expect.objectContaining({ id: 'queue-1' })])

    gatewayMocks.getThreadQueueState.mockResolvedValue({})
    notificationHandler!({
      method: 'codex-ui/thread-queue-updated',
      params: {
        action: 'confirmed',
        threadId: 'thread-queue',
        queueId: 'queue-1',
        claimedAtMs: 1_700_000_001_000,
        turnId: 'turn-queue-1',
      },
    })
    await vi.waitFor(() => {
      expect(state.selectedThreadQueuedMessages.value).toEqual([
        expect.objectContaining({ id: 'queue-1', deliveryState: 'claimed', turnId: 'turn-queue-1' }),
      ])
    })
    notificationHandler!({
      method: 'turn/completed',
      params: { threadId: 'thread-queue', turn: { id: 'turn-queue-1', status: 'completed' } },
    })
    await vi.waitFor(() => expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(2))
    const delayedQueueRefresh = vi.mocked(window.setTimeout).mock.calls.find(([, delay]) => delay === 650)?.[0]
    expect(delayedQueueRefresh).toEqual(expect.any(Function))
    ;(delayedQueueRefresh as () => void)()
    await vi.waitFor(() => expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(3))
    expect(state.selectedThreadQueuedMessages.value).toEqual([
      expect.objectContaining({ id: 'queue-1', deliveryState: 'claimed', turnId: 'turn-queue-1' }),
    ])
    expect(state.messages.value.some((message) => message.role === 'user' && message.turnId === 'turn-queue-1')).toBe(false)

    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.6-sol',
      modelProvider: 'openai',
      messages: [{
        id: 'user-turn-queue-1',
        role: 'user',
        text: 'identical queued text',
        messageType: 'userMessage',
        turnId: 'turn-queue-1',
      }],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-queue-1': 0 },
    })
    await state.loadMessages('thread-queue', { force: true })

    expect(state.selectedThreadQueuedMessages.value).toEqual([
      expect.objectContaining({ id: 'queue-1', deliveryState: 'claimed', turnId: 'turn-queue-1' }),
    ])
    expect(state.messages.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', text: 'identical queued text', turnId: 'turn-queue-1' }),
    ]))
    expect(state.messages.value.filter((message) => message.role === 'user' && message.turnId === 'turn-queue-1')).toHaveLength(1)

    notificationHandler!({
      method: 'codex-ui/thread-queue-updated',
      params: {
        action: 'finalized',
        threadId: 'thread-queue',
        queueId: 'queue-1',
        turnId: 'turn-queue-1',
      },
    })
    const pendingQueueRefresh = vi.mocked(window.setTimeout).mock.calls.filter(([, delay]) => delay === 650).at(-1)?.[0]
    expect(pendingQueueRefresh).toEqual(expect.any(Function))
    ;(pendingQueueRefresh as () => void)()
    await vi.waitFor(() => expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(4))
    expect(state.selectedThreadQueuedMessages.value).toEqual([
      expect.objectContaining({ id: 'queue-1', deliveryState: 'claimed', turnId: 'turn-queue-1' }),
    ])

    const releaseAfterRender = vi.mocked(window.setTimeout).mock.calls.filter(([, delay]) => delay === 0).at(-1)?.[0]
    expect(releaseAfterRender).toEqual(expect.any(Function))
    ;(releaseAfterRender as () => void)()
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    expect(state.messages.value.filter((message) => message.role === 'user' && message.turnId === 'turn-queue-1')).toHaveLength(1)
    state.stopPolling()
  })

  it('does not write a server-owned claimed row back when another message is queued', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-queue', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadQueueState.mockResolvedValue({
      'thread-queue': [{
        id: 'queue-claimed',
        text: 'already sending',
        imageUrls: [],
        skills: [],
        fileAttachments: [],
        collaborationMode: 'default',
        deliveryState: 'claimed',
        claimedAtMs: 1_700_000_001_000,
        turnId: 'turn-claimed',
      }],
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-queue')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    gatewayMocks.setThreadQueueState.mockClear()

    await state.sendMessageToSelectedThread('new queued message', [], [], 'queue')

    expect(state.selectedThreadQueuedMessages.value).toEqual([
      expect.objectContaining({ id: 'queue-claimed', deliveryState: 'claimed' }),
      expect.objectContaining({ text: 'new queued message' }),
    ])
    const persistedState = gatewayMocks.setThreadQueueState.mock.calls.at(-1)?.[0] as Record<string, Array<Record<string, unknown>>>
    expect(persistedState['thread-queue']).toEqual([
      expect.objectContaining({ text: 'new queued message' }),
    ])
    expect(persistedState['thread-queue']?.some((message) => message.id === 'queue-claimed')).toBe(false)
  })

  it('shows a new-thread preview before thread creation resolves and transfers it once created', async () => {
    installTestWindow()
    const startedThread = deferred<{ threadId: string; model: string; modelProvider: string; turnId: string }>()
    gatewayMocks.startThreadWithTurn.mockReturnValue(startedThread.promise)

    const state = useDesktopState()
    const sendPromise = state.sendMessageToNewThread('new thread now', '/tmp/project')

    expect(state.pendingNewThreadMessages.value).toEqual([
      expect.objectContaining({
        role: 'user',
        text: 'new thread now',
        timestampIso: expect.any(String),
        messageType: 'userMessage.optimistic',
      }),
    ])
    expect(state.pendingNewThreadLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking activity',
      errorText: '',
    })
    expect(state.selectedThreadId.value).toBe('')

    startedThread.resolve({
      threadId: 'created-thread',
      model: 'gpt-5.5',
      modelProvider: 'openai',
      turnId: 'turn-created',
    })
    await expect(sendPromise).resolves.toBe('created-thread')
    expect(state.selectedThreadId.value).toBe('created-thread')
    expect(state.messages.value.filter((message) => message.text === 'new thread now')).toHaveLength(1)

    state.clearPendingNewThreadPreview()
    expect(state.pendingNewThreadMessages.value).toEqual([])
    expect(state.pendingNewThreadLiveOverlay.value).toBeNull()
  })

  it('uses an explicit Plan override atomically for a new thread', async () => {
    installTestWindow()
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'planned-thread',
      model: 'gpt-5.6-terra',
      modelProvider: 'openai',
      turnId: 'planned-turn',
    })

    const state = useDesktopState()
    await state.sendMessageToNewThread(
      'design the feature',
      '/tmp/project',
      [],
      [],
      [],
      'plan',
    )

    expect(gatewayMocks.startThreadWithTurn.mock.calls[0]?.[7]).toBe('plan')
    expect(state.selectedThreadId.value).toBe('planned-thread')
    expect(state.selectedCollaborationMode.value).toBe('plan')
    await vi.waitFor(() => {
      expect(gatewayMocks.patchThreadCollaborationPreferences).toHaveBeenCalledWith({
        modes: { 'planned-thread': 'plan' },
      })
    })
  })

  it('uses ask-first instructions for one new-thread turn without persisting Plan mode', async () => {
    installTestWindow()
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'clarify-thread',
      model: 'gpt-5.6-terra',
      modelProvider: 'openai',
      turnId: 'clarify-turn',
    })
    const instructions = 'Ask material questions before planning.'

    const state = useDesktopState()
    await state.sendMessageToNewThread(
      'design the feature',
      '/tmp/project',
      [],
      [],
      [],
      'plan',
      instructions,
      false,
    )

    expect(gatewayMocks.startThreadWithTurn.mock.calls[0]?.[7]).toBe('plan')
    expect(gatewayMocks.startThreadWithTurn.mock.calls[0]?.[9]).toBe(instructions)
    expect(state.selectedThreadId.value).toBe('clarify-thread')
    expect(state.selectedCollaborationMode.value).toBe('default')
    expect(gatewayMocks.patchThreadCollaborationPreferences).not.toHaveBeenCalled()
  })

  it('keeps the new-thread message visible with an error when creation fails', async () => {
    installTestWindow()
    gatewayMocks.startThreadWithTurn.mockRejectedValue(new Error('Thread creation failed'))

    const state = useDesktopState()
    await expect(state.sendMessageToNewThread('do not lose this', '/tmp/project')).rejects.toThrow('Thread creation failed')

    expect(state.pendingNewThreadMessages.value[0]).toMatchObject({ text: 'do not lose this' })
    expect(state.pendingNewThreadLiveOverlay.value).toMatchObject({ errorText: 'Thread creation failed' })
  })
})

describe('thread history loading races', () => {
  it('keeps the newest thread loading state and messages when an older load resolves first', async () => {
    installTestWindow()
    const firstDetail = deferred<{
      model: string
      modelProvider: string
      messages: Array<{ id: string; role: 'assistant'; text: string; messageType: string; turnId: string; turnIndex: number }>
      inProgress: boolean
      activeTurnId: string
      hasMoreOlder: boolean
      turnIndexByTurnId: Record<string, number>
    }>()
    const secondDetail = deferred<{
      model: string
      modelProvider: string
      messages: Array<{ id: string; role: 'assistant'; text: string; messageType: string; turnId: string; turnIndex: number }>
      inProgress: boolean
      activeTurnId: string
      hasMoreOlder: boolean
      turnIndexByTurnId: Record<string, number>
    }>()
    gatewayMocks.getThreadDetail.mockImplementation((threadId: string) => (
      threadId === 'thread-a' ? firstDetail.promise : secondDetail.promise
    ))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    const firstLoad = state.loadMessages('thread-a')
    state.primeSelectedThread('thread-b')
    const secondLoad = state.loadMessages('thread-b')

    expect(state.selectedThreadId.value).toBe('thread-b')
    expect(state.isLoadingMessages.value).toBe(true)

    firstDetail.resolve({
      model: '',
      modelProvider: '',
      messages: [{
        id: 'assistant-a',
        role: 'assistant',
        text: 'older selection',
        messageType: 'agentMessage',
        turnId: 'turn-a',
        turnIndex: 0,
      }],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-a': 0 },
    })
    await firstLoad

    expect(state.selectedThreadId.value).toBe('thread-b')
    expect(state.messages.value).toEqual([])
    expect(state.isLoadingMessages.value).toBe(true)

    secondDetail.resolve({
      model: '',
      modelProvider: '',
      messages: [{
        id: 'assistant-b',
        role: 'assistant',
        text: 'newest selection',
        messageType: 'agentMessage',
        turnId: 'turn-b',
        turnIndex: 0,
      }],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-b': 0 },
    })
    await secondLoad

    expect(state.isLoadingMessages.value).toBe(false)
    expect(state.messages.value.map((message) => message.text)).toEqual(['newest selection'])
  })

  it('ignores a stale thread selection failure after a newer thread succeeds', async () => {
    installTestWindow()
    const firstDetail = deferred<never>()
    const secondDetail = deferred<{
      model: string
      modelProvider: string
      messages: Array<{ id: string; role: 'assistant'; text: string; messageType: string; turnId: string; turnIndex: number }>
      inProgress: boolean
      activeTurnId: string
      hasMoreOlder: boolean
      turnIndexByTurnId: Record<string, number>
    }>()
    gatewayMocks.getThreadDetail.mockImplementation((threadId: string) => (
      threadId === 'thread-a' ? firstDetail.promise : secondDetail.promise
    ))
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.5'))
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)

    const state = useDesktopState()
    const firstSelection = state.selectThread('thread-a')
    const secondSelection = state.selectThread('thread-b')

    secondDetail.resolve({
      model: '',
      modelProvider: '',
      messages: [{
        id: 'assistant-b',
        role: 'assistant',
        text: 'thread b',
        messageType: 'agentMessage',
        turnId: 'turn-b',
        turnIndex: 0,
      }],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-b': 0 },
    })
    await expect(secondSelection).resolves.toBe('ok')

    firstDetail.reject(new Error('stale thread failed'))
    await expect(firstSelection).resolves.toBe('ok')

    expect(state.selectedThreadId.value).toBe('thread-b')
    expect(state.messages.value.map((message) => message.text)).toEqual(['thread b'])
    expect(state.error.value).toBe('')
    expect(state.selectedLiveOverlay.value?.errorText ?? '').not.toContain('stale thread failed')
  })
})

function paginatedDetail(overrides: Record<string, unknown> = {}) {
  return {
    historyMode: 'paginated' as const,
    model: '',
    modelProvider: '',
    messages: [],
    turnIds: [],
    inProgress: false,
    activeTurnId: '',
    hasMoreOlder: false,
    olderCursor: null,
    startTurnIndex: null,
    turnIndexByTurnId: {},
    resumed: true,
    materialized: true,
    ...overrides,
  }
}


describe('paginated thread history state', () => {
  function paginatedPage(overrides: Record<string, unknown> = {}) {
    return {
      historyMode: 'paginated' as const,
      messages: [],
      turnIds: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      olderCursor: null,
      startTurnIndex: null,
      turnIndexByTurnId: {},
      ...overrides,
    }
  }

  it('probes an unlisted direct-url thread without turns before choosing paginated history', async () => {
    installTestWindow()
    gatewayMocks.getThreadSummary.mockResolvedValue(thread('direct-paginated', '/tmp/project', { historyMode: 'paginated' }))
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{
        id: 'answer',
        role: 'assistant',
        text: 'loaded safely',
        messageType: 'agentMessage',
        turnId: 'turn-latest',
      }],
      turnIds: ['turn-latest'],
      hasMoreOlder: true,
      olderCursor: 'opaque:first',
    }))

    const state = useDesktopState()
    state.primeSelectedThread('direct-paginated')
    await Promise.all([
      state.loadMessages('direct-paginated'),
      state.loadMessages('direct-paginated'),
    ])

    expect(gatewayMocks.getThreadSummary).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledWith('direct-paginated', 'paginated')
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(state.messages.value).toEqual([
      expect.objectContaining({ text: 'loaded safely', turnId: 'turn-latest' }),
    ])
    expect(state.hasMoreOlderMessages.value).toBe(true)
  })

  it('keeps background child history and direct child navigation out of the main thread list', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'project', threads: [thread('parent-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadSummary.mockImplementation(async (id: string) => thread(id, '/tmp/project', { historyMode: 'paginated' }))
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'child-answer', role: 'assistant', text: 'Child result remains readable', messageType: 'agentMessage', turnId: 'child-turn' }],
      inProgress: true, activeTurnId: 'child-turn',
    }))
    const state = useDesktopState()
    state.primeSelectedThread('parent-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    const ids = () => state.projectGroups.value.flatMap(group => group.threads.map(row => row.id))

    await Promise.all(['child-spawn', 'child-review', 'archived-thread'].map(id => state.loadMessages(id, { silent: true })))
    expect(ids()).toEqual(['parent-thread'])
    state.primeSelectedThread('child-spawn')
    await state.loadMessages('child-spawn')
    expect(state.selectedThread.value).toMatchObject({ id: 'child-spawn', cwd: '/tmp/project' })
    expect(state.selectedThread.value?.inProgress).toBe(true)
    expect(state.messages.value).toEqual([expect.objectContaining({ text: 'Child result remains readable' })])
    expect(ids()).toEqual(['parent-thread'])
    await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })
    expect(ids()).toEqual(['parent-thread'])
    expect(state.selectedThread.value?.inProgress).toBe(true)
    expect(gatewayMocks.getThreadSummary.mock.calls.filter(([id]) => id === 'child-spawn')).toHaveLength(1)
    state.mergeSearchThreads([thread('normal-fork-search-result', '/tmp/project')])
    expect(ids()).toEqual(['parent-thread', 'normal-fork-search-result'])
    state.stopPolling()
  })

  it('hydrates child turn notifications without making the child a sidebar member', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'project', threads: [thread('parent-thread', '/tmp/project')] }], nextCursor: null,
    })
    gatewayMocks.getThreadSummary.mockImplementation(async (id: string) => thread(id, '/tmp/project'))
    let notify!: (notification: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation(handler => { notify = handler; return vi.fn() })
    const state = useDesktopState()
    state.primeSelectedThread('')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startNotificationStream()
    vi.mocked(window.setTimeout).mockClear()
    notify({ method: 'turn/started', params: { threadId: 'child-live', turn: { id: 'child-turn', status: 'inProgress' } } })
    const callback = vi.mocked(window.setTimeout).mock.calls.find(([, delay]) => delay === 220)?.[0]
    expect(callback).toEqual(expect.any(Function))
    ;(callback as () => void)()
    await vi.waitFor(() => expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledWith('child-live', 'legacy'))
    expect(state.projectGroups.value.flatMap(group => group.threads.map(row => row.id))).toEqual(['parent-thread'])
    state.stopPolling()
  })

  it('passes opaque older cursors once and deduplicates repeated page messages', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('paginated-older', '/tmp/project', { historyMode: 'paginated' })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'shared', role: 'assistant', text: 'latest', messageType: 'agentMessage', turnId: 'turn-2' }],
      turnIds: ['turn-2'],
      hasMoreOlder: true,
      olderCursor: 'opaque:/older?one',
    }))
    gatewayMocks.getOlderThreadHistoryPage.mockResolvedValue(paginatedPage({
      messages: [
        { id: 'older', role: 'assistant', text: 'older', messageType: 'agentMessage', turnId: 'turn-1' },
        { id: 'shared', role: 'assistant', text: 'latest', messageType: 'agentMessage', turnId: 'turn-2' },
      ],
      turnIds: ['turn-1', 'turn-2'],
      hasMoreOlder: true,
      olderCursor: 'opaque:/older?two',
    }))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-older')
    await state.loadMessages('paginated-older')
    await Promise.all([
      state.loadOlderMessages('paginated-older'),
      state.loadOlderMessages('paginated-older'),
    ])

    expect(gatewayMocks.getOlderThreadHistoryPage).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getOlderThreadHistoryPage).toHaveBeenCalledWith('paginated-older', {
      historyMode: 'paginated',
      cursor: 'opaque:/older?one',
      beforeTurnId: '',
    })
    expect(state.messages.value.map((message) => `${message.turnId}:${message.id}`)).toEqual([
      'turn-1:older',
      'turn-2:shared',
    ])
  })

  it('does not resume an already materialized paginated thread before sending', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('paginated-send', '/tmp/project', { historyMode: 'paginated' })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail())
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-new')

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-send')
    await state.loadMessages('paginated-send')
    await state.sendMessageToSelectedThread('continue paginated')

    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
  })

  it('waits for an in-flight paginated bootstrap before sending without a second resume', async () => {
    installTestWindow()
    const pendingDetail = deferred<ReturnType<typeof paginatedDetail>>()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('paginated-send-during-load', '/tmp/project', {
        historyMode: 'paginated',
      })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockReturnValue(pendingDetail.promise)
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-after-bootstrap')

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-send-during-load')
    const loadPromise = state.loadMessages('paginated-send-during-load')
    const sendPromise = state.sendMessageToSelectedThread('send while bootstrap is pending')

    await vi.waitFor(() => expect(state.messages.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'send while bootstrap is pending', messageType: 'userMessage.optimistic' }),
    ])))
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()

    pendingDetail.resolve(paginatedDetail())
    await Promise.all([loadPromise, sendPromise])

    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
  })

  it('uses a mode-safe latest page to find the active paginated turn for interrupt', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('paginated-running', '/tmp/project', {
        historyMode: 'paginated',
        inProgress: true,
      })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({ inProgress: true }))
    gatewayMocks.getOlderThreadHistoryPage.mockResolvedValue(paginatedPage({
      inProgress: true,
      activeTurnId: 'turn-active',
      turnIds: ['turn-active'],
    }))
    gatewayMocks.interruptThreadTurn.mockResolvedValue(undefined)

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-running')
    await state.loadMessages('paginated-running')
    await state.interruptSelectedThreadTurn()

    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(gatewayMocks.getOlderThreadHistoryPage).toHaveBeenCalledWith('paginated-running', {
      historyMode: 'paginated',
      cursor: null,
    })
    expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledWith('paginated-running', 'turn-active')
  })

  it('reconciles a completed turn once, preserves turn metadata, and skips a duplicate latest-page load', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    const initialThread = thread('paginated-complete', '/tmp/project', { historyMode: 'paginated', inProgress: true })
    const refreshedThread = { ...initialThread, inProgress: false, updatedAtIso: '2026-04-28T00:00:02.000Z' }
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({ groups: [{ projectName: 'Project', threads: [initialThread] }], nextCursor: null })
      .mockResolvedValueOnce({ groups: [{ projectName: 'Project', threads: [refreshedThread] }], nextCursor: null })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [
        { id: 'old-item', role: 'assistant', text: 'old', messageType: 'agentMessage', turnId: 'turn-done' },
        { id: 'turn-done-error', role: 'system', text: 'keep metadata', messageType: 'turnError', turnId: 'turn-done' },
      ],
      turnIds: ['turn-done'],
      inProgress: true,
      activeTurnId: 'turn-done',
    }))
    gatewayMocks.getThreadTurnItemsPage.mockResolvedValue({
      messages: [{ id: 'final-item', role: 'assistant', text: 'final', messageType: 'agentMessage', turnId: 'turn-done' }],
      nextCursor: null,
    })

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-complete')
    await state.loadMessages('paginated-complete')
    state.startPolling()
    notificationHandler!({
      method: 'turn/completed',
      params: { threadId: 'paginated-complete', turn: { id: 'turn-done', status: 'completed' } },
    })
    const eventSync = timers.find((timer) => timer.delay === 220)
    expect(eventSync).toBeDefined()
    eventSync?.callback()

    await vi.waitFor(() => expect(gatewayMocks.getThreadTurnItemsPage).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(state.messages.value
      .filter((message) => message.messageType !== 'worked')
      .map((message) => message.id)).toEqual([
      'final-item',
      'turn-done-error',
    ]))
    expect(gatewayMocks.getOlderThreadHistoryPage).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(1)
    state.stopPolling()
  })

  it('keeps the existing turn when thread/items/list is explicitly unsupported', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    const initialThread = thread('paginated-unsupported', '/tmp/project', { historyMode: 'paginated', inProgress: true })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [{ ...initialThread, updatedAtIso: '2026-04-28T00:00:02.000Z' }] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'existing', role: 'assistant', text: 'must remain', messageType: 'agentMessage', turnId: 'turn-done' }],
      turnIds: ['turn-done'],
      inProgress: true,
      activeTurnId: 'turn-done',
    }))
    gatewayMocks.getThreadTurnItemsPage.mockResolvedValue(null)
    gatewayMocks.getOlderThreadHistoryPage.mockResolvedValue(paginatedPage({
      messages: [],
      turnIds: ['turn-done'],
    }))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-unsupported')
    await state.loadMessages('paginated-unsupported')
    state.startPolling()
    notificationHandler!({
      method: 'turn/completed',
      params: { threadId: 'paginated-unsupported', turn: { id: 'turn-done', status: 'completed' } },
    })
    timers.find((timer) => timer.delay === 220)?.callback()

    await vi.waitFor(() => expect(gatewayMocks.getThreadTurnItemsPage).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(gatewayMocks.getOlderThreadHistoryPage).toHaveBeenCalledTimes(1))
    expect(state.messages.value.filter((message) => message.messageType !== 'worked')).toEqual([
      expect.objectContaining({ id: 'existing', text: 'must remain', turnId: 'turn-done' }),
    ])
    state.stopPolling()
  })

  it('falls back once without applying a partial turn when four item pages still have a cursor', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('paginated-four-pages', '/tmp/project', {
        historyMode: 'paginated',
        inProgress: true,
      })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'existing', role: 'assistant', text: 'existing', messageType: 'agentMessage', turnId: 'turn-long' }],
      turnIds: ['turn-long'],
      inProgress: true,
      activeTurnId: 'turn-long',
    }))
    gatewayMocks.getThreadTurnItemsPage.mockImplementation(async (_threadId: string, _turnId: string, cursor: string | null) => {
      const pageIndex = cursor === null ? 1 : Number(cursor.slice(1))
      return {
        messages: Array.from({ length: 100 }, (_, itemIndex) => ({
          id: `partial-${pageIndex}-${itemIndex}`,
          role: 'assistant',
          text: `partial ${pageIndex}/${itemIndex}`,
          messageType: 'agentMessage',
          turnId: 'turn-long',
        })),
        nextCursor: `c${pageIndex + 1}`,
      }
    })
    gatewayMocks.getOlderThreadHistoryPage.mockResolvedValue(paginatedPage({
      messages: [{ id: 'final', role: 'assistant', text: 'final from latest page', messageType: 'agentMessage', turnId: 'turn-long' }],
      turnIds: ['turn-long'],
    }))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-four-pages')
    await state.loadMessages('paginated-four-pages')
    state.startPolling()
    notificationHandler!({
      method: 'turn/completed',
      params: { threadId: 'paginated-four-pages', turn: { id: 'turn-long', status: 'completed' } },
    })
    timers.find((timer) => timer.delay === 220)?.callback()

    await vi.waitFor(() => expect(gatewayMocks.getThreadTurnItemsPage).toHaveBeenCalledTimes(4))
    await vi.waitFor(() => expect(gatewayMocks.getOlderThreadHistoryPage).toHaveBeenCalledTimes(1))
    expect(gatewayMocks.getThreadTurnItemsPage.mock.calls.map((call) => call[2])).toEqual([null, 'c2', 'c3', 'c4'])
    expect(state.messages.value.some((message) => message.id.startsWith('partial-'))).toBe(false)
    expect(state.messages.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'existing' }),
      expect.objectContaining({ id: 'final' }),
    ]))
    state.stopPolling()
  })

  it('does not fetch a duplicate latest page after runtime reconciliation refreshes thread metadata', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let now = 1_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const initialThread = thread('paginated-runtime', '/tmp/project', { historyMode: 'paginated', inProgress: true })
    const refreshedThread = { ...initialThread, inProgress: false, updatedAtIso: '2026-04-28T00:00:03.000Z' }
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({ groups: [{ projectName: 'Project', threads: [initialThread] }], nextCursor: null })
      .mockResolvedValueOnce({ groups: [{ projectName: 'Project', threads: [refreshedThread] }], nextCursor: null })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'before', role: 'assistant', text: 'before', messageType: 'agentMessage', turnId: 'turn-runtime' }],
      turnIds: ['turn-runtime'],
      inProgress: true,
      activeTurnId: 'turn-runtime',
    }))
    gatewayMocks.getThreadTurnItemsPage.mockResolvedValue({
      messages: [{ id: 'after', role: 'assistant', text: 'after', messageType: 'agentMessage', turnId: 'turn-runtime' }],
      nextCursor: null,
    })
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'paginated-runtime',
      turnId: 'turn-runtime',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: '2026-04-28T00:00:00.000Z',
      completedAtIso: '2026-04-28T00:00:02.000Z',
      owner: null,
    }])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])

    const state = useDesktopState()
    try {
      await state.loadThreads()
      state.primeSelectedThread('paginated-runtime')
      await state.loadMessages('paginated-runtime')
      state.startPolling()
      timers.find((timer) => timer.delay === 0)?.callback()

      await vi.waitFor(() => expect(gatewayMocks.getThreadTurnItemsPage).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(2))
      now = 4_000
      await state.loadMessages('paginated-runtime', { silent: true })

      expect(gatewayMocks.getThreadTurnItemsPage).toHaveBeenCalledTimes(1)
      expect(gatewayMocks.getOlderThreadHistoryPage).not.toHaveBeenCalled()
    } finally {
      state.stopPolling()
      nowSpy.mockRestore()
    }
  })

  it('preserves the original paginated model error without fallback replay', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('paginated-actions', '/tmp/project', { historyMode: 'paginated' })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'user', role: 'user', text: 'old', messageType: 'userMessage', turnId: 'turn-old' }],
      turnIds: ['turn-old'],
    }))
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-failed')

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-actions')
    await state.loadMessages('paginated-actions')
    await state.sendMessageToSelectedThread('trigger fallback guard')
    state.startPolling()
    notificationHandler!({
      method: 'error',
      params: {
        threadId: 'paginated-actions',
        turnId: 'turn-failed',
        message: 'model is not supported',
        willRetry: false,
      },
    })

    await vi.waitFor(() => expect(state.error.value).toContain('model is not supported'))
    expect(gatewayMocks.forkThread).not.toHaveBeenCalled()
    expect(gatewayMocks.rollbackThread).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopPolling()
  })

  it('retains live messages when another turn persists the same item id', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('paginated-identities', '/tmp/project', { historyMode: 'paginated' })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'shared-item', role: 'assistant', text: 'same text', messageType: 'agentMessage', turnId: 'turn-a' }],
      turnIds: ['turn-a'],
    }))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('paginated-identities')
    state.startPolling()
    notificationHandler!({ method: 'turn/started', params: { threadId: 'paginated-identities', turn: { id: 'turn-b' } } })
    notificationHandler!({
      method: 'item/completed',
      params: {
        threadId: 'paginated-identities',
        turnId: 'turn-b',
        item: { id: 'shared-item', type: 'agentMessage', text: 'same text' },
      },
    })
    await state.loadMessages('paginated-identities', { force: true, silent: true })

    expect(state.messages.value.filter((message) => message.id === 'shared-item')).toEqual([
      expect.objectContaining({ turnId: 'turn-a', messageType: 'agentMessage' }),
      expect.objectContaining({ turnId: 'turn-b', messageType: 'agentMessage.live' }),
    ])
    state.stopPolling()
  })

  it('invalidates cached mode when thread/list changes historyMode', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({
        groups: [{ projectName: 'Project', threads: [thread('mode-change', '/tmp/project')] }],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        groups: [{ projectName: 'Project', threads: [thread('mode-change', '/tmp/project', { historyMode: 'paginated' })] }],
        nextCursor: null,
      })
    gatewayMocks.getThreadHistoryDetail.mockImplementation(async (_threadId: string, historyMode: 'legacy' | 'paginated') => ({
      ...paginatedDetail(),
      historyMode,
      resumed: historyMode === 'paginated',
      materialized: historyMode === 'paginated',
    }))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('mode-change')
    await state.loadMessages('mode-change')
    await state.loadThreads({ force: true })
    await state.loadMessages('mode-change', { force: true })

    expect(state.projectGroups.value[0]?.threads[0]?.historyMode).toBe('paginated')
    expect(gatewayMocks.getThreadHistoryDetail.mock.calls.map((call) => call[1])).toEqual(['legacy', 'paginated'])
  })

  it('drops an unlisted thread mode probe cache when polling state resets', async () => {
    installTestWindow()
    gatewayMocks.getThreadSummary
      .mockResolvedValueOnce(thread('reset-mode', '/tmp/project', { historyMode: 'paginated' }))
      .mockResolvedValueOnce(thread('reset-mode', '/tmp/project'))
    gatewayMocks.getThreadHistoryDetail.mockImplementation(async (_threadId: string, historyMode: 'legacy' | 'paginated') => ({
      ...paginatedDetail(),
      historyMode,
      resumed: historyMode === 'paginated',
      materialized: historyMode === 'paginated',
    }))

    const state = useDesktopState()
    state.primeSelectedThread('reset-mode')
    await state.loadMessages('reset-mode')
    state.stopPolling()
    await state.loadMessages('reset-mode', { force: true })

    expect(gatewayMocks.getThreadSummary).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadHistoryDetail.mock.calls.map((call) => call[1])).toEqual(['paginated', 'legacy'])
  })

  it('ignores a stale history failure after polling state resets', async () => {
    installTestWindow()
    const pendingDetail = deferred<ReturnType<typeof paginatedDetail>>()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('reset-pending-load', '/tmp/project', {
        historyMode: 'paginated',
      })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockReturnValue(pendingDetail.promise)

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('reset-pending-load')
    const loadPromise = state.loadMessages('reset-pending-load')
    await vi.waitFor(() => expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(1))
    state.stopPolling()
    pendingDetail.reject(new Error('stale failure after reset'))

    await expect(loadPromise).resolves.toBeUndefined()
    expect(state.error.value).toBe('')
    expect(state.selectedLiveOverlay.value?.errorText ?? '').not.toContain('stale failure after reset')
  })

  it('coalesces concurrent forced history refreshes for the same thread', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('forced-refresh', '/tmp/project')] }],
      nextCursor: null,
    })
    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('forced-refresh')
    await state.loadMessages('forced-refresh')

    const pendingRefresh = deferred<Record<string, unknown>>()
    gatewayMocks.getThreadHistoryDetail.mockClear()
    gatewayMocks.getThreadHistoryDetail.mockReturnValue(pendingRefresh.promise)
    const first = state.loadMessages('forced-refresh', { force: true, silent: true })
    const second = state.loadMessages('forced-refresh', { force: true, silent: true })

    await vi.waitFor(() => expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(1))
    pendingRefresh.resolve({ ...paginatedDetail(), historyMode: 'legacy', resumed: false, materialized: false })
    await Promise.all([first, second])

    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(1)
  })

  it('bounds inactive history caches and keeps a recently revisited thread', async () => {
    installTestWindow()
    const threads = Array.from({ length: 22 }, (_, index) => thread(`cache-${index}`, '/tmp/project'))
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockImplementation(async (threadId: string) => ({
      historyMode: 'legacy',
      model: '',
      modelProvider: '',
      messages: [{ id: `message-${threadId}`, role: 'assistant', text: threadId, messageType: 'agentMessage', turnId: `turn-${threadId}` }],
      turnIds: [`turn-${threadId}`],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      olderCursor: null,
      startTurnIndex: 0,
      turnIndexByTurnId: { [`turn-${threadId}`]: 0 },
      resumed: false,
      materialized: false,
    }))

    const state = useDesktopState()
    await state.loadThreads()
    for (let index = 0; index < 20; index += 1) {
      await state.loadMessages(`cache-${index}`)
    }
    await state.loadMessages('cache-0')
    await state.loadMessages('cache-20')
    await state.loadMessages('cache-21')
    const callsBeforeRevisit = gatewayMocks.getThreadHistoryDetail.mock.calls.length
    await state.loadMessages('cache-0')
    await state.loadMessages('cache-1')

    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(callsBeforeRevisit + 1)
    expect(gatewayMocks.getThreadHistoryDetail.mock.calls.filter((call) => call[0] === 'cache-0')).toHaveLength(1)
    expect(gatewayMocks.getThreadHistoryDetail.mock.calls.filter((call) => call[0] === 'cache-1')).toHaveLength(2)
  })

  it('enforces the history cache limit after concurrent protected loads settle', async () => {
    installTestWindow()
    const threads = Array.from({ length: 22 }, (_, index) => thread(`parallel-cache-${index}`, '/tmp/project'))
    const pendingByThreadId = new Map(threads.map((candidate) => [
      candidate.id,
      deferred<Record<string, unknown>>(),
    ]))
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads }],
      nextCursor: null,
    })
    gatewayMocks.getThreadHistoryDetail.mockImplementation(async (threadId: string) => (
      await pendingByThreadId.get(threadId)!.promise
    ))

    const state = useDesktopState()
    await state.loadThreads()
    const loads = threads.map((candidate) => state.loadMessages(candidate.id))
    await vi.waitFor(() => expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(22))
    for (const candidate of threads) {
      pendingByThreadId.get(candidate.id)!.resolve({
        historyMode: 'legacy',
        model: '',
        modelProvider: '',
        messages: [{
          id: `message-${candidate.id}`,
          role: 'assistant',
          text: candidate.id,
          messageType: 'agentMessage',
          turnId: `turn-${candidate.id}`,
          turnIndex: 0,
        }],
        turnIds: [`turn-${candidate.id}`],
        inProgress: false,
        activeTurnId: '',
        hasMoreOlder: false,
        olderCursor: null,
        startTurnIndex: 0,
        turnIndexByTurnId: { [`turn-${candidate.id}`]: 0 },
        resumed: false,
        materialized: false,
      })
    }
    await Promise.all(loads)

    const callsAfterSettle = gatewayMocks.getThreadHistoryDetail.mock.calls.length
    await state.loadMessages('parallel-cache-0')
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(callsAfterSettle)
    await state.loadMessages('parallel-cache-1')
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(callsAfterSettle + 1)
  })
})

describe('Codex CLI availability', () => {
  it('surfaces a chat runtime error when the app-server bridge cannot find Codex CLI', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockRejectedValue(new Error('Codex CLI is not available. Install @openai/codex or set CODEXUI_CODEX_COMMAND.'))

    const state = useDesktopState()

    await state.refreshAll({ awaitAncillaryRefreshes: true })

    expect(state.codexCliMissingError.value).toBe('Codex CLI not found. Install @openai/codex or set CODEXUI_CODEX_COMMAND.')
  })

  it('clears a previous Codex CLI missing banner when a later refresh fails for another reason', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage
      .mockRejectedValueOnce(new Error('Codex CLI is not available. Install @openai/codex or set CODEXUI_CODEX_COMMAND.'))
      .mockRejectedValueOnce(new Error('Connection lost'))

    const state = useDesktopState()

    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.codexCliMissingError.value).toBe('Codex CLI not found. Install @openai/codex or set CODEXUI_CODEX_COMMAND.')

    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.error.value).toBe('Connection lost')
    expect(state.codexCliMissingError.value).toBe('')
  })

})

describe('independent startup paths', () => {
  function configureModels(): void {
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-5.5', providerId: 'codex', reasoningEffort: 'medium', speedMode: 'standard' })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities({ id: 'gpt-5.5', supportsFastMode: true }, { id: 'gpt-5.6-sol', supportsFastMode: true }))
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }, { value: 'plan', label: 'Plan' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
  }

  it('loads a directly routed history while list and optional title requests are unresolved', async () => {
    installTestWindow()
    configureModels()
    const list = deferred<{ groups: UiProjectGroup[]; nextCursor: null }>()
    const titles = deferred<{ titles: Record<string, string> }>()
    gatewayMocks.getThreadGroupsPage.mockReturnValue(list.promise)
    gatewayMocks.getThreadTitleCache.mockReturnValue(titles.promise)
    gatewayMocks.getThreadSummary.mockResolvedValue({ ...thread('direct-old-thread', '/tmp/project'), title: 'Old chat title' })
    const state = useDesktopState()
    state.primeSelectedThread('direct-old-thread')
    await state.refreshAll({ awaitThreadList: false, includeSelectedThreadMessages: true })
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledWith('direct-old-thread', 'legacy')
    expect(state.isLoadingMessages.value).toBe(false)
    expect(state.isLoadingThreads.value).toBe(true)
    expect(state.selectedThreadId.value).toBe('direct-old-thread')
    expect(state.selectedThread.value).toMatchObject({ id: 'direct-old-thread', title: 'Old chat title', cwd: '/tmp/project' })
    expect(state.projectGroups.value.flatMap(group => group.threads)).toEqual([])
    list.resolve({ groups: [], nextCursor: null })
    titles.resolve({ titles: {} })
    await Promise.resolve()
    state.stopPolling()
  })

  it('sends with persisted model defaults and preserves a manual Plan choice before a delayed list returns', async () => {
    installTestWindow()
    configureModels()
    const list = deferred<{ groups: UiProjectGroup[]; nextCursor: null }>()
    const defaults = deferred<{ version: 1; revision: number; providers: Record<string, { model: string; reasoningEffort: 'high' }> }>()
    const collaboration = deferred<{ version: 1; revision: number; persisted: boolean; modes: Record<string, 'plan'> }>()
    const queue = deferred<Record<string, never>>()
    gatewayMocks.getThreadGroupsPage.mockReturnValue(list.promise)
    gatewayMocks.getNewChatDefaults.mockReturnValue(defaults.promise)
    gatewayMocks.getThreadCollaborationPreferences.mockReturnValue(collaboration.promise)
    gatewayMocks.getThreadQueueState.mockReturnValue(queue.promise)
    gatewayMocks.startThreadWithTurn.mockResolvedValue({ threadId: 'new-fast-question', model: 'gpt-5.6-sol', modelProvider: 'codex', turnId: 'new-turn' })
    const state = useDesktopState()
    state.primeSelectedThread('', { persist: false })
    const startup = state.refreshAll({ awaitThreadList: false, includeSelectedThreadMessages: false })
    state.setSelectedCollaborationMode('plan')
    const send = state.sendMessageToNewThread('a quick question', '/tmp/project')
    expect(gatewayMocks.startThreadWithTurn).not.toHaveBeenCalled()
    expect(state.pendingNewThreadMessages.value[0]?.text).toBe('a quick question')
    defaults.resolve({ version: 1, revision: 1, providers: { codex: { model: 'gpt-5.6-sol', reasoningEffort: 'high' } } })
    collaboration.resolve({ version: 1, revision: 1, persisted: true, modes: {} })
    await startup
    await expect(send).resolves.toBe('new-fast-question')
    expect(gatewayMocks.startThreadWithTurn).toHaveBeenCalledWith('/tmp/project', 'a quick question', [], 'gpt-5.6-sol', 'high', undefined, [], 'plan', null, undefined)
    expect(state.selectedThreadId.value).toBe('new-fast-question')
    list.resolve({ groups: [{ projectName: 'project', threads: [thread('old-first-row', '/tmp/project')] }], nextCursor: null })
    queue.resolve({})
    await state.refreshAll({ includeSelectedThreadMessages: false })
    expect(state.selectedThreadId.value).toBe('new-fast-question')
    expect(gatewayMocks.getThreadModelPreferences).toHaveBeenCalledTimes(1)
    state.stopPolling()
  })

  it('preserves existing thread Fast and Plan settings when sending before initial preferences return', async () => {
    installTestWindow()
    configureModels()
    const list = deferred<{ groups: UiProjectGroup[]; nextCursor: null }>()
    const preferences = deferred<Record<string, { model: string; reasoningEffort: 'ultra'; speedMode: 'fast' }>>()
    gatewayMocks.getThreadGroupsPage.mockReturnValue(list.promise)
    gatewayMocks.getThreadModelPreferences.mockReturnValue(preferences.promise)
    gatewayMocks.getThreadCollaborationPreferences.mockResolvedValue({ version: 1, revision: 1, persisted: true, modes: { 'old-fast': 'plan' } })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.6-sol', modelProvider: 'codex', messages: [], inProgress: false })
    gatewayMocks.startThreadTurn.mockResolvedValue({ turnId: 'fast-turn' })
    const state = useDesktopState()
    state.primeSelectedThread('old-fast')
    const startup = state.refreshAll({ awaitThreadList: false, includeSelectedThreadMessages: false })
    const sending = state.sendMessageToSelectedThread('continue quickly')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    preferences.resolve({ 'old-fast': { model: 'gpt-5.6-sol', reasoningEffort: 'ultra', speedMode: 'fast' } })
    await startup
    await sending
    expect(gatewayMocks.startThreadTurn.mock.calls.at(-1)).toEqual(expect.arrayContaining(['old-fast', 'continue quickly', 'gpt-5.6-sol', 'ultra', 'plan', 'fast']))
    expect(state.selectedSpeedMode.value).toBe('fast')
    list.resolve({ groups: [], nextCursor: null })
    state.stopPolling()
  })

  it('keeps a permission change made while initial runtime config is still loading', async () => {
    installTestWindow()
    configureModels()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    const runtimeConfig = deferred<{ sandboxMode: 'danger-full-access'; approvalPolicy: 'never' }>()
    gatewayMocks.getCodexRuntimeConfig.mockReturnValue(runtimeConfig.promise)
    const state = useDesktopState()
    state.primeSelectedThread('', { persist: false })
    const startup = state.refreshAll({ includeSelectedThreadMessages: false })
    await state.updateSelectedCodexPermissionMode('request-approval')
    runtimeConfig.resolve({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' })
    await startup
    expect(state.selectedCodexPermissionMode.value).toBe('request-approval')
    expect(gatewayMocks.setCodexRuntimeConfig).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.setCodexRuntimeConfig).toHaveBeenCalledWith({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request' })
    state.stopPolling()
  })

  it('does not let a late list select an old thread on an explicitly primed home route', async () => {
    installTestWindow()
    configureModels()
    const state = useDesktopState()
    state.primeSelectedThread('', { persist: false })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [{ projectName: 'project', threads: [thread('old-thread', '/tmp/project')] }], nextCursor: null })
    await state.refreshAll({ includeSelectedThreadMessages: false })
    expect(state.selectedThreadId.value).toBe('')
    expect(state.projectGroups.value[0]?.threads[0]?.id).toBe('old-thread')
    state.stopPolling()
  })
})

describe('startup request deduplication', () => {
  it('reloads cached thread titles on forced thread refresh', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadTitleCache
      .mockResolvedValueOnce({ titles: {} })
      .mockResolvedValueOnce({ titles: { 'thread-1': 'Imported title' } })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('thread-1')

    await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })

    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(2)
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Imported title')
  })

  it('preserves server-reported in-progress state in sidebar thread groups', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-running', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })

    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(true)
  })

  it('clears a preserved in-progress state when the server reports the thread is idle', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({
        groups: [{ projectName: 'Project', threads: [thread('thread-running', '/tmp/project', { inProgress: true })] }],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        groups: [{ projectName: 'Project', threads: [thread('thread-running', '/tmp/project', { inProgress: false })] }],
        nextCursor: null,
      })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(true)

    await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })

    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(false)
  })

  it('does not erase persisted queued messages when polling stops', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-running', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.primeSelectedThread('thread-running')
    await state.sendMessageToSelectedThread('queued follow-up', [], [], 'queue')
    expect(state.selectedThreadQueuedMessages.value).toHaveLength(1)

    gatewayMocks.setThreadQueueState.mockClear()
    state.stopPolling()

    expect(gatewayMocks.setThreadQueueState).not.toHaveBeenCalled()
    expect(state.selectedThreadQueuedMessages.value).toHaveLength(1)
  })

  it('captures the thread model and reasoning effort in queued messages', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-running', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadModelPreferences.mockResolvedValue({
      'thread-running': { model: 'gpt-5.6-sol', reasoningEffort: 'max' },
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities({
      id: 'gpt-5.6-sol',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultReasoningEffort: 'xhigh',
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-running')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.sendMessageToSelectedThread('queued follow-up', [], [], 'queue')

    expect(gatewayMocks.setThreadQueueState).toHaveBeenLastCalledWith({
      'thread-running': [expect.objectContaining({
        text: 'queued follow-up',
        model: 'gpt-5.6-sol',
        reasoningEffort: 'max',
      })],
    })
  })

  it('reuses a just-loaded thread list during startup refresh bursts', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })

    try {
      const state = useDesktopState()
      await state.refreshAll({ includeSelectedThreadMessages: false })
      await state.refreshAll({ includeSelectedThreadMessages: false })

      expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('reuses a just-loaded skills list for the same selected cwd', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([
      {
        name: 'example',
        description: 'Example skill',
        path: '/tmp/project/.agents/skills/example/SKILL.md',
        scope: 'project',
        enabled: true,
      },
    ])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.5'))

    try {
      const state = useDesktopState()
      state.primeSelectedThread('thread-1')
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

      expect(gatewayMocks.getSkillsList).toHaveBeenCalledTimes(1)
      expect(gatewayMocks.getSkillsList).toHaveBeenCalledWith(['/tmp/project'])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('reuses a just-loaded empty skills list for the same selected cwd', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.5'))

    try {
      const state = useDesktopState()
      state.primeSelectedThread('thread-1')
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

      expect(gatewayMocks.getSkillsList).toHaveBeenCalledTimes(1)
      expect(state.installedSkills.value).toEqual([])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('applies native goal notifications without reloading the sidebar, while real renames still refresh', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'project', threads: [thread('thread-goal', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    let notificationHandler!: (notification: { method: string; params?: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-goal')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startNotificationStream()
    vi.mocked(window.setTimeout).mockClear()
    const listCalls = gatewayMocks.getThreadGroupsPage.mock.calls.length
    const titleCalls = gatewayMocks.getThreadTitleCache.mock.calls.length

    notificationHandler({ method: 'thread/goal/updated', params: {
      threadId: 'thread-goal', goal: { threadId: 'thread-goal', objective: 'Keep the goal UI current', status: 'active', tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1 },
    } })
    expect(state.nativeThreadControls.state.goal?.objective).toBe('Keep the goal UI current')
    notificationHandler({ method: 'thread/goal/cleared', params: { threadId: 'thread-goal' } })
    expect(state.nativeThreadControls.state.goal).toBeNull()
    expect(vi.mocked(window.setTimeout).mock.calls.filter(([, delay]) => delay === 220)).toHaveLength(0)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(listCalls)
    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(titleCalls)

    notificationHandler({ method: 'thread/name/updated', params: { threadId: 'thread-goal', threadName: 'Renamed' } })
    const pendingSync = vi.mocked(window.setTimeout).mock.calls.find(([, delay]) => delay === 220)?.[0]
    expect(pendingSync).toEqual(expect.any(Function))
    ;(pendingSync as () => void)()
    await vi.waitFor(() => expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(listCalls + 1))
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Renamed')
    state.stopPolling()
  })

  it('skips duplicate idle and active snapshots but refreshes real status transitions', async () => {
    installTestWindow()
    const makePage = (inProgress: boolean) => ({
      groups: [{ projectName: 'project', threads: [thread('thread-status', '/tmp/project', { inProgress })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce(makePage(false))
      .mockResolvedValueOnce(makePage(true))
      .mockResolvedValueOnce(makePage(false))
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    let notify!: (notification: { method: string; params?: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => { notify = handler; return vi.fn() })
    const state = useDesktopState()
    state.primeSelectedThread('', { persist: false })
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startNotificationStream()
    vi.mocked(window.setTimeout).mockClear()
    const status = (type: string) => notify({ method: 'thread/status/changed', params: { threadId: 'thread-status', status: { type } } })
    const flushSync = async () => {
      const callback = vi.mocked(window.setTimeout).mock.calls.find(([, delay]) => delay === 220)?.[0]
      expect(callback).toEqual(expect.any(Function))
      ;(callback as () => void)()
      for (let index = 0; index < 30; index += 1) await Promise.resolve()
      vi.mocked(window.setTimeout).mockClear()
    }
    status('idle')
    status('notLoaded')
    expect(vi.mocked(window.setTimeout).mock.calls.filter(([, delay]) => delay === 220)).toHaveLength(0)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)

    status('active')
    await flushSync()
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(2)
    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(true)
    status('active')
    expect(vi.mocked(window.setTimeout).mock.calls.filter(([, delay]) => delay === 220)).toHaveLength(0)

    status('idle')
    await flushSync()
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(3)
    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(false)
    state.stopPolling()
  })

  it.each([
    { running: false, duplicateStatus: 'idle', changedStatus: 'active' },
    { running: true, duplicateStatus: 'active', changedStatus: 'idle' },
  ])('reuses a filtered direct-link summary for unchanged $duplicateStatus without adding it to the sidebar', async ({ running, duplicateStatus, changedStatus }) => {
    installTestWindow()
    const hidden = thread('filtered-direct-thread', '/tmp/hidden-project', { inProgress: running })
    gatewayMocks.getWorkspaceRootsState.mockResolvedValue({ order: ['/tmp/allowed-project'], active: [], labels: {}, projectOrder: ['/tmp/allowed-project'] })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [{ projectName: hidden.projectName, threads: [hidden] }], nextCursor: null })
    gatewayMocks.getThreadSummary.mockResolvedValue(hidden)
    gatewayMocks.getThreadDetail.mockResolvedValue({ model: '', modelProvider: '', messages: [], inProgress: running, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    let notify!: (notification: { method: string; params?: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation(handler => { notify = handler; return vi.fn() })
    const state = useDesktopState()
    state.primeSelectedThread(hidden.id)
    await state.refreshAll({ includeSelectedThreadMessages: true })
    expect(state.selectedThread.value?.id).toBe(hidden.id)
    expect(state.selectedThread.value?.inProgress).toBe(running)
    expect(state.projectGroups.value.flatMap(group => group.threads)).toEqual([])
    state.startNotificationStream()
    vi.mocked(window.setTimeout).mockClear()
    const firstPageCount = gatewayMocks.getThreadGroupsPage.mock.calls.length
    notify({ method: 'thread/status/changed', params: { threadId: hidden.id, status: { type: duplicateStatus } } })
    expect(vi.mocked(window.setTimeout).mock.calls.filter(([, delay]) => delay === 220)).toHaveLength(0)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(firstPageCount)
    expect(state.projectGroups.value.flatMap(group => group.threads)).toEqual([])

    notify({ method: 'thread/status/changed', params: { threadId: hidden.id, status: { type: changedStatus } } })
    const callback = vi.mocked(window.setTimeout).mock.calls.find(([, delay]) => delay === 220)?.[0]
    expect(callback).toEqual(expect.any(Function))
    ;(callback as () => void)()
    await vi.waitFor(() => expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(firstPageCount + 1))
    expect(state.projectGroups.value.flatMap(group => group.threads)).toEqual([])
    state.stopPolling()
  })

  it.each([
    { method: 'thread/status/changed', params: { threadId: 'unknown-thread', status: { type: 'idle' } } },
    { method: 'thread/started', params: { thread: { id: 'new-thread' } } },
    { method: 'thread/name/updated', params: { threadId: 'thread-existing', threadName: 'New title' } },
    { method: 'turn/completed', params: { threadId: 'thread-existing', turn: { id: 'finished-turn', status: 'completed' } } },
  ])('keeps a real list refresh for $method', async (notification) => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'project', threads: [thread('thread-existing', '/tmp/project')] }], nextCursor: null,
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    let notify!: (notification: { method: string; params?: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => { notify = handler; return vi.fn() })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startNotificationStream()
    vi.mocked(window.setTimeout).mockClear()
    notify(notification)
    const callback = vi.mocked(window.setTimeout).mock.calls.find(([, delay]) => delay === 220)?.[0]
    expect(callback).toEqual(expect.any(Function))
    ;(callback as () => void)()
    await vi.waitFor(() => expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(2))
    state.stopPolling()
  })

  it('bypasses recent thread-list reuse for event-driven thread refreshes', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function' && delay !== 2_000 && delay !== 15_000) {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })

    try {
      const state = useDesktopState()
      await state.refreshAll({ includeSelectedThreadMessages: false })
      const callsBeforeNotification = gatewayMocks.getThreadGroupsPage.mock.calls.length
      state.startPolling()
      expect(notificationHandler).toBeDefined()
      notificationHandler!({
        method: 'thread/name/updated',
        params: {
          threadId: 'thread-1',
          threadName: 'Updated title',
        },
      })
      await Promise.resolve()
      await Promise.resolve()

      expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBeGreaterThan(callsBeforeNotification)
    } finally {
      nowSpy.mockRestore()
    }
  })
})

describe('live error overlay', () => {
  it('does not show an empty thinking card while live progress is still loading', async () => {
    installTestWindow()
    gatewayMocks.getPendingServerRequests.mockResolvedValue(modelCapabilities())
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'create todo list app',
          messageType: 'userMessage',
        },
      ],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-thinking')
    await state.loadMessages('thread-thinking')

    expect(state.selectedLiveOverlay.value).toBeNull()
  })

  it('shows a localized activity overlay after a real turn activity event', () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])

    const state = useDesktopState()
    state.primeSelectedThread('thread-thinking')
    state.startPolling()
    notificationHandler({
      method: 'turn/started',
      params: { threadId: 'thread-thinking', turn: { id: 'turn-thinking' } },
    })

    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking activity',
      mainModelDetails: ['Model: default', 'Thinking: medium', 'Speed: Standard'],
      reasoningText: '',
      errorText: '',
    })
  })

  it('hides auto-retry notifications until Codex reports a final error', () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])

    const state = useDesktopState()
    state.primeSelectedThread('thread-retrying')
    state.startPolling()
    notificationHandler({
      method: 'turn/started',
      params: { threadId: 'thread-retrying', turn: { id: 'turn-retrying' } },
    })
    notificationHandler({
      method: 'error',
      params: {
        threadId: 'thread-retrying',
        turnId: 'turn-retrying',
        message: 'Reconnecting... 2/5',
        willRetry: true,
      },
    })

    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking activity',
      errorText: '',
    })
    expect(state.error.value).toBe('')

    notificationHandler({
      method: 'error',
      params: {
        threadId: 'thread-retrying',
        turnId: 'turn-retrying',
        message: 'Provider connection failed',
        willRetry: false,
      },
    })

    expect(state.selectedLiveOverlay.value?.errorText).toBe('Provider connection failed')
    expect(state.error.value).toBe('Provider connection failed')
  })

  it.each(['failed', 'interrupted'])('keeps a new live %s error visible when an older persisted turn error exists', async (status) => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue(modelCapabilities())
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'old-error',
          role: 'system',
          text: 'old persisted failure',
          messageType: 'turnError',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-with-errors')
    await state.loadMessages('thread-with-errors')
    state.startPolling()
    notificationHandler({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-with-errors', progress: progressSnapshot({ threadId: 'thread-with-errors', turnId: 'new-turn', status: 'running', updatedAtMs: 1000 }) },
    })

    notificationHandler?.({
      method: 'turn/completed',
      params: {
        threadId: 'thread-with-errors',
        turnId: 'new-turn',
        turn: {
          id: 'new-turn',
          status,
          error: { message: 'new live failure' },
        },
      },
    })

    expect(state.selectedLiveOverlay.value?.errorText).toBe('new live failure')
    expect(state.selectedLiveOverlay.value?.turnProgress?.status).toBe(status)
  })

  it('suppresses a live error only after that same error has persisted', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue(modelCapabilities())
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'persisted-error',
          role: 'system',
          text: 'same failure',
          messageType: 'turnError',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-with-persisted-error')
    await state.loadMessages('thread-with-persisted-error')
    state.startPolling()

    notificationHandler?.({
      method: 'turn/completed',
      params: {
        threadId: 'thread-with-persisted-error',
        turnId: 'same-turn',
        turn: {
          id: 'same-turn',
          status: 'failed',
          error: { message: 'same failure' },
        },
      },
    })

    expect(state.selectedLiveOverlay.value).toBe(null)
  })
})

describe('Codex history editing compatibility', () => {
  async function setupHistory(mode: 'legacy' | 'paginated') {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'project', threads: [thread('history-source', '/tmp/project', { historyMode: mode })] }],
      nextCursor: null,
    })
    const messages = [
      { id: 'user-1', role: 'user', text: 'first', messageType: 'userMessage', turnId: 'turn-1', ...(mode === 'legacy' ? { turnIndex: 0 } : {}) },
      { id: 'answer-1', role: 'assistant', text: 'answer', messageType: 'agentMessage', turnId: 'turn-1', ...(mode === 'legacy' ? { turnIndex: 0 } : {}) },
      { id: 'user-2', role: 'user', text: 'second', messageType: 'userMessage', turnId: 'turn-2', ...(mode === 'legacy' ? { turnIndex: 1 } : {}) },
    ]
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue({
      ...paginatedDetail(), historyMode: mode, messages, turnIds: ['turn-1', 'turn-2'],
      olderCursor: 'old-cursor', hasMoreOlder: true,
    })
    gatewayMocks.forkThread.mockResolvedValue({ threadId: 'history-fork', cwd: '/tmp/project', model: '', historyMode: mode, messages: [] })
    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('history-source')
    await state.loadMessages('history-source')
    return state
  }

  it.each(['legacy', 'paginated'] as const)('forks a response in %s mode using its turn ID with no trailing rollback', async (mode) => {
    const state = await setupHistory(mode)
    expect(await state.forkThreadFromTurn('history-source', mode === 'legacy' ? 0 : undefined, 'turn-1')).toBe('history-fork')
    expect(gatewayMocks.forkThread).toHaveBeenCalledWith('history-source', '/tmp/project', undefined, { lastTurnId: 'turn-1' })
    expect(gatewayMocks.rollbackThread).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenLastCalledWith('history-fork', mode)
  })

  it('edits modern-runtime legacy history in a new branch before the selected turn', async () => {
    const state = await setupHistory('legacy')
    gatewayMocks.getThreadHistoryMutationCapabilities.mockResolvedValue({ rollback: false, revert: true, fork: true })
    await expect(state.rollbackSelectedThread('turn-2')).resolves.toEqual({ threadId: 'history-fork' })
    expect(gatewayMocks.forkThread).toHaveBeenCalledWith('history-source', '/tmp/project', undefined, { beforeTurnId: 'turn-2' })
    expect(gatewayMocks.rollbackThread).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThreadFileChanges).not.toHaveBeenCalled()
    expect(state.selectedThreadId.value).toBe('history-fork')
  })

  it('keeps legacy rollback on old runtimes while leaving file undo independent', async () => {
    const state = await setupHistory('legacy')
    await expect(state.rollbackSelectedThread('turn-2')).resolves.toEqual({ threadId: 'history-source' })
    expect(gatewayMocks.rollbackThread).toHaveBeenCalledWith('history-source', 1)
    expect(gatewayMocks.getThreadHistoryMutationCapabilities.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.rollbackThread.mock.invocationCallOrder[0]!)
    expect(gatewayMocks.forkThread).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThreadFileChanges).not.toHaveBeenCalled()
  })

  it('reloads one paginated head after revert and replaces obsolete messages and cursors', async () => {
    const state = await setupHistory('paginated')
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'retained', role: 'user', text: 'retained', messageType: 'userMessage', turnId: 'turn-1' }],
      turnIds: ['turn-1'], olderCursor: 'new-cursor', hasMoreOlder: true,
    }))
    await expect(state.rollbackSelectedThread('turn-2')).resolves.toEqual({ threadId: 'history-source' })
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('history-source', 'turn-2')
    expect(gatewayMocks.rollbackThread).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThreadFileChanges).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(2)
    expect(state.messages.value.map(message => message.text)).toEqual(['retained'])
    gatewayMocks.getOlderThreadHistoryPage.mockResolvedValue(paginatedDetail())
    await state.loadOlderMessages()
    expect(gatewayMocks.getOlderThreadHistoryPage).toHaveBeenCalledWith('history-source', { historyMode: 'paginated', cursor: 'new-cursor', beforeTurnId: '' })
  })

  it('discards an older page that completes after history was reverted', async () => {
    const state = await setupHistory('paginated')
    const stalePage = deferred<ReturnType<typeof paginatedDetail>>()
    gatewayMocks.getOlderThreadHistoryPage.mockReturnValue(stalePage.promise)
    const loadingOlder = state.loadOlderMessages()
    gatewayMocks.getThreadHistoryDetail.mockResolvedValue(paginatedDetail({
      messages: [{ id: 'retained', role: 'user', text: 'retained', messageType: 'userMessage', turnId: 'turn-1' }], turnIds: ['turn-1'],
    }))
    await state.rollbackSelectedThread('turn-2')
    stalePage.resolve(paginatedDetail({
      messages: [{ id: 'removed', role: 'user', text: 'removed', messageType: 'userMessage', turnId: 'turn-2' }], turnIds: ['turn-2'],
    }))
    await loadingOlder
    expect(state.messages.value.map(message => message.text)).toEqual(['retained'])
  })

  it.each(['capability', 'mutation'])('does not alter files or cached messages when the %s step fails', async (failure) => {
    const state = await setupHistory('paginated')
    const initialMessages = [...state.messages.value]
    if (failure === 'capability') gatewayMocks.getThreadHistoryMutationCapabilities.mockRejectedValue(new Error('runtime unavailable'))
    else gatewayMocks.revertThread.mockRejectedValue(new Error('thread is busy'))
    await expect(state.rollbackSelectedThread('turn-2')).resolves.toBe(false)
    expect(state.messages.value).toEqual(initialMessages)
    expect(gatewayMocks.revertThreadFileChanges).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalledTimes(1)
  })

  it('does not steal selection if a legacy edit fork finishes after the user switched chats', async () => {
    const state = await setupHistory('legacy')
    gatewayMocks.getThreadHistoryMutationCapabilities.mockResolvedValue({ rollback: false, revert: true, fork: true })
    const pendingFork = deferred<{ threadId: string; cwd: string; model: string; historyMode: string; messages: never[] }>()
    gatewayMocks.forkThread.mockReturnValue(pendingFork.promise)
    const editing = state.rollbackSelectedThread('turn-2')
    await vi.waitFor(() => expect(gatewayMocks.forkThread).toHaveBeenCalledTimes(1))
    state.primeSelectedThread('another-thread')
    pendingFork.resolve({ threadId: 'history-fork', cwd: '/tmp/project', model: '', historyMode: 'legacy', messages: [] })
    await expect(editing).resolves.toEqual({ threadId: 'history-fork' })
    expect(state.selectedThreadId.value).toBe('another-thread')
  })

  it.each(['legacy', 'paginated'] as const)('returns the successful %s edit target even if the later history refresh fails', async (mode) => {
    const state = await setupHistory(mode)
    gatewayMocks.getThreadHistoryMutationCapabilities.mockResolvedValue({ rollback: false, revert: true, fork: true })
    gatewayMocks.getThreadHistoryDetail.mockRejectedValue(new Error('history read temporarily unavailable'))
    await expect(state.rollbackSelectedThread('turn-2')).resolves.toEqual({ threadId: mode === 'legacy' ? 'history-fork' : 'history-source' })
    expect(state.error.value).toContain('history read temporarily unavailable')
  })
})

describe('provider model selection', () => {
  it('reactively selects a provider-only model for a new thread while another thread remains active', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-luna',
      providerId: 'myproxy',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      'gpt-5.6-luna',
      {
        id: 'gpt-6-astra',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultReasoningEffort: 'low',
      },
    ))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    const newThreadModel = computed(() => state.readModelIdForThread('__new-thread__'))

    expect(newThreadModel.value).toBe('gpt-5.6-luna')
    state.setSelectedModelIdForThread('__new-thread__', 'gpt-6-astra')
    expect(newThreadModel.value).toBe('gpt-6-astra')
    expect(state.selectedModelId.value).toBe('gpt-5.6-luna')
  })

  it('sends Fast for a native Codex provider when the live model catalog allows it', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-terra',
      providerId: 'myproxy',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities({
      id: 'gpt-5.6-terra',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultReasoningEffort: 'medium',
      supportsFastMode: true,
    }))
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'fast-thread',
      model: 'gpt-5.6-terra',
      modelProvider: 'myproxy',
      turnId: 'turn-fast',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.isFastModeSupportedForModel('gpt-5.6-terra')).toBe(true)
    await state.updateSelectedSpeedMode('fast')
    await state.sendMessageToNewThread('fast request', '/tmp/project')

    expect(gatewayMocks.setCodexSpeedMode).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadWithTurn).toHaveBeenCalledWith(
      '/tmp/project',
      'fast request',
      [],
      'gpt-5.6-terra',
      'xhigh',
      undefined,
      [],
      'default',
      'fast',
      undefined,
    )
  })

  it('passes Astra ultra and the native priority tier without rewriting either value', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-6-astra', providerId: 'myproxy', reasoningEffort: 'ultra', speedMode: 'standard' })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities({
      id: 'gpt-6-astra', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultReasoningEffort: 'low', supportsFastMode: true,
    }).map(model => ({ ...model, fastServiceTier: 'priority', metadataSource: 'app-server' })))
    gatewayMocks.startThreadWithTurn.mockResolvedValue({ threadId: 'astra-priority-thread', model: 'gpt-6-astra', modelProvider: 'myproxy', turnId: 'astra-priority-turn' })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.updateSelectedSpeedMode('fast')
    await state.sendMessageToNewThread('explicit ultra and Fast', '/tmp/project')
    expect(gatewayMocks.setCodexSpeedMode).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadWithTurn).toHaveBeenCalledWith(
      '/tmp/project', 'explicit ultra and Fast', [], 'gpt-6-astra', 'ultra', undefined, [], 'default', 'priority', undefined,
    )
  })

  it('forces Standard mode for a model without a catalog Fast tier while allowing stale Fast configuration to be disabled', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: 'myproxy',
      reasoningEffort: 'xhigh',
      speedMode: 'fast',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities({
      id: 'gpt-5.4-mini',
      supportsFastMode: false,
    }))
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'standard-thread',
      model: 'gpt-5.4-mini',
      modelProvider: 'myproxy',
      turnId: 'turn-standard',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.isFastModeSupportedForModel('gpt-5.4-mini')).toBe(false)
    await state.sendMessageToNewThread('standard request', '/tmp/project')
    expect(gatewayMocks.startThreadWithTurn).toHaveBeenCalledWith(
      '/tmp/project',
      'standard request',
      [],
      'gpt-5.4-mini',
      'xhigh',
      undefined,
      [],
      'default',
      null,
      undefined,
    )

    await state.updateSelectedSpeedMode('standard')
    expect(gatewayMocks.setCodexSpeedMode).not.toHaveBeenCalled()
  })

  it('reuses a recently loaded model catalog for the same provider', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-sol',
      providerId: 'myproxy',
      reasoningEffort: 'low',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities({
      id: 'gpt-5.6-sol',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultReasoningEffort: 'low',
    }))

    try {
      const state = useDesktopState()
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

      expect(gatewayMocks.getAvailableModels).toHaveBeenCalledTimes(1)
      expect(state.availableModelCapabilities.value['gpt-5.6-sol']?.supportedReasoningEfforts).toContain('ultra')
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('uses model-specific reasoning efforts and falls back to the selected model default', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-sol',
      providerId: '',
      reasoningEffort: 'ultra',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      {
        id: 'gpt-5.6-sol',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        defaultReasoningEffort: 'low',
      },
      {
        id: 'gpt-5.6-luna',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultReasoningEffort: 'medium',
      },
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedReasoningEffort.value).toBe('ultra')
    expect(state.availableModelCapabilities.value['gpt-5.6-sol']?.supportedReasoningEfforts).toEqual([
      'low', 'medium', 'high', 'xhigh', 'max', 'ultra',
    ])

    state.setSelectedModelIdForThread('__new-thread__', 'gpt-5.6-luna')
    expect(state.selectedReasoningEffort.value).toBe('medium')
  })

  it('keeps model and reasoning preferences independent across threads', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{
        projectName: 'Project',
        threads: [thread('thread-a', '/tmp/project'), thread('thread-b', '/tmp/project')],
      }],
      nextCursor: null,
    })
    gatewayMocks.getThreadModelPreferences.mockResolvedValue({
      'thread-a': { model: 'gpt-5.6-sol', reasoningEffort: 'max' },
      'thread-b': { model: 'gpt-5.6-luna', reasoningEffort: 'high' },
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      {
        id: 'gpt-5.6-sol',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        defaultReasoningEffort: 'xhigh',
      },
      {
        id: 'gpt-5.6-luna',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        defaultReasoningEffort: 'high',
      },
      'gpt-5.5',
    ))
    gatewayMocks.resumeThread.mockImplementation(async (threadId: string) => ({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
      threadId,
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.6-sol')
    expect(state.selectedReasoningEffort.value).toBe('max')

    const modelWrite = state.updateSelectedModelIdForThread('thread-a', 'gpt-5.6-luna')
    const reasoningWrite = state.updateSelectedReasoningEffort('ultra')
    await Promise.all([modelWrite, reasoningWrite])

    await expect(state.selectThread('thread-b')).resolves.toBe('ok')
    expect(state.selectedModelId.value).toBe('gpt-5.6-luna')
    expect(state.selectedReasoningEffort.value).toBe('high')

    await expect(state.selectThread('thread-a')).resolves.toBe('ok')
    expect(state.selectedModelId.value).toBe('gpt-5.6-luna')
    expect(state.selectedReasoningEffort.value).toBe('ultra')
    expect(gatewayMocks.persistThreadModelPreference.mock.calls.slice(-2)).toEqual([
      ['thread-a', { model: 'gpt-5.6-luna', reasoningEffort: 'max' }],
      ['thread-a', { model: 'gpt-5.6-luna', reasoningEffort: 'ultra' }],
    ])
  })

  it('restores server preferences in a fresh browser state despite changed CLI and thread defaults', async () => {
    installTestWindow()
    const persisted = {
      'thread-a': { model: 'gpt-5.6-sol', reasoningEffort: 'xhigh' as ReasoningEffort },
    }
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadModelPreferences.mockImplementation(async () => structuredClone(persisted))
    gatewayMocks.persistThreadModelPreference.mockImplementation(async (threadId: string, preference: typeof persisted['thread-a']) => {
      persisted[threadId as 'thread-a'] = { ...preference }
      return preference
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      {
        id: 'gpt-5.6-sol',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        defaultReasoningEffort: 'xhigh',
      },
      'gpt-5.5',
    ))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'low',
      speedMode: 'standard',
    })

    const firstState = useDesktopState()
    firstState.primeSelectedThread('thread-a')
    await firstState.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    await firstState.updateSelectedReasoningEffort('max')
    expect(persisted['thread-a']).toEqual({ model: 'gpt-5.6-sol', reasoningEffort: 'max' })

    installTestWindow()
    const restartedState = useDesktopState()
    restartedState.primeSelectedThread('thread-a')
    await restartedState.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    expect(restartedState.selectedModelId.value).toBe('gpt-5.6-sol')
    expect(restartedState.selectedReasoningEffort.value).toBe('max')
  })

  it('preserves a model and effort selected while the initial server preference read is pending', async () => {
    installTestWindow()
    const persisted = {
      'thread-a': { model: 'gpt-5.6-sol', reasoningEffort: 'xhigh' as ReasoningEffort },
    }
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project')] }],
      nextCursor: null,
    })
    let finishRead!: (value: typeof persisted) => void
    gatewayMocks.getThreadModelPreferences.mockImplementation(() => new Promise(resolve => { finishRead = resolve }))
    gatewayMocks.persistThreadModelPreference.mockImplementation(async (threadId: string, preference: typeof persisted['thread-a']) => {
      persisted[threadId as 'thread-a'] = { ...preference }
      return preference
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      {
        id: 'gpt-5.6-sol',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        defaultReasoningEffort: 'xhigh',
      },
      'gpt-5.5',
    ))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'low',
      speedMode: 'standard',
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    const startup = state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    await vi.waitFor(() => expect(finishRead).toBeTypeOf('function'))
    const stale = structuredClone(persisted)
    await state.updateSelectedModelIdForThread('thread-a', 'gpt-5.6-luna')
    await state.updateSelectedReasoningEffort('ultra')
    finishRead(stale)
    await startup
    expect(state.selectedModelId.value).toBe('gpt-5.6-luna')
    expect(state.selectedReasoningEffort.value).toBe('ultra')
    expect(persisted['thread-a']).toEqual({ model: 'gpt-5.6-luna', reasoningEffort: 'ultra' })
  })

  it('preserves a model and effort selected while the model capability catalog is loading', async () => {
    installTestWindow()
    const persisted = {
      'thread-a': { model: 'gpt-5.6-sol', reasoningEffort: 'xhigh' as ReasoningEffort },
    }
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadModelPreferences.mockImplementation(async () => structuredClone(persisted))
    gatewayMocks.persistThreadModelPreference.mockImplementation(async (threadId: string, preference: typeof persisted['thread-a']) => {
      persisted[threadId as 'thread-a'] = { ...preference }
      return preference
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    const catalog = modelCapabilities({ id: 'gpt-5.6-sol', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultReasoningEffort: 'xhigh' }, 'gpt-5.5')
    let finishRead!: (value: typeof catalog) => void
    gatewayMocks.getAvailableModels.mockImplementation(() => new Promise(resolve => { finishRead = resolve }))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'low',
      speedMode: 'standard',
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    const startup = state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    await vi.waitFor(() => expect(finishRead).toBeTypeOf('function'))
    await state.updateSelectedModelIdForThread('thread-a', 'gpt-5.6-luna')
    await state.updateSelectedReasoningEffort('ultra')
    finishRead(catalog)
    await startup
    expect(state.selectedModelId.value).toBe('gpt-5.6-luna')
    expect(state.selectedReasoningEffort.value).toBe('ultra')
    expect(persisted['thread-a']).toEqual({ model: 'gpt-5.6-luna', reasoningEffort: 'ultra' })
  })

  it('does not promote a desktop local default to a server preference when none exists', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        'thread-a': 'gpt-5.6-terra',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadModelPreferences.mockResolvedValue({})
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-terra',
      providerId: '',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.6-terra', 'gpt-5.6-sol'))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.6-terra',
      modelProvider: 'openai',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.6-terra')
    expect(state.selectedReasoningEffort.value).toBe('xhigh')
    expect(gatewayMocks.persistThreadModelPreference).not.toHaveBeenCalled()
  })

  it('keeps a persisted thread model even when a refreshed catalog temporarily omits it', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadModelPreferences.mockResolvedValue({
      'thread-a': { model: 'gpt-5.6-sol', reasoningEffort: 'max' },
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.5'))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.6-sol')
    expect(state.selectedReasoningEffort.value).toBe('max')
    expect(state.availableModelIds.value).toContain('gpt-5.6-sol')
    expect(gatewayMocks.persistThreadModelPreference).not.toHaveBeenCalled()
  })

  it('ignores global selected-model localStorage when a custom Codex provider is active', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread__': 'gpt-5.5',
      }),
      'codex-web-local.selected-model-id.v1': 'gpt-5.5',
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'proxy-default',
      providerId: 'myproxy',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      'proxy-default',
      'proxy-reasoning',
      'proxy-fast',
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getAvailableModels).toHaveBeenCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'myproxy',
      fallbackModelIds: ['proxy-default'],
    })
    expect(state.availableModelIds.value).toEqual([
      'proxy-default',
      'proxy-reasoning',
      'proxy-fast',
    ])
    expect(state.selectedModelId.value).toBe('proxy-default')
    expect(state.readModelIdForThread('').trim()).toBe('proxy-default')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({})
    expect(window.localStorage.getItem('codex-web-local.selected-model-id.v1')).toBe(null)
  })

  it('keeps the configured model effort range when custom provider discovery has no models', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-6.1-sol',
      providerId: 'custom',
      reasoningEffort: 'ultra',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities({
      id: 'gpt-6.1-sol',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultReasoningEffort: 'low',
    }))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getAvailableModels).toHaveBeenCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'custom',
      fallbackModelIds: ['gpt-6.1-sol'],
    })
    expect(state.availableModelIds.value).toEqual(['gpt-6.1-sol'])
    expect(state.availableModelCapabilities.value['gpt-6.1-sol']?.supportedReasoningEfforts)
      .toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
    expect(state.selectedReasoningEffort.value).toBe('ultra')
  })

  it('uses the CLI default instead of a stale provider-scoped new-thread model', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::myproxy': 'proxy-fast',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'proxy-default',
      providerId: 'myproxy',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      'proxy-default',
      'proxy-reasoning',
      'proxy-fast',
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.availableModelIds.value).toEqual([
      'proxy-default',
      'proxy-reasoning',
      'proxy-fast',
    ])
    expect(state.selectedModelId.value).toBe('proxy-default')
    expect(state.readModelIdForThread('').trim()).toBe('proxy-default')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({})
  })

  it('clears stale provider-scoped defaults for the new-thread composer', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::unused-provider': 'unused-model',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      'gpt-5.5',
      'gpt-5.4-mini',
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.readModelIdForThread('').trim()).toBe('gpt-5.5')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({})
  })

  it('drops stale non-Codex selected models from the Codex model list', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::codex': 'proxy-default',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      'gpt-5.5',
      'gpt-5.4-mini',
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.availableModelIds.value).toEqual([
      'gpt-5.5',
      'gpt-5.4-mini',
    ])
    expect(state.availableModelIds.value).not.toContain('proxy-default')
    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.readModelIdForThread('').trim()).toBe('gpt-5.5')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({})
  })

  it('keeps an existing provider-backed thread scoped to its provider models', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('provider-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockImplementation(async (options?: { providerId?: string }) => {
      if (options?.providerId === 'myproxy') {
        return modelCapabilities('proxy-default', 'proxy-fast')
      }
      return modelCapabilities('gpt-5.5', 'gpt-5.4-mini')
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'proxy-default',
      modelProvider: 'myproxy',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('provider-thread')
    await state.loadMessages('provider-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getAvailableModels).toHaveBeenLastCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'myproxy',
    })
    expect(state.availableModelIds.value).toEqual([
      'proxy-default',
      'proxy-fast',
    ])
    expect(state.selectedModelId.value).toBe('proxy-default')
    expect(state.readModelIdForThread('provider-thread')).toBe('proxy-default')
    expect(state.readModelIdForThread('')).toBe('gpt-5.4-mini')
  })

  it('loads provider models for a selected provider-backed thread during scheduled refreshes', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function' && delay !== 2_000 && delay !== 15_000) {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('provider-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockImplementation(async (options?: { providerId?: string }) => {
      if (options?.providerId === 'myproxy') {
        return modelCapabilities('proxy-default', 'proxy-fast')
      }
      return modelCapabilities('gpt-5.5', 'gpt-5.4-mini')
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'proxy-default',
      modelProvider: 'myproxy',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('provider-thread')
    await state.loadMessages('provider-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))

    expect(gatewayMocks.getAvailableModels).toHaveBeenLastCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'myproxy',
    })
    expect(state.availableModelIds.value).toEqual(['proxy-default', 'proxy-fast'])
    expect(state.selectedModelId.value).toBe('proxy-default')
  })

  it('captures the active provider when creating a new thread', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.5', 'gpt-5.4-mini'))
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'codex-thread',
      model: 'gpt-5.5',
      modelProvider: 'openai',
      turnId: 'turn-1',
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          text: 'Hi.',
          messageType: 'agentMessage',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.sendMessageToNewThread('hi', '/tmp/project')

    expect(gatewayMocks.startThreadWithTurn).toHaveBeenCalledWith(
      '/tmp/project',
      'hi',
      [],
      'gpt-5.5',
      'medium',
      undefined,
      [],
      'default',
      null,
      undefined,
    )
    expect(gatewayMocks.startThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.readModelIdForThread('codex-thread')).toBe('gpt-5.5')
    await vi.waitFor(() => {
      expect(gatewayMocks.persistThreadModelPreference).toHaveBeenCalledWith('codex-thread', {
        model: 'gpt-5.5',
        reasoningEffort: 'medium',
      })
    })
    expect(state.messages.value.some((message) => (
      message.role === 'user' &&
      message.text === 'hi' &&
      message.messageType === 'userMessage.optimistic'
    ))).toBe(true)

    const modelConfigCallsBeforeLoad = gatewayMocks.getCurrentModelConfig.mock.calls.length
    const availableModelCallsBeforeLoad = gatewayMocks.getAvailableModels.mock.calls.length
    await state.loadMessages('codex-thread')
    expect(gatewayMocks.getCurrentModelConfig).toHaveBeenCalledTimes(modelConfigCallsBeforeLoad)
    expect(gatewayMocks.getAvailableModels).toHaveBeenCalledTimes(availableModelCallsBeforeLoad)
    expect(state.messages.value.map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:hi',
      'assistant:Hi.',
    ])
  })

  it('uses the model actually assigned to a new thread for background title generation', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.5', 'gpt-5.6-terra'))
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'title-thread',
      model: 'gpt-5.6-terra',
      modelProvider: 'openai',
      turnId: 'turn-title',
    })
    gatewayMocks.generateThreadTitle.mockResolvedValue('分析 Linux-Codex-Webui 项目')

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.sendMessageToNewThread(
      '分析 https://github.com/jinshenganyuci/Linux-Codex-Webui 这个项目',
      '/tmp/project',
    )

    await vi.waitFor(() => {
      expect(gatewayMocks.generateThreadTitle).toHaveBeenCalledWith(
        'title-thread',
        '分析 https://github.com/jinshenganyuci/Linux-Codex-Webui 这个项目',
        'gpt-5.6-terra',
      )
    })
    await vi.waitFor(() => {
      expect(gatewayMocks.persistThreadTitle).toHaveBeenCalledWith(
        'title-thread',
        '分析 Linux-Codex-Webui 项目',
      )
    })
  })

  it('loads provider-scoped new-chat defaults once and applies them to the first turn', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getNewChatDefaults.mockResolvedValue({
      version: 1,
      revision: 4,
      providers: {
        codex: { model: 'gpt-5.6-sol', reasoningEffort: 'max' },
      },
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: 'openai',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      'gpt-5.5',
      {
        id: 'gpt-5.6-sol',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max'],
        defaultReasoningEffort: 'high',
      },
    ))
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'defaulted-thread',
      model: 'gpt-5.6-sol',
      modelProvider: 'openai',
      turnId: 'turn-defaulted',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getNewChatDefaults).toHaveBeenCalledTimes(1)
    expect(state.activeProviderId.value).toBe('codex')
    expect(state.selectedModelId.value).toBe('gpt-5.6-sol')
    expect(state.selectedReasoningEffort.value).toBe('max')

    await state.sendMessageToNewThread('use saved defaults', '/tmp/project')
    expect(gatewayMocks.startThreadWithTurn).toHaveBeenCalledWith(
      '/tmp/project',
      'use saved defaults',
      [],
      'gpt-5.6-sol',
      'max',
      undefined,
      [],
      'default',
      null,
      undefined,
    )
  })

  it('falls back from an unsupported saved reasoning effort without changing existing thread preferences', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{
        projectName: 'Project',
        threads: [thread('existing-thread', '/tmp/project')],
      }],
      nextCursor: null,
    })
    gatewayMocks.getThreadModelPreferences.mockResolvedValue({
      'existing-thread': { model: 'gpt-5.5', reasoningEffort: 'low' },
    })
    gatewayMocks.getNewChatDefaults.mockResolvedValue({
      version: 1,
      revision: 2,
      providers: {
        codex: { model: 'gpt-5.6-luna', reasoningEffort: 'ultra' },
      },
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      { id: 'gpt-5.5', supportedReasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'medium' },
      { id: 'gpt-5.6-luna', supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'high' },
    ))

    const state = useDesktopState()
    state.primeSelectedThread('existing-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.selectedReasoningEffort.value).toBe('low')

    state.resetNewThreadDraftToDefaults()
    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.selectedReasoningEffort.value).toBe('low')
    state.primeSelectedThread('')
    expect(state.selectedModelId.value).toBe('gpt-5.6-luna')
    expect(state.selectedReasoningEffort.value).toBe('high')
  })

  it('patches one active-provider default without reloading the model catalog', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: 'custom_proxy',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('proxy-default', 'proxy-fast'))
    gatewayMocks.patchNewChatDefaults.mockResolvedValue({
      version: 1,
      revision: 1,
      providers: {
        'custom-proxy': { model: 'proxy-fast', reasoningEffort: 'high' },
      },
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    const catalogCallsBeforePatch = gatewayMocks.getAvailableModels.mock.calls.length

    await state.updateNewChatDefaults({ model: 'proxy-fast', reasoningEffort: 'high' })

    expect(gatewayMocks.patchNewChatDefaults).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.patchNewChatDefaults).toHaveBeenCalledWith({
      providerId: 'custom-proxy',
      model: 'proxy-fast',
      reasoningEffort: 'high',
    })
    expect(gatewayMocks.getAvailableModels).toHaveBeenCalledTimes(catalogCallsBeforePatch)
    expect(state.newChatDefaultModelId.value).toBe('proxy-fast')
    expect(state.newChatDefaultReasoningEffort.value).toBe('high')
    expect(state.selectedModelId.value).toBe('proxy-fast')
    expect(state.selectedReasoningEffort.value).toBe('high')
  })

  it('persists a manually selected new-thread combination and resets the next draft to CLI defaults', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities(
      'gpt-5.5',
      {
        id: 'gpt-5.6-sol',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        defaultReasoningEffort: 'xhigh',
      },
    ))
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'custom-thread',
      model: 'gpt-5.6-sol',
      modelProvider: 'openai',
      turnId: 'turn-1',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.updateSelectedModelIdForThread('__new-thread__', 'gpt-5.6-sol')
    await state.updateSelectedReasoningEffort('max')
    expect(gatewayMocks.persistThreadModelPreference).not.toHaveBeenCalled()

    await state.sendMessageToNewThread('use custom settings', '/tmp/project')
    expect(gatewayMocks.startThreadWithTurn).toHaveBeenCalledWith(
      '/tmp/project',
      'use custom settings',
      [],
      'gpt-5.6-sol',
      'max',
      undefined,
      [],
      'default',
      null,
      undefined,
    )
    await vi.waitFor(() => {
      expect(gatewayMocks.persistThreadModelPreference).toHaveBeenCalledWith('custom-thread', {
        model: 'gpt-5.6-sol',
        reasoningEffort: 'max',
      })
    })

    state.primeSelectedThread('')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.selectedReasoningEffort.value).toBe('medium')
  })

  it('refreshes a loaded optimistic thread when completion events arrive', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function' && delay !== 2_000 && delay !== 15_000) {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.5', 'gpt-5.4-mini'))
    gatewayMocks.startThreadWithTurn.mockResolvedValue({
      threadId: 'mini-thread',
      model: 'gpt-5.4-mini',
      modelProvider: 'openai',
      turnId: 'turn-1',
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.4-mini',
      modelProvider: 'openai',
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'hi',
          messageType: 'userMessage',
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          text: 'Hi.',
          messageType: 'agentMessage',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.sendMessageToNewThread('hi', '/tmp/project')
    state.startPolling()
    expect(notificationHandler).toBeDefined()
    notificationHandler!({
      method: 'turn/completed',
      params: {
        threadId: 'mini-thread',
        turn: { id: 'turn-1', status: 'completed' },
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledWith('mini-thread')
    expect(state.messages.value.map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:hi',
      'system:Worked for <1s',
      'assistant:Hi.',
    ])
  })

  it('surfaces selected thread load failures and still refreshes models', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities('gpt-5.5', 'gpt-5.4-mini'))
    gatewayMocks.getThreadDetail.mockRejectedValue(new Error('thread not found'))

    const state = useDesktopState()
    state.primeSelectedThread('missing-thread')
    await state.refreshAll({
      includeSelectedThreadMessages: true,
      awaitAncillaryRefreshes: true,
    })

    expect(state.selectedLiveOverlay.value?.errorText).toContain('thread not found')
    expect(state.availableModelIds.value).toEqual(['gpt-5.5', 'gpt-5.4-mini'])
    expect(state.selectedModelId.value).toBe('gpt-5.5')

    await state.ensureThreadMessagesLoaded('missing-thread', { silent: true })
    await state.loadMessages('missing-thread')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  it('loads history without repeatedly claiming a thread owned by another writer', async () => {
    installTestWindow()
    gatewayMocks.getThreadSummary.mockResolvedValue(thread('shared-thread', '/tmp/project', { historyMode: 'paginated' }))
    gatewayMocks.getThreadHistoryDetail.mockImplementation(async (_threadId: string, mode: 'paginated' | 'legacy') => {
      if (mode === 'paginated') {
        throw new Error('RPC thread/resume failed with HTTP 502: thread shared-thread already has an active writer')
      }
      return {
        ...paginatedDetail({
          historyMode: 'legacy',
          model: 'gpt-5.5',
          modelProvider: 'openai',
          messages: [{ id: 'user-1', role: 'user', text: 'existing history' }],
        }),
        resumed: false,
        materialized: false,
      }
    })

    const state = useDesktopState()
    state.primeSelectedThread('shared-thread')
    await state.loadMessages('shared-thread')

    expect(state.messages.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'user-1', text: 'existing history' }),
    ]))
    expect(state.selectedLiveOverlay.value?.errorText).toBeFalsy()

    await state.loadMessages('shared-thread', { force: true })
    expect(gatewayMocks.getThreadHistoryDetail.mock.calls.map(([, mode]) => mode)).toEqual([
      'paginated', 'legacy', 'legacy',
    ])
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  it('keeps a read failure visible when the active-writer fallback also fails', async () => {
    installTestWindow()
    gatewayMocks.getThreadSummary.mockResolvedValue(thread('shared-thread', '/tmp/project', { historyMode: 'paginated' }))
    gatewayMocks.getThreadHistoryDetail.mockImplementation(async (_threadId: string, mode: 'paginated' | 'legacy') => {
      throw new Error(mode === 'paginated' ? 'thread already has an active writer' : 'thread/read failed')
    })

    const state = useDesktopState()
    state.primeSelectedThread('shared-thread')

    await expect(state.loadMessages('shared-thread')).rejects.toThrow('thread/read failed')
    expect(state.selectedLiveOverlay.value?.errorText).toContain('thread/read failed')
    expect(gatewayMocks.getThreadHistoryDetail.mock.calls.map(([, mode]) => mode)).toEqual(['paginated', 'legacy'])
  })
})

describe('findAdjacentThreadId', () => {
  it('selects the next thread after the archived thread', () => {
    const threads = [
      thread('first-thread', '/tmp/project'),
      thread('selected-thread', '/tmp/project'),
      thread('next-thread', '/tmp/project'),
    ]

    expect(findAdjacentThreadId(threads, 'selected-thread')).toBe('next-thread')
  })

  it('falls back to the previous thread when the last thread is archived', () => {
    const threads = [
      thread('previous-thread', '/tmp/project'),
      thread('selected-thread', '/tmp/project'),
    ]

    expect(findAdjacentThreadId(threads, 'selected-thread')).toBe('previous-thread')
  })

  it('returns no fallback when there is no adjacent thread', () => {
    expect(findAdjacentThreadId([thread('selected-thread', '/tmp/project')], 'selected-thread')).toBe('')
  })
})

describe('permanent thread deletion', () => {
  it('invalidates a deleted-thread load and rejects late notifications and selections', async () => {
    installTestWindow()
    const pending = deferred<Record<string, unknown>>()
    let notify!: (notification: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation(handler => { notify = handler; return vi.fn() })
    gatewayMocks.getThreadHistoryDetail.mockReturnValueOnce(pending.promise)
    const state = useDesktopState()
    state.primeSelectedThread('deleted')
    state.startNotificationStream()
    const loading = state.loadMessages('deleted')
    await vi.waitFor(() => expect(gatewayMocks.getThreadHistoryDetail).toHaveBeenCalled())
    expect(await state.permanentlyDeleteThreadById('deleted')).toEqual({ deleted: true })
    pending.reject(new Error('thread not loaded'))
    await loading
    notify({ method: 'item/completed', params: { threadId: 'deleted', turnId: 'turn', item: { id: 'late', type: 'agentMessage', text: 'late' } } })
    expect(await state.selectThread('deleted')).toBe('not-found')
    expect(state.selectedThreadId.value).toBe('')
    expect(state.messages.value).toEqual([])
    expect(state.error.value).toBe('')
    state.stopPolling()
  })

  it('deduplicates deletion and leaves a newly selected conversation untouched', async () => {
    installTestWindow()
    const pending = deferred<void>()
    gatewayMocks.permanentlyDeleteThread.mockReturnValueOnce(pending.promise)
    const state = useDesktopState()
    state.primeSelectedThread('deleted')
    const first = state.permanentlyDeleteThreadById('deleted')
    expect(state.permanentlyDeleteThreadById('deleted')).toBe(first)
    state.primeSelectedThread('other')
    pending.resolve()
    await first
    expect(state.selectedThreadId.value).toBe('other')
    expect(state.isThreadDeleted('deleted')).toBe(true)
  })

  it('handles a deletion from another client without reopening the deleted thread', () => {
    installTestWindow()
    let notify!: (notification: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation(handler => { notify = handler; return vi.fn() })
    const state = useDesktopState()
    state.primeSelectedThread('deleted')
    state.startNotificationStream()
    notify({ method: 'codex-ui/thread-deleted', params: { threadId: 'deleted' } })
    state.primeSelectedThread('deleted')
    expect(state.selectedThreadId.value).toBe('')
    state.stopPolling()
  })

  it('returns each native failure to its own deletion dialog without retrying or archiving', async () => {
    installTestWindow()
    const pending = deferred<void>()
    gatewayMocks.permanentlyDeleteThread.mockReturnValueOnce(pending.promise)
    gatewayMocks.permanentlyDeleteThread.mockRejectedValueOnce(new Error('permission denied'))
    const state = useDesktopState()
    const locked = state.permanentlyDeleteThreadById('locked')
    const denied = state.permanentlyDeleteThreadById('denied')
    pending.reject(new Error('thread locked already has an active writer'))
    await expect(locked).resolves.toEqual({ deleted: false, detail: 'thread locked already has an active writer' })
    await expect(denied).resolves.toEqual({ deleted: false, detail: 'permission denied' })
    expect(state.isThreadDeleted('locked')).toBe(false)
    expect(state.isThreadDeleted('denied')).toBe(false)
    expect(gatewayMocks.permanentlyDeleteThread).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.archiveThread).not.toHaveBeenCalled()
    expect(state.error.value).toBe('')
  })
  it('deletes directly without archiving and clears selection after success', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockReset().mockResolvedValue({
      groups: [{
        projectName: 'Project',
        threads: [
          thread('first-thread', '/tmp/project'),
          thread('delete-me', '/tmp/project'),
          thread('next-thread', '/tmp/project'),
        ],
      }],
      nextCursor: null,
    })
    let resolveDelete!: () => void
    gatewayMocks.permanentlyDeleteThread.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveDelete = resolve
    }))
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.primeSelectedThread('first-thread')

    const deletion = state.permanentlyDeleteThreadById('delete-me')
    state.primeSelectedThread('delete-me')
    resolveDelete()
    const deleted = await deletion

    expect(deleted).toEqual({ deleted: true })
    expect(gatewayMocks.permanentlyDeleteThread).toHaveBeenCalledOnce()
    expect(gatewayMocks.permanentlyDeleteThread).toHaveBeenCalledWith('delete-me')
    expect(gatewayMocks.archiveThread).not.toHaveBeenCalled()
    expect(state.projectGroups.value.flatMap((group) => group.threads.map((row) => row.id))).toEqual([
      'first-thread',
      'next-thread',
    ])
    expect(state.selectedThreadId.value).toBe('')
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledOnce()
  })

  it('keeps the thread and current selection when permanent deletion fails', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockReset().mockResolvedValue({
      groups: [{
        projectName: 'Project',
        threads: [
          thread('keep-thread', '/tmp/project'),
          thread('delete-me', '/tmp/project'),
        ],
      }],
      nextCursor: null,
    })
    gatewayMocks.permanentlyDeleteThread.mockRejectedValueOnce(new Error('delete failed'))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.primeSelectedThread('delete-me')

    const deleted = await state.permanentlyDeleteThreadById('delete-me')

    expect(deleted).toEqual({ deleted: false, detail: 'delete failed' })
    expect(gatewayMocks.archiveThread).not.toHaveBeenCalled()
    expect(state.projectGroups.value.flatMap((group) => group.threads.map((row) => row.id))).toEqual([
      'keep-thread',
      'delete-me',
    ])
    expect(state.selectedThreadId.value).toBe('delete-me')
    expect(state.error.value).toBe('')
  })
})

describe('live user message reconciliation', () => {
  it('keeps steer after live replies, promotes it in place, and preserves repeated text', async () => {
    installTestWindow()
    let notify!: (notification: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation(handler => { notify = handler; return vi.fn() })
    nativeGatewayMocks.getNativeCapabilities.mockResolvedValue({ ...EMPTY_NATIVE_CAPABILITIES, steer: true })
    gatewayMocks.steerThreadTurn.mockResolvedValue('turn')
    const state = useDesktopState()
    state.primeSelectedThread('thread')
    state.startNotificationStream()
    notify({ method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn', status: 'inProgress', items: [] } } })
    const receive = (id: string, type: string, text: string) => notify({ method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: type === 'userMessage' ? { id, type, content: [{ type: 'text', text }] } : { id, type, text } } })
    receive('first', 'userMessage', '继续')
    receive('reply', 'agentMessage', 'old reply')
    await state.sendMessageToSelectedThread('继续')
    const pending = state.messages.value.find(message => message.messageType === 'userMessage.optimistic')!
    expect(state.messages.value.map(message => message.text)).toEqual(['继续', 'old reply', '继续'])
    receive('second', 'userMessage', '继续')
    receive('second', 'userMessage', '继续')
    const users = state.messages.value.filter(message => message.role === 'user')
    expect(users).toHaveLength(2)
    expect(users[1].renderKey).toContain(pending.id)
    expect(state.messages.value.map(message => message.text)).toEqual(['继续', 'old reply', '继续'])
    expect(window.setTimeout).toHaveBeenCalled()
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    state.stopPolling()
  })
})

describe('live output bounds', () => {
  it('keeps UTF-8 output within the configured byte ceiling', () => {
    const result = capUtf8Tail('你好世界hello', 10)
    expect(new TextEncoder().encode(result).byteLength).toBeLessThanOrEqual(10)
    expect(result.endsWith('hello')).toBe(true)
  })
})

describe('authoritative plan snapshot lifecycle', () => {
  function snapshot(overrides: Partial<ActivePlanSnapshot> = {}): ActivePlanSnapshot {
    return { threadId: 'plan-root', turnId: 'plan-turn', kind: 'checklist', messageId: 'plan-turn:plan',
      text: '- [~] Execute', steps: [{ step: 'Execute', status: 'inProgress' }], revision: 1,
      lifecycle: 'live', generation: 1, createdAtIso: '2026-09-27T00:00:01.000Z', updatedAtIso: '2026-09-27T00:00:02.000Z', ...overrides }
  }
  function setup() {
    installTestWindow()
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    let notify!: (notification: { method: string; params?: unknown; atIso?: string }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation(handler => { notify = handler; return vi.fn() })
    const state = useDesktopState()
    state.primeSelectedThread('plan-root')
    state.startNotificationStream()
    notify({ method: 'ready', params: { planSnapshotsVersion: 1, activePlans: [] } })
    return { state, notify, apply: (row: ActivePlanSnapshot) => notify({ method: 'codex-ui/plan-updated', params: { snapshot: row } }) }
  }

  it('keeps checklist and multiple proposal items independent and ignores duplicate raw delivery', () => {
    const { state, notify, apply } = setup()
    apply(snapshot())
    apply(snapshot({ kind: 'proposal', itemId: 'draft-a', messageId: 'draft-a', text: 'Draft A', steps: [] }))
    apply(snapshot({ kind: 'proposal', itemId: 'draft-b', messageId: 'draft-b', text: 'Draft B', steps: [] }))
    notify({ method: 'turn/plan/updated', params: { threadId: 'plan-root', turnId: 'plan-turn', plan: [{ step: 'raw stale', status: 'pending' }] } })
    notify({ method: 'item/plan/delta', params: { threadId: 'plan-root', turnId: 'plan-turn', itemId: 'draft-a', delta: ' duplicate' } })
    expect(state.messages.value.filter(row => row.plan)).toHaveLength(3)
    expect(state.messages.value.find(row => row.plan?.kind === 'checklist')?.plan?.steps[0]?.step).toBe('Execute')
    expect(state.messages.value.find(row => row.plan?.itemId === 'draft-a')?.text).toBe('Draft A')
    state.stopPolling()
  })

  it('keeps newer realtime steps over delayed ready snapshots and history without hiding a proposal', async () => {
    const { state, notify, apply } = setup()
    const detail = deferred<Record<string, unknown>>()
    const summaryHistory = deferred<Array<Record<string, unknown>>>()
    gatewayMocks.getPlanSummaryHistory.mockReturnValue(summaryHistory.promise)
    gatewayMocks.getThreadDetail.mockReturnValue(detail.promise)
    const loading = state.loadMessages('plan-root')
    apply(snapshot({ revision: 5, steps: [{ step: 'Current order', status: 'completed' }] }))
    notify({ method: 'ready', params: { planSnapshotsVersion: 1, activePlans: [snapshot({ revision: 2 })] } })
    detail.resolve({ model: '', modelProvider: '', inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { 'plan-turn': 0 },
      messages: [{ id: 'native-draft', role: 'assistant', text: 'Do these things', turnId: 'plan-turn', messageType: 'plan', plan: { kind: 'proposal', itemId: 'native-draft', steps: [] } }] })
    await loading
    summaryHistory.resolve([{ ...snapshot({ revision: 2, lifecycle: 'completed' }), id: 'plan-summary:plan-turn' }])
    for (let index = 0; index < 5; index += 1) await Promise.resolve()
    apply(snapshot({ revision: 6, steps: [{ step: 'Current order', status: 'completed' }] }))
    expect(state.messages.value.filter(row => row.plan)).toHaveLength(2)
    expect(state.messages.value.find(row => row.plan?.kind === 'checklist')?.plan).toMatchObject({ revision: 6, lifecycle: 'live', steps: [{ step: 'Current order', status: 'completed' }] })
    state.stopPolling()
  })

  it('shows incomplete terminal plans before history, rejects resurrection, and preserves separate proposal state', () => {
    const { state, notify, apply } = setup()
    notify({ method: 'turn/started', params: { threadId: 'plan-root', turn: { id: 'plan-turn', status: 'inProgress' } } })
    apply(snapshot())
    apply(snapshot({ kind: 'proposal', itemId: 'draft', messageId: 'draft', text: 'Live proposal', steps: [] }))
    apply(snapshot({ lifecycle: 'completed', revision: 4 }))
    expect(state.messages.value.find(row => row.plan?.kind === 'checklist')?.plan).toMatchObject({ lifecycle: 'incomplete', isStreaming: false })
    expect(state.messages.value.find(row => row.plan?.kind === 'proposal')?.plan?.lifecycle).toBe('live')
    apply(snapshot({ revision: 3 }))
    apply(snapshot({ revision: 8 }))
    notify({ method: 'ready', params: { planSnapshotsVersion: 1, activePlans: [snapshot({ revision: 2 })] } })
    expect(state.messages.value.find(row => row.plan?.kind === 'checklist')?.plan?.lifecycle).toBe('incomplete')
    expect(state.messages.value.filter(row => row.plan?.kind === 'checklist')).toHaveLength(1)
    state.stopPolling()
  })

  it('keeps unloaded terminal ready snapshots out of the tail until their history turn is loaded', async () => {
    const { state, notify } = setup()
    gatewayMocks.getThreadDetail.mockResolvedValue({ model: '', modelProvider: '', inProgress: false, activeTurnId: '', hasMoreOlder: true,
      turnIndexByTurnId: { 'newer-turn': 1 }, messages: [{ id: 'newer-message', role: 'user', text: 'Newer question', turnId: 'newer-turn' }] })
    await state.loadMessages('plan-root')
    notify({ method: 'ready', params: { planSnapshotsVersion: 1, activePlans: [snapshot({ lifecycle: 'completed', revision: 8 })] } })
    expect(state.messages.value.filter(row => row.plan)).toHaveLength(0)
    gatewayMocks.getThreadDetail.mockResolvedValue({ model: '', modelProvider: '', inProgress: false, activeTurnId: '', hasMoreOlder: false,
      turnIndexByTurnId: { 'plan-turn': 0, 'newer-turn': 1 }, messages: [
        { id: 'old-user', role: 'user', text: 'Old question', turnId: 'plan-turn', timestampIso: '2026-09-27T00:00:00.000Z' },
        { id: 'newer-message', role: 'user', text: 'Newer question', turnId: 'newer-turn' },
      ] })
    await state.loadMessages('plan-root', { force: true })
    expect(state.messages.value.map(row => row.id)).toEqual(['old-user', 'plan-summary:plan-turn', 'newer-message'])
    expect(state.messages.value[1]?.plan?.lifecycle).toBe('incomplete')
    state.stopPolling()
  })

  it('shows restored unconfirmed progress without claiming the turn is running or complete', () => {
    const { state, notify } = setup()
    notify({ method: 'ready', params: { planSnapshotsVersion: 1, activePlans: [snapshot({ lifecycle: 'unconfirmed', revision: 3 })] } })
    expect(state.messages.value[0]?.plan).toMatchObject({ lifecycle: 'unconfirmed', isStreaming: false })
    expect(state.selectedLiveOverlay.value).toBeNull()
    notify({ method: 'turn/completed', params: { threadId: 'plan-root', turn: { id: 'plan-turn', status: 'completed' } } })
    expect(state.messages.value.find(row => row.plan)?.plan?.lifecycle).toBe('unconfirmed')
    state.stopPolling()
  })

  it('replaces raw fallback plans replayed before protocol negotiation with the authoritative identity', () => {
    installTestWindow()
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    let notify!: (notification: { method: string; params?: unknown; atIso?: string }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation(handler => { notify = handler; return vi.fn() })
    const state = useDesktopState()
    state.primeSelectedThread('plan-root')
    state.startNotificationStream()
    notify({ method: 'turn/plan/updated', params: { threadId: 'plan-root', turnId: 'plan-turn', plan: [{ step: 'fallback', status: 'completed' }] } })
    notify({ method: 'item/plan/delta', params: { threadId: 'plan-root', turnId: 'plan-turn', itemId: 'draft', delta: 'old fragment' } })
    expect(state.messages.value.filter(row => row.plan)).toHaveLength(2)
    notify({ method: 'turn/completed', params: { threadId: 'plan-root', turn: { id: 'plan-turn', status: 'completed' } } })
    notify({ method: 'ready', params: { planSnapshotsVersion: 1, activePlans: [snapshot({ revision: 7 }), snapshot({ kind: 'proposal', itemId: 'draft', messageId: 'draft', text: 'Full confirmed draft', steps: [], revision: 9 })] } })
    expect(state.messages.value.filter(row => row.plan)).toHaveLength(2)
    expect(state.messages.value.find(row => row.plan?.kind === 'checklist')?.plan?.revision).toBe(7)
    expect(state.messages.value.find(row => row.plan?.itemId === 'draft')?.text).toBe('Full confirmed draft')
    state.stopPolling()
  })

  it('shows a sanitized persistence warning on failure and clears it after saved acknowledgement', () => {
    const { state, notify } = setup()
    notify({ method: 'codex-ui/plan-persistence-warning', params: { active: true, message: '/private/path must not leak' } })
    expect(state.planPersistenceWarning.value).toBe('计划进度暂时无法保存；请保持页面打开，稍后重试。')
    notify({ method: 'codex-ui/plan-persistence-warning', params: { active: false } })
    expect(state.planPersistenceWarning.value).toBe('')
    notify({ method: 'ready', params: { planSnapshotsVersion: 1, planPersistenceWarning: true, activePlans: [] } })
    expect(state.planPersistenceWarning.value).not.toBe('')
    state.stopPolling()
  })

  it('keeps child plans out of the parent timeline and sidebar and rejects deleted-thread updates', async () => {
    const { state, apply } = setup()
    apply(snapshot({ threadId: 'plan-child', text: 'Child only' }))
    expect(state.messages.value).toEqual([])
    expect(state.projectGroups.value).toEqual([])
    state.primeSelectedThread('plan-child')
    expect(state.messages.value[0]?.text).toBe('Child only')
    await state.permanentlyDeleteThreadById('plan-child')
    apply(snapshot({ threadId: 'plan-child', revision: 3 }))
    expect(state.messages.value).toEqual([])
    expect(state.projectGroups.value).toEqual([])
    state.stopPolling()
  })
})

describe('notification recovery', () => {
  it('keeps live deltas for a background thread when switching back', async () => {
    vi.useFakeTimers()
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue(modelCapabilities())
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-a',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-b')
    state.startPolling()
    notificationHandler!({
      method: 'item/agentMessage/delta',
      params: { threadId: 'thread-a', itemId: 'agent-a', delta: 'background text' },
    })
    await vi.advanceTimersByTimeAsync(180)

    state.primeSelectedThread('thread-a')
    expect(state.messages.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'agent-a', text: 'background text' }),
    ]))
  })

  it('batches agent message deltas before updating reactive message state', async () => {
    vi.useFakeTimers()
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({ method: 'item/agentMessage/delta', params: { threadId: 'thread-a', itemId: 'agent-a', delta: 'hello ' } })
    notificationHandler!({ method: 'item/agentMessage/delta', params: { threadId: 'thread-a', itemId: 'agent-a', delta: 'world' } })

    expect(state.messages.value).toEqual([])
    await vi.advanceTimersByTimeAsync(179)
    expect(state.messages.value).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(state.messages.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'agent-a', text: 'hello world' }),
    ]))
  })

  it('batches reasoning and command output deltas in the same flush window', async () => {
    vi.useFakeTimers()
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({ method: 'turn/started', params: { threadId: 'thread-a', turn: { id: 'turn-a' } } })
    notificationHandler!({ method: 'item/started', params: { threadId: 'thread-a', turnId: 'turn-a', item: { id: 'reason-a', type: 'reasoning' } } })
    notificationHandler!({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-a', itemId: 'reason-a', delta: 'deep ' } })
    notificationHandler!({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-a', itemId: 'reason-a', delta: 'thought' } })
    notificationHandler!({
      method: 'item/started',
      params: { threadId: 'thread-a', turnId: 'turn-a', item: { id: 'command-a', type: 'commandExecution', command: 'printf test' } },
    })
    notificationHandler!({ method: 'item/commandExecution/outputDelta', params: { threadId: 'thread-a', itemId: 'command-a', delta: 'one ' } })
    notificationHandler!({ method: 'item/commandExecution/outputDelta', params: { threadId: 'thread-a', itemId: 'command-a', delta: 'two' } })

    expect(state.selectedLiveOverlay.value?.reasoningText).toBe('')
    expect(state.messages.value.find((message) => message.id === 'command-a')?.commandExecution?.aggregatedOutput).toBe('')
    await vi.advanceTimersByTimeAsync(180)
    expect(state.selectedLiveOverlay.value?.reasoningText).toBe('deep thought')
    expect(state.messages.value.find((message) => message.id === 'command-a')?.commandExecution?.aggregatedOutput).toBe('one two')
  })

  it('stores six-agent progress notifications, connection state, and lazy results', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getAgentResult.mockResolvedValue({ threadId: 'child-1', text: 'child result', truncated: false })

    const agents = Array.from({ length: 6 }, (_, index) => ({
      threadId: `child-${index + 1}`,
      parentThreadId: index === 5 ? 'child-1' : 'thread-a',
      path: `/root/child-${index + 1}`,
      nickname: index === 0 ? 'Darwin' : '',
      depth: index === 5 ? 2 : 1,
      taskSummary: `task ${index + 1}`,
      model: 'gpt-5.6-sol',
      reasoningEffort: 'ultra',
      status: index === 0 ? 'completed' : 'running',
      startedAtMs: 1_000 + index,
      lastActivityAtMs: 2_000 + index,
      completedAtMs: index === 0 ? 3_000 : null,
      currentActivity: index === 0 ? '' : 'working',
      resultAvailable: index === 0,
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({ method: 'connection/status', params: { status: 'connected' } })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: {
        threadId: 'thread-a',
        progress: {
          rootThreadId: 'thread-a',
          turnId: 'turn-a',
          status: 'running',
          phase: 'waitingForAgents',
          startedAtMs: 1_000,
          lastActivityAtMs: 2_000,
          mainLastActivityAtMs: 1_800,
          updatedAtMs: 2_000,
          agents,
          events: [],
        },
      },
    })

    expect(state.selectedLiveOverlay.value).toMatchObject({
      connectionState: 'connected',
      turnProgress: {
        phase: 'waitingForAgents',
        agents: expect.arrayContaining([
          expect.objectContaining({ threadId: 'child-6', parentThreadId: 'child-1', depth: 2 }),
        ]),
      },
    })

    await state.loadAgentResult('child-1')
    expect(state.selectedLiveOverlay.value?.turnProgress?.agents[0]).toMatchObject({
      resultText: 'child result',
      resultLoading: false,
    })

    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'inProgress' } },
    })
    expect(state.selectedLiveOverlay.value?.turnProgress).toBeNull()
  })

  it('lets a later overlapping completion correct an interrupted root without rewriting its child', () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()

    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: {
        threadId: 'thread-a',
        progress: {
          ...progressSnapshot({ turnId: 'turn-b', status: 'interrupted', updatedAtMs: 5_000, childStatus: 'interrupted' }),
          mainLastActivityAtMs: 2_000,
        },
      },
    })
    notificationHandler!({
      method: 'turn/completed',
      atIso: new Date(4_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'completed', completedAt: new Date(4_000).toISOString() } },
    })

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
      turnId: 'turn-a',
      status: 'completed',
      phase: 'completed',
      agents: [{ threadId: 'child-a', status: 'interrupted' }],
    })

    notificationHandler!({
      method: 'turn/started',
      atIso: new Date(6_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'turn/started',
      atIso: new Date(7_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'inProgress' } },
    })

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
      turnId: 'turn-a',
      status: 'completed',
      phase: 'completed',
    })
  })

  it('does not let an older overlapping completion stop the active turn', () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()

    notificationHandler!({ method: 'turn/started', params: { threadId: 'thread-a', turn: { id: 'turn-a' } }, atIso: new Date(1_000).toISOString() })
    notificationHandler!({ method: 'turn/started', params: { threadId: 'thread-a', turn: { id: 'turn-b' } }, atIso: new Date(2_000).toISOString() })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-b', status: 'running', updatedAtMs: 2_500, childStatus: 'running' }) },
    })
    notificationHandler!({
      method: 'turn/completed',
      atIso: new Date(3_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'completed', completedAt: new Date(3_000).toISOString() } },
    })

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running', phase: 'reasoning' })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking activity')

    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: '', status: 'interrupted', updatedAtMs: 3_500, childStatus: 'interrupted' }) },
    })
    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running', phase: 'preparing' })
  })

  it('does not let a delayed interrupted snapshot downgrade a completed turn', () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()

    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-b', status: 'running', updatedAtMs: 3_000 }) },
    })
    notificationHandler!({
      method: 'turn/completed',
      atIso: new Date(4_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'completed', completedAt: new Date(4_000).toISOString() } },
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-b', status: 'interrupted', updatedAtMs: 5_000, childStatus: 'interrupted' }) },
    })

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
      turnId: 'turn-b',
      status: 'completed',
      phase: 'completed',
      agents: [{ threadId: 'child-a', status: 'completed' }],
    })
  })

  it('restores a ready plan before pending history and hands it off without duplication', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-plan', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    const pendingDetail = deferred<{
      messages: Array<{
        id: string
        role: 'assistant'
        text: string
        messageType: 'plan'
        turnId: string
        plan: { kind?: 'checklist' | 'proposal'; explanation: string; steps: Array<{ step: string; status: 'completed' | 'inProgress' }> }
      }>
      inProgress: boolean
      activeTurnId: string
      turnIndexByTurnId: Record<string, number>
      hasMoreOlder: boolean
    }>()
    gatewayMocks.getThreadDetail.mockReturnValue(pendingDetail.promise)

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('thread-plan')
    const historyLoad = state.loadMessages('thread-plan')
    state.startNotificationStream()
    notificationHandler!({
      method: 'ready',
      params: {
        replayAvailable: false,
        streamChanged: false,
        activePlans: [{
          threadId: 'thread-plan',
          turnId: 'turn-plan',
          messageId: 'turn-plan:plan',
          text: 'Recover now\n- [x] Inspect\n- [~] Ship',
          explanation: 'Recover now',
          steps: [
            { step: 'Inspect', status: 'completed' },
            { step: 'Ship', status: 'inProgress' },
          ],
          revision: 3,
          updatedAtIso: '2026-08-20T00:00:00.000Z',
          generation: 9,
          lifecycle: 'live',
        }],
      },
    })
    notificationHandler!({
      method: 'ready',
      params: {
        replayAvailable: false,
        streamChanged: false,
        activePlans: [{
          threadId: 'thread-plan',
          turnId: 'turn-plan',
          messageId: 'turn-plan:plan',
          text: 'Recover now\n- [x] Inspect\n- [~] Ship',
          explanation: 'Recover now',
          steps: [
            { step: 'Inspect', status: 'completed' },
            { step: 'Ship', status: 'inProgress' },
          ],
          revision: 3,
          updatedAtIso: '2026-08-20T00:00:00.000Z',
          generation: 9,
          lifecycle: 'live',
        }],
      },
    })

    expect(state.messages.value).toHaveLength(1)
    expect(state.messages.value[0]).toMatchObject({
      id: 'turn-plan:plan',
      turnId: 'turn-plan',
      messageType: 'plan.live',
      plan: { lifecycle: 'live', revision: 3, isStreaming: true },
    })
    expect(gatewayMocks.getThreadRuntimeStates).not.toHaveBeenCalled()

    pendingDetail.resolve({
      messages: [{
        id: 'persisted-plan',
        role: 'assistant',
        text: 'Recover now\n- [x] Inspect\n- [x] Ship',
        messageType: 'plan',
        turnId: 'turn-plan',
        plan: {
          kind: 'checklist',
          explanation: 'Recover now',
          steps: [
            { step: 'Inspect', status: 'completed' },
            { step: 'Ship', status: 'completed' },
          ],
        },
      }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-plan': 0 },
      hasMoreOlder: false,
    })
    await historyLoad

    expect(state.messages.value).toHaveLength(1)
    expect(state.messages.value[0]).toMatchObject({
      id: 'persisted-plan',
      turnId: 'turn-plan',
      messageType: 'plan',
    })
    state.startRuntimePolling()
    state.stopPolling()
  })

  it('moves a failed live plan into its own turn and keeps it there when a newer turn starts', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: '',
      modelProvider: '',
      messages: [
        {
          id: 'user-failed',
          role: 'user',
          text: 'publish',
          turnId: 'turn-failed',
          turnIndex: 0,
          timestampIso: '2026-08-20T00:00:00.000Z',
        },
        {
          id: 'answer-failed',
          role: 'assistant',
          text: 'registry rejected',
          turnId: 'turn-failed',
          turnIndex: 0,
          timestampIso: '2026-08-20T00:00:03.000Z',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-failed': 0 },
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-failed-plan')
    await state.loadMessages('thread-failed-plan')
    state.startPolling()
    notificationHandler!({
      method: 'turn/started',
      atIso: '2026-08-20T00:00:00.000Z',
      params: { threadId: 'thread-failed-plan', turn: { id: 'turn-failed', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'turn/plan/updated',
      atIso: '2026-08-20T00:00:01.000Z',
      params: {
        threadId: 'thread-failed-plan',
        turnId: 'turn-failed',
        explanation: 'Try release',
        plan: [{ step: 'Publish', status: 'inProgress' }],
      },
    })
    notificationHandler!({
      method: 'turn/completed',
      atIso: '2026-08-20T00:00:02.000Z',
      params: {
        threadId: 'thread-failed-plan',
        turn: { id: 'turn-failed', status: 'failed', error: { message: 'registry rejected' } },
      },
    })

    const failedPlan = state.messages.value.find((message) => message.messageType === 'plan.summary')
    expect(failedPlan).toMatchObject({
      turnId: 'turn-failed',
      turnIndex: 0,
      messageType: 'plan.summary',
      plan: { lifecycle: 'failed', isStreaming: false },
    })
    expect(state.messages.value.map((message) => message.id)).toEqual([
      'user-failed',
      'plan-summary:turn-failed',
      'turn-summary:turn-failed',
      'answer-failed',
    ])

    notificationHandler!({
      method: 'turn/started',
      atIso: '2026-08-20T00:00:03.000Z',
      params: { threadId: 'thread-failed-plan', turn: { id: 'turn-next', status: 'inProgress' } },
    })
    expect(state.messages.value.filter((message) => message.messageType === 'plan.live')).toHaveLength(0)
    expect(state.messages.value.find((message) => message.messageType === 'plan.summary')?.plan?.lifecycle).toBe('failed')
    state.stopPolling()
  })

  it('keeps an incomplete plan card after a completed turn when the follow-up history omits update_plan items', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: '',
      modelProvider: '',
      messages: [
        {
          id: 'user-plan',
          role: 'user',
          text: 'observe',
          turnId: 'turn-plan',
          turnIndex: 0,
          timestampIso: '2026-08-24T00:00:00.000Z',
        },
        {
          id: 'answer-plan',
          role: 'assistant',
          text: 'done',
          turnId: 'turn-plan',
          turnIndex: 0,
          timestampIso: '2026-08-24T00:00:03.000Z',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-plan': 0 },
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-completed-plan')
    await state.loadMessages('thread-completed-plan')
    state.startPolling()
    notificationHandler!({
      method: 'turn/started',
      atIso: '2026-08-24T00:00:00.000Z',
      params: { threadId: 'thread-completed-plan', turn: { id: 'turn-plan', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'turn/plan/updated',
      atIso: '2026-08-24T00:00:01.000Z',
      params: {
        threadId: 'thread-completed-plan',
        turnId: 'turn-plan',
        explanation: 'Observe completion',
        plan: [
          { step: 'Create card', status: 'completed' },
          { step: 'Keep summary', status: 'inProgress' },
        ],
      },
    })
    notificationHandler!({
      method: 'turn/completed',
      atIso: '2026-08-24T00:00:02.000Z',
      params: {
        threadId: 'thread-completed-plan',
        turn: { id: 'turn-plan', status: 'completed' },
      },
    })

    expect(state.messages.value.find((message) => message.messageType === 'plan.summary')).toEqual(
      expect.objectContaining({
        turnId: 'turn-plan',
        turnIndex: 0,
        messageType: 'plan.summary',
        plan: expect.objectContaining({ lifecycle: 'incomplete', isStreaming: false }),
      }),
    )
    expect(state.messages.value.map((message) => message.id)).toEqual([
      'user-plan',
      'plan-summary:turn-plan',
      'turn-summary:turn-plan',
      'answer-plan',
    ])

    await state.loadMessages('thread-completed-plan', { force: true })

    expect(state.messages.value.find((message) => message.messageType === 'plan.summary')).toEqual(
      expect.objectContaining({
        turnId: 'turn-plan',
        messageType: 'plan.summary',
        plan: expect.objectContaining({ lifecycle: 'incomplete', isStreaming: false }),
      }),
    )
    expect(state.messages.value.filter((message) => message.messageType === 'plan.live')).toHaveLength(0)
    state.stopPolling()
  })

  it('never accumulates terminal plans in the live tail and keeps only the current live turn', () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])

    const state = useDesktopState()
    state.primeSelectedThread('thread-many-plans')
    state.startPolling()
    for (let index = 0; index < 65; index += 1) {
      const turnId = `turn-${index}`
      notificationHandler!({
        method: 'turn/started',
        atIso: `2026-08-24T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
        params: { threadId: 'thread-many-plans', turn: { id: turnId, status: 'inProgress' } },
      })
      notificationHandler!({
        method: 'turn/plan/updated',
        atIso: `2026-08-24T00:01:${String(index % 60).padStart(2, '0')}.000Z`,
        params: {
          threadId: 'thread-many-plans',
          turnId,
          plan: [{ step: `Plan ${index}`, status: 'completed' }],
        },
      })
      notificationHandler!({
        method: 'turn/completed',
        atIso: `2026-08-24T00:02:${String(index % 60).padStart(2, '0')}.000Z`,
        params: { threadId: 'thread-many-plans', turn: { id: turnId, status: 'completed' } },
      })
    }

    expect(state.messages.value.filter((message) => message.messageType === 'plan.live')).toHaveLength(0)
    notificationHandler!({
      method: 'turn/started',
      atIso: '2026-08-24T00:03:00.000Z',
      params: { threadId: 'thread-many-plans', turn: { id: 'turn-current', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'turn/plan/updated',
      atIso: '2026-08-24T00:03:01.000Z',
      params: {
        threadId: 'thread-many-plans',
        turnId: 'turn-current',
        plan: [{ step: 'Current plan', status: 'inProgress' }],
      },
    })
    const livePlans = state.messages.value.filter((message) => message.messageType === 'plan.live')
    expect(livePlans).toHaveLength(1)
    expect(livePlans[0]?.turnId).toBe('turn-current')
    state.stopPolling()
  })

  it('restores terminal summaries after refresh and inserts each one only in its loaded turn', async () => {
    installTestWindow()
    gatewayMocks.getPlanSummaryHistory.mockResolvedValue([
      {
        id: 'plan-summary:turn-a',
        threadId: 'thread-restored-plans',
        turnId: 'turn-a',
        messageId: 'turn-a:plan',
        text: '- [x] First',
        steps: [{ step: 'First', status: 'completed' }],
        revision: 3,
        lifecycle: 'completed',
        createdAtIso: '2026-08-24T00:00:01.000Z',
        updatedAtIso: '2026-08-24T00:00:02.000Z',
      },
      {
        id: 'plan-summary:turn-unloaded',
        threadId: 'thread-restored-plans',
        turnId: 'turn-unloaded',
        messageId: 'turn-unloaded:plan',
        text: '- [x] Hidden',
        steps: [{ step: 'Hidden', status: 'completed' }],
        revision: 2,
        lifecycle: 'completed',
        createdAtIso: '2026-08-23T00:00:01.000Z',
        updatedAtIso: '2026-08-23T00:00:02.000Z',
      },
    ])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: '',
      modelProvider: '',
      messages: [
        {
          id: 'user-a',
          role: 'user',
          text: 'first',
          turnId: 'turn-a',
          turnIndex: 8,
          timestampIso: '2026-08-24T00:00:00.000Z',
        },
        {
          id: 'answer-a',
          role: 'assistant',
          text: 'done',
          turnId: 'turn-a',
          turnIndex: 8,
          timestampIso: '2026-08-24T00:00:03.000Z',
        },
        {
          id: 'user-b',
          role: 'user',
          text: 'second',
          turnId: 'turn-b',
          turnIndex: 9,
          timestampIso: '2026-08-24T00:01:00.000Z',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-a': 8, 'turn-b': 9 },
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-restored-plans')
    await state.loadMessages('thread-restored-plans')

    await vi.waitFor(() => {
      expect(gatewayMocks.getPlanSummaryHistory).toHaveBeenCalledTimes(1)
      expect(state.messages.value.map((message) => message.id)).toEqual([
        'user-a',
        'plan-summary:turn-a',
        'answer-a',
        'user-b',
      ])
    })
    expect(state.messages.value.filter((message) => message.messageType === 'plan.summary')).toHaveLength(1)
  })

  it('skips duplicate initial-ready history and forces the selected thread when replay is unavailable', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue(modelCapabilities())
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-a',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: true })
    const callsBeforeInitialReady = gatewayMocks.getThreadDetail.mock.calls.length
    const pendingRequestsBeforeInitialReady = gatewayMocks.getPendingServerRequests.mock.calls.length
    state.startPolling()
    notificationHandler!({
      method: 'ready',
      params: { replayAvailable: true, streamChanged: false },
    })
    await vi.waitFor(() => {
      expect(gatewayMocks.getPendingServerRequests.mock.calls.length).toBeGreaterThan(pendingRequestsBeforeInitialReady)
    })
    expect(gatewayMocks.getThreadDetail.mock.calls.length).toBe(callsBeforeInitialReady)
    const callsBeforeReconnect = gatewayMocks.getThreadDetail.mock.calls.length
    notificationHandler!({
      method: 'ready',
      params: { replayAvailable: false, streamChanged: true },
    })
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadDetail.mock.calls.length).toBeGreaterThan(callsBeforeReconnect)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledWith('thread-a')
    })
  })

  it('reuses a selected thread history request that is pending when initial readiness arrives', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-pending', '/tmp/project')] }],
      nextCursor: null,
    })
    const pendingDetail = deferred<{
      messages: []
      inProgress: boolean
      activeTurnId: string
      turnIndexByTurnId: Record<string, number>
      hasMoreOlder: boolean
    }>()
    gatewayMocks.getThreadDetail.mockReturnValue(pendingDetail.promise)

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('thread-pending')
    const initialLoad = state.loadMessages('thread-pending')
    state.startPolling()
    const pendingRequestsBeforeReady = gatewayMocks.getPendingServerRequests.mock.calls.length
    notificationHandler!({ method: 'ready', params: { replayAvailable: true, streamChanged: false } })

    await vi.waitFor(() => {
      expect(gatewayMocks.getPendingServerRequests.mock.calls.length).toBeGreaterThan(pendingRequestsBeforeReady)
    })
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)

    pendingDetail.resolve({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    await initialLoad
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))

    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
  })

  it('does not hydrate unseen background running threads on initial notification readiness', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{
        projectName: 'Project',
        threads: [
          thread('selected-thread', '/tmp/project'),
          thread('background-running', '/tmp/project', { inProgress: true }),
        ],
      }],
      nextCursor: null,
    })

    const state = useDesktopState()
    state.primeSelectedThread('selected-thread')
    await state.refreshAll({ includeSelectedThreadMessages: true })
    const selectedCalls = gatewayMocks.getThreadDetail.mock.calls.filter((call) => call[0] === 'selected-thread').length
    const pendingRequestsBeforeReady = gatewayMocks.getPendingServerRequests.mock.calls.length
    state.startPolling()
    notificationHandler!({ method: 'ready', params: { replayAvailable: true, streamChanged: false } })
    await vi.waitFor(() => {
      expect(gatewayMocks.getPendingServerRequests.mock.calls.length).toBeGreaterThan(pendingRequestsBeforeReady)
    })

    expect(gatewayMocks.getThreadDetail.mock.calls.filter((call) => call[0] === 'selected-thread')).toHaveLength(selectedCalls)
    expect(gatewayMocks.getThreadDetail.mock.calls.some((call) => call[0] === 'background-running')).toBe(false)
  })
})

describe('per-thread Fast preference', () => {
  async function setupFastState() {
    installTestWindow()
    nativeGatewayMocks.getNativeCapabilities.mockResolvedValue({ ...EMPTY_NATIVE_CAPABILITIES, threadSettings: true })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [{ projectName: 'Project', threads: [thread('fast-a', '/tmp/project'), thread('fast-b', '/tmp/project')] }], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getThreadDetail.mockResolvedValue({ model: 'gpt-6-astra', modelProvider: 'myproxy', messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelCapabilities({ id: 'gpt-6-astra', supportsFastMode: true, supportedReasoningEfforts: ['low', 'high', 'ultra'], defaultReasoningEffort: 'low' }).map(model => ({ ...model, fastServiceTier: 'priority' })))
    // A legacy global Fast setting must not leak into either chat or a new draft.
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({ model: 'gpt-6-astra', providerId: 'myproxy', reasoningEffort: 'low', speedMode: 'fast' })
    const saved: Record<string, { model: string; reasoningEffort: 'low'; speedMode?: 'standard' | 'fast' }> = {
      'fast-a': { model: 'gpt-6-astra', reasoningEffort: 'low' }, 'fast-b': { model: 'gpt-6-astra', reasoningEffort: 'low' },
    }
    gatewayMocks.getThreadModelPreferences.mockImplementation(async () => structuredClone(saved))
    gatewayMocks.persistThreadSpeedMode.mockImplementation(async (id, preference) => { saved[id] = { ...saved[id], ...preference }; return saved[id] })
    const state = useDesktopState()
    state.primeSelectedThread('fast-a')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    return { state, saved }
  }

  it('keeps A fast and B standard across switching and a fresh browser', async () => {
    const { state, saved } = await setupFastState()
    expect(state.selectedSpeedMode.value).toBe('standard')
    await state.updateSelectedSpeedMode('fast')
    expect(gatewayMocks.persistThreadSpeedMode).toHaveBeenCalledExactlyOnceWith('fast-a', { model: 'gpt-6-astra', reasoningEffort: 'low', speedMode: 'fast' })
    await state.selectThread('fast-b')
    expect(state.selectedSpeedMode.value).toBe('standard')
    await state.selectThread('fast-a')
    expect(state.selectedSpeedMode.value).toBe('fast')
    installTestWindow()
    const fresh = useDesktopState()
    fresh.primeSelectedThread('fast-a')
    await fresh.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(fresh.selectedSpeedMode.value).toBe('fast')
    await fresh.selectThread('fast-b')
    expect(fresh.selectedSpeedMode.value).toBe('standard')
    await fresh.updateSelectedSpeedMode('fast')
    await fresh.selectThread('fast-a')
    await fresh.updateSelectedSpeedMode('standard')
    expect(saved['fast-b'].speedMode).toBe('fast')
    expect(saved['fast-a'].speedMode).toBe('standard')
    expect(gatewayMocks.setCodexSpeedMode).not.toHaveBeenCalled()
  })

  it('allows B to save while A is pending and isolates A failure from B', async () => {
    const { state } = await setupFastState()
    let rejectWrite!: (error: Error) => void
    gatewayMocks.persistThreadSpeedMode.mockImplementationOnce(() => new Promise((_r, reject) => { rejectWrite = reject }))
    const saving = state.updateSelectedSpeedMode('fast')
    await state.updateSelectedSpeedMode('fast')
    expect(gatewayMocks.persistThreadSpeedMode).toHaveBeenCalledTimes(1)
    await state.selectThread('fast-b')
    expect(state.isUpdatingSpeedMode.value).toBe(false)
    await state.updateSelectedSpeedMode('fast')
    rejectWrite(new Error('speed save failed')); await saving
    expect(state.selectedSpeedMode.value).toBe('fast')
    await state.selectThread('fast-a')
    expect(state.selectedSpeedMode.value).toBe('standard')
    expect(state.isUpdatingSpeedMode.value).toBe(false)
    expect(state.error.value).toContain('speed save failed')
  })

  it('does not let model-only writes carry a stale speed or erase the current speed', async () => {
    const { state } = await setupFastState()
    await state.updateSelectedSpeedMode('fast')
    await state.updateSelectedModelIdForThread('fast-a', 'gpt-6-astra')
    expect(gatewayMocks.persistThreadModelPreference.mock.calls.at(-1)?.[1]).not.toHaveProperty('speedMode')
    expect(state.selectedSpeedMode.value).toBe('fast')
  })

  it('keeps startup preference reads from overwriting a manual speed change', async () => {
    const { saved } = await setupFastState()
    let finish!: (v: typeof saved) => void
    gatewayMocks.getThreadModelPreferences.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const fresh = useDesktopState()
    fresh.primeSelectedThread('fast-a')
    fresh.availableModelCapabilities.value = { 'gpt-6-astra': { ...modelCapabilities({ id: 'gpt-6-astra', supportsFastMode: true })[0]!, fastServiceTier: 'priority' } }
    const loading = fresh.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    await fresh.updateSelectedSpeedMode('fast')
    finish({ 'fast-a': { model: 'gpt-6-astra', reasoningEffort: 'low', speedMode: 'standard' } }); await loading
    expect(fresh.selectedSpeedMode.value).toBe('fast')
  })

  it('uses a draft choice for its first turn and resets the next new chat to standard', async () => {
    const { state } = await setupFastState()
    state.primeSelectedThread('')
    expect(state.selectedSpeedMode.value).toBe('standard')
    await state.updateSelectedSpeedMode('fast')
    expect(gatewayMocks.persistThreadSpeedMode).not.toHaveBeenCalled()
    gatewayMocks.startThreadWithTurn.mockResolvedValue({ threadId: 'fast-new', turnId: 'turn-new', model: 'gpt-6-astra', modelProvider: 'myproxy' })
    await state.sendMessageToNewThread('new Fast chat', '/tmp/project')
    expect(gatewayMocks.startThreadWithTurn.mock.calls.at(-1)?.[8]).toBe('priority')
    expect(state.selectedSpeedMode.value).toBe('fast')
    state.primeSelectedThread('')
    expect(state.selectedSpeedMode.value).toBe('standard')
    state.primeSelectedThread('fast-new')
    expect(state.selectedSpeedMode.value).toBe('fast')
  })
})

describe('native steering integration', () => {
  async function runningThread() {
    installTestWindow()
    let notify!: (notification: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementation(handler => { notify = handler; return vi.fn() })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [{ projectName: 'Project', threads: [thread('native-thread', '/tmp/project', { inProgress: true })] }], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({ model: '', modelProvider: '', messages: [], inProgress: true, activeTurnId: 'native-turn', hasMoreOlder: false, turnIndexByTurnId: {} })
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{ threadId: 'native-thread', turnId: 'native-turn', state: 'running', isRunning: true, source: 'local', startedAtIso: new Date().toISOString(), completedAtIso: null, owner: null }])
    const state = useDesktopState()
    state.primeSelectedThread('native-thread')
    await state.loadThreads()
    state.startPolling()
    notify({ method: 'turn/started', params: { threadId: 'native-thread', turn: { id: 'native-turn', status: 'inProgress' } } })
    return state
  }

  it('uses turn/steer without resuming or starting a replacement turn', async () => {
    nativeGatewayMocks.getNativeCapabilities.mockResolvedValue({ ...EMPTY_NATIVE_CAPABILITIES, steer: true })
    gatewayMocks.steerThreadTurn.mockResolvedValue('native-turn')
    const state = await runningThread()
    gatewayMocks.resumeThread.mockClear()
    await state.sendMessageToSelectedThread('native insertion')
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith('native-thread', 'native-turn', 'native insertion', [], [], [])
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(state.selectedNativeActiveTurnId.value).toBe('native-turn')
    expect(state.selectedThread.value?.inProgress).toBe(true)
    state.stopPolling()
  })

  it('keeps the current run alive when an insertion is rejected and never replays it', async () => {
    nativeGatewayMocks.getNativeCapabilities.mockResolvedValue({ ...EMPTY_NATIVE_CAPABILITIES, steer: true })
    gatewayMocks.steerThreadTurn.mockRejectedValue(new Error('expectedTurnId mismatch'))
    const state = await runningThread()
    await expect(state.sendMessageToSelectedThread('rejected insertion')).rejects.toThrow('expectedTurnId')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.selectedThread.value?.inProgress).toBe(true)
    expect(state.messages.value.some(message => message.text === 'rejected insertion')).toBe(false)
    state.stopPolling()
  })

  it('does not send through a legacy queue after downgrading a native-owned thread', async () => {
    nativeGatewayMocks.getNativeThreadState.mockResolvedValue({ mode: 'native', settings: null })
    const state = await runningThread()
    await expect(state.sendMessageToSelectedThread('keep ownership', [], [], 'queue')).rejects.toThrow('不会转交旧队列')
    expect(gatewayMocks.setThreadQueueState).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopPolling()
  })


})

describe('authoritative thread runtime reconciliation', () => {
  it('clears an unconfirmed turn/start ghost as soon as the real turn completes', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-b')
    gatewayMocks.resumeThread.mockResolvedValue({ model: '', modelProvider: '' })
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_004_000).toISOString(),
      owner: null,
    }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadThreads()
    state.startPolling()
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'inProgress' } },
    })
    expect(state.selectedThreadId.value).toBe('thread-a')
    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(true)

    await state.sendMessageToSelectedThread('mid-turn steer', [], [], 'steer')
    await vi.waitFor(() => expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1))
    notificationHandler!({
      method: 'turn/completed',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'completed' } },
    })

    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledWith(['thread-a'])
      expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(false)
      expect(state.error.value).toBe('')
    })
    await state.interruptSelectedThreadTurn()
    expect(gatewayMocks.interruptThreadTurn).not.toHaveBeenCalled()
    state.stopPolling()
  })

  it('keeps a genuinely started newer turn running after the older turn completes', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-b')
    gatewayMocks.resumeThread.mockResolvedValue({ model: '', modelProvider: '' })
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'running',
      isRunning: true,
      source: 'local',
      startedAtIso: new Date(1_700_000_003_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadThreads()
    state.startPolling()
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'inProgress' } },
    })
    expect(state.selectedThreadId.value).toBe('thread-a')
    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(true)
    await state.sendMessageToSelectedThread('start the next real turn', [], [], 'steer')
    await vi.waitFor(() => expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1))
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'turn/completed',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'completed' } },
    })

    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(true)
    state.stopPolling()
  })

  it('repairs interrupted progress once and does not rehydrate on repeated completed polls', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ id: 'final', role: 'assistant', text: 'done', messageType: 'agentMessage' }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project')] }],
      nextCursor: null,
    })
    const completedRuntime = {
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed' as const,
      isRunning: false,
      source: 'session' as const,
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_004_000).toISOString(),
      owner: null,
    }
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([completedRuntime])
    gatewayMocks.getAgentProgress.mockResolvedValue(progressSnapshot({
      turnId: 'turn-a',
      status: 'completed',
      updatedAtMs: 1_700_000_004_000,
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'interrupted', updatedAtMs: 1_700_000_003_000, childStatus: 'interrupted' }) },
    })

    const firstPoll = timers.find((timer) => timer.delay === 0)
    expect(firstPoll).toBeDefined()
    firstPoll?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(1)
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
        status: 'completed',
        agents: [{ status: 'completed' }],
      })
    })
    await vi.waitFor(() => expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalled())
    const requestCountsAfterRepair = {
      progress: gatewayMocks.getAgentProgress.mock.calls.length,
      detail: gatewayMocks.getThreadDetail.mock.calls.length,
      groups: gatewayMocks.getThreadGroupsPage.mock.calls.length,
      pending: gatewayMocks.getPendingServerRequests.mock.calls.length,
    }

    const secondPoll = timers.find((timer) => timer.delay === 15_000)
    expect(secondPoll).toBeDefined()
    secondPoll?.callback()
    await vi.waitFor(() => expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(2))
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(requestCountsAfterRepair.progress)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(requestCountsAfterRepair.detail)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(requestCountsAfterRepair.groups)
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(requestCountsAfterRepair.pending)
    state.stopPolling()
  })

  it('replaces an old terminal card when runtime reports a different fresh turn', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_005_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])
    gatewayMocks.getAgentProgress.mockResolvedValue(progressSnapshot({
      turnId: 'turn-b',
      status: 'running',
      updatedAtMs: 1_700_000_006_000,
      childStatus: 'running',
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'completed', updatedAtMs: 1_700_000_007_000 }) },
    })
    timers.find((timer) => timer.delay === 0)?.callback()

    await vi.waitFor(() => {
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledWith('thread-a')
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    })
    state.stopPolling()
  })

  it('rejects a stale progress snapshot after runtime switches to a newer turn', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_005_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])
    gatewayMocks.getAgentProgress.mockResolvedValue(progressSnapshot({
      turnId: 'turn-a',
      status: 'running',
      updatedAtMs: 1_700_000_006_000,
      childStatus: 'running',
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'completed', updatedAtMs: 1_700_000_004_000 }) },
    })
    timers.find((timer) => timer.delay === 0)?.callback()

    try {
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledWith('thread-a'))
      for (let index = 0; index < 8; index += 1) await Promise.resolve()
      expect(state.selectedLiveOverlay.value?.turnProgress?.turnId).not.toBe('turn-a')

      notificationHandler!({
        method: 'codex-ui/agent-progress',
        params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-b', status: 'running', updatedAtMs: 1_700_000_007_000, childStatus: 'running' }) },
      })
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    } finally {
      state.stopPolling()
    }
  })

  it('rejects a stale running snapshot for a runtime-confirmed terminal turn', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_004_000).toISOString(),
      owner: null,
    }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    timers.find((timer) => timer.delay === 0)?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
      expect(timers.some((timer) => timer.delay === 15_000)).toBe(true)
    })

    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'running', updatedAtMs: 1_700_000_005_000, childStatus: 'running' }) },
    })

    expect(state.selectedLiveOverlay.value?.turnProgress ?? null).toBeNull()

    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: '', status: 'running', updatedAtMs: 1_700_000_003_000, childStatus: 'running' }) },
    })
    expect(state.selectedLiveOverlay.value?.turnProgress ?? null).toBeNull()

    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: '', status: 'running', updatedAtMs: 1_700_000_005_000, childStatus: 'running' }) },
    })
    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: '', status: 'running' })
    state.stopPolling()
  })

  it('keeps timestamp ordering while a local active turn still has a pending id', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'pending:local-turn',
      model: 'gpt-5.6-sol',
      modelProvider: 'openai',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    await state.loadMessages('thread-a')
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-b', status: 'running', updatedAtMs: 7_000, childStatus: 'running' }) },
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'running', updatedAtMs: 6_000, childStatus: 'running' }) },
    })
    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })

    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-c', status: 'running', updatedAtMs: 8_000, childStatus: 'running' }) },
    })
    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-c', status: 'running' })
    state.stopPolling()
  })

  it('replaces a terminal card with no turn identity when runtime reports a fresh turn', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_005_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])
    gatewayMocks.getAgentProgress.mockResolvedValue(progressSnapshot({
      turnId: 'turn-b',
      status: 'running',
      updatedAtMs: 1_700_000_006_000,
      childStatus: 'running',
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: '', status: 'completed', updatedAtMs: 1_700_000_004_000 }) },
    })
    timers.find((timer) => timer.delay === 0)?.callback()

    await vi.waitFor(() => {
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    })
    state.stopPolling()
  })

  it('ignores an old terminal runtime response after a different active turn starts', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    let resolveRuntime!: (states: Array<{
      threadId: string
      turnId: string
      state: 'completed'
      isRunning: false
      source: 'session'
      startedAtIso: string
      completedAtIso: string
      owner: null
    }>) => void
    gatewayMocks.getThreadRuntimeStates.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRuntime = resolve
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    timers.find((timer) => timer.delay === 0)?.callback()
    await vi.waitFor(() => expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1))
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'inProgress' } },
    })
    resolveRuntime([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_004_000).toISOString(),
      owner: null,
    }])

    for (let index = 0; index < 8; index += 1) await Promise.resolve()
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking activity')
    state.stopPolling()
  })

  it('keeps a fresh runtime owner when another overlapping turn completes', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_002_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    timers.find((timer) => timer.delay === 0)?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
      expect(timers.some((timer) => timer.delay === 2_000)).toBe(true)
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-b', status: 'interrupted', updatedAtMs: 1_700_000_003_000, childStatus: 'interrupted' }) },
    })
    notificationHandler!({
      method: 'turn/completed',
      atIso: new Date(1_700_000_004_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'completed', completedAt: new Date(1_700_000_004_000).toISOString() } },
    })

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking activity')
    state.stopPolling()
  })

  it('does not revive a completed turn from its own stale running runtime cache', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ id: 'final', role: 'assistant', text: 'done', messageType: 'agentMessage' }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    timers.find((timer) => timer.delay === 0)?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
      expect(timers.some((timer) => timer.delay === 2_000)).toBe(true)
    })
    notificationHandler!({
      method: 'turn/completed',
      atIso: new Date(1_700_000_004_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'completed', completedAt: new Date(1_700_000_004_000).toISOString() } },
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-b', status: 'completed', updatedAtMs: 1_700_000_004_000 }) },
    })

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'completed' })
    await state.loadMessages('thread-a', { force: true, silent: true })
    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'completed' })
    state.stopPolling()
  })

  it('ignores a running response that started before the same turn completed', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    let resolveRuntime!: (states: Array<{
      threadId: string
      turnId: string
      state: 'running'
      isRunning: true
      source: 'external'
      startedAtIso: string
      completedAtIso: null
      owner: null
    }>) => void
    gatewayMocks.getThreadRuntimeStates.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRuntime = resolve
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    const initialPollIndex = timers.findIndex((timer) => timer.delay === 0)
    timers.splice(initialPollIndex, 1)[0]?.callback()
    await vi.waitFor(() => expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1))
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'running', updatedAtMs: 1_700_000_002_000, childStatus: 'running' }) },
    })
    notificationHandler!({
      method: 'turn/completed',
      atIso: new Date(1_700_000_004_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'completed', completedAt: new Date(1_700_000_004_000).toISOString() } },
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'completed', updatedAtMs: 1_700_000_004_000 }) },
    })

    resolveRuntime([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])
    for (let index = 0; index < 8; index += 1) await Promise.resolve()

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-a', status: 'completed' })
    state.stopPolling()
  })

  it('does not let a running response started before a successful interrupt revive the turn', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.interruptThreadTurn.mockResolvedValue(undefined)
    let resolveRuntime!: (states: Array<{
      threadId: string
      turnId: string
      state: 'running'
      isRunning: true
      source: 'external'
      startedAtIso: string
      completedAtIso: null
      owner: null
    }>) => void
    gatewayMocks.getThreadRuntimeStates.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRuntime = resolve
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'running', updatedAtMs: 1_700_000_002_000, childStatus: 'running' }) },
    })
    const initialPollIndex = timers.findIndex((timer) => timer.delay === 0)
    timers.splice(initialPollIndex, 1)[0]?.callback()
    await vi.waitFor(() => expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1))

    await state.interruptSelectedThreadTurn()
    expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledWith('thread-a', 'turn-a')
    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
      turnId: 'turn-a',
      status: 'interrupted',
      phase: 'interrupted',
      agents: [{ status: 'interrupted' }],
    })

    resolveRuntime([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])
    for (let index = 0; index < 8; index += 1) await Promise.resolve()

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
      turnId: 'turn-a',
      status: 'interrupted',
      phase: 'interrupted',
      agents: [{ status: 'interrupted' }],
    })
    state.stopPolling()
  })

  it('reconciles and retries once when the active turn changes during a stop request', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadRuntimeStates.mockResolvedValueOnce([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_003_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])
    gatewayMocks.interruptThreadTurn
      .mockRejectedValueOnce(new Error('RPC turn/interrupt failed with HTTP 502: expected active turn id turn-a but found turn-b'))
      .mockResolvedValueOnce(undefined)

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'inProgress' } },
    })

    await state.interruptSelectedThreadTurn()

    expect(gatewayMocks.interruptThreadTurn).toHaveBeenNthCalledWith(1, 'thread-a', 'turn-a')
    expect(gatewayMocks.interruptThreadTurn).toHaveBeenNthCalledWith(2, 'thread-a', 'turn-b')
    expect(state.error.value).toBe('')
    state.stopPolling()
  })

  it('does not let a late successful interrupt clear a newer active turn', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-b',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.resumeThread.mockResolvedValue(null)
    let resolveInterrupt!: () => void
    gatewayMocks.interruptThreadTurn.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveInterrupt = resolve
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-a', status: 'running', updatedAtMs: 1_700_000_002_000, childStatus: 'running' }) },
    })
    const interruptPromise = state.interruptSelectedThreadTurn()
    await vi.waitFor(() => expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledWith('thread-a', 'turn-a'))

    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'inProgress' } },
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: 'turn-b', status: 'running', updatedAtMs: 1_700_000_004_000, childStatus: 'running' }) },
    })
    resolveInterrupt()
    await interruptPromise

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
      turnId: 'turn-b',
      status: 'running',
      agents: [{ status: 'running' }],
    })
    state.stopPolling()
  })

  it('ignores an older terminal reconcile response after a newer running request applies', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    gatewayMocks.subscribeCodexNotifications.mockReturnValue(vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    let resolveOlderRuntime!: (states: Array<{
      threadId: string
      turnId: string
      state: 'completed'
      isRunning: false
      source: 'session'
      startedAtIso: string
      completedAtIso: string
      owner: null
    }>) => void
    gatewayMocks.getThreadRuntimeStates
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveOlderRuntime = resolve
      }))
      .mockResolvedValueOnce([{
        threadId: 'thread-a',
        turnId: 'turn-b',
        state: 'running',
        isRunning: true,
        source: 'external',
        startedAtIso: new Date(1_700_000_003_000).toISOString(),
        completedAtIso: null,
        owner: null,
      }])
    gatewayMocks.getAgentProgress.mockResolvedValue(progressSnapshot({
      turnId: 'turn-b',
      status: 'running',
      updatedAtMs: 1_700_000_003_000,
      childStatus: 'running',
    }))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    const initialPollIndex = timers.findIndex((timer) => timer.delay === 0)
    timers.splice(initialPollIndex, 1)[0]?.callback()
    await vi.waitFor(() => expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1))

    const interruptPromise = state.interruptSelectedThreadTurn()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(2)
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    })
    resolveOlderRuntime([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_002_000).toISOString(),
      owner: null,
    }])
    await interruptPromise
    for (let index = 0; index < 8; index += 1) await Promise.resolve()

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    state.stopPolling()
  })

  it('does not let an older terminal reconcile result clear a newer running poll', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    gatewayMocks.subscribeCodexNotifications.mockReturnValue(vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-a',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.interruptThreadTurn.mockRejectedValue(new Error('no active turn to interrupt'))
    let resolveOlderRuntime!: (states: Array<{
      threadId: string
      turnId: string
      state: 'completed'
      isRunning: false
      source: 'session'
      startedAtIso: string
      completedAtIso: string
      owner: null
    }>) => void
    gatewayMocks.getThreadRuntimeStates
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveOlderRuntime = resolve
      }))
      .mockResolvedValueOnce([{
        threadId: 'thread-a',
        turnId: 'turn-b',
        state: 'running',
        isRunning: true,
        source: 'external',
        startedAtIso: new Date(1_700_000_003_000).toISOString(),
        completedAtIso: null,
        owner: null,
      }])
    gatewayMocks.getAgentProgress.mockResolvedValue(progressSnapshot({
      turnId: 'turn-b',
      status: 'running',
      updatedAtMs: 1_700_000_003_000,
      childStatus: 'running',
    }))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('thread-a')
    const interruptPromise = state.interruptSelectedThreadTurn()
    await vi.waitFor(() => {
      expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledWith('thread-a', 'turn-a')
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
    })

    state.startPolling()
    const initialPollIndex = timers.findIndex((timer) => timer.delay === 0)
    timers.splice(initialPollIndex, 1)[0]?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(2)
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    })
    resolveOlderRuntime([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_002_000).toISOString(),
      owner: null,
    }])
    await interruptPromise
    for (let index = 0; index < 8; index += 1) await Promise.resolve()

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    state.stopPolling()
  })

  it('does not let an older terminal refresh clear a newer same-turn running state', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    gatewayMocks.subscribeCodexNotifications.mockReturnValue(vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    let resolveDetail!: (detail: {
      messages: never[]
      inProgress: false
      activeTurnId: string
      turnIndexByTurnId: Record<string, number>
      hasMoreOlder: false
    }) => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDetail = resolve
    }))
    gatewayMocks.getThreadRuntimeStates
      .mockResolvedValueOnce([{
        threadId: 'thread-a',
        turnId: 'turn-a',
        state: 'interrupted',
        isRunning: false,
        source: 'local',
        startedAtIso: new Date(1_700_000_001_000).toISOString(),
        completedAtIso: new Date(1_700_000_002_000).toISOString(),
        owner: null,
      }])
      .mockResolvedValueOnce([{
        threadId: 'thread-a',
        turnId: 'turn-a',
        state: 'running',
        isRunning: true,
        source: 'external',
        startedAtIso: new Date(1_700_000_001_000).toISOString(),
        completedAtIso: null,
        owner: null,
      }])
    gatewayMocks.getAgentProgress.mockResolvedValue(progressSnapshot({
      turnId: 'turn-a',
      status: 'running',
      updatedAtMs: 1_700_000_003_000,
      childStatus: 'running',
    }))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    const initialPollIndex = timers.findIndex((timer) => timer.delay === 0)
    timers.splice(initialPollIndex, 1)[0]?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
      expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
      expect(timers.some((timer) => timer.delay === 15_000)).toBe(true)
    })

    const nextPollIndex = timers.findIndex((timer) => timer.delay === 15_000)
    timers.splice(nextPollIndex, 1)[0]?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(2)
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-a', status: 'running' })
    })
    resolveDetail({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    for (let index = 0; index < 12; index += 1) await Promise.resolve()

    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-a', status: 'running' })
    state.stopPolling()
  })

  it('lets a later terminal poll replace the previous running runtime snapshot', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getAgentProgress
      .mockResolvedValueOnce(progressSnapshot({
        turnId: '019f6200-0001-7000-8000-000000000002',
        status: 'running',
        updatedAtMs: 1_700_000_002_000,
        childStatus: 'running',
      }))
      .mockResolvedValueOnce({
        ...progressSnapshot({
          turnId: '019f6200-0001-7000-8000-000000000002',
          status: 'interrupted',
          updatedAtMs: 1_700_000_005_000,
          childStatus: 'interrupted',
        }),
        mainLastActivityAtMs: 1_700_000_003_000,
      })
    gatewayMocks.getThreadRuntimeStates
      .mockResolvedValueOnce([{
        threadId: 'thread-a',
        turnId: '019f6200-0001-7000-8000-000000000002',
        state: 'running',
        isRunning: true,
        source: 'external',
        startedAtIso: new Date(1_700_000_002_000).toISOString(),
        completedAtIso: null,
        owner: null,
      }])
      .mockResolvedValueOnce([{
        threadId: 'thread-a',
        turnId: '019f6200-0000-7000-8000-000000000001',
        state: 'completed',
        isRunning: false,
        source: 'session',
        startedAtIso: new Date(1_700_000_001_000).toISOString(),
        completedAtIso: new Date(1_700_000_004_000).toISOString(),
        owner: null,
      }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    timers.find((timer) => timer.delay === 0)?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
      expect(timers.some((timer) => timer.delay === 2_000)).toBe(true)
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
        turnId: '019f6200-0001-7000-8000-000000000002',
        status: 'running',
      })
    })
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: {
        threadId: 'thread-a',
        progress: {
          ...progressSnapshot({
            turnId: '019f6200-0001-7000-8000-000000000002',
            status: 'interrupted',
            updatedAtMs: 1_700_000_005_000,
            childStatus: 'interrupted',
          }),
          mainLastActivityAtMs: 1_700_000_003_000,
        },
      },
    })
    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
      turnId: '019f6200-0001-7000-8000-000000000002',
      status: 'running',
    })

    const activePollIndex = timers.findIndex((timer) => timer.delay === 2_000)
    expect(activePollIndex).toBeGreaterThanOrEqual(0)
    timers.splice(activePollIndex, 1)[0]?.callback()

    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(2)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(2)
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
        turnId: '019f6200-0000-7000-8000-000000000001',
        status: 'completed',
      })
    })
    state.stopPolling()
  })

  it('keeps an in-flight progress load for the active turn when an older turn completes', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown; atIso?: string }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'running',
      isRunning: true,
      source: 'external',
      startedAtIso: new Date(1_700_000_002_000).toISOString(),
      completedAtIso: null,
      owner: null,
    }])
    let resolveProgress!: (progress: UiTurnProgress) => void
    gatewayMocks.getAgentProgress.mockImplementationOnce(() => new Promise((resolve) => {
      resolveProgress = resolve
    }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    timers.find((timer) => timer.delay === 0)?.callback()
    await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(1))
    notificationHandler!({
      method: 'turn/completed',
      atIso: new Date(1_700_000_004_000).toISOString(),
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'completed', completedAt: new Date(1_700_000_004_000).toISOString() } },
    })
    resolveProgress(progressSnapshot({
      turnId: 'turn-b',
      status: 'running',
      updatedAtMs: 1_700_000_005_000,
      childStatus: 'running',
    }))

    await vi.waitFor(() => {
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'running' })
    })
    state.stopPolling()
  })

  it('does not let a terminal refresh clear a turn that starts while detail is loading', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_004_000).toISOString(),
      owner: null,
    }])
    let resolveDetail!: (detail: {
      messages: never[]
      inProgress: false
      activeTurnId: string
      turnIndexByTurnId: Record<string, number>
      hasMoreOlder: false
    }) => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDetail = resolve
    }))
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project')] }],
      nextCursor: null,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-a', status: 'inProgress' } },
    })
    timers.find((timer) => timer.delay === 0)?.callback()
    await vi.waitFor(() => expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1))
    notificationHandler!({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'inProgress' } },
    })
    resolveDetail({
      messages: [],
      inProgress: false,
      activeTurnId: 'turn-a',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    for (let index = 0; index < 12; index += 1) await Promise.resolve()
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking activity')
    state.stopPolling()
  })

  it('does not replace a confirmed failed turn with a generic completed runtime', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_004_000).toISOString(),
      owner: null,
    }])
    const failedProgress: UiTurnProgress = {
      ...progressSnapshot({ turnId: 'turn-a', status: 'interrupted', updatedAtMs: 1_700_000_004_000 }),
      status: 'failed',
      phase: 'failed',
    }

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: failedProgress },
    })
    timers.find((timer) => timer.delay === 0)?.callback()

    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-a', status: 'failed', phase: 'failed' })
    })
    state.stopPolling()
  })

  it('replaces an unidentified terminal card with a later authoritative interruption', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-b',
      state: 'interrupted',
      isRunning: false,
      source: 'local',
      startedAtIso: new Date(1_700_000_001_000).toISOString(),
      completedAtIso: new Date(1_700_000_005_000).toISOString(),
      owner: null,
    }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startPolling()
    notificationHandler!({
      method: 'codex-ui/agent-progress',
      params: { threadId: 'thread-a', progress: progressSnapshot({ turnId: '', status: 'completed', updatedAtMs: 1_700_000_004_000 }) },
    })
    timers.find((timer) => timer.delay === 0)?.callback()

    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(1)
      expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({
        turnId: 'turn-b',
        status: 'interrupted',
        phase: 'interrupted',
      })
    })
    for (let index = 0; index < 4; index += 1) await Promise.resolve()
    expect(state.selectedLiveOverlay.value?.turnProgress).toMatchObject({ turnId: 'turn-b', status: 'interrupted' })
    state.stopPolling()
  })

  it('backs off missing agent progress instead of retrying on every active runtime poll', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    let now = 100_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    gatewayMocks.subscribeCodexNotifications.mockReturnValue(vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'running',
      isRunning: true,
      source: 'local',
      startedAtIso: '2026-07-10T00:00:00.000Z',
      completedAtIso: null,
      owner: null,
    }])
    gatewayMocks.getAgentProgress
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('progress unavailable'))

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('thread-a')
    state.startPolling()

    async function runRuntimePoll(delay: number, nextNow: number): Promise<void> {
      const timerIndex = timers.findIndex((timer) => timer.delay === delay)
      expect(timerIndex).toBeGreaterThanOrEqual(0)
      const [timer] = timers.splice(timerIndex, 1)
      const expectedRuntimeCalls = gatewayMocks.getThreadRuntimeStates.mock.calls.length + 1
      now = nextNow
      timer?.callback()
      await vi.waitFor(() => expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(expectedRuntimeCalls))
      await Promise.resolve()
      await Promise.resolve()
      await vi.waitFor(() => expect(timers.some((candidate) => candidate.delay === 2_000)).toBe(true))
    }

    try {
      await runRuntimePoll(0, 100_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(1))

      await runRuntimePoll(2_000, 104_999)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(1)

      await runRuntimePoll(2_000, 105_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(2))

      await runRuntimePoll(2_000, 114_999)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(2)

      await runRuntimePoll(2_000, 115_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(3))
      await runRuntimePoll(2_000, 134_999)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(3)

      await runRuntimePoll(2_000, 135_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(4))
      await runRuntimePoll(2_000, 174_999)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(4)

      await runRuntimePoll(2_000, 175_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(5))
      await runRuntimePoll(2_000, 234_999)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(5)

      await runRuntimePoll(2_000, 235_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(6))
      await runRuntimePoll(2_000, 294_999)
      expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(6)

      await runRuntimePoll(2_000, 295_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(7))
    } finally {
      state.stopPolling()
      nowSpy.mockRestore()
    }
  })

  it('ignores a stale progress failure after a new turn invalidates the old request', async () => {
    installTestWindow()
    let nextTimerId = 0
    const timers: Array<{ id: number; callback: () => void; delay: number; cancelled: boolean }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      nextTimerId += 1
      if (typeof callback === 'function') {
        timers.push({ id: nextTimerId, callback: callback as () => void, delay: delay ?? 0, cancelled: false })
      }
      return nextTimerId
    }) as typeof window.setTimeout)
    vi.mocked(window.clearTimeout).mockImplementation(((timerId?: number) => {
      const timer = timers.find((candidate) => candidate.id === timerId)
      if (timer) timer.cancelled = true
    }) as typeof window.clearTimeout)
    let now = 100_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    let runtimeTurnId = 'turn-a'
    gatewayMocks.getThreadRuntimeStates.mockImplementation(async () => [{
      threadId: 'thread-a',
      turnId: runtimeTurnId,
      state: 'running',
      isRunning: true,
      source: 'local',
      startedAtIso: '2026-07-10T00:00:00.000Z',
      completedAtIso: null,
      owner: null,
    }])
    let rejectFirstProgress: (error: Error) => void = () => {}
    let resolveSecondProgress: (value: null) => void = () => {}
    const firstProgress = new Promise<null>((_resolve, reject) => {
      rejectFirstProgress = reject
    })
    const secondProgress = new Promise<null>((resolve) => {
      resolveSecondProgress = resolve
    })
    gatewayMocks.getAgentProgress
      .mockImplementationOnce(() => firstProgress)
      .mockImplementationOnce(() => secondProgress)
      .mockResolvedValue(null)

    const state = useDesktopState()
    await state.loadThreads()
    state.primeSelectedThread('thread-a')
    state.startPolling()

    async function runRuntimePoll(delay: number, nextNow: number): Promise<void> {
      const timerIndex = timers.findIndex((timer) => !timer.cancelled && timer.delay === delay)
      expect(timerIndex).toBeGreaterThanOrEqual(0)
      const [timer] = timers.splice(timerIndex, 1)
      const expectedRuntimeCalls = gatewayMocks.getThreadRuntimeStates.mock.calls.length + 1
      now = nextNow
      timer?.callback()
      await vi.waitFor(() => expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(expectedRuntimeCalls))
      await Promise.resolve()
      await Promise.resolve()
    }

    try {
      await runRuntimePoll(0, 100_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(1))

      notificationHandler?.({
        method: 'turn/completed',
        params: { threadId: 'thread-a', turnId: 'turn-a', turn: { id: 'turn-a', status: 'completed' } },
      })
      runtimeTurnId = 'turn-b'
      notificationHandler?.({
        method: 'turn/started',
        params: { threadId: 'thread-a', turn: { id: 'turn-b', status: 'inProgress' } },
      })

      await runRuntimePoll(0, 103_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(2))
      resolveSecondProgress(null)
      await Promise.resolve()
      await Promise.resolve()
      rejectFirstProgress(new Error('old request failed late'))
      await Promise.resolve()
      await Promise.resolve()

      await runRuntimePoll(2_000, 108_000)
      await vi.waitFor(() => expect(gatewayMocks.getAgentProgress).toHaveBeenCalledTimes(3))
    } finally {
      state.stopPolling()
      nowSpy.mockRestore()
    }
  })

  it('clears a silent-WebSocket spinner on the next active runtime poll', async () => {
    installTestWindow()
    const timers: Array<{ callback: () => void; delay: number }> = []
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler, delay?: number) => {
      if (typeof callback === 'function') timers.push({ callback: callback as () => void, delay: delay ?? 0 })
      return timers.length
    }) as typeof window.setTimeout)
    gatewayMocks.subscribeCodexNotifications.mockReturnValue(vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [{ id: 'final', role: 'assistant', text: 'done', messageType: 'agentMessage' }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.getThreadRuntimeStates
      .mockResolvedValueOnce([{
        threadId: 'thread-a',
        turnId: 'turn-a',
        state: 'running',
        isRunning: true,
        source: 'local',
        startedAtIso: '2026-07-10T00:00:00.000Z',
        completedAtIso: null,
        owner: null,
      }])
      .mockResolvedValueOnce([{
        threadId: 'thread-a',
        turnId: 'turn-a',
        state: 'completed',
        isRunning: false,
        source: 'session',
        startedAtIso: '2026-07-10T00:00:00.000Z',
        completedAtIso: '2026-07-10T00:00:02.000Z',
        owner: null,
      }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadThreads()
    state.startPolling()

    const initialPoll = timers.find((timer) => timer.delay === 0)
    expect(initialPoll).toBeDefined()
    initialPoll?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(1)
      expect(timers.some((timer) => timer.delay === 2_000)).toBe(true)
    })

    const activePoll = timers.find((timer) => timer.delay === 2_000)
    expect(activePoll).toBeDefined()
    activePoll?.callback()
    await vi.waitFor(() => {
      expect(gatewayMocks.getThreadRuntimeStates).toHaveBeenCalledTimes(2)
      expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(false)
      expect(state.messages.value).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'final', text: 'done' }),
      ]))
    })
    state.stopPolling()
  })

  it('treats no-active-turn interrupt errors as stale UI when runtime is terminal', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [{ id: 'final', role: 'assistant', text: 'done', messageType: 'agentMessage' }],
      inProgress: false,
      activeTurnId: 'turn-a',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.interruptThreadTurn.mockRejectedValue(new Error('no active turn to interrupt'))
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: '2026-07-10T00:00:00.000Z',
      completedAtIso: '2026-07-10T00:00:02.000Z',
      owner: null,
    }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadThreads()
    await state.interruptSelectedThreadTurn()

    await vi.waitFor(() => {
      expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(false)
      expect(state.error.value).toBe('')
    })
  })

  it('treats thread-not-found interrupt errors as stale UI when runtime is terminal', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-a', '/tmp/project', { inProgress: true })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [{ id: 'final', role: 'assistant', text: 'done', messageType: 'agentMessage' }],
      inProgress: false,
      activeTurnId: 'turn-a',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.interruptThreadTurn.mockRejectedValue(new Error(
      'RPC turn/interrupt failed with HTTP 502: thread not found: thread-a',
    ))
    gatewayMocks.getThreadRuntimeStates.mockResolvedValue([{
      threadId: 'thread-a',
      turnId: 'turn-a',
      state: 'completed',
      isRunning: false,
      source: 'session',
      startedAtIso: '2026-07-10T00:00:00.000Z',
      completedAtIso: '2026-07-10T00:00:02.000Z',
      owner: null,
    }])

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadThreads()
    await state.interruptSelectedThreadTurn()

    await vi.waitFor(() => {
      expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(false)
      expect(state.selectedLiveOverlay.value?.errorText).toBeFalsy()
      expect(state.error.value).toBe('')
    })
  })
})
