export type RpcEnvelope<T> = {
  result: T
}

export const REASONING_EFFORT_VALUES = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const

export type ReasoningEffort = typeof REASONING_EFFORT_VALUES[number]

export type UiModelCapability = {
  id: string
  displayName: string
  supportedReasoningEfforts: ReasoningEffort[]
  defaultReasoningEffort: ReasoningEffort | null
  supportsFastMode: boolean
  metadataSource?: 'app-server' | 'bundled' | 'provider'
  reasoningSupport?: 'supported' | 'unsupported' | 'unknown'
  fastModeSupport?: 'supported' | 'unsupported' | 'unknown'
  fastServiceTier?: string | null
  fastDescription?: string | null
}
export type SpeedMode = 'standard' | 'fast'
export type CollaborationModeKind = 'default' | 'plan'
export type CodexPermissionMode = 'request-approval' | 'auto-approve' | 'full-access'

export type RpcMethodCatalog = {
  data: string[]
}

export type ThreadListResult = {
  data: ThreadSummary[]
  nextCursor?: string | null
}

export type ThreadSummary = {
  id: string
  preview: string
  title?: string
  name?: string
  cwd: string
  updatedAt: number
  createdAt: number
  source?: unknown
}

export type ThreadReadResult = {
  thread: ThreadDetail
}

export type ThreadDetail = {
  id: string
  cwd: string
  preview: string
  turns: ThreadTurn[]
  updatedAt: number
  createdAt: number
}

export type ThreadTurn = {
  id: string
  status: string
  items: ThreadItem[]
}

export type ThreadItem = {
  id: string
  type: string
  text?: string
  content?: unknown
  summary?: string[]
}

export type ThreadHistoryMode = 'legacy' | 'paginated'

export type ThreadHistoryPage = {
  historyMode: ThreadHistoryMode
  messages: UiMessage[]
  turnIds: string[]
  inProgress: boolean
  activeTurnId: string
  hasMoreOlder: boolean
  olderCursor: string | null
  startTurnIndex: number | null
  turnIndexByTurnId: Record<string, number>
}

export type ThreadHistoryDetail = ThreadHistoryPage & {
  model: string
  modelProvider: string
  resumed: boolean
  materialized: boolean
}

export type ThreadTurnItemsPage = {
  messages: UiMessage[]
  nextCursor: string | null
}

export type UserInput = {
  type: string
  text?: string
  name?: string
  path?: string
  url?: string
}

export type UiThreadMention = { name: string; path: string }

export type UiThread = {
  id: string
  forkedFromId?: string
  webuiHiddenFork?: true
  title: string
  projectName: string
  cwd: string
  hasWorktree: boolean
  createdAtIso: string
  updatedAtIso: string
  preview: string
  unread: boolean
  inProgress: boolean
  historyMode: ThreadHistoryMode
  pendingRequestState?: UiPendingRequestState | null
}

export type UiPendingRequestState = 'approval' | 'response'

export type ThreadDeletionResult = { deleted: true } | { deleted: false; detail: string }

export type UiThreadAutomationStatus = 'ACTIVE' | 'PAUSED'

export type UiThreadAutomation = {
  id: string
  kind: 'heartbeat' | 'cron'
  name: string
  prompt: string
  rrule: string
  status: UiThreadAutomationStatus
  targetThreadId: string | null
  cwds: string[]
  createdAtMs: number | null
  updatedAtMs: number | null
  nextRunAtMs: number | null
}

export type CommandExecutionData = {
  command: string
  cwd: string | null
  status: 'inProgress' | 'completed' | 'failed' | 'declined' | 'interrupted'
  aggregatedOutput: string
  aggregatedOutputTruncated?: boolean
  aggregatedOutputOriginalBytes?: number
  exitCode: number | null
}

export type UiFileAttachment = { label: string; path: string }
export type UiFileChangeOperation = 'add' | 'delete' | 'update'
export type UiFileChangeStatus = 'inProgress' | 'completed' | 'failed' | 'declined'
export type UiFileChange = {
  path: string
  operation: UiFileChangeOperation
  movedToPath?: string | null
  diff: string
  addedLineCount: number
  removedLineCount: number
}

export type UiReviewScope = 'workspace' | 'baseBranch' | 'commit'
export type UiReviewWorkspaceView = 'unstaged' | 'staged'
export type UiReviewAction = 'stage' | 'unstage' | 'revert'
export type UiReviewActionLevel = 'all' | 'file' | 'hunk'
export type UiReviewFileOperation = 'add' | 'delete' | 'update' | 'rename'

export type UiReviewLine = {
  key: string
  kind: 'meta' | 'hunk' | 'add' | 'remove' | 'context'
  text: string
  oldLine: number | null
  newLine: number | null
}

export type UiReviewHunk = {
  id: string
  header: string
  patch: string
  addedLineCount: number
  removedLineCount: number
  oldStart: number | null
  oldLineCount: number
  newStart: number | null
  newLineCount: number
  lines: UiReviewLine[]
}

export type UiReviewFile = {
  id: string
  path: string
  absolutePath: string
  previousPath: string | null
  previousAbsolutePath: string | null
  operation: UiReviewFileOperation
  addedLineCount: number
  removedLineCount: number
  diff: string
  hunks: UiReviewHunk[]
}

export type UiReviewSnapshot = {
  cwd: string
  gitRoot: string | null
  isGitRepo: boolean
  scope: UiReviewScope
  workspaceView: UiReviewWorkspaceView
  baseBranch: string | null
  baseBranchOptions: string[]
  commitSha: string | null
  headBranch: string | null
  mergeBaseSha: string | null
  generatedAtIso: string
  summary: {
    fileCount: number
    addedLineCount: number
    removedLineCount: number
  }
  files: UiReviewFile[]
}

export type UiReviewSummary = UiReviewSnapshot['summary']

export type UiReviewFinding = {
  id: string
  title: string
  body: string
  path: string | null
  absolutePath: string | null
  startLine: number | null
  endLine: number | null
  rawText: string
}

export type UiReviewResult = {
  reviewText: string
  summary: string
  findings: UiReviewFinding[]
}

export type UiPlanStepStatus = 'pending' | 'inProgress' | 'completed'

export type UiPlanStep = {
  step: string
  status: UiPlanStepStatus
}

export type UiPlanKind = 'checklist' | 'proposal'

export type UiPlanLifecycle = 'live' | 'completed' | 'failed' | 'interrupted' | 'incomplete' | 'unconfirmed'

export type UiPlanData = {
  truncated?: boolean
  kind?: UiPlanKind
  itemId?: string
  explanation?: string
  steps: UiPlanStep[]
  isStreaming?: boolean
  lifecycle?: UiPlanLifecycle
  revision?: number
  updatedAtIso?: string
}

export type ActivePlanSnapshot = {
  truncated?: boolean
  kind?: UiPlanKind
  itemId?: string
  threadId: string
  turnId: string
  messageId: string
  text: string
  explanation?: string
  steps: UiPlanStep[]
  revision: number
  createdAtIso: string
  updatedAtIso: string
  generation: number
  lifecycle: UiPlanLifecycle
}

export type UiTerminalPlanLifecycle = Exclude<UiPlanLifecycle, 'live' | 'unconfirmed'>

export type UiPlanSummary = {
  truncated?: boolean
  kind?: UiPlanKind
  itemId?: string
  id: string
  threadId: string
  turnId: string
  messageId: string
  text: string
  explanation?: string
  steps: UiPlanStep[]
  revision: number
  lifecycle: UiTerminalPlanLifecycle
  createdAtIso: string
  updatedAtIso: string
}

export type UiPlanSummaryHistoryState = Record<string, UiPlanSummary[]>

export type UiMessage = {
  id: string
  renderKey?: string
  timelineOrder?: number
  role: 'user' | 'assistant' | 'system'
  text: string
  /** ISO timestamp used for the visible user/assistant message date. */
  timestampIso?: string
  images?: string[]
  skills?: Array<{ name: string; path: string }>
  mentions?: UiThreadMention[]
  fileAttachments?: UiFileAttachment[]
  fileChanges?: UiFileChange[]
  fileChangeStatus?: UiFileChangeStatus
  messageType?: string
  phase?: 'commentary' | 'final_answer'
  runtimeItem?: { title: string; body: string; status: string; agentThreadId?: string; truncated?: boolean }
  rawPayload?: string
  isUnhandled?: boolean
  commandExecution?: CommandExecutionData
  plan?: UiPlanData
  requestUserInputSummary?: UiRequestUserInputSummary
  turnId?: string
  turnIndex?: number
  isAutomationRun?: boolean
  automationDisplayName?: string | null
}

export type UiRequestUserInputQuestionSummary = {
  id: string
  header: string
  question: string
  answers: string[]
  isSecret: boolean
}

export type UiRequestUserInputSummaryStatus = 'answered' | 'unanswered'

export type UiRequestUserInputSummary = {
  id: string
  threadId: string
  turnId: string
  itemId: string
  requestId: number | string
  generation: number
  status: UiRequestUserInputSummaryStatus
  questions: UiRequestUserInputQuestionSummary[]
  requestedAtIso: string
  resolvedAtIso: string
}

export type UiRequestUserInputHistoryState = Record<string, UiRequestUserInputSummary[]>

export type UiServerRequest = {
  id: number | string
  generation: number
  method: string
  threadId: string
  turnId: string
  itemId: string
  receivedAtIso: string
  params: unknown
}

export type UiServerRequestReply = {
  id: number | string
  generation?: number
  result?: unknown
  followUpMessageText?: string
  error?: {
    code?: number
    message: string
  }
}

export type UiAgentProgressPhase =
  | 'preparing'
  | 'reasoning'
  | 'dispatching'
  | 'waitingForAgents'
  | 'executing'
  | 'applyingChanges'
  | 'summarizing'
  | 'completed'
  | 'interrupted'
  | 'failed'

export type UiAgentProgressStatus = 'starting' | 'running' | 'completed' | 'interrupted' | 'errored'

export type UiAgentProgressNode = {
  threadId: string
  parentThreadId: string
  path: string
  nickname: string
  depth: number
  taskSummary: string
  model: string
  reasoningEffort: string
  status: UiAgentProgressStatus
  startedAtMs: number
  lastActivityAtMs: number
  completedAtMs: number | null
  currentActivity: string
  resultAvailable: boolean
  resultText?: string
  resultTruncated?: boolean
  resultLoading?: boolean
  resultError?: string
}

export type UiAgentProgressEvent = {
  id: string
  atMs: number
  kind: string
  threadId: string
  agentThreadId: string
  phase: UiAgentProgressPhase | null
  detail: string
}

export type UiTurnProgress = {
  rootThreadId: string
  turnId: string
  status: 'idle' | 'running' | 'completed' | 'interrupted' | 'failed'
  phase: UiAgentProgressPhase
  startedAtMs: number
  lastActivityAtMs: number
  mainLastActivityAtMs: number
  updatedAtMs: number
  agents: UiAgentProgressNode[]
  events: UiAgentProgressEvent[]
}

export type UiNotificationConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'unavailable'

export type UiLiveOverlay = {
  runtimeNotices?: UiRuntimeNotice[]
  activityLabel: string
  activityDetails: string[]
  mainModelDetails?: string[]
  reasoningText: string
  errorText: string
  connectionState?: UiNotificationConnectionState
  turnProgress?: UiTurnProgress | null
}

export type UiRuntimeNotice = {
  kind: 'safety' | 'verification' | 'authentication' | 'rerouted' | 'moderation'
  threadId: string
  turnId: string
  title: string
  details: string[]
  requiresAction: boolean
}

export type UiCreditsSnapshot = {
  hasCredits: boolean
  unlimited: boolean
  balance: string | null
}

export type UiRateLimitWindow = {
  usedPercent: number
  windowDurationMins: number | null
  windowMinutes: number | null
  resetsAt: number | null
}

export type UiRateLimitSnapshot = {
  limitId: string | null
  limitName: string | null
  primary: UiRateLimitWindow | null
  secondary: UiRateLimitWindow | null
  credits: UiCreditsSnapshot | null
  planType: string | null
}

export type UiTokenUsageBreakdown = {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}

export type UiThreadTokenUsage = {
  total: UiTokenUsageBreakdown
  last: UiTokenUsageBreakdown
  modelContextWindow: number | null
  currentContextTokens: number
  remainingContextTokens: number | null
  remainingContextPercent: number | null
}

export type UiProjectGroup = {
  projectName: string
  threads: UiThread[]
}

export type UiAccountQuotaStatus = 'idle' | 'loading' | 'ready' | 'error'
export type UiAccountUnavailableReason = 'payment_required'

export type UiAccountEntry = {
  accountId: string
  storageId: string
  userId: string | null
  authMode: string | null
  email: string | null
  planType: string | null
  lastRefreshedAtIso: string
  lastActivatedAtIso: string | null
  quotaSnapshot: UiRateLimitSnapshot | null
  quotaUpdatedAtIso: string | null
  quotaStatus: UiAccountQuotaStatus
  quotaError: string | null
  unavailableReason: UiAccountUnavailableReason | null
  isActive: boolean
}

export type ChatMessage = {
  id: string
  role: string
  text: string
  createdAt: string | null
}

export type ChatThread = {
  id: string
  title: string
  projectName: string
  updatedAt: string | null
  messages: ChatMessage[]
}

export type CollaborationModeOption = {
  value: CollaborationModeKind
  label: string
}
