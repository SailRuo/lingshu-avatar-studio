import { describe, expect, it } from 'vitest'
import { imageDataToNchw } from '../../src/services/cv/tensor'

describe('imageDataToNchw', () => {
  it('lays out RGBA pixels as normalized NCHW planes', () => {
    // 2x1: red, then a dark green. Mean 0.5 / std 1 maps 255 to 0.5.
    const image = {
      width: 2,
      height: 1,
      data: new Uint8ClampedArray([255, 0, 0, 255, 0, 128, 0, 255]),
    }
    const out = imageDataToNchw(image, [0.5, 0.5, 0.5], [1, 1, 1])
    expect(out.length).toBe(6)
    expect(out[0]).toBeCloseTo(0.5)
    expect(out[1]).toBeCloseTo(-0.5)
    expect(out[2]).toBeCloseTo(-0.5)
    expect(out[3]).toBeCloseTo(128 / 255 - 0.5)
    expect(out[4]).toBeCloseTo(-0.5)
    expect(out[5]).toBeCloseTo(-0.5)
  })
})
