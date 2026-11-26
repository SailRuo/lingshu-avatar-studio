import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isFaceRecord, type FaceCharacterRecord } from '../../src/types/character'
import { buildFaceRecord, parseFaceManifest } from '../../src/services/face25d/pack'
import { parseFaceRig } from '../../src/services/face25d/rig'
import { defaultPersona } from '../../src/services/agent/persona'
import { fromStoredCharacter, migrateCharacterRecord, toStoredCharacter } from '../../src/services/storage/recordTransfer'
import { exportCharacterZip } from '../../src/services/pack/exportZip'
import { importCharacterZip } from '../../src/services/pack/importZip'
import type { PlatformCharacterRecord } from '../../src/types/platform'

const rig = parseFaceRig(JSON.parse(readFileSync('public/watermelon/rig.json', 'utf8')))
const png = (fill: number) => new Blob([new Uint8Array([137, 80, 78, 71, fill])], { type: 'image/png' })

function sample(): FaceCharacterRecord {
  return buildFaceRecord({
    name: '小满',
    rig,
    persona: defaultPersona({ name: '小满', description: '抱着西瓜的女孩', style: '', hair: '', eyes: '', outfit: '', palette: '', aspect: '1:1' }),
    rest: png(1),
    restClosed: png(2),
    source: png(3),
    thumbnail: png(4),
    closedEyes: 'sample',
  })
}

async function bytes(blob: Blob | undefined) {
  return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : undefined
}

describe('face character records', () => {
  it('builds a manifest the schema accepts', () => {
    const record = sample()
    expect(isFaceRecord(record)).toBe(true)
    expect(parseFaceManifest(JSON.parse(JSON.stringify(record.manifest))).face.width).toBe(rig.width)
    expect(record.persona.displayName).toBe('小满')
  })

  it('survives the native database round trip', async () => {
    const record = sample()
    const stored = await toStoredCharacter(record)
    expect(stored.tier).toBe('face25d')
    const back = migrateCharacterRecord(fromStoredCharacter(stored as PlatformCharacterRecord))
    expect(isFaceRecord(back)).toBe(true)
    if (!isFaceRecord(back)) return
    expect(back.manifest).toEqual(record.manifest)
    expect(await bytes(back.layers.rest)).toEqual(await bytes(record.layers.rest))
    expect(await bytes(back.layers.restClosed)).toEqual(await bytes(record.layers.restClosed))
    expect(await bytes(back.thumbnail)).toEqual(await bytes(record.thumbnail))
  })

  it('exports and imports as a ZIP', async () => {
    const record = sample()
    const zip = await exportCharacterZip(record)
    const back = await importCharacterZip(new File([zip], 'x.avatar.zip'))
    expect(isFaceRecord(back)).toBe(true)
    if (!isFaceRecord(back)) return
    expect(back.id).not.toBe(record.id)
    expect(back.manifest.face).toEqual(record.manifest.face)
    expect(back.persona).toEqual(record.persona)
    expect(await bytes(back.layers.source)).toEqual(await bytes(record.layers.source))
    expect(await bytes(back.layers.restClosed)).toEqual(await bytes(record.layers.restClosed))
  })

  it('rejects a package without the closed-eye picture', async () => {
    const record = sample()
    delete record.layers.restClosed
    const zip = await exportCharacterZip(record)
    await expect(importCharacterZip(new File([zip], 'x.avatar.zip'))).rejects.toThrow('闭眼图')
  })
})
