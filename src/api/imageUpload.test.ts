import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildNativeTurnInput, uploadFile } from './codexGateway'

describe('image requests', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('preserves a 413 from the upload endpoint without interpreting the proxy HTML or retrying', async () => {
    const fetch = vi.fn(async () => new Response('<html>Request Entity Too Large</html>', { status: 413 }))
    vi.stubGlobal('fetch', fetch)
    await expect(uploadFile(new File(['sample'], 'example.png'))).rejects.toMatchObject({ status: 413, method: 'upload-file' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps one URL for inline images and only a local path for uploaded images', async () => {
    const dataUrl = 'data:image/png;base64,' + 'A'.repeat(32768)
    const input = await buildNativeTurnInput('read', [dataUrl, '/codex-local-image?path=%2Ftmp%2Fsample.png'])
    expect(input[1]).toEqual({ type: 'image', url: dataUrl })
    expect(input[2]).toEqual({ type: 'localImage', path: '/tmp/sample.png' })
    expect(JSON.stringify(input).split(dataUrl)).toHaveLength(2)
  })
})
