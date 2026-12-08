import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { expressionAreas, cheekSpots } from '../../src/services/face25d/expressionGeometry'
import { checkBlush, checkSmile } from '../../src/services/face25d/expressionChecks'
import { buildFaceRecord, parseFaceManifest, withExpressionLayers } from '../../src/services/face25d/pack'
import { parseFaceRig } from '../../src/services/face25d/rig'
import { defaultPersona } from '../../src/services/agent/persona'
import type { Ellipse, Pixels } from '../../src/services/face25d/types'

const rig = parseFaceRig(JSON.parse(readFileSync('public/watermelon/rig.json', 'utf8')))
const png = (fill: number) => new Blob([new Uint8Array([137, 80, 78, 71, fill])], { type: 'image/png' })

const SKIN: [number, number, number] = [250, 220, 205]

function blank(width = 100, height = 100): Pixels {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) data.set([...SKIN, 255], i * 4)
  return { width, height, data }
}

function paint(image: Pixels, test: (x: number, y: number) => boolean, rgb: [number, number, number]): Pixels {
  const out: Pixels = { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) }
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (!test(x, y)) continue
      out.data.set([...rgb, 255], (y * image.width + x) * 4)
    }
  }
  return out
}

describe('expression areas', () => {
  it('puts the mouth area on the mouth and the cheeks under the eyes', () => {
    const areas = expressionAreas(rig)
    expect(areas.cheeks).toHaveLength(2)
    const eyeBottom = Math.max(...rig.eyes.flatMap((eye) => eye.opening.map((p) => p.y)))
    for (const cheek of areas.cheeks) expect(cheek.cy).toBeGreaterThan(eyeBottom)
    expect(areas.mouth.cx).toBeCloseTo((rig.mouth.left.x + rig.mouth.right.x) / 2, 5)
    expect(areas.mouth.cy).toBeGreaterThan((rig.mouth.left.y + rig.mouth.right.y) / 2)
    expect(cheekSpots(rig)).toHaveLength(2)
  })

  it('returns no cheeks when the face has fewer than two eyes', () => {
    const single = { ...rig, eyes: rig.eyes.slice(0, 1) }
    expect(cheekSpots(single)).toHaveLength(0)
    expect(expressionAreas(single).cheeks).toHaveLength(0)
  })
})

describe('expression checks', () => {
  const mouth: Ellipse = { cx: 50, cy: 50, rx: 20, ry: 8 }

  it('rejects a smile that did not move the mouth', () => {
    const base = blank()
    const check = checkSmile(base, blank(), mouth)
    expect(check.ok).toBe(false)
    expect(check.reason).toContain('没变')
  })

  it('accepts a mouth that was really redrawn', () => {
    const base = blank()
    const edited = paint(base, (x, y) => Math.abs(y - 50) <= 2 && Math.abs(x - 50) <= 12, [110, 70, 70])
    const check = checkSmile(base, edited, mouth)
    expect(check.ok).toBe(true)
    expect(check.change).toBeGreaterThan(10)
  })

  it('rejects blush that is missing, too weak, or painted on like a sticker', () => {
    const cheeks: Ellipse[] = [
      { cx: 25, cy: 50, rx: 10, ry: 8 },
      { cx: 75, cy: 50, rx: 10, ry: 8 },
    ]
    const base = blank()
    const inCheeks = (x: number) => cheeks.some((c) => Math.hypot((x - c.cx) / c.rx, 0) <= 1)
    expect(checkBlush(base, blank(), cheeks).ok).toBe(false)
    expect(checkBlush(base, paint(base, inCheeks, [251, 220, 205]), cheeks).ok).toBe(false)
    const heavy = paint(base, inCheeks, [255, 120, 130])
    const heavyCheck = checkBlush(base, heavy, cheeks)
    expect(heavyCheck.ok).toBe(false)
    expect(heavyCheck.reason).toContain('过重')
  })

  it('accepts a soft pink blush', () => {
    const cheeks: Ellipse[] = [
      { cx: 25, cy: 50, rx: 10, ry: 8 },
      { cx: 75, cy: 50, rx: 10, ry: 8 },
    ]
    const base = blank()
    const blushed = paint(base, (x) => cheeks.some((c) => Math.hypot((x - c.cx) / c.rx, 0) <= 1), [255, 190, 185])
    const check = checkBlush(base, blushed, cheeks)
    expect(check.ok).toBe(true)
    expect(check.change).toBeGreaterThan(4)
  })
})

describe('expression layers in the pack', () => {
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

  it('writes v3 and carries the layers when expressions are present', () => {
    const record = buildFaceRecord({
      name: '小满',
      rig,
      persona: persona(),
      rest: png(1),
      restClosed: png(2),
      expressions: { smile: png(3), shy: png(4) },
      closedEyes: 'generated',
    })
    expect(record.manifest.formatVersion).toBe(3)
    expect(record.manifest.files.smile).toBe('layers/smile.png')
    expect(record.manifest.files.shy).toBe('layers/shy.png')
    expect(record.layers.smile).toBeInstanceOf(Blob)
    expect(record.layers.shy).toBeInstanceOf(Blob)
    const parsed = parseFaceManifest(JSON.parse(JSON.stringify(record.manifest)))
    expect(parsed.provenance.expressions).toEqual({ smile: 'generated', shy: 'generated' })
  })

  it('writes v5 when one of the newer expressions is present', () => {
    const record = buildFaceRecord({
      name: '小满',
      rig,
      persona: persona(),
      rest: png(1),
      restClosed: png(2),
      expressions: { surprise: png(3), angry: png(4) },
      closedEyes: 'generated',
    })
    expect(record.manifest.formatVersion).toBe(5)
    expect(record.manifest.files.surprise).toBe('layers/surprise.png')
    expect(record.manifest.files.angry).toBe('layers/angry.png')
    expect(record.manifest.files.sad).toBeUndefined()
    const parsed = parseFaceManifest(JSON.parse(JSON.stringify(record.manifest)))
    expect(parsed.provenance.expressions).toEqual({ surprise: 'generated', angry: 'generated' })
  })

  it('stays v2 without expression layers and can grow later', () => {
    const base = buildFaceRecord({
      name: '小满',
      rig,
      persona: persona(),
      rest: png(1),
      restClosed: png(2),
      closedEyes: 'procedural',
    })
    expect(base.manifest.formatVersion).toBe(2)
    expect(parseFaceManifest(JSON.parse(JSON.stringify(base.manifest))).formatVersion).toBe(2)

    const grown = withExpressionLayers(base, { smile: png(5) })
    expect(grown.manifest.formatVersion).toBe(3)
    expect(grown.manifest.files.smile).toBe('layers/smile.png')
    expect(grown.manifest.files.shy).toBeUndefined()
    expect(grown.manifest.provenance.expressions).toEqual({ smile: 'generated' })
    expect(grown.layers.rest).toBe(base.layers.rest)
  })
})
