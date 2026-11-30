import { describe, expect, it } from 'vitest'
import { t } from '../composables/useUiLanguage'
import { describeThreadDeletionFailure } from './codexErrors'

describe('thread deletion feedback', () => {
  it('distinguishes a fork reference from a writer lock for native and HTTP-wrapped errors', () => {
    const message = 'cannot delete thread fixture: forked history still references it'
    for (const failure of [{ error: message }, new Error(`RPC thread/delete failed with HTTP 502: ${message}`)]) {
      const feedback = describeThreadDeletionFailure(failure, t)
      expect(feedback).toContain('原聊天未删除')
      expect(feedback).toContain('归档原聊天')
      expect(feedback).not.toContain('释放占用')
    }
  })

  it('explains writer contention in a native RPC error', () => {
    const message = 'RPC thread/delete failed with HTTP 502: thread fixture already has an active writer'
    expect(describeThreadDeletionFailure(new Error(message), t)).toContain('另一个 Codex 客户端')
    expect(describeThreadDeletionFailure(message, t)).toEqual(describeThreadDeletionFailure(new Error(message), t))
  })

  it('preserves other failure details without asserting deletion or suggesting a blind retry', () => {
    expect(describeThreadDeletionFailure('permission denied', t)).toContain('原因：permission denied')
    expect(describeThreadDeletionFailure(new Error('thread/delete timed out'), t)).toContain('先刷新聊天列表')
    expect(describeThreadDeletionFailure('', t)).toEqual(t('Deletion was not confirmed. Check the conversation and retry.'))
    expect(describeThreadDeletionFailure('x'.repeat(10000), t).length).toBeLessThan(600)
  })
})
