function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export type CodexErrorCode =
  | 'http_error'
  | 'rpc_error'
  | 'network_error'
  | 'timeout'
  | 'aborted'
  | 'invalid_response'
  | 'unknown_error'

export function isActiveWriterConflictError(error: unknown): boolean {
  return /already has an active writer/iu.test(error instanceof Error ? error.message : String(error))
}

export function describeThreadDeletionFailure(error: unknown, t: (key: string, params?: Record<string, string>) => string): string {
  const detail = extractErrorMessage(error, '').trim()
  if (/forked history still references it/iu.test(detail)) {
    return t('A fork still uses this chat’s history, so it was not deleted. To keep the fork, keep or archive this chat. Only if you no longer need the dependent forks, permanently delete them first.')
  }
  if (isActiveWriterConflictError(detail)) return t('Another Codex client is using this chat. Close the chat in that client, then retry deletion.')
  return detail
    ? t('Deletion was not confirmed. Refresh the chat list before retrying. Details: {detail}', {
        detail: detail.length > 500 ? `${detail.slice(0, 500)}…` : detail,
      })
    : t('Deletion was not confirmed. Check the conversation and retry.')
}

export class CodexApiError extends Error {
  code: CodexErrorCode
  method?: string
  status?: number
  timeoutMs?: number

  constructor(message: string, options: { code: CodexErrorCode; method?: string; status?: number; timeoutMs?: number }) {
    super(message)
    this.name = 'CodexApiError'
    this.code = options.code
    this.method = options.method
    this.status = options.status
    this.timeoutMs = options.timeoutMs
  }
}

export function extractErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === 'string' && payload.length > 0) return payload

  const record = asRecord(payload)
  if (!record) return fallback

  const error = record.error
  if (typeof error === 'string' && error.length > 0) {
    return error
  }

  const nested = asRecord(error)
  if (nested && typeof nested.message === 'string' && nested.message.length > 0) {
    return nested.message
  }

  if (typeof record.message === 'string' && record.message.length > 0) {
    return record.message
  }
  if (typeof record.detail === 'string' && record.detail.length > 0) return record.detail

  return fallback
}

export function normalizeCodexApiError(error: unknown, fallback: string, method?: string): CodexApiError {
  if (error instanceof CodexApiError) {
    return error
  }

  if (error instanceof Error) {
    return new CodexApiError(error.message || fallback, {
      code: 'unknown_error',
      method,
    })
  }

  return new CodexApiError(fallback, {
    code: 'unknown_error',
    method,
  })
}
