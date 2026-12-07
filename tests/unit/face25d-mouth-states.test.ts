import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkMouthFrame } from '../../src/services/face25d/expressionChecks'
import { mouthFrameBlend } from '../../src/services/face25d/mouthFrames'
import { buildFaceRecord, withExpressionLayers, withMouthLayers } from '../../src/services/face25d/pack'
import { parseFaceRig } from '../../src/services/face25d/rig'
import { defaultPersona } from '../../src/services/agent/persona'
import type { Ellipse, Pixels } from '../../src/services/face25d/types'

const rig = parseFaceRig(JSON.parse(readFileSync('public/watermelon/rig.json', 'utf8')))
const png = (fill: number) => new Blob([new Uint8Array([137, 80, 78, 71, fill])], { type: 'image/png' })
const OPENS = [0.38, 0.7, 1]

const SKIN: [number, number, number] = [250, 220, 205]

function blank(width = 120, height = 100): Pixels {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) data.set([...SKIN, 255], i * 4)
  return { width, height, data }
}

function paint(image: Pixels, test: (x: number, y: number) => boolean, rgb: [number, number, number]): Pixels {
  const out: Pixels = { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) }
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (test(x, y)) out.data.set([...rgb, 255], (y * image.width + x) * 4)
    }
  }
  return out
}

describe('mouth frame blending', () => {
  it('fades the first picture in below its openness', () => {
    expect(mouthFrameBlend(0.1, OPENS)).toEqual([{ index: 0, alpha: expect.closeTo(0.667, 2) }])
  })

  it('blends the two pictures the openness sits between', () => {
    const blend = mouthFrameBlend(0.54, OPENS)
    expect(blend[0].index).toBe(0)
    expect(blend[1].index).toBe(1)
    expect(blend[0].alpha + blend[1].alpha).toBeCloseTo(1, 5)
    expect(blend[1].alpha).toBeCloseTo(0.5, 2)
  })

  it('holds the widest picture at full openness and copes with one picture', () => {
    expect(mouthFrameBlend(1, OPENS)).toEqual([{ index: 2, alpha: 1 }])
    expect(mouthFrameBlend(0.5, [0.6])).toEqual([{ index: 0, alpha: 1 }])
    expect(mouthFrameBlend(0.5, [])).toEqual([])
  })
})

describe('mouth frame checks', () => {
  const mouth: Ellipse = { cx: 60, cy: 50, rx: 30, ry: 12 }

  it('rejects a mouth that did not open', () => {
    const base = paint(blank(), (x, y) => y === 50 && x > 40 && x < 80, [110, 70, 70])
    const check = checkMouthFrame(base, base, mouth, 0.03)
    expect(check.ok).toBe(false)
    expect(check.reason).toContain('张开')
  })

  it('accepts a mouth that opened into a dark cavity', () => {
    const base = paint(blank(), (x, y) => y === 50 && x > 40 && x < 80, [110, 70, 70])
    const opened = paint(base, (x, y) => Math.hypot((x - 60) / 20, (y - 50) / 8) <= 1, [20, 12, 14])
    const check = checkMouthFrame(base, opened, mouth, 0.03)
    expect(check.ok).toBe(true)
    expect(check.change).toBeGreaterThan(0.05)
  })

  it('rejects a mouth whose lips were repainted much darker', () => {
    const lip = (x: number, y: number) => Math.hypot((x - 60) / 28, (y - 50) / 10) <= 1
    const base = paint(blank(), lip, [228, 185, 180])
    const opened = paint(base, lip, [150, 70, 80])
    const withCavity = paint(opened, (x, y) => Math.hypot((x - 60) / 16, (y - 50) / 6) <= 1, [18, 10, 12])
    const check = checkMouthFrame(base, withCavity, mouth, 0.03)
    expect(check.ok).toBe(false)
    expect(check.reason).toContain('嘴唇')
  })

  it('rejects a wide mouth painted as a small opening', () => {
    const base = paint(blank(), (x, y) => y === 50 && x > 40 && x < 80, [110, 70, 70])
    const barely = paint(base, (x, y) => Math.hypot((x - 60) / 60, (y - 50) / 2) <= 1, [90, 40, 45])
    expect(checkMouthFrame(base, barely, mouth, 0.2).ok).toBe(false)
  })
})

describe('mouth layers in the pack', () => {
  const persona = () =>
    defaultPersona({
      name: '小满',
      description: '抱着西瓜的女孩',
      style: '',
      hair: '',
      eyes: '',
      outfit: '',
      palette: '',
      aspect: '1:1',
    })

  it('writes v4 and carries the speaking mouths', () => {
    const record = buildFaceRecord({
      name: '小满',
      rig,
      persona: persona(),
      rest: png(1),
      restClosed: png(2),
      mouths: { mouthSmall: png(3), mouthMid: png(4), mouthWide: png(5) },
      closedEyes: 'generated',
    })
    expect(record.manifest.formatVersion).toBe(4)
    expect(record.manifest.provenance.mouth).toBe('generated')
    expect(record.manifest.files.mouthMid).toBe('layers/mouthMid.png')
    expect(record.layers.mouthWide).toBeInstanceOf(Blob)
  })

  it('grows a v3 record to v4 without losing its expressions', () => {
    const base = buildFaceRecord({
      name: '小满',
      rig,
      persona: persona(),
      rest: png(1),
      restClosed: png(2),
      smile: png(3),
      closedEyes: 'procedural',
      expressions: { smile: 'generated', shy: 'procedural' },
    })
    expect(base.manifest.formatVersion).toBe(3)
    const grown = withMouthLayers(base, { mouthSmall: png(4), mouthWide: png(5) })
    expect(grown.manifest.formatVersion).toBe(4)
    expect(grown.manifest.provenance.expressions).toEqual({ smile: 'generated', shy: 'procedural' })
    expect(grown.layers.smile).toBe(base.layers.smile)
    expect(grown.manifest.files.mouthSmall).toBe('layers/mouthSmall.png')
    expect(grown.manifest.files.mouthMid).toBeUndefined()
  })

  it('keeps the version when expressions are added to a v4 record', () => {
    const base = buildFaceRecord({
      name: '小满',
      rig,
      persona: persona(),
      rest: png(1),
      restClosed: png(2),
      mouths: { mouthSmall: png(3) },
      closedEyes: 'procedural',
    })
    const grown = withExpressionLayers(base, { shy: png(4) })
    expect(grown.manifest.formatVersion).toBe(4)
    expect(grown.manifest.provenance.mouth).toBe('generated')
  })
})
