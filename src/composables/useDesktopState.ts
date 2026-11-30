import { isServerRequestId, serverRequestIdentity, isBlockingServerRequest } from '../serverRequests'
import { computed, ref } from 'vue'
import { RuntimeNoticeStore } from '../runtimeNotices'
import { createNativeThreadController } from './desktop/nativeThreadController'
import { publishNativeExtensionEvent } from './desktop/nativeExtensionEvents'
import { getNativeCapabilities, getNativeThreadState } from '../api/nativeThreadGateway'
import { normalizeRuntimeItem } from '../runtimeItems'
import type { UiRuntimeNotice } from '../types/codex'
import {

  archiveThread,
  permanentlyDeleteThread,
  forkThread,
  getAvailableCollaborationModes,
  getAccountRateLimits,
  getAgentProgress,
  getAgentResult,
  getCodexRuntimeConfig,
  renameThread,
  getAvailableModels,
  getCurrentModelConfig,
  getNewChatDefaults,
  getPendingServerRequests,
  getSkillsList,
  getThreadDetail,
  getThreadSummary,
  getThreadHistoryDetail,
  getOlderThreadHistoryPage,
  getThreadTurnItemsPage,
  getThreadRuntimeStates,
  getThreadModelPreferences,
  getThreadCollaborationPreferences,
  getRequestUserInputHistory,
  getPlanSummaryHistory,
  getBackgroundThreadListLimit,
  interruptThreadTurn,
  pickCodexRateLimitSnapshot,
  replyToServerRequest,
  getThreadHistoryMutationCapabilities,
  revertThread,
  rollbackThread,
  getThreadGroupsPage,
  getThreadQueueState,
  getWorkspaceRootsState,
  normalizeAgentProgressSnapshot,
  setCodexRuntimeConfig,
  setThreadQueueState,
  setWorkspaceRootsState,
  getThreadTitleCache,
  persistThreadTitle,
  persistThreadModelPreference,
  persistThreadSpeedMode,
  persistRequestUserInputSummary,
  patchNewChatDefaults,
  patchThreadCollaborationPreferences,
  generateThreadTitle,
  resumeThread,

  startThreadWithTurn,
  subscribeCodexNotifications,
  startThreadTurn,
  steerThreadTurn,
  buildNativeTurnInput,
  type CodexRuntimeConfig,
  type NewChatDefaultPatch,
  type NewChatDefaultPreference,
  type NewChatDefaultState,
  type RpcNotification,
  type SkillInfo,
  type ThreadQueueState,
  type ThreadModelPreference,
  type ThreadModelPreferenceState,
  type ThreadCollaborationPreferences,
  type ThreadRuntimeState,
  type WorkspaceRootsState,
} from '../api/codexGateway'
import { CodexApiError, extractErrorMessage, isActiveWriterConflictError } from '../api/codexErrors'
import { normalizeFileChangeStatus, toUiFileChanges, normalizePaginatedThreadItemsV2 } from '../api/normalizers/v2'
import type {
  ActivePlanSnapshot,
  CollaborationModeKind,
  CollaborationModeOption,
  CodexPermissionMode,
  CommandExecutionData,
  UiPendingRequestState,
  ReasoningEffort,
  SpeedMode,
  UiFileChange,
  UiLiveOverlay,
  UiMessage,
  UiModelCapability,
  UiNotificationConnectionState,
  UiPlanData,
  UiPlanLifecycle,
  UiPlanStep,
  UiPlanSummary,
  UiTerminalPlanLifecycle,
  UiProjectGroup,
  UiRateLimitSnapshot,
  UiRequestUserInputSummary,
  UiServerRequest,
  UiServerRequestReply,
  UiThreadTokenUsage,
  UiTokenUsageBreakdown,
  UiThread,
  UiThreadMention,
  UiTurnProgress,
  ThreadHistoryMode,
  ThreadDeletionResult,
} from '../types/codex'
import {
  buildRequestUserInputSummary,
  mergeRequestUserInputSummaryMessages,
  upsertRequestUserInputSummary,
} from '../requestUserInputHistory'
import {
  mergePlanSummaryMessages,
  inferPlanKind,
  planIdentity,
  planMessageIdentity,
  normalizePlanSummary,
  planSummaryFromSnapshot,
  upsertPlanSummary,
} from '../planSummaryHistory'
import { getPathParent, isProjectlessChatPath, normalizePathForUi, toProjectName } from '../pathUtils.js'
import {
  collectThreadRuntimeStateIds,
  createThreadRuntimePollingController,
  shouldIgnoreOlderTerminalRuntimeState as shouldIgnoreOlderRuntimeState,
} from './desktop/threadRuntimePolling'
import {
  createLiveDeltaBuffer,
  LIVE_AGENT_TEXT_MAX_BYTES,
  LIVE_COMMAND_OUTPUT_MAX_BYTES,
  LIVE_DELTA_FLUSH_MS,
  LIVE_REASONING_TEXT_MAX_BYTES,
} from './desktop/liveDeltaBuffer'
import {
  createThreadListLoader,
  removeThreadFromGroups,
} from './desktop/threadListLoader'
import { assignTimelineOrder, orderedTimeline, reconcileTimeline } from './desktop/messageTimeline'

export { capUtf8Tail } from './desktop/liveDeltaBuffer'
export { removeThreadFromGroups } from './desktop/threadListLoader'

function flattenThreads(groups: UiProjectGroup[]): UiThread[] {
  return groups.flatMap((group) => group.threads)
}

type ThreadHistoryState = {
  mode: ThreadHistoryMode
  initialized: boolean
  materialized: boolean
  olderCursor: string | null
  hasMoreOlder: boolean
  loadedTurnIds: string[]
}

export function findAdjacentThreadId(threads: UiThread[], threadId: string): string {
  const targetIndex = threads.findIndex((thread) => thread.id === threadId)
  if (targetIndex < 0) return ''
  return threads[targetIndex + 1]?.id ?? threads[targetIndex - 1]?.id ?? ''
}

const READ_STATE_STORAGE_KEY = 'codex-web-local.thread-read-state.v1'
const UNREAD_CUTOFF_STORAGE_KEY = 'codex-web-local.thread-unread-cutoff.v1'
const THREAD_TOKEN_USAGE_STORAGE_KEY = 'codex-web-local.thread-token-usage.v1'
const THREAD_TERMINAL_OPEN_STORAGE_KEY = 'codex-web-local.thread-terminal-open.v1'
const SELECTED_THREAD_STORAGE_KEY = 'codex-web-local.selected-thread-id.v1'
const SELECTED_MODEL_BY_CONTEXT_STORAGE_KEY = 'codex-web-local.selected-model-by-context.v1'
const LEGACY_SELECTED_MODEL_STORAGE_KEY = 'codex-web-local.selected-model-id.v1'
const PROJECT_ORDER_STORAGE_KEY = 'codex-web-local.project-order.v1'
const PROJECT_DISPLAY_NAME_STORAGE_KEY = 'codex-web-local.project-display-name.v1'
const COLLABORATION_MODE_STORAGE_KEY = 'codex-web-local.collaboration-mode-by-context.v1'
const LEGACY_COLLABORATION_MODE_STORAGE_KEY = 'codex-web-local.collaboration-mode.v1'
const CODEX_PERMISSION_MODE_STORAGE_KEY = 'codex-web-local.codex-permission-mode.v1'
const NEW_THREAD_COLLABORATION_MODE_CONTEXT = '__new-thread__'
const NEW_THREAD_PROVIDER_MODEL_CONTEXT_PREFIX = '__new-thread-provider__::'
const EVENT_SYNC_DEBOUNCE_MS = 220
const EVENT_SYNC_RETRY_DELAY_MS = 1_000
const RATE_LIMIT_REFRESH_DEBOUNCE_MS = 500
const TURN_START_FOLLOW_UP_SYNC_DELAY_MS = 3000
const RECENT_THREAD_MESSAGE_LOAD_REUSE_MS = 2000
const MAX_CACHED_THREAD_HISTORIES = 20
const MAX_RECENT_PAGINATED_RECONCILIATIONS = 100
const MAX_LIVE_PLAN_MESSAGES_PER_THREAD = 128
const RECENT_AGENT_PROGRESS_LOAD_REUSE_MS = 30_000
const AGENT_PROGRESS_RETRY_BASE_DELAY_MS = 5_000
const AGENT_PROGRESS_RETRY_MAX_DELAY_MS = 60_000
const RECENT_SKILLS_LOAD_REUSE_MS = 2000
const RECENT_MODEL_CATALOG_REUSE_MS = 10_000
const REASONING_EFFORT_OPTIONS: ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const GLOBAL_SERVER_REQUEST_SCOPE = '__global__'
const MODEL_FALLBACK_ID = 'gpt-5.4-mini'
const CODEX_CLI_MISSING_MESSAGE = 'Codex CLI not found. Install @openai/codex or set CODEXUI_CODEX_COMMAND.'
const THINKING_ACTIVITY_LABEL = 'Thinking activity'
type SelectThreadResult = 'ok' | 'not-found' | 'error'

function isCodexCliMissingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.includes('Codex CLI is not available')
}

function isThreadNotFoundError(error: unknown): boolean {
  if (error instanceof CodexApiError && error.status === 404
    && ['thread/read', 'thread/resume', 'thread/turns/list'].includes(error.method ?? '')) return true
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /thread.*not found|conversation.*not found|no such thread|no rollout found for thread id/i.test(message)
}

function isNoActiveTurnError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /no active turn|turn is not active|active turn not found|cannot interrupt.*(?:completed|inactive)/iu.test(message)
}

function isActiveTurnIdMismatchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /expected active turn id\b[\s\S]*\bfound\b/iu.test(message)
}

function loadReadStateMap(): Record<string, string> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(READ_STATE_STORAGE_KEY)
    if (!raw) return {}

    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, string>
  } catch {
    return {}
  }
}

function saveReadStateMap(state: Record<string, string>): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(READ_STATE_STORAGE_KEY, JSON.stringify(state))
}

function loadUnreadCutoffIso(): string {
  if (typeof window === 'undefined') return ''

  const existing = window.localStorage.getItem(UNREAD_CUTOFF_STORAGE_KEY)
  if (existing) return existing

  const initialCutoff = new Date().toISOString()
  window.localStorage.setItem(UNREAD_CUTOFF_STORAGE_KEY, initialCutoff)
  return initialCutoff
}

function saveUnreadCutoffIso(cutoffIso: string): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(UNREAD_CUTOFF_STORAGE_KEY, cutoffIso)
}

function isThreadUpdatedAfterCutoff(updatedAtIso: string, cutoffIso: string): boolean {
  if (!updatedAtIso || !cutoffIso) return false
  const updatedAtMs = new Date(updatedAtIso).getTime()
  const cutoffMs = new Date(cutoffIso).getTime()
  if (!Number.isFinite(updatedAtMs) || !Number.isFinite(cutoffMs)) return false
  return updatedAtMs > cutoffMs
}

export function isThreadUnreadByLastRead(
  updatedAtIso: string,
  threadReadStateIso: string | undefined,
  unreadCutoffIso: string,
): boolean {
  const effectiveLastReadIso = threadReadStateIso ?? unreadCutoffIso
  return isThreadUpdatedAfterCutoff(updatedAtIso, effectiveLastReadIso)
}

function normalizeCollaborationMode(value: unknown): CollaborationModeKind {
  return value === 'plan' ? 'plan' : 'default'
}

function normalizeCodexPermissionMode(value: unknown): CodexPermissionMode | null {
  if (value === 'request-approval' || value === 'auto-approve' || value === 'full-access') {
    return value
  }
  return null
}

function loadSelectedCodexPermissionMode(): CodexPermissionMode {
  if (typeof window === 'undefined') return 'full-access'
  try {
    return normalizeCodexPermissionMode(window.localStorage.getItem(CODEX_PERMISSION_MODE_STORAGE_KEY)) ?? 'full-access'
  } catch {
    return 'full-access'
  }
}

function hasStoredCodexPermissionMode(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return normalizeCodexPermissionMode(window.localStorage.getItem(CODEX_PERMISSION_MODE_STORAGE_KEY)) !== null
  } catch {
    return false
  }
}

function saveSelectedCodexPermissionMode(mode: CodexPermissionMode): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CODEX_PERMISSION_MODE_STORAGE_KEY, mode)
  } catch {
    // Keep in-memory mode selection working even if localStorage writes fail.
  }
}

function clearSelectedCodexPermissionMode(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(CODEX_PERMISSION_MODE_STORAGE_KEY)
  } catch {
    // Ignore storage failures.
  }
}

function codexPermissionModeToRuntimeConfig(
  mode: CodexPermissionMode,
): Pick<CodexRuntimeConfig, 'sandboxMode' | 'approvalPolicy'> {
  if (mode === 'request-approval') {
    return { sandboxMode: 'workspace-write', approvalPolicy: 'on-request' }
  }
  if (mode === 'auto-approve') {
    return { sandboxMode: 'workspace-write', approvalPolicy: 'on-failure' }
  }
  return { sandboxMode: 'danger-full-access', approvalPolicy: 'never' }
}

function codexRuntimeConfigToPermissionMode(config: CodexRuntimeConfig): CodexPermissionMode {
  if (config.approvalPolicy === 'on-request') return 'request-approval'
  if (config.approvalPolicy === 'on-failure' || config.approvalPolicy === 'untrusted') return 'auto-approve'
  if (config.sandboxMode === 'danger-full-access' && config.approvalPolicy === 'never') return 'full-access'
  return 'auto-approve'
}

function runtimeConfigMatchesPermissionMode(config: CodexRuntimeConfig, mode: CodexPermissionMode): boolean {
  const expected = codexPermissionModeToRuntimeConfig(mode)
  return config.sandboxMode === expected.sandboxMode && config.approvalPolicy === expected.approvalPolicy
}

function normalizeStoredModelId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function createStringKeyedRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

function cloneStringKeyedRecord<T>(record: Record<string, T>): Record<string, T> {
  const next = createStringKeyedRecord<T>()
  for (const [key, value] of Object.entries(record)) {
    next[key] = value
  }
  return next
}

function omitStringKeyedRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const next = createStringKeyedRecord<T>()
  for (const [entryKey, value] of Object.entries(record)) {
    if (entryKey !== key) {
      next[entryKey] = value
    }
  }
  return next
}

function pruneThreadContextStateMap<T>(
  stateMap: Record<string, T>,
  threadIds: Set<string>,
): Record<string, T> {
  let changed = false
  const next = createStringKeyedRecord<T>()
  for (const [contextId, value] of Object.entries(stateMap)) {
    if (
      contextId === NEW_THREAD_COLLABORATION_MODE_CONTEXT
      || contextId.startsWith(NEW_THREAD_PROVIDER_MODEL_CONTEXT_PREFIX)
      || threadIds.has(contextId)
    ) {
      next[contextId] = value
      continue
    }
    changed = true
  }
  return changed ? next : stateMap
}

function normalizeProviderContextId(providerId: string): string {
  const normalized = providerId.trim().toLowerCase().replace(/_/g, '-')
  if (!normalized || normalized === 'openai') return 'codex'
  return normalized
}

function isNewThreadContextId(contextId: string): boolean {
  return contextId === NEW_THREAD_COLLABORATION_MODE_CONTEXT
}

function toProviderModelContextId(providerId: string): string {
  const normalizedProviderId = normalizeProviderContextId(providerId)
  if (!normalizedProviderId) return ''
  return `${NEW_THREAD_PROVIDER_MODEL_CONTEXT_PREFIX}${normalizedProviderId}`
}

function toThreadContextId(threadId: string): string {
  const normalizedThreadId = threadId.trim()
  return normalizedThreadId || NEW_THREAD_COLLABORATION_MODE_CONTEXT
}

function loadSelectedModelMap(): Record<string, string> {
  if (typeof window === 'undefined') return createStringKeyedRecord<string>()

  try {
    const raw = window.localStorage.getItem(SELECTED_MODEL_BY_CONTEXT_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return createStringKeyedRecord<string>()

      const next = createStringKeyedRecord<string>()
      for (const [contextId, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof contextId !== 'string' || contextId.length === 0) continue
        const normalizedModelId = normalizeStoredModelId(value)
        if (normalizedModelId) {
          next[contextId] = normalizedModelId
        }
      }
      return next
    }
  } catch {
    // Fall back to the legacy global preference below.
  }

  const legacyModelId = normalizeStoredModelId(window.localStorage.getItem(LEGACY_SELECTED_MODEL_STORAGE_KEY))
  const next = createStringKeyedRecord<string>()
  if (legacyModelId) {
    next[NEW_THREAD_COLLABORATION_MODE_CONTEXT] = legacyModelId
  }
  return next
}

function readSelectedModel(
  state: Record<string, string>,
  threadId: string,
): string {
  const contextId = toThreadContextId(threadId)
  const contextModelId = normalizeStoredModelId(state[contextId])
  if (contextModelId) return contextModelId
  return normalizeStoredModelId(state[NEW_THREAD_COLLABORATION_MODE_CONTEXT])
}

function saveSelectedModelMap(state: Record<string, string>): void {
  if (typeof window === 'undefined') return
  try {
    if (Object.keys(state).length === 0) {
      window.localStorage.removeItem(SELECTED_MODEL_BY_CONTEXT_STORAGE_KEY)
    } else {
      window.localStorage.setItem(SELECTED_MODEL_BY_CONTEXT_STORAGE_KEY, JSON.stringify(state))
    }
    window.localStorage.removeItem(LEGACY_SELECTED_MODEL_STORAGE_KEY)
  } catch {
    // Keep in-memory selection working even if localStorage writes fail.
  }
}

function loadSelectedCollaborationModeMap(): Record<string, CollaborationModeKind> {
  if (typeof window === 'undefined') return createStringKeyedRecord<CollaborationModeKind>()

  try {
    const raw = window.localStorage.getItem(COLLABORATION_MODE_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return createStringKeyedRecord<CollaborationModeKind>()
      }

      const next = createStringKeyedRecord<CollaborationModeKind>()
      for (const [contextId, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof contextId !== 'string' || contextId.length === 0) continue
        const normalizedMode = normalizeCollaborationMode(value)
        if (normalizedMode === 'plan') {
          next[contextId] = normalizedMode
        }
      }
      return next
    }
  } catch {
    // Fall back to the legacy global preference below.
  }

  return createStringKeyedRecord<CollaborationModeKind>()
}

function readSelectedCollaborationMode(
  state: Record<string, CollaborationModeKind>,
  threadId: string,
): CollaborationModeKind {
  const contextId = toThreadContextId(threadId)
  return normalizeCollaborationMode(state[contextId])
}

function writeSelectedCollaborationModeForContext(
  state: Record<string, CollaborationModeKind>,
  threadId: string,
  mode: CollaborationModeKind,
): Record<string, CollaborationModeKind> {
  const contextId = toThreadContextId(threadId)
  if (isNewThreadContextId(contextId)) {
    return omitStringKeyedRecordKey(state, contextId)
  }
  if (mode === 'plan') {
    const next = cloneStringKeyedRecord(state)
    next[contextId] = 'plan'
    return next
  }
  return omitStringKeyedRecordKey(state, contextId)
}

function saveSelectedCollaborationModeMap(state: Record<string, CollaborationModeKind>): void {
  if (typeof window === 'undefined') return
  try {
    if (Object.keys(state).length === 0) {
      window.localStorage.removeItem(COLLABORATION_MODE_STORAGE_KEY)
    } else {
      window.localStorage.setItem(COLLABORATION_MODE_STORAGE_KEY, JSON.stringify(state))
    }
    window.localStorage.removeItem(LEGACY_COLLABORATION_MODE_STORAGE_KEY)
  } catch {
    // Keep in-memory mode selection working even if localStorage writes fail.
  }
}

function clamp(value: number, minValue: number, maxValue: number): number {
  return Math.min(Math.max(value, minValue), maxValue)
}

function normalizeStoredTokenCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value))
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.trunc(parsed))
    }
  }

  return null
}

function normalizeTokenUsageBreakdown(value: unknown): UiThreadTokenUsage['last'] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  const record = value as Record<string, unknown>
  return {
    totalTokens: normalizeStoredTokenCount(record.totalTokens) ?? 0,
    inputTokens: normalizeStoredTokenCount(record.inputTokens) ?? 0,
    cachedInputTokens: normalizeStoredTokenCount(record.cachedInputTokens) ?? 0,
    outputTokens: normalizeStoredTokenCount(record.outputTokens) ?? 0,
    reasoningOutputTokens: normalizeStoredTokenCount(record.reasoningOutputTokens) ?? 0,
  }
}

function normalizeThreadTokenUsage(value: unknown): UiThreadTokenUsage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  const record = value as Record<string, unknown>
  const total = normalizeTokenUsageBreakdown(record.total)
  const last = normalizeTokenUsageBreakdown(record.last)
  if (!total || !last) return null

  const modelContextWindow = normalizeStoredTokenCount(record.modelContextWindow)
  const currentContextTokens = last.totalTokens
  const remainingContextTokens = typeof modelContextWindow === 'number'
    ? Math.max(modelContextWindow - currentContextTokens, 0)
    : null
  const remainingContextPercent = typeof modelContextWindow === 'number' && modelContextWindow > 0
    ? clamp(Math.round((remainingContextTokens ?? 0) / modelContextWindow * 100), 0, 100)
    : null

  return {
    total,
    last,
    modelContextWindow,
    currentContextTokens,
    remainingContextTokens,
    remainingContextPercent,
  }
}

function loadThreadTokenUsageMap(): Record<string, UiThreadTokenUsage> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(THREAD_TOKEN_USAGE_STORAGE_KEY)
    if (!raw) return {}

    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    const normalizedMap: Record<string, UiThreadTokenUsage> = {}
    for (const [threadId, usage] of Object.entries(parsed as Record<string, unknown>)) {
      if (!threadId) continue
      const normalizedUsage = normalizeThreadTokenUsage(usage)
      if (normalizedUsage) {
        normalizedMap[threadId] = normalizedUsage
      }
    }
    return normalizedMap
  } catch {
    return {}
  }
}

function saveThreadTokenUsageMap(state: Record<string, UiThreadTokenUsage>): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(THREAD_TOKEN_USAGE_STORAGE_KEY, JSON.stringify(state))
}

function loadThreadTerminalOpenMap(): Record<string, boolean> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(THREAD_TERMINAL_OPEN_STORAGE_KEY)
    if (!raw) return {}

    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    const normalizedMap: Record<string, boolean> = {}
    for (const [threadId, isOpen] of Object.entries(parsed as Record<string, unknown>)) {
      if (threadId && typeof isOpen === 'boolean') {
        normalizedMap[threadId] = isOpen
      }
    }
    return normalizedMap
  } catch {
    return {}
  }
}

function saveThreadTerminalOpenMap(state: Record<string, boolean>): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(THREAD_TERMINAL_OPEN_STORAGE_KEY, JSON.stringify(state))
}

function loadSelectedThreadId(): string {
  if (typeof window === 'undefined') return ''
  const raw = window.localStorage.getItem(SELECTED_THREAD_STORAGE_KEY)
  return raw ?? ''
}

function saveSelectedThreadId(threadId: string): void {
  if (typeof window === 'undefined') return
  if (!threadId) {
    window.localStorage.removeItem(SELECTED_THREAD_STORAGE_KEY)
    return
  }
  window.localStorage.setItem(SELECTED_THREAD_STORAGE_KEY, threadId)
}

function loadProjectOrder(): string[] {
  if (typeof window === 'undefined') return []

  try {
    const raw = window.localStorage.getItem(PROJECT_ORDER_STORAGE_KEY)
    if (!raw) return []

    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const order: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string' || item.length === 0) continue
      const normalizedItem = toProjectName(item)
      if (normalizedItem.length > 0 && !order.includes(normalizedItem)) {
        order.push(normalizedItem)
      }
    }
    return order
  } catch {
    return []
  }
}

function saveProjectOrder(order: string[]): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(order))
}

function loadProjectDisplayNames(): Record<string, string> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(PROJECT_DISPLAY_NAME_STORAGE_KEY)
    if (!raw) return {}

    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    const displayNames: Record<string, string> = {}
    for (const [projectName, displayName] of Object.entries(parsed as Record<string, unknown>)) {
      const normalizedProjectName = typeof projectName === 'string' ? toProjectName(projectName) : ''
      if (normalizedProjectName.length > 0 && typeof displayName === 'string') {
        displayNames[normalizedProjectName] = displayName
      }
    }
    return displayNames
  } catch {
    return {}
  }
}

function saveProjectDisplayNames(displayNames: Record<string, string>): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(PROJECT_DISPLAY_NAME_STORAGE_KEY, JSON.stringify(displayNames))
}

function mergeProjectOrder(previousOrder: string[], incomingGroups: UiProjectGroup[]): string[] {
  const nextOrder: string[] = []

  for (const projectName of previousOrder) {
    if (!nextOrder.includes(projectName)) {
      nextOrder.push(projectName)
    }
  }

  for (const group of incomingGroups) {
    if (!nextOrder.includes(group.projectName)) {
      nextOrder.push(group.projectName)
    }
  }

  return areStringArraysEqual(previousOrder, nextOrder) ? previousOrder : nextOrder
}

function orderGroupsByProjectOrder(incoming: UiProjectGroup[], projectOrder: string[]): UiProjectGroup[] {
  const incomingByName = new Map(incoming.map((group) => [group.projectName, group]))
  const ordered: UiProjectGroup[] = projectOrder
    .map((projectName) => incomingByName.get(projectName) ?? null)
    .filter((group): group is UiProjectGroup => group !== null)

  for (const group of incoming) {
    if (!projectOrder.includes(group.projectName)) {
      ordered.push(group)
    }
  }

  return ordered
}

function areStringArraysEqual(first?: string[], second?: string[]): boolean {
  const left = Array.isArray(first) ? first : []
  const right = Array.isArray(second) ? second : []
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function reorderStringArray(items: string[], fromIndex: number, toIndex: number): string[] {
  if (fromIndex < 0 || fromIndex >= items.length || toIndex < 0 || toIndex >= items.length) {
    return items
  }

  if (fromIndex === toIndex) {
    return items
  }

  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

function areCommandExecutionsEqual(first?: CommandExecutionData, second?: CommandExecutionData): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  return first.status === second.status && first.aggregatedOutput === second.aggregatedOutput && first.exitCode === second.exitCode
}

function arePlanStepsEqual(first: UiPlanStep[] = [], second: UiPlanStep[] = []): boolean {
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    if (first[index]?.step !== second[index]?.step || first[index]?.status !== second[index]?.status) {
      return false
    }
  }
  return true
}

function arePlanDataEqual(first?: UiPlanData, second?: UiPlanData): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  return (
    first.kind === second.kind &&
    first.itemId === second.itemId &&
    first.truncated === second.truncated &&
    first.explanation === second.explanation &&
    first.isStreaming === second.isStreaming &&
    first.lifecycle === second.lifecycle &&
    first.revision === second.revision &&
    first.updatedAtIso === second.updatedAtIso &&
    arePlanStepsEqual(first.steps, second.steps)
  )
}



function areMessageFieldsEqual(first: UiMessage, second: UiMessage): boolean {
  if (first.renderKey !== second.renderKey || first.timelineOrder !== second.timelineOrder) return false
  return (
    first.id === second.id &&
    first.role === second.role &&
    first.text === second.text &&
    first.timestampIso === second.timestampIso &&
    areStringArraysEqual(first.images, second.images) &&
    areThreadMentionsEqual(first.mentions, second.mentions) &&
    areUiFileChangesEqual(first.fileChanges, second.fileChanges) &&
    first.fileChangeStatus === second.fileChangeStatus &&
    first.messageType === second.messageType &&
    first.rawPayload === second.rawPayload &&
    first.isUnhandled === second.isUnhandled &&
    areCommandExecutionsEqual(first.commandExecution, second.commandExecution) &&
    arePlanDataEqual(first.plan, second.plan) &&
    first.turnId === second.turnId &&
    first.turnIndex === second.turnIndex &&
    first.isAutomationRun === second.isAutomationRun &&
    first.automationDisplayName === second.automationDisplayName
  )
}

function areThreadMentionsEqual(first?: UiThreadMention[], second?: UiThreadMention[]): boolean {
  const left = first ?? []
  const right = second ?? []
  return left.length === right.length && left.every((mention, index) => (
    mention.name === right[index]?.name && mention.path === right[index]?.path
  ))
}

function areMessageArraysEqual(first: UiMessage[], second: UiMessage[]): boolean {
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return false
  }
  return true
}

function messageIdentityKey(message: UiMessage): string {
  const turnId = message.turnId?.trim() ?? ''
  if (message.messageType?.startsWith('plan')) return planMessageIdentity('', message)
  return turnId ? `${turnId}\u0000${message.id}` : message.id
}

function messageTextIdentityKey(message: UiMessage): string {
  const normalizedText = normalizeMessageText(message.text)
  const turnId = message.turnId?.trim() ?? ''
  return turnId ? `${turnId}\u0000${normalizedText}` : normalizedText
}

function mergeMessages(
  previous: UiMessage[],
  incoming: UiMessage[],
  options: { preserveMissing?: boolean } = {},
): UiMessage[] {
  const reconciled = reconcileTimeline(previous, incoming, options.preserveMissing === true, areMessageFieldsEqual)
  return areMessageArraysEqual(previous, reconciled) ? previous : reconciled
}

function mergeLivePlanMessagesIntoTimeline(messages: UiMessage[], livePlans: UiMessage[]): UiMessage[] {
  if (livePlans.length === 0) return messages
  const next = [...messages]
  for (const livePlan of livePlans) {
    const identity = messageIdentityKey(livePlan)
    if (next.some((message) => messageIdentityKey(message) === identity)) continue
    const turnId = livePlan.turnId?.trim() ?? ''
    const sameTurnIndexes = turnId
      ? next
        .map((message, index) => message.turnId?.trim() === turnId ? index : -1)
        .filter((index) => index >= 0)
      : []
    if (sameTurnIndexes.length === 0) {
      next.push(livePlan)
      continue
    }

    const createdAtMs = Date.parse(livePlan.timestampIso ?? '')
    let insertAt = sameTurnIndexes[sameTurnIndexes.length - 1] + 1
    if (Number.isFinite(createdAtMs)) {
      const laterIndex = sameTurnIndexes.find((index) => {
        const timestampMs = Date.parse(next[index]?.timestampIso ?? '')
        return Number.isFinite(timestampMs) && timestampMs > createdAtMs
      })
      if (laterIndex !== undefined) insertAt = laterIndex
    }
    const turnIndex = livePlan.turnIndex ?? next[sameTurnIndexes[0]]?.turnIndex
    next.splice(insertAt, 0, typeof turnIndex === 'number' ? { ...livePlan, turnIndex } : livePlan)
  }
  return next
}

function areUiFileChangesEqual(first?: UiFileChange[], second?: UiFileChange[]): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    const firstChange = first[index]
    const secondChange = second[index]
    if (
      firstChange.path !== secondChange.path ||
      firstChange.operation !== secondChange.operation ||
      firstChange.movedToPath !== secondChange.movedToPath ||
      firstChange.diff !== secondChange.diff ||
      firstChange.addedLineCount !== secondChange.addedLineCount ||
      firstChange.removedLineCount !== secondChange.removedLineCount
    ) {
      return false
    }
  }
  return true
}

function normalizeMessageText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim()
}

function extractLocalImagePathFromUrl(value: string): string {
  try {
    const parsed = new URL(value, 'http://localhost')
    if (parsed.pathname !== '/codex-local-image') return ''
    return parsed.searchParams.get('path')?.trim() ?? ''
  } catch {
    return ''
  }
}

function countNonImageFileAttachments(message: UiMessage): number {
  const fileAttachments = message.fileAttachments ?? []
  if (fileAttachments.length === 0) return 0
  const imagePaths = new Set(
    (message.images ?? [])
      .map(extractLocalImagePathFromUrl)
      .filter(Boolean),
  )
  return fileAttachments.filter((attachment) => (
    !imagePaths.has(attachment.path.trim())
  )).length
}

function isOptimisticUserMessage(message: UiMessage): boolean {
  return message.messageType === 'userMessage.optimistic'
}

function isNonItemTurnMetadataMessage(message: UiMessage): boolean {
  return message.messageType?.startsWith('turn') === true
}

function hasOptimisticUserMessages(messages: UiMessage[]): boolean {
  return messages.some(isOptimisticUserMessage)
}

function removeRedundantLiveAgentMessages(previous: UiMessage[], incoming: UiMessage[]): UiMessage[] {
  const incomingAssistantTexts = new Set(
    incoming
      .filter((message) => message.role === 'assistant')
      .filter((message) => normalizeMessageText(message.text).length > 0)
      .map(messageTextIdentityKey),
  )

  if (incomingAssistantTexts.size === 0) {
    return previous
  }

  const next = previous.filter((message) => {
    if (message.messageType !== 'agentMessage.live') return true
    const normalized = normalizeMessageText(message.text)
    if (normalized.length === 0) return false
    return !incomingAssistantTexts.has(messageTextIdentityKey(message))
  })

  return next.length === previous.length ? previous : next
}

function removePersistedLiveMessages(previous: UiMessage[], incoming: UiMessage[]): UiMessage[] {
  const incomingIds = new Set(incoming.map(messageIdentityKey))
  const next = previous.filter((message) => !incomingIds.has(messageIdentityKey(message)))
  return next.length === previous.length ? previous : next
}

function upsertMessage(previous: UiMessage[], nextMessage: UiMessage): UiMessage[] {
  const nextIdentity = messageIdentityKey(nextMessage)
  const existingIndex = previous.findIndex((message) => messageIdentityKey(message) === nextIdentity)
  if (existingIndex < 0) {
    return [...previous, nextMessage]
  }

  const existing = previous[existingIndex]
  if (areMessageFieldsEqual(existing, nextMessage)) {
    return previous
  }

  const next = [...previous]
  next.splice(existingIndex, 1, nextMessage)
  return next
}

type TurnSummaryState = {
  turnId: string
  durationMs: number
}

type TurnActivityState = {
  label: string
  details: string[]
}

type TurnErrorState = {
  message: string
  transient: boolean
}

type TurnStartedInfo = {
  threadId: string
  turnId: string
  startedAtMs: number
}

type TurnCompletedInfo = {
  threadId: string
  turnId: string
  completedAtMs: number
  startedAtMs?: number
}

const WORKED_MESSAGE_TYPE = 'worked'

function parseIsoTimestamp(value: string): number | null {
  if (!value) return null
  const ms = new Date(value).getTime()
  return Number.isNaN(ms) ? null : ms
}

function timestampFromNotification(notification: Pick<RpcNotification, 'atIso'>): string {
  const timestamp = parseIsoTimestamp(notification.atIso)
  return timestamp === null ? new Date().toISOString() : new Date(timestamp).toISOString()
}

function formatTurnDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return '<1s'
  }

  const totalSeconds = Math.max(1, Math.round(durationMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const parts: string[] = []

  if (hours > 0) {
    parts.push(`${hours}h`)
  }

  if (minutes > 0 || hours > 0) {
    parts.push(`${minutes}m`)
  }

  const displaySeconds = seconds > 0 || parts.length === 0 ? seconds : 0
  parts.push(`${displaySeconds}s`)
  return parts.join(' ')
}

function areTurnSummariesEqual(first?: TurnSummaryState, second?: TurnSummaryState): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  return first.turnId === second.turnId && first.durationMs === second.durationMs
}

function areTurnActivitiesEqual(first?: TurnActivityState, second?: TurnActivityState): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  if (first.label !== second.label) return false
  if (first.details.length !== second.details.length) return false
  for (let index = 0; index < first.details.length; index += 1) {
    if (first.details[index] !== second.details[index]) return false
  }
  return true
}

function buildTurnSummaryMessage(summary: TurnSummaryState): UiMessage {
  return {
    id: `turn-summary:${summary.turnId}`,
    role: 'system',
    text: `Worked for ${formatTurnDuration(summary.durationMs)}`,
    messageType: WORKED_MESSAGE_TYPE,
    turnId: summary.turnId,
  }
}

function findLastAssistantMessageIndex(messages: UiMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'assistant') {
      return index
    }
  }
  return -1
}

function insertTurnSummaryMessage(messages: UiMessage[], summary: TurnSummaryState): UiMessage[] {
  const summaryMessage = buildTurnSummaryMessage(summary)
  const sanitizedMessages = messages.filter((message) => message.messageType !== WORKED_MESSAGE_TYPE)
  const insertIndex = findLastAssistantMessageIndex(sanitizedMessages)
  if (insertIndex < 0) {
    return [...sanitizedMessages, summaryMessage]
  }
  const next = [...sanitizedMessages]
  next.splice(insertIndex, 0, summaryMessage)
  return next
}

function omitKey<TValue>(record: Record<string, TValue>, key: string): Record<string, TValue> {
  if (!(key in record)) return record
  const next = { ...record }
  delete next[key]
  return next
}

function omitKeys<TValue>(record: Record<string, TValue>, keys: Set<string>): Record<string, TValue> {
  if (keys.size === 0) return record
  let changed = false
  const next: Record<string, TValue> = {}
  for (const [key, value] of Object.entries(record)) {
    if (keys.has(key)) {
      changed = true
      continue
    }
    next[key] = value
  }
  return changed ? next : record
}

function areThreadFieldsEqual(first: UiThread, second: UiThread): boolean {
  return (
    first.id === second.id &&
    first.forkedFromId === second.forkedFromId &&
    first.webuiHiddenFork === second.webuiHiddenFork &&
    first.title === second.title &&
    first.projectName === second.projectName &&
    first.cwd === second.cwd &&
    first.createdAtIso === second.createdAtIso &&
    first.updatedAtIso === second.updatedAtIso &&
    first.preview === second.preview &&
    first.unread === second.unread &&
    first.inProgress === second.inProgress &&
    first.historyMode === second.historyMode &&
    first.pendingRequestState === second.pendingRequestState
  )
}

function areThreadArraysEqual(first: UiThread[], second: UiThread[]): boolean {
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return false
  }
  return true
}

function areGroupArraysEqual(first: UiProjectGroup[], second: UiProjectGroup[]): boolean {
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return false
  }
  return true
}

function pruneThreadStateMap<T>(stateMap: Record<string, T>, threadIds: Set<string>): Record<string, T> {
  const nextEntries = Object.entries(stateMap).filter(([threadId]) => threadIds.has(threadId))
  if (nextEntries.length === Object.keys(stateMap).length) {
    return stateMap
  }
  return Object.fromEntries(nextEntries) as Record<string, T>
}

function mergeThreadGroups(
  previous: UiProjectGroup[],
  incoming: UiProjectGroup[],
): UiProjectGroup[] {
  const previousGroupsByName = new Map(previous.map((group) => [group.projectName, group]))
  const mergedGroups: UiProjectGroup[] = incoming.map((incomingGroup) => {
    const previousGroup = previousGroupsByName.get(incomingGroup.projectName)
    const previousThreadsById = new Map(previousGroup?.threads.map((thread) => [thread.id, thread]) ?? [])

    const mergedThreads = incomingGroup.threads.map((incomingThread) => {
      const previousThread = previousThreadsById.get(incomingThread.id)
      if (previousThread && areThreadFieldsEqual(previousThread, incomingThread)) {
        return previousThread
      }
      return incomingThread
    })

    if (
      previousGroup &&
      previousGroup.projectName === incomingGroup.projectName &&
      areThreadArraysEqual(previousGroup.threads, mergedThreads)
    ) {
      return previousGroup
    }

    return {
      projectName: incomingGroup.projectName,
      threads: mergedThreads,
    }
  })

  return areGroupArraysEqual(previous, mergedGroups) ? previous : mergedGroups
}

function mergeIncomingWithLocalInProgressThreads(
  previous: UiProjectGroup[],
  incoming: UiProjectGroup[],
  inProgressById: Record<string, boolean>,
): UiProjectGroup[] {
  const incomingThreadIds = new Set(flattenThreads(incoming).map((thread) => thread.id))
  const localInProgressThreads = flattenThreads(previous).filter(
    (thread) => inProgressById[thread.id] === true && !incomingThreadIds.has(thread.id),
  )

  if (localInProgressThreads.length === 0) {
    return incoming
  }

  const incomingByProjectName = new Map(incoming.map((group) => [group.projectName, group]))
  const merged: UiProjectGroup[] = incoming.map((group) => ({
    projectName: group.projectName,
    threads: [...group.threads],
  }))

  for (const thread of localInProgressThreads) {
    const existingGroup = incomingByProjectName.get(thread.projectName)
    if (existingGroup) {
      const mergedGroupIndex = merged.findIndex((group) => group.projectName === thread.projectName)
      if (mergedGroupIndex >= 0) {
        merged[mergedGroupIndex] = {
          projectName: merged[mergedGroupIndex].projectName,
          threads: [thread, ...merged[mergedGroupIndex].threads],
        }
      }
      continue
    }

    merged.push({
      projectName: thread.projectName,
      threads: [thread],
    })
  }

  return merged
}

function syncIncomingInProgressState(
  current: Record<string, boolean>,
  groups: UiProjectGroup[],
): Record<string, boolean> {
  let next = current

  for (const thread of flattenThreads(groups)) {
    const currentValue = next[thread.id] === true
    if (thread.inProgress === true) {
      if (currentValue) continue
      if (next === current) {
        next = { ...current }
      }
      next[thread.id] = true
      continue
    }

    if (!currentValue) continue
    if (next === current) {
      next = { ...current }
    }
    delete next[thread.id]
  }

  return next
}

function toProjectNameFromWorkspaceRoot(value: string): string {
  return toProjectName(value)
}

function getRemoteProjectHostLabel(hostId: string): string {
  const normalized = hostId.trim()
  if (!normalized) return ''
  const separatorIndex = normalized.lastIndexOf(':')
  return separatorIndex >= 0 ? normalized.slice(separatorIndex + 1) : normalized
}

function getRemoteProjectDisplayName(remoteProject: NonNullable<WorkspaceRootsState['remoteProjects']>[number]): string {
  const label = remoteProject.label || toProjectName(remoteProject.remotePath) || remoteProject.id
  const hostLabel = getRemoteProjectHostLabel(remoteProject.hostId)
  return hostLabel ? `${label} ${hostLabel}` : label
}

function getRemoteProjectById(rootsState: WorkspaceRootsState | null): Map<string, NonNullable<WorkspaceRootsState['remoteProjects']>[number]> {
  const remoteProjects = rootsState?.remoteProjects ?? []
  return new Map(remoteProjects.map((project) => [project.id, project]))
}

function getWorkspaceProjectOrderPaths(rootsState: WorkspaceRootsState | null): string[] {
  if (!rootsState) return []
  const savedRoots = new Set(rootsState.order)
  const remoteProjectIds = new Set((rootsState.remoteProjects ?? []).map((project) => project.id))
  const orderedRoots = rootsState.projectOrder.filter((item) => savedRoots.has(item) || remoteProjectIds.has(item))
  for (const rootPath of rootsState.order) {
    if (!orderedRoots.includes(rootPath)) orderedRoots.push(rootPath)
  }
  for (const remoteProjectId of remoteProjectIds) {
    if (!orderedRoots.includes(remoteProjectId)) orderedRoots.push(remoteProjectId)
  }
  return orderedRoots
}

function getWorkspaceProjectOrderNames(
  rootsState: WorkspaceRootsState | null,
  duplicateLeafNames: Set<string>,
): string[] {
  const remoteProjectsById = getRemoteProjectById(rootsState)
  return getWorkspaceProjectOrderPaths(rootsState).map((rootPath) => {
    if (remoteProjectsById.has(rootPath)) return rootPath
    const normalizedRootPath = normalizePathForUi(rootPath).trim()
    const leafName = toProjectNameFromWorkspaceRoot(normalizedRootPath)
    return duplicateLeafNames.has(leafName) ? normalizedRootPath : leafName
  })
}

function matchesWorkspaceRootProject(rootPath: string, projectName: string): boolean {
  const normalizedRootPath = normalizePathForUi(rootPath).trim()
  return normalizedRootPath === projectName || toProjectNameFromWorkspaceRoot(rootPath) === projectName
}

export function collectWorkspaceRootPathsForProjectRemoval(
  rootsState: WorkspaceRootsState,
  projectName: string,
): Set<string> {
  const removedRootPaths = new Set<string>()
  for (const rootPath of rootsState.order) {
    if (matchesWorkspaceRootProject(rootPath, projectName)) {
      removedRootPaths.add(rootPath)
    }
  }
  for (const rootPath of rootsState.active) {
    if (matchesWorkspaceRootProject(rootPath, projectName)) {
      removedRootPaths.add(rootPath)
    }
  }
  for (const rootPath of Object.keys(rootsState.labels)) {
    if (matchesWorkspaceRootProject(rootPath, projectName)) {
      removedRootPaths.add(rootPath)
    }
  }
  return removedRootPaths
}

export function buildWorkspaceRootsProjectOrderState(
  rootsState: WorkspaceRootsState,
  orderedProjectNames: string[],
  groups: UiProjectGroup[],
): Pick<WorkspaceRootsState, 'order' | 'active' | 'projectOrder'> {
  const remoteProjectIds = new Set((rootsState.remoteProjects ?? []).map((project) => project.id))
  const rootByProjectName = new Map<string, string>()
  for (const rootPath of rootsState.order) {
    const projectName = toProjectNameFromWorkspaceRoot(rootPath)
    if (!rootByProjectName.has(projectName)) {
      rootByProjectName.set(projectName, rootPath)
    }
  }
  for (const group of groups) {
    const cwd = group.threads[0]?.cwd?.trim() ?? ''
    if (!cwd) continue
    rootByProjectName.set(group.projectName, cwd)
  }

  const nextProjectOrder: string[] = []
  const pushProjectOrderItem = (item: string): void => {
    if (item && !nextProjectOrder.includes(item)) {
      nextProjectOrder.push(item)
    }
  }

  for (const projectName of orderedProjectNames) {
    if (remoteProjectIds.has(projectName)) {
      pushProjectOrderItem(projectName)
      continue
    }
    const rootPath = rootByProjectName.get(projectName)
    if (rootPath) {
      pushProjectOrderItem(rootPath)
    }
  }
  for (const item of getWorkspaceProjectOrderPaths(rootsState)) {
    pushProjectOrderItem(item)
  }

  const nextOrder = nextProjectOrder.filter((item) => rootsState.order.includes(item))
  for (const rootPath of rootsState.order) {
    if (!nextOrder.includes(rootPath)) {
      nextOrder.push(rootPath)
    }
  }

  const nextActive = rootsState.active.filter((rootPath) => nextOrder.includes(rootPath))
  if (nextActive.length === 0 && nextOrder.length > 0) {
    nextActive.push(nextOrder[0])
  }

  return {
    order: nextOrder,
    active: nextActive,
    projectOrder: nextProjectOrder,
  }
}

function orderGroupsByWorkspaceProjectOrder(
  groups: UiProjectGroup[],
  rootsState: WorkspaceRootsState | null,
  duplicateLeafNames: Set<string>,
): UiProjectGroup[] {
  const order = getWorkspaceProjectOrderNames(rootsState, duplicateLeafNames)
  if (order.length === 0) return groups
  const orderIndexByName = new Map(order.map((name, index) => [name, index]))
  return [...groups].sort((first, second) => {
    if (isProjectlessGroup(first) || isProjectlessGroup(second)) return 0
    const firstIndex = orderIndexByName.get(first.projectName) ?? Number.POSITIVE_INFINITY
    const secondIndex = orderIndexByName.get(second.projectName) ?? Number.POSITIVE_INFINITY
    if (firstIndex === secondIndex) return 0
    return firstIndex - secondIndex
  })
}

function collectDuplicateProjectLeafNames(groups: UiProjectGroup[], rootsState: WorkspaceRootsState | null): Set<string> {
  const rootByLeafName = new Map<string, Set<string>>()
  const canonicalWorkspaceRootCountsByLeafName = new Map<string, number>()
  const addPath = (value: string): void => {
    const normalizedPath = normalizePathForUi(value).trim()
    if (!normalizedPath) return
    const leafName = toProjectName(normalizedPath)
    const existing = rootByLeafName.get(leafName) ?? new Set<string>()
    existing.add(normalizedPath)
    rootByLeafName.set(leafName, existing)
  }

  for (const rootPath of rootsState?.order ?? []) {
    const normalizedRootPath = normalizePathForUi(rootPath).trim()
    if (!normalizedRootPath) continue
    const leafName = toProjectName(normalizedRootPath)
    if (!isManagedCodexWorktreePath(normalizedRootPath)) {
      canonicalWorkspaceRootCountsByLeafName.set(leafName, (canonicalWorkspaceRootCountsByLeafName.get(leafName) ?? 0) + 1)
    }
    addPath(rootPath)
  }
  for (const group of groups) {
    for (const thread of group.threads) {
      const normalizedCwd = normalizePathForUi(thread.cwd).trim()
      const leafName = toProjectName(normalizedCwd)
      const isRegisteredRoot = rootsState?.order.some((rootPath) => normalizePathForUi(rootPath).trim() === normalizedCwd) === true
      if (isManagedCodexWorktreePath(normalizedCwd) && !isRegisteredRoot && canonicalWorkspaceRootCountsByLeafName.get(leafName) === 1) continue
      addPath(thread.cwd)
    }
  }

  const duplicateLeafNames = new Set<string>()
  for (const [leafName, paths] of rootByLeafName.entries()) {
    if (paths.size > 1) duplicateLeafNames.add(leafName)
  }
  return duplicateLeafNames
}

function isManagedCodexWorktreePath(value: string): boolean {
  return value.includes('/.codex/worktrees/')
}

function disambiguateProjectGroupsByCwd(
  groups: UiProjectGroup[],
  rootsState: WorkspaceRootsState | null,
): UiProjectGroup[] {
  const duplicateLeafNames = collectDuplicateProjectLeafNames(groups, rootsState)
  if (duplicateLeafNames.size === 0) return groups

  const uniqueCanonicalWorkspaceRootLeafNames = new Set<string>()
  const duplicateCanonicalWorkspaceRootLeafNames = new Set<string>()
  const canonicalWorkspaceRootByLeafName = new Map<string, string>()
  const registeredWorkspaceRoots = new Set<string>()
  for (const rootPath of rootsState?.order ?? []) {
    const normalizedRootPath = normalizePathForUi(rootPath).trim()
    if (!normalizedRootPath) continue
    registeredWorkspaceRoots.add(normalizedRootPath)
    if (isManagedCodexWorktreePath(normalizedRootPath)) continue
    const leafName = toProjectName(normalizedRootPath)
    if (uniqueCanonicalWorkspaceRootLeafNames.has(leafName)) {
      uniqueCanonicalWorkspaceRootLeafNames.delete(leafName)
      duplicateCanonicalWorkspaceRootLeafNames.add(leafName)
      canonicalWorkspaceRootByLeafName.delete(leafName)
    } else if (!duplicateCanonicalWorkspaceRootLeafNames.has(leafName)) {
      uniqueCanonicalWorkspaceRootLeafNames.add(leafName)
      canonicalWorkspaceRootByLeafName.set(leafName, normalizedRootPath)
    }
  }

  const disambiguatedGroups: UiProjectGroup[] = []
  const groupsByProjectName = new Map<string, UiProjectGroup>()
  for (const group of groups) {
    for (const thread of group.threads) {
      const normalizedCwd = normalizePathForUi(thread.cwd).trim()
      const leafName = toProjectName(normalizedCwd)
      const isRegisteredRoot = registeredWorkspaceRoots.has(normalizedCwd)
      const isCanonicalWorktreeThread = isManagedCodexWorktreePath(normalizedCwd)
        && !isRegisteredRoot
        && uniqueCanonicalWorkspaceRootLeafNames.has(leafName)
      let projectName = group.projectName
      if (isCanonicalWorktreeThread && duplicateLeafNames.has(leafName)) {
        projectName = canonicalWorkspaceRootByLeafName.get(leafName) ?? group.projectName
      } else if (normalizedCwd && duplicateLeafNames.has(leafName)) {
        projectName = normalizedCwd
      }
      const nextThread = thread.projectName === projectName ? thread : { ...thread, projectName }
      const existingGroup = groupsByProjectName.get(projectName)
      if (existingGroup) {
        existingGroup.threads.push(nextThread)
      } else {
        const nextGroup = { projectName, threads: [nextThread] }
        groupsByProjectName.set(projectName, nextGroup)
        disambiguatedGroups.push(nextGroup)
      }
    }
  }

  return disambiguatedGroups
}

function addWorkspaceRootPlaceholderGroups(
  groups: UiProjectGroup[],
  rootsState: WorkspaceRootsState | null,
  duplicateLeafNames: Set<string>,
): UiProjectGroup[] {
  if (!rootsState || (rootsState.order.length === 0 && (rootsState.remoteProjects ?? []).length === 0)) return groups
  const existingProjectNames = new Set(groups.map((group) => group.projectName))
  const nextGroups = [...groups]
  const remoteProjectsById = getRemoteProjectById(rootsState)

  for (const rootPath of getWorkspaceProjectOrderPaths(rootsState)) {
    if (remoteProjectsById.has(rootPath)) {
      if (existingProjectNames.has(rootPath)) continue
      nextGroups.push({ projectName: rootPath, threads: [] })
      existingProjectNames.add(rootPath)
      continue
    }
    const normalizedRootPath = normalizePathForUi(rootPath).trim()
    if (!normalizedRootPath) continue
    const leafName = toProjectNameFromWorkspaceRoot(normalizedRootPath)
    const projectName = duplicateLeafNames.has(leafName) ? normalizedRootPath : leafName
    if (existingProjectNames.has(projectName)) continue
    nextGroups.push({ projectName, threads: [] })
    existingProjectNames.add(projectName)
  }

  return nextGroups
}

function toOptimisticThreadTitle(message: string): string {
  const firstLine = message
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)

  if (!firstLine) return 'Untitled thread'
  return firstLine.slice(0, 80)
}

function toForkedThreadTitle(title: string): string {
  const normalizedTitle = title.trim() || 'Untitled thread'
  return /^fork:\s+/iu.test(normalizedTitle) ? normalizedTitle : `Fork: ${normalizedTitle}`
}

function isProjectlessGroup(group: UiProjectGroup): boolean {
  return group.threads.some((thread) => thread.cwd.trim().length === 0 || isProjectlessChatPath(thread.cwd))
}

export function filterGroupsByWorkspaceRoots(
  groups: UiProjectGroup[],
  rootsState: WorkspaceRootsState | null,
): UiProjectGroup[] {
  const duplicateLeafNames = collectDuplicateProjectLeafNames(groups, rootsState)
  const disambiguatedGroups = disambiguateProjectGroupsByCwd(groups, rootsState)
  const groupsWithWorkspaceRoots = addWorkspaceRootPlaceholderGroups(disambiguatedGroups, rootsState, duplicateLeafNames)
  if (!rootsState || (rootsState.order.length === 0 && (rootsState.remoteProjects ?? []).length === 0)) return groupsWithWorkspaceRoots
  const allowedProjectNames = new Set<string>()
  for (const projectName of getWorkspaceProjectOrderNames(rootsState, duplicateLeafNames)) {
    allowedProjectNames.add(projectName)
  }
  const filteredGroups = groupsWithWorkspaceRoots.filter((group) => allowedProjectNames.has(group.projectName) || isProjectlessGroup(group))
  return orderGroupsByWorkspaceProjectOrder(filteredGroups, rootsState, duplicateLeafNames)
}

export function useDesktopState() {
  const projectGroups = ref<UiProjectGroup[]>([])
  const threadIndexRevision = ref(0)
  const sourceGroups = ref<UiProjectGroup[]>([])
  // Reading a conversation (including a child agent or archived thread) is not
  // evidence that it belongs to the interactive sidebar list.
  const threadSummaryById = ref<Record<string, UiThread>>({})
  const selectedThreadId = ref(loadSelectedThreadId())
  const persistedMessagesByThreadId = ref<Record<string, UiMessage[]>>({})
  const livePlanMessagesByThreadId = ref<Record<string, UiMessage[]>>({})
  const liveAgentMessagesByThreadId = ref<Record<string, UiMessage[]>>({})
  const liveReasoningTextByThreadId = ref<Record<string, string>>({})
  const liveCommandsByThreadId = ref<Record<string, UiMessage[]>>({})
  const liveFileChangeMessagesByThreadId = ref<Record<string, UiMessage[]>>({})
  const requestUserInputSummariesByThreadId = ref<Record<string, UiRequestUserInputSummary[]>>({})
  const planSummariesByThreadId = ref<Record<string, UiPlanSummary[]>>({})
  const planPersistenceWarning = ref('')
  let authoritativePlanSnapshots = false
  const fallbackPlanIdentities = new Set<string>()
  const planSnapshotVersions = new Map<string, { revision: number; lifecycle: UiPlanLifecycle }>()
  const agentProgressByThreadId = ref<Record<string, UiTurnProgress>>({})
  const notificationConnectionState = ref<UiNotificationConnectionState>('connecting')
  const inProgressById = ref<Record<string, boolean>>({})
  const agentProgressLoadPromiseByThreadId = new Map<string, Promise<void>>()
  const lastAgentProgressLoadAtByThreadId = new Map<string, number>()
  const agentProgressRetryStateByThreadId = new Map<string, { consecutiveFailures: number; nextRetryAt: number }>()
  const agentProgressLoadEpochByThreadId = new Map<string, number>()
  let agentProgressLoadGeneration = 0
  type FileAttachment = { label: string; path: string; fsPath: string }
  type QueuedMessage = {
    id: string
    text: string
    imageUrls: string[]
    skills: Array<{ name: string; path: string }>
    mentions?: UiThreadMention[]
    fileAttachments: FileAttachment[]
    collaborationMode: CollaborationModeKind
    speedMode?: SpeedMode
    model?: string
    reasoningEffort?: ReasoningEffort
    collaborationModeDeveloperInstructions?: string
    deliveryState?: 'claimed'
    claimedAtMs?: number
    turnId?: string
  }
  type PendingTurnRequest = {
    effort: ReasoningEffort | ''
    collaborationMode: CollaborationModeKind
    speedMode: SpeedMode
  }
  const queuedMessagesByThreadId = ref<Record<string, QueuedMessage[]>>({})
  const nativeThreadControls = createNativeThreadController()
  const pendingNativeSteers = new Set<string>()
  const queueProcessingByThreadId = ref<Record<string, boolean>>({})
  const queueRefreshTimerByThreadId = new Map<string, number>()
  const queueHandoffReleaseIdsByThreadId = ref<Record<string, string[]>>({})
  const queueHandoffReleaseTimerByThreadId = new Map<string, number>()
  let hasLoadedPersistedQueueState = false
  let persistedQueueLoadPromise: Promise<void> | null = null
  const eventUnreadByThreadId = ref<Record<string, boolean>>({})
  const availableModelIds = ref<string[]>([])
  const availableModelCapabilities = ref<Record<string, UiModelCapability>>({})
  const availableCollaborationModes = ref<CollaborationModeOption[]>([
    { value: 'default', label: 'Default' },
    { value: 'plan', label: 'Plan' },
  ])
  const selectedCollaborationModeByContext = ref<Record<string, CollaborationModeKind>>(
    loadSelectedCollaborationModeMap(),
  )
  const selectedModelIdByContext = ref<Record<string, string>>(loadSelectedModelMap())
  const threadModelPreferencesById = ref<ThreadModelPreferenceState>({})
  const newChatDefaultState = ref<NewChatDefaultState>({ version: 1, revision: 0, providers: {} })
  const selectedCollaborationMode = ref<CollaborationModeKind>(
    readSelectedCollaborationMode(selectedCollaborationModeByContext.value, selectedThreadId.value),
  )
  const selectedModelId = ref(readSelectedModel(selectedModelIdByContext.value, selectedThreadId.value))
  const selectedReasoningEffort = ref<ReasoningEffort | ''>('medium')
  const selectedSpeedMode = ref<SpeedMode>('standard')
  const newThreadDraftSpeedMode = ref<SpeedMode>('standard')
  const pendingSpeedWrites = ref<Record<string, boolean>>({})
  const selectedCodexPermissionMode = ref<CodexPermissionMode>(loadSelectedCodexPermissionMode())
  const activeProviderId = ref('')
  const codexCliMissingError = ref('')
  const readStateByThreadId = ref<Record<string, string>>(loadReadStateMap())
  const unreadCutoffIso = ref(loadUnreadCutoffIso())
  const projectOrder = ref<string[]>(loadProjectOrder())
  const projectDisplayNameById = ref<Record<string, string>>(loadProjectDisplayNames())
  const loadedVersionByThreadId = ref<Record<string, string>>({})
  const loadedMessagesByThreadId = ref<Record<string, boolean>>({})
  const threadHistoryStateById = ref<Record<string, ThreadHistoryState>>({})

  const fastModeSupportByModelId = ref<Record<string, boolean>>({})

  function isFastModeSupportedForModel(modelId: string): boolean {
    const normalizedModelId = modelId.trim()
    if (!normalizedModelId) return false
    const currentCapability = availableModelCapabilities.value[normalizedModelId]
    if (currentCapability) return currentCapability.supportsFastMode
    return fastModeSupportByModelId.value[normalizedModelId] === true
  }

  function serviceTierForSpeedMode(
    speedMode: SpeedMode | undefined,
    modelId: string,
  ): string | null | undefined {
    if (speedMode === 'fast') {
      if (!isFastModeSupportedForModel(modelId)) return null
      return availableModelCapabilities.value[modelId.trim()]?.fastServiceTier || 'fast'
    }
    if (speedMode === 'standard') return null
    return undefined
  }
  const hasMoreOlderMessagesByThreadId = ref<Record<string, boolean>>({})
  const loadingOlderMessagesByThreadId = ref<Record<string, boolean>>({})
  const resumedThreadById = ref<Record<string, boolean>>({})
  const activeWriterReadOnlyThreadIds = new Set<string>()
  const turnIndexByTurnIdByThreadId = ref<Record<string, Record<string, number>>>({})
  const turnSummaryByThreadId = ref<Record<string, TurnSummaryState>>({})
  const turnActivityByThreadId = ref<Record<string, TurnActivityState>>({})
  const runtimeNoticeStore = new RuntimeNoticeStore()
  const runtimeNoticesByThreadId = ref<Record<string, UiRuntimeNotice[]>>({})
  const turnErrorByThreadId = ref<Record<string, TurnErrorState>>({})
  const activeTurnIdByThreadId = ref<Record<string, string>>({})
  const interruptBlockedUntilPersistedByThreadId = ref<Record<string, boolean>>({})
  const threadListedByServerById = ref<Record<string, boolean>>({})
  const persistedUserMessageByThreadId = ref<Record<string, boolean>>({})
  const pendingServerRequestsByThreadId = ref<Record<string, UiServerRequest[]>>({})
  let pendingServerRequestsRevision = 0
  const pendingTurnRequestByThreadId = ref<Record<string, PendingTurnRequest>>({})
  const codexRateLimit = ref<UiRateLimitSnapshot | null>(null)
  const threadTokenUsageByThreadId = ref<Record<string, UiThreadTokenUsage>>(loadThreadTokenUsageMap())
  const terminalOpenByThreadId = ref<Record<string, boolean>>(loadThreadTerminalOpenMap())
  const threadModelProviderByThreadId = ref<Record<string, string>>({})

  const threadTitleById = ref<Record<string, string>>({})

  const installedSkills = ref<SkillInfo[]>([])
  const accountRateLimitSnapshots = ref<UiRateLimitSnapshot[]>([])

  const threadListWarning = ref('')
  const isLoadingThreads = ref(false)
  const isLoadingMessages = ref(false)
  const isSendingMessage = ref(false)
  const isInterruptingTurn = ref(false)
  const isUpdatingSpeedMode = computed(() => pendingSpeedWrites.value[selectedThreadId.value] === true)
  const isUpdatingPermissionMode = ref(false)
  const isUpdatingNewChatDefaults = ref(false)
  const isRollingBack = ref(false)
  const pendingNewThreadMessages = ref<UiMessage[]>([])
  const pendingNewThreadPreviewError = ref('')

  const error = ref('')
  const newChatDefaultsError = ref('')
  const isPolling = ref(false)
  const hasLoadedThreads = ref(false)

  function shouldReuseAttachedImageFromPrompt(promptText: string): boolean {
    const normalized = promptText.trim().toLowerCase()
    if (!normalized) return false
    return /\b(attached image|attached screenshot|save the attached|copy (the )?screenshot|save screenshot)\b/i.test(normalized)
  }

  function findLatestUserLocalImageUrl(threadId: string): string {
    const persisted = persistedMessagesByThreadId.value[threadId] ?? []
    for (let index = persisted.length - 1; index >= 0; index -= 1) {
      const message = persisted[index]
      if (message.role !== 'user' || !Array.isArray(message.images) || message.images.length === 0) continue
      for (let imageIndex = message.images.length - 1; imageIndex >= 0; imageIndex -= 1) {
        const imageUrl = message.images[imageIndex]?.trim() ?? ''
        if (!imageUrl) continue
        if (extractLocalImagePathFromUrl(imageUrl)) return imageUrl
      }
    }
    return ''
  }
  let stopNotificationStream: (() => void) | null = null
  let hasReceivedNotificationReady = false
  let runtimePollingStarted = false
  let bridgeRecoveryEnabled = false
  let pendingBridgeRecoveryForce = false
  let eventSyncTimer: number | null = null
  const terminalRuntimeRefreshThreadIds = new Set<string>()
  const latestRuntimeStateByThreadId = new Map<string, ThreadRuntimeState>()
  const terminalTurnAtMsByThreadId = new Map<string, Map<string, number>>()
  const runtimeStateLifecycleEpochByThreadId = new Map<string, number>()
  const lastAppliedRuntimeRequestByThreadId = new Map<string, number>()
  const runtimeRequestContextByState = new WeakMap<ThreadRuntimeState, {
    generation: number
    requestSequence: number
    lifecycleEpoch: number
  }>()
  const appliedRuntimeStateSnapshots = new WeakSet<ThreadRuntimeState>()
  let runtimeRequestGeneration = 0
  let runtimeRequestSequence = 0
  const optimisticTurnStartedAtByThreadId = new Map<string, number>()
  let rateLimitRefreshTimer: number | null = null
  const delayedTurnSyncTimerByThreadId = new Map<string, number>()
  const loadMessagePromiseByThreadId = new Map<string, Promise<void>>()
  const historyLoadRevisionByPromise = new WeakMap<Promise<void>, number>()
  const forcedMessageLoadPromiseByThreadId = new Map<string, Promise<void>>()
  const threadHistoryModeProbeByThreadId = new Map<string, Promise<ThreadHistoryMode>>()
  const paginatedTurnReconcileByKey = new Map<string, {
    promise: Promise<boolean>
    createdAt: number
    settled: boolean
  }>()
  const threadHistoryAccessOrderByThreadId = new Map<string, number>()
  let threadHistoryAccessSequence = 0
  let visibleMessageLoadOwnerThreadId = ''
  const historyMutationRevisionByThreadId = new Map<string, number>()
  let messageLoadGeneration = 0
  const deletedThreadIds = ref(new Set<string>())
  const deletingThreads = new Map<string, Promise<ThreadDeletionResult>>()
  const isThreadDeleted = (threadId: string) => deletedThreadIds.value.has(threadId)
  let refreshSkillsPromise: Promise<void> | null = null
  const modelCatalogPromiseByKey = new Map<string, Promise<UiModelCapability[]>>()
  let hasLoadedSkills = false
  let lastSkillsLoadAt = 0
  let lastSkillsLoadKey = ''
  let lastModelCatalogAt = 0
  let lastModelCatalogKey = ''
  let lastModelCatalog: UiModelCapability[] = []
  let rateLimitRefreshPromise: Promise<void> | null = null
  let pendingThreadsRefresh = false
  let pendingThreadsRefreshForce = false
  const pendingThreadMessageRefresh = new Set<string>()
  const pendingCompletedTurnReconciliationByThreadId = new Map<string, Set<string>>()
  const lastMessageLoadAtByThreadId = new Map<string, number>()
  const lastMessageLoadFailureAtByThreadId = new Map<string, number>()
  let hasHydratedWorkspaceRootsState = false
  const activeReasoningItemIdByThreadId = new Map<string, string>()
  let shouldAutoScrollOnNextAgentEvent = false
  const pendingTurnStartsById = new Map<string, TurnStartedInfo>()
  let hasPersistedCodexPermissionMode = hasStoredCodexPermissionMode()
  let composerInitializationPromise: Promise<void> | null = null
  let hasInitializedComposer = false
  let hasExplicitThreadSelection = false
  let modelSelectionRevision = 0
  let reasoningSelectionRevision = 0
  let permissionSelectionRevision = 0
  let selectionRevision = 0
  const collaborationSelectionRevisionByContext = new Map<string, number>()
  let hasLoadedThreadModelPreferences = false
  let hasLoadedThreadCollaborationPreferences = false
  let threadCollaborationPreferencesLoadPromise: Promise<void> | null = null
  let hasLoadedNewChatDefaults = false
  let newChatDefaultsLoadPromise: Promise<void> | null = null
  let newThreadSelectionInitialized = false
  const newThreadDraftModelId = ref('')
  let newThreadModelManuallySelected = false
  let newThreadReasoningManuallySelected = false
  const runtimeDefaultModelId = ref('')
  const runtimeDefaultReasoningEffort = ref<ReasoningEffort | ''>('')
  const threadModelPreferenceWriteChainById = new Map<string, Promise<void>>()
  const threadCollaborationPreferenceWriteChainById = new Map<string, Promise<void>>()
  const requestUserInputHistoryLoadByThreadId = new Map<string, Promise<void>>()
  const loadedRequestUserInputHistoryThreadIds = new Set<string>()
  const planSummaryHistoryLoadByThreadId = new Map<string, Promise<void>>()
  const loadedPlanSummaryHistoryThreadIds = new Set<string>()
  const respondingServerRequestKeys = new Set<string>()


  const allThreads = computed(() => flattenThreads(projectGroups.value))
  const activeNewChatDefaultPreference = computed<NewChatDefaultPreference>(() => (
    newChatDefaultState.value.providers[normalizeProviderContextId(activeProviderId.value)] ?? {}
  ))
  const newChatDefaultModelId = computed(() => activeNewChatDefaultPreference.value.model ?? '')
  const newChatDefaultReasoningEffort = computed<ReasoningEffort | ''>(() => (
    activeNewChatDefaultPreference.value.reasoningEffort ?? ''
  ))
  const selectedThread = computed(() => {
    const id = selectedThreadId.value
    const listed = allThreads.value.find(thread => thread.id === id)
    if (listed) return listed
    const summary = threadSummaryById.value[id]
    return summary ? {
      ...summary,
      title: threadTitleById.value[id] || summary.title,
      inProgress: inProgressById.value[id] === true,
    } : null
  })
  const selectedThreadTerminalOpen = computed(() => {
    const threadId = selectedThreadId.value
    return Boolean(threadId && terminalOpenByThreadId.value[threadId] === true)
  })
  const isSelectedThreadInterruptPending = computed(() => {
    const threadId = selectedThreadId.value
    if (!threadId) return false
    return interruptBlockedUntilPersistedByThreadId.value[threadId] === true
  })
  const selectedThreadServerRequests = computed<UiServerRequest[]>(() => {
    const rows: UiServerRequest[] = []
    const selected = selectedThreadId.value
    if (selected && Array.isArray(pendingServerRequestsByThreadId.value[selected])) {
      rows.push(...pendingServerRequestsByThreadId.value[selected])
    }
    if (Array.isArray(pendingServerRequestsByThreadId.value[GLOBAL_SERVER_REQUEST_SCOPE])) {
      rows.push(...pendingServerRequestsByThreadId.value[GLOBAL_SERVER_REQUEST_SCOPE])
    }
    return rows.sort((first, second) => first.receivedAtIso.localeCompare(second.receivedAtIso))
  })
  const selectedLiveOverlay = computed<UiLiveOverlay | null>(() => {
    const threadId = selectedThreadId.value
    if (!threadId) return null

    const turnProgress = agentProgressByThreadId.value[threadId] ?? null
    const isInProgress = inProgressById.value[threadId] === true || turnProgress?.status === 'running'
    const activity = isInProgress ? turnActivityByThreadId.value[threadId] : undefined
    const reasoningText = isInProgress
      ? (liveReasoningTextByThreadId.value[threadId] ?? '').trim()
      : ''
    const liveErrorText = (turnErrorByThreadId.value[threadId]?.message ?? '').trim()
    let latestPersistedTurnErrorText = ''
    if (!isInProgress && liveErrorText) {
      const persistedMessages = persistedMessagesByThreadId.value[threadId] ?? []
      for (let index = persistedMessages.length - 1; index >= 0; index -= 1) {
        const message = persistedMessages[index]
        if (message.messageType !== 'turnError') continue
        latestPersistedTurnErrorText = normalizeMessageText(message.text)
        break
      }
    }
    const errorText =
      !isInProgress && liveErrorText && latestPersistedTurnErrorText === liveErrorText
        ? ''
        : liveErrorText

    const hasAgentProgress = Boolean(turnProgress && (turnProgress.status === 'running' || turnProgress.agents.length > 0))
    const connectionState = notificationConnectionState.value
    const hasConnectionWarning = isInProgress && (connectionState === 'reconnecting' || connectionState === 'unavailable')
    const runtimeNotices = runtimeNoticesByThreadId.value[threadId] ?? []
    if (!activity && !reasoningText && !errorText && !hasAgentProgress && !hasConnectionWarning && runtimeNotices.length === 0) return null
    const activityModelDetails = (activity?.details ?? []).filter((detail) => (
      detail.startsWith('Model:') || detail.startsWith('Thinking:') || detail.startsWith('Speed:')
    ))
    const pendingTurn = pendingTurnRequestByThreadId.value[threadId]
    const mainModelDetails = activityModelDetails.length > 0
      ? activityModelDetails
      : buildPendingTurnDetails(
          readModelIdForThread(threadId),
          pendingTurn?.effort || readReasoningEffortForThread(threadId) || selectedReasoningEffort.value,
          pendingTurn?.collaborationMode ?? selectedCollaborationMode.value,
          pendingTurn?.speedMode ?? selectedSpeedMode.value,
        ).filter((detail) => detail.startsWith('Model:') || detail.startsWith('Thinking:') || detail.startsWith('Speed:'))
    return {
      runtimeNotices,
      activityLabel: activity?.label || (isInProgress ? THINKING_ACTIVITY_LABEL : 'Task status'),
      activityDetails: activity?.details ?? [],
      mainModelDetails,
      reasoningText,
      errorText,
      connectionState,
      turnProgress,
    }
  })
  const pendingNewThreadLiveOverlay = computed<UiLiveOverlay | null>(() => {
    if (pendingNewThreadMessages.value.length === 0) return null
    const details = buildPendingTurnDetails(
      readModelIdForThread(NEW_THREAD_COLLABORATION_MODE_CONTEXT),
      selectedReasoningEffort.value,
      selectedCollaborationMode.value,
      selectedSpeedMode.value,
    )
    return {
      activityLabel: THINKING_ACTIVITY_LABEL,
      activityDetails: details,
      mainModelDetails: details.filter((detail) => (
        detail.startsWith('Model:') || detail.startsWith('Thinking:') || detail.startsWith('Speed:')
      )),
      reasoningText: '',
      errorText: pendingNewThreadPreviewError.value,
      connectionState: notificationConnectionState.value,
      turnProgress: null,
    }
  })
  const codexQuota = computed<UiRateLimitSnapshot | null>(() => codexRateLimit.value)
  const selectedThreadTokenUsage = computed<UiThreadTokenUsage | null>(() => {
    const threadId = selectedThreadId.value
    if (!threadId) return null
    return threadTokenUsageByThreadId.value[threadId] ?? null
  })

  function serverRequestKey(requestId: UiServerRequest['id'], generation: number): string {
    return serverRequestIdentity(requestId, generation)
  }

  function setRequestUserInputSummariesForThread(
    threadId: string,
    summaries: UiRequestUserInputSummary[],
  ): void {
    requestUserInputSummariesByThreadId.value = summaries.length > 0
      ? { ...requestUserInputSummariesByThreadId.value, [threadId]: summaries }
      : omitKey(requestUserInputSummariesByThreadId.value, threadId)
  }

  function upsertRequestUserInputSummaryForThread(summary: UiRequestUserInputSummary): void {
    const current = requestUserInputSummariesByThreadId.value[summary.threadId] ?? []
    setRequestUserInputSummariesForThread(
      summary.threadId,
      upsertRequestUserInputSummary(current, summary),
    )
    loadedRequestUserInputHistoryThreadIds.add(summary.threadId)
  }

  async function loadRequestUserInputHistoryForThread(
    threadId: string,
    options: { force?: boolean } = {},
  ): Promise<void> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return
    if (options.force !== true && loadedRequestUserInputHistoryThreadIds.has(normalizedThreadId)) return
    const existing = requestUserInputHistoryLoadByThreadId.get(normalizedThreadId)
    if (existing) return await existing

    const load = getRequestUserInputHistory(normalizedThreadId)
      .then((summaries) => {
        setRequestUserInputSummariesForThread(normalizedThreadId, summaries)
        loadedRequestUserInputHistoryThreadIds.add(normalizedThreadId)
      })
      .catch(() => {
        // Question history is supplementary; the Codex thread remains usable when it is unavailable.
      })
      .finally(() => {
        if (requestUserInputHistoryLoadByThreadId.get(normalizedThreadId) === load) {
          requestUserInputHistoryLoadByThreadId.delete(normalizedThreadId)
        }
      })
    requestUserInputHistoryLoadByThreadId.set(normalizedThreadId, load)
    await load
  }

  function setPlanSummariesForThread(threadId: string, summaries: UiPlanSummary[]): void {
    planSummariesByThreadId.value = summaries.length > 0
      ? { ...planSummariesByThreadId.value, [threadId]: summaries }
      : omitKey(planSummariesByThreadId.value, threadId)
  }

  function upsertPlanSummaryForThread(summary: UiPlanSummary): void {
    const current = planSummariesByThreadId.value[summary.threadId] ?? []
    const existing = current.find((entry) => planIdentity(entry) === planIdentity(summary))
    if (
      existing
      && (
        existing.revision > summary.revision
        || (
          existing.revision === summary.revision
          && existing.updatedAtIso > summary.updatedAtIso
        )
      )
    ) return
    setPlanSummariesForThread(summary.threadId, upsertPlanSummary(current, summary))
  }

  async function loadPlanSummaryHistoryForThread(
    threadId: string,
    options: { force?: boolean } = {},
  ): Promise<void> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return
    if (options.force !== true && loadedPlanSummaryHistoryThreadIds.has(normalizedThreadId)) return
    const existing = planSummaryHistoryLoadByThreadId.get(normalizedThreadId)
    if (existing) return await existing

    const loadGeneration = messageLoadGeneration
    const load = getPlanSummaryHistory(normalizedThreadId)
      .then((summaries) => {
        if (loadGeneration !== messageLoadGeneration || isThreadDeleted(normalizedThreadId) || planSummaryHistoryLoadByThreadId.get(normalizedThreadId) !== load) return
        let merged = planSummariesByThreadId.value[normalizedThreadId] ?? []
        for (const summary of summaries) {
          const realtime = planSnapshotVersions.get(planIdentity(summary))
          if (realtime && realtime.revision >= summary.revision) continue
          const current = merged.find((entry) => planIdentity(entry) === planIdentity(summary))
          if (
            current
            && (
              current.revision > summary.revision
              || (current.revision === summary.revision && current.updatedAtIso > summary.updatedAtIso)
            )
          ) continue
          merged = upsertPlanSummary(merged, summary)
        }
        setPlanSummariesForThread(normalizedThreadId, merged)
        loadedPlanSummaryHistoryThreadIds.add(normalizedThreadId)
      })
      .catch(() => {
        // Plan summaries supplement native history; failure must not block the thread.
      })
      .finally(() => {
        if (planSummaryHistoryLoadByThreadId.get(normalizedThreadId) === load) {
          planSummaryHistoryLoadByThreadId.delete(normalizedThreadId)
        }
      })
    planSummaryHistoryLoadByThreadId.set(normalizedThreadId, load)
    await load
  }

  async function recordRequestUserInputSummary(
    request: UiServerRequest,
    status: 'answered' | 'unanswered',
    result?: unknown,
  ): Promise<void> {
    const summary = buildRequestUserInputSummary(request, status, result)
    if (!summary) return
    upsertRequestUserInputSummaryForThread(summary)
    if (status === 'answered') return
    try {
      const saved = await persistRequestUserInputSummary(summary)
      upsertRequestUserInputSummaryForThread(saved)
    } catch (unknownError) {
      error.value = unknownError instanceof Error
        ? unknownError.message
        : 'Planning question history could not be saved'
    }
  }

  const messages = computed<UiMessage[]>(() => {
    const threadId = selectedThreadId.value
    if (!threadId) return []

    const persisted = persistedMessagesByThreadId.value[threadId] ?? []
    const loadedTurnIds = new Set(persisted.map(message => message.turnId).filter(Boolean))
    const livePlan = (livePlanMessagesByThreadId.value[threadId] ?? []).filter(message => (
      message.plan?.lifecycle === 'live' || message.plan?.lifecycle === 'unconfirmed' || !loadedTurnIds.has(message.turnId)
    ))
    const livePlanIdentities = new Set(livePlan.map(message => planMessageIdentity(threadId, message)))
    const visiblePersisted = livePlanIdentities.size > 0
      ? persisted.filter((message) => !(
          message.messageType === 'plan'
          && Boolean(message.turnId?.trim())
          && livePlanIdentities.has(planMessageIdentity(threadId, message))
        ))
      : persisted
    const liveAgent = liveAgentMessagesByThreadId.value[threadId] ?? []
    const liveCommands = liveCommandsByThreadId.value[threadId] ?? []
    const liveFileChanges = liveFileChangeMessagesByThreadId.value[threadId] ?? []
    const timeline = orderedTimeline(visiblePersisted, [...liveCommands, ...liveFileChanges, ...liveAgent])
    const withQuestionHistory = mergeRequestUserInputSummaryMessages(
      timeline,
      requestUserInputSummariesByThreadId.value[threadId] ?? [],
    )
    const withPlanSummaries = mergePlanSummaryMessages(
      withQuestionHistory,
      (planSummariesByThreadId.value[threadId] ?? [])
        .filter((summary) => !livePlanIdentities.has(planIdentity(summary))),
    )
    const withLivePlans = mergeLivePlanMessagesIntoTimeline(withPlanSummaries, livePlan)
    const combined = withLivePlans

    const summary = turnSummaryByThreadId.value[threadId]
    if (!summary) return combined
    return insertTurnSummaryMessage(combined, summary)
  })
  const hasMoreOlderMessages = computed(() => {
    const threadId = selectedThreadId.value
    return threadId ? hasMoreOlderMessagesByThreadId.value[threadId] === true : false
  })
  const isLoadingOlderMessages = computed(() => {
    const threadId = selectedThreadId.value
    return threadId ? loadingOlderMessagesByThreadId.value[threadId] === true : false
  })

  function getFirstPersistedTurnId(threadId: string): string {
    const persisted = persistedMessagesByThreadId.value[threadId] ?? []
    for (const message of persisted) {
      const turnId = message.turnId?.trim() ?? ''
      if (turnId) return turnId
    }
    return ''
  }

  function readModelIdForThread(threadId: string): string {
    const contextId = toThreadContextId(threadId)
    if (contextId === NEW_THREAD_COLLABORATION_MODE_CONTEXT) {
      if (!selectedThreadId.value.trim()) return selectedModelId.value.trim()
      return newThreadDraftModelId.value || runtimeDefaultModelId.value
    }
    return readSelectedModel(selectedModelIdByContext.value, threadId).trim()
  }

  function readThreadModelPreference(threadId: string): ThreadModelPreference | null {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return null
    return threadModelPreferencesById.value[normalizedThreadId] ?? null
  }

  function readSpeedModeForThread(threadId: string): SpeedMode {
    return threadId.trim() ? readThreadModelPreference(threadId)?.speedMode ?? 'standard' : newThreadDraftSpeedMode.value
  }

  function hasCachedThreadModelSelection(threadId: string): boolean {
    const normalizedThreadId = threadId.trim()
    return Boolean(normalizedThreadId && normalizeStoredModelId(selectedModelIdByContext.value[normalizedThreadId]))
  }

  function readReasoningEffortForThread(threadId: string): ReasoningEffort | '' {
    return readThreadModelPreference(threadId)?.reasoningEffort || runtimeDefaultReasoningEffort.value
  }

  function cacheThreadModelPreference(threadId: string, preference: ThreadModelPreference): void {
    const normalizedThreadId = threadId.trim()
    const normalizedModelId = preference.model.trim()
    if (!normalizedThreadId || !normalizedModelId || !REASONING_EFFORT_OPTIONS.includes(preference.reasoningEffort)) return

    const normalizedPreference: ThreadModelPreference = {
      model: normalizedModelId,
      reasoningEffort: preference.reasoningEffort,
      ...((preference.speedMode ?? readThreadModelPreference(normalizedThreadId)?.speedMode) ? { speedMode: preference.speedMode ?? readThreadModelPreference(normalizedThreadId)?.speedMode } : {}),
    }
    threadModelPreferencesById.value = {
      ...threadModelPreferencesById.value,
      [normalizedThreadId]: normalizedPreference,
    }
    selectedModelIdByContext.value = {
      ...selectedModelIdByContext.value,
      [normalizedThreadId]: normalizedModelId,
    }
    ensureAvailableModelIds(normalizedModelId)
    saveSelectedModelMap(selectedModelIdByContext.value)

    if (selectedThreadId.value === normalizedThreadId) {
      selectedModelId.value = normalizedModelId
      selectedReasoningEffort.value = normalizedPreference.reasoningEffort
      selectedSpeedMode.value = normalizedPreference.speedMode ?? 'standard'
    }
  }

  function sameThreadModelPreference(
    first: ThreadModelPreference | null | undefined,
    second: ThreadModelPreference | null | undefined,
  ): boolean {
    return first?.model === second?.model && first?.reasoningEffort === second?.reasoningEffort && first?.speedMode === second?.speedMode
  }

  function queueThreadModelPreferenceWrite(threadId: string): Promise<void> {
    const normalizedThreadId = threadId.trim()
    const snapshot = readThreadModelPreference(normalizedThreadId)
    if (!normalizedThreadId || !snapshot) return Promise.resolve()

    const previous = threadModelPreferenceWriteChainById.get(normalizedThreadId) ?? Promise.resolve()
    const run = previous
      .catch(() => {})
      .then(async () => {
        const saved = await persistThreadModelPreference(normalizedThreadId, { model: snapshot.model, reasoningEffort: snapshot.reasoningEffort })
        if (sameThreadModelPreference(readThreadModelPreference(normalizedThreadId), snapshot)) {
          cacheThreadModelPreference(normalizedThreadId, { model: saved.model, reasoningEffort: saved.reasoningEffort })
        }
      })
      .catch((unknownError) => {
        error.value = unknownError instanceof Error
          ? unknownError.message
          : 'Failed to save the thread model preference'
      })
      .finally(() => {
        if (threadModelPreferenceWriteChainById.get(normalizedThreadId) === run) {
          threadModelPreferenceWriteChainById.delete(normalizedThreadId)
        }
      })
    threadModelPreferenceWriteChainById.set(normalizedThreadId, run)
    return run
  }

  function readProviderIdForThread(threadId: string): string {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return normalizeProviderContextId(activeProviderId.value)
    return normalizeProviderContextId(threadModelProviderByThreadId.value[normalizedThreadId] ?? activeProviderId.value)
  }

  function ensureAvailableModelIds(...modelIds: string[]): void {
    const nextModelIds = [...availableModelIds.value]
    for (const modelId of modelIds) {
      const normalizedModelId = modelId.trim()
      if (normalizedModelId && !nextModelIds.includes(normalizedModelId)) {
        nextModelIds.push(normalizedModelId)
      }
    }
    if (!areStringArraysEqual(availableModelIds.value, nextModelIds)) {
      availableModelIds.value = nextModelIds
    }
  }

  function readProviderCompatibleSelectedModel(modelId: string): string {
    const normalizedModelId = modelId.trim()
    if (availableModelIds.value.length === 0) return normalizedModelId
    if (normalizedModelId && availableModelIds.value.includes(normalizedModelId)) return normalizedModelId
    return availableModelIds.value[0] ?? ''
  }

  function resolveNewChatDefaultModelId(): string {
    const savedModelId = newChatDefaultModelId.value.trim()
    if (savedModelId && (availableModelIds.value.length === 0 || availableModelIds.value.includes(savedModelId))) {
      return savedModelId
    }
    const configuredModelId = runtimeDefaultModelId.value.trim()
    if (configuredModelId && (availableModelIds.value.length === 0 || availableModelIds.value.includes(configuredModelId))) {
      return configuredModelId
    }
    return availableModelIds.value[0] || savedModelId || configuredModelId
  }

  function resolveNewChatDefaultReasoningEffort(modelId: string = resolveNewChatDefaultModelId()): ReasoningEffort | '' {
    const requestedEffort = newChatDefaultReasoningEffort.value || runtimeDefaultReasoningEffort.value
    const capability = availableModelCapabilities.value[modelId.trim()]
    const supported = capability?.supportedReasoningEfforts ?? []
    if (supported.length === 0 || (requestedEffort && supported.includes(requestedEffort))) {
      return requestedEffort
    }
    return capability?.defaultReasoningEffort && supported.includes(capability.defaultReasoningEffort)
      ? capability.defaultReasoningEffort
      : supported[0] ?? ''
  }

  function resetNewThreadDraftToDefaults(): void {
    newThreadDraftSpeedMode.value = 'standard'
    newThreadSelectionInitialized = true
    newThreadModelManuallySelected = false
    newThreadReasoningManuallySelected = false
    newThreadDraftModelId.value = resolveNewChatDefaultModelId()
    if (selectedThreadId.value.trim()) return

    selectedSpeedMode.value = newThreadDraftSpeedMode.value
    selectedModelId.value = newThreadDraftModelId.value
    selectedReasoningEffort.value = resolveNewChatDefaultReasoningEffort(newThreadDraftModelId.value)
  }

  function reconcileSelectedReasoningEffort(modelId: string): boolean {
    const capability = availableModelCapabilities.value[modelId.trim()]
    const supported = capability?.supportedReasoningEfforts ?? []
    if (supported.length === 0 || supported.includes(selectedReasoningEffort.value as ReasoningEffort)) return false

    selectedReasoningEffort.value = capability.defaultReasoningEffort && supported.includes(capability.defaultReasoningEffort)
      ? capability.defaultReasoningEffort
      : supported[0] ?? ''
    return true
  }

  function setSelectedThreadId(nextThreadId: string, options: { persist?: boolean } = {}): void {
    if (isThreadDeleted(nextThreadId)) return
    if (selectedThreadId.value === nextThreadId) {
      if (nativeThreadControls.state.threadId !== nextThreadId) void nativeThreadControls.select(nextThreadId)
      return
    }
    const previousThreadId = selectedThreadId.value
    selectionRevision += 1
    selectedThreadId.value = nextThreadId
    if (options.persist !== false) {
      saveSelectedThreadId(nextThreadId)
    }
    const preference = readThreadModelPreference(nextThreadId)
    if (!nextThreadId.trim() && previousThreadId.trim()) {
      newThreadDraftSpeedMode.value = 'standard'
      newThreadSelectionInitialized = false
      newThreadDraftModelId.value = ''
      newThreadModelManuallySelected = false
      newThreadReasoningManuallySelected = false
    }
    const nextModelId = nextThreadId.trim()
      ? preference?.model ?? readModelIdForThread(nextThreadId)
      : newThreadDraftModelId.value || resolveNewChatDefaultModelId()
    selectedSpeedMode.value = readSpeedModeForThread(nextThreadId)
    selectedModelId.value = preference?.model ?? readProviderCompatibleSelectedModel(nextModelId)
    selectedReasoningEffort.value = preference?.reasoningEffort || resolveNewChatDefaultReasoningEffort() || selectedReasoningEffort.value
    reconcileSelectedReasoningEffort(selectedModelId.value)
    selectedCollaborationMode.value = readSelectedCollaborationMode(
      selectedCollaborationModeByContext.value,
      nextThreadId,
    )
    activeReasoningItemIdByThreadId.delete(nextThreadId)
    shouldAutoScrollOnNextAgentEvent = false
    void nativeThreadControls.select(nextThreadId)
  }

  function setSelectedModelIdForThread(
    threadId: string,
    modelId: string,
    options: { manual?: boolean } = {},
  ): void {
    const normalizedModelId = modelId.trim()
    if (options.manual !== false) modelSelectionRevision += 1
    const contextId = toThreadContextId(threadId)
    if (contextId === NEW_THREAD_COLLABORATION_MODE_CONTEXT) {
      newThreadDraftModelId.value = normalizedModelId
      if (options.manual !== false) newThreadModelManuallySelected = true
      if (!selectedThreadId.value.trim()) {
        selectedModelId.value = normalizedModelId
        ensureAvailableModelIds(normalizedModelId)
        reconcileSelectedReasoningEffort(normalizedModelId)
      }
      return
    }
    if (normalizedModelId) {
      const nextModelMap = cloneStringKeyedRecord(selectedModelIdByContext.value)
      nextModelMap[contextId] = normalizedModelId
      selectedModelIdByContext.value = nextModelMap
    } else {
      selectedModelIdByContext.value = omitStringKeyedRecordKey(selectedModelIdByContext.value, contextId)
    }
    if (contextId === toThreadContextId(selectedThreadId.value)) {
      selectedModelId.value = readModelIdForThread(selectedThreadId.value)
      ensureAvailableModelIds(selectedModelId.value)
      reconcileSelectedReasoningEffort(selectedModelId.value)
    } else {
      ensureAvailableModelIds(normalizedModelId)
    }
    saveSelectedModelMap(selectedModelIdByContext.value)
  }

  function setSelectedModelId(modelId: string, options: { manual?: boolean } = {}): void {
    setSelectedModelIdForThread(selectedThreadId.value, modelId, options)
  }

  function updateSelectedModelIdForThread(threadId: string, modelId: string): Promise<void> {
    setSelectedModelIdForThread(threadId, modelId)
    const normalizedThreadId = threadId.trim()
    if (toThreadContextId(threadId) === NEW_THREAD_COLLABORATION_MODE_CONTEXT) return Promise.resolve()

    const normalizedModelId = readModelIdForThread(normalizedThreadId)
    reconcileSelectedReasoningEffort(normalizedModelId)
    const reasoningEffort = selectedReasoningEffort.value || readReasoningEffortForThread(normalizedThreadId)
    if (!normalizedModelId || !reasoningEffort) return Promise.resolve()
    cacheThreadModelPreference(normalizedThreadId, {
      model: normalizedModelId,
      reasoningEffort,
    })
    return queueThreadModelPreferenceWrite(normalizedThreadId)
  }

  function setThreadModelId(threadId: string, modelId: string): void {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return

    const normalizedModelId = modelId.trim()
    if (normalizedModelId) {
      const nextModelMap = cloneStringKeyedRecord(selectedModelIdByContext.value)
      nextModelMap[normalizedThreadId] = normalizedModelId
      selectedModelIdByContext.value = nextModelMap
    } else {
      selectedModelIdByContext.value = omitStringKeyedRecordKey(selectedModelIdByContext.value, normalizedThreadId)
    }
    ensureAvailableModelIds(normalizedModelId)
    if (selectedThreadId.value === normalizedThreadId) {
      selectedModelId.value = readModelIdForThread(selectedThreadId.value)
    }
    saveSelectedModelMap(selectedModelIdByContext.value)
  }

  function setThreadModelProviderId(threadId: string, providerId: string): void {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return

    const normalizedProviderId = normalizeProviderContextId(providerId)
    if (normalizedProviderId) {
      threadModelProviderByThreadId.value = {
        ...threadModelProviderByThreadId.value,
        [normalizedThreadId]: normalizedProviderId,
      }
    } else if (threadModelProviderByThreadId.value[normalizedThreadId]) {
      threadModelProviderByThreadId.value = omitKey(threadModelProviderByThreadId.value, normalizedThreadId)
    }
  }

  function setThreadTokenUsage(threadId: string, usage: UiThreadTokenUsage | null): void {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return

    if (!usage) {
      if (!(normalizedThreadId in threadTokenUsageByThreadId.value)) return
      threadTokenUsageByThreadId.value = omitKey(threadTokenUsageByThreadId.value, normalizedThreadId)
      saveThreadTokenUsageMap(threadTokenUsageByThreadId.value)
      return
    }

    const current = threadTokenUsageByThreadId.value[normalizedThreadId]
    if (current && JSON.stringify(current) === JSON.stringify(usage)) return

    threadTokenUsageByThreadId.value = {
      ...threadTokenUsageByThreadId.value,
      [normalizedThreadId]: usage,
    }
    saveThreadTokenUsageMap(threadTokenUsageByThreadId.value)
  }

  function setSelectedCollaborationMode(mode: CollaborationModeKind): void {
    const nextMode: CollaborationModeKind = mode === 'plan' ? 'plan' : 'default'
    const contextId = toThreadContextId(selectedThreadId.value)
    const currentMode = readSelectedCollaborationMode(selectedCollaborationModeByContext.value, selectedThreadId.value)
    if (currentMode === nextMode && selectedCollaborationMode.value === nextMode) return
    collaborationSelectionRevisionByContext.set(contextId, (collaborationSelectionRevisionByContext.get(contextId) ?? 0) + 1)
    selectedCollaborationMode.value = nextMode
    selectedCollaborationModeByContext.value = writeSelectedCollaborationModeForContext(
      selectedCollaborationModeByContext.value,
      contextId,
      nextMode,
    )
    saveSelectedCollaborationModeMap(selectedCollaborationModeByContext.value)
    if (!isNewThreadContextId(contextId)) {
      void queueThreadCollaborationPreferenceWrite(contextId, nextMode)
    }
  }

  function setSelectedCollaborationModeForThread(
    threadId: string,
    mode: CollaborationModeKind,
    options: { persist?: boolean } = {},
  ): void {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return
    const nextMode = mode === 'plan' ? 'plan' : 'default'
    collaborationSelectionRevisionByContext.set(normalizedThreadId, (collaborationSelectionRevisionByContext.get(normalizedThreadId) ?? 0) + 1)
    selectedCollaborationModeByContext.value = writeSelectedCollaborationModeForContext(
      selectedCollaborationModeByContext.value,
      normalizedThreadId,
      nextMode,
    )
    if (normalizedThreadId === selectedThreadId.value) {
      selectedCollaborationMode.value = nextMode
    }
    saveSelectedCollaborationModeMap(selectedCollaborationModeByContext.value)
    if (options.persist !== false) {
      void queueThreadCollaborationPreferenceWrite(normalizedThreadId, nextMode)
    }
  }

  function applyThreadCollaborationPreferences(preferences: ThreadCollaborationPreferences): void {
    const next = createStringKeyedRecord<CollaborationModeKind>()
    for (const [threadId, mode] of Object.entries(preferences.modes)) {
      if (mode === 'plan') next[threadId] = 'plan'
    }
    selectedCollaborationModeByContext.value = next
    if (selectedThreadId.value.trim()) {
      selectedCollaborationMode.value = readSelectedCollaborationMode(next, selectedThreadId.value)
    }
    saveSelectedCollaborationModeMap(next)
  }

  async function queueThreadCollaborationPreferenceWrite(
    threadId: string,
    mode: CollaborationModeKind,
  ): Promise<void> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return
    const normalizedMode: CollaborationModeKind = mode === 'plan' ? 'plan' : 'default'
    const previous = threadCollaborationPreferenceWriteChainById.get(normalizedThreadId) ?? Promise.resolve()
    const run = previous
      .catch(() => {})
      .then(async () => {
        await patchThreadCollaborationPreferences({ modes: { [normalizedThreadId]: normalizedMode } })
      })
      .catch((unknownError) => {
        error.value = unknownError instanceof Error
          ? unknownError.message
          : 'Failed to save the thread collaboration preference'
      })
      .finally(() => {
        if (threadCollaborationPreferenceWriteChainById.get(normalizedThreadId) === run) {
          threadCollaborationPreferenceWriteChainById.delete(normalizedThreadId)
        }
      })
    threadCollaborationPreferenceWriteChainById.set(normalizedThreadId, run)
    await run
  }

  function setCodexRateLimit(nextSnapshot: UiRateLimitSnapshot | null): void {
    codexRateLimit.value = nextSnapshot
  }

  function setPendingTurnRequest(threadId: string, request: PendingTurnRequest): void {
    pendingTurnRequestByThreadId.value = {
      ...pendingTurnRequestByThreadId.value,
      [threadId]: request,
    }
  }

  function clearPendingTurnRequest(threadId: string): void {
    if (!pendingTurnRequestByThreadId.value[threadId]) return
    pendingTurnRequestByThreadId.value = omitKey(pendingTurnRequestByThreadId.value, threadId)
  }



  function setSelectedReasoningEffort(effort: ReasoningEffort | ''): void {
    if (effort && !REASONING_EFFORT_OPTIONS.includes(effort)) {
      return
    }
    reasoningSelectionRevision += 1
    selectedReasoningEffort.value = effort
  }

  function updateSelectedReasoningEffort(effort: ReasoningEffort | ''): Promise<void> {
    setSelectedReasoningEffort(effort)
    const threadId = selectedThreadId.value.trim()
    const model = readModelIdForThread(threadId)
    if (!threadId) {
      newThreadReasoningManuallySelected = true
      return Promise.resolve()
    }
    if (!model || !effort) return Promise.resolve()
    cacheThreadModelPreference(threadId, { model, reasoningEffort: effort })
    return queueThreadModelPreferenceWrite(threadId)
  }

  async function updateSelectedSpeedMode(mode: SpeedMode): Promise<void> {
    const nextMode: SpeedMode = mode === 'fast' ? 'fast' : 'standard'
    const threadId = selectedThreadId.value.trim()
    if (pendingSpeedWrites.value[threadId] || selectedSpeedMode.value === nextMode) return
    const model = readModelIdForThread(threadId)
    if (nextMode === 'fast' && !isFastModeSupportedForModel(model)) {
      error.value = 'Fast mode is not available for the selected model.'
      return
    }
    if (!threadId) {
      newThreadDraftSpeedMode.value = nextMode
      selectedSpeedMode.value = nextMode
      return
    }
    const reasoningEffort = selectedReasoningEffort.value || readReasoningEffortForThread(threadId)
    if (!model || !reasoningEffort) return
    const previousMode = readSpeedModeForThread(threadId)
    const snapshot = { model, reasoningEffort, speedMode: nextMode }
    pendingSpeedWrites.value = { ...pendingSpeedWrites.value, [threadId]: true }
    cacheThreadModelPreference(threadId, snapshot)
    error.value = ''
    try {
      await persistThreadSpeedMode(threadId, snapshot)
      // Replace the entry even on acknowledgement, invalidating reads started during this write.
      cacheThreadModelPreference(threadId, { ...readThreadModelPreference(threadId)!, speedMode: nextMode })
    } catch (unknownError) {
      cacheThreadModelPreference(threadId, { ...readThreadModelPreference(threadId)!, speedMode: previousMode })
      error.value = unknownError instanceof Error ? unknownError.message : 'Failed to save thread speed'
    } finally {
      const next = { ...pendingSpeedWrites.value }
      delete next[threadId]
      pendingSpeedWrites.value = next
    }
  }

  async function refreshCodexRuntimeConfig(): Promise<void> {
    const requestRevision = permissionSelectionRevision
    try {
      const currentConfig = await getCodexRuntimeConfig()
      if (requestRevision !== permissionSelectionRevision) return
      if (!hasPersistedCodexPermissionMode) {
        selectedCodexPermissionMode.value = codexRuntimeConfigToPermissionMode(currentConfig)
        return
      }

      if (!runtimeConfigMatchesPermissionMode(currentConfig, selectedCodexPermissionMode.value)) {
        await setCodexRuntimeConfig(codexPermissionModeToRuntimeConfig(selectedCodexPermissionMode.value))
      }
    } catch {
      // Runtime config is best-effort; chat can still work with the server's current defaults.
    }
  }

  async function updateSelectedCodexPermissionMode(mode: CodexPermissionMode): Promise<void> {
    const nextMode = normalizeCodexPermissionMode(mode) ?? 'full-access'
    if (isUpdatingPermissionMode.value || selectedCodexPermissionMode.value === nextMode) {
      return
    }

    permissionSelectionRevision += 1
    const previousMode = selectedCodexPermissionMode.value
    const previousHadPersistedMode = hasPersistedCodexPermissionMode
    selectedCodexPermissionMode.value = nextMode
    saveSelectedCodexPermissionMode(nextMode)
    hasPersistedCodexPermissionMode = true
    isUpdatingPermissionMode.value = true
    error.value = ''

    try {
      await setCodexRuntimeConfig(codexPermissionModeToRuntimeConfig(nextMode))
    } catch (unknownError) {
      selectedCodexPermissionMode.value = previousMode
      hasPersistedCodexPermissionMode = previousHadPersistedMode
      if (previousHadPersistedMode) {
        saveSelectedCodexPermissionMode(previousMode)
      } else {
        clearSelectedCodexPermissionMode()
      }
      error.value = unknownError instanceof Error ? unknownError.message : 'Failed to update Codex permissions'
    } finally {
      isUpdatingPermissionMode.value = false
    }
  }

  async function refreshCollaborationModes(): Promise<void> {
    try {
      const modes = await getAvailableCollaborationModes()
      availableCollaborationModes.value = modes
      if (!modes.some((mode) => mode.value === selectedCollaborationMode.value)) {
        setSelectedCollaborationMode('default')
      }
    } catch {
      // Keep the last known collaboration mode choices on transient failures.
    }
  }

  function buildPendingTurnDetails(
    modelId: string,
    effort: ReasoningEffort | '',
    collaborationMode: CollaborationModeKind = selectedCollaborationMode.value,
    speedMode: SpeedMode = selectedSpeedMode.value,
  ): string[] {
    const modelLabel = modelId.trim() || 'default'
    const effortLabel = effort || 'default'
    const modeLabel = collaborationMode === 'plan' ? 'Plan' : 'Default'
    const speedLabel = serviceTierForSpeedMode(speedMode, modelId) ? 'Fast' : 'Standard'
    return [`Mode: ${modeLabel}`, `Model: ${modelLabel}`, `Thinking: ${effortLabel}`, `Speed: ${speedLabel}`]
  }

  async function loadAvailableModelCatalog(options: {
    includeProviderModels: boolean
    requireProviderModels: boolean
    providerId?: string
    fallbackModelIds?: string[]
  }): Promise<UiModelCapability[]> {
    const key = JSON.stringify([
      options.includeProviderModels,
      options.requireProviderModels,
      options.providerId?.trim() ?? '',
      options.fallbackModelIds ?? [],
    ])
    if (
      key === lastModelCatalogKey
      && Date.now() - lastModelCatalogAt < RECENT_MODEL_CATALOG_REUSE_MS
    ) {
      return lastModelCatalog
    }

    const pending = modelCatalogPromiseByKey.get(key)
    if (pending) return await pending

    const request = getAvailableModels(options)
      .then((models) => {
        const nextFastModeSupportByModelId = { ...fastModeSupportByModelId.value }
        for (const model of models) {
          nextFastModeSupportByModelId[model.id] = model.supportsFastMode
        }
        fastModeSupportByModelId.value = nextFastModeSupportByModelId
        lastModelCatalog = models
        lastModelCatalogKey = key
        lastModelCatalogAt = Date.now()
        return models
      })
      .finally(() => {
        modelCatalogPromiseByKey.delete(key)
      })
    modelCatalogPromiseByKey.set(key, request)
    return await request
  }

  async function loadThreadModelPreferencesIfNeeded(): Promise<void> {
    if (hasLoadedThreadModelPreferences) return
    const preferencesAtRequest = threadModelPreferencesById.value
    let persisted: ThreadModelPreferenceState
    try {
      persisted = await getThreadModelPreferences()
    } catch (unknownError) {
      error.value = unknownError instanceof Error
        ? unknownError.message
        : 'Failed to load thread model preferences'
      return
    }
    // A user can change the composer before the startup preference read returns.
    // Cache entries are replaced immutably, so preserve any entry touched since this read began.
    persisted = { ...persisted }
    for (const [threadId, preference] of Object.entries(threadModelPreferencesById.value)) {
      if (preference !== preferencesAtRequest[threadId] || pendingSpeedWrites.value[threadId]) persisted[threadId] = preference
    }
    threadModelPreferencesById.value = persisted

    const nextModelMap = createStringKeyedRecord<string>()
    for (const [contextId, modelId] of Object.entries(selectedModelIdByContext.value)) {
      if (
        contextId !== NEW_THREAD_COLLABORATION_MODE_CONTEXT
        && !contextId.startsWith(NEW_THREAD_PROVIDER_MODEL_CONTEXT_PREFIX)
      ) {
        nextModelMap[contextId] = modelId
      }
    }
    for (const [threadId, preference] of Object.entries(persisted)) {
      nextModelMap[threadId] = preference.model
    }
    ensureAvailableModelIds(...Object.values(persisted).map((preference) => preference.model))
    selectedModelIdByContext.value = nextModelMap
    saveSelectedModelMap(nextModelMap)

    const selectedPreference = readThreadModelPreference(selectedThreadId.value)
    if (selectedPreference) {
      selectedModelId.value = selectedPreference.model
      selectedReasoningEffort.value = selectedPreference.reasoningEffort
    }
    selectedSpeedMode.value = readSpeedModeForThread(selectedThreadId.value)
    hasLoadedThreadModelPreferences = true
  }

  async function loadThreadCollaborationPreferencesIfNeeded(force = false): Promise<void> {
    if (hasLoadedThreadCollaborationPreferences && !force) return
    if (threadCollaborationPreferencesLoadPromise) {
      await threadCollaborationPreferencesLoadPromise
      return
    }

    const revisionsAtRequest = new Map(collaborationSelectionRevisionByContext)
    const load = (async () => {
      try {
        let preferences = await getThreadCollaborationPreferences()
        if (!preferences.persisted) {
          const migrationModes: Record<string, CollaborationModeKind> = {}
          for (const [contextId, mode] of Object.entries(selectedCollaborationModeByContext.value)) {
            if (!isNewThreadContextId(contextId) && !contextId.startsWith(NEW_THREAD_PROVIDER_MODEL_CONTEXT_PREFIX) && mode === 'plan') {
              migrationModes[contextId] = 'plan'
            }
          }
          if (Object.keys(migrationModes).length > 0) {
            preferences = (await patchThreadCollaborationPreferences({
              initializeOnly: true,
              modes: migrationModes,
            })).preferences
          }
        }
        const modes = { ...preferences.modes }
        for (const [contextId, revision] of collaborationSelectionRevisionByContext) {
          if (!isNewThreadContextId(contextId) && revision !== revisionsAtRequest.get(contextId)) {
            if (readSelectedCollaborationMode(selectedCollaborationModeByContext.value, contextId) === 'plan') modes[contextId] = 'plan'
            else delete modes[contextId]
          }
        }
        applyThreadCollaborationPreferences({ ...preferences, modes })
        hasLoadedThreadCollaborationPreferences = true
      } catch {
        // Keep the local cache usable while the supplementary preference endpoint is unavailable.
      }
    })().finally(() => {
      if (threadCollaborationPreferencesLoadPromise === load) {
        threadCollaborationPreferencesLoadPromise = null
      }
    })
    threadCollaborationPreferencesLoadPromise = load
    await load
  }

  async function loadNewChatDefaultsIfNeeded(): Promise<void> {
    if (hasLoadedNewChatDefaults) return
    if (newChatDefaultsLoadPromise) {
      await newChatDefaultsLoadPromise
      return
    }

    newChatDefaultsLoadPromise = (async () => {
      try {
        newChatDefaultState.value = await getNewChatDefaults()
        newChatDefaultsError.value = ''
        hasLoadedNewChatDefaults = true
      } catch (unknownError) {
        newChatDefaultsError.value = unknownError instanceof Error
          ? unknownError.message
          : 'Failed to load new chat defaults'
      }
    })().finally(() => {
      newChatDefaultsLoadPromise = null
    })
    await newChatDefaultsLoadPromise
  }

  async function updateNewChatDefaults(patch: Omit<NewChatDefaultPatch, 'providerId'>): Promise<void> {
    if (isUpdatingNewChatDefaults.value) return
    const providerId = normalizeProviderContextId(activeProviderId.value)
    isUpdatingNewChatDefaults.value = true
    newChatDefaultsError.value = ''
    try {
      newChatDefaultState.value = await patchNewChatDefaults({ providerId, ...patch })
      hasLoadedNewChatDefaults = true

      if (!selectedThreadId.value.trim()) {
        if (Object.prototype.hasOwnProperty.call(patch, 'model') && !newThreadModelManuallySelected) {
          newThreadDraftModelId.value = resolveNewChatDefaultModelId()
          selectedModelId.value = newThreadDraftModelId.value
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'reasoningEffort') && !newThreadReasoningManuallySelected) {
          selectedReasoningEffort.value = resolveNewChatDefaultReasoningEffort(selectedModelId.value)
        }
        reconcileSelectedReasoningEffort(selectedModelId.value)
      }
    } catch (unknownError) {
      newChatDefaultsError.value = unknownError instanceof Error
        ? unknownError.message
        : 'Failed to update new chat defaults'
    } finally {
      isUpdatingNewChatDefaults.value = false
    }
  }

  async function refreshModelPreferences(options?: { providerChanged?: boolean; includeProviderModels?: boolean }): Promise<void> {
    const selectedThreadAtRequest = selectedThreadId.value
    const selectionAtRequest = selectionRevision
    const modelRevisionAtRequest = modelSelectionRevision
    const reasoningRevisionAtRequest = reasoningSelectionRevision
    codexCliMissingError.value = ''
    try {
      const currentConfig = await getCurrentModelConfig()
      const normalizedConfiguredModelId = currentConfig.model.trim()
      runtimeDefaultModelId.value = normalizedConfiguredModelId
      runtimeDefaultReasoningEffort.value = currentConfig.reasoningEffort
      const normalizedProviderId = normalizeProviderContextId(currentConfig.providerId)
      activeProviderId.value = normalizedProviderId
      const targetProviderId = readProviderIdForThread(selectedThreadId.value)
      const isProviderBacked = targetProviderId !== 'codex'
      const isNewThreadContext = selectedThreadId.value.trim().length === 0
      const fallbackModelIds = isProviderBacked && targetProviderId === normalizedProviderId
        ? [...new Set([
            isNewThreadContext
              ? newChatDefaultModelId.value
              : readThreadModelPreference(selectedThreadId.value)?.model || readModelIdForThread(selectedThreadId.value),
            normalizedConfiguredModelId,
          ].map((modelId) => modelId.trim()).filter(Boolean))]
        : []
      if (isNewThreadContext && options?.providerChanged) {
        newThreadSelectionInitialized = false
        newThreadDraftModelId.value = ''
        newThreadModelManuallySelected = false
        newThreadReasoningManuallySelected = false
      }
      const models = await loadAvailableModelCatalog({
        includeProviderModels: isProviderBacked || options?.includeProviderModels !== false,
        requireProviderModels: isProviderBacked,
        providerId: isProviderBacked ? targetProviderId : undefined,
        ...(fallbackModelIds.length > 0 ? { fallbackModelIds } : {}),
      })
      if (selectedThreadId.value !== selectedThreadAtRequest || selectionRevision !== selectionAtRequest) return
      // Catalog loading can finish after a manual selection; read the current preference now.
      const selectedThreadPreference = readThreadModelPreference(selectedThreadId.value)
      const normalizedSelectedModelId = isNewThreadContext && !newThreadSelectionInitialized && !newThreadModelManuallySelected
        ? newChatDefaultModelId.value || normalizedConfiguredModelId
        : selectedThreadPreference?.model ?? readModelIdForThread(selectedThreadId.value)
      const modelIds = models.map((model) => model.id)
      availableModelCapabilities.value = Object.fromEntries(models.map((model) => [model.id, model]))
      const providerModelContextId = toProviderModelContextId(targetProviderId)
      const providerScopedModelId = providerModelContextId
        ? normalizeStoredModelId(selectedModelIdByContext.value[providerModelContextId])
        : ''
      const nextModelIds = [...modelIds]
      if (modelSelectionRevision !== modelRevisionAtRequest && normalizedSelectedModelId && !nextModelIds.includes(normalizedSelectedModelId)) {
        nextModelIds.push(normalizedSelectedModelId)
      }
      if (selectedThreadPreference?.model && !nextModelIds.includes(selectedThreadPreference.model)) {
        nextModelIds.push(selectedThreadPreference.model)
      }
      if (
        !options?.providerChanged
        && isProviderBacked
        && targetProviderId === normalizedProviderId
        && normalizedConfiguredModelId
        && !nextModelIds.includes(normalizedConfiguredModelId)
      ) {
        nextModelIds.push(normalizedConfiguredModelId)
      }
      availableModelIds.value = nextModelIds

      const currentModelInNewList = normalizedSelectedModelId && nextModelIds.includes(normalizedSelectedModelId)
      if (!normalizedSelectedModelId || !currentModelInNewList || options?.providerChanged) {
        if (isNewThreadContext && !newThreadModelManuallySelected) {
          setSelectedModelId(resolveNewChatDefaultModelId(), { manual: false })
        } else if (options?.providerChanged && nextModelIds.length > 0) {
          if (providerScopedModelId && modelIds.includes(providerScopedModelId)) {
            setSelectedModelId(providerScopedModelId, { manual: false })
          } else if (targetProviderId === normalizedProviderId && normalizedConfiguredModelId && nextModelIds.includes(normalizedConfiguredModelId)) {
            setSelectedModelId(normalizedConfiguredModelId, { manual: false })
          } else {
            setSelectedModelId(nextModelIds[0], { manual: false })
          }
        } else if (targetProviderId === normalizedProviderId && normalizedConfiguredModelId && nextModelIds.includes(normalizedConfiguredModelId)) {
          setSelectedModelId(currentConfig.model, { manual: false })
        } else if (nextModelIds.length > 0) {
          setSelectedModelId(nextModelIds[0], { manual: false })
        } else {
          setSelectedModelId('', { manual: false })
        }
      } else if (selectedModelId.value.trim() !== normalizedSelectedModelId) {
        setSelectedModelId(normalizedSelectedModelId, { manual: false })
      }
      if (!isNewThreadContext && providerModelContextId && selectedModelId.value.trim().length > 0) {
        const nextModelMap = cloneStringKeyedRecord(selectedModelIdByContext.value)
        nextModelMap[providerModelContextId] = selectedModelId.value.trim()
        const activeProviderModelContextId = toProviderModelContextId(normalizedProviderId)
        if (
          activeProviderModelContextId
          && activeProviderModelContextId !== providerModelContextId
          && normalizedConfiguredModelId
        ) {
          nextModelMap[activeProviderModelContextId] = normalizedConfiguredModelId
        }
        selectedModelIdByContext.value = nextModelMap
        saveSelectedModelMap(selectedModelIdByContext.value)
      }

      if (reasoningSelectionRevision !== reasoningRevisionAtRequest) {
        // Keep a choice made while config/catalog requests were in flight.
      } else if (selectedThreadPreference) {
        selectedReasoningEffort.value = selectedThreadPreference.reasoningEffort
      } else if (isNewThreadContext && !newThreadReasoningManuallySelected) {
        selectedReasoningEffort.value = resolveNewChatDefaultReasoningEffort(selectedModelId.value)
      } else if (
        currentConfig.reasoningEffort
        && REASONING_EFFORT_OPTIONS.includes(currentConfig.reasoningEffort)
        && !isNewThreadContext
      ) {
        selectedReasoningEffort.value = currentConfig.reasoningEffort
      }
      reconcileSelectedReasoningEffort(selectedModelId.value)
      if (isNewThreadContext) {
        newThreadSelectionInitialized = true
      }
    } catch (unknownError) {
      if (isCodexCliMissingError(unknownError)) {
        codexCliMissingError.value = CODEX_CLI_MISSING_MESSAGE
      } else {
        codexCliMissingError.value = ''
      }
      // Keep chat UI usable even if model metadata is temporarily unavailable.
    }
  }

  async function refreshRateLimits(): Promise<void> {
    if (rateLimitRefreshPromise) {
      await rateLimitRefreshPromise
      return
    }

    rateLimitRefreshPromise = (async () => {
      try {
        const snapshot = await getAccountRateLimits()
        setCodexRateLimit(snapshot)
        accountRateLimitSnapshots.value = snapshot ? [snapshot] : []
      } catch {
        // Keep the last known rate-limit state if the endpoint is temporarily unavailable.
      } finally {
        rateLimitRefreshPromise = null
      }
    })()

    await rateLimitRefreshPromise
  }

  function scheduleRateLimitRefresh(): void {
    if (typeof window === 'undefined') {
      void refreshRateLimits()
      return
    }

    if (rateLimitRefreshTimer !== null) {
      window.clearTimeout(rateLimitRefreshTimer)
    }

    rateLimitRefreshTimer = window.setTimeout(() => {
      rateLimitRefreshTimer = null
      void refreshRateLimits()
    }, RATE_LIMIT_REFRESH_DEBOUNCE_MS)
  }

  function clearDelayedTurnSync(threadId: string): void {
    if (!threadId || typeof window === 'undefined') return
    const timerId = delayedTurnSyncTimerByThreadId.get(threadId)
    if (timerId === undefined) return
    window.clearTimeout(timerId)
    delayedTurnSyncTimerByThreadId.delete(threadId)
  }

  function scheduleDelayedTurnSync(threadId: string): void {
    if (!threadId || typeof window === 'undefined') return
    clearDelayedTurnSync(threadId)
    const timerId = window.setTimeout(() => {
      delayedTurnSyncTimerByThreadId.delete(threadId)
      pendingThreadMessageRefresh.add(threadId)
      void syncFromNotifications()
    }, TURN_START_FOLLOW_UP_SYNC_DELAY_MS)
    delayedTurnSyncTimerByThreadId.set(threadId, timerId)
  }

  function applyCachedTitlesToGroups(groups: UiProjectGroup[]): UiProjectGroup[] {
    const titles = threadTitleById.value
    if (Object.keys(titles).length === 0) return groups
    return groups.map((group) => ({
      projectName: group.projectName,
      threads: group.threads.map((thread) => {
        const cached = titles[thread.id]
        return cached ? { ...thread, title: cached } : thread
      }),
    }))
  }

  function getThreadPendingRequests(threadId: string): UiServerRequest[] {
    if (!threadId) return []
    return Array.isArray(pendingServerRequestsByThreadId.value[threadId])
      ? pendingServerRequestsByThreadId.value[threadId]
      : []
  }

  function isApprovalRequestMethod(method: string): boolean {
    return (
      method === 'item/commandExecution/requestApproval' ||
      method === 'item/fileChange/requestApproval' ||
      method === 'item/permissions/requestApproval' ||
      method === 'execCommandApproval' ||
      method === 'applyPatchApproval'
    )
  }

  function readPendingRequestState(requests: UiServerRequest[]): UiPendingRequestState | null {
    if (requests.some((request) => isApprovalRequestMethod(request.method))) {
      return 'approval'
    }
    return requests.some(isBlockingServerRequest) ? 'response' : null
  }

  function applyThreadFlags(): void {
    const withTitles = applyCachedTitlesToGroups(sourceGroups.value)
    const flaggedGroups: UiProjectGroup[] = withTitles.map((group) => ({
      projectName: group.projectName,
      threads: group.threads.map((thread) => {
        const inProgress = inProgressById.value[thread.id] === true
        const pendingRequestState = readPendingRequestState(getThreadPendingRequests(thread.id))
        const isSelected = selectedThreadId.value === thread.id
        const unreadByEvent = eventUnreadByThreadId.value[thread.id] === true
        const unreadByTime = isThreadUnreadByLastRead(
          thread.updatedAtIso,
          readStateByThreadId.value[thread.id],
          unreadCutoffIso.value,
        )
        const unread = !isSelected && !inProgress && (unreadByEvent || unreadByTime)

        return {
          ...thread,
          inProgress,
          unread,
          pendingRequestState,
        }
      }),
    }))
    projectGroups.value = mergeThreadGroups(projectGroups.value, flaggedGroups)
  }

  function insertOptimisticThread(threadId: string, cwd: string, firstMessageText: string, historyMode: ThreadHistoryMode = 'legacy'): void {
    const nowIso = new Date().toISOString()
    const normalizedCwd = normalizePathForUi(cwd)
    const projectName = toProjectName(normalizedCwd)
    const nextThread: UiThread = {
      id: threadId,
      title: toOptimisticThreadTitle(firstMessageText),
      projectName,
      cwd: normalizedCwd,
      hasWorktree: normalizedCwd.includes('/.codex/worktrees/') || normalizedCwd.includes('/.git/worktrees/'),
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      preview: firstMessageText,
      unread: false,
      inProgress: false,
      historyMode,
    }

    const existingGroupIndex = sourceGroups.value.findIndex((group) => group.projectName === projectName)
    if (existingGroupIndex >= 0) {
      const existingGroup = sourceGroups.value[existingGroupIndex]
      const remainingThreads = existingGroup.threads.filter((thread) => thread.id !== threadId)
      const nextGroup: UiProjectGroup = {
        projectName,
        threads: [nextThread, ...remainingThreads],
      }
      const nextGroups = [...sourceGroups.value]
      nextGroups.splice(existingGroupIndex, 1, nextGroup)
      sourceGroups.value = nextGroups
    } else {
      sourceGroups.value = [{ projectName, threads: [nextThread] }, ...sourceGroups.value]
    }

    const nextProjectOrder = mergeProjectOrder(projectOrder.value, sourceGroups.value)
    if (!areStringArraysEqual(projectOrder.value, nextProjectOrder)) {
      projectOrder.value = nextProjectOrder
      saveProjectOrder(projectOrder.value)
    }
    applyThreadFlags()
  }

  function pruneThreadScopedState(flatThreads: UiThread[]): void {
    const activeThreadIds = new Set(flatThreads.map((thread) => thread.id))
    const currentThreadId = selectedThreadId.value.trim()
    if (currentThreadId) {
      activeThreadIds.add(currentThreadId)
    }
    for (const [threadId, running] of Object.entries(inProgressById.value)) {
      if (running && !isThreadDeleted(threadId)) activeThreadIds.add(threadId)
    }
    for (const [threadId, queue] of Object.entries(queuedMessagesByThreadId.value)) {
      if (queue.length && !isThreadDeleted(threadId)) activeThreadIds.add(threadId)
    }
    for (const threadId of loadMessagePromiseByThreadId.keys()) {
      if (!isThreadDeleted(threadId)) activeThreadIds.add(threadId)
    }
    for (const threadId of latestRuntimeStateByThreadId.keys()) {
      if (!activeThreadIds.has(threadId)) latestRuntimeStateByThreadId.delete(threadId)
    }
    for (const threadId of terminalTurnAtMsByThreadId.keys()) {
      if (!activeThreadIds.has(threadId)) terminalTurnAtMsByThreadId.delete(threadId)
    }
    for (const threadId of runtimeStateLifecycleEpochByThreadId.keys()) {
      if (!activeThreadIds.has(threadId)) runtimeStateLifecycleEpochByThreadId.delete(threadId)
    }
    for (const threadId of lastAppliedRuntimeRequestByThreadId.keys()) {
      if (!activeThreadIds.has(threadId)) lastAppliedRuntimeRequestByThreadId.delete(threadId)
    }
    for (const threadId of optimisticTurnStartedAtByThreadId.keys()) {
      if (!activeThreadIds.has(threadId)) optimisticTurnStartedAtByThreadId.delete(threadId)
    }
    for (const key of paginatedTurnReconcileByKey.keys()) {
      const separatorIndex = key.indexOf('\u0000')
      const threadId = separatorIndex >= 0 ? key.slice(0, separatorIndex) : key
      if (!activeThreadIds.has(threadId)) paginatedTurnReconcileByKey.delete(key)
    }
    for (const threadId of threadHistoryAccessOrderByThreadId.keys()) {
      if (!activeThreadIds.has(threadId)) threadHistoryAccessOrderByThreadId.delete(threadId)
    }
    const nextSelectedModelMap = pruneThreadContextStateMap(selectedModelIdByContext.value, activeThreadIds)
    if (nextSelectedModelMap !== selectedModelIdByContext.value) {
      selectedModelIdByContext.value = nextSelectedModelMap
      selectedModelId.value = readProviderCompatibleSelectedModel(readModelIdForThread(selectedThreadId.value))
      saveSelectedModelMap(nextSelectedModelMap)
    }
    const nextReadState = pruneThreadStateMap(readStateByThreadId.value, activeThreadIds)
    if (nextReadState !== readStateByThreadId.value) {
      readStateByThreadId.value = nextReadState
      saveReadStateMap(nextReadState)
    }
    loadedMessagesByThreadId.value = pruneThreadStateMap(loadedMessagesByThreadId.value, activeThreadIds)
    loadedVersionByThreadId.value = pruneThreadStateMap(loadedVersionByThreadId.value, activeThreadIds)
    threadHistoryStateById.value = pruneThreadStateMap(threadHistoryStateById.value, activeThreadIds)
    threadSummaryById.value = pruneThreadStateMap(threadSummaryById.value, activeThreadIds)
    hasMoreOlderMessagesByThreadId.value = pruneThreadStateMap(hasMoreOlderMessagesByThreadId.value, activeThreadIds)
    loadingOlderMessagesByThreadId.value = pruneThreadStateMap(loadingOlderMessagesByThreadId.value, activeThreadIds)
    resumedThreadById.value = pruneThreadStateMap(resumedThreadById.value, activeThreadIds)
    for (const threadId of activeWriterReadOnlyThreadIds) {
      if (!activeThreadIds.has(threadId)) activeWriterReadOnlyThreadIds.delete(threadId)
    }
    turnIndexByTurnIdByThreadId.value = pruneThreadStateMap(turnIndexByTurnIdByThreadId.value, activeThreadIds)
    persistedMessagesByThreadId.value = pruneThreadStateMap(persistedMessagesByThreadId.value, activeThreadIds)
    requestUserInputSummariesByThreadId.value = pruneThreadStateMap(
      requestUserInputSummariesByThreadId.value,
      activeThreadIds,
    )
    for (const threadId of loadedRequestUserInputHistoryThreadIds) {
      if (!activeThreadIds.has(threadId)) loadedRequestUserInputHistoryThreadIds.delete(threadId)
    }
    liveAgentMessagesByThreadId.value = pruneThreadStateMap(liveAgentMessagesByThreadId.value, activeThreadIds)
    liveReasoningTextByThreadId.value = pruneThreadStateMap(liveReasoningTextByThreadId.value, activeThreadIds)
    liveCommandsByThreadId.value = pruneThreadStateMap(liveCommandsByThreadId.value, activeThreadIds)
    liveFileChangeMessagesByThreadId.value = pruneThreadStateMap(liveFileChangeMessagesByThreadId.value, activeThreadIds)
    agentProgressByThreadId.value = pruneThreadStateMap(agentProgressByThreadId.value, activeThreadIds)
    turnSummaryByThreadId.value = pruneThreadStateMap(turnSummaryByThreadId.value, activeThreadIds)
    turnActivityByThreadId.value = pruneThreadStateMap(turnActivityByThreadId.value, activeThreadIds)
    turnErrorByThreadId.value = pruneThreadStateMap(turnErrorByThreadId.value, activeThreadIds)
    activeTurnIdByThreadId.value = pruneThreadStateMap(activeTurnIdByThreadId.value, activeThreadIds)
    interruptBlockedUntilPersistedByThreadId.value = pruneThreadStateMap(
      interruptBlockedUntilPersistedByThreadId.value,
      activeThreadIds,
    )
    threadListedByServerById.value = pruneThreadStateMap(threadListedByServerById.value, activeThreadIds)
    persistedUserMessageByThreadId.value = pruneThreadStateMap(persistedUserMessageByThreadId.value, activeThreadIds)
    threadModelProviderByThreadId.value = pruneThreadStateMap(threadModelProviderByThreadId.value, activeThreadIds)
    queueHandoffReleaseIdsByThreadId.value = pruneThreadStateMap(
      queueHandoffReleaseIdsByThreadId.value,
      activeThreadIds,
    )
    for (const [threadId, timer] of queueHandoffReleaseTimerByThreadId) {
      if (activeThreadIds.has(threadId)) continue
      if (typeof window !== 'undefined') window.clearTimeout(timer)
      queueHandoffReleaseTimerByThreadId.delete(threadId)
    }
    const nextQueuedMessages = pruneThreadStateMap(queuedMessagesByThreadId.value, activeThreadIds)
    if (nextQueuedMessages !== queuedMessagesByThreadId.value) {
      queuedMessagesByThreadId.value = nextQueuedMessages
      persistQueueState()
    }
    threadTokenUsageByThreadId.value = pruneThreadStateMap(threadTokenUsageByThreadId.value, activeThreadIds)
    eventUnreadByThreadId.value = pruneThreadStateMap(eventUnreadByThreadId.value, activeThreadIds)
    inProgressById.value = pruneThreadStateMap(inProgressById.value, activeThreadIds)
    const nextPending: Record<string, UiServerRequest[]> = {}
    for (const [threadId, requests] of Object.entries(pendingServerRequestsByThreadId.value)) {
      if (threadId === GLOBAL_SERVER_REQUEST_SCOPE || activeThreadIds.has(threadId)) {
        nextPending[threadId] = requests
      }
    }
    pendingServerRequestsByThreadId.value = nextPending
  }

  function markThreadAsRead(threadId: string): void {
    const thread = flattenThreads(sourceGroups.value).find((row) => row.id === threadId)
    if (!thread) return

    readStateByThreadId.value = {
      ...readStateByThreadId.value,
      [threadId]: thread.updatedAtIso,
    }
    saveReadStateMap(readStateByThreadId.value)
    if (eventUnreadByThreadId.value[threadId]) {
      eventUnreadByThreadId.value = omitKey(eventUnreadByThreadId.value, threadId)
    }
    applyThreadFlags()
  }

  function setTurnSummaryForThread(threadId: string, summary: TurnSummaryState | null): void {
    if (!threadId) return

    const previous = turnSummaryByThreadId.value[threadId]
    if (summary) {
      if (areTurnSummariesEqual(previous, summary)) return
      turnSummaryByThreadId.value = {
        ...turnSummaryByThreadId.value,
        [threadId]: summary,
      }
    } else {
      if (previous) {
        turnSummaryByThreadId.value = omitKey(turnSummaryByThreadId.value, threadId)
      }
    }
  }

  function setThreadInProgress(
    threadId: string,
    nextInProgress: boolean,
    options: { requestRuntimeReconcile?: boolean; preserveLivePlans?: boolean } = {},
  ): void {
    if (!threadId) return
    const currentValue = inProgressById.value[threadId] === true
    if (currentValue === nextInProgress) return
    if (nextInProgress) {
      inProgressById.value = {
        ...inProgressById.value,
        [threadId]: true,
      }
    } else {
      invalidateAgentProgressLoadForThread(threadId)
      inProgressById.value = omitKey(inProgressById.value, threadId)
      clearCompletedTurnLiveState(threadId, { preservePlans: options.preserveLivePlans !== false })
      clearInterruptPersistenceGate(threadId)
    }
    applyThreadFlags()
    if (nextInProgress && runtimePollingStarted && options.requestRuntimeReconcile !== false) {
      threadRuntimePolling.requestImmediate()
    }
    if (!nextInProgress && !hasActiveInProgressThreads() && threadListLoader.hasRemaining()) {
      threadListLoader.scheduleRemaining()
    }
  }

  function clearInterruptPersistenceGate(threadId: string): void {
    if (!threadId) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId]) {
      interruptBlockedUntilPersistedByThreadId.value = omitKey(interruptBlockedUntilPersistedByThreadId.value, threadId)
    }
    if (threadListedByServerById.value[threadId]) {
      threadListedByServerById.value = omitKey(threadListedByServerById.value, threadId)
    }
    if (persistedUserMessageByThreadId.value[threadId]) {
      persistedUserMessageByThreadId.value = omitKey(persistedUserMessageByThreadId.value, threadId)
    }
  }

  function blockInterruptUntilThreadIsPersisted(threadId: string): void {
    if (!threadId) return
    interruptBlockedUntilPersistedByThreadId.value = {
      ...interruptBlockedUntilPersistedByThreadId.value,
      [threadId]: true,
    }
    if (threadListedByServerById.value[threadId]) {
      threadListedByServerById.value = omitKey(threadListedByServerById.value, threadId)
    }
    if (persistedUserMessageByThreadId.value[threadId]) {
      persistedUserMessageByThreadId.value = omitKey(persistedUserMessageByThreadId.value, threadId)
    }
  }

  function maybeUnblockInterruptForPersistedThread(threadId: string): void {
    if (!threadId) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId] !== true) return
    if (threadListedByServerById.value[threadId] !== true) return
    if (persistedUserMessageByThreadId.value[threadId] !== true) return
    clearInterruptPersistenceGate(threadId)
  }

  function maybeUnblockInterruptForActiveTurn(threadId: string, turnId: string): void {
    if (!threadId || !turnId) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId] !== true) return
    clearInterruptPersistenceGate(threadId)
  }

  function markServerListedThreads(serverThreadIds: Set<string>): void {
    const pendingThreadIds = Object.keys(interruptBlockedUntilPersistedByThreadId.value)
    if (pendingThreadIds.length === 0) return

    let nextListedState = threadListedByServerById.value
    let changed = false
    for (const threadId of pendingThreadIds) {
      if (!serverThreadIds.has(threadId) || nextListedState[threadId] === true) continue
      nextListedState = {
        ...nextListedState,
        [threadId]: true,
      }
      changed = true
    }

    if (!changed) return
    threadListedByServerById.value = nextListedState
    for (const threadId of pendingThreadIds) {
      maybeUnblockInterruptForPersistedThread(threadId)
    }
  }

  function markThreadMessagesPersisted(threadId: string, messages: UiMessage[]): void {
    if (!threadId) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId] !== true) return
    if (!messages.some((message) => message.role === 'user')) return
    if (persistedUserMessageByThreadId.value[threadId] !== true) {
      persistedUserMessageByThreadId.value = {
        ...persistedUserMessageByThreadId.value,
        [threadId]: true,
      }
    }
    maybeUnblockInterruptForPersistedThread(threadId)
  }

  function markThreadUnreadByEvent(threadId: string): void {
    if (!threadId) return
    if (threadId === selectedThreadId.value) return
    if (eventUnreadByThreadId.value[threadId] === true) return
    eventUnreadByThreadId.value = {
      ...eventUnreadByThreadId.value,
      [threadId]: true,
    }
    applyThreadFlags()
  }

  function setTurnActivityForThread(threadId: string, activity: TurnActivityState | null): void {
    if (!threadId) return

    const previous = turnActivityByThreadId.value[threadId]
    if (!activity) {
      if (previous) {
        turnActivityByThreadId.value = omitKey(turnActivityByThreadId.value, threadId)
      }
      return
    }

    const normalizedLabel = sanitizeDisplayText(activity.label) || THINKING_ACTIVITY_LABEL
    const incomingDetails = activity.details
      .map((line) => sanitizeDisplayText(line))
      .filter((line) => line.length > 0 && line !== normalizedLabel)
    const mergedDetails = Array.from(new Set([...(previous?.details ?? []), ...incomingDetails])).slice(-3)
    const nextActivity: TurnActivityState = {
      label: normalizedLabel,
      details: mergedDetails,
    }

    if (areTurnActivitiesEqual(previous, nextActivity)) return
    turnActivityByThreadId.value = {
      ...turnActivityByThreadId.value,
      [threadId]: nextActivity,
    }
  }

  function setTurnErrorForThread(
    threadId: string,
    message: string | null,
    options: { transient?: boolean } = {},
  ): void {
    if (!threadId) return

    const previous = turnErrorByThreadId.value[threadId]
    const normalizedMessage = message ? normalizeMessageText(message) : ''
    if (!normalizedMessage) {
      if (previous) {
        turnErrorByThreadId.value = omitKey(turnErrorByThreadId.value, threadId)
      }
      return
    }

    const transient = options.transient === true
    if (previous?.message === normalizedMessage && previous.transient === transient) return

    turnErrorByThreadId.value = {
      ...turnErrorByThreadId.value,
      [threadId]: { message: normalizedMessage, transient },
    }
  }

  function clearTransientTurnErrorForThread(threadId: string): void {
    if (!threadId) return
    if (!turnErrorByThreadId.value[threadId]?.transient) return
    setTurnErrorForThread(threadId, null)
  }

  function clearAllTransientTurnErrors(): void {
    const transientThreadIds = Object.entries(turnErrorByThreadId.value)
      .filter(([, state]) => state?.transient)
      .map(([threadId]) => threadId)
    if (transientThreadIds.length === 0) return

    let nextState = turnErrorByThreadId.value
    for (const threadId of transientThreadIds) {
      nextState = omitKey(nextState, threadId)
    }
    turnErrorByThreadId.value = nextState
  }

  function currentThreadVersion(threadId: string): string {
    const thread = flattenThreads(sourceGroups.value).find((row) => row.id === threadId)
    return thread?.updatedAtIso ?? ''
  }

  function listedThreadHistoryMode(threadId: string): ThreadHistoryMode | null {
    const thread = flattenThreads(sourceGroups.value).find((row) => row.id === threadId)
    if (!thread) return null
    return thread.historyMode === 'paginated' ? 'paginated' : 'legacy'
  }

  function knownThreadHistoryMode(threadId: string): ThreadHistoryMode | null {
    return listedThreadHistoryMode(threadId) ?? threadHistoryStateById.value[threadId]?.mode ?? null
  }

  function readThreadHistoryMode(threadId: string): ThreadHistoryMode {
    return knownThreadHistoryMode(threadId) ?? 'legacy'
  }

  function mergeTurnIds(first: string[], second: string[]): string[] {
    const seen = new Set<string>()
    const merged: string[] = []
    for (const turnId of [...first, ...second]) {
      const normalized = turnId.trim()
      if (!normalized || seen.has(normalized)) continue
      seen.add(normalized)
      merged.push(normalized)
    }
    return merged
  }

  function invalidateThreadHistoryCache(threadId: string, mode: ThreadHistoryMode): void {
    const cached = threadHistoryStateById.value[threadId]
    if (!cached || cached.mode === mode) return
    threadHistoryStateById.value = omitKey(threadHistoryStateById.value, threadId)
    loadedMessagesByThreadId.value = omitKey(loadedMessagesByThreadId.value, threadId)
    loadedVersionByThreadId.value = omitKey(loadedVersionByThreadId.value, threadId)
    hasMoreOlderMessagesByThreadId.value = omitKey(hasMoreOlderMessagesByThreadId.value, threadId)
    loadingOlderMessagesByThreadId.value = omitKey(loadingOlderMessagesByThreadId.value, threadId)
    resumedThreadById.value = omitKey(resumedThreadById.value, threadId)
    turnIndexByTurnIdByThreadId.value = omitKey(turnIndexByTurnIdByThreadId.value, threadId)
    persistedMessagesByThreadId.value = omitKey(persistedMessagesByThreadId.value, threadId)
    lastMessageLoadAtByThreadId.delete(threadId)
    lastMessageLoadFailureAtByThreadId.delete(threadId)
    threadHistoryAccessOrderByThreadId.delete(threadId)
    const reconciliationPrefix = `${threadId}\u0000`
    for (const key of paginatedTurnReconcileByKey.keys()) {
      if (key.startsWith(reconciliationPrefix)) paginatedTurnReconcileByKey.delete(key)
    }
  }

  function hasPaginatedTurnReconciliation(threadId: string): boolean {
    const prefix = `${threadId}\u0000`
    for (const key of paginatedTurnReconcileByKey.keys()) {
      if (key.startsWith(prefix)) return true
    }
    return false
  }

  function evictThreadHistoryCache(threadId: string): void {
    threadSummaryById.value = omitKey(threadSummaryById.value, threadId)
    planSummariesByThreadId.value = omitKey(planSummariesByThreadId.value, threadId)
    livePlanMessagesByThreadId.value = omitKey(livePlanMessagesByThreadId.value, threadId)
    loadedPlanSummaryHistoryThreadIds.delete(threadId)
    planSummaryHistoryLoadByThreadId.delete(threadId)
    for (const key of fallbackPlanIdentities) {
      if (JSON.parse(key)[0] === threadId) fallbackPlanIdentities.delete(key)
    }
    for (const key of planSnapshotVersions.keys()) {
      if (JSON.parse(key)[0] === threadId) planSnapshotVersions.delete(key)
    }
    threadHistoryStateById.value = omitKey(threadHistoryStateById.value, threadId)
    persistedMessagesByThreadId.value = omitKey(persistedMessagesByThreadId.value, threadId)
    loadedMessagesByThreadId.value = omitKey(loadedMessagesByThreadId.value, threadId)
    loadedVersionByThreadId.value = omitKey(loadedVersionByThreadId.value, threadId)
    hasMoreOlderMessagesByThreadId.value = omitKey(hasMoreOlderMessagesByThreadId.value, threadId)
    loadingOlderMessagesByThreadId.value = omitKey(loadingOlderMessagesByThreadId.value, threadId)
    resumedThreadById.value = omitKey(resumedThreadById.value, threadId)
    turnIndexByTurnIdByThreadId.value = omitKey(turnIndexByTurnIdByThreadId.value, threadId)
    lastMessageLoadAtByThreadId.delete(threadId)
    lastMessageLoadFailureAtByThreadId.delete(threadId)
    loadMessagePromiseByThreadId.delete(threadId)
    forcedMessageLoadPromiseByThreadId.delete(threadId)
    threadHistoryModeProbeByThreadId.delete(threadId)
    const reconciliationPrefix = `${threadId}\u0000`
    for (const key of paginatedTurnReconcileByKey.keys()) {
      if (key.startsWith(reconciliationPrefix)) paginatedTurnReconcileByKey.delete(key)
    }
    threadHistoryAccessOrderByThreadId.delete(threadId)
  }

  function enforceThreadHistoryCacheLimit(): void {
    const cachedThreadIds = new Set([
      ...Object.keys(threadSummaryById.value),
      ...Object.keys(planSummariesByThreadId.value),
      ...Object.keys(livePlanMessagesByThreadId.value),
      ...Object.keys(threadHistoryStateById.value),
      ...Object.keys(persistedMessagesByThreadId.value),
      ...Object.keys(loadedMessagesByThreadId.value),
    ])
    if (cachedThreadIds.size <= MAX_CACHED_THREAD_HISTORIES) return

    const protectedThreadIds = new Set<string>()
    if (selectedThreadId.value) protectedThreadIds.add(selectedThreadId.value)
    for (const [threadId, isRunning] of Object.entries(inProgressById.value)) {
      if (isRunning) protectedThreadIds.add(threadId)
    }
    for (const threadId of cachedThreadIds) {
      if (
        loadMessagePromiseByThreadId.has(threadId)
        || threadHistoryModeProbeByThreadId.has(threadId)
        || hasPaginatedTurnReconciliation(threadId)
      ) {
        protectedThreadIds.add(threadId)
      }
    }

    const evictionCandidates = [...cachedThreadIds]
      .filter((threadId) => !protectedThreadIds.has(threadId))
      .sort((first, second) => (
        (threadHistoryAccessOrderByThreadId.get(first) ?? 0)
        - (threadHistoryAccessOrderByThreadId.get(second) ?? 0)
      ))
    let remainingCount = cachedThreadIds.size
    for (const threadId of evictionCandidates) {
      if (remainingCount <= MAX_CACHED_THREAD_HISTORIES) break
      evictThreadHistoryCache(threadId)
      remainingCount -= 1
    }
  }

  function touchThreadHistoryCache(threadId: string): void {
    threadHistoryAccessSequence += 1
    threadHistoryAccessOrderByThreadId.set(threadId, threadHistoryAccessSequence)
    enforceThreadHistoryCacheLimit()
  }

  function pruneRecentPaginatedTurnReconciliations(now = Date.now()): void {
    for (const [key, entry] of paginatedTurnReconcileByKey) {
      if (entry.settled && now - entry.createdAt >= RECENT_THREAD_MESSAGE_LOAD_REUSE_MS) {
        paginatedTurnReconcileByKey.delete(key)
      }
    }
    if (paginatedTurnReconcileByKey.size < MAX_RECENT_PAGINATED_RECONCILIATIONS) return
    const settledEntries = [...paginatedTurnReconcileByKey.entries()]
      .filter(([, entry]) => entry.settled)
      .sort(([, first], [, second]) => first.createdAt - second.createdAt)
    for (const [key] of settledEntries) {
      if (paginatedTurnReconcileByKey.size < MAX_RECENT_PAGINATED_RECONCILIATIONS) break
      paginatedTurnReconcileByKey.delete(key)
    }
  }

  function rememberThreadHistoryMode(threadId: string, mode: ThreadHistoryMode): void {
    const cached = threadHistoryStateById.value[threadId]
    if (cached?.mode === mode) return
    if (cached) invalidateThreadHistoryCache(threadId, mode)
    threadHistoryStateById.value = {
      ...threadHistoryStateById.value,
      [threadId]: {
        mode,
        initialized: false,
        materialized: false,
        olderCursor: null,
        hasMoreOlder: false,
        loadedTurnIds: [],
      },
    }
    touchThreadHistoryCache(threadId)
  }

  function resolveThreadHistoryMode(threadId: string): Promise<ThreadHistoryMode> {
    const knownMode = knownThreadHistoryMode(threadId)
    if (knownMode) return Promise.resolve(knownMode)

    const existing = threadHistoryModeProbeByThreadId.get(threadId)
    if (existing) return existing

    const probeGeneration = messageLoadGeneration
    const promise = getThreadSummary(threadId).then((summary) => {
      const listedMode = listedThreadHistoryMode(threadId)
      const mode = listedMode ?? (summary?.historyMode === 'paginated' ? 'paginated' : 'legacy')
      if (probeGeneration === messageLoadGeneration) {
        if (summary && !isThreadDeleted(threadId)) {
          threadSummaryById.value = { ...threadSummaryById.value, [threadId]: summary }
        }
        rememberThreadHistoryMode(threadId, mode)
      }
      return mode
    })
    threadHistoryModeProbeByThreadId.set(threadId, promise)
    void promise.finally(() => {
      if (threadHistoryModeProbeByThreadId.get(threadId) === promise) {
        threadHistoryModeProbeByThreadId.delete(threadId)
      }
    }).catch(() => undefined)
    return promise
  }

  function setThreadTerminalOpen(threadId: string, isOpen: boolean): void {
    if (!threadId) return
    const next = { ...terminalOpenByThreadId.value }
    if (isOpen) {
      next[threadId] = true
    } else {
      delete next[threadId]
    }
    terminalOpenByThreadId.value = next
    saveThreadTerminalOpenMap(next)
  }

  function toggleSelectedThreadTerminal(): void {
    const threadId = selectedThreadId.value
    if (!threadId) return
    setThreadTerminalOpen(threadId, !selectedThreadTerminalOpen.value)
  }

  function queueHandoffIdsReadyForRelease(threadId: string): string[] {
    const persistedUserTurnIds = new Set(
      (persistedMessagesByThreadId.value[threadId] ?? [])
        .filter((message) => message.role === 'user' && message.turnId)
        .map((message) => message.turnId as string),
    )
    return (queuedMessagesByThreadId.value[threadId] ?? [])
      .filter((message) => (
        message.deliveryState === 'claimed'
        && Boolean(message.turnId)
        && persistedUserTurnIds.has(message.turnId as string)
      ))
      .map((message) => message.id)
  }

  function releaseRenderedQueueHandoffs(threadId: string): void {
    const releasableIds = queueHandoffIdsReadyForRelease(threadId)
    if (releasableIds.length === 0) return
    const previous = queueHandoffReleaseIdsByThreadId.value[threadId] ?? []
    const next = Array.from(new Set([...previous, ...releasableIds]))
    if (areStringArraysEqual(previous, next)) return
    queueHandoffReleaseIdsByThreadId.value = {
      ...queueHandoffReleaseIdsByThreadId.value,
      [threadId]: next,
    }
  }

  function scheduleQueueHandoffReleaseAfterRender(threadId: string): void {
    if (queueHandoffIdsReadyForRelease(threadId).length === 0) return
    if (typeof window === 'undefined') {
      releaseRenderedQueueHandoffs(threadId)
      return
    }
    if (queueHandoffReleaseTimerByThreadId.has(threadId)) return
    const timer = window.setTimeout(() => {
      queueHandoffReleaseTimerByThreadId.delete(threadId)
      releaseRenderedQueueHandoffs(threadId)
    }, 0)
    queueHandoffReleaseTimerByThreadId.set(threadId, timer)
  }

  function removeQueueHandoffReleaseId(threadId: string, queueId: string): void {
    const previous = queueHandoffReleaseIdsByThreadId.value[threadId]
    if (!previous?.includes(queueId)) return
    const next = previous.filter((id) => id !== queueId)
    queueHandoffReleaseIdsByThreadId.value = next.length > 0
      ? { ...queueHandoffReleaseIdsByThreadId.value, [threadId]: next }
      : omitKey(queueHandoffReleaseIdsByThreadId.value, threadId)
  }

  function pruneQueueHandoffReleaseIds(threadId: string, queue: QueuedMessage[]): void {
    const previous = queueHandoffReleaseIdsByThreadId.value[threadId]
    if (!previous) return
    const queuedIds = new Set(queue.map((message) => message.id))
    const next = previous.filter((id) => queuedIds.has(id))
    if (areStringArraysEqual(previous, next)) return
    queueHandoffReleaseIdsByThreadId.value = next.length > 0
      ? { ...queueHandoffReleaseIdsByThreadId.value, [threadId]: next }
      : omitKey(queueHandoffReleaseIdsByThreadId.value, threadId)
  }

  let timelineSequence = 0
  function prepareTimelineMessages(threadId: string, nextMessages: UiMessage[], history = false): UiMessage[] {
    const known = [
      ...(persistedMessagesByThreadId.value[threadId] ?? []),
      ...(liveCommandsByThreadId.value[threadId] ?? []),
      ...(liveFileChangeMessagesByThreadId.value[threadId] ?? []),
      ...(liveAgentMessagesByThreadId.value[threadId] ?? []),
    ]
    const reconciled = reconcileTimeline(known, nextMessages, false, areMessageFieldsEqual)
    const firstLive = known.filter(message => message.messageType?.endsWith('.live') && message.timelineOrder !== undefined)
      .sort((first, second) => first.timelineOrder! - second.timelineOrder!)[0]
    if (history && firstLive && reconciled.length && reconciled.every(message => message.timelineOrder === undefined)) {
      return assignTimelineOrder([...reconciled, firstLive], () => ++timelineSequence).slice(0, -1)
    }
    return assignTimelineOrder(reconciled, () => ++timelineSequence)
  }

  function setPersistedMessagesForThread(threadId: string, nextMessages: UiMessage[]): void {
    if (isThreadDeleted(threadId)) return
    nextMessages = prepareTimelineMessages(threadId, nextMessages, true)
    const previous = persistedMessagesByThreadId.value[threadId] ?? []
    if (!areMessageArraysEqual(previous, nextMessages)) {
      persistedMessagesByThreadId.value = {
        ...persistedMessagesByThreadId.value,
        [threadId]: nextMessages,
      }
    }
    scheduleQueueHandoffReleaseAfterRender(threadId)
  }

  function setAgentProgressSnapshot(
    snapshot: UiTurnProgress,
    options: { authoritativeRuntime?: boolean } = {},
  ): void {
    const knownRuntimeState = latestRuntimeStateByThreadId.get(snapshot.rootThreadId)
    const activeTurnId = activeTurnIdByThreadId.value[snapshot.rootThreadId] ?? ''
    const expectedRunningTurnId = knownRuntimeState?.isRunning && knownRuntimeState.turnId
      ? knownRuntimeState.turnId
      : activeTurnId && !activeTurnId.startsWith('pending:')
        ? activeTurnId
        : ''
    const hasPendingActiveTurn = activeTurnId.startsWith('pending:')
    const snapshotMatchesExpectedTurn = Boolean(
      expectedRunningTurnId
      && snapshot.turnId === expectedRunningTurnId,
    )
    const permitsDifferentTurnSnapshot = snapshotMatchesExpectedTurn || hasPendingActiveTurn
    if (
      !options.authoritativeRuntime
      && expectedRunningTurnId
      && snapshot.turnId
      && snapshot.turnId !== expectedRunningTurnId
    ) return
    if (
      !options.authoritativeRuntime
      && expectedRunningTurnId
      && (!snapshot.turnId || snapshot.turnId === expectedRunningTurnId)
      && snapshot.status !== 'running'
    ) {
      snapshot = {
        ...snapshot,
        turnId: expectedRunningTurnId,
        status: 'running',
        phase: 'preparing',
      }
    }
    if (
      !options.authoritativeRuntime
      && knownRuntimeState
      && !knownRuntimeState.isRunning
      && knownRuntimeState.turnId
      && snapshot.status === 'running'
      && snapshot.turnId === knownRuntimeState.turnId
    ) return
    if (
      knownRuntimeState?.isRunning
      && knownRuntimeState.turnId
      && (!snapshot.turnId || snapshot.turnId === knownRuntimeState.turnId)
      && snapshot.status !== 'running'
    ) {
      snapshot = {
        ...snapshot,
        turnId: knownRuntimeState.turnId,
        status: 'running',
        phase: 'preparing',
      }
    }
    if (
      knownRuntimeState
      && !knownRuntimeState.isRunning
      && knownRuntimeState.turnId
      && snapshot.turnId !== knownRuntimeState.turnId
      && !snapshotMatchesExpectedTurn
    ) {
      const runtimeTerminalAtMs = knownRuntimeState.completedAtIso
        ? Date.parse(knownRuntimeState.completedAtIso)
        : knownRuntimeState.startedAtIso
          ? Date.parse(knownRuntimeState.startedAtIso)
          : NaN
      if (Number.isFinite(runtimeTerminalAtMs) && runtimeTerminalAtMs >= snapshot.mainLastActivityAtMs) return
    }
    const previous = agentProgressByThreadId.value[snapshot.rootThreadId]
    if (previous && !options.authoritativeRuntime) {
      const sameTurn = !previous.turnId || !snapshot.turnId || previous.turnId === snapshot.turnId
      const previousTerminal = previous.status === 'completed' || previous.status === 'failed' || previous.status === 'interrupted'
      if (
        !sameTurn
        && previous.status === 'running'
        && !permitsDifferentTurnSnapshot
      ) return
      if (sameTurn && previousTerminal && snapshot.status === 'running') return
      if (sameTurn && previous.status === 'completed' && snapshot.status === 'interrupted') return
      if (sameTurn && previous.status === 'failed' && snapshot.status === 'interrupted') return
      if (
        snapshot.updatedAtMs < previous.updatedAtMs
        && !(sameTurn && snapshot.status === 'completed' && previous.status === 'interrupted')
        && !(!sameTurn && snapshotMatchesExpectedTurn)
      ) return
    }
    const previousAgents = previous?.turnId === snapshot.turnId
      ? new Map(previous.agents.map((agent) => [agent.threadId, agent]))
      : new Map<string, UiTurnProgress['agents'][number]>()
    const agents = snapshot.agents.map((agent) => {
      const previousAgent = previousAgents.get(agent.threadId)
      if (!previousAgent) return agent
      return {
        ...agent,
        ...(previousAgent.resultText === undefined ? {} : { resultText: previousAgent.resultText }),
        ...(previousAgent.resultTruncated === undefined ? {} : { resultTruncated: previousAgent.resultTruncated }),
        ...(previousAgent.resultLoading === undefined ? {} : { resultLoading: previousAgent.resultLoading }),
        ...(previousAgent.resultError === undefined ? {} : { resultError: previousAgent.resultError }),
      }
    })
    agentProgressByThreadId.value = {
      ...agentProgressByThreadId.value,
      [snapshot.rootThreadId]: { ...snapshot, agents },
    }
    if (snapshot.status === 'completed' || snapshot.status === 'interrupted' || snapshot.status === 'failed') {
      recordTerminalTurn(snapshot.rootThreadId, snapshot.turnId, snapshot.updatedAtMs)
    }
    agentProgressRetryStateByThreadId.delete(snapshot.rootThreadId)
    lastAgentProgressLoadAtByThreadId.set(snapshot.rootThreadId, Date.now())
  }

  function recordAgentProgressLoadFailure(threadId: string): void {
    const previousFailureCount = agentProgressRetryStateByThreadId.get(threadId)?.consecutiveFailures ?? 0
    const consecutiveFailures = previousFailureCount + 1
    const exponent = Math.min(consecutiveFailures - 1, 4)
    const delayMs = Math.min(
      AGENT_PROGRESS_RETRY_BASE_DELAY_MS * (2 ** exponent),
      AGENT_PROGRESS_RETRY_MAX_DELAY_MS,
    )
    lastAgentProgressLoadAtByThreadId.delete(threadId)
    agentProgressRetryStateByThreadId.set(threadId, {
      consecutiveFailures,
      nextRetryAt: Date.now() + delayMs,
    })
  }

  function invalidateAgentProgressLoadForThread(threadId: string): void {
    if (!threadId) return
    agentProgressLoadEpochByThreadId.set(
      threadId,
      (agentProgressLoadEpochByThreadId.get(threadId) ?? 0) + 1,
    )
    agentProgressLoadPromiseByThreadId.delete(threadId)
    lastAgentProgressLoadAtByThreadId.delete(threadId)
    agentProgressRetryStateByThreadId.delete(threadId)
  }

  async function loadAgentProgressSnapshot(
    threadId: string,
    options: { force?: boolean; preserveOnNull?: boolean } = {},
  ): Promise<void> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return
    const pending = agentProgressLoadPromiseByThreadId.get(normalizedThreadId)
    if (pending) return pending
    const retryState = agentProgressRetryStateByThreadId.get(normalizedThreadId)
    if (!options.force && retryState && Date.now() < retryState.nextRetryAt) return
    if (
      !options.force &&
      Date.now() - (lastAgentProgressLoadAtByThreadId.get(normalizedThreadId) ?? 0) < RECENT_AGENT_PROGRESS_LOAD_REUSE_MS
    ) return
    const loadGeneration = agentProgressLoadGeneration
    const loadEpoch = agentProgressLoadEpochByThreadId.get(normalizedThreadId) ?? 0
    const isCurrentLoad = () => (
      loadGeneration === agentProgressLoadGeneration
      && loadEpoch === (agentProgressLoadEpochByThreadId.get(normalizedThreadId) ?? 0)
    )
    const loadPromise = (async () => {
      try {
        const snapshot = await getAgentProgress(normalizedThreadId)
        if (!isCurrentLoad()) return
        if (snapshot) {
          setAgentProgressSnapshot(snapshot)
        } else if (!options.preserveOnNull && normalizedThreadId in agentProgressByThreadId.value) {
          agentProgressByThreadId.value = omitKey(agentProgressByThreadId.value, normalizedThreadId)
        }
        if (!snapshot && inProgressById.value[normalizedThreadId] === true) {
          recordAgentProgressLoadFailure(normalizedThreadId)
        } else {
          agentProgressRetryStateByThreadId.delete(normalizedThreadId)
          lastAgentProgressLoadAtByThreadId.set(normalizedThreadId, Date.now())
        }
      } catch {
        if (!isCurrentLoad()) return
        recordAgentProgressLoadFailure(normalizedThreadId)
        // Notification connection state communicates outages without replacing usable progress data.
      }
    })().finally(() => {
      if (agentProgressLoadPromiseByThreadId.get(normalizedThreadId) === loadPromise) {
        agentProgressLoadPromiseByThreadId.delete(normalizedThreadId)
      }
    })
    agentProgressLoadPromiseByThreadId.set(normalizedThreadId, loadPromise)
    return loadPromise
  }

  function patchAgentResult(agentThreadId: string, patch: Partial<UiTurnProgress['agents'][number]>): void {
    for (const [rootThreadId, progress] of Object.entries(agentProgressByThreadId.value)) {
      const index = progress.agents.findIndex((agent) => agent.threadId === agentThreadId)
      if (index < 0) continue
      const agents = [...progress.agents]
      agents[index] = { ...agents[index], ...patch }
      agentProgressByThreadId.value = {
        ...agentProgressByThreadId.value,
        [rootThreadId]: { ...progress, agents },
      }
      return
    }
  }

  async function loadAgentResult(agentThreadId: string): Promise<void> {
    const normalizedThreadId = agentThreadId.trim()
    if (!normalizedThreadId) return
    const agent = Object.values(agentProgressByThreadId.value)
      .flatMap((progress) => progress.agents)
      .find((candidate) => candidate.threadId === normalizedThreadId)
    if (!agent?.resultAvailable || agent.resultLoading || agent.resultText !== undefined) return
    patchAgentResult(normalizedThreadId, { resultLoading: true, resultError: '' })
    try {
      const result = await getAgentResult(normalizedThreadId)
      patchAgentResult(normalizedThreadId, {
        resultLoading: false,
        resultText: result.text,
        resultTruncated: result.truncated,
        resultError: '',
      })
    } catch (unknownError) {
      patchAgentResult(normalizedThreadId, {
        resultLoading: false,
        resultError: unknownError instanceof Error ? unknownError.message : 'Failed to load agent result',
      })
    }
  }

  const liveDeltaBuffer = createLiveDeltaBuffer({
    flushMs: LIVE_DELTA_FLUSH_MS,
    agentTextMaxBytes: LIVE_AGENT_TEXT_MAX_BYTES,
    commandOutputMaxBytes: LIVE_COMMAND_OUTPUT_MAX_BYTES,
    reasoningTextMaxBytes: LIVE_REASONING_TEXT_MAX_BYTES,
    getAgentText: (threadId, itemId, turnId) => {
      return (liveAgentMessagesByThreadId.value[threadId] ?? [])
        .find((message) => message.id === itemId && (message.turnId ?? '') === turnId)?.text ?? ''
    },
    setAgentText: (threadId, itemId, text, turnId) => {
      const current = (liveAgentMessagesByThreadId.value[threadId] ?? [])
        .find((message) => message.id === itemId && (message.turnId ?? '') === turnId)
      upsertLiveAgentMessage(threadId, {
        id: itemId,
        role: 'assistant',
        text,
        timestampIso: current?.timestampIso ?? new Date().toISOString(),
        messageType: 'agentMessage.live',
        turnId: turnId || undefined,
      })
    },
    updateCommandOutput: (threadId, itemId, update, turnId) => {
      const current = (liveCommandsByThreadId.value[threadId] ?? [])
        .find((message) => message.id === itemId && (message.turnId ?? '') === turnId)
      if (!current?.commandExecution) return
      upsertLiveCommand(threadId, {
        ...current,
        commandExecution: {
          ...current.commandExecution,
          aggregatedOutput: update(current.commandExecution.aggregatedOutput),
        },
      })
    },
    getReasoningText: (threadId) => liveReasoningTextByThreadId.value[threadId] ?? '',
    setReasoningText: (threadId, text) => setLiveReasoningText(threadId, text),
  })

  function appendOptimisticUserMessage(
    threadId: string,
    text: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
    turnId?: string,
    mentions: UiThreadMention[] = [],
  ): string {
    const existing = persistedMessagesByThreadId.value[threadId] ?? []
    const nextMessage: UiMessage = {
      id: `optimistic-user:${threadId}:${Date.now()}:${++timelineSequence}`,
      timelineOrder: timelineSequence,
      ...(turnId ? { turnId } : {}),
      role: 'user',
      text,
      timestampIso: new Date().toISOString(),
      images: imageUrls.length > 0 ? [...imageUrls] : undefined,
      skills: skills.length > 0 ? skills.map((skill) => ({ name: skill.name, path: skill.path })) : undefined,
      mentions: mentions.length > 0 ? mentions.map((mention) => ({ ...mention })) : undefined,
      fileAttachments: fileAttachments.length > 0 ? fileAttachments.map((file) => ({ ...file })) : undefined,
      messageType: 'userMessage.optimistic',
    }
    setPersistedMessagesForThread(threadId, [...existing, nextMessage])
    return nextMessage.id
  }

  function beginPendingNewThreadPreview(
    text: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
  ): void {
    const nextText = text.trim()
    if (!nextText && imageUrls.length === 0 && fileAttachments.length === 0) return
    const current = pendingNewThreadMessages.value[0]
    const isSamePreview = pendingNewThreadMessages.value.length === 1
      && current?.text === nextText
      && areStringArraysEqual(current.images ?? [], imageUrls)
      && areStringArraysEqual((current.skills ?? []).map((skill) => skill.path), skills.map((skill) => skill.path))
      && areStringArraysEqual(
        (current.fileAttachments ?? []).map((file) => file.path),
        fileAttachments.map((file) => file.path),
      )
    pendingNewThreadPreviewError.value = ''
    if (isSamePreview) return
    pendingNewThreadMessages.value = [{
      id: `optimistic-user:new-thread:${Date.now()}`,
      role: 'user',
      text: nextText,
      timestampIso: new Date().toISOString(),
      images: imageUrls.length > 0 ? [...imageUrls] : undefined,
      skills: skills.length > 0 ? skills.map((skill) => ({ name: skill.name, path: skill.path })) : undefined,
      fileAttachments: fileAttachments.length > 0 ? fileAttachments.map((file) => ({ ...file })) : undefined,
      messageType: 'userMessage.optimistic',
    }]
  }

  function clearPendingNewThreadPreview(): void {
    pendingNewThreadMessages.value = []
    pendingNewThreadPreviewError.value = ''
  }

  function setLiveAgentMessagesForThread(threadId: string, nextMessages: UiMessage[]): void {
    nextMessages = prepareTimelineMessages(threadId, nextMessages)
    const previous = liveAgentMessagesByThreadId.value[threadId] ?? []
    if (areMessageArraysEqual(previous, nextMessages)) return
    liveAgentMessagesByThreadId.value = {
      ...liveAgentMessagesByThreadId.value,
      [threadId]: nextMessages,
    }
  }

  function clearLiveAgentMessagesForThread(threadId: string): void {
    if (!threadId) return
    if (!(threadId in liveAgentMessagesByThreadId.value)) return
    liveAgentMessagesByThreadId.value = omitKey(liveAgentMessagesByThreadId.value, threadId)
  }

  function setLiveFileChangeMessagesForThread(threadId: string, nextMessages: UiMessage[]): void {
    nextMessages = prepareTimelineMessages(threadId, nextMessages)
    const previous = liveFileChangeMessagesByThreadId.value[threadId] ?? []
    if (areMessageArraysEqual(previous, nextMessages)) return
    liveFileChangeMessagesByThreadId.value = {
      ...liveFileChangeMessagesByThreadId.value,
      [threadId]: nextMessages,
    }
  }

  function setLivePlanMessagesForThread(threadId: string, nextMessages: UiMessage[]): void {
    const previous = livePlanMessagesByThreadId.value[threadId] ?? []
    const boundedMessages = nextMessages.length > MAX_LIVE_PLAN_MESSAGES_PER_THREAD
      ? nextMessages.slice(-MAX_LIVE_PLAN_MESSAGES_PER_THREAD)
      : nextMessages
    if (areMessageArraysEqual(previous, boundedMessages)) return
    livePlanMessagesByThreadId.value = {
      ...livePlanMessagesByThreadId.value,
      [threadId]: boundedMessages,
    }
  }

  function upsertLivePlanMessage(threadId: string, nextMessage: UiMessage): void {
    const identity = planMessageIdentity(threadId, nextMessage)
    if (!authoritativePlanSnapshots) {
      fallbackPlanIdentities.add(identity)
      while (fallbackPlanIdentities.size > 2_048) fallbackPlanIdentities.delete(fallbackPlanIdentities.values().next().value!)
    }
    const terminal = (planSummariesByThreadId.value[threadId] ?? []).find(summary => planIdentity(summary) === identity)
    if (terminal) return
    const previous = livePlanMessagesByThreadId.value[threadId] ?? []
    const nextTurnId = nextMessage.turnId?.trim() ?? ''
    for (const message of previous) {
      const turnId = message.turnId?.trim() ?? ''
      if (turnId && nextTurnId && turnId !== nextTurnId) {
        finalizeLivePlanMessage(threadId, turnId, 'incomplete', nextMessage.timestampIso ?? new Date().toISOString())
      }
    }
    const current = (livePlanMessagesByThreadId.value[threadId] ?? [])
      .filter((message) => authoritativePlanSnapshots || !nextTurnId || message.turnId?.trim() === nextTurnId)
    const next = upsertMessage(current, nextMessage)
    setLivePlanMessagesForThread(threadId, next)
  }

  function planSummaryFromLiveMessage(
    threadId: string,
    message: UiMessage,
    lifecycle: UiTerminalPlanLifecycle,
    updatedAtIso: string,
  ): UiPlanSummary | null {
    const turnId = message.turnId?.trim() ?? ''
    if (!threadId || !turnId) return null
    return normalizePlanSummary({
      id: `plan-summary:${turnId}`,
      threadId,
      turnId,
      messageId: message.id || `${turnId}:plan`,
      kind: message.plan?.kind ?? inferPlanKind(message.plan ?? {}),
      itemId: message.plan?.itemId,
      truncated: message.plan?.truncated,
      text: message.text,
      explanation: message.plan?.explanation,
      steps: message.plan?.steps ?? [],
      revision: message.plan?.revision ?? 0,
      lifecycle,
      createdAtIso: message.timestampIso ?? updatedAtIso,
      updatedAtIso,
    })
  }

  function finalizeLivePlanMessage(
    threadId: string,
    turnId: string,
    lifecycle: UiTerminalPlanLifecycle,
    updatedAtIso: string,
  ): void {
    if (authoritativePlanSnapshots) return
    const previous = livePlanMessagesByThreadId.value[threadId] ?? []
    for (const matched of previous.filter(message => message.turnId?.trim() === turnId)) {
      const summary = planSummaryFromLiveMessage(threadId, matched, lifecycle, updatedAtIso)
      if (summary) upsertPlanSummaryForThread(summary)
    }
    const next = previous.filter((message) => message.turnId?.trim() !== turnId)
    if (next.length !== previous.length) setLivePlanMessagesForThread(threadId, next)
  }

  function finalizeAllLivePlans(
    threadId: string,
    lifecycle: UiTerminalPlanLifecycle,
    updatedAtIso: string,
  ): void {
    const previous = [...(livePlanMessagesByThreadId.value[threadId] ?? [])]
    for (const message of previous) {
      const turnId = message.turnId?.trim() ?? ''
      if (turnId) finalizeLivePlanMessage(threadId, turnId, lifecycle, updatedAtIso)
    }
  }

  function markPreviousLivePlansIncomplete(threadId: string, activeTurnId: string, updatedAtIso: string): void {
    const previous = [...(livePlanMessagesByThreadId.value[threadId] ?? [])]
    for (const message of previous) {
      const turnId = message.turnId?.trim() ?? ''
      if (turnId && turnId !== activeTurnId) {
        finalizeLivePlanMessage(threadId, turnId, 'incomplete', updatedAtIso)
      }
    }
  }

  function reconcileLivePlansWithPersisted(
    threadId: string,
    persisted: UiMessage[],
    activeTurnId: string,
  ): void {
    if (authoritativePlanSnapshots) return
    const persistedPlanTurnIds = new Set(
      persisted
        .filter((message) => message.messageType === 'plan')
        .map((message) => planMessageIdentity(threadId, message)),
    )
    if (persistedPlanTurnIds.size === 0) return
    const previous = livePlanMessagesByThreadId.value[threadId] ?? []
    const next = previous.filter((message) => {
      const turnId = message.turnId?.trim() ?? ''
      if (!turnId || !persistedPlanTurnIds.has(planMessageIdentity(threadId, message))) return true
      return message.plan?.lifecycle === 'unconfirmed' || (message.plan?.lifecycle === 'live' && turnId === activeTurnId)
    })
    if (next.length !== previous.length) setLivePlanMessagesForThread(threadId, next)
  }

  function mergeLivePlanMetadataIntoPersisted(threadId: string, persisted: UiMessage[]): UiMessage[] {
    const livePlansByTurnId = new Map(
      (livePlanMessagesByThreadId.value[threadId] ?? [])
        .filter((message) => Boolean(message.turnId?.trim()) && Boolean(message.plan))
        .map((message) => [planMessageIdentity(threadId, message), message] as const),
    )
    if (livePlansByTurnId.size === 0) return persisted
    let changed = false
    const next = persisted.map((message) => {
      if (message.messageType !== 'plan') return message
      const livePlan = livePlansByTurnId.get(planMessageIdentity(threadId, message))
      if (!livePlan?.plan || livePlan.plan.lifecycle === 'live' || livePlan.plan.lifecycle === 'unconfirmed') return message
      changed = true
      return {
        ...message,
        plan: {
          ...(message.plan ?? livePlan.plan),
          isStreaming: false,
          lifecycle: livePlan.plan.lifecycle,
          revision: livePlan.plan.revision,
          updatedAtIso: livePlan.plan.updatedAtIso,
        },
      }
    })
    return changed ? next : persisted
  }

  function upsertLiveAgentMessage(threadId: string, nextMessage: UiMessage, rebindUnscoped = false): void {
    let previous = liveAgentMessagesByThreadId.value[threadId] ?? []
    if (rebindUnscoped && nextMessage.turnId && nextMessage.messageType === 'agentMessage.live') {
      // Old notifications may omit a turn ID. Once a completed item supplies it,
      // replace the one unscoped copy only if no other turn owns this item ID.
      // Never use matching text to merge independent assistant messages.
      const unscoped = previous.find(message => message.id === nextMessage.id && !message.turnId && message.messageType === 'agentMessage.live')
      const conflicts = (message: UiMessage) => message.id === nextMessage.id && Boolean(message.turnId) && message.turnId !== nextMessage.turnId
      const conflictingTurn = unscoped && (previous.some(conflicts) || (persistedMessagesByThreadId.value[threadId] ?? []).some(conflicts))
      if (unscoped && !conflictingTurn) {
        previous = previous.filter(message => message !== unscoped)
        nextMessage = { ...nextMessage, renderKey: unscoped.renderKey, timelineOrder: unscoped.timelineOrder }
      }
    }
    const next = upsertMessage(previous, nextMessage)
    setLiveAgentMessagesForThread(threadId, next)
  }

  function upsertLiveFileChangeMessage(threadId: string, nextMessage: UiMessage): void {
    const previous = liveFileChangeMessagesByThreadId.value[threadId] ?? []
    const next = upsertMessage(previous, nextMessage)
    setLiveFileChangeMessagesForThread(threadId, next)
  }

  function setLiveReasoningText(threadId: string, text: string): void {
    if (!threadId) return
    const normalized = text
    const previous = liveReasoningTextByThreadId.value[threadId] ?? ''
    if (normalized.trim().length === 0) {
      if (!previous) return
      liveReasoningTextByThreadId.value = omitKey(liveReasoningTextByThreadId.value, threadId)
      return
    }
    if (previous === normalized) return
    liveReasoningTextByThreadId.value = {
      ...liveReasoningTextByThreadId.value,
      [threadId]: normalized,
    }
  }

  function appendLiveReasoningText(threadId: string, delta: string): void {
    if (!threadId) return
    liveDeltaBuffer.queueReasoningText(threadId, delta)
  }

  function clearLiveReasoningForThread(threadId: string): void {
    if (!threadId) return
    if (!(threadId in liveReasoningTextByThreadId.value)) return
    liveReasoningTextByThreadId.value = omitKey(liveReasoningTextByThreadId.value, threadId)
  }

  function clearLivePlansForThread(threadId: string): void {
    if (!threadId) return
    if (!(threadId in livePlanMessagesByThreadId.value)) return
    livePlanMessagesByThreadId.value = omitKey(livePlanMessagesByThreadId.value, threadId)
  }

  function clearLiveFileChangesForThread(threadId: string): void {
    if (!threadId) return
    if (!(threadId in liveFileChangeMessagesByThreadId.value)) return
    liveFileChangeMessagesByThreadId.value = omitKey(liveFileChangeMessagesByThreadId.value, threadId)
  }

  function clearCompletedTurnLiveState(threadId: string, options: { preservePlans?: boolean } = {}): void {
    if (!threadId) return
    liveDeltaBuffer.discardThread(threadId)
    if (options.preservePlans !== false) {
      finalizeAllLivePlans(threadId, 'incomplete', new Date().toISOString())
    }
    if (!authoritativePlanSnapshots) clearLivePlansForThread(threadId)
    clearLiveReasoningForThread(threadId)
    setTurnActivityForThread(threadId, null)
    if (threadId === selectedThreadId.value) {
      activeReasoningItemIdByThreadId.delete(threadId)
    }
    if (liveCommandsByThreadId.value[threadId]) {
      liveCommandsByThreadId.value = omitKey(liveCommandsByThreadId.value, threadId)
    }
    if (activeTurnIdByThreadId.value[threadId]) {
      activeTurnIdByThreadId.value = omitKey(activeTurnIdByThreadId.value, threadId)
    }
    clearPendingTurnRequest(threadId)
  }

  function markTurnProgressInterrupted(threadId: string, turnId: string, interruptedAtMs: number): void {
    const progress = agentProgressByThreadId.value[threadId]
    if (!progress) return
    if (progress.turnId && turnId && progress.turnId !== turnId) return
    if (progress.status !== 'running' && progress.status !== 'idle') return
    setAgentProgressSnapshot({
      ...progress,
      turnId: turnId || progress.turnId,
      status: 'interrupted',
      phase: 'interrupted',
      lastActivityAtMs: Math.max(progress.lastActivityAtMs, interruptedAtMs),
      mainLastActivityAtMs: Math.max(progress.mainLastActivityAtMs, interruptedAtMs),
      updatedAtMs: Math.max(progress.updatedAtMs, interruptedAtMs),
      agents: progress.agents.map((agent) => (
        agent.status === 'starting' || agent.status === 'running'
          ? {
              ...agent,
              status: 'interrupted',
              lastActivityAtMs: Math.max(agent.lastActivityAtMs, interruptedAtMs),
              completedAtMs: interruptedAtMs,
              currentActivity: '',
            }
          : agent
      )),
    }, { authoritativeRuntime: true })
  }

  function normalizePlanStepStatus(value: unknown): UiPlanStep['status'] {
    if (value === 'completed') return 'completed'
    if (value === 'inProgress' || value === 'in_progress') return 'inProgress'
    return 'pending'
  }

  function buildPlanMessageText(plan: UiPlanData): string {
    const lines: string[] = []
    if (plan.explanation?.trim()) {
      lines.push(plan.explanation.trim())
    }
    for (const step of plan.steps) {
      const marker = step.status === 'completed' ? 'x' : step.status === 'inProgress' ? '~' : ' '
      lines.push(`- [${marker}] ${step.step}`)
    }
    return lines.join('\n').trim()
  }

  function normalizeActivePlanSnapshot(value: unknown): ActivePlanSnapshot | null {
    const record = asRecord(value)
    const threadId = readString(record?.threadId)
    const turnId = readString(record?.turnId)
    if (!threadId || !turnId) return null
    const lifecycleValue = readString(record?.lifecycle)
    let lifecycle: UiPlanLifecycle = ['live', 'completed', 'failed', 'interrupted', 'incomplete', 'unconfirmed'].includes(lifecycleValue)
      ? lifecycleValue as UiPlanLifecycle
      : 'live'
    const steps: UiPlanStep[] = (Array.isArray(record?.steps) ? record.steps : []).slice(0, 64)
      .map(asRecord)
      .map((step) => ({
        step: readString(step?.step).slice(0, 4_096),
        status: normalizePlanStepStatus(step?.status),
      }))
      .filter((step) => step.step.length > 0)
    const kind = inferPlanKind({ kind: record?.kind, steps })
    const itemId = kind === 'proposal' ? readString(record?.itemId) || readString(record?.messageId) || `${turnId}:proposal` : undefined
    const truncated = record?.truncated === true || (Array.isArray(record?.steps) && (record.steps.length > steps.length
      || record.steps.some(step => readString(asRecord(step)?.step).length > 4_096)))
    if (kind === 'checklist' && lifecycle === 'completed' && (truncated || !steps.length || steps.some(step => step.status !== 'completed'))) lifecycle = 'incomplete'
    const explanation = readString(record?.explanation)
    const text = typeof record?.text === 'string' ? record.text.slice(0, 32_768) : ''
    if (!text.trim() && !explanation && steps.length === 0) return null
    const revisionValue = readNumber(record?.revision)
    const generationValue = readNumber(record?.generation)
    const updatedAtIso = readString(record?.updatedAtIso) || new Date().toISOString()
    return {
      threadId,
      turnId,
      kind,
      itemId,
      ...(truncated ? { truncated: true } : {}),
      messageId: readString(record?.messageId) || `${turnId}:plan`,
      text,
      explanation: explanation || undefined,
      steps,
      revision: typeof revisionValue === 'number' ? Math.max(0, Math.trunc(revisionValue)) : 0,
      createdAtIso: readString(record?.createdAtIso) || updatedAtIso,
      updatedAtIso,
      generation: typeof generationValue === 'number' ? Math.max(0, Math.trunc(generationValue)) : 0,
      lifecycle,
    }
  }

  function applyActivePlanSnapshot(rawSnapshot: unknown): void {
    const snapshot = normalizeActivePlanSnapshot(rawSnapshot)
    if (!snapshot || isThreadDeleted(snapshot.threadId)) return
    const identity = planIdentity(snapshot)
    const previousVersion = planSnapshotVersions.get(identity)
    const summary = (planSummariesByThreadId.value[snapshot.threadId] ?? []).find(row => planIdentity(row) === identity)
    const terminal = snapshot.lifecycle !== 'live' && snapshot.lifecycle !== 'unconfirmed'
    // Before version negotiation an old bridge fallback may have produced a
    // revisionless terminal. The first authoritative snapshot owns this identity.
    const fallbackSummary = authoritativePlanSnapshots && !previousVersion && fallbackPlanIdentities.has(identity)
    fallbackPlanIdentities.delete(identity)
    if (fallbackSummary) setPlanSummariesForThread(snapshot.threadId, (planSummariesByThreadId.value[snapshot.threadId] ?? []).filter(row => planIdentity(row) !== identity))
    if (summary && !fallbackSummary && (!terminal || summary.revision > snapshot.revision)) return
    if (previousVersion && (previousVersion.revision >= snapshot.revision
      || (previousVersion.lifecycle !== 'live' && previousVersion.lifecycle !== 'unconfirmed' && !terminal))) return
    planSnapshotVersions.delete(identity)
    planSnapshotVersions.set(identity, { revision: snapshot.revision, lifecycle: snapshot.lifecycle })
    while (planSnapshotVersions.size > 2_048) planSnapshotVersions.delete(planSnapshotVersions.keys().next().value!)
    if (terminal) {
      const terminalSummary = planSummaryFromSnapshot(snapshot)
      if (terminalSummary) upsertPlanSummaryForThread(terminalSummary)
      const remaining = (livePlanMessagesByThreadId.value[snapshot.threadId] ?? [])
        .filter(message => planMessageIdentity(snapshot.threadId, message) !== identity)
      const previousLive = (livePlanMessagesByThreadId.value[snapshot.threadId] ?? []).some(message => (
        planMessageIdentity(snapshot.threadId, message) === identity && message.plan?.lifecycle === 'live'
      ))
      const handoffPending = activeTurnIdByThreadId.value[snapshot.threadId] === snapshot.turnId
        || (previousLive && loadMessagePromiseByThreadId.has(snapshot.threadId))
      // Only hand off a currently visible turn while its history is pending.
      // A reconnect can carry old terminal snapshots outside the loaded page;
      // those stay in summary history until their own turn is loaded.
      setLivePlanMessagesForThread(snapshot.threadId, handoffPending ? [...remaining, {
        id: terminalSummary?.id || snapshot.messageId,
        role: 'assistant', text: snapshot.text || buildPlanMessageText(snapshot),
        timestampIso: snapshot.createdAtIso, messageType: 'plan.summary', turnId: snapshot.turnId,
        plan: { kind: snapshot.kind, itemId: snapshot.itemId, truncated: snapshot.truncated, explanation: snapshot.explanation, steps: snapshot.steps,
          lifecycle: snapshot.lifecycle, revision: snapshot.revision, updatedAtIso: snapshot.updatedAtIso, isStreaming: false },
      }] : remaining)
    } else {
      const plan: UiPlanData = {
        kind: snapshot.kind,
        itemId: snapshot.itemId,
        truncated: snapshot.truncated,
        explanation: snapshot.explanation,
        steps: snapshot.steps,
        isStreaming: snapshot.lifecycle === 'live',
        lifecycle: snapshot.lifecycle,
        revision: snapshot.revision,
        updatedAtIso: snapshot.updatedAtIso,
      }
      upsertLivePlanMessage(snapshot.threadId, {
        id: snapshot.messageId,
        role: 'assistant',
        text: snapshot.text || buildPlanMessageText(plan),
        timestampIso: snapshot.createdAtIso,
        messageType: 'plan.live',
        plan,
        turnId: snapshot.turnId,
      })
    }
    touchThreadHistoryCache(snapshot.threadId)
  }

  function applyReadyActivePlanSnapshots(params: Record<string, unknown> | null): void {
    authoritativePlanSnapshots = params?.planSnapshotsVersion === 1 || authoritativePlanSnapshots
    planPersistenceWarning.value = params?.planPersistenceWarning === true
      ? '计划进度暂时无法保存；请保持页面打开，稍后重试。' : ''
    const rawSnapshots = Array.isArray(params?.activePlans) ? params.activePlans : []
    for (const snapshot of rawSnapshots) applyActivePlanSnapshot(snapshot)
  }

  function readPlanUpdate(notification: RpcNotification): { threadId: string; message: UiMessage } | null {
    if (authoritativePlanSnapshots || notification.method !== 'turn/plan/updated') return null
    const params = asRecord(notification.params)
    const threadId = extractThreadIdFromNotification(notification)
    const turnId = readString(params?.turnId) || readString(params?.turn_id)
    const rawSteps = Array.isArray(params?.plan) ? params?.plan : []
    const steps: UiPlanStep[] = rawSteps
      .map((row) => asRecord(row))
      .map((row) => ({
        step: readString(row?.step),
        status: normalizePlanStepStatus(row?.status),
      }))
      .filter((row) => row.step.length > 0)

    if (!threadId || !turnId) return null

    const explanation = readString(params?.explanation).trim()
    const plan: UiPlanData = {
      kind: 'checklist',
      explanation: explanation || undefined,
      steps,
      isStreaming: true,
      lifecycle: 'live',
    }
    const existing = (livePlanMessagesByThreadId.value[threadId] ?? [])
      .find((message) => message.id === `${turnId}:plan`)

    return {
      threadId,
      message: {
        id: `${turnId}:plan`,
        role: 'assistant',
        text: buildPlanMessageText(plan),
        timestampIso: existing?.timestampIso ?? timestampFromNotification(notification),
        messageType: 'plan.live',
        plan,
      },
    }
  }

  function readPlanDelta(notification: RpcNotification): { threadId: string; message: UiMessage } | null {
    if (authoritativePlanSnapshots || notification.method !== 'item/plan/delta') return null
    const params = asRecord(notification.params)
    const threadId = extractThreadIdFromNotification(notification)
    const turnId = readString(params?.turnId) || readString(params?.turn_id)
    const delta = readString(params?.delta)
    if (!threadId || !turnId || !delta) return null

    const itemId = readString(params?.itemId) || `${turnId}:proposal`
    const messageId = itemId
    const existing = (livePlanMessagesByThreadId.value[threadId] ?? []).find((message) => message.id === messageId)
    const nextText = `${existing?.text ?? ''}${delta}`
    const nextPlan: UiPlanData = { ...(existing?.plan ?? { steps: [] }), kind: 'proposal', itemId,
      isStreaming: true, lifecycle: 'live', revision: undefined, updatedAtIso: undefined }

    return {
      threadId,
      message: {
        id: messageId,
        role: 'assistant',
        text: nextText,
        timestampIso: existing?.timestampIso ?? timestampFromNotification(notification),
        messageType: 'plan.live',
        plan: nextPlan,
      },
    }
  }

  function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  }

  function readString(value: unknown): string {
    return typeof value === 'string' ? value : ''
  }

  function readNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }

  function getRateLimitSnapshotKey(snapshot: UiRateLimitSnapshot): string {
    return snapshot.limitId?.trim() || snapshot.limitName?.trim() || '__default__'
  }

  function normalizeRateLimitWindow(value: unknown): UiRateLimitSnapshot['primary'] {
    const record = asRecord(value)
    if (!record) return null

    const windowValue = readNumber(record.windowDurationMins)
    return {
      usedPercent: clamp(readNumber(record.usedPercent) ?? 0, 0, 100),
      windowDurationMins: windowValue,
      windowMinutes: windowValue,
      resetsAt: readNumber(record.resetsAt),
    }
  }

  function normalizeRateLimitSnapshot(value: unknown): UiRateLimitSnapshot | null {
    const record = asRecord(value)
    if (!record) return null

    const credits = asRecord(record.credits)
    return {
      limitId: readString(record.limitId) || null,
      limitName: readString(record.limitName) || null,
      primary: normalizeRateLimitWindow(record.primary),
      secondary: normalizeRateLimitWindow(record.secondary),
      credits: credits
        ? {
            hasCredits: credits.hasCredits === true,
            unlimited: credits.unlimited === true,
            balance: readString(credits.balance) || null,
          }
        : null,
      planType: readString(record.planType) || null,
    }
  }

  function normalizeRateLimitSnapshotsPayload(value: unknown): UiRateLimitSnapshot[] {
    const record = asRecord(value)
    if (!record) return []

    const next: UiRateLimitSnapshot[] = []
    const seen = new Set<string>()
    const pushSnapshot = (snapshot: UiRateLimitSnapshot | null): void => {
      if (!snapshot) return
      const key = getRateLimitSnapshotKey(snapshot)
      if (seen.has(key)) return
      seen.add(key)
      next.push(snapshot)
    }

    pushSnapshot(normalizeRateLimitSnapshot(record.rateLimits))

    const byLimitId = asRecord(record.rateLimitsByLimitId)
    if (byLimitId) {
      for (const snapshot of Object.values(byLimitId)) {
        pushSnapshot(normalizeRateLimitSnapshot(snapshot))
      }
    }

    return next
  }

  function normalizeTokenUsageBreakdown(value: unknown): UiTokenUsageBreakdown | null {
    const record = asRecord(value)
    if (!record) return null

    const totalTokens = readNumber(record.totalTokens ?? record.total_tokens)
    const inputTokens = readNumber(record.inputTokens ?? record.input_tokens)
    const cachedInputTokens = readNumber(record.cachedInputTokens ?? record.cached_input_tokens)
    const outputTokens = readNumber(record.outputTokens ?? record.output_tokens)
    const reasoningOutputTokens = readNumber(record.reasoningOutputTokens ?? record.reasoning_output_tokens)
    if (
      totalTokens === null ||
      inputTokens === null ||
      cachedInputTokens === null ||
      outputTokens === null ||
      reasoningOutputTokens === null
    ) {
      return null
    }

    return {
      totalTokens,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens,
    }
  }

  function normalizeThreadTokenUsage(value: unknown): UiThreadTokenUsage | null {
    const record = asRecord(value)
    if (!record) return null

    const total = normalizeTokenUsageBreakdown(record.total)
    const last = normalizeTokenUsageBreakdown(record.last)
    if (!total || !last) return null

    const modelContextWindow = readNumber(record.modelContextWindow ?? record.model_context_window)
    const currentContextTokens = last.totalTokens
    const remainingContextTokens = typeof modelContextWindow === 'number'
      ? Math.max(modelContextWindow - currentContextTokens, 0)
      : null
    const remainingContextPercent = typeof modelContextWindow === 'number' && modelContextWindow > 0
      ? clamp(Math.round((remainingContextTokens ?? 0) / modelContextWindow * 100), 0, 100)
      : null

    return {
      total,
      last,
      modelContextWindow,
      currentContextTokens,
      remainingContextTokens,
      remainingContextPercent,
    }
  }

  function readThreadTokenUsageUpdate(notification: RpcNotification): { threadId: string; usage: UiThreadTokenUsage } | null {
    if (notification.method !== 'thread/tokenUsage/updated') return null
    const params = asRecord(notification.params)
    const threadId = extractThreadIdFromNotification(notification)
    const usage = normalizeThreadTokenUsage(params?.tokenUsage ?? params?.token_usage)
    if (!threadId || !usage) return null
    return { threadId, usage }
  }

  function extractThreadIdFromNotification(notification: RpcNotification): string {
    const params = asRecord(notification.params)
    if (!params) return ''

    const directThreadId = readString(params.threadId)
    if (directThreadId) return directThreadId
    const snakeThreadId = readString(params.thread_id)
    if (snakeThreadId) return snakeThreadId

    const conversationId = readString(params.conversationId)
    if (conversationId) return conversationId
    const snakeConversationId = readString(params.conversation_id)
    if (snakeConversationId) return snakeConversationId

    const thread = asRecord(params.thread)
    const nestedThreadId = readString(thread?.id)
    if (nestedThreadId) return nestedThreadId

    const turn = asRecord(params.turn)
    const turnThreadId = readString(turn?.threadId)
    if (turnThreadId) return turnThreadId
    const turnSnakeThreadId = readString(turn?.thread_id)
    if (turnSnakeThreadId) return turnSnakeThreadId

    return ''
  }

  function readTurnErrorMessage(notification: RpcNotification): string {
    if (notification.method !== 'turn/completed') return ''
    const params = asRecord(notification.params)
    const turn = asRecord(params?.turn)
    if (!turn || (turn.status !== 'failed' && turn.status !== 'interrupted')) return ''
    const errorPayload = asRecord(turn.error)
    return readString(errorPayload?.message).trim()
  }

  function readNotificationErrorState(notification: RpcNotification): { message: string } | null {
    if (notification.method !== 'error') return null
    const params = asRecord(notification.params)
    if (params?.willRetry === true) return null
    const message = (
      readString(params?.message) ||
      readString(asRecord(params?.error)?.message)
    )
    if (!message) return null

    return { message }
  }

  function normalizeServerRequest(params: unknown): UiServerRequest | null {
    const row = asRecord(params)
    if (!row) return null

    const id = row.id
    const generation = row.generation
    const rawMethod = readString(row.method)
    const requestParams = row.params
    if (!isServerRequestId(id) || typeof generation !== 'number' || !Number.isInteger(generation) || !rawMethod) {
      return null
    }

    const requestParamRecord = asRecord(requestParams)
    const method = normalizePendingServerRequestMethod(rawMethod, requestParamRecord)
    const threadId = (
      readString(requestParamRecord?.threadId) ||
      readString(requestParamRecord?.thread_id) ||
      readString(requestParamRecord?.conversationId) ||
      readString(requestParamRecord?.conversation_id) ||
      GLOBAL_SERVER_REQUEST_SCOPE
    )
    const turnId = readString(requestParamRecord?.turnId) || readString(requestParamRecord?.turn_id)
    const itemId = (
      readString(requestParamRecord?.itemId) ||
      readString(requestParamRecord?.item_id) ||
      readString(requestParamRecord?.callId) ||
      readString(requestParamRecord?.call_id)
    )
    const receivedAtIso = readString(row.receivedAtIso) || new Date().toISOString()

    return {
      id,
      generation,
      method,
      threadId,
      turnId,
      itemId,
      receivedAtIso,
      params: requestParams ?? null,
    }
  }

  function normalizePendingServerRequestMethod(
    method: string,
    params: Record<string, unknown> | null,
  ): string {
    const normalized = method.trim()
    if (!normalized) return normalized

    if (
      normalized === 'item/commandExecution/requestApproval' ||
      normalized === 'execCommandApproval' ||
      normalized === 'exec_approval_request' ||
      looksLikeExecApprovalRequest(params)
    ) {
      return 'item/commandExecution/requestApproval'
    }

    if (
      normalized === 'item/fileChange/requestApproval' ||
      normalized === 'applyPatchApproval' ||
      normalized === 'apply_patch_approval_request' ||
      looksLikePatchApprovalRequest(params)
    ) {
      return 'item/fileChange/requestApproval'
    }

    if (
      normalized === 'item/tool/requestUserInput' ||
      normalized === 'request_user_input' ||
      normalized === 'request_user_input_async' ||
      looksLikeToolUserInputRequest(params)
    ) {
      return 'item/tool/requestUserInput'
    }

    if (
      normalized === 'mcpServer/elicitation/request' ||
      normalized === 'elicitation_request' ||
      looksLikeMcpServerElicitationRequest(params)
    ) {
      return 'mcpServer/elicitation/request'
    }

    if (normalized === 'item/permissions/requestApproval' || looksLikePermissionsApprovalRequest(params)) {
      return 'item/permissions/requestApproval'
    }

    if (
      normalized === 'item/tool/call' ||
      normalized === 'dynamic_tool_call_request' ||
      looksLikeToolCallRequest(params)
    ) {
      return 'item/tool/call'
    }

    return normalized
  }

  function looksLikeExecApprovalRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    const command = params.command
    if (Array.isArray(command) && command.some((part) => typeof part === 'string' && part.trim().length > 0)) {
      return true
    }
    if (typeof command === 'string' && command.trim().length > 0) {
      return true
    }
    return Array.isArray(params.commandActions)
  }

  function looksLikePatchApprovalRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    if (typeof params.grantRoot === 'string' && params.grantRoot.trim().length > 0) return true
    if (typeof params.grant_root === 'string' && params.grant_root.trim().length > 0) return true
    if (asRecord(params.fileChanges)) return true
    return asRecord(params.changes) !== null
  }

  function looksLikeToolUserInputRequest(params: Record<string, unknown> | null): boolean {
    return Boolean(params && Array.isArray(params.questions))
  }

  function looksLikeToolCallRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    return (
      typeof params.toolName === 'string' ||
      typeof params.tool_name === 'string' ||
      typeof params.name === 'string' ||
      Array.isArray(params.arguments)
    )
  }

  function looksLikeMcpServerElicitationRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    const mode = readString(params.mode)
    return (
      typeof params.serverName === 'string' &&
      typeof params.threadId === 'string' &&
      typeof params.message === 'string' &&
      (mode === 'form' || mode === 'url')
    )
  }

  function looksLikePermissionsApprovalRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    return (
      typeof params.threadId === 'string' &&
      typeof params.turnId === 'string' &&
      typeof params.itemId === 'string' &&
      asRecord(params.permissions) !== null
    )
  }

  function readToolRequestUserInputQuestionIds(request: UiServerRequest): string[] {
    if (request.method !== 'item/tool/requestUserInput') return []
    const params = asRecord(request.params)
    const questions = Array.isArray(params?.questions) ? params.questions : []
    const questionIds: string[] = []

    for (const row of questions) {
      const question = asRecord(row)
      const id = readString(question?.id).trim()
      if (id) {
        questionIds.push(id)
      }
    }

    return questionIds
  }

  function upsertPendingServerRequest(request: UiServerRequest): void {
    pendingServerRequestsRevision += 1
    const threadId = request.threadId || GLOBAL_SERVER_REQUEST_SCOPE
    const current = pendingServerRequestsByThreadId.value[threadId] ?? []
    const index = current.findIndex((row) => row.id === request.id)
    const nextRows = [...current]
    if (index >= 0) {
      nextRows.splice(index, 1, request)
    } else {
      nextRows.push(request)
    }

    pendingServerRequestsByThreadId.value = {
      ...pendingServerRequestsByThreadId.value,
      [threadId]: nextRows.sort((first, second) => first.receivedAtIso.localeCompare(second.receivedAtIso)),
    }
    applyThreadFlags()
  }

  function removePendingServerRequestById(requestId: UiServerRequest['id'], generation?: number, expectedThreadId = ''): UiServerRequest[] {
    pendingServerRequestsRevision += 1
    const next: Record<string, UiServerRequest[]> = {}
    const removed: UiServerRequest[] = []
    for (const [threadId, requests] of Object.entries(pendingServerRequestsByThreadId.value)) {
      const filtered = requests.filter((request) => {
        const matches = request.id === requestId && (generation === undefined || request.generation === generation)
          && (!expectedThreadId || request.threadId === expectedThreadId)
        if (matches) removed.push(request)
        return !matches
      })
      if (filtered.length > 0) {
        next[threadId] = filtered
      }
    }
    pendingServerRequestsByThreadId.value = next
    applyThreadFlags()
    return removed
  }

  function replacePendingServerRequests(requests: UiServerRequest[]): void {
    const next: Record<string, UiServerRequest[]> = {}
    for (const request of requests) {
      const threadId = request.threadId || GLOBAL_SERVER_REQUEST_SCOPE
      const current = next[threadId] ?? []
      current.push(request)
      next[threadId] = current
    }

    for (const rows of Object.values(next)) {
      rows.sort((first, second) => first.receivedAtIso.localeCompare(second.receivedAtIso))
    }

    pendingServerRequestsByThreadId.value = next
  }

  function handleServerRequestNotification(notification: RpcNotification): boolean {
    if (notification.method === 'server/request') {
      const request = normalizeServerRequest(notification.params)
      if (!request) return true
      upsertPendingServerRequest(request)
      return true
    }

    if (notification.method === 'server/request/resolved' || notification.method === 'serverRequest/resolved') {
      const row = asRecord(notification.params)
      const id = row?.id ?? row?.requestId
      if (isServerRequestId(id)) {
        const generation = typeof row?.generation === 'number' ? row.generation : notification.generation
        if (notification.method === 'serverRequest/resolved' && generation === undefined) return true
        const removed = removePendingServerRequestById(id, generation, readString(row?.threadId))
        for (const request of removed) {
          if (
            request.method === 'item/tool/requestUserInput'
            && !respondingServerRequestKeys.has(serverRequestKey(request.id, request.generation))
          ) {
            void loadRequestUserInputHistoryForThread(request.threadId, { force: true })
          }
        }
      }
      return true
    }

    if (notification.method === 'server/requests/invalidated') {
      const row = asRecord(notification.params)
      const generation = typeof row?.generation === 'number' && Number.isInteger(row.generation)
        ? row.generation
        : undefined
      const requestIds = Array.isArray(row?.requestIds) ? row.requestIds : []
      for (const requestId of requestIds) {
        if (isServerRequestId(requestId)) {
          const removed = removePendingServerRequestById(requestId, generation)
          for (const request of removed) {
            if (request.method === 'item/tool/requestUserInput') {
              void recordRequestUserInputSummary(request, 'unanswered')
            }
          }
        }
      }
      return true
    }

    return false
  }

  function sanitizeDisplayText(value: string): string {
    return value.replace(/\s+/gu, ' ').trim()
  }

  function readTurnActivity(notification: RpcNotification): { threadId: string; activity: TurnActivityState } | null {
    const threadId = extractThreadIdFromNotification(notification)
    if (!threadId) return null

    if (notification.method === 'turn/started') {
      return {
        threadId,
        activity: {
          label: THINKING_ACTIVITY_LABEL,
          details: [],
        },
      }
    }

    if (notification.method === 'item/started') {
      const params = asRecord(notification.params)
      const item = asRecord(params?.item)
      const itemType = readString(item?.type).toLowerCase()
      if (itemType === 'reasoning') {
        return {
          threadId,
          activity: {
            label: THINKING_ACTIVITY_LABEL,
            details: [],
          },
        }
      }
      if (itemType === 'agentmessage') {
        return {
          threadId,
          activity: {
            label: 'Writing response',
            details: [],
          },
        }
      }
      if (itemType === 'commandexecution') {
        const cmd = readString(item?.command)
        return {
          threadId,
          activity: {
            label: 'Running command',
            details: cmd ? [cmd] : [],
          },
        }
      }
      if (itemType === 'filechange') {
        const changes = Array.isArray(item?.changes) ? item.changes : []
        const firstChange = changes[0] as Record<string, unknown> | undefined
        const path = readString(firstChange?.path)
        return {
          threadId,
          activity: {
            label: 'Applying changes',
            details: path ? [path] : [],
          },
        }
      }
    }

    if (notification.method === 'item/commandExecution/outputDelta') {
      return {
        threadId,
        activity: {
          label: 'Running command',
          details: [],
        },
      }
    }

    if (notification.method === 'item/fileChange/outputDelta') {
      return {
        threadId,
        activity: {
          label: 'Applying changes',
          details: [],
        },
      }
    }

    if (
      notification.method === 'item/reasoning/summaryTextDelta' ||
      notification.method === 'item/reasoning/summaryPartAdded' ||
      notification.method === 'item/reasoning/textDelta'
    ) {
      return {
        threadId,
        activity: {
          label: THINKING_ACTIVITY_LABEL,
          details: [],
        },
      }
    }

    if (notification.method === 'item/agentMessage/delta') {
      return {
        threadId,
        activity: {
          label: 'Writing response',
          details: [],
        },
      }
    }

    return null
  }

  function readTurnStartedInfo(notification: RpcNotification): TurnStartedInfo | null {
    if (notification.method !== 'turn/started') {
      return null
    }

    const params = asRecord(notification.params)
    if (!params) return null
    const threadId = extractThreadIdFromNotification(notification)
    if (!threadId) return null

    const turnPayload = asRecord(params.turn)
    const turnId =
      readString(turnPayload?.id) ||
      readString(params.turnId) ||
      `${threadId}:unknown`
    if (!turnId) return null

    const startedAtMs =
      parseIsoTimestamp(readString(turnPayload?.startedAt)) ??
      parseIsoTimestamp(readString(params.startedAt)) ??
      parseIsoTimestamp(notification.atIso) ??
      Date.now()

    return {
      threadId,
      turnId,
      startedAtMs,
    }
  }

  function readTurnCompletedInfo(notification: RpcNotification): TurnCompletedInfo | null {
    if (notification.method !== 'turn/completed') {
      return null
    }

    const params = asRecord(notification.params)
    if (!params) return null
    const threadId = extractThreadIdFromNotification(notification)
    if (!threadId) return null

    const turnPayload = asRecord(params.turn)
    const turnId =
      readString(turnPayload?.id) ||
      readString(params.turnId) ||
      `${threadId}:unknown`
    if (!turnId) return null

    const completedAtMs =
      parseIsoTimestamp(readString(turnPayload?.completedAt)) ??
      parseIsoTimestamp(readString(params.completedAt)) ??
      parseIsoTimestamp(notification.atIso) ??
      Date.now()

    const startedAtMs =
      parseIsoTimestamp(readString(turnPayload?.startedAt)) ??
      parseIsoTimestamp(readString(params.startedAt)) ??
      undefined

    return {
      threadId,
      turnId,
      completedAtMs,
      startedAtMs,
    }
  }

  function liveReasoningMessageId(reasoningItemId: string): string {
    return `${reasoningItemId}:live-reasoning`
  }

  function inferNextTurnIndex(threadId: string): number {
    const persisted = persistedMessagesByThreadId.value[threadId] ?? []
    let maxTurnIndex = -1
    for (const message of persisted) {
      if (typeof message.turnIndex === 'number' && Number.isFinite(message.turnIndex)) {
        maxTurnIndex = Math.max(maxTurnIndex, message.turnIndex)
      }
    }
    return maxTurnIndex + 1
  }

  function setTurnIndexForThread(threadId: string, turnId: string, turnIndex: number): void {
    if (!threadId || !turnId || !Number.isInteger(turnIndex) || turnIndex < 0) return
    const previous = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    if (previous[turnId] === turnIndex) return
    turnIndexByTurnIdByThreadId.value = {
      ...turnIndexByTurnIdByThreadId.value,
      [threadId]: {
        ...previous,
        [turnId]: turnIndex,
      },
    }
  }

  function replaceTurnIndexLookupForThread(threadId: string, nextLookup: Record<string, number>): void {
    const previous = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    const previousEntries = Object.entries(previous)
    const nextEntries = Object.entries(nextLookup)
    if (
      previousEntries.length === nextEntries.length
      && previousEntries.every(([turnId, turnIndex]) => nextLookup[turnId] === turnIndex)
    ) {
      return
    }

    turnIndexByTurnIdByThreadId.value = {
      ...turnIndexByTurnIdByThreadId.value,
      [threadId]: { ...nextLookup },
    }
  }

  function rebindLiveFileChangeTurnIndices(threadId: string): void {
    const current = liveFileChangeMessagesByThreadId.value[threadId]
    if (!current || current.length === 0) return

    const turnIndexByTurnId = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    let changed = false
    const next = current.map((message) => {
      if (typeof message.turnIndex === 'number' || !message.turnId) {
        return message
      }
      const turnIndex = turnIndexByTurnId[message.turnId]
      if (typeof turnIndex !== 'number') return message
      changed = true
      return { ...message, turnIndex }
    })

    if (!changed) return
    liveFileChangeMessagesByThreadId.value = {
      ...liveFileChangeMessagesByThreadId.value,
      [threadId]: next,
    }
  }

  function readReasoningStartedItemId(notification: RpcNotification): string {
    const params = asRecord(notification.params)
    if (!params) return ''

    if (notification.method === 'item/started') {
      const item = asRecord(params.item)
      if (!item || item.type !== 'reasoning') return ''
      return readString(item.id)
    }

    return ''
  }

  function readReasoningDelta(notification: RpcNotification): { messageId: string; delta: string } | null {
    const params = asRecord(notification.params)
    if (!params) return null

    // Канонический источник дельт для UI — уже нормализованный item/*.
    if (notification.method === 'item/reasoning/summaryTextDelta') {
      const itemId = readString(params.itemId)
      const delta = readString(params.delta)
      if (!itemId || !delta) return null
      return { messageId: liveReasoningMessageId(itemId), delta }
    }

    // codex also emits the full reasoning-chain stream as item/reasoning/textDelta
    // (alongside the summary stream). Without handling it, reasoning text the
    // model streams via this channel is dropped and the UI shows only the
    // summary, making long thinking phases look like a stall.
    if (notification.method === 'item/reasoning/textDelta') {
      const itemId = readString(params.itemId)
      const delta = readString(params.delta)
      if (!itemId || !delta) return null
      return { messageId: liveReasoningMessageId(itemId), delta }
    }

    return null
  }

  function readReasoningSectionBreakMessageId(notification: RpcNotification): string {
    const params = asRecord(notification.params)
    if (!params) return ''

    // Канонический source для section break — item/*
    if (notification.method === 'item/reasoning/summaryPartAdded') {
      const itemId = readString(params.itemId)
      if (!itemId) return ''
      return liveReasoningMessageId(itemId)
    }

    return ''
  }

  function readReasoningCompletedId(notification: RpcNotification): string {
    const params = asRecord(notification.params)
    if (!params) return ''

    if (notification.method === 'item/completed') {
      const item = asRecord(params.item)
      if (!item || item.type !== 'reasoning') return ''
      return liveReasoningMessageId(readString(item.id))
    }

    return ''
  }

  function readAgentMessageStartedId(notification: RpcNotification): string {
    const params = asRecord(notification.params)
    if (!params) return ''

    if (notification.method === 'item/started') {
      const item = asRecord(params.item)
      if (!item || item.type !== 'agentMessage') return ''
      return readString(item.id)
    }

    return ''
  }

  function readAgentMessageDelta(notification: RpcNotification): { messageId: string; delta: string } | null {
    const params = asRecord(notification.params)
    if (!params) return null

    // Канонический live-канал агентского текста.
    if (notification.method === 'item/agentMessage/delta') {
      const messageId = readString(params.itemId)
      const delta = readString(params.delta)
      if (!messageId || !delta) return null
      return { messageId, delta }
    }

    return null
  }

  function readAgentMessageCompleted(notification: RpcNotification): UiMessage | null {
    const params = asRecord(notification.params)
    if (!params) return null

    if (notification.method === 'item/completed') {
      const item = asRecord(params.item)
      if (!item || item.type !== 'agentMessage') return null
      const id = readString(item.id)
      const text = readString(item.text)
      if (!id || !text) return null
      return {
        id,
        role: 'assistant',
        text,
        timestampIso: timestampFromNotification(notification),
        messageType: 'agentMessage.live',
        ...(item.phase === 'commentary' || item.phase === 'final_answer' ? { phase: item.phase } : {}),
      }
    }

    return null
  }

  function toLocalImageUrl(path: string): string {
    return `/codex-local-image?path=${encodeURIComponent(path)}`
  }

  function toImageGenerationUrl(value: string): string {
    const trimmed = value.trim()
    if (!trimmed) return ''
    if (
      trimmed.startsWith('data:') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('/codex-local-image?')
    ) {
      return trimmed
    }
    const compact = trimmed.replace(/\s+/gu, '')
    if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(compact)) return ''
    return `data:image/png;base64,${compact}`
  }

  function readCompletedImageView(notification: RpcNotification): UiMessage | null {
    if (notification.method !== 'item/completed') return null
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    if (!item) return null
    const id = readString(item.id)
    if (!id) return null
    if (item.type === 'imageView') {
      const path = readString(item.path)
      if (!path) return null
      return {
        id,
        role: 'assistant',
        text: '',
        timestampIso: timestampFromNotification(notification),
        images: [toLocalImageUrl(path)],
        messageType: 'imageView',
      }
    }
    if (item.type !== 'imageGeneration' && item.type !== 'image_generation') return null
    const result = readString(item.result)
    const imageUrl = result ? toImageGenerationUrl(result) : ''
    if (!imageUrl) return null
    return {
      id,
      role: 'assistant',
      text: '',
      timestampIso: timestampFromNotification(notification),
      images: [imageUrl],
      messageType: 'imageView',

    }
  }

  function readCommandExecutionStarted(notification: RpcNotification): UiMessage | null {
    if (notification.method !== 'item/started') return null
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    if (!item || item.type !== 'commandExecution') return null
    const id = readString(item.id)
    const command = readString(item.command)
    if (!id) return null
    const cwd = typeof item.cwd === 'string' ? item.cwd : null
    const threadId = extractThreadIdFromNotification(notification)
    const turnId = readString(params?.turnId) || readString(params?.turn_id)
    const turnIndex = threadId && turnId
      ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId]
      : undefined
    return {
      id,
      role: 'system',
      text: command,
      messageType: 'commandExecution',
      commandExecution: { command, cwd, status: 'inProgress', aggregatedOutput: '', exitCode: null },
      turnId: turnId || undefined,
      turnIndex: typeof turnIndex === 'number' ? turnIndex : undefined,
    }
  }

  function readCommandOutputDelta(notification: RpcNotification): { itemId: string; delta: string } | null {
    if (notification.method !== 'item/commandExecution/outputDelta') return null
    const params = asRecord(notification.params)
    if (!params) return null
    const itemId = readString(params.itemId)
    const delta = readString(params.delta)
    if (!itemId || !delta) return null
    return { itemId, delta }
  }

  function readCommandExecutionCompleted(notification: RpcNotification): UiMessage | null {
    if (notification.method !== 'item/completed') return null
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    if (!item || item.type !== 'commandExecution') return null
    const id = readString(item.id)
    const command = readString(item.command)
    if (!id) return null
    const cwd = typeof item.cwd === 'string' ? item.cwd : null
    const statusRaw = readString(item.status)
    const status: CommandExecutionData['status'] =
      statusRaw === 'failed' ? 'failed' : statusRaw === 'declined' ? 'declined' : statusRaw === 'interrupted' ? 'interrupted' : 'completed'
    const aggregatedOutput = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : ''
    const exitCode = typeof item.exitCode === 'number' ? item.exitCode : null
    const threadId = extractThreadIdFromNotification(notification)
    const turnId = readString(params?.turnId) || readString(params?.turn_id)
    const turnIndex = threadId && turnId
      ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId]
      : undefined
    return {
      id,
      role: 'system',
      text: command,
      messageType: 'commandExecution',
      commandExecution: { command, cwd, status, aggregatedOutput, exitCode },
      turnId: turnId || undefined,
      turnIndex: typeof turnIndex === 'number' ? turnIndex : undefined,
    }
  }

  function readCompletedFileChange(notification: RpcNotification): UiMessage | null {
    if (notification.method !== 'item/completed') return null
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    if (!item || item.type !== 'fileChange') return null
    const id = readString(item.id)
    if (!id) return null
    const threadId = readString(params?.threadId)
    const turnId = readString(params?.turnId)
    const turnIndex = threadId && turnId
      ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId]
      : undefined

    const fileChanges = toUiFileChanges(item.changes)
    const fileChangeStatus = normalizeFileChangeStatus(item.status)
    if (fileChanges.length === 0 || fileChangeStatus !== 'completed') return null

    return {
      id,
      role: 'system',
      text: '',
      messageType: 'fileChange',
      fileChangeStatus,
      fileChanges,
      turnId: turnId || undefined,
      turnIndex: typeof turnIndex === 'number' ? turnIndex : undefined,
    }
  }

  function upsertLiveCommand(threadId: string, msg: UiMessage): void {
    const previous = liveCommandsByThreadId.value[threadId] ?? []
    const next = prepareTimelineMessages(threadId, upsertMessage(previous, msg))
    if (next === previous) return
    liveCommandsByThreadId.value = { ...liveCommandsByThreadId.value, [threadId]: next }
  }

  function removeLiveCommandsPersistedIn(threadId: string, persistedMessages: UiMessage[]): void {
    const current = liveCommandsByThreadId.value[threadId]
    if (!current || current.length === 0) return
    const persistedIds = new Set(persistedMessages.map(messageIdentityKey))
    const next = current.filter((message) => !persistedIds.has(messageIdentityKey(message)))
    if (next.length === current.length) return
    if (next.length === 0) {
      liveCommandsByThreadId.value = omitKey(liveCommandsByThreadId.value, threadId)
    } else {
      liveCommandsByThreadId.value = { ...liveCommandsByThreadId.value, [threadId]: next }
    }
  }

  function removeLiveFileChangesPersistedIn(threadId: string, persistedMessages: UiMessage[]): void {
    const current = liveFileChangeMessagesByThreadId.value[threadId]
    if (!current || current.length === 0) return
    const persistedIds = new Set(persistedMessages.map(messageIdentityKey))
    const persistedTurnIds = new Set(
      persistedMessages
        .filter((message) => message.messageType === 'fileChange' && typeof message.turnId === 'string' && message.turnId.length > 0)
        .map((message) => message.turnId as string),
    )
    const persistedTurnIndices = new Set(
      persistedMessages
        .filter((message) => message.messageType === 'fileChange' && typeof message.turnIndex === 'number')
        .map((message) => message.turnIndex as number),
    )
    const next = current.filter((message) => (
      !persistedIds.has(messageIdentityKey(message))
      && !(message.turnId && persistedTurnIds.has(message.turnId))
      && !(typeof message.turnIndex === 'number' && persistedTurnIndices.has(message.turnIndex))
    ))
    if (next.length === current.length) return
    if (next.length === 0) {
      liveFileChangeMessagesByThreadId.value = omitKey(liveFileChangeMessagesByThreadId.value, threadId)
    } else {
      liveFileChangeMessagesByThreadId.value = { ...liveFileChangeMessagesByThreadId.value, [threadId]: next }
    }
  }

  function isAgentContentEvent(notification: RpcNotification): boolean {
    if (notification.method === 'item/agentMessage/delta') {
      return true
    }

    const params = asRecord(notification.params)
    if (!params) return false

    if (notification.method === 'item/completed') {
      const item = asRecord(params.item)
      return item?.type === 'agentMessage'
    }

    return false
  }

  function applyQueueHandoffNotification(notification: RpcNotification): boolean {
    if (notification.method !== 'codex-ui/thread-queue-updated') return false
    const params = asRecord(notification.params)
    const threadId = readString(params?.threadId)
    const queueId = readString(params?.queueId)
    const action = readString(params?.action)
    if (!threadId || !queueId) return true

    const queue = queuedMessagesByThreadId.value[threadId] ?? []
    const index = queue.findIndex((message) => message.id === queueId)
    if (index >= 0) {
      const current = queue[index]
      let nextMessage = current
      if (action === 'claimed' || action === 'confirmed') {
        const claimedAtMs = readNumber(params?.claimedAtMs)
        const turnId = readString(params?.turnId)
        nextMessage = {
          ...current,
          deliveryState: 'claimed',
          ...(typeof claimedAtMs === 'number' && claimedAtMs > 0 ? { claimedAtMs } : {}),
          ...(turnId ? { turnId } : {}),
        }
      } else if (action === 'restored') {
        nextMessage = { ...current }
        delete nextMessage.deliveryState
        delete nextMessage.claimedAtMs
        delete nextMessage.turnId
        removeQueueHandoffReleaseId(threadId, queueId)
      }
      if (nextMessage !== current) {
        const nextQueue = [...queue]
        nextQueue[index] = nextMessage
        queuedMessagesByThreadId.value = {
          ...queuedMessagesByThreadId.value,
          [threadId]: nextQueue,
        }
      }
    }
    scheduleQueueHandoffReleaseAfterRender(threadId)
    scheduleQueueStateRefresh(threadId, { immediate: false })
    return true
  }

  function applyRealtimeUpdates(notification: RpcNotification): void {
    if (handleServerRequestNotification(notification)) {
      return
    }
    if (applyQueueHandoffNotification(notification)) return
    if (runtimeNoticeStore.observe(notification.method, notification.params)) {
      runtimeNoticesByThreadId.value = runtimeNoticeStore.snapshot()
      const threadId = extractThreadIdFromNotification(notification)
      if (threadId) bumpRuntimeStateLifecycleEpoch(threadId)
    }

    if (notification.method === 'account/rateLimits/updated') {
      scheduleRateLimitRefresh()
    }

    if (notification.method === 'thread/name/updated') {
      const params = asRecord(notification.params)
      const threadId = readString(params?.threadId)
      const threadName = readString(params?.threadName)
      if (threadId && threadName) {
        threadTitleById.value = { ...threadTitleById.value, [threadId]: threadName }
        applyThreadFlags()
        void persistThreadTitle(threadId, threadName)
      }
    }

    if (notification.method === 'account/rateLimits/updated') {
      setCodexRateLimit(pickCodexRateLimitSnapshot(notification.params))
      return
    }

    const tokenUsageUpdate = readThreadTokenUsageUpdate(notification)
    if (tokenUsageUpdate) {
      setThreadTokenUsage(tokenUsageUpdate.threadId, tokenUsageUpdate.usage)
      return
    }

    const startedTurn = readTurnStartedInfo(notification)
    if (startedTurn && shouldIgnoreStartedTurn(startedTurn)) return

    const turnActivity = readTurnActivity(notification)
    if (turnActivity) {
      setTurnActivityForThread(turnActivity.threadId, turnActivity.activity)
    }

    const notificationThreadId = extractThreadIdFromNotification(notification)
    const notificationParams = asRecord(notification.params)
    const notificationTurnId =
      readString(notificationParams?.turnId)
      || readString(notificationParams?.turn_id)
      || readString(asRecord(notificationParams?.turn)?.id)
      || (notificationThreadId ? activeTurnIdByThreadId.value[notificationThreadId] ?? '' : '')
    const bindNotificationTurn = (message: UiMessage): UiMessage => (
      notificationTurnId && !message.turnId ? { ...message, turnId: notificationTurnId } : message
    )
    if (notificationThreadId && notificationTurnId && ['item/started', 'item/completed'].includes(notification.method)) {
      const item = asRecord(notificationParams?.item)
      if (item?.type === 'userMessage') {
        const incoming = normalizePaginatedThreadItemsV2([{ turnId: notificationTurnId, item }])
        const previous = persistedMessagesByThreadId.value[notificationThreadId] ?? []
        setPersistedMessagesForThread(notificationThreadId, mergeMessages(previous, incoming, { preserveMissing: true }))
      }
    }
    const notificationErrorState = readNotificationErrorState(notification)
    if (!notificationErrorState && notificationThreadId) {
      clearTransientTurnErrorForThread(notificationThreadId)
    }

    if (startedTurn) {
      bumpRuntimeStateLifecycleEpoch(startedTurn.threadId)
      liveDeltaBuffer.discardThread(startedTurn.threadId)
      if (startedTurn.threadId in agentProgressByThreadId.value) {
        agentProgressByThreadId.value = omitKey(agentProgressByThreadId.value, startedTurn.threadId)
      }
      invalidateAgentProgressLoadForThread(startedTurn.threadId)
      latestRuntimeStateByThreadId.delete(startedTurn.threadId)
      optimisticTurnStartedAtByThreadId.delete(startedTurn.threadId)
      pendingTurnStartsById.set(startedTurn.turnId, startedTurn)
      if (readThreadHistoryMode(startedTurn.threadId) === 'legacy') {
        setTurnIndexForThread(startedTurn.threadId, startedTurn.turnId, inferNextTurnIndex(startedTurn.threadId))
      }
      activeTurnIdByThreadId.value = {
        ...activeTurnIdByThreadId.value,
        [startedTurn.threadId]: startedTurn.turnId,
      }
      maybeUnblockInterruptForActiveTurn(startedTurn.threadId, startedTurn.turnId)
      markPreviousLivePlansIncomplete(startedTurn.threadId, startedTurn.turnId, notification.atIso)
      clearLiveFileChangesForThread(startedTurn.threadId)
      setTurnSummaryForThread(startedTurn.threadId, null)
      setTurnErrorForThread(startedTurn.threadId, null)
      setThreadInProgress(startedTurn.threadId, true)
      scheduleQueueStateRefresh(startedTurn.threadId)
      if (eventUnreadByThreadId.value[startedTurn.threadId]) {
        eventUnreadByThreadId.value = omitKey(eventUnreadByThreadId.value, startedTurn.threadId)
      }
    }

    const completedTurn = readTurnCompletedInfo(notification)
    const turnErrorMessage = readTurnErrorMessage(notification)

    let completionEndsActiveRun = false
    if (completedTurn) {
      const rawCompletedStatus = readString(asRecord(asRecord(notification.params)?.turn)?.status).toLowerCase()
      const completedPlanLifecycle: UiTerminalPlanLifecycle = rawCompletedStatus.includes('interrupt') || rawCompletedStatus.includes('cancel')
        ? 'interrupted'
        : turnErrorMessage || rawCompletedStatus.includes('fail') || rawCompletedStatus.includes('error')
          ? 'failed'
          : 'completed'
      finalizeLivePlanMessage(
        completedTurn.threadId,
        completedTurn.turnId,
        completedPlanLifecycle,
        notification.atIso,
      )
      recordTerminalTurn(completedTurn.threadId, completedTurn.turnId, completedTurn.completedAtMs)
      const startedTurnState = pendingTurnStartsById.get(completedTurn.turnId)
      if (startedTurnState) {
        pendingTurnStartsById.delete(completedTurn.turnId)
      }

      const rawDurationMs =
        readNumber(asRecord(notification.params)?.durationMs) ??
        readNumber(asRecord(asRecord(notification.params)?.turn)?.durationMs) ??
        (typeof completedTurn.startedAtMs === 'number'
          ? completedTurn.completedAtMs - completedTurn.startedAtMs
          : null) ??
        (startedTurnState ? completedTurn.completedAtMs - startedTurnState.startedAtMs : null)

      const durationMs = typeof rawDurationMs === 'number' ? Math.max(0, rawDurationMs) : 0
      const activeTurnId = activeTurnIdByThreadId.value[completedTurn.threadId] ?? ''
      const currentProgress = agentProgressByThreadId.value[completedTurn.threadId]
      const hasDifferentRunningProgress = Boolean(
        currentProgress
        && currentProgress.status === 'running'
        && currentProgress.turnId
        && currentProgress.turnId !== completedTurn.turnId,
      )
      const knownRuntimeState = latestRuntimeStateByThreadId.get(completedTurn.threadId)
      const hasDifferentRunningRuntime = Boolean(
        knownRuntimeState?.isRunning
        && knownRuntimeState.turnId
        && knownRuntimeState.turnId !== completedTurn.turnId,
      )
      const correctsInterruptedOverlap = Boolean(
        currentProgress
        && currentProgress.status === 'interrupted'
        && currentProgress.turnId !== completedTurn.turnId
        && (!activeTurnId || currentProgress.turnId === activeTurnId)
        && completedTurn.completedAtMs >= currentProgress.mainLastActivityAtMs
        && !hasDifferentRunningRuntime,
      )
      completionEndsActiveRun = (
        !activeTurnId
        || activeTurnId === completedTurn.turnId
        || correctsInterruptedOverlap
      ) && !hasDifferentRunningProgress && !hasDifferentRunningRuntime
      if (
        !completionEndsActiveRun
        && activeTurnId
        && activeTurnId !== completedTurn.turnId
        && optimisticTurnStartedAtByThreadId.has(completedTurn.threadId)
      ) {
        void reconcileThreadRuntimeState(completedTurn.threadId)
      }
      if (completionEndsActiveRun || correctsInterruptedOverlap) {
        invalidateAgentProgressLoadForThread(completedTurn.threadId)
        optimisticTurnStartedAtByThreadId.delete(completedTurn.threadId)
        setTurnSummaryForThread(completedTurn.threadId, {
          turnId: completedTurn.turnId,
          durationMs,
        })
      }
      if (completionEndsActiveRun) {
        // Drain the completing turn before clearing its active identity/discarding
        // pending buffers. Mobile reconnects can miss item/completed entirely.
        liveDeltaBuffer.flush(completedTurn.threadId, '', completedTurn.turnId)
      }
      if (completionEndsActiveRun && activeTurnId) {
        activeTurnIdByThreadId.value = omitKey(activeTurnIdByThreadId.value, completedTurn.threadId)
      }
      if (completionEndsActiveRun) {
        bumpRuntimeStateLifecycleEpoch(completedTurn.threadId)
        latestRuntimeStateByThreadId.delete(completedTurn.threadId)
        setThreadInProgress(completedTurn.threadId, false, { preserveLivePlans: true })
        setTurnActivityForThread(completedTurn.threadId, null)
      }
      if (currentProgress && (
        !currentProgress.turnId
        || currentProgress.turnId === completedTurn.turnId
        || correctsInterruptedOverlap
      )) {
        const phase: UiTurnProgress['phase'] = completedPlanLifecycle
        agentProgressByThreadId.value = {
          ...agentProgressByThreadId.value,
          [completedTurn.threadId]: {
            ...currentProgress,
            turnId: completedTurn.turnId,
            status: phase,
            phase,
            lastActivityAtMs: Math.max(currentProgress.lastActivityAtMs, completedTurn.completedAtMs),
            mainLastActivityAtMs: Math.max(currentProgress.mainLastActivityAtMs, completedTurn.completedAtMs),
            updatedAtMs: Math.max(currentProgress.updatedAtMs, completedTurn.completedAtMs),
          },
        }
      }
      markThreadUnreadByEvent(completedTurn.threadId)
      if (completionEndsActiveRun) {
        clearPendingTurnRequest(completedTurn.threadId)
        scheduleQueueStateRefresh(completedTurn.threadId)
      }
    }

    if (turnErrorMessage) {
      const failedThreadId = completedTurn?.threadId || extractThreadIdFromNotification(notification)
      if (failedThreadId) {
        setTurnErrorForThread(failedThreadId, turnErrorMessage)
      }
      error.value = turnErrorMessage
    } else if (completedTurn) {
      setTurnErrorForThread(completedTurn.threadId, null)
    }

    if (notificationErrorState) {
      const errorThreadId = notificationThreadId
      if (errorThreadId) {
        setTurnErrorForThread(errorThreadId, notificationErrorState.message)
      }
      error.value = notificationErrorState.message
    }

    const planUpdate = readPlanUpdate(notification)
    if (planUpdate) {
      const planMessage = bindNotificationTurn(planUpdate.message)
      upsertLivePlanMessage(planUpdate.threadId, planMessage)
      setTurnActivityForThread(planUpdate.threadId, {
        label: 'Planning',
        details: planMessage.plan?.steps.map((step) => step.step).slice(0, 2) ?? [],
      })
    }

    const planDelta = readPlanDelta(notification)
    if (planDelta) {
      upsertLivePlanMessage(planDelta.threadId, bindNotificationTurn(planDelta.message))
      setTurnActivityForThread(planDelta.threadId, {
        label: 'Planning',
        details: [],
      })
    }

    if (!notificationThreadId) return

    const startedAgentMessageId = readAgentMessageStartedId(notification)
    if (startedAgentMessageId) {
      activeReasoningItemIdByThreadId.delete(notificationThreadId)
    }

    const liveAgentMessageDelta = readAgentMessageDelta(notification)
    if (liveAgentMessageDelta) {
      liveDeltaBuffer.queueAgentText(
        notificationThreadId,
        liveAgentMessageDelta.messageId,
        liveAgentMessageDelta.delta,
        notificationTurnId,
      )
    }

    if (notification.method === 'item/started' || notification.method === 'item/completed') {
      const runtimeItem = normalizeRuntimeItem(asRecord(notification.params)?.item, notification.method === 'item/completed')
      if (runtimeItem) upsertLiveAgentMessage(notificationThreadId, bindNotificationTurn(runtimeItem))
    }

    const completedAgentMessage = readAgentMessageCompleted(notification)
    if (completedAgentMessage) {
      liveDeltaBuffer.flush(notificationThreadId, completedAgentMessage.id, notificationTurnId)
      if (notificationTurnId) liveDeltaBuffer.flush(notificationThreadId, completedAgentMessage.id, '')
      upsertLiveAgentMessage(notificationThreadId, bindNotificationTurn(completedAgentMessage), true)
    }

    const completedImageView = readCompletedImageView(notification)
    if (completedImageView) {
      upsertLiveAgentMessage(notificationThreadId, bindNotificationTurn(completedImageView))

    }

    const startedReasoningItemId = readReasoningStartedItemId(notification)
    if (startedReasoningItemId) {
      activeReasoningItemIdByThreadId.set(notificationThreadId, startedReasoningItemId)
    }

    const liveReasoningDelta = readReasoningDelta(notification)
    if (liveReasoningDelta) {
      appendLiveReasoningText(notificationThreadId, liveReasoningDelta.delta)
    }

    const sectionBreakMessageId = readReasoningSectionBreakMessageId(notification)
    if (sectionBreakMessageId) {
      liveDeltaBuffer.flush(notificationThreadId, notificationThreadId)
      const current = liveReasoningTextByThreadId.value[notificationThreadId] ?? ''
      if (current.trim().length > 0 && !current.endsWith('\n\n')) {
        setLiveReasoningText(notificationThreadId, `${current}\n\n`)
      }
    }

    const completedReasoningMessageId = readReasoningCompletedId(notification)
    if (completedReasoningMessageId) {
      if (completedReasoningMessageId === liveReasoningMessageId(activeReasoningItemIdByThreadId.get(notificationThreadId) ?? '')) {
        activeReasoningItemIdByThreadId.delete(notificationThreadId)
      }
    }

    const commandStarted = readCommandExecutionStarted(notification)
    if (commandStarted) {
      upsertLiveCommand(notificationThreadId, bindNotificationTurn(commandStarted))
      setTurnActivityForThread(notificationThreadId, { label: 'Running command', details: [commandStarted.commandExecution?.command ?? ''] })
    }

    const commandDelta = readCommandOutputDelta(notification)
    if (commandDelta) {
      liveDeltaBuffer.queueCommandOutput(
        notificationThreadId,
        commandDelta.itemId,
        commandDelta.delta,
        notificationTurnId,
      )
    }

    const commandCompleted = readCommandExecutionCompleted(notification)
    if (commandCompleted) {
      liveDeltaBuffer.flush(notificationThreadId, commandCompleted.id, notificationTurnId)
      upsertLiveCommand(notificationThreadId, bindNotificationTurn(commandCompleted))
    }

    const completedFileChange = readCompletedFileChange(notification)
    if (completedFileChange) {
      upsertLiveFileChangeMessage(notificationThreadId, bindNotificationTurn(completedFileChange))
    }

    if (isAgentContentEvent(notification)) {
      activeReasoningItemIdByThreadId.delete(notificationThreadId)
      liveDeltaBuffer.discardReasoningForThread(notificationThreadId)
      clearLiveReasoningForThread(notificationThreadId)
    }

    if (notification.method === 'turn/completed' && completionEndsActiveRun) {
      activeReasoningItemIdByThreadId.delete(notificationThreadId)
      shouldAutoScrollOnNextAgentEvent = false
      clearLiveReasoningForThread(notificationThreadId)
      if (liveCommandsByThreadId.value[notificationThreadId]) {
        liveCommandsByThreadId.value = omitKey(liveCommandsByThreadId.value, notificationThreadId)
      }
      const completedThreadId = extractThreadIdFromNotification(notification)
      if (completedThreadId) {
        clearDelayedTurnSync(completedThreadId)
        setThreadInProgress(completedThreadId, false)
        setTurnActivityForThread(completedThreadId, null)
        markThreadUnreadByEvent(completedThreadId)
        clearPendingTurnRequest(completedThreadId)
        scheduleQueueStateRefresh(completedThreadId)
      }
    }

  }

  function queueEventDrivenSync(notification: RpcNotification): void {
    // Goal snapshots (including resume's goal/cleared) update the native goal UI,
    // but contain no sidebar metadata. Re-reading all threads adds a duplicate
    // first page whenever an existing conversation is opened.
    if (notification.method === 'thread/tokenUsage/updated' || notification.method.startsWith('thread/goal/')) return

    const method = notification.method
    if (method === 'thread/status/changed') {
      const params = asRecord(notification.params)
      const threadId = extractThreadIdFromNotification(notification)
      const statusType = readString(asRecord(params?.status)?.type)
      const nextInProgress = statusType === 'active' || statusType === 'inProgress'
        ? true
        : statusType === 'idle' || statusType === 'notLoaded'
          ? false
          : null
      // Resuming a listed idle conversation emits notLoaded -> idle. Both are
      // the same sidebar state; title/order/history metadata is not changed by
      // this notification. Preserve refreshes for real transitions and unknown IDs.
      // A directly opened conversation can have a known summary while its project
      // is filtered out of the sidebar. Recognize it without adding a sidebar row.
      const alreadyKnown = threadId && (Boolean(threadSummaryById.value[threadId])
        || sourceGroups.value.some(group => group.threads.some(thread => thread.id === threadId)))
      if (alreadyKnown && nextInProgress !== null && (inProgressById.value[threadId] === true) === nextInProgress) return
    }
    const shouldRefreshMessages =
      method === 'turn/started' ||
      method === 'turn/completed' ||
      (method === 'item/completed' && asRecord(asRecord(notification.params)?.item)?.type === 'userMessage') ||
      method === 'error'
    const shouldRefreshThreads =
      method.startsWith('thread/') ||
      method === 'turn/completed'

    if (!shouldRefreshMessages && !shouldRefreshThreads) return

    const threadId = extractThreadIdFromNotification(notification)
    if (threadId && shouldRefreshMessages) {
      const completedTurn = method === 'turn/completed' ? readTurnCompletedInfo(notification) : null
      if (completedTurn && readThreadHistoryMode(threadId) === 'paginated') {
        const pending = pendingCompletedTurnReconciliationByThreadId.get(threadId) ?? new Set<string>()
        pending.add(completedTurn.turnId)
        pendingCompletedTurnReconciliationByThreadId.set(threadId, pending)
      } else {
        pendingThreadMessageRefresh.add(threadId)
      }
    }

    if (shouldRefreshThreads) {
      pendingThreadsRefresh = true
      pendingThreadsRefreshForce = true
    }

    if (eventSyncTimer !== null || typeof window === 'undefined') return
    eventSyncTimer = window.setTimeout(() => {
      eventSyncTimer = null
      void syncFromNotifications()
    }, EVENT_SYNC_DEBOUNCE_MS)
  }

  async function hydrateWorkspaceRootsStateIfNeeded(
    groups: UiProjectGroup[],
    rootsState: WorkspaceRootsState | null,
  ): Promise<void> {
    if (hasHydratedWorkspaceRootsState) return
    hasHydratedWorkspaceRootsState = true

    try {
      if (!rootsState) return
      const hydratedOrder: string[] = []
      for (const rootPath of getWorkspaceProjectOrderPaths(rootsState)) {
        const projectName = toProjectNameFromWorkspaceRoot(rootPath)
        if (hydratedOrder.includes(projectName)) continue
        hydratedOrder.push(projectName)
      }

      if (hydratedOrder.length > 0) {
        const mergedOrder = rootsState.projectOrder.length > 0
          ? mergeProjectOrder(hydratedOrder, groups)
          : mergeProjectOrder(projectOrder.value, groups)
        if (!areStringArraysEqual(projectOrder.value, mergedOrder)) {
          projectOrder.value = mergedOrder
        }
      }

      if (Object.keys(rootsState.labels).length > 0 || (rootsState.remoteProjects ?? []).length > 0) {
        const nextLabels = { ...projectDisplayNameById.value }
        let changed = false
        for (const [rootPath, label] of Object.entries(rootsState.labels)) {
          const normalizedRootPath = normalizePathForUi(rootPath).trim()
          const projectNames = [toProjectNameFromWorkspaceRoot(rootPath)]
          if (normalizedRootPath) projectNames.push(normalizedRootPath)
          for (const projectName of projectNames) {
            if (nextLabels[projectName] === label) continue
            nextLabels[projectName] = label
            changed = true
          }
        }
        for (const rootPath of rootsState.order) {
          const leafName = toProjectNameFromWorkspaceRoot(rootPath)
          const parentLeafName = toProjectName(getPathParent(rootPath))
          if (!parentLeafName.startsWith('.') || parentLeafName === leafName) continue
          const displayName = `${leafName} ${parentLeafName}`
          if (nextLabels[leafName] !== undefined || nextLabels[leafName] === displayName) continue
          nextLabels[leafName] = displayName
          changed = true
        }
        for (const remoteProject of rootsState.remoteProjects ?? []) {
          const label = getRemoteProjectDisplayName(remoteProject)
          if (nextLabels[remoteProject.id] === label) continue
          nextLabels[remoteProject.id] = label
          changed = true
        }
        if (changed) {
          projectDisplayNameById.value = nextLabels
        }
      }
    } catch {
      // Keep local storage fallback when global state is unavailable.
    }
  }

  async function loadThreadTitleCacheIfNeeded(options: { force?: boolean } = {}): Promise<void> {
    if (options.force !== true && Object.keys(threadTitleById.value).length > 0) return
    const titlesAtRequest = threadTitleById.value
    try {
      const cache = await getThreadTitleCache()
      if (Object.keys(cache.titles).length > 0) {
        const nextTitles = { ...cache.titles }
        for (const [threadId, title] of Object.entries(threadTitleById.value)) {
          if (title !== titlesAtRequest[threadId]) nextTitles[threadId] = title
        }
        threadTitleById.value = nextTitles
        applyThreadFlags()
      }
    } catch {
      // Title cache is optional; keep UI functional.
    }
  }

  async function loadWorkspaceRootsStateForThreadList(): Promise<WorkspaceRootsState | null> {
    return await getWorkspaceRootsState()
  }

  async function requestThreadTitleGeneration(threadId: string, prompt: string, model: string): Promise<void> {
    if (threadTitleById.value[threadId]) return
    const trimmed = prompt.trim()
    const normalizedModel = model.trim()
    if (!trimmed || !normalizedModel) return
    const truncated = trimmed.length > 300 ? trimmed.slice(0, 300) : trimmed
    try {
      const title = await generateThreadTitle(threadId, truncated, normalizedModel)
      if (!title || threadTitleById.value[threadId]) return
      threadTitleById.value = { ...threadTitleById.value, [threadId]: title }
      applyThreadFlags()
      void persistThreadTitle(threadId, title)
    } catch {
      // Title generation is best-effort.
    }
  }

  function filterGroupsByWorkspaceRoots(
    groups: UiProjectGroup[],
    rootsState: WorkspaceRootsState | null,
  ): UiProjectGroup[] {
    const duplicateLeafNames = collectDuplicateProjectLeafNames(groups, rootsState)
    const disambiguatedGroups = disambiguateProjectGroupsByCwd(groups, rootsState)
    const groupsWithWorkspaceRoots = addWorkspaceRootPlaceholderGroups(disambiguatedGroups, rootsState, duplicateLeafNames)
    if (!rootsState || (rootsState.order.length === 0 && (rootsState.remoteProjects ?? []).length === 0)) return groupsWithWorkspaceRoots
    const allowedProjectNames = new Set<string>()
    for (const projectName of getWorkspaceProjectOrderNames(rootsState, duplicateLeafNames)) {
      allowedProjectNames.add(projectName)
    }
    const filteredGroups = groupsWithWorkspaceRoots.filter((group) => {
      if (allowedProjectNames.has(group.projectName)) return true
      return isProjectlessGroup(group)
    })
    return orderGroupsByWorkspaceProjectOrder(filteredGroups, rootsState, duplicateLeafNames)
  }

  function applyThreadGroups(groups: UiProjectGroup[], rootsState: WorkspaceRootsState | null): void {
    groups = groups.map(group => ({ ...group, threads: group.threads.filter(thread => !isThreadDeleted(thread.id)) }))
    const visibleGroups = filterGroupsByWorkspaceRoots(groups, rootsState)
    const hasWorkspaceRootsState = Boolean(
      rootsState && (rootsState.order.length > 0 || rootsState.projectOrder.length > 0 || (rootsState.remoteProjects ?? []).length > 0),
    )

    const nextProjectOrder = rootsState?.projectOrder.length
      ? mergeProjectOrder(
        getWorkspaceProjectOrderNames(rootsState, collectDuplicateProjectLeafNames(groups, rootsState)),
        visibleGroups,
      )
      : mergeProjectOrder(projectOrder.value, visibleGroups)
    if (!areStringArraysEqual(projectOrder.value, nextProjectOrder)) {
      projectOrder.value = nextProjectOrder
      if (!hasWorkspaceRootsState) {
        saveProjectOrder(projectOrder.value)
      }
    }

    const orderedGroups = orderGroupsByProjectOrder(visibleGroups, projectOrder.value)
    const orderedThreadIds = new Set(flattenThreads(orderedGroups).map((thread) => thread.id))
    markServerListedThreads(orderedThreadIds)
    let nextInProgress = syncIncomingInProgressState(inProgressById.value, orderedGroups)
    let copiedForActiveTurns = false
    for (const [threadId, turnId] of Object.entries(activeTurnIdByThreadId.value)) {
      if (!turnId || nextInProgress[threadId] === true) continue
      if (!copiedForActiveTurns) {
        nextInProgress = { ...nextInProgress }
        copiedForActiveTurns = true
      }
      nextInProgress[threadId] = true
    }
    inProgressById.value = nextInProgress
    for (const [threadId, runtimeState] of latestRuntimeStateByThreadId) {
      if (!orderedThreadIds.has(threadId) && threadId !== selectedThreadId.value) continue
      if (runtimeState.isRunning) {
        if (inProgressById.value[threadId] !== true) {
          inProgressById.value = { ...inProgressById.value, [threadId]: true }
        }
      } else if (inProgressById.value[threadId] === true) {
        inProgressById.value = omitKey(inProgressById.value, threadId)
      }
    }
    const mergedWithInProgress = mergeIncomingWithLocalInProgressThreads(
      sourceGroups.value,
      orderedGroups,
      inProgressById.value,
    )
    sourceGroups.value = mergeThreadGroups(sourceGroups.value, mergedWithInProgress)
    inProgressById.value = pruneThreadStateMap(
      inProgressById.value,
      // Sidebar membership does not determine whether a directly viewed child
      // still has a running turn. Metadata follows the history cache lifecycle.
      new Set([
        ...flattenThreads(sourceGroups.value).map((thread) => thread.id),
        ...Object.keys(threadSummaryById.value),
        selectedThreadId.value,
      ]),
    )
    applyThreadFlags()
  }

  function normalizeQueueStateForPersistence(state: Record<string, QueuedMessage[]>): ThreadQueueState {
    const next: ThreadQueueState = {}
    for (const [threadId, queue] of Object.entries(state)) {
      const normalizedThreadId = threadId.trim()
      const editableQueue = queue.filter((message) => message.deliveryState !== 'claimed')
      if (!normalizedThreadId || editableQueue.length === 0) continue
      next[normalizedThreadId] = editableQueue.map((message) => ({
        id: message.id,
        text: message.text,
        imageUrls: [...message.imageUrls],
        skills: message.skills.map((skill) => ({ name: skill.name, path: skill.path })),
        ...(message.mentions?.length ? { mentions: message.mentions.map((mention) => ({ ...mention })) } : {}),
        fileAttachments: message.fileAttachments.map((attachment) => ({
          label: attachment.label,
          path: attachment.path,
          fsPath: attachment.fsPath,
        })),
        collaborationMode: message.collaborationMode,
        ...(message.speedMode ? { speedMode: message.speedMode } : {}),
        ...(message.model ? { model: message.model } : {}),
        ...(message.reasoningEffort ? { reasoningEffort: message.reasoningEffort } : {}),
      }))
    }
    return next
  }

  function persistQueueState(): void {
    void setThreadQueueState(normalizeQueueStateForPersistence(queuedMessagesByThreadId.value)).catch(() => {
      // Queue persistence is best-effort; keep the current in-memory queue usable.
    })
  }

  async function loadPersistedQueueStateIfNeeded(): Promise<void> {
    if (persistedQueueLoadPromise) return await persistedQueueLoadPromise
    if (hasLoadedPersistedQueueState) return
    const request = (async () => {
      try {
        const stateAtRequest = queuedMessagesByThreadId.value
        const persisted = await getThreadQueueState()
        // Queue writes made during startup have precedence over a stale snapshot.
        for (const [threadId, queue] of Object.entries(queuedMessagesByThreadId.value)) {
          if (queue !== stateAtRequest[threadId]) persisted[threadId] = queue
        }
        queuedMessagesByThreadId.value = persisted
        hasLoadedPersistedQueueState = true
      } catch {
        // A later explicit queue operation can retry loading the optional endpoint.
      }
    })().finally(() => {
      if (persistedQueueLoadPromise === request) persistedQueueLoadPromise = null
    })
    persistedQueueLoadPromise = request
    await request
  }

  function hasActiveInProgressThreads(): boolean {
    return Object.values(inProgressById.value).some((value) => value === true)
  }

  function afterPrimaryThreadPageApplied(): void {
    const flatThreads = flattenThreads(projectGroups.value)
    if (!threadListLoader.hasRemaining() && !threadListWarning.value) pruneThreadScopedState(flatThreads)

    const currentExists = flatThreads.some((thread) => thread.id === selectedThreadId.value)

    if (!hasExplicitThreadSelection && !currentExists && !selectedThreadId.value) {
      setSelectedThreadId(flatThreads[0]?.id ?? '')
    }
  }

  const threadListLoader = createThreadListLoader({
    fetchPage: getThreadGroupsPage,
    getBackgroundPageLimit: getBackgroundThreadListLimit,
    loadRootsState: loadWorkspaceRootsStateForThreadList,
    loadTitleCache: loadThreadTitleCacheIfNeeded,
    hydrateRootsState: hydrateWorkspaceRootsStateIfNeeded,
    applyGroups: applyThreadGroups,
    applyPendingGroups: (groups) => {
      const projectless = groups.map(group => ({ ...group, threads: group.threads.filter(thread => (
        !thread.cwd.trim() || isProjectlessChatPath(thread.cwd)
      )) })).filter(group => group.threads.length > 0)
      applyThreadGroups(projectless, null)
    },
    setRootsPending: (pending) => {
      threadListWarning.value = pending ? '项目目录仍在同步，部分聊天将在同步后显示；若持续未显示，请刷新重试。' : ''
    },
    hasLoadedThreads: () => hasLoadedThreads.value,
    setThreadsLoading: (loading) => {
      isLoadingThreads.value = loading
    },
    markThreadsLoaded: () => {
      hasLoadedThreads.value = true
    },
    hasActiveThreads: hasActiveInProgressThreads,
    afterPrimaryPageApplied: afterPrimaryThreadPageApplied,
  })

  function removeArchivedThreadFromLoadedLists(threadId: string): void {
    threadListLoader.removeThread(threadId)
    sourceGroups.value = removeThreadFromGroups(sourceGroups.value, threadId)
    inProgressById.value = omitKey(inProgressById.value, threadId)
    applyThreadFlags()
  }

  function loadThreads(options: { force?: boolean; restartPagination?: boolean } = {}): Promise<void> {
    return threadListLoader.load(options)
  }

  function mergeSearchThreads(threads: UiThread[]): void {
    threadListLoader.mergeThreads(threads.filter(thread => !isThreadDeleted(thread.id)))
  }

  function loadMoreThreads(): void {
    threadListLoader.loadMore()
  }

  async function loadMessages(threadId: string, options: { silent?: boolean; force?: boolean } = {}) {
    if (!threadId || isThreadDeleted(threadId) || deletingThreads.has(threadId)) {
      return
    }
    const recentLoadFailure =
      Date.now() - (lastMessageLoadFailureAtByThreadId.get(threadId) ?? 0) < RECENT_THREAD_MESSAGE_LOAD_REUSE_MS
    if (turnErrorByThreadId.value[threadId]?.transient && (options.silent === true || recentLoadFailure)) {
      return
    }

    const existingLoad = loadMessagePromiseByThreadId.get(threadId)
    if (existingLoad) {
      const existingLoadIsForced = forcedMessageLoadPromiseByThreadId.get(threadId) === existingLoad
      await existingLoad
      const existingLoadIsCurrent = historyLoadRevisionByPromise.get(existingLoad) === (historyMutationRevisionByThreadId.get(threadId) ?? 0)
      if (existingLoadIsCurrent && (!options.force || existingLoadIsForced)) return
      const newerLoad = loadMessagePromiseByThreadId.get(threadId)
      if (newerLoad) {
        await newerLoad
        return
      }
    }

    const hadLoadedMessages = loadedMessagesByThreadId.value[threadId] === true
    const shouldShowLoading = options.silent !== true && !hadLoadedMessages
    if (shouldShowLoading) {
      visibleMessageLoadOwnerThreadId = threadId
      isLoadingMessages.value = true
    }

    const loadGeneration = messageLoadGeneration
    const mutationRevision = historyMutationRevisionByThreadId.get(threadId) ?? 0
    const loadPromise = (async () => {
      try {
      void loadRequestUserInputHistoryForThread(threadId)
      void loadPlanSummaryHistoryForThread(threadId)
      const historyMode = await resolveThreadHistoryMode(threadId)
      const readHistoryMode = activeWriterReadOnlyThreadIds.has(threadId) ? 'legacy' : historyMode
      if (loadGeneration !== messageLoadGeneration || mutationRevision !== (historyMutationRevisionByThreadId.get(threadId) ?? 0) || isThreadDeleted(threadId)) return
      invalidateThreadHistoryCache(threadId, readHistoryMode)
      const alreadyLoaded = loadedMessagesByThreadId.value[threadId] === true
      const version = currentThreadVersion(threadId)
      const loadedVersion = loadedVersionByThreadId.value[threadId] ?? ''
      const loadedRecently =
        Date.now() - (lastMessageLoadAtByThreadId.get(threadId) ?? 0) < RECENT_THREAD_MESSAGE_LOAD_REUSE_MS
      const canReuseLoadedMessages =
        !options.force &&
        alreadyLoaded &&
        (
          loadedRecently ||
          (
            (version.length === 0 || loadedVersion === version) &&
            inProgressById.value[threadId] !== true
          )
        )

      if (canReuseLoadedMessages) {
        touchThreadHistoryCache(threadId)
        markThreadAsRead(threadId)
        return
      }

      const currentHistoryState = threadHistoryStateById.value[threadId]
      let detail: Awaited<ReturnType<typeof getThreadHistoryDetail>>
      try {
        detail = readHistoryMode === 'paginated' && currentHistoryState?.initialized === true
          ? {
              ...(await getOlderThreadHistoryPage(threadId, {
                historyMode: 'paginated',
                cursor: null,
              })),
              model: '',
              modelProvider: '',
              resumed: false,
              materialized: currentHistoryState.materialized,
            }
          : await getThreadHistoryDetail(threadId, readHistoryMode)
      } catch (unknownError) {
        if (readHistoryMode !== 'paginated' || !isActiveWriterConflictError(unknownError)) throw unknownError
        activeWriterReadOnlyThreadIds.add(threadId)
        invalidateThreadHistoryCache(threadId, 'legacy')
        detail = await getThreadHistoryDetail(threadId, 'legacy')
      }

      if (loadGeneration !== messageLoadGeneration || mutationRevision !== (historyMutationRevisionByThreadId.get(threadId) ?? 0) || isThreadDeleted(threadId)) return

      if (detail.modelProvider) {
        setThreadModelProviderId(threadId, detail.modelProvider)
      }
      if (detail.model && !readThreadModelPreference(threadId) && !hasCachedThreadModelSelection(threadId)) {
        setThreadModelId(threadId, detail.model.trim())
      }
      const previousHistoryState = threadHistoryStateById.value[threadId]
      const loadedTurnIds = mergeTurnIds(
        previousHistoryState?.mode === detail.historyMode ? previousHistoryState.loadedTurnIds : [],
        detail.turnIds,
      )
      threadHistoryStateById.value = {
        ...threadHistoryStateById.value,
        [threadId]: {
          mode: detail.historyMode,
          initialized: true,
          materialized: detail.materialized || previousHistoryState?.materialized === true,
          olderCursor: detail.olderCursor,
          hasMoreOlder: detail.hasMoreOlder,
          loadedTurnIds,
        },
      }
      if (detail.materialized) {
        activeWriterReadOnlyThreadIds.delete(threadId)
        resumedThreadById.value = {
          ...resumedThreadById.value,
          [threadId]: true,
        }
      }
      const { messages: nextMessages, inProgress, activeTurnId, turnIndexByTurnId } = detail
      const knownRuntimeState = latestRuntimeStateByThreadId.get(threadId)
      const hasOptimisticTurnStart = optimisticTurnStartedAtByThreadId.has(threadId)
      const currentActiveTurnId = activeTurnIdByThreadId.value[threadId] ?? ''
      const resolvedInProgress = hasOptimisticTurnStart || Boolean(currentActiveTurnId)
        ? true
        : (knownRuntimeState ? knownRuntimeState.isRunning : inProgress)
      const resolvedActiveTurnId = currentActiveTurnId || (
        knownRuntimeState?.isRunning && knownRuntimeState.turnId
          ? knownRuntimeState.turnId
          : (resolvedInProgress ? activeTurnId : '')
      )
      hasMoreOlderMessagesByThreadId.value = {
        ...hasMoreOlderMessagesByThreadId.value,
        [threadId]: detail.hasMoreOlder === true,
      }
      markThreadMessagesPersisted(threadId, nextMessages)
      replaceTurnIndexLookupForThread(threadId, turnIndexByTurnId)
      rebindLiveFileChangeTurnIndices(threadId)
      const previousPersisted = persistedMessagesByThreadId.value[threadId] ?? []
      const mergedMessages = mergeMessages(previousPersisted, nextMessages, {
        preserveMissing:
          detail.historyMode === 'paginated'
          || options.silent === true
          || hasOptimisticUserMessages(previousPersisted),
      })
      const persistedWithPlanMetadata = mergeLivePlanMetadataIntoPersisted(threadId, mergedMessages)
      setPersistedMessagesForThread(threadId, persistedWithPlanMetadata)
      reconcileLivePlansWithPersisted(threadId, persistedWithPlanMetadata, resolvedActiveTurnId)

      const previousLiveAgent = liveAgentMessagesByThreadId.value[threadId] ?? []
      if (resolvedInProgress) {
        const nextLiveAgent = removeRedundantLiveAgentMessages(previousLiveAgent, nextMessages)
        setLiveAgentMessagesForThread(threadId, nextLiveAgent)
      } else {
        clearLiveAgentMessagesForThread(threadId)
      }
      removeLiveCommandsPersistedIn(threadId, nextMessages)
      removeLiveFileChangesPersistedIn(threadId, nextMessages)

      loadedMessagesByThreadId.value = {
        ...loadedMessagesByThreadId.value,
        [threadId]: true,
      }
      lastMessageLoadAtByThreadId.set(threadId, Date.now())
      lastMessageLoadFailureAtByThreadId.delete(threadId)

      if (version) {
        loadedVersionByThreadId.value = {
          ...loadedVersionByThreadId.value,
          [threadId]: version,
        }
      }
      touchThreadHistoryCache(threadId)
      setThreadInProgress(threadId, resolvedInProgress)
      clearTransientTurnErrorForThread(threadId)
      if (resolvedActiveTurnId) {
        activeTurnIdByThreadId.value = {
          ...activeTurnIdByThreadId.value,
          [threadId]: resolvedActiveTurnId,
        }
      } else if (activeTurnIdByThreadId.value[threadId]) {
        activeTurnIdByThreadId.value = omitKey(activeTurnIdByThreadId.value, threadId)
      }
      if (!resolvedInProgress) {
        clearCompletedTurnLiveState(threadId)
      }
      markThreadAsRead(threadId)
      if (selectedThreadId.value === threadId && !agentProgressByThreadId.value[threadId]) {
        void loadAgentProgressSnapshot(threadId)
      }
      } catch (unknownError) {
        if (loadGeneration !== messageLoadGeneration || mutationRevision !== (historyMutationRevisionByThreadId.get(threadId) ?? 0) || isThreadDeleted(threadId)) return
        const message = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
        if (selectedThreadId.value === threadId) {
          setTurnErrorForThread(threadId, message, { transient: true })
        }
        lastMessageLoadFailureAtByThreadId.set(threadId, Date.now())
        throw unknownError
      } finally {
      if (shouldShowLoading && visibleMessageLoadOwnerThreadId === threadId) {
        visibleMessageLoadOwnerThreadId = ''
        isLoadingMessages.value = false
      }
      }
    })().finally(() => {
      if (loadMessagePromiseByThreadId.get(threadId) === loadPromise) {
        loadMessagePromiseByThreadId.delete(threadId)
      }
      if (forcedMessageLoadPromiseByThreadId.get(threadId) === loadPromise) {
        forcedMessageLoadPromiseByThreadId.delete(threadId)
      }
      enforceThreadHistoryCacheLimit()
    })

    loadMessagePromiseByThreadId.set(threadId, loadPromise)
    historyLoadRevisionByPromise.set(loadPromise, mutationRevision)
    if (options.force === true) {
      forcedMessageLoadPromiseByThreadId.set(threadId, loadPromise)
    }
    await loadPromise
  }

  async function loadOlderMessages(threadId: string = selectedThreadId.value): Promise<void> {
    if (!threadId) return
    if (loadingOlderMessagesByThreadId.value[threadId] === true) return
    if (hasMoreOlderMessagesByThreadId.value[threadId] !== true) return

    const historyMode = readThreadHistoryMode(threadId)
    const historyState = threadHistoryStateById.value[threadId]
    const beforeTurnId = historyMode === 'legacy' ? getFirstPersistedTurnId(threadId) : ''
    const cursor = historyMode === 'paginated' ? historyState?.olderCursor ?? null : null
    if ((historyMode === 'legacy' && !beforeTurnId) || (historyMode === 'paginated' && !cursor)) {
      hasMoreOlderMessagesByThreadId.value = {
        ...hasMoreOlderMessagesByThreadId.value,
        [threadId]: false,
      }
      return
    }

    loadingOlderMessagesByThreadId.value = {
      ...loadingOlderMessagesByThreadId.value,
      [threadId]: true,
    }

    const loadGeneration = messageLoadGeneration
    const mutationRevision = historyMutationRevisionByThreadId.get(threadId) ?? 0
    try {
      const page = await getOlderThreadHistoryPage(threadId, {
        historyMode,
        cursor,
        beforeTurnId,
      })
      if (loadGeneration !== messageLoadGeneration || mutationRevision !== (historyMutationRevisionByThreadId.get(threadId) ?? 0) || readThreadHistoryMode(threadId) !== page.historyMode) return
      const previousPersisted = persistedMessagesByThreadId.value[threadId] ?? []
      const mergedMessages = mergeMessages(page.messages, previousPersisted, { preserveMissing: true })
      setPersistedMessagesForThread(threadId, mergedMessages)
      replaceTurnIndexLookupForThread(threadId, {
        ...(turnIndexByTurnIdByThreadId.value[threadId] ?? {}),
        ...page.turnIndexByTurnId,
      })
      rebindLiveFileChangeTurnIndices(threadId)
      hasMoreOlderMessagesByThreadId.value = {
        ...hasMoreOlderMessagesByThreadId.value,
        [threadId]: page.hasMoreOlder,
      }
      const previousHistoryState = threadHistoryStateById.value[threadId]
      threadHistoryStateById.value = {
        ...threadHistoryStateById.value,
        [threadId]: {
          mode: page.historyMode,
          initialized: true,
          materialized: previousHistoryState?.materialized === true,
          olderCursor: page.olderCursor,
          hasMoreOlder: page.hasMoreOlder,
          loadedTurnIds: mergeTurnIds(page.turnIds, previousHistoryState?.loadedTurnIds ?? []),
        },
      }
      touchThreadHistoryCache(threadId)
    } catch (loadError) {
      if (loadGeneration !== messageLoadGeneration || mutationRevision !== (historyMutationRevisionByThreadId.get(threadId) ?? 0)) return
      error.value = loadError instanceof Error ? loadError.message : 'Failed to load earlier messages'
      throw loadError
    } finally {
      if (loadGeneration === messageLoadGeneration) {
        loadingOlderMessagesByThreadId.value = {
          ...loadingOlderMessagesByThreadId.value,
          [threadId]: false,
        }
      }
    }
  }

  async function reconcilePaginatedTurnItemsNow(threadId: string, turnId: string): Promise<boolean> {
    if (!threadId || !turnId || readThreadHistoryMode(threadId) !== 'paginated') return false

    const loadGeneration = messageLoadGeneration
    const mutationRevision = historyMutationRevisionByThreadId.get(threadId) ?? 0
    const collectedMessages: UiMessage[] = []
    const seenCursors = new Set<string>()
    let cursor: string | null = null
    let fullyLoaded = false

    for (let pageIndex = 0; pageIndex < 4; pageIndex += 1) {
      const page = await getThreadTurnItemsPage(threadId, turnId, cursor)
      if (loadGeneration !== messageLoadGeneration || mutationRevision !== (historyMutationRevisionByThreadId.get(threadId) ?? 0) || readThreadHistoryMode(threadId) !== 'paginated') {
        return false
      }
      if (!page) return false
      const mergedPage = mergeMessages(collectedMessages, page.messages, { preserveMissing: true })
      collectedMessages.splice(0, collectedMessages.length, ...mergedPage)
      if (!page.nextCursor) {
        fullyLoaded = true
        break
      }
      if (seenCursors.has(page.nextCursor)) break
      seenCursors.add(page.nextCursor)
      cursor = page.nextCursor
    }

    if (!fullyLoaded) return false

    const previousPersisted = persistedMessagesByThreadId.value[threadId] ?? []
    let nextPersisted: UiMessage[]
    if (fullyLoaded) {
      const firstTurnMessageIndex = previousPersisted.findIndex((message) => message.turnId === turnId)
      const collectedIdentities = new Set(collectedMessages.map(messageIdentityKey))
      const preservedTurnMetadata = previousPersisted.filter((message) => (
        message.turnId === turnId
        && isNonItemTurnMetadataMessage(message)
        && !collectedIdentities.has(messageIdentityKey(message))
      ))
      const replacementMessages = [...collectedMessages, ...preservedTurnMetadata]
      const withoutTurn = previousPersisted.filter((message) => message.turnId !== turnId)
      const insertAt = firstTurnMessageIndex >= 0
        ? Math.min(firstTurnMessageIndex, withoutTurn.length)
        : withoutTurn.length
      nextPersisted = [
        ...withoutTurn.slice(0, insertAt),
        ...replacementMessages,
        ...withoutTurn.slice(insertAt),
      ]
      const pendingIds = new Set(mergeMessages(previousPersisted, collectedMessages, { preserveMissing: true })
        .filter(isOptimisticUserMessage).map(message => message.id))
      nextPersisted = nextPersisted.filter(message => !isOptimisticUserMessage(message) || pendingIds.has(message.id))
    } else {
      nextPersisted = mergeMessages(previousPersisted, collectedMessages, { preserveMissing: true })
    }

    markThreadMessagesPersisted(threadId, collectedMessages)
    nextPersisted = mergeLivePlanMetadataIntoPersisted(threadId, nextPersisted)
    setPersistedMessagesForThread(threadId, nextPersisted)
    const previousLiveAgent = liveAgentMessagesByThreadId.value[threadId] ?? []
    setLiveAgentMessagesForThread(threadId, removeRedundantLiveAgentMessages(previousLiveAgent, collectedMessages))
    reconcileLivePlansWithPersisted(threadId, nextPersisted, activeTurnIdByThreadId.value[threadId] ?? '')
    removeLiveCommandsPersistedIn(threadId, collectedMessages)
    removeLiveFileChangesPersistedIn(threadId, collectedMessages)
    loadedMessagesByThreadId.value = {
      ...loadedMessagesByThreadId.value,
      [threadId]: true,
    }
    lastMessageLoadAtByThreadId.set(threadId, Date.now())
    touchThreadHistoryCache(threadId)
    return refreshLoadedThreadVersionAfterReconciliation(threadId, true)
  }

  function refreshLoadedThreadVersionAfterReconciliation(threadId: string, reconciled: boolean): boolean {
    if (!reconciled) return false
    const version = currentThreadVersion(threadId)
    if (version) {
      loadedVersionByThreadId.value = {
        ...loadedVersionByThreadId.value,
        [threadId]: version,
      }
    }
    return true
  }

  function reconcilePaginatedTurnItems(threadId: string, turnId: string): Promise<boolean> {
    const key = `${threadId}\u0000${turnId}`
    const now = Date.now()
    pruneRecentPaginatedTurnReconciliations(now)
    const existing = paginatedTurnReconcileByKey.get(key)
    if (existing && (!existing.settled || now - existing.createdAt < RECENT_THREAD_MESSAGE_LOAD_REUSE_MS)) {
      return existing.promise.then((reconciled) => (
        refreshLoadedThreadVersionAfterReconciliation(threadId, reconciled)
      ))
    }

    const promise = reconcilePaginatedTurnItemsNow(threadId, turnId)
    const entry = { promise, createdAt: now, settled: false }
    paginatedTurnReconcileByKey.set(key, entry)
    void promise.then(
      () => {
        entry.settled = true
        pruneRecentPaginatedTurnReconciliations()
        if (typeof window !== 'undefined') {
          window.setTimeout(() => {
            if (paginatedTurnReconcileByKey.get(key) === entry) {
              paginatedTurnReconcileByKey.delete(key)
              enforceThreadHistoryCacheLimit()
            }
          }, RECENT_THREAD_MESSAGE_LOAD_REUSE_MS)
        }
      },
      () => {
        if (paginatedTurnReconcileByKey.get(key)?.promise === promise) {
          paginatedTurnReconcileByKey.delete(key)
        }
      },
    )
    return promise.then((reconciled) => (
      refreshLoadedThreadVersionAfterReconciliation(threadId, reconciled)
    ))
  }

  async function ensureThreadMessagesLoaded(threadId: string, options: { silent?: boolean } = {}): Promise<void> {
    if (!threadId) return
    if (loadedMessagesByThreadId.value[threadId] === true) return
    if (options.silent === true && turnErrorByThreadId.value[threadId]?.transient) return
    await loadMessages(threadId, options)
  }

  async function refreshSkills(options: { force?: boolean } = {}): Promise<void> {
    const selectedCwd = selectedThread.value?.cwd?.trim() ?? ''
    const skillsLoadKey = selectedCwd || '__global__'
    if (refreshSkillsPromise) {
      await refreshSkillsPromise
      return
    }
    if (
      options.force !== true &&
      hasLoadedSkills &&
      lastSkillsLoadKey === skillsLoadKey &&
      Date.now() - lastSkillsLoadAt < RECENT_SKILLS_LOAD_REUSE_MS
    ) {
      return
    }

    refreshSkillsPromise = (async () => {
      try {
        installedSkills.value = await getSkillsList(selectedCwd ? [selectedCwd] : undefined)
        hasLoadedSkills = true
        lastSkillsLoadAt = Date.now()
        lastSkillsLoadKey = skillsLoadKey
      } catch {
        // keep previous skills on failure
      } finally {
        refreshSkillsPromise = null
      }
    })()

    await refreshSkillsPromise
  }

  async function refreshAncillaryState(): Promise<void> {
    await Promise.allSettled([refreshRateLimits(), refreshCollaborationModes(), refreshSkills()])
  }

  function initializeComposer(options: {
    providerChanged?: boolean
    includeProviderModels?: boolean
    forceThreadPreferenceRefresh?: boolean
  } = {}): Promise<void> {
    if (composerInitializationPromise) return composerInitializationPromise
    const request = (async () => {
      await Promise.all([
        refreshCodexRuntimeConfig(),
        loadThreadModelPreferencesIfNeeded(),
        loadThreadCollaborationPreferencesIfNeeded(options.forceThreadPreferenceRefresh === true),
        loadNewChatDefaultsIfNeeded(),
      ])
      await refreshModelPreferences(options)
      hasInitializedComposer = true
    })().finally(() => {
      if (composerInitializationPromise === request) composerInitializationPromise = null
    })
    composerInitializationPromise = request
    return request
  }

  async function ensureComposerReady(): Promise<void> {
    if (composerInitializationPromise) await composerInitializationPromise
    else if (!hasInitializedComposer) await initializeComposer({ includeProviderModels: false })
  }

  async function refreshAll(
    options: { includeSelectedThreadMessages?: boolean; awaitAncillaryRefreshes?: boolean; providerChanged?: boolean; forceThreadRefresh?: boolean; forceThreadPreferenceRefresh?: boolean; awaitThreadList?: boolean } = {},
  ) {
    error.value = ''
    codexCliMissingError.value = ''
    const initialThreadId = selectedThreadId.value
    let missingCliReported = false
    const reportError = (unknownError: unknown) => {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      if (isCodexCliMissingError(unknownError)) {
        missingCliReported = true
        codexCliMissingError.value = CODEX_CLI_MISSING_MESSAGE
      }
    }
    // These paths share bridge initialization, but neither list nor history is a
    // dependency of composer readiness. Direct links start their history read now.
    void loadPersistedQueueStateIfNeeded()
    const list = loadThreads({ force: options.forceThreadRefresh === true }).catch(reportError)
    const history = options.includeSelectedThreadMessages !== false && initialThreadId
      ? loadMessages(initialThreadId).catch(reportError)
      : Promise.resolve()
    const composer = initializeComposer({
      providerChanged: options.providerChanged,
      includeProviderModels: options.providerChanged === true || options.awaitAncillaryRefreshes === true,
      forceThreadPreferenceRefresh: options.forceThreadPreferenceRefresh === true || options.forceThreadRefresh === true,
    }).catch(reportError)
    await Promise.all([composer, history, ...(options.awaitThreadList === false ? [] : [list])])
    if (missingCliReported) codexCliMissingError.value = CODEX_CLI_MISSING_MESSAGE
    // Preserve the non-routed useDesktopState contract: select the first list row
    // only when the caller has not explicitly primed a home/thread route.
    if (!initialThreadId && !hasExplicitThreadSelection && options.includeSelectedThreadMessages !== false && selectedThreadId.value) {
      await loadMessages(selectedThreadId.value).catch(reportError)
    }
    if (options.awaitAncillaryRefreshes === true) await refreshAncillaryState()
    else if (typeof window === 'undefined') void refreshAncillaryState()
    else window.setTimeout(() => { void refreshAncillaryState() }, 0)
  }

  async function selectThread(threadId: string): Promise<SelectThreadResult> {
    if (isThreadDeleted(threadId)) return 'not-found'
    hasExplicitThreadSelection = true
    setSelectedThreadId(threadId)

    try {
      await loadMessages(threadId)
      await refreshModelPreferences({ includeProviderModels: true })
      void refreshSkills()
      return 'ok'
    } catch (unknownError) {
      if (selectedThreadId.value !== threadId) {
        return 'ok'
      }
      const message = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      error.value = message
      const result = isThreadNotFoundError(unknownError) ? 'not-found' : 'error'
      if (result === 'not-found') {
        markThreadDeleted(threadId)
        return result
      }
      if (threadId.trim()) {
        setTurnErrorForThread(threadId, message, { transient: true })
      }
      return result
    }
  }

  async function archiveThreadById(threadId: string) {
    const wasSelectedThread = selectedThreadId.value === threadId
    const nextSelectedThreadId = wasSelectedThread
      ? findAdjacentThreadId(flattenThreads(projectGroups.value), threadId)
      : ''

    if (wasSelectedThread) {
      setSelectedThreadId(nextSelectedThreadId)
      if (nextSelectedThreadId) {
        void loadMessages(nextSelectedThreadId, { silent: true })
      }
    }

    try {
      await archiveThread(threadId)
      removeArchivedThreadFromLoadedLists(threadId)
      await loadThreads()

      if (wasSelectedThread && nextSelectedThreadId && selectedThreadId.value === nextSelectedThreadId) {
        await ensureThreadMessagesLoaded(nextSelectedThreadId, { silent: true })
      }
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
    }
  }

  function markThreadDeleted(threadId: string): void {
    if (!threadId || isThreadDeleted(threadId)) return
    const deleted = new Set(deletedThreadIds.value)
    deleted.add(threadId)
    if (deleted.size > 1000) deleted.delete(deleted.values().next().value!)
    deletedThreadIds.value = deleted
    pendingThreadMessageRefresh.delete(threadId)
    pendingCompletedTurnReconciliationByThreadId.delete(threadId)
    clearDelayedTurnSync(threadId)
    liveDeltaBuffer.discardThread(threadId)
    removeArchivedThreadFromLoadedLists(threadId)
    if (selectedThreadId.value === threadId) {
      messageLoadGeneration += 1
      isLoadingMessages.value = false
      error.value = ''
      setSelectedThreadId('')
    }
    evictThreadHistoryCache(threadId)
    pruneThreadScopedState(flattenThreads(projectGroups.value))
  }

  function permanentlyDeleteThreadById(threadId: string): Promise<ThreadDeletionResult> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return Promise.resolve({ deleted: false, detail: 'Missing threadId' })
    if (isThreadDeleted(normalizedThreadId)) return Promise.resolve({ deleted: true })
    const existing = deletingThreads.get(normalizedThreadId)
    if (existing) return existing
    const promise = (async (): Promise<ThreadDeletionResult> => {
      try {
        await permanentlyDeleteThread(normalizedThreadId)
        markThreadDeleted(normalizedThreadId)
        return { deleted: true }
      } catch (unknownError) {
        if (isThreadDeleted(normalizedThreadId)) return { deleted: true }
        return { deleted: false, detail: extractErrorMessage(unknownError, '') }
      } finally {
        deletingThreads.delete(normalizedThreadId)
      }
    })()
    deletingThreads.set(normalizedThreadId, promise)
    return promise
  }

  async function renameThreadById(threadId: string, threadName: string) {
    const normalizedName = threadName.trim()
    if (!threadId || !normalizedName) return

    try {
      await renameThread(threadId, normalizedName)
      threadTitleById.value = { ...threadTitleById.value, [threadId]: normalizedName }
      applyThreadFlags()
      void persistThreadTitle(threadId, normalizedName)
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
    }
  }

  async function openThreadFork(
    sourceThreadId: string,
    boundary?: { lastTurnId: string; beforeTurnId?: never } | { beforeTurnId: string; lastTurnId?: never },
    selectionAtStart = selectedThreadId.value,
  ): Promise<string> {
    const sourceThread = flattenThreads(sourceGroups.value).find((row) => row.id === sourceThreadId)
    const sourceCwd = sourceThread?.cwd?.trim() ?? ''
    const sourceTitle = sourceThread?.title?.trim() ?? 'Forked chat'
    const selectedModel = readModelIdForThread(sourceThreadId)
    const selectedReasoningEffort = readReasoningEffortForThread(sourceThreadId) || runtimeDefaultReasoningEffort.value
    const forkedThread = await forkThread(sourceThreadId, sourceCwd || undefined, selectedModel || undefined, boundary)
    const nextThreadId = forkedThread.threadId.trim()
    if (!nextThreadId) return ''

    const nextTitle = boundary ? toForkedThreadTitle(sourceTitle) : sourceTitle
    const historyMode = forkedThread.historyMode ?? readThreadHistoryMode(sourceThreadId)
    insertOptimisticThread(nextThreadId, forkedThread.cwd?.trim() || sourceCwd, nextTitle, historyMode)
    rememberThreadHistoryMode(nextThreadId, historyMode)
    setThreadModelId(nextThreadId, forkedThread.model)
    const forkedModel = forkedThread.model.trim() || selectedModel
    if (forkedModel && selectedReasoningEffort) {
      cacheThreadModelPreference(nextThreadId, {
        model: forkedModel,
        reasoningEffort: selectedReasoningEffort,
        speedMode: 'standard',
      })
      void queueThreadModelPreferenceWrite(nextThreadId)
    }
    resumedThreadById.value = { ...resumedThreadById.value, [nextThreadId]: true }
    if (selectedThreadId.value === selectionAtStart) setSelectedThreadId(nextThreadId)
    // excludeTurns keeps fork responses small. Load exactly one initial page for
    // the returned mode instead of hydrating full history then truncating it.
    try {
      await loadMessages(nextThreadId)
    } catch (loadError) {
      // The fork already exists. Return its ID so routing and the restored draft
      // remain attached to the created conversation even if hydration failed.
      error.value = loadError instanceof Error ? loadError.message : 'Failed to load forked conversation'
    }
    if (boundary) await renameThreadById(nextThreadId, nextTitle)
    void loadThreads().catch(() => {})
    return nextThreadId
  }

  async function forkThreadById(threadId: string): Promise<string> {
    const sourceThreadId = threadId.trim()
    if (!sourceThreadId) return ''
    const selectionAtStart = selectedThreadId.value
    error.value = ''
    try {
      const capabilities = await getThreadHistoryMutationCapabilities()
      if (!capabilities.fork) throw new Error('The active Codex runtime does not support thread forks.')
      return await openThreadFork(sourceThreadId, undefined, selectionAtStart)
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      return ''
    }
  }

  async function forkThreadFromTurn(threadId: string, turnIndex?: number, turnId?: string): Promise<string> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return ''
    const selectionAtStart = selectedThreadId.value
    if (inProgressById.value[normalizedThreadId] === true) {
      error.value = 'Finish the current turn before forking from a response.'
      return ''
    }
    try {
      error.value = ''
      if (loadedMessagesByThreadId.value[normalizedThreadId] !== true) await loadMessages(normalizedThreadId)
      const sourceMessages = persistedMessagesByThreadId.value[normalizedThreadId] ?? []
      const targetTurnId = turnId?.trim() || sourceMessages.find((message) => (
        typeof turnIndex === 'number' && message.turnIndex === turnIndex
      ))?.turnId?.trim() || ''
      // Native turn IDs work for both modes, including pages without absolute indexes.
      if (!targetTurnId || !sourceMessages.some((message) => message.turnId === targetTurnId)) return ''
      const capabilities = await getThreadHistoryMutationCapabilities()
      if (!capabilities.fork) throw new Error('The active Codex runtime does not support thread forks.')
      return await openThreadFork(normalizedThreadId, { lastTurnId: targetTurnId }, selectionAtStart)
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      return ''
    }
  }

  async function maybeReplyToPendingUserInputRequest(
    threadId: string,
    text: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
    mentions: UiThreadMention[] = [],
  ): Promise<boolean> {
    if (!threadId || !text.trim()) return false
    if (imageUrls.length > 0 || skills.length > 0 || fileAttachments.length > 0 || mentions.length > 0) return false

    const requests = pendingServerRequestsByThreadId.value[threadId] ?? []
    const userInputRequests = requests.filter((request) => request.method === 'item/tool/requestUserInput' && isBlockingServerRequest(request))
    if (userInputRequests.length !== 1) return false

    const [request] = userInputRequests
    const questionIds = readToolRequestUserInputQuestionIds(request)
    if (questionIds.length !== 1) return false

    return respondToPendingServerRequest({
      id: request.id,
      generation: request.generation,
      result: {
        answers: {
          [questionIds[0]]: {
            answers: [text.trim()],
          },
        },
      },
    })
  }

  async function sendMessageToSelectedThread(
    text: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    mode: 'steer' | 'queue' = 'steer',
    fileAttachments: FileAttachment[] = [],
    queueInsertIndex?: number,
    collaborationModeOverride?: CollaborationModeKind,
    speedModeOverride?: SpeedMode,
    collaborationModeDeveloperInstructions?: string,
    mentions: UiThreadMention[] = [],
  ): Promise<void> {
    if (isUpdatingSpeedMode.value) return

    const threadId = selectedThreadId.value
    const nextText = text.trim()
    if (!threadId || (!nextText && imageUrls.length === 0 && fileAttachments.length === 0 && mentions.length === 0)) return
    await ensureComposerReady()
    if (selectedThreadId.value !== threadId || isThreadDeleted(threadId)) return
    const speedMode = speedModeOverride ?? selectedSpeedMode.value
    const mentionArgs: [UiThreadMention[]] | [] = mentions.length > 0 ? [mentions] : []

    if (await maybeReplyToPendingUserInputRequest(threadId, nextText, imageUrls, skills, fileAttachments, mentions)) {
      return
    }

    const isInProgress = inProgressById.value[threadId] === true

    if (isInProgress && mode === 'queue') {
      await loadPersistedQueueStateIfNeeded()
      const capabilities = await getNativeCapabilities()
      const nativeState = await getNativeThreadState(threadId)
      if (nativeState.mode === 'native') {
        if (!capabilities.queue) throw new Error('当前 CLI 不支持已启用的原生队列，不会转交旧队列或自动重发。')
        if (collaborationModeDeveloperInstructions?.trim()) throw new Error('原生队列不保存一次性规划指令，请等待当前回合结束后发送。')
        const input = await buildNativeTurnInput(nextText, imageUrls, skills, fileAttachments, ...mentionArgs)
        await nativeThreadControls.enqueue(input, threadId)
        return
      }
      const queue = queuedMessagesByThreadId.value[threadId] ?? []
      const id = `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const nextQueue = [...queue]
      const insertIndex = typeof queueInsertIndex === 'number'
        ? Math.max(0, Math.min(queueInsertIndex, nextQueue.length))
        : nextQueue.length
      nextQueue.splice(insertIndex, 0, {
        id,
        text: nextText,
        imageUrls,
        skills,
        mentions,
        fileAttachments,
        collaborationMode: collaborationModeOverride === 'plan'
          ? 'plan'
          : collaborationModeOverride === 'default'
            ? 'default'
            : selectedCollaborationMode.value,
        speedMode,
        model: readModelIdForThread(threadId),
        reasoningEffort: readReasoningEffortForThread(threadId) || undefined,
        ...(collaborationModeDeveloperInstructions?.trim()
          ? { collaborationModeDeveloperInstructions: collaborationModeDeveloperInstructions.trim() }
          : {}),
      })
      queuedMessagesByThreadId.value = {
        ...queuedMessagesByThreadId.value,
        [threadId]: nextQueue,
      }
      persistQueueState()
      return
    }

    if (isInProgress && (await getNativeCapabilities()).steer) {
      if (collaborationModeDeveloperInstructions?.trim()) throw new Error('原生插话只追加输入；一次性规划指令请等当前回合结束后发送。')
      if (pendingNativeSteers.has(threadId)) throw new Error('正在提交插话，请稍后再试。')
      pendingNativeSteers.add(threadId)
      let optimisticId = ''
      try {
        let expectedTurnId = activeTurnIdByThreadId.value[threadId] ?? ''
        if (!expectedTurnId) {
          const runtime = await getThreadRuntimeStates([threadId])
          expectedTurnId = runtime.find(row => row.threadId === threadId && row.isRunning)?.turnId ?? ''
        }
        if (!expectedTurnId) throw new Error('当前回合尚未确认或已经结束，请等待状态更新后重新发送。')
        optimisticId = appendOptimisticUserMessage(threadId, nextText, imageUrls, skills, fileAttachments, expectedTurnId, mentions)
        await steerThreadTurn(threadId, expectedTurnId, nextText, imageUrls, skills, fileAttachments, ...mentionArgs)
        shouldAutoScrollOnNextAgentEvent = selectedThreadId.value === threadId
        pendingThreadMessageRefresh.add(threadId)
        if (eventSyncTimer === null && typeof window !== 'undefined') {
          eventSyncTimer = window.setTimeout(() => {
            eventSyncTimer = null
            void syncFromNotifications()
          }, EVENT_SYNC_DEBOUNCE_MS)
        }
      } catch (unknownError) {
        const uncertain = unknownError instanceof CodexApiError && (
          ['timeout', 'network_error', 'aborted', 'invalid_response'].includes(unknownError.code)
          || (unknownError.status ?? 0) >= 500
        )
        if (optimisticId && !uncertain) setPersistedMessagesForThread(threadId, (persistedMessagesByThreadId.value[threadId] ?? []).filter(message => message.id !== optimisticId))
        error.value = uncertain ? '插话接收结果尚未确认，请核对对话；不会自动重发。' : unknownError instanceof Error ? unknownError.message : '插话失败，不会自动重发。'
        throw unknownError
      } finally { pendingNativeSteers.delete(threadId) }
      return
    }

    visibleMessageLoadOwnerThreadId = ''
    isLoadingMessages.value = false
    appendOptimisticUserMessage(threadId, nextText, imageUrls, skills, fileAttachments, undefined, mentions)

    if (isInProgress) {
      shouldAutoScrollOnNextAgentEvent = true
      optimisticTurnStartedAtByThreadId.set(threadId, Date.now())
      void startTurnForThread(
        threadId,
        nextText,
        imageUrls,
        skills,
        fileAttachments,
        collaborationModeOverride,
        speedMode,
        collaborationModeDeveloperInstructions,
        mentions,
      ).catch((unknownError) => {
        optimisticTurnStartedAtByThreadId.delete(threadId)
        const errorMessage = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
        setTurnErrorForThread(threadId, errorMessage)
        error.value = errorMessage
      })
      return
    }

    error.value = ''
    shouldAutoScrollOnNextAgentEvent = true
    latestRuntimeStateByThreadId.delete(threadId)
    invalidateAgentProgressLoadForThread(threadId)
    if (threadId in agentProgressByThreadId.value) {
      agentProgressByThreadId.value = omitKey(agentProgressByThreadId.value, threadId)
    }
    optimisticTurnStartedAtByThreadId.set(threadId, Date.now())
    setTurnSummaryForThread(threadId, null)
    setTurnActivityForThread(
      threadId,
      {
        label: THINKING_ACTIVITY_LABEL,
        details: buildPendingTurnDetails(
          readModelIdForThread(threadId),
          selectedReasoningEffort.value,
          collaborationModeOverride === 'plan'
            ? 'plan'
            : collaborationModeOverride === 'default'
              ? 'default'
              : selectedCollaborationMode.value,
        ),
      },
    )
    setTurnErrorForThread(threadId, null)
    setThreadInProgress(threadId, true)

    try {
      await startTurnForThread(
        threadId,
        nextText,
        imageUrls,
        skills,
        fileAttachments,
        collaborationModeOverride,
        speedMode,
        collaborationModeDeveloperInstructions,
        mentions,
      )
    } catch (unknownError) {
      shouldAutoScrollOnNextAgentEvent = false
      optimisticTurnStartedAtByThreadId.delete(threadId)
      setThreadInProgress(threadId, false)
      setTurnActivityForThread(threadId, null)
      const errorMessage = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      setTurnErrorForThread(threadId, errorMessage)
      error.value = errorMessage
      throw unknownError
    }
  }

  async function sendMessageToNewThread(
    text: string,
    cwd: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
    collaborationModeOverride?: CollaborationModeKind,
    collaborationModeDeveloperInstructions?: string,
    persistCollaborationModeOverride?: boolean,
    mentions: UiThreadMention[] = [],
  ): Promise<string> {
    if (isUpdatingSpeedMode.value) return ''

    const nextText = text.trim()
    const targetCwd = cwd.trim()
    const mentionArgs: [UiThreadMention[]] | [] = mentions.length > 0 ? [mentions] : []
    const selectedContextAtSend = selectedThreadId.value
    const selectionAtSend = selectionRevision
    if (!nextText && imageUrls.length === 0 && fileAttachments.length === 0 && mentions.length === 0) return ''

    beginPendingNewThreadPreview(nextText || mentions[0]?.name || '', imageUrls, skills, fileAttachments)
    isSendingMessage.value = true
    error.value = ''
    let threadId = ''

    try {
      await ensureComposerReady()
      if (selectionRevision !== selectionAtSend || selectedThreadId.value !== selectedContextAtSend) {
        throw new Error('聊天选择已改变，请在当前窗口重新发送。')
      }
      const selectedModel = readModelIdForThread(NEW_THREAD_COLLABORATION_MODE_CONTEXT).trim()
      const selectedEffort = selectedReasoningEffort.value
      const selectedMode = collaborationModeOverride === 'plan'
        ? 'plan'
        : collaborationModeOverride === 'default'
          ? 'default'
          : selectedCollaborationMode.value
      const shouldPersistCollaborationMode = persistCollaborationModeOverride
        ?? !collaborationModeDeveloperInstructions?.trim()
      const speedMode = selectedSpeedMode.value
      const startedThread = await startThreadWithTurn(
        targetCwd || undefined,
        nextText,
        imageUrls,
        selectedModel || undefined,
        selectedEffort || undefined,
        skills.length > 0 ? skills : undefined,
        fileAttachments,
        selectedMode,
        serviceTierForSpeedMode(speedMode, selectedModel),
        collaborationModeDeveloperInstructions,
        ...mentionArgs,
      )
      threadId = startedThread.threadId
      const startedTurnId = startedThread.turnId
      setThreadModelId(threadId, startedThread.model)
      setThreadModelProviderId(threadId, startedThread.modelProvider || activeProviderId.value)
      const resolvedModel = startedThread.model.trim() || selectedModel
      if (resolvedModel && selectedEffort) {
        cacheThreadModelPreference(threadId, {
          model: resolvedModel,
          reasoningEffort: selectedEffort,
          speedMode,
        })
        void queueThreadModelPreferenceWrite(threadId)
      }
      setSelectedCollaborationModeForThread(
        threadId,
        shouldPersistCollaborationMode ? selectedMode : 'default',
        { persist: shouldPersistCollaborationMode && selectedMode === 'plan' },
      )
      if (!threadId) return ''

      insertOptimisticThread(threadId, targetCwd, nextText || mentions[0]?.name || '[Image]')
      appendOptimisticUserMessage(threadId, nextText, imageUrls, skills, fileAttachments, undefined, mentions)
      setPendingTurnRequest(threadId, { effort: selectedEffort, collaborationMode: selectedMode, speedMode })
      blockInterruptUntilThreadIsPersisted(threadId)
      resumedThreadById.value = {
        ...resumedThreadById.value,
        [threadId]: true,
      }
      setSelectedThreadId(threadId)
      newThreadSelectionInitialized = false
      newThreadDraftModelId.value = ''
      newThreadModelManuallySelected = false
      newThreadReasoningManuallySelected = false
      shouldAutoScrollOnNextAgentEvent = true
      setTurnSummaryForThread(threadId, null)
      setTurnActivityForThread(
        threadId,
        {
          label: THINKING_ACTIVITY_LABEL,
          details: buildPendingTurnDetails(
            readModelIdForThread(threadId),
            selectedEffort,
            selectedMode,
            speedMode,
          ),
        },
      )
      setTurnErrorForThread(threadId, null)
      setThreadInProgress(threadId, true)
      if (startedTurnId) {
        bumpRuntimeStateLifecycleEpoch(threadId)
        activeTurnIdByThreadId.value = {
          ...activeTurnIdByThreadId.value,
          [threadId]: startedTurnId,
        }
        maybeUnblockInterruptForActiveTurn(threadId, startedTurnId)
      }
      const capturedThreadId = threadId
      const capturedPrompt = nextText
      const capturedModel = readModelIdForThread(threadId).trim()
      pendingThreadMessageRefresh.add(threadId)
      void syncFromNotifications()
      scheduleDelayedTurnSync(threadId)
      void requestThreadTitleGeneration(capturedThreadId, capturedPrompt, capturedModel)
      isSendingMessage.value = false
      return threadId
    } catch (unknownError) {
      shouldAutoScrollOnNextAgentEvent = false
      if (threadId) {
        setThreadInProgress(threadId, false)
        setTurnActivityForThread(threadId, null)
      }
      const errorMessage = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      pendingNewThreadPreviewError.value = errorMessage
      if (threadId) {
        setTurnErrorForThread(threadId, errorMessage)
      }
      error.value = errorMessage
      isSendingMessage.value = false
      throw unknownError
    }
  }

  async function startTurnForThread(
    threadId: string,
    nextText: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
    collaborationModeOverride?: CollaborationModeKind,
    speedModeOverride?: SpeedMode,
    collaborationModeDeveloperInstructions?: string,
    mentions: UiThreadMention[] = [],
  ): Promise<void> {
    const reasoningEffort = selectedReasoningEffort.value
    const mentionArgs: [UiThreadMention[]] | [] = mentions.length > 0 ? [mentions] : []
    const speedMode = speedModeOverride ?? readSpeedModeForThread(threadId)
    const collaborationMode = collaborationModeOverride === 'plan' ? 'plan' : collaborationModeOverride === 'default'
      ? 'default'
      : selectedCollaborationMode.value
    const normalizedText = nextText.trim()
    const normalizedImageUrls = [...imageUrls]
    if (
      normalizedImageUrls.length === 0
      && shouldReuseAttachedImageFromPrompt(normalizedText)
    ) {
      const latestAttachedImageUrl = findLatestUserLocalImageUrl(threadId)
      if (latestAttachedImageUrl) {
        normalizedImageUrls.push(latestAttachedImageUrl)
      }
    }
    const normalizedSkills = skills.map((skill) => ({ name: skill.name, path: skill.path }))
    const normalizedFileAttachments = fileAttachments.map((file) => ({ ...file }))

    setPendingTurnRequest(threadId, { effort: reasoningEffort, collaborationMode: collaborationMode, speedMode })

    try {
      const pendingMessageLoad = loadMessagePromiseByThreadId.get(threadId)
      if (pendingMessageLoad) {
        try {
          await pendingMessageLoad
        } catch {
          // A failed history read does not prevent the explicit resume below.
        }
      }
      if (resumedThreadById.value[threadId] !== true) {
        const resumedThread = await resumeThread(threadId)
        activeWriterReadOnlyThreadIds.delete(threadId)
        if (resumedThread.model && !readThreadModelPreference(threadId) && !hasCachedThreadModelSelection(threadId)) {
          setThreadModelId(threadId, resumedThread.model.trim())
        }
        if (resumedThread.modelProvider) {
          setThreadModelProviderId(threadId, resumedThread.modelProvider)
        }
        resumedThreadById.value = {
          ...resumedThreadById.value,
          [threadId]: true,
        }
      }
      const modelId = readModelIdForThread(threadId)

      const startedTurnId = await startThreadTurn(
        threadId,
        nextText,
        normalizedImageUrls,
        modelId || undefined,
        reasoningEffort || undefined,
        skills.length > 0 ? skills : undefined,
        fileAttachments,
        collaborationMode,
        serviceTierForSpeedMode(speedMode, modelId),
        collaborationModeDeveloperInstructions,
        ...mentionArgs,
      )

      if (startedTurnId) {
        bumpRuntimeStateLifecycleEpoch(threadId)
        activeTurnIdByThreadId.value = {
          ...activeTurnIdByThreadId.value,
          [threadId]: startedTurnId,
        }
        maybeUnblockInterruptForActiveTurn(threadId, startedTurnId)
      }

      pendingThreadMessageRefresh.add(threadId)
      await syncFromNotifications()
      scheduleDelayedTurnSync(threadId)
    } catch (unknownError) {
      throw unknownError
    }
  }

  async function processQueuedMessages(threadId: string): Promise<void> {
    if (queueProcessingByThreadId.value[threadId] === true) return
    queueProcessingByThreadId.value = {
      ...queueProcessingByThreadId.value,
      [threadId]: true,
    }
    try {
      const refreshedState = await getThreadQueueState()
      const refreshedQueue = refreshedState[threadId] ?? []
      const previousQueue = queuedMessagesByThreadId.value[threadId] ?? []
      const refreshedIds = new Set(refreshedQueue.map((message) => message.id))
      const releasedQueueHandoffIds = new Set(queueHandoffReleaseIdsByThreadId.value[threadId] ?? [])
      const retainedClaims = previousQueue.filter((message) => (
        message.deliveryState === 'claimed'
        && !refreshedIds.has(message.id)
        && !releasedQueueHandoffIds.has(message.id)
      ))
      const nextQueue = [...retainedClaims, ...refreshedQueue]
      const unchanged = nextQueue.length === previousQueue.length && nextQueue.every((message, index) => {
        const previous = previousQueue[index]
        return previous?.id === message.id
          && previous.text === message.text
          && previous.deliveryState === message.deliveryState
          && previous.claimedAtMs === message.claimedAtMs
          && previous.turnId === message.turnId
          && previous.collaborationMode === message.collaborationMode
          && previous.speedMode === message.speedMode
          && previous.model === message.model
          && previous.reasoningEffort === message.reasoningEffort
          && previous.collaborationModeDeveloperInstructions === message.collaborationModeDeveloperInstructions
          && areStringArraysEqual(previous.imageUrls, message.imageUrls)
          && areStringArraysEqual(previous.skills.map((skill) => `${skill.name}\u0000${skill.path}`), message.skills.map((skill) => `${skill.name}\u0000${skill.path}`))
          && areStringArraysEqual(previous.fileAttachments.map((file) => `${file.label}\u0000${file.path}\u0000${file.fsPath}`), message.fileAttachments.map((file) => `${file.label}\u0000${file.path}\u0000${file.fsPath}`))
      })
      if (!unchanged) {
        queuedMessagesByThreadId.value = nextQueue.length > 0
          ? { ...queuedMessagesByThreadId.value, [threadId]: nextQueue }
          : omitKey(queuedMessagesByThreadId.value, threadId)
      }
      pruneQueueHandoffReleaseIds(threadId, nextQueue)
    } catch {
      // Backend queue state is optional during transient bridge failures.
    } finally {
      queueProcessingByThreadId.value = omitKey(queueProcessingByThreadId.value, threadId)
    }
  }

  function scheduleQueueStateRefresh(threadId: string, options: { immediate?: boolean } = {}): void {
    if (options.immediate !== false) void processQueuedMessages(threadId)
    if (typeof window === 'undefined') return
    if (queueRefreshTimerByThreadId.has(threadId)) return
    const timer = window.setTimeout(() => {
      queueRefreshTimerByThreadId.delete(threadId)
      void processQueuedMessages(threadId)
    }, 650)
    queueRefreshTimerByThreadId.set(threadId, timer)
  }

  async function interruptSelectedThreadTurn(): Promise<void> {
    const threadId = selectedThreadId.value
    if (!threadId) return
    if (inProgressById.value[threadId] !== true) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId] === true) return
    let turnId = activeTurnIdByThreadId.value[threadId]
    if (!turnId) {
      const pendingMessageLoad = loadMessagePromiseByThreadId.get(threadId)
      if (pendingMessageLoad) {
        try {
          await pendingMessageLoad
        } catch {
          // The mode-safe lookup below remains available after a failed load.
        }
        turnId = activeTurnIdByThreadId.value[threadId]
      }
    }
    if (!turnId) {
      try {
        const historyMode = await resolveThreadHistoryMode(threadId)
        if (historyMode === 'paginated') {
          const previousHistoryState = threadHistoryStateById.value[threadId]
          const page = previousHistoryState?.initialized === true
            ? await getOlderThreadHistoryPage(threadId, { historyMode: 'paginated', cursor: null })
            : await getThreadHistoryDetail(threadId, 'paginated')
          turnId = page.activeTurnId
          threadHistoryStateById.value = {
            ...threadHistoryStateById.value,
            [threadId]: {
              mode: 'paginated',
              initialized: true,
              materialized: previousHistoryState?.materialized === true || ('materialized' in page && page.materialized === true),
              olderCursor: page.olderCursor,
              hasMoreOlder: page.hasMoreOlder,
              loadedTurnIds: mergeTurnIds(previousHistoryState?.loadedTurnIds ?? [], page.turnIds),
            },
          }
        } else {
          const detail = await getThreadDetail(threadId)
          turnId = detail.activeTurnId
        }
        if (turnId) {
          activeTurnIdByThreadId.value = {
            ...activeTurnIdByThreadId.value,
            [threadId]: turnId,
          }
        }
      } catch {
        // Runtime reconciliation below handles stale or externally-owned turns.
      }
    }
    if (!turnId) {
      const runtimeState = await reconcileThreadRuntimeState(threadId)
      if (runtimeState && !runtimeState.isRunning) {
        error.value = ''
        return
      }
      error.value = 'Could not determine active turn id for interrupt'
      return
    }

    isInterruptingTurn.value = true
    error.value = ''
    try {
      let interruptedTurnId = turnId
      try {
        await interruptThreadTurn(threadId, interruptedTurnId)
      } catch (interruptError) {
        if (!isActiveTurnIdMismatchError(interruptError)) throw interruptError

        // A turn can still change in the short interval after the initial
        // request. Reconcile once and retry only with a confirmed newer turn.
        const refreshedRuntimeState = await reconcileThreadRuntimeState(threadId)
        const refreshedTurnId = refreshedRuntimeState?.isRunning
          ? refreshedRuntimeState.turnId.trim()
          : ''
        if (!refreshedTurnId || refreshedTurnId === interruptedTurnId) throw interruptError

        interruptedTurnId = refreshedTurnId
        await interruptThreadTurn(threadId, interruptedTurnId)
      }
      const currentActiveTurnId = activeTurnIdByThreadId.value[threadId] ?? ''
      if (!currentActiveTurnId || currentActiveTurnId === interruptedTurnId) {
        const interruptedAtMs = Date.now()
        bumpRuntimeStateLifecycleEpoch(threadId)
        invalidateAgentProgressLoadForThread(threadId)
        latestRuntimeStateByThreadId.delete(threadId)
        markTurnProgressInterrupted(threadId, interruptedTurnId, interruptedAtMs)
        recordTerminalTurn(threadId, interruptedTurnId, interruptedAtMs)
        optimisticTurnStartedAtByThreadId.delete(threadId)
        setThreadInProgress(threadId, false)
        setTurnActivityForThread(threadId, null)
        setTurnErrorForThread(threadId, null)
        if (activeTurnIdByThreadId.value[threadId]) {
          activeTurnIdByThreadId.value = omitKey(activeTurnIdByThreadId.value, threadId)
        }
      }
      pendingThreadMessageRefresh.add(threadId)
      pendingThreadsRefresh = true
      await syncFromNotifications()
    } catch (unknownError) {
      if (
        isNoActiveTurnError(unknownError)
        || isActiveTurnIdMismatchError(unknownError)
        || isThreadNotFoundError(unknownError)
      ) {
        const runtimeState = await reconcileThreadRuntimeState(threadId)
        if (runtimeState && !runtimeState.isRunning) {
          setThreadInProgress(threadId, false)
          clearCompletedTurnLiveState(threadId)
          setTurnActivityForThread(threadId, null)
          setTurnErrorForThread(threadId, null)
          error.value = ''
          return
        }
      }
      const errorMessage = unknownError instanceof Error ? unknownError.message : 'Failed to interrupt active turn'
      setTurnErrorForThread(threadId, errorMessage)
      error.value = errorMessage
    } finally {
      isInterruptingTurn.value = false
    }
  }

  async function rollbackSelectedThread(turnId: string): Promise<{ threadId: string } | false> {
    const threadId = selectedThreadId.value
    const targetTurnId = turnId.trim()
    if (!threadId || isRollingBack.value || !targetTurnId) return false
    if (inProgressById.value[threadId] === true) {
      error.value = 'Finish the current turn before editing a message.'
      return false
    }
    const persisted = persistedMessagesByThreadId.value[threadId] ?? []
    const matchedMessage = persisted.find((message) => message.turnId === targetTurnId)
    if (!matchedMessage) return false

    isRollingBack.value = true
    error.value = ''
    try {
      const historyMode = readThreadHistoryMode(threadId)
      const capabilities = await getThreadHistoryMutationCapabilities()
      if (historyMode === 'legacy' && !capabilities.rollback) {
        if (!capabilities.fork) throw new Error('The active Codex runtime cannot edit this conversation.')
        // Modern Codex cannot revert legacy history. Fork before this turn, keeping
        // the source conversation and workspace untouched, then edit in that fork.
        const forkedThreadId = await openThreadFork(threadId, { beforeTurnId: targetTurnId }, threadId)
        return forkedThreadId ? { threadId: forkedThreadId } : false
      }
      let nextMessages: UiMessage[]
      if (historyMode === 'paginated') {
        if (!capabilities.revert) throw new Error('The active Codex runtime does not support conversation history revert.')
        await revertThread(threadId, targetTurnId)
        nextMessages = []
      } else {
        const turnIndex = matchedMessage.turnIndex
        const maxTurnIndex = persisted.reduce((max, message) => Math.max(max, message.turnIndex ?? -1), -1)
        if (typeof turnIndex !== 'number' || turnIndex < 0 || maxTurnIndex < turnIndex) return false
        nextMessages = await rollbackThread(threadId, maxTurnIndex - turnIndex + 1)
      }
      historyMutationRevisionByThreadId.set(threadId, (historyMutationRevisionByThreadId.get(threadId) ?? 0) + 1)
      const reconciliationPrefix = `${threadId}\u0000`
      for (const key of paginatedTurnReconcileByKey.keys()) {
        if (key.startsWith(reconciliationPrefix)) paginatedTurnReconcileByKey.delete(key)
      }
      // History editing never mutates files. File changes have a separate Undo
      // control, avoiding partially applied history/filesystem operations.
      setPersistedMessagesForThread(threadId, nextMessages)
      setLiveAgentMessagesForThread(threadId, [])
      clearLivePlansForThread(threadId)
      clearLiveReasoningForThread(threadId)
      if (liveCommandsByThreadId.value[threadId]) liveCommandsByThreadId.value = omitKey(liveCommandsByThreadId.value, threadId)
      setTurnSummaryForThread(threadId, null)
      setTurnActivityForThread(threadId, null)
      setTurnErrorForThread(threadId, null)
      // Drop obsolete cursor/turn IDs before fetching the new head. Do not merge
      // removed turns back into the durable-history cache during the refresh.
      threadHistoryStateById.value = omitKey(threadHistoryStateById.value, threadId)
      loadedMessagesByThreadId.value = omitKey(loadedMessagesByThreadId.value, threadId)
      loadedVersionByThreadId.value = omitKey(loadedVersionByThreadId.value, threadId)
      hasMoreOlderMessagesByThreadId.value = omitKey(hasMoreOlderMessagesByThreadId.value, threadId)
      loadingOlderMessagesByThreadId.value = omitKey(loadingOlderMessagesByThreadId.value, threadId)
      turnIndexByTurnIdByThreadId.value = omitKey(turnIndexByTurnIdByThreadId.value, threadId)
      lastMessageLoadAtByThreadId.delete(threadId)
      try {
        await loadMessages(threadId, { force: true })
      } catch (loadError) {
        // History mutation succeeded; preserve that result and allow the original
        // prompt to be restored while reporting the separate refresh failure.
        error.value = loadError instanceof Error ? loadError.message : 'Failed to reload conversation history'
      }
      pendingThreadsRefresh = true
      return { threadId }
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Failed to edit conversation history'
      return false
    } finally {
      isRollingBack.value = false
    }
  }

  let renameProjectTimer: ReturnType<typeof setTimeout> | null = null

  async function persistProjectLabelToGlobalState(projectName: string, displayName: string): Promise<void> {
    try {
      const rootsState = await getWorkspaceRootsState()
      const nextLabels = { ...rootsState.labels }
      let changed = false
      for (const rootPath of rootsState.order) {
        if (!matchesWorkspaceRootProject(rootPath, projectName)) continue
        const trimmed = displayName.trim()
        if (trimmed.length === 0) {
          if (nextLabels[rootPath] !== undefined) {
            delete nextLabels[rootPath]
            changed = true
          }
        } else if (nextLabels[rootPath] !== trimmed) {
          nextLabels[rootPath] = trimmed
          changed = true
        }
      }
      if (changed) {
        await setWorkspaceRootsState({
          order: rootsState.order,
          labels: nextLabels,
          active: rootsState.active,
          projectOrder: rootsState.projectOrder,
        })
      }
    } catch {
      // Keep localStorage-only rename when global state is unavailable.
    }
  }

  function renameProject(projectName: string, displayName: string): void {
    if (projectName.length === 0) return

    const currentValue = projectDisplayNameById.value[projectName] ?? ''
    if (currentValue === displayName) return

    projectDisplayNameById.value = {
      ...projectDisplayNameById.value,
      [projectName]: displayName,
    }
    saveProjectDisplayNames(projectDisplayNameById.value)

    if (renameProjectTimer !== null) clearTimeout(renameProjectTimer)
    renameProjectTimer = setTimeout(() => {
      renameProjectTimer = null
      void persistProjectLabelToGlobalState(projectName, displayName)
    }, 500)
  }

  async function removeProject(projectName: string): Promise<void> {
    if (projectName.length === 0) return

    const nextProjectOrder = projectOrder.value.filter((name) => name !== projectName)
    if (!areStringArraysEqual(projectOrder.value, nextProjectOrder)) {
      projectOrder.value = nextProjectOrder
      saveProjectOrder(projectOrder.value)
    }

    sourceGroups.value = sourceGroups.value.filter((group) => group.projectName !== projectName)

    if (projectDisplayNameById.value[projectName] !== undefined) {
      const nextDisplayNames = { ...projectDisplayNameById.value }
      delete nextDisplayNames[projectName]
      projectDisplayNameById.value = nextDisplayNames
      saveProjectDisplayNames(nextDisplayNames)
    }

    applyThreadFlags()

    const flatThreads = flattenThreads(projectGroups.value)
    pruneThreadScopedState(flatThreads)

    const currentExists = flatThreads.some((thread) => thread.id === selectedThreadId.value)
    if (!currentExists) {
      setSelectedThreadId(flatThreads[0]?.id ?? '')
    }

    const removedRootPaths = new Set<string>()
    try {
      const rootsState = await getWorkspaceRootsState()
      collectWorkspaceRootPathsForProjectRemoval(rootsState, projectName).forEach((rootPath) => {
        removedRootPaths.add(rootPath)
      })
    } catch {
      // Keep local-only removal when global state is unavailable.
    }

    if (removedRootPaths.size > 0) {
      try {
        const rootsState = await getWorkspaceRootsState()
        const nextOrder = rootsState.order.filter((rootPath) => !removedRootPaths.has(rootPath))
        const nextActive = rootsState.active.filter((rootPath) => !removedRootPaths.has(rootPath))
        const fallbackActive = nextActive.length === 0 && nextOrder.length > 0
          ? [nextOrder[0]]
          : nextActive
        await setWorkspaceRootsState({
          order: nextOrder,
          labels: omitKeys(rootsState.labels, removedRootPaths),
          active: fallbackActive,
          projectOrder: rootsState.projectOrder.filter((item) => item !== projectName && !removedRootPaths.has(item)),
        })
        return
      } catch {
        // Fall back to order-only persistence if direct removal fails.
      }
    }

    await persistProjectOrderToWorkspaceRoots()
  }

  function reorderProject(projectName: string, toIndex: number): void {
    if (projectName.length === 0) return
    if (sourceGroups.value.length === 0) return

    const visibleOrder = sourceGroups.value.map((group) => group.projectName)
    const fromIndex = visibleOrder.indexOf(projectName)
    if (fromIndex === -1) return

    const clampedToIndex = Math.max(0, Math.min(toIndex, visibleOrder.length - 1))
    const reorderedVisibleOrder = reorderStringArray(visibleOrder, fromIndex, clampedToIndex)
    if (reorderedVisibleOrder === visibleOrder) return

    const normalizedProjectOrder = mergeProjectOrder(reorderedVisibleOrder, sourceGroups.value)
    projectOrder.value = normalizedProjectOrder
    saveProjectOrder(projectOrder.value)

    const orderedGroups = orderGroupsByProjectOrder(sourceGroups.value, projectOrder.value)
    sourceGroups.value = mergeThreadGroups(sourceGroups.value, orderedGroups)
    applyThreadFlags()
    void persistProjectOrderToWorkspaceRoots()
  }

  function pinProjectToTop(projectName: string): void {
    const normalizedName = projectName.trim()
    if (!normalizedName) return
    const nextOrder = [normalizedName, ...projectOrder.value.filter((name) => name !== normalizedName)]
    if (areStringArraysEqual(projectOrder.value, nextOrder)) return
    projectOrder.value = nextOrder
    saveProjectOrder(projectOrder.value)

    const orderedGroups = orderGroupsByProjectOrder(sourceGroups.value, projectOrder.value)
    sourceGroups.value = mergeThreadGroups(sourceGroups.value, orderedGroups)
    applyThreadFlags()
    void persistProjectOrderToWorkspaceRoots()
  }

  async function persistProjectOrderToWorkspaceRoots(): Promise<void> {
    try {
      const rootsState = await getWorkspaceRootsState()
      const nextState = buildWorkspaceRootsProjectOrderState(rootsState, projectOrder.value, sourceGroups.value)

      await setWorkspaceRootsState({
        order: nextState.order,
        labels: rootsState.labels,
        active: nextState.active,
        projectOrder: nextState.projectOrder,
      })
    } catch {
      // Keep local project order when global state persistence is unavailable.
    }
  }

  function shouldIgnoreOlderTerminalRuntimeState(state: ThreadRuntimeState): boolean {
    return shouldIgnoreOlderRuntimeState({
      state,
      optimisticStartedAtMs: optimisticTurnStartedAtByThreadId.get(state.threadId),
      currentTurnId: activeTurnIdByThreadId.value[state.threadId] ?? '',
      nowMs: Date.now(),
    })
  }

  function recordTerminalTurn(threadId: string, turnId: string, terminalAtMs: number): void {
    if (!threadId || !turnId || !Number.isFinite(terminalAtMs)) return
    const existing = terminalTurnAtMsByThreadId.get(threadId) ?? new Map<string, number>()
    existing.delete(turnId)
    existing.set(turnId, terminalAtMs)
    while (existing.size > 32) {
      const oldestTurnId = existing.keys().next().value
      if (typeof oldestTurnId !== 'string') break
      existing.delete(oldestTurnId)
    }
    terminalTurnAtMsByThreadId.set(threadId, existing)
  }

  function shouldIgnoreStartedTurn(startedTurn: TurnStartedInfo): boolean {
    if (terminalTurnAtMsByThreadId.get(startedTurn.threadId)?.has(startedTurn.turnId)) return true
    const activeTurnId = activeTurnIdByThreadId.value[startedTurn.threadId] ?? ''
    if (activeTurnId === startedTurn.turnId && inProgressById.value[startedTurn.threadId] === true) return true
    const currentProgress = agentProgressByThreadId.value[startedTurn.threadId]
    const progressIsTerminal = currentProgress?.status === 'completed'
      || currentProgress?.status === 'interrupted'
      || currentProgress?.status === 'failed'
    if (
      progressIsTerminal
      && startedTurn.startedAtMs <= currentProgress.mainLastActivityAtMs
    ) return true
    const runtimeState = latestRuntimeStateByThreadId.get(startedTurn.threadId)
    if (runtimeState && !runtimeState.isRunning) {
      const runtimeTerminalAtMs = runtimeState.completedAtIso
        ? Date.parse(runtimeState.completedAtIso)
        : runtimeState.startedAtIso
          ? Date.parse(runtimeState.startedAtIso)
          : NaN
      if (Number.isFinite(runtimeTerminalAtMs) && startedTurn.startedAtMs <= runtimeTerminalAtMs) return true
    }
    return false
  }

  function bumpRuntimeStateLifecycleEpoch(threadId: string): void {
    if (!threadId) return
    runtimeStateLifecycleEpochByThreadId.set(
      threadId,
      (runtimeStateLifecycleEpochByThreadId.get(threadId) ?? 0) + 1,
    )
  }

  async function fetchThreadRuntimeStates(threadIds: string[]): Promise<ThreadRuntimeState[]> {
    const requestSequence = ++runtimeRequestSequence
    const generation = runtimeRequestGeneration
    const lifecycleEpochByThreadId = new Map(threadIds.map((threadId) => [
      threadId,
      runtimeStateLifecycleEpochByThreadId.get(threadId) ?? 0,
    ]))
    const states = await getThreadRuntimeStates(threadIds)
    return states.map((state) => {
      const taggedState = { ...state }
      runtimeRequestContextByState.set(taggedState, {
        generation,
        requestSequence,
        lifecycleEpoch: lifecycleEpochByThreadId.get(state.threadId) ?? 0,
      })
      return taggedState
    })
  }

  function isRuntimeStateRequestCurrent(state: ThreadRuntimeState): boolean {
    const requestContext = runtimeRequestContextByState.get(state)
    if (!requestContext) return true
    if (requestContext.generation !== runtimeRequestGeneration) return false
    if (
      requestContext.lifecycleEpoch
      !== (runtimeStateLifecycleEpochByThreadId.get(state.threadId) ?? 0)
    ) return false
    return requestContext.requestSequence >= (lastAppliedRuntimeRequestByThreadId.get(state.threadId) ?? 0)
  }

  function hasDifferentConcreteActiveTurn(state: ThreadRuntimeState): boolean {
    const activeTurnId = activeTurnIdByThreadId.value[state.threadId] ?? ''
    if (!activeTurnId || activeTurnId.startsWith('pending:')) return false
    return !state.turnId || activeTurnId !== state.turnId
  }

  function terminalRuntimeRefreshWasSuperseded(state: ThreadRuntimeState): boolean {
    if (hasDifferentConcreteActiveTurn(state)) return true
    return latestRuntimeStateByThreadId.get(state.threadId)?.isRunning === true
  }

  function refreshTerminalThreadFromServer(state: ThreadRuntimeState): void {
    const threadId = state.threadId
    if (!threadId || terminalRuntimeRefreshThreadIds.has(threadId)) return
    terminalRuntimeRefreshThreadIds.add(threadId)
    void (async () => {
      try {
        const reconciledPaginatedTurn = state.turnId && readThreadHistoryMode(threadId) === 'paginated'
          ? await reconcilePaginatedTurnItems(threadId, state.turnId)
          : false
        if (!reconciledPaginatedTurn) {
          await loadMessages(threadId, { silent: true, force: true })
        }
        if (terminalRuntimeRefreshWasSuperseded(state)) return
        if (!shouldIgnoreOlderTerminalRuntimeState(state)) {
          setThreadInProgress(threadId, false)
          clearCompletedTurnLiveState(threadId)
        }
        await loadThreads({ force: true })
        if (reconciledPaginatedTurn) {
          refreshLoadedThreadVersionAfterReconciliation(threadId, true)
        }
        if (terminalRuntimeRefreshWasSuperseded(state)) return
        if (!shouldIgnoreOlderTerminalRuntimeState(state)) {
          setThreadInProgress(threadId, false)
          clearCompletedTurnLiveState(threadId)
        }
        await loadPendingServerRequestsFromBridge()
      } catch {
        pendingThreadMessageRefresh.add(threadId)
        pendingThreadsRefresh = true
      } finally {
        terminalRuntimeRefreshThreadIds.delete(threadId)
      }
    })()
  }

  function applyThreadRuntimeStates(states: ThreadRuntimeState[]): void {
    for (const state of states) {
      const threadId = state.threadId
      if (!threadId) continue
      const requestContext = runtimeRequestContextByState.get(state)
      if (requestContext) {
        if (!isRuntimeStateRequestCurrent(state)) continue
        lastAppliedRuntimeRequestByThreadId.set(threadId, requestContext.requestSequence)
      }

      if (state.runtimeNotices && runtimeNoticeStore.replace(threadId, state.turnId, state.runtimeNotices)) {
        runtimeNoticesByThreadId.value = runtimeNoticeStore.snapshot()
      }

      if (state.isRunning && state.state === 'running') {
        const currentProgress = agentProgressByThreadId.value[threadId]
        const terminalSummary = turnSummaryByThreadId.value[threadId]
        const sameTurnHasConfirmedTerminal = Boolean(
          state.turnId
          && (
            terminalSummary?.turnId === state.turnId
            || (
              currentProgress?.turnId === state.turnId
              && (currentProgress.status === 'completed' || currentProgress.status === 'failed')
            )
          ),
        )
        if (sameTurnHasConfirmedTerminal) continue
        latestRuntimeStateByThreadId.set(threadId, state)
        optimisticTurnStartedAtByThreadId.delete(threadId)
        setThreadInProgress(threadId, true, { requestRuntimeReconcile: false })
        const runtimeTurnChanged = Boolean(
          state.turnId
          && currentProgress
          && state.turnId !== currentProgress.turnId,
        )
        const revivesInterruptedTurn = Boolean(
          currentProgress
          && currentProgress.status === 'interrupted'
          && (!state.turnId || !currentProgress.turnId || state.turnId === currentProgress.turnId),
        )
        if (runtimeTurnChanged) {
          invalidateAgentProgressLoadForThread(threadId)
          agentProgressByThreadId.value = omitKey(agentProgressByThreadId.value, threadId)
        } else if (currentProgress && revivesInterruptedTurn) {
          const runtimeStartedAtMs = state.startedAtIso ? Date.parse(state.startedAtIso) : NaN
          setAgentProgressSnapshot({
            ...currentProgress,
            turnId: state.turnId || currentProgress.turnId,
            status: 'running',
            phase: 'preparing',
            lastActivityAtMs: Number.isFinite(runtimeStartedAtMs)
              ? Math.max(currentProgress.lastActivityAtMs, runtimeStartedAtMs)
              : currentProgress.lastActivityAtMs,
          }, { authoritativeRuntime: true })
          invalidateAgentProgressLoadForThread(threadId)
        }
        if (threadId === selectedThreadId.value && (!currentProgress || runtimeTurnChanged || revivesInterruptedTurn)) {
          void loadAgentProgressSnapshot(threadId, { force: runtimeTurnChanged || revivesInterruptedTurn })
        }
        if (state.turnId && !state.turnId.startsWith('pending:')) {
          activeTurnIdByThreadId.value = {
            ...activeTurnIdByThreadId.value,
            [threadId]: state.turnId,
          }
          maybeUnblockInterruptForActiveTurn(threadId, state.turnId)
        }
        appliedRuntimeStateSnapshots.add(state)
        continue
      }

      const currentProgress = agentProgressByThreadId.value[threadId]
      const runtimeTerminalAtMs = state.completedAtIso
        ? Date.parse(state.completedAtIso)
        : state.startedAtIso
          ? Date.parse(state.startedAtIso)
          : Date.now()
      if (state.turnId) recordTerminalTurn(threadId, state.turnId, runtimeTerminalAtMs)
      const activeTurnId = activeTurnIdByThreadId.value[threadId] ?? ''
      const knownRuntimeState = latestRuntimeStateByThreadId.get(threadId)
      const hasDifferentActiveTurn = Boolean(
        activeTurnId
        && !activeTurnId.startsWith('pending:')
        && (!state.turnId || activeTurnId !== state.turnId),
      )
      const activeTurnIsUnconfirmedOptimistic = Boolean(
        hasDifferentActiveTurn && optimisticTurnStartedAtByThreadId.has(threadId),
      )
      const replacesKnownRunningRuntime = Boolean(
        hasDifferentActiveTurn
        && knownRuntimeState?.isRunning
        && knownRuntimeState.turnId === activeTurnId,
      )
      const activeTurnHasTerminalProgress = Boolean(
        hasDifferentActiveTurn
        && currentProgress?.turnId === activeTurnId
        && currentProgress.status !== 'running'
        && currentProgress.status !== 'idle',
      )
      const terminalLifecycleSupersedesActiveTurn = Boolean(
        hasDifferentActiveTurn
        && (replacesKnownRunningRuntime || activeTurnHasTerminalProgress || activeTurnIsUnconfirmedOptimistic)
        && (
          !currentProgress
          || (
            Number.isFinite(runtimeTerminalAtMs)
            && runtimeTerminalAtMs >= currentProgress.mainLastActivityAtMs
          )
        ),
      )
      if (shouldIgnoreOlderTerminalRuntimeState(state) && !terminalLifecycleSupersedesActiveTurn) continue
      if (
        hasDifferentActiveTurn
        && !replacesKnownRunningRuntime
        && !activeTurnHasTerminalProgress
        && !activeTurnIsUnconfirmedOptimistic
      ) continue
      if (
        hasDifferentActiveTurn
        && currentProgress
        && Number.isFinite(runtimeTerminalAtMs)
        && runtimeTerminalAtMs < currentProgress.mainLastActivityAtMs
      ) continue
      latestRuntimeStateByThreadId.set(threadId, state)
      appliedRuntimeStateSnapshots.add(state)
      const sameProgressTurn = Boolean(
        currentProgress
        && (!currentProgress.turnId || !state.turnId || currentProgress.turnId === state.turnId),
      )
      const newerOverlappingTerminal = Boolean(
        currentProgress
        && !sameProgressTurn
        && Number.isFinite(runtimeTerminalAtMs)
        && runtimeTerminalAtMs >= currentProgress.mainLastActivityAtMs,
      )
      const runtimeProgressStatus = state.state === 'completed'
        ? 'completed'
        : state.state === 'interrupted'
          ? 'interrupted'
          : null
      const fillsMissingProgressTurnId = Boolean(currentProgress && state.turnId && !currentProgress.turnId)
      const sameTurnTerminalCorrection = Boolean(
        currentProgress
        && sameProgressTurn
        && runtimeProgressStatus
        && (
          runtimeProgressStatus === 'completed'
            ? currentProgress.status === 'running'
              || currentProgress.status === 'interrupted'
              || currentProgress.status === 'idle'
            : currentProgress.status === 'running'
              || currentProgress.status === 'idle'
              || (
                fillsMissingProgressTurnId
                && Number.isFinite(runtimeTerminalAtMs)
                && runtimeTerminalAtMs >= currentProgress.mainLastActivityAtMs
              )
        )
      )
      const correctsProgress = Boolean(
        currentProgress
        && runtimeProgressStatus
        && (
          sameTurnTerminalCorrection
          || (
            newerOverlappingTerminal
            && (
              currentProgress.status !== runtimeProgressStatus
              || currentProgress.phase !== runtimeProgressStatus
              || Boolean(state.turnId && currentProgress.turnId !== state.turnId)
            )
          )
        )
      )
      const shouldRefreshCorrectedProgress = correctsProgress && threadId === selectedThreadId.value
      if (currentProgress && runtimeProgressStatus && (correctsProgress || fillsMissingProgressTurnId)) {
        setAgentProgressSnapshot({
          ...currentProgress,
          turnId: state.turnId || currentProgress.turnId,
          status: correctsProgress ? runtimeProgressStatus : currentProgress.status,
          phase: correctsProgress ? runtimeProgressStatus : currentProgress.phase,
          lastActivityAtMs: Number.isFinite(runtimeTerminalAtMs)
            ? Math.max(currentProgress.lastActivityAtMs, runtimeTerminalAtMs)
            : currentProgress.lastActivityAtMs,
          mainLastActivityAtMs: Number.isFinite(runtimeTerminalAtMs)
            ? Math.max(currentProgress.mainLastActivityAtMs, runtimeTerminalAtMs)
            : currentProgress.mainLastActivityAtMs,
          updatedAtMs: Number.isFinite(runtimeTerminalAtMs)
            ? Math.max(currentProgress.updatedAtMs, runtimeTerminalAtMs)
            : currentProgress.updatedAtMs,
        }, { authoritativeRuntime: true })
        if (correctsProgress) {
          invalidateAgentProgressLoadForThread(threadId)
        }
      }
      const hadRuntimeState = inProgressById.value[threadId] === true || Boolean(activeTurnId) || correctsProgress
      if (!hadRuntimeState) continue

      optimisticTurnStartedAtByThreadId.delete(threadId)
      clearDelayedTurnSync(threadId)
      if (state.turnId) pendingTurnStartsById.delete(state.turnId)
      setThreadInProgress(threadId, false)
      clearCompletedTurnLiveState(threadId)
      setTurnActivityForThread(threadId, null)
      if (state.state === 'completed') markThreadUnreadByEvent(threadId)
      if (shouldRefreshCorrectedProgress) {
        void loadAgentProgressSnapshot(threadId, { force: true, preserveOnNull: true })
      }
      refreshTerminalThreadFromServer(state)
    }
  }

  const threadRuntimePolling = createThreadRuntimePollingController({
    collectThreadIds: () => collectThreadRuntimeStateIds(
      allThreads.value,
      inProgressById.value,
      selectedThreadId.value,
    ),
    hasActiveThreads: hasActiveInProgressThreads,
    fetchStates: fetchThreadRuntimeStates,
    applyStates: applyThreadRuntimeStates,
  })

  async function reconcileThreadRuntimeState(threadId: string): Promise<ThreadRuntimeState | null> {
    const state = await threadRuntimePolling.reconcile(threadId)
    if (!state || !appliedRuntimeStateSnapshots.has(state) || !isRuntimeStateRequestCurrent(state)) return null
    return state
  }

  async function syncThreadStatus(): Promise<void> {
    if (isPolling.value) return
    isPolling.value = true

    try {
      await loadThreads()

      if (!selectedThreadId.value) return

      const threadId = selectedThreadId.value
      const currentVersion = currentThreadVersion(threadId)
      const loadedVersion = loadedVersionByThreadId.value[threadId] ?? ''
      const hasVersionChange = currentVersion.length > 0 && currentVersion !== loadedVersion
      const isInProgress = inProgressById.value[threadId] === true

      if (isInProgress || hasVersionChange) {
        await loadMessages(threadId, { silent: true })
      }
    } catch {
      // ignore poll failures and keep last known state
    } finally {
      isPolling.value = false
    }
  }

  async function syncFromNotifications(): Promise<void> {
    pruneRecentPaginatedTurnReconciliations()
    if (isPolling.value) {
      if (typeof window !== 'undefined' && eventSyncTimer === null) {
        eventSyncTimer = window.setTimeout(() => {
          eventSyncTimer = null
          void syncFromNotifications()
        }, EVENT_SYNC_DEBOUNCE_MS)
      }
      return
    }

    isPolling.value = true
    const shouldRefreshThreads = pendingThreadsRefresh
    const shouldForceThreadRefresh = pendingThreadsRefreshForce
    const threadIdsToRefresh = new Set(pendingThreadMessageRefresh)
    const completedTurnsToReconcile = new Map<string, Set<string>>()
    for (const [threadId, turnIds] of pendingCompletedTurnReconciliationByThreadId) {
      completedTurnsToReconcile.set(threadId, new Set(turnIds))
    }
    pendingThreadsRefresh = false
    pendingThreadsRefreshForce = false
    pendingThreadMessageRefresh.clear()
    pendingCompletedTurnReconciliationByThreadId.clear()
    let syncFailed = false

    try {
      if (shouldRefreshThreads) {
        await loadThreads({ force: shouldForceThreadRefresh })
      }

      for (const [threadId, turnIds] of completedTurnsToReconcile) {
        for (const turnId of turnIds) {
          const reconciled = await reconcilePaginatedTurnItems(threadId, turnId)
          if (!reconciled) threadIdsToRefresh.add(threadId)
        }
      }

      const activeThreadId = selectedThreadId.value
      if (activeThreadId) {
        const isInProgress = inProgressById.value[activeThreadId] === true
        const currentVersion = currentThreadVersion(activeThreadId)
        const loadedVersion = loadedVersionByThreadId.value[activeThreadId] ?? ''
        const hasVersionChange = currentVersion.length > 0 && currentVersion !== loadedVersion
        const hasPendingMessageLoad = loadMessagePromiseByThreadId.has(activeThreadId)
        if (
          (hasVersionChange || isInProgress || loadedMessagesByThreadId.value[activeThreadId] !== true)
          && (shouldForceThreadRefresh || !hasPendingMessageLoad)
        ) {
          threadIdsToRefresh.add(activeThreadId)
        }
      }

      for (const threadId of threadIdsToRefresh) {
        await loadMessages(threadId, { silent: true, force: true })
      }
    } catch {
      syncFailed = true
      if (shouldRefreshThreads) pendingThreadsRefresh = true
      if (shouldForceThreadRefresh) pendingThreadsRefreshForce = true
      for (const threadId of threadIdsToRefresh) pendingThreadMessageRefresh.add(threadId)
      for (const [threadId, turnIds] of completedTurnsToReconcile) {
        const pending = pendingCompletedTurnReconciliationByThreadId.get(threadId) ?? new Set<string>()
        for (const turnId of turnIds) pending.add(turnId)
        pendingCompletedTurnReconciliationByThreadId.set(threadId, pending)
      }
    } finally {
      isPolling.value = false
      if (
        (
          pendingThreadsRefresh
          || pendingThreadMessageRefresh.size > 0
          || pendingCompletedTurnReconciliationByThreadId.size > 0
        ) &&
        typeof window !== 'undefined' &&
        eventSyncTimer === null
      ) {
        eventSyncTimer = window.setTimeout(() => {
          eventSyncTimer = null
          void syncFromNotifications()
        }, syncFailed ? EVENT_SYNC_RETRY_DELAY_MS : EVENT_SYNC_DEBOUNCE_MS)
      }
    }
  }

  async function recoverBridgeState(forceRefresh = false): Promise<void> {
    await loadPendingServerRequestsFromBridge()
    pendingThreadsRefresh = forceRefresh || !hasLoadedThreads.value
    pendingThreadsRefreshForce = forceRefresh
    const selectedThread = selectedThreadId.value
    if (
      selectedThread
      && (
        forceRefresh
        || (
          loadedMessagesByThreadId.value[selectedThread] !== true
          && !loadMessagePromiseByThreadId.has(selectedThread)
        )
      )
    ) {
      pendingThreadMessageRefresh.add(selectedThread)
    }
    if (forceRefresh) {
      for (const thread of allThreads.value) {
        if (
          thread.id !== selectedThread
          && inProgressById.value[thread.id] === true
          && loadedMessagesByThreadId.value[thread.id] === true
        ) {
          pendingThreadMessageRefresh.add(thread.id)
        }
      }
    }
    const selectedProgressRefresh = selectedThreadId.value
      ? loadAgentProgressSnapshot(selectedThreadId.value, { force: forceRefresh })
      : Promise.resolve()
    await Promise.all([syncFromNotifications(), selectedProgressRefresh])
  }

  function startNotificationStream(): void {
    if (typeof window === 'undefined') return
    if (stopNotificationStream) return
    hasReceivedNotificationReady = false
    void loadPendingServerRequestsFromBridge()
    stopNotificationStream = subscribeCodexNotifications((notification) => {
      const notificationThreadId = extractThreadIdFromNotification(notification)
      if (notification.method === 'codex-ui/thread-deleted' || notification.method === 'thread/deleted') {
        if (notificationThreadId) markThreadDeleted(notificationThreadId)
        return
      }
      if (notification.method === 'codex-ui/plan-persistence-warning') {
        planPersistenceWarning.value = asRecord(notification.params)?.active === true
          ? '计划进度暂时无法保存；请保持页面打开，稍后重试。' : ''
        return
      }
      if (notification.method === 'codex-ui/plan-updated') {
        authoritativePlanSnapshots = true
        applyActivePlanSnapshot(asRecord(notification.params)?.snapshot)
        return
      }
      if (notification.method === 'codex-ui/thread-index-updated') {
        threadIndexRevision.value++
        void loadThreads({ force: true, restartPagination: true }).catch(() => {})
        return
      }
      if (notificationThreadId && isThreadDeleted(notificationThreadId)) return
      if (notification.method === 'thread/unarchived' && notificationThreadId) threadListLoader.restoreThread(notificationThreadId)
      publishNativeExtensionEvent(notification)
      if (notification.method.startsWith('thread/realtime/')) return
      if (notification.method === 'ready' && !nativeThreadControls.state.threadId && selectedThreadId.value) void nativeThreadControls.select(selectedThreadId.value)
      nativeThreadControls.observe(notification)
      if (notification.method === 'connection/status') {
        const status = readString(asRecord(notification.params)?.status) as UiNotificationConnectionState | null
        if (status && ['connecting', 'connected', 'reconnecting', 'unavailable'].includes(status)) {
          notificationConnectionState.value = status
        }
        return
      }
      if (notification.method === 'codex-ui/agent-progress') {
        const snapshot = normalizeAgentProgressSnapshot(asRecord(notification.params)?.progress)
        if (snapshot) setAgentProgressSnapshot(snapshot)
        return
      }
      if (notification.method === 'ready') {
        notificationConnectionState.value = 'connected'
        clearAllTransientTurnErrors()
        const params = asRecord(notification.params)
        applyReadyActivePlanSnapshots(params)
        const replayRecoveryRequired = params?.replayAvailable !== true || params?.streamChanged === true
        const forceRefresh = hasReceivedNotificationReady && replayRecoveryRequired
        hasReceivedNotificationReady = true
        if (bridgeRecoveryEnabled) {
          void recoverBridgeState(forceRefresh)
          if (runtimePollingStarted) threadRuntimePolling.requestImmediate()
        } else if (forceRefresh) {
          pendingBridgeRecoveryForce = true
        }
        return
      }
      if (notification.method === 'heartbeat') return
      applyRealtimeUpdates(notification)
      queueEventDrivenSync(notification)
    })
  }

  function startRuntimePolling(): void {
    if (typeof window === 'undefined' || runtimePollingStarted) return
    bridgeRecoveryEnabled = true
    runtimePollingStarted = true
    if (pendingBridgeRecoveryForce) {
      pendingBridgeRecoveryForce = false
      void recoverBridgeState(true)
    }
    threadRuntimePolling.start()
  }

  function startPolling(): void {
    startNotificationStream()
    startRuntimePolling()
  }

  async function loadPendingServerRequestsFromBridge(): Promise<void> {
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const revision = pendingServerRequestsRevision
        const rows = await getPendingServerRequests()
        if (revision !== pendingServerRequestsRevision) continue
        const normalizedRequests = rows
          .map((row) => normalizeServerRequest(row))
          .filter((request): request is UiServerRequest => request !== null)
        replacePendingServerRequests(normalizedRequests)
        return
      }
    } catch {
      // Keep UI usable when pending request endpoint is temporarily unavailable.
    }
  }

  async function respondToPendingServerRequest(reply: UiServerRequestReply): Promise<boolean> {
    let request: UiServerRequest | undefined
    let requestKey = ''
    try {
      const generation = reply.generation ?? selectedThreadServerRequests.value
        .find((request) => request.id === reply.id)?.generation
      if (generation === undefined) throw new Error('Server request generation is unavailable')
      request = Object.values(pendingServerRequestsByThreadId.value)
        .flat()
        .find((candidate) => candidate.id === reply.id && candidate.generation === generation)
      requestKey = serverRequestKey(reply.id, generation)
      respondingServerRequestKeys.add(requestKey)
      await replyToServerRequest(reply.id, generation, {
        result: reply.result,
        error: reply.error,
      })
      removePendingServerRequestById(reply.id, generation)
      if (request?.method === 'item/tool/requestUserInput') {
        await recordRequestUserInputSummary(
          request,
          reply.error ? 'unanswered' : 'answered',
          reply.result,
        )
      }
      return true
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Failed to reply to server request'
      return false
    } finally {
      if (requestKey) respondingServerRequestKeys.delete(requestKey)
    }
  }

  function stopPolling(): void {
    nativeThreadControls.dispose()
    agentProgressLoadGeneration += 1
    runtimeRequestGeneration += 1
    threadRuntimePolling.stop()
    runtimePollingStarted = false
    bridgeRecoveryEnabled = false
    pendingBridgeRecoveryForce = false
    if (stopNotificationStream) {
      stopNotificationStream()
      stopNotificationStream = null
    }
    hasReceivedNotificationReady = false
    messageLoadGeneration += 1
    visibleMessageLoadOwnerThreadId = ''
    isLoadingMessages.value = false

    terminalRuntimeRefreshThreadIds.clear()
    latestRuntimeStateByThreadId.clear()
    terminalTurnAtMsByThreadId.clear()
    runtimeStateLifecycleEpochByThreadId.clear()
    lastAppliedRuntimeRequestByThreadId.clear()
    optimisticTurnStartedAtByThreadId.clear()

    pendingThreadsRefresh = false
    pendingThreadMessageRefresh.clear()
    pendingCompletedTurnReconciliationByThreadId.clear()
    pendingTurnStartsById.clear()
    if (eventSyncTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(eventSyncTimer)
      eventSyncTimer = null
    }
    if (rateLimitRefreshTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(rateLimitRefreshTimer)
      rateLimitRefreshTimer = null
    }
    threadListLoader.stop()
    if (typeof window !== 'undefined') {
      for (const timerId of delayedTurnSyncTimerByThreadId.values()) {
        window.clearTimeout(timerId)
      }
    }
    delayedTurnSyncTimerByThreadId.clear()
    loadMessagePromiseByThreadId.clear()
    forcedMessageLoadPromiseByThreadId.clear()
    threadHistoryModeProbeByThreadId.clear()
    paginatedTurnReconcileByKey.clear()
    historyMutationRevisionByThreadId.clear()
    threadHistoryAccessOrderByThreadId.clear()
    threadHistoryAccessSequence = 0
    lastMessageLoadAtByThreadId.clear()
    lastMessageLoadFailureAtByThreadId.clear()
    liveDeltaBuffer.reset()
    agentProgressLoadPromiseByThreadId.clear()
    lastAgentProgressLoadAtByThreadId.clear()
    agentProgressRetryStateByThreadId.clear()
    agentProgressLoadEpochByThreadId.clear()
    activeReasoningItemIdByThreadId.clear()
    shouldAutoScrollOnNextAgentEvent = false
    persistedMessagesByThreadId.value = {}
    requestUserInputSummariesByThreadId.value = {}
    planSummariesByThreadId.value = {}
    authoritativePlanSnapshots = false
    planPersistenceWarning.value = ''
    planSnapshotVersions.clear()
    fallbackPlanIdentities.clear()
    loadedRequestUserInputHistoryThreadIds.clear()
    requestUserInputHistoryLoadByThreadId.clear()
    loadedPlanSummaryHistoryThreadIds.clear()
    planSummaryHistoryLoadByThreadId.clear()
    respondingServerRequestKeys.clear()
    loadedMessagesByThreadId.value = {}
    loadedVersionByThreadId.value = {}
    threadHistoryStateById.value = {}
    threadSummaryById.value = {}
    hasMoreOlderMessagesByThreadId.value = {}
    loadingOlderMessagesByThreadId.value = {}
    resumedThreadById.value = {}
    livePlanMessagesByThreadId.value = {}
    liveAgentMessagesByThreadId.value = {}
    liveReasoningTextByThreadId.value = {}
    liveCommandsByThreadId.value = {}
    liveFileChangeMessagesByThreadId.value = {}
    agentProgressByThreadId.value = {}
    notificationConnectionState.value = 'connecting'
    turnIndexByTurnIdByThreadId.value = {}
    turnActivityByThreadId.value = {}
    turnSummaryByThreadId.value = {}
    turnErrorByThreadId.value = {}
    activeTurnIdByThreadId.value = {}
    interruptBlockedUntilPersistedByThreadId.value = {}
    threadListedByServerById.value = {}
    persistedUserMessageByThreadId.value = {}
    hasLoadedPersistedQueueState = false
    queueProcessingByThreadId.value = {}
    if (typeof window !== 'undefined') {
      for (const timer of queueRefreshTimerByThreadId.values()) window.clearTimeout(timer)
      for (const timer of queueHandoffReleaseTimerByThreadId.values()) window.clearTimeout(timer)
    }
    queueRefreshTimerByThreadId.clear()
    queueHandoffReleaseTimerByThreadId.clear()
    queueHandoffReleaseIdsByThreadId.value = {}
    codexRateLimit.value = null
    threadTokenUsageByThreadId.value = {}
  }

  const selectedThreadQueuedMessages = computed<QueuedMessage[]>(() => {
    const threadId = selectedThreadId.value
    if (!threadId) return []
    const releasedQueueHandoffIds = new Set(queueHandoffReleaseIdsByThreadId.value[threadId] ?? [])
    return (queuedMessagesByThreadId.value[threadId] ?? []).filter((message) => (
      message.deliveryState !== 'claimed'
      || !releasedQueueHandoffIds.has(message.id)
    ))
  })

  function removeQueuedMessage(messageId: string): void {
    const threadId = selectedThreadId.value
    if (!threadId) return
    const queue = queuedMessagesByThreadId.value[threadId]
    if (!queue) return
    if (queue.some((message) => message.id === messageId && message.deliveryState === 'claimed')) return
    const next = queue.filter((m) => m.id !== messageId)
    queuedMessagesByThreadId.value = next.length > 0
      ? { ...queuedMessagesByThreadId.value, [threadId]: next }
      : omitKey(queuedMessagesByThreadId.value, threadId)
    persistQueueState()
  }

  function reorderQueuedMessage(draggedId: string, targetId: string): void {
    const threadId = selectedThreadId.value
    if (!threadId) return
    const queue = queuedMessagesByThreadId.value[threadId]
    if (!queue) return

    const fromIndex = queue.findIndex((m) => m.id === draggedId)
    const toIndex = queue.findIndex((m) => m.id === targetId)
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return
    if (queue[fromIndex]?.deliveryState === 'claimed' || queue[toIndex]?.deliveryState === 'claimed') return

    const next = [...queue]
    const [moved] = next.splice(fromIndex, 1)
    next.splice(toIndex, 0, moved)
    queuedMessagesByThreadId.value = {
      ...queuedMessagesByThreadId.value,
      [threadId]: next,
    }
    persistQueueState()
  }

  function steerQueuedMessage(messageId: string): void {
    const threadId = selectedThreadId.value
    if (!threadId) return
    const queue = queuedMessagesByThreadId.value[threadId]
    if (!queue) return
    const msg = queue.find((m) => m.id === messageId)
    if (!msg || msg.deliveryState === 'claimed') return
    removeQueuedMessage(messageId)
    setSelectedCollaborationMode(msg.collaborationMode)
    void sendMessageToSelectedThread(
      msg.text,
      msg.imageUrls,
      msg.skills,
      'steer',
      msg.fileAttachments,
      undefined,
      msg.collaborationMode,
      msg.speedMode,
      msg.collaborationModeDeveloperInstructions,
      msg.mentions ?? [],
    )
  }

  function primeSelectedThread(threadId: string, options: { persist?: boolean } = {}): void {
    hasExplicitThreadSelection = true
    setSelectedThreadId(threadId, options)
  }

  return {
    nativeThreadControls,
    planPersistenceWarning,
    selectedNativeActiveTurnId: computed(() => activeTurnIdByThreadId.value[selectedThreadId.value] ?? ''),
    selectedNativeSettingsPatch: computed(() => ({
      model: selectedModelId.value,
      ...(selectedReasoningEffort.value ? { effort: selectedReasoningEffort.value } : {}),
      serviceTier: serviceTierForSpeedMode(selectedSpeedMode.value, selectedModelId.value),
    })),
    projectGroups,
    projectDisplayNameById,
    selectedThread,
    selectedThreadTokenUsage,
    selectedThreadTerminalOpen,
    isSelectedThreadInterruptPending,
    selectedThreadServerRequests,
    selectedLiveOverlay,
    pendingNewThreadMessages,
    pendingNewThreadLiveOverlay,
    codexQuota,
    selectedThreadId,
    availableCollaborationModes,
    availableModelIds,
    availableModelCapabilities,
    selectedCollaborationMode,
    selectedModelId,
    selectedReasoningEffort,
    activeProviderId,
    newChatDefaultModelId,
    newChatDefaultReasoningEffort,
    runtimeDefaultModelId,
    runtimeDefaultReasoningEffort,
    selectedSpeedMode,
    selectedCodexPermissionMode,
    codexCliMissingError,
    installedSkills,
    accountRateLimitSnapshots,
    messages,
    hasMoreOlderMessages,
    isLoadingThreads,
    isLoadingMessages,
    isLoadingOlderMessages,
    isSendingMessage,
    isInterruptingTurn,
    isUpdatingSpeedMode,
    isUpdatingPermissionMode,
    isUpdatingNewChatDefaults,
    isRollingBack,

    error,
    newChatDefaultsError,
    refreshAll,
    threadListWarning,
    mergeSearchThreads,
    threadIndexRevision,
    loadMoreThreads,
    loadThreads,
    refreshSkills,
    selectThread,
    loadMessages,
    loadOlderMessages,
    loadAgentResult,
    ensureThreadMessagesLoaded,
    setThreadTerminalOpen,
    toggleSelectedThreadTerminal,
    archiveThreadById,
    permanentlyDeleteThreadById,
    isThreadDeleted,
    renameThreadById,
    forkThreadById,
    forkThreadFromTurn,
    rollbackSelectedThread,

    sendMessageToSelectedThread,
    sendMessageToNewThread,
    beginPendingNewThreadPreview,
    clearPendingNewThreadPreview,
    interruptSelectedThreadTurn,
    selectedThreadQueuedMessages,
    removeQueuedMessage,
    reorderQueuedMessage,
    steerQueuedMessage,
    setSelectedCollaborationMode,
    readModelIdForThread,
    isFastModeSupportedForModel,
    setSelectedModelIdForThread,
    updateSelectedModelIdForThread,
    setSelectedModelId,

    setSelectedReasoningEffort,
    updateSelectedReasoningEffort,
    updateNewChatDefaults,
    resetNewThreadDraftToDefaults,
    updateSelectedSpeedMode,
    updateSelectedCodexPermissionMode,
    respondToPendingServerRequest,
    renameProject,
    removeProject,
    reorderProject,
    pinProjectToTop,
    startNotificationStream,
    startRuntimePolling,
    startPolling,
    stopPolling,
    primeSelectedThread,
  }
}
