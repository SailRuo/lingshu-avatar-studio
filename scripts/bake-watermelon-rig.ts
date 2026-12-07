// Writes public/watermelon/rig.json from the hand-tuned watermelon constants.
// Run: npx vite-node scripts/bake-watermelon-rig.ts
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { createBodyMesh, setHairWeights } from '../src/services/face25d/runtime/bodyMesh'
import { DEFAULT_MOUTH_COLORS, parseFaceRig } from '../src/services/face25d/rig'
import type { FaceRig, Point } from '../src/services/face25d/types'

const pts = (list: number[][]): Point[] => list.map(([x, y]) => ({ x, y }))

const rig: FaceRig = {
  width: 1024,
  height: 1024,
  eyes: [
    {
      iris: { cx: 507, cy: 439, rx: 28, ry: 34 },
      opening: pts([
        [477, 419], [486, 414], [491, 411], [500, 406], [512, 406], [522, 408], [530, 411], [536, 414],
        [538, 422], [540, 430], [541, 440], [541, 450], [539, 460], [535, 466], [527, 469], [520, 471],
        [512, 474], [504, 475], [494, 473], [485, 470], [479, 466], [473, 460], [471, 452], [469, 446],
        [469, 436], [471, 430], [474, 424],
      ]),
    },
    {
      iris: { cx: 650, cy: 426, rx: 26.5, ry: 33 },
      opening: pts([
        [628, 406], [632, 401], [640, 397], [650, 393], [660, 394], [668, 395], [676, 398], [683, 402],
        [688, 408], [690, 416], [690, 428], [689, 440], [685, 450], [677, 455], [670, 458], [660, 460],
        [648, 461], [638, 459], [632, 456], [627, 451], [624, 442], [622, 432], [622, 420], [624, 412],
      ]),
    },
  ],
  // Drawn on the bangs, not on the empty forehead above the lids.
  brows: [
    { cx: 500, cy: 355, rx: 42, ry: 14 },
    { cx: 658, cy: 342, rx: 42, ry: 14 },
  ],
  eyeReach: { x: 8, y: 6 },
  mouth: {
    left: { x: 567, y: 501 },
    right: { x: 604, y: 497 },
    range: { w: [8, 18], h: [4, 27], lift: [1, 3] },
    shut: 0.06,
    colors: DEFAULT_MOUTH_COLORS,
  },
  body: { centerX: 568, neckY: 548, bottomY: 1024, faceScale: 230 },
}

const { data, info } = await sharp('public/watermelon/rest.png').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
const mesh = createBodyMesh(rig.width, rig.height)
setHairWeights(mesh, rig.body, (x, y) => {
  const px = Math.max(0, Math.min(info.width - 1, x | 0))
  const py = Math.max(0, Math.min(info.height - 1, y | 0))
  const o = (py * info.width + px) * 4
  const r = data[o]
  const g = data[o + 1]
  const b = data[o + 2]
  return b > 95 && b > r + 35 && b > g && r < 140
})
rig.hairWeights = Array.from(mesh.hair, (w) => Math.round(w * 100) / 100)

writeFileSync('public/watermelon/rig.json', JSON.stringify(parseFaceRig(rig)) + '\n')
console.log('wrote public/watermelon/rig.json', rig.hairWeights.filter((w) => w > 0).length, 'hair vertices')
