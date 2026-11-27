import { describe, expect, it } from 'vitest'
import { blushSpots, ExpressionState } from '../../src/services/face25d/runtime/expressions'
import { rgbToHsl, type Rgb } from '../../src/services/face25d/pixels'
import type { FaceRig, Pixels } from '../../src/services/face25d/types'

function eye(cx: number) {
  return {
    opening: [
      { x: cx - 30, y: 100 },
      { x: cx, y: 80 },
      { x: cx + 30, y: 100 },
      { x: cx, y: 120 },
    ],
    iris: { cx, cy: 100, rx: 12, ry: 15 },
  }
}

function flat(skin: Rgb): Pixels {
  const width = 400
  const height = 300
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) data.set([...skin, 255], i * 4)
  return { width, height, data }
}

describe('expressions', () => {
  it('eases to the new expression without a jump, even when switched midway', () => {
    const state = new ExpressionState()
    state.set('smile')
    let prev = { ...state.current }
    let maxStep = 0
    for (let i = 0; i < 60; i++) {
      if (i === 8) state.set('shy')
      const w = state.step(1 / 60)
      maxStep = Math.max(maxStep, Math.abs(w.smile - prev.smile), Math.abs(w.shy - prev.shy))
      prev = { ...w }
    }
    expect(maxStep).toBeLessThan(0.2)
    expect(prev.shy).toBeGreaterThan(0.98)
    expect(prev.smile).toBeLessThan(0.02)
  })

  it('tints the blush toward pink on light and dark skin alike, never toward grey', () => {
    const rig = { eyes: [eye(140), eye(260)] } as unknown as FaceRig
    const skins: Rgb[] = [
      [252, 232, 222],
      [224, 172, 140],
      [150, 100, 72],
      [92, 60, 44],
    ]
    for (const skin of skins) {
      const [spot] = blushSpots(rig, flat(skin))
      const blushed = skin.map((v, c) => (v * spot.color[c]) / 255) as Rgb
      const [hue, sat] = rgbToHsl(blushed)
      const [, skinSat] = rgbToHsl(skin)
      expect(sat).toBeGreaterThan(skinSat)
      expect(hue > 330 || hue < 20).toBe(true)
    }
  })
})
