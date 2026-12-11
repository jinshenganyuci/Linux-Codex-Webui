import { describe, expect, it } from 'vitest'
import { smallerImageDimensions } from './smallerImage'

describe('smaller image dimensions', () => {
  it('preserves aspect ratio in either orientation and never enlarges small images', () => {
    expect(smallerImageDimensions(3200, 2400)).toEqual({ width: 1600, height: 1200 })
    expect(smallerImageDimensions(2400, 3200)).toEqual({ width: 1200, height: 1600 })
    expect(smallerImageDimensions(256, 128)).toEqual({ width: 256, height: 128 })
    expect(smallerImageDimensions(1, 8000, 768)).toEqual({ width: 1, height: 768 })
  })
})
