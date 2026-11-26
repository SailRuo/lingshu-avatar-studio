import type { Ellipse, Pixels } from '../types'

export interface Box {
  x0: number
  y0: number
  w: number
  h: number
}

export function browBox(brow: Ellipse, width: number, height: number): Box {
  const x0 = Math.max(0, Math.floor(brow.cx - brow.rx))
  const y0 = Math.max(0, Math.floor(brow.cy - brow.ry))
  const x1 = Math.min(width, Math.ceil(brow.cx + brow.rx))
  const y1 = Math.min(height, Math.ceil(brow.cy + brow.ry))
  return { x0, y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) }
}

/** Raises (gy < 0) or lowers the brow inside its ellipse; `region` covers `box`. */
export function warpBrow(region: Pixels, box: Box, brow: Ellipse, gy: number): void {
  if (!gy) return
  const { w, h } = box
  const src = new Uint8ClampedArray(region.data)
  const data = region.data
  const at = (x: number, y: number) =>
    (Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 4
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (box.x0 + x - brow.cx) / brow.rx
      const v = (box.y0 + y - brow.cy) / brow.ry
      const d2 = u * u + v * v
      if (d2 >= 1) continue
      const fall = (1 - d2) * (1 - d2)
      const sy = y - gy * fall
      const yA = Math.floor(sy)
      const fy = sy - yA
      const i0 = at(x, yA)
      const i1 = at(x, yA + 1)
      const o = (y * w + x) * 4
      for (let c = 0; c < 4; c++) data[o + c] = src[i0 + c] * (1 - fy) + src[i1 + c] * fy
    }
  }
}
