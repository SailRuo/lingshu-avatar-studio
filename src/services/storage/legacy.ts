import type { CharacterRecord, LayerId } from '../../types/character'
import { canvasFromBlob } from '../imaging/canvas'

/**
 * Older characters were cut into layers. To rebuild one with the one-picture
 * pipeline, its layers are stacked back into the full picture.
 */
export async function composeLegacyCanvas(record: CharacterRecord): Promise<HTMLCanvasElement> {
  const { width, height } = record.manifest.canvas
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  const defs = record.manifest.layers
  const listed = record.manifest.layerOrder.filter((id) => record.layers[id] && defs[id])
  const order = listed.length
    ? listed
    : (Object.keys(defs) as LayerId[])
        .filter((id) => record.layers[id])
        .sort((a, b) => (defs[a]?.z ?? 0) - (defs[b]?.z ?? 0))
  for (const id of order) {
    const blob = record.layers[id]
    const def = defs[id]
    if (!blob || !def) continue
    ctx.drawImage(await canvasFromBlob(blob), def.offset.x, def.offset.y, def.size.w, def.size.h)
  }
  return canvas
}
