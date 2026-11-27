import type { FaceRig } from '../types'
import { createBodyMesh, deform, REST_POSE, type BodyMesh, type Pose } from './bodyMesh'
import { browBox, warpBrow, type Box } from './brows'
import { buildEyeLayers, placeEye, type EyeLayers } from './eyes'
import {
  blushSpots,
  cornerLift,
  drawBlush,
  drawSmileLine,
  ExpressionState,
  lidDrop,
  type BlushSpot,
  type ExpressionId,
  type ExpressionWeights,
} from './expressions'
import { MotionState } from './motion'
import { drawMouth, wipeMouth } from './mouth'
import { MeshRenderer } from './renderer'

export interface FaceImages {
  /** Eyes open, mouth closed. */
  rest: CanvasImageSource
  /** Same picture with the eyes closed. */
  restClosed: CanvasImageSource
}

export interface FaceRuntimeOptions {
  /** Eyes and upper body follow the pointer over the whole window. */
  followPointer?: boolean
  seed?: number
}

export interface FaceRuntime {
  setLookTarget(x: number, y: number): void
  /** Mouth openness 0..1; ignored while a mouth source is set. */
  setMouthOpen(value: number): void
  /** Polled once a frame, e.g. from the audio clock. */
  setMouthSource(source: (() => number) | null): void
  /** Eases to the expression over about a quarter second; works while talking. */
  setExpression(id: ExpressionId, weight?: number): void
  /** Turn the head quickly once, to see the hair swing. */
  shake(): void
  /** Call when an utterance starts. */
  resetTalk(): void
  blink(): void
  /** Holds a fixed pose (for screenshots); null resumes motion. */
  freeze(pose: Partial<Pose> | null): void
  /** Swaps the rig or pictures without restarting the motion. */
  update(rig: FaceRig, images?: FaceImages): void
  destroy(): void
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  return ctx
}

interface Built {
  rig: FaceRig
  mesh: BodyMesh
  positions: Float32Array
  plates: Record<'rest' | 'restClosed' | 'wiped' | 'wipedClosed', HTMLCanvasElement>
  eyes: EyeLayers[]
  brows: Box[]
  blush: BlushSpot[]
  scratch: HTMLCanvasElement
  paint: CanvasRenderingContext2D
}

function build(rig: FaceRig, images: FaceImages): Built {
  const { width, height } = rig
  const plate = (source: CanvasImageSource, wipe: boolean) => {
    const canvas = makeCanvas(width, height)
    const ctx = context(canvas)
    ctx.drawImage(source, 0, 0, width, height)
    if (wipe) {
      const img = ctx.getImageData(0, 0, width, height)
      wipeMouth(img, rig.mouth)
      ctx.putImageData(img, 0, 0)
    }
    return canvas
  }
  const plates = {
    rest: plate(images.rest, false),
    restClosed: plate(images.restClosed, false),
    wiped: plate(images.rest, true),
    wipedClosed: plate(images.restClosed, true),
  }
  const restPixels = context(plates.rest).getImageData(0, 0, width, height)
  const eyes = rig.eyes.map((shape) => buildEyeLayers(restPixels, shape, rig.eyeReach))
  const mesh = createBodyMesh(width, height)
  if (rig.hairWeights?.length === mesh.hair.length) mesh.hair.set(rig.hairWeights)
  const scratch = makeCanvas(width, height)
  return {
    rig,
    mesh,
    positions: new Float32Array(mesh.rest.length),
    plates,
    eyes,
    brows: rig.brows.map((b) => browBox(b, width, height)),
    blush: blushSpots(rig, restPixels),
    scratch,
    paint: context(scratch),
  }
}

export function createFaceRuntime(
  canvas: HTMLCanvasElement,
  rig: FaceRig,
  images: FaceImages,
  options: FaceRuntimeOptions = {},
): FaceRuntime {
  const renderer = new MeshRenderer(canvas)
  const motion = new MotionState(options.seed)
  const expression = new ExpressionState()
  let built = build(rig, images)
  let currentImages = images
  renderer.setMesh(built.mesh)
  let mouthOpen = 0
  let mouthSource: (() => number) | null = null
  let frozen: Pose | null = null
  let lastKey = ''
  let raf = 0
  let prev = performance.now()

  function composite(closed: boolean, open: number, lookX: number, lookY: number, mood: ExpressionWeights): void {
    const { rig, plates, paint, eyes, brows } = built
    const key = [closed, open, lookX, lookY, mood.smile, mood.shy].map((v) => (typeof v === 'number' ? v.toFixed(3) : v)).join('|')
    if (key === lastKey) return
    lastKey = key
    const talking = open > rig.mouth.shut
    const lift = cornerLift(rig.mouth)
    paint.clearRect(0, 0, rig.width, rig.height)
    const plate = talking ? (closed ? plates.wipedClosed : plates.wiped) : closed ? plates.restClosed : plates.rest
    paint.drawImage(plate, 0, 0)
    if (talking) {
      drawMouth(paint, rig.mouth, Math.min(1, (open - rig.mouth.shut) / (1 - rig.mouth.shut)), mood.smile, lift)
    } else if (mood.smile > 0) {
      // The picture's own mouth fades out under the drawn smile instead of popping.
      paint.save()
      paint.globalAlpha = Math.min(1, mood.smile * 2.5)
      paint.drawImage(closed ? plates.wipedClosed : plates.wiped, 0, 0)
      drawSmileLine(paint, rig.mouth, mood.smile)
      paint.restore()
    }
    if (!closed) {
      const gy = -Math.hypot(lookX, lookY) * 2.4 * (rig.body.faceScale / 230)
      rig.brows.forEach((brow, i) => {
        const box = brows[i]
        if (!box.w || !box.h || !gy) return
        const region = paint.getImageData(box.x0, box.y0, box.w, box.h)
        warpBrow(region, box, brow, gy)
        paint.putImageData(region, box.x0, box.y0)
      })
      const dx = lookX * rig.eyeReach.x
      const dy = -lookY * rig.eyeReach.y
      const drop = lidDrop(mood)
      for (const eye of eyes) {
        const region = paint.getImageData(eye.x0, eye.y0, eye.w, eye.h)
        placeEye(region, eye, dx, dy, drop)
        paint.putImageData(region, eye.x0, eye.y0)
      }
    }
    drawBlush(paint, built.blush, mood.shy)
    renderer.upload(built.scratch)
  }

  function frame(now: number): void {
    const dt = (now - prev) / 1000
    prev = now
    renderer.resize()
    const mood = expression.step(dt)
    motion.setShy(mood.shy)
    if (frozen) {
      composite(false, 0, frozen.lookX, frozen.lookY, mood)
      deform(built.mesh, built.rig.body, frozen, built.positions)
    } else {
      const open = mouthSource ? mouthSource() : mouthOpen
      const { pose, eyesClosed } = motion.step(dt, open)
      composite(eyesClosed, open, pose.lookX, pose.lookY, mood)
      deform(built.mesh, built.rig.body, pose, built.positions)
    }
    renderer.draw(built.positions)
    raf = requestAnimationFrame(frame)
  }

  function onPointer(e: PointerEvent): void {
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    motion.setLookTarget(
      ((e.clientX - rect.left) / rect.width - 0.5) * 2,
      -((e.clientY - rect.top) / rect.height - 0.38) * 2.6,
    )
  }
  function onLeave(): void {
    motion.setLookTarget(0, 0)
  }
  if (options.followPointer !== false) {
    window.addEventListener('pointermove', onPointer)
    document.documentElement.addEventListener('pointerleave', onLeave)
  }
  raf = requestAnimationFrame(frame)

  return {
    setLookTarget: (x, y) => motion.setLookTarget(x, y),
    setMouthOpen: (value) => {
      mouthOpen = Math.min(1, Math.max(0, value))
    },
    setMouthSource: (source) => {
      mouthSource = source
    },
    resetTalk: () => motion.resetTalk(),
    blink: () => motion.blinkNow(),
    setExpression: (id, weight) => expression.set(id, weight),
    shake: () => motion.shake(),
    freeze: (pose) => {
      frozen = pose ? { ...REST_POSE, ...pose } : null
    },
    update: (nextRig, nextImages) => {
      if (nextImages) currentImages = nextImages
      built = build(nextRig, currentImages)
      renderer.setMesh(built.mesh)
      lastKey = ''
    },
    destroy: () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onPointer)
      document.documentElement.removeEventListener('pointerleave', onLeave)
      renderer.destroy()
    },
  }
}
