import { clamp, fbm, smooth } from '../math'
import { parseRgb } from '../pixels'
import type { FaceRig, Point } from '../types'
import { cleanRemnantLashes, closedEyeStamp } from '../closedEyesCore'
import {
  EXPRESSION_KINDS,
  expressionAreas,
  expressionMouthAreas,
  expressionSideAreas,
  maskToAreas,
  type ExpressionKind,
} from '../expressionGeometry'
import { mouthFrameBlend } from '../mouthFrames'
import { createBodyMesh, deform, REST_POSE, type BodyMesh, type Pose } from './bodyMesh'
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
import { analyzeMouthStyle, drawMouth, wipeMouth, type MouthStyle } from './mouth'
import { MeshRenderer } from './renderer'

export interface FaceImages {
  /** Eyes open, mouth closed. */
  rest: CanvasImageSource
  /** Same picture with the eyes closed. */
  restClosed: CanvasImageSource
  /** Optional pictures made by an image model: same face, one area repainted, per expression. */
  art?: Partial<Record<ExpressionKind, CanvasImageSource>>
  /**
   * Optional model-made speaking mouths, each standing for an openness 0..1.
   * Without them the mouth is drawn procedurally.
   */
  mouths?: Array<{ open: number; image: CanvasImageSource }>
}

export interface FaceRuntimeOptions {
  /** Eyes and upper body follow the pointer over the whole window. */
  followPointer?: boolean
  /** Automatic blinking; turn off until a closed-eye plate is ready. */
  autoBlink?: boolean
  seed?: number
}

export interface FaceRuntime {
  setLookTarget(x: number, y: number): void
  /** Mouth openness 0..1; ignored while a mouth source is set. */
  setMouthOpen(value: number): void
  /** Polled once a frame, e.g. from the audio clock. */
  setMouthSource(source: (() => number) | null, shapeSource?: (() => number) | null): void
  /** Eases to the expression over about a quarter second; works while talking. */
  setExpression(id: ExpressionId, weight?: number): void
  /** Turn the head quickly once, to see the hair swing. */
  shake(): void
  /** Call when an utterance starts. */
  resetTalk(): void
  blink(): void
  /** When false, only blink() closes the eyes. */
  setAutoBlink(enabled: boolean): void
  /** Hold the eyes shut (1) or open (0). Null returns to blinking on its own. */
  setBlinkHold(value: number | null): void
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

interface ExpressionPatch {
  /** The mouth part, replaced by the talking mouth while the character speaks. */
  mouth: HTMLCanvasElement | null
  /** Brows and cheeks, which stay whatever the mouth is doing. */
  side: HTMLCanvasElement | null
}

interface Built {
  rig: FaceRig
  mesh: BodyMesh
  positions: Float32Array
  plates: Record<'rest' | 'restClosed' | 'wiped' | 'wipedClosed', HTMLCanvasElement>
  /** Model-made expression art, clipped to the area it may change. */
  patches: Partial<Record<ExpressionKind, ExpressionPatch>>
  /** Model-made speaking mouths, smallest opening first, clipped to the mouth area. */
  mouths: Array<{ open: number; image: HTMLCanvasElement }>
  mouthStyle: MouthStyle
  eyes: EyeLayers[]
  /** Closed-eye picture region per eye, from the lid up to just under the brow. */
  closedStamps: Point[][]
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
  const rest = plate(images.rest, false)
  const restPixels = context(rest).getImageData(0, 0, width, height)
  const restClosed = plate(images.restClosed, false)
  const closedCtx = context(restClosed)
  const closedPixels = closedCtx.getImageData(0, 0, width, height)
  if (cleanRemnantLashes(restPixels, closedPixels, rig.eyes, rig.brows) > 0) {
    closedCtx.putImageData(closedPixels, 0, 0)
  }
  const plates = {
    rest,
    restClosed,
    wiped: plate(rest, true),
    wipedClosed: plate(restClosed, true),
  }
  const areas = expressionAreas(rig)
  const patches: Built['patches'] = {}
  for (const kind of EXPRESSION_KINDS) {
    const source = images.art?.[kind]
    if (!source) continue
    const canvas = makeCanvas(width, height)
    context(canvas).drawImage(source, 0, 0, width, height)
    const mouthAreas = expressionMouthAreas(kind, areas)
    const sideAreas = expressionSideAreas(kind, areas)
    patches[kind] = {
      mouth: mouthAreas.length ? maskToAreas(canvas, mouthAreas) : null,
      side: sideAreas.length ? maskToAreas(canvas, sideAreas) : null,
    }
  }
  const mouths = (images.mouths ?? [])
    .slice()
    .sort((a, b) => a.open - b.open)
    .map((mouth) => {
      const canvas = makeCanvas(width, height)
      context(canvas).drawImage(mouth.image, 0, 0, width, height)
      return { open: mouth.open, image: maskToAreas(canvas, [areas.mouth]) }
    })
  const chosen = parseRgb(rig.sclera ?? '') ?? undefined
  const eyes = rig.eyes.map((shape) => buildEyeLayers(restPixels, shape, rig.eyeReach, chosen))
  const closedStamps = rig.eyes.map((shape, i) => closedEyeStamp(shape, rig.brows[i]))
  const mesh = createBodyMesh(width, height)
  if (rig.hairWeights?.length === mesh.hair.length) mesh.hair.set(rig.hairWeights)
  const scratch = makeCanvas(width, height)
  return {
    rig,
    mesh,
    positions: new Float32Array(mesh.rest.length),
    plates,
    patches,
    mouths,
    mouthStyle: analyzeMouthStyle(restPixels, rig.mouth),
    eyes,
    closedStamps,
    blush: blushSpots(rig, restPixels),
    scratch,
    paint: context(scratch),
  }
}

/** Draws the model's speaking mouths, blending the two the openness sits between. */
function drawMouthFrames(
  paint: CanvasRenderingContext2D,
  frames: Array<{ open: number; image: HTMLCanvasElement }>,
  open: number,
): void {
  for (const step of mouthFrameBlend(open, frames.map((frame) => frame.open))) {
    if (step.alpha <= 0) continue
    paint.globalAlpha = step.alpha
    paint.drawImage(frames[step.index].image, 0, 0)
  }
  paint.globalAlpha = 1
}

/** Clips `paint` to the elliptical mouth wipe zone so hair & background edges are never double-blended. */
function clipMouthWipe(paint: CanvasRenderingContext2D, mouth: FaceRig['mouth']): void {
  const cx = (mouth.left.x + mouth.right.x) / 2
  const cy = (mouth.left.y + mouth.right.y) / 2
  const dx = mouth.right.x - mouth.left.x
  const dy = mouth.right.y - mouth.left.y
  const halfW = Math.max(1, Math.hypot(dx, dy) / 2)
  const angle = Math.atan2(dy, dx)
  const rx = halfW + Math.max(10, halfW * 0.48)
  const ry = Math.max(14, halfW * 0.64)
  paint.beginPath()
  paint.ellipse(cx, cy + ry * 0.22, rx, ry, angle, 0, Math.PI * 2)
  paint.clip()
}

export function createFaceRuntime(
  canvas: HTMLCanvasElement,
  rig: FaceRig,
  images: FaceImages,
  options: FaceRuntimeOptions = {},
): FaceRuntime {
  const renderer = new MeshRenderer(canvas)
  const motion = new MotionState(options.seed)
  motion.setAutoBlink(options.autoBlink !== false)
  const expression = new ExpressionState()
  let built = build(rig, images)
  let currentImages = images
  renderer.setMesh(built.mesh)
  let mouthOpen = 0
  let mouthSpread = 0
  let mouthSource: (() => number) | null = null
  let mouthShapeSource: (() => number) | null = null
  let frozen: Pose | null = null
  let lastKey = ''
  let raf = 0
  let prev = performance.now()

  function composite(
    open: number,
    spread: number,
    lookX: number,
    lookY: number,
    mood: ExpressionWeights,
    blink: number,
  ): void {
    const { rig, plates, patches, mouths, mouthStyle, paint, eyes, closedStamps } = built
    const key = [blink, open, spread, lookX, lookY, ...EXPRESSION_KINDS.map((kind) => mood[kind])]
      .map((v) => (typeof v === 'number' ? v.toFixed(3) : v))
      .join('|')
    if (key === lastKey) return
    lastKey = key
    const openStart = Math.min(0.02, rig.mouth.shut * 0.4)
    const openFull = Math.max(0.14, rig.mouth.shut * 2.4)
    const talking = open > openStart
    const wipeAlpha = talking ? smooth(openStart, openFull, open) : 0
    const lift = cornerLift(rig.mouth)
    paint.clearRect(0, 0, rig.width, rig.height)
    paint.drawImage(plates.rest, 0, 0)
    if (wipeAlpha > 0) {
      paint.save()
      clipMouthWipe(paint, rig.mouth)
      paint.globalAlpha = wipeAlpha
      paint.drawImage(plates.wiped, 0, 0)
      paint.restore()
    }
    if (talking) {
      const amount = clamp((open - openStart) / (1 - openStart), 0, 1)
      const mouthAlpha = smooth(openStart, openStart + 0.055, open)
      paint.globalAlpha = mouthAlpha
      if (mouths.length) drawMouthFrames(paint, mouths, amount)
      else drawMouth(paint, rig.mouth, amount, mood.smile, lift, mouthStyle, spread)
      paint.globalAlpha = 1
    } else {
      let painted = false
      for (const kind of EXPRESSION_KINDS) {
        const patch = patches[kind]?.mouth
        const weight = mood[kind]
        if (!patch || weight <= 0) continue
        // The model's mouth fades in over the picture's own closed mouth.
        paint.globalAlpha = Math.min(1, weight * 2.5)
        paint.drawImage(patch, 0, 0)
        painted = true
      }
      paint.globalAlpha = 1
      if (!painted && mood.smile > 0) {
        // The picture's own mouth fades out under the drawn smile instead of popping.
        paint.save()
        clipMouthWipe(paint, rig.mouth)
        paint.globalAlpha = Math.min(1, mood.smile * 2.5)
        paint.drawImage(plates.wiped, 0, 0)
        paint.restore()
        paint.save()
        paint.globalAlpha = Math.min(1, mood.smile * 2.5)
        drawSmileLine(paint, rig.mouth, mood.smile, mouthStyle)
        paint.restore()
      }
    }
    // Brows and cheeks go in before the eyes, so the moving iris and the blink always win inside the opening.
    for (const kind of EXPRESSION_KINDS) {
      const patch = patches[kind]?.side
      const weight = mood[kind]
      if (!patch || weight <= 0) continue
      paint.globalAlpha = Math.min(1, weight * 2.5)
      paint.drawImage(patch, 0, 0)
    }
    paint.globalAlpha = 1
    // No image-space brow warp: pulling the stroke leaves a ghost of the old brow.
    const dx = lookX * rig.eyeReach.x
    const dy = -lookY * rig.eyeReach.y
    const drop = lidDrop(mood)
    for (const eye of eyes) {
      const region = paint.getImageData(eye.x0, eye.y0, eye.w, eye.h)
      placeEye(region, eye, dx, dy, drop)
      paint.putImageData(region, eye.x0, eye.y0)
    }
    if (blink > 0) {
      // The generated closed-eye picture, only inside the eyelids, so the
      // rest of the face and the current gaze stay put.
      const closedPlate = talking ? plates.wipedClosed : plates.restClosed
      paint.save()
      paint.beginPath()
      for (const stamp of closedStamps) {
        stamp.forEach((p, i) => (i ? paint.lineTo(p.x, p.y) : paint.moveTo(p.x, p.y)))
        paint.closePath()
      }
      paint.clip()
      paint.globalAlpha = blink
      paint.drawImage(closedPlate, 0, 0)
      paint.restore()
    }
    if (!(patches.shy?.side && mood.shy > 0)) drawBlush(paint, built.blush, mood.shy)
    renderer.upload(built.scratch)
  }

  function frame(now: number): void {
    const dt = (now - prev) / 1000
    prev = now
    renderer.resize()
    const mood = expression.step(dt)
    motion.setShy(mood.shy)
    if (frozen) {
      composite(0, 0, frozen.lookX, frozen.lookY, mood, 0)
      deform(built.mesh, built.rig.body, frozen, built.positions)
    } else {
      const open = mouthSource ? mouthSource() : mouthOpen
      // Only real audio speech drives head nods & hair sway; manual preview sliders move just the mouth.
      const { pose, blink } = motion.step(dt, mouthSource ? open : 0)
      const rawSpread = mouthShapeSource
        ? mouthShapeSource()
        : mouthSource
          ? fbm(pose.t * 2.2, 7) * 0.28 * clamp(open, 0, 1)
          : 0
      mouthSpread += (rawSpread - mouthSpread) * Math.min(1, Math.max(0.05, dt * 16))
      if (Math.abs(mouthSpread) < 0.001 && rawSpread === 0) mouthSpread = 0
      composite(open, mouthSpread, pose.lookX, pose.lookY, mood, blink)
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
  function onWindowOut(e: MouseEvent): void {
    if (e.relatedTarget) return
    const x = e.clientX
    const y = e.clientY
    if (x > 0 && y > 0 && x < window.innerWidth && y < window.innerHeight) return
    motion.pointerLeft()
  }
  if (options.followPointer !== false) {
    window.addEventListener('pointermove', onPointer)
    window.addEventListener('mouseout', onWindowOut)
  }
  raf = requestAnimationFrame(frame)

  return {
    setLookTarget: (x, y) => motion.setLookTarget(x, y),
    setMouthOpen: (value) => {
      mouthOpen = Math.min(1, Math.max(0, value))
    },
    setMouthSource: (source, shapeSource = null) => {
      mouthSource = source
      mouthShapeSource = shapeSource
    },
    resetTalk: () => motion.resetTalk(),
    blink: () => motion.blinkNow(),
    setAutoBlink: (enabled) => motion.setAutoBlink(enabled),
    setBlinkHold: (value) => motion.setBlinkHold(value),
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
      window.removeEventListener('mouseout', onWindowOut)
      renderer.destroy()
    },
  }
}
