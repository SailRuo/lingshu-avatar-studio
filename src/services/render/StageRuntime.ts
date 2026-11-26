import 'pixi.js/unsafe-eval'
import {
  Application,
  Container,
  Filter,
  GlProgram,
  Mesh,
  PlaneGeometry,
  Sprite,
  Texture,
} from 'pixi.js'
import type {
  CharacterManifest,
  LayerDef,
  MouthStateDef,
  MouthStateId,
  MouthStateSet,
} from '../../types/character'
import type { MeshDef, RigDocument } from '../../types/rig'
import type { MouthShape } from '../audio/viseme'
import { MouthStateMachine } from '../audio/mouthStates'
import { loadHtmlImage } from '../imaging/blob'
import { createClosedEyeTexture, createMouthVariantTextures } from './faceVariants'
import { LayerVisibility } from './layerVisibility'
import { deformMouthPositions, mouthMaxOpening, mouthOpeningWindow, type MouthControl, type MouthWeights } from './mouthDeform'

/** Shared vertex stage for sprite filters (eye gaze). */
const FILTER_VERTEX = `
in vec2 aPosition;
out vec2 vTextureCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;

vec4 filterVertexPosition(void) {
  vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
  return vec4(position, 0.0, 1.0);
}

vec2 filterTextureCoord(void) {
  return aPosition * (uOutputFrame.zw * uInputSize.zw);
}

void main(void) {
  gl_Position = filterVertexPosition();
  vTextureCoord = filterTextureCoord();
}
`

const EYE_GAZE_FRAGMENT = `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform float uGazeX;
uniform float uGazeY;

void main(void) {
  vec2 uv = vTextureCoord;
  // Only the iris/pupil region moves. The mask fades out before the sclera
  // and the lash line, so the eye outline stays anchored to the socket.
  vec2 d = (uv - vec2(0.5, 0.52)) / vec2(0.34, 0.32);
  float inside = 1.0 - smoothstep(0.55, 1.0, length(d));
  vec2 shifted = uv - vec2(uGazeX, uGazeY) * inside;
  finalColor = texture(uTexture, shifted);
}
`

/**
 * iOS-wallpaper-style depth parallax: uv' = uv − tilt × depth(uv) × strength.
 * Synthetic depth peaks on the mid-face (nose plane), falls to zero at the
 * neck so the collar stays planted. No rigid rotate, no x-slide, no
 * perspective-divide squeeze (that was tearing the chin).
 */
const HEAD_PARALLAX_FRAGMENT = `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform float uTurn;
uniform float uPitch;
uniform float uYaw;
uniform float uCenterX;
uniform float uFaceY;
uniform float uNeckY;

void main(void) {
  vec2 uv = vTextureCoord;
  float turn = clamp(uTurn, -1.0, 1.0);
  float pitch = clamp(uPitch, -1.0, 1.0);

  // The head drawing stays put. Dragging these texels sideways or down
  // smeared the face and opened a gap at the neck.
  vec2 posed = uv;

  // No zoom. Scaling the head moves the chin off the body and rips the neck.
  // Depth is exactly zero from the upper lip downward, so chin and neck
  // sample the original texel and stay locked to the collar.
  float aboveMouth = 1.0 - smoothstep(uFaceY + 0.01, uFaceY + 0.09, posed.y);
  float belowHair = smoothstep(uFaceY - 0.20, uFaceY - 0.05, posed.y);
  float dx = (posed.x - uCenterX) / 0.24;
  float dy = (posed.y - uFaceY) / 0.12;
  float face = exp(-0.5 * (dx * dx + dy * dy));
  float depth = aboveMouth * belowHair * face;
  // Hard pin: anything near the neck cut is untouched.
  depth *= 1.0 - smoothstep(uNeckY - 0.22, uNeckY - 0.12, posed.y);

  vec2 sampleUv = posed - vec2(turn, pitch) * depth * vec2(0.018, 0.008);

  if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
    finalColor = vec4(0.0);
  } else {
    finalColor = texture(uTexture, sampleUv);
  }
}
`

export interface StageOptions {
  host: HTMLElement
  manifest: CharacterManifest
  rig: RigDocument
  layers: Record<string, Blob>
}

export interface StageHandle {
  setParams(partial: Record<string, number>): void
  setMouthOpen(value: number): void
  /** Drive the mouth from an analysed mouth shape instead of a raw level. */
  setMouthShape(shape: MouthShape): void
  /** Jump straight to a pre-rendered mouth state, for the state picker. */
  setMouthState(id: MouthStateId): void
  /** Show or hide a single layer. */
  setLayerVisible(layerId: string, visible: boolean): void
  /** Show only this layer; pass null to go back to the per-layer switches. */
  setSoloLayer(layerId: string | null): void
  setExpression(id: string): void
  playMotion(id: string): void
  blink(): void
  stopSpeaking(): void
  resize(): void
  destroy(): void
  on(event: 'fps' | 'error' | 'degraded', cb: (payload: unknown) => void): () => void
}

interface LayerNode {
  def: LayerDef
  sprite: Sprite | null
  mesh: Mesh | null
  basePositions: Float32Array | null
  meshDef: MeshDef | null
  baseX: number
  baseY: number
  isEye: boolean
  isMouth: boolean
  isHair: boolean
}

/** A mouth layer that is deformed by the continuous mouth field. */
interface MouthMeshNode {
  node: LayerNode
  mesh: Mesh
  /** The resting positions of the grid vertices, in the layer's own space. */
  base: Float32Array
  weights: MouthWeights
  control: MouthControl
}

interface MouthOverlays {
  half: Sprite
  open: Sprite
  smile: Sprite
  round: Sprite
  teeth: Sprite
  /** Baked closed-mouth sprite faded out while a speaking plate is visible. */
  resting?: Sprite
  baseX: number
  baseY: number
}

/** Crossfades between complete mouth+chin pictures. */
interface MouthPatchLayer {
  setState(id: MouthStateId): void
  setOpen(value: number): void
  setParallax(dx: number, dy: number): void
  update(dt: number): void
  current(): MouthStateId
}

function createMouthPatchLayer(options: {
  set: MouthStateSet
  textures: Map<MouthStateId, Texture>
  parent: Container
  register: (sprite: Sprite) => void
  z: number
}): MouthPatchLayer | null {
  const first = Object.values(options.set.states).find(
    (def): def is MouthStateDef => Boolean(def),
  )
  if (!first) return null
  const box = first.box
  const sprites = new Map<MouthStateId, Sprite>()
  for (const [id, texture] of options.textures) {
    const sprite = new Sprite(texture)
    sprite.anchor.set(0, 0)
    sprite.position.set(box.x, box.y)
    sprite.width = box.w
    sprite.height = box.h
    sprite.zIndex = options.z
    sprite.alpha = 0
    options.parent.addChild(sprite)
    options.register(sprite)
    sprites.set(id, sprite)
  }
  const fallback = (id: MouthStateId): MouthStateId => {
    const order: MouthStateId[] =
      id === 'teeth' || id === 'wide'
        ? [id, 'teeth', 'wide', 'open', 'half', options.set.rest]
        : id === 'round' || id === 'purse'
          ? [id, 'round', 'open', 'half', options.set.rest]
          : id === 'half'
            ? ['half', 'open', options.set.rest]
            : [id, 'open', 'half', options.set.rest]
    for (const candidate of order) {
      if (sprites.has(candidate)) return candidate
    }
    const firstKey = sprites.keys().next().value
    return (firstKey ?? options.set.rest) as MouthStateId
  }
  // Closed lips already live on the head texture. Plates ease in and back
  // out so a syllable doesn't pop on or slam shut.
  const restId = options.set.rest
  let current: MouthStateId | null = null
  let incoming: MouthStateId | null = null
  let fade = 0
  let fromAlpha = 1
  let closing = false
  const crossfadeMs = Math.max(40, options.set.crossfadeMs || 110)

  const hideAll = () => {
    for (const sprite of sprites.values()) {
      sprite.alpha = 0
      sprite.zIndex = options.z
    }
  }

  const setState = (id: MouthStateId) => {
    const resolved = fallback(id)
    const next: MouthStateId | null = resolved === restId ? null : resolved
    if (next !== null && next === incoming && !closing) return
    if (next !== null && next === current && incoming === null && !closing) return
    if (next === null && current === null && incoming === null && !closing) return
    // Finish a half-done swap so the fade always runs between two plates.
    if (incoming) {
      const previous = current ? sprites.get(current) : null
      const half = sprites.get(incoming)
      if (previous && previous !== half) {
        previous.alpha = 0
        previous.zIndex = options.z
      }
      if (half) current = incoming
      incoming = null
      closing = false
    }
    if (next === null) {
      const from = current ? sprites.get(current) : null
      if (!from || from.alpha <= 0.01) {
        hideAll()
        current = null
        closing = false
        fade = 0
        return
      }
      fromAlpha = from.alpha
      closing = true
      fade = 0
      return
    }
    closing = false
    const from = current ? sprites.get(current) : null
    fromAlpha = from ? from.alpha : 0
    incoming = next
    fade = 0
    const to = sprites.get(next)
    if (from) from.zIndex = options.z
    if (to && to !== from) {
      to.zIndex = options.z + 0.1
      to.alpha = 0
    }
  }

  const update = (dt: number) => {
    const step = (dt * 1000) / crossfadeMs
    if (closing) {
      const from = current ? sprites.get(current) : null
      if (!from) {
        closing = false
        return
      }
      fade = Math.min(1, fade + step)
      from.alpha = fromAlpha * (1 - fade)
      if (fade >= 1) {
        from.alpha = 0
        from.zIndex = options.z
        current = null
        closing = false
        fade = 0
      }
      return
    }
    if (!incoming) return
    fade = Math.min(1, fade + step)
    const from = current ? sprites.get(current) : null
    const to = sprites.get(incoming)
    if (from && from !== to) from.alpha = fromAlpha * (1 - fade)
    if (to) to.alpha = fade
    if (fade >= 1) {
      if (from && from !== to) {
        from.alpha = 0
        from.zIndex = options.z
      }
      if (to) to.alpha = 1
      current = incoming
      incoming = null
      fade = 0
    }
  }

  return {
    setState,
    setOpen(value) {
      // Speech levels stay on the small part. Only a near-max opening is a gasp.
      setState(value < 0.12 ? restId : value < 0.78 ? 'half' : 'open')
    },
    setParallax(_dx: number, _dy: number) {
      // Plates live inside the head filter; UV parallax moves them with the face.
    },
    update,
    current: () => current ?? restId,
  }
}

type GestureType = 'nod' | 'shake' | 'tilt'

function smooth(current: number, target: number, tauMs: number, dt: number): number {
  if (tauMs <= 0) return target
  return current + (target - current) * (1 - Math.exp(-(dt * 1000) / tauMs))
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function smoothstep(value: number): number {
  const t = clamp(value, 0, 1)
  return t * t * (3 - 2 * t)
}

function blinkCurve(progress: number): number {
  if (progress <= 0 || progress >= 1) return 0
  if (progress < 0.08) return smoothstep(progress / 0.08)
  if (progress < 0.6) return 1
  return 1 - smoothstep((progress - 0.6) / 0.4)
}

/** Moves a point from character space into the space of a layer. */
function shiftPoint(point: { x: number; y: number }, offset: { x: number; y: number }) {
  return { x: point.x - offset.x, y: point.y - offset.y }
}

export async function createStageRuntime(options: StageOptions): Promise<StageHandle> {
  const { host, manifest, rig, layers } = options
  // A hot-reloaded component can mount again before the previous Pixi app was
  // torn down. Left alone, both canvases keep ticking and blink independently,
  // which looks like a second head sitting behind the first one.
  const stagedHost = host as HTMLElement & { __avatarStage?: StageHandle }
  stagedHost.__avatarStage?.destroy()
  stagedHost.__avatarStage = undefined
  host.querySelectorAll('canvas').forEach((canvas) => canvas.remove())
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const emit = (event: string, payload: unknown) => {
    for (const cb of listeners.get(event) ?? []) cb(payload)
  }

  let app: Application
  try {
    app = new Application()
    await app.init({
      preference: 'webgl',
      antialias: true,
      autoDensity: true,
      backgroundAlpha: 0,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      resizeTo: host,
    })
  } catch (webglError) {
    console.warn('[avatar] WebGL init failed, retrying default renderer', webglError)
    app = new Application()
    await app.init({
      antialias: true,
      autoDensity: true,
      backgroundAlpha: 0,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      resizeTo: host,
    })
  }
  app.ticker.maxFPS = 60
  const canvas = app.canvas as HTMLCanvasElement
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  canvas.style.display = 'block'
  host.appendChild(canvas)

  const urls: string[] = []
  const textures: Texture[] = []
  let maskTexture: Texture | null = null
  const maskTextureFor = (): Texture => {
    if (maskTexture) return maskTexture
    const canvas = document.createElement('canvas')
    canvas.width = 4
    canvas.height = 4
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, 4, 4)
    }
    maskTexture = Texture.from(canvas)
    textures.push(maskTexture)
    return maskTexture
  }
  const images = new Map<string, HTMLImageElement>()
  const root = new Container()
  const bodyGroup = new Container()
  const headGroup = new Container()
  /** Filtered visual plate (head/eyes/hair). Mouth patches stay outside the filter. */
  const headVisual = new Container()
  app.stage.addChild(root)

  const bodyNode = rig.nodes.find((node) => node.id === 'body')
  const headNode = rig.nodes.find((node) => node.id === 'head')
  const bodyPivot = bodyNode?.pivot ?? { x: manifest.canvas.width / 2, y: manifest.canvas.height * 0.94 }
  const headPivot = headNode?.pivot ?? { x: manifest.canvas.width / 2, y: manifest.canvas.height * 0.55 }
  const headUnderBody = headNode?.parent === 'body'

  bodyGroup.pivot.set(bodyPivot.x, bodyPivot.y)
  bodyGroup.position.set(bodyPivot.x, bodyPivot.y)
  bodyGroup.sortableChildren = true
  root.addChild(bodyGroup)
  headGroup.pivot.set(headPivot.x, headPivot.y)
  headGroup.position.set(headPivot.x, headPivot.y)
  headGroup.zIndex = 1000
  headGroup.sortableChildren = true
  headVisual.sortableChildren = true
  headGroup.addChild(headVisual)
  if (headUnderBody) {
    bodyGroup.addChild(headGroup)
  } else {
    root.addChild(headGroup)
  }

  const layerNodes: LayerNode[] = []
  const bodyLayers: LayerNode[] = []
  const headLayers: LayerNode[] = []
  /**
   * Every layer id maps to the renderables and the animation overlays that
   * belong to it, so a visibility switch hides the whole piece. The hair is a
   * mesh rather than a sprite, so it has to be registered just as carefully.
   */
  const visibility = new LayerVisibility()
  const layerVisibility = new Map<string, boolean>()
  let soloLayer: string | null = null
  const eyeOverlays: Array<{ sprite: Sprite; base: Sprite }> = []
  let mouthOverlays: MouthOverlays | null = null
  // The continuous rig has no pre-drawn mouth variants, but the smile still
  // needs one: lifting the mesh corners alone leaves the baked straight lip
  // line visible through the aperture. A single smile overlay crossfades over
  // the mesh while the mouth is closed.
  const mouthMeshes: MouthMeshNode[] = []
  let mouthCavityNode: LayerNode | null = null
  const gazeFilters: Filter[] = []

  // Pre-rendered mouth pictures, when the character has them. They replace the
  // mouth mesh entirely: each state is a complete drawing, so there is nothing
  // to deform.
  const mouthStateSet = manifest.mouthStates
  const mouthStateTextures = new Map<MouthStateId, Texture>()
  if (mouthStateSet) {
    for (const [id, def] of Object.entries(mouthStateSet.states) as Array<
      [MouthStateId, MouthStateDef]
    >) {
      const blob = layers[def.layer]
      if (!blob) continue
      try {
        const url = URL.createObjectURL(blob)
        urls.push(url)
        const image = await loadHtmlImage(url)
        const texture = Texture.from(image)
        textures.push(texture)
        mouthStateTextures.set(id, texture)
      } catch (err) {
        console.warn('[avatar] mouth state texture failed', id, err)
      }
    }
  }
  const useMouthStates = Boolean(mouthStateSet && mouthStateTextures.size >= 3)
  // Prefer painted / baked mouth textures over continuous mesh deformation.
  // Mesh-warping a closed mouth tears a black hole into the lips.
  const preferTextureMouth = true

  // The continuous mouth rig needs the deformation field that was stored in
  // the character pack. Without it — an older pack, a broken import — the
  // stage falls back to the five pre-drawn mouth textures.
  const mouthField = rig.mouth
  // The cavity texture is painted for the fully open mouth. Scaling it to the
  // current opening is what keeps the teeth under the upper lip; without the
  // scale the lips only uncover the dark middle of the cavity until the jaw is
  // almost fully down, which reads as a mouth that never opens.
  const cavityMaxOpening = mouthField ? mouthMaxOpening(mouthField.control) : null
  const mouthWeights: MouthWeights | null = mouthField
    ? {
        upper: Float32Array.from(mouthField.upper),
        lower: Float32Array.from(mouthField.lower),
        corner: Float32Array.from(mouthField.corner),
        side: Float32Array.from(mouthField.side),
      }
    : null
  const mouthFieldMatches = (def: LayerDef): boolean => {
    if (!mouthField) return false
    return (
      Math.abs(def.offset.x - mouthField.rect.x) < 0.5 &&
      Math.abs(def.offset.y - mouthField.rect.y) < 0.5 &&
      Math.abs(def.size.w - mouthField.rect.w) < 0.5 &&
      Math.abs(def.size.h - mouthField.rect.h) < 0.5
    )
  }

  for (const def of Object.values(manifest.layers)) {
    if (!def) continue
    if (useMouthStates && (def.id === 'mouth' || def.id === 'mouthCavity')) continue
    // Texture mouths replace the cavity+lip mesh pair; keep the resting mouth
    // sprite and paint openings on top instead of stretching the closed lips.
    if (preferTextureMouth && def.id === 'mouthCavity') continue
    const blob = layers[def.id]
    if (!blob) {
      emit('degraded', { layer: def.id, reason: 'missing-blob' })
      continue
    }
    const url = URL.createObjectURL(blob)
    urls.push(url)
    let image: HTMLImageElement
    let texture: Texture
    try {
      image = await loadHtmlImage(url)
      images.set(def.id, image)
      texture = Texture.from(image)
      textures.push(texture)
    } catch (err) {
      console.warn('[avatar] layer texture failed', def.id, err)
      emit('degraded', { layer: def.id, reason: 'texture-load-failed' })
      continue
    }

    const isEye = def.id === 'eyeL' || def.id === 'eyeR'
    const isMouth = def.id === 'mouth'
    const isMouthCavity = def.id === 'mouthCavity'
    const isHair = def.id === 'hairFront' || def.id === 'hairBack'
    const meshDef = isHair ? rig.meshes?.[def.id] : undefined
    // Back hair is stored under the body node, but it belongs to the head:
    // keeping it static leaves a fixed copy behind the moving head, and the
    // head layer is cut at the neckline, so the lower hair would disappear.
    const parentToHead = def.parent !== 'body' || def.id === 'hairBack'

    // The mouth and the cavity behind it are deformed by the continuous mouth
    // field. Both use the same grid and the same weights, so the edge of the
    // cavity always follows the lips.
    // Only the lips deform. The cavity is a fixed picture that the parting
    // lips reveal: stretching it with the same field smears its contents into
    // streaks, which is exactly what an open mouth must not look like.
    if (
      isMouth &&
      !preferTextureMouth &&
      mouthField &&
      mouthWeights &&
      mouthFieldMatches(def)
    ) {
      try {
        const geometry = new PlaneGeometry({
          width: def.size.w,
          height: def.size.h,
          verticesX: Math.max(2, mouthField.cols),
          verticesY: Math.max(2, mouthField.rows),
        })
        const mesh = new Mesh({ geometry, texture })
        mesh.position.set(def.offset.x, def.offset.y)
        mesh.alpha = def.opacity
        mesh.zIndex = def.z
        const node: LayerNode = {
          def,
          sprite: null,
          mesh,
          basePositions: new Float32Array(geometry.positions),
          meshDef: null,
          baseX: def.offset.x,
          baseY: def.offset.y,
          isEye: false,
          isMouth,
          isHair: false,
        }
        layerNodes.push(node)
        // A mesh that is not registered with its layer can never be hidden.
        visibility.register(def.id, mesh)
        // The control points live in character space; the mesh works in its
        // own space, so they are moved along with the layer.
        const control: MouthControl = {
          upper: shiftPoint(mouthField.control.upper, def.offset),
          lower: shiftPoint(mouthField.control.lower, def.offset),
          cornerL: shiftPoint(mouthField.control.cornerL, def.offset),
          cornerR: shiftPoint(mouthField.control.cornerR, def.offset),
          innerUpper: shiftPoint(mouthField.control.innerUpper, def.offset),
          innerLower: shiftPoint(mouthField.control.innerLower, def.offset),
        }
        mouthMeshes.push({
          node,
          mesh,
          base: node.basePositions!,
          weights: mouthWeights,
          control,
        })
        if (parentToHead) {
          headLayers.push(node)
          headVisual.addChild(mesh)
        } else {
          bodyLayers.push(node)
          bodyGroup.addChild(mesh)
        }
        continue
      } catch (err) {
        console.warn('[avatar] mouth mesh failed, falling back to sprites', def.id, err)
      }
    }

    if (isHair && meshDef) {
      try {
        const geometry = new PlaneGeometry({
          width: def.size.w,
          height: def.size.h,
          verticesX: Math.max(2, meshDef.cols),
          verticesY: Math.max(2, meshDef.rows),
        })
        const mesh = new Mesh({ geometry, texture })
        mesh.position.set(def.offset.x, def.offset.y)
        mesh.alpha = def.opacity
        mesh.zIndex = def.z
        const node: LayerNode = {
          def,
          sprite: null,
          mesh,
          basePositions: new Float32Array(geometry.positions),
          meshDef,
          baseX: def.offset.x,
          baseY: def.offset.y,
          isEye: false,
          isMouth: false,
          isHair: true,
        }
        layerNodes.push(node)
        // The hair is a mesh, not a sprite. It still has to be registered with
        // its layer, or the visibility and solo switches never reach it and
        // the hair keeps rendering on top of every other layer.
        visibility.register(def.id, mesh)
        if (parentToHead) {
          headLayers.push(node)
          headVisual.addChild(mesh)
        } else {
          bodyLayers.push(node)
          bodyGroup.addChild(mesh)
        }
        continue
      } catch (err) {
        console.warn('[avatar] hair mesh failed, falling back to sprite', def.id, err)
      }
    }

    const sprite = new Sprite(texture)
    sprite.zIndex = def.z
    sprite.alpha = def.opacity

    let baseX: number
    let baseY: number
    if (isEye || isMouth) {
      const anchorX = clamp((def.pivot.x - def.offset.x) / Math.max(1, def.size.w), 0, 1)
      const anchorY = clamp((def.pivot.y - def.offset.y) / Math.max(1, def.size.h), 0, 1)
      sprite.anchor.set(anchorX, anchorY)
      baseX = def.pivot.x
      baseY = def.pivot.y
    } else {
      sprite.anchor.set(0.5, 0.5)
      baseX = def.offset.x + def.size.w / 2
      baseY = def.offset.y + def.size.h / 2
    }
    sprite.position.set(baseX, baseY)
    if (isEye) {
      try {
        const gazeFilter = new Filter({
          glProgram: new GlProgram({ vertex: FILTER_VERTEX, fragment: EYE_GAZE_FRAGMENT }),
          resources: {
            gazeUniforms: {
              uGazeX: { value: 0, type: 'f32' },
              uGazeY: { value: 0, type: 'f32' },
            },
          },
        })
        sprite.filters = [gazeFilter]
        gazeFilters.push(gazeFilter)
      } catch (err) {
        console.warn('[avatar] eye gaze filter failed', def.id, err)
      }
    }
    const node: LayerNode = {
      def,
      sprite,
      mesh: null,
      basePositions: null,
      meshDef: null,
      baseX,
      baseY,
      isEye,
      isMouth,
      isHair: false,
    }
    layerNodes.push(node)
    if (isMouthCavity) mouthCavityNode = node
    visibility.register(def.id, sprite)
    if (parentToHead) {
      headLayers.push(node)
      headVisual.addChild(sprite)
    } else {
      bodyLayers.push(node)
      bodyGroup.addChild(sprite)
    }
  }

  // Speaking plates ride inside headVisual so the same depth filter warps them
  // with the face. Rest stays hidden — closed lips are already on the head.
  let mouthPatch: MouthPatchLayer | null = null
  if (useMouthStates && mouthStateSet) {
    mouthPatch = createMouthPatchLayer({
      set: mouthStateSet,
      textures: mouthStateTextures,
      parent: headVisual,
      register: (sprite) => visibility.register('mouth', sprite),
      z: (manifest.layers.mouth?.z ?? 29) + 2,
    })
  }

  // The head layer is baked from the full foreground, so it also carries the
  // neck and shoulders. Cut it at the estimated neckline; otherwise that copy
  // travels with the head and leaves a ghost over the static body.
  const headLayerNode = layerNodes.find((node) => node.def.id === 'head')
  let closedHead: Sprite | null = null
  const closedBlob = layers.headClosed
  if (closedBlob && headLayerNode?.sprite) {
    try {
      const url = URL.createObjectURL(closedBlob)
      urls.push(url)
      const image = await loadHtmlImage(url)
      const texture = Texture.from(image)
      textures.push(texture)
      const cover = new Sprite(texture)
      const headSprite = headLayerNode.sprite
      cover.anchor.copyFrom(headSprite.anchor)
      cover.position.copyFrom(headSprite.position)
      // Same displayed size as the open head. A cover at the texture's own
      // size sits a fraction off, and the whole head appears to jump.
      cover.width = headSprite.width
      cover.height = headSprite.height
      cover.zIndex = headSprite.zIndex + 0.05
      cover.alpha = 0
      headVisual.addChild(cover)
      closedHead = cover
    } catch (err) {
      console.warn('[avatar] closed head failed', err)
    }
  }
  // Expression covers are the same head with only the eyes, brows, and mouth
  // replaced. They sit above the baked head and under the hair and the mouth
  // plates. The closed-eye head stays above them so a blink can still cover
  // the expression.
  const expressionHeads = new Map<string, Sprite>()
  let activeExpression: string | null = null
  if (headLayerNode?.sprite) {
    const expressionSources: Array<[string, Blob | undefined]> = [
      ['smile', layers.headSmile],
      ['angry', layers.headAngry],
      ['sad', layers.headSad],
      ['surprised', layers.headSurprised],
    ]
    for (const [id, blob] of expressionSources) {
      if (!blob) continue
      try {
        const url = URL.createObjectURL(blob)
        urls.push(url)
        const image = await loadHtmlImage(url)
        const texture = Texture.from(image)
        textures.push(texture)
        const cover = new Sprite(texture)
        cover.anchor.copyFrom(headLayerNode.sprite.anchor)
        cover.position.copyFrom(headLayerNode.sprite.position)
        cover.zIndex = 30
        cover.alpha = 0
        headVisual.addChild(cover)
        expressionHeads.set(id, cover)
      } catch (err) {
        console.warn('[avatar] expression head failed', id, err)
      }
    }
  }
  if (closedHead) closedHead.zIndex = 30.2
  const eyeYs = [manifest.layers.eyeL?.pivot.y, manifest.layers.eyeR?.pivot.y].filter(
    (y): y is number => typeof y === 'number',
  )
  const eyeLineY = eyeYs.length ? eyeYs.reduce((sum, y) => sum + y, 0) / eyeYs.length : null
  const headPivotY = headNode?.pivot.y
  const mouthPivotY = manifest.layers.mouth?.pivot.y
  // Eye line to mouth is roughly 0.30 of the face height; the mouth-based
  // estimate is much more stable than eye-to-pivot because the pivot itself is
  // defined relative to the chin. Over-estimate slightly so the cuts stay
  // below the chin.
  const faceHeight =
    eyeLineY != null && mouthPivotY != null && mouthPivotY > eyeLineY
      ? (mouthPivotY - eyeLineY) / 0.3
      : eyeLineY != null && headPivotY != null && eyeLineY < headPivotY
        ? (headPivotY - eyeLineY) / 0.72
        : null
  if (faceHeight != null && headPivotY != null) {
    // The head layer is baked from the full foreground and usually carries a
    // slice of neck. That slice must not travel with the head: the body layer
    // already owns the neck, and moving both copies is what tore the neckline
    // apart. Cut the head just below the chin so the neck stays on the body.
    // If the body layer starts lower than the chin (an asset whose split left
    // no neck behind the jaw), keep enough neck to overlap it instead of
    // cutting a hole.
    // The hair is painted back on top of the fade: a plain horizontal cut also
    // slices through the hair, which is what produced the rectangular edge.
    const chinY = headPivotY - 0.14 * faceHeight
    const chinCutY = chinY + faceHeight * 0.04
    const bodyTopY = manifest.layers.body?.offset.y
    const headBottomY = bodyTopY != null && bodyTopY > chinCutY ? bodyTopY : chinCutY
    if (headLayerNode?.sprite) {
      const headDef = headLayerNode.def
      const top = headDef.offset.y
      const bottom = top + headDef.size.h
      const cutY = Math.min(bottom, Math.max(top + 8, headBottomY))
      if (cutY < bottom - 1) {
        const maskCanvas = document.createElement('canvas')
        maskCanvas.width = Math.max(1, Math.round(headDef.size.w))
        maskCanvas.height = Math.max(1, Math.round(headDef.size.h))
        const maskCtx = maskCanvas.getContext('2d')
        if (maskCtx) {
          const chinStop = clamp((chinY - headDef.offset.y) / maskCanvas.height, 0, 0.999)
          const cutStop = clamp((cutY - headDef.offset.y) / maskCanvas.height, chinStop + 0.001, 1)
          const gradient = maskCtx.createLinearGradient(0, 0, 0, maskCanvas.height)
          gradient.addColorStop(0, 'rgba(255,255,255,1)')
          gradient.addColorStop(chinStop, 'rgba(255,255,255,1)')
          gradient.addColorStop(cutStop, 'rgba(255,255,255,0)')
          if (cutStop < 1) gradient.addColorStop(1, 'rgba(255,255,255,0)')
          maskCtx.fillStyle = gradient
          maskCtx.fillRect(0, 0, maskCanvas.width, maskCanvas.height)
          for (const hairId of ['hairBack', 'hairFront'] as const) {
            const hairDef = manifest.layers[hairId]
            const hairImage = images.get(hairId)
            if (!hairDef || !hairImage) continue
            maskCtx.drawImage(
              hairImage,
              hairDef.offset.x - headDef.offset.x,
              hairDef.offset.y - headDef.offset.y,
              hairDef.size.w,
              hairDef.size.h,
            )
          }
        }
        const headMaskTexture = Texture.from(maskCanvas)
        textures.push(headMaskTexture)
        const mask = new Sprite(headMaskTexture)
        mask.position.set(headDef.offset.x, top)
        mask.width = headDef.size.w
        mask.height = headDef.size.h
        headVisual.addChild(mask)
        headLayerNode.sprite.setMask({ mask, channel: 'alpha' })
        const maskCover = (sprite: Sprite) => {
          const coverMask = new Sprite(headMaskTexture)
          coverMask.position.copyFrom(mask.position)
          coverMask.width = mask.width
          coverMask.height = mask.height
          headVisual.addChild(coverMask)
          sprite.setMask({ mask: coverMask, channel: 'alpha' })
        }
        if (closedHead) maskCover(closedHead)
        for (const cover of expressionHeads.values()) maskCover(cover)
      }
    }
    // The body bbox is expanded upward into the jaw. Keep only the part below
    // the chin so a static copy of the jaw cannot stay behind the head.
    const bodyLayerNode = layerNodes.find((node) => node.def.id === 'body')
    if (bodyLayerNode?.sprite) {
      const top = bodyLayerNode.def.offset.y
      const bottom = top + bodyLayerNode.def.size.h
      const cutY = Math.min(bottom, Math.max(top, headPivotY - 0.16 * faceHeight))
      if (cutY > top + 1) {
        const mask = new Sprite(maskTextureFor())
        mask.position.set(bodyLayerNode.def.offset.x, cutY)
        mask.width = bodyLayerNode.def.size.w
        mask.height = bottom - cutY
        bodyGroup.addChild(mask)
        bodyLayerNode.sprite.setMask({ mask, channel: 'alpha' })
      }
    }
  }

  const headDef = manifest.layers.head
  const headImage = images.get('head')
  if (headDef && headImage) {
    for (const eyeId of ['eyeL', 'eyeR'] as const) {
      const eyeDef = manifest.layers[eyeId]
      const eyeImage = images.get(eyeId)
      const baseNode = layerNodes.find((node) => node.def.id === eyeId)
      if (!eyeDef || !eyeImage || !baseNode?.sprite) continue
      try {
        const variant = createClosedEyeTexture(eyeImage, headImage, eyeDef, headDef)
        if (!variant) continue
        const overlay = new Sprite(variant.texture)
        const baseAnchor = baseNode.sprite.anchor
        const totalW = eyeDef.size.w + variant.pad * 2
        const totalH = eyeDef.size.h + variant.pad * 2
        overlay.anchor.set(
          (variant.pad + baseAnchor.x * eyeDef.size.w) / totalW,
          (variant.pad + baseAnchor.y * eyeDef.size.h) / totalH,
        )
        overlay.position.set(baseNode.baseX, baseNode.baseY)
        overlay.zIndex = eyeDef.z + 0.2
        overlay.alpha = 0
        headVisual.addChild(overlay)
        textures.push(variant.texture)
        eyeOverlays.push({ sprite: overlay, base: baseNode.sprite })
        visibility.registerOverlay(eyeId, overlay)
      } catch (err) {
        console.warn('[avatar] closed eye texture failed', eyeId, err)
      }
    }
  }

  const mouthDef = manifest.layers.mouth
  const mouthImage = images.get('mouth')
  const mouthBaseNode = layerNodes.find((node) => node.def.id === 'mouth')
  // Texture speaking: cross-fade painted mouth plates over the resting lips.
  // Do this whenever we are not already driving a baked mouthStates pack.
  if (!useMouthStates && mouthDef && mouthImage && mouthBaseNode) {
    try {
      const variants = createMouthVariantTextures(mouthImage, mouthDef)
      if (variants) {
        const baseSprite = mouthBaseNode.sprite
        const anchorX = baseSprite
          ? baseSprite.anchor.x
          : clamp((mouthDef.pivot.x - mouthDef.offset.x) / Math.max(1, mouthDef.size.w), 0, 1)
        const anchorY = baseSprite
          ? baseSprite.anchor.y
          : clamp((mouthDef.pivot.y - mouthDef.offset.y) / Math.max(1, mouthDef.size.h), 0, 1)
        const baseX = baseSprite ? mouthBaseNode.baseX : mouthDef.pivot.x
        const baseY = baseSprite ? mouthBaseNode.baseY : mouthDef.pivot.y
        const makeOverlay = (texture: Texture, z: number) => {
          const sprite = new Sprite(texture)
          sprite.anchor.set(anchorX, anchorY)
          sprite.position.set(baseX, baseY)
          sprite.zIndex = mouthDef.z + z
          sprite.alpha = 0
          headGroup.addChild(sprite)
          textures.push(texture)
          return sprite
        }
        // Painted fallback plates also stay outside the depth filter.
        const overlays: MouthOverlays = {
          half: makeOverlay(variants.half.texture, 0.15),
          open: makeOverlay(variants.open.texture, 0.25),
          round: makeOverlay(variants.round.texture, 0.3),
          teeth: makeOverlay(variants.teeth.texture, 0.32),
          smile: makeOverlay(variants.smile.texture, 0.35),
          resting: baseSprite ?? undefined,
          baseX,
          baseY,
        }
        mouthOverlays = overlays
        for (const key of ['half', 'open', 'round', 'teeth', 'smile'] as const) {
          visibility.registerOverlay('mouth', overlays[key])
        }
      }
    } catch (err) {
      console.warn('[avatar] mouth variants failed', err)
    }
  }

  // A renderable that was never registered with its layer keeps rendering no
  // matter what the visibility switches say. Catch that here instead of
  // letting it show up as a layer that cannot be switched off.
  const unregistered = visibility.findUnregistered([
    ...layerNodes.flatMap((node) =>
      [node.sprite, node.mesh].filter((target): target is Sprite | Mesh => Boolean(target)),
    ),
    ...eyeOverlays.map((entry) => entry.sprite),
    ...(mouthOverlays
      ? [mouthOverlays.half, mouthOverlays.open, mouthOverlays.round, mouthOverlays.teeth, mouthOverlays.smile]
      : []),
  ])
  if (unregistered.length) {
    console.warn(
      `[avatar] ${unregistered.length} renderable(s) are not registered with a layer and cannot be hidden`,
    )
  }

  bodyLayers.sort((a, b) => a.def.z - b.def.z)
  headLayers.sort((a, b) => a.def.z - b.def.z)
  headGroup.visible = headLayers.length > 0
  bodyGroup.visible = bodyLayers.length > 0 || headUnderBody

  let headParallaxFilter: Filter | null = null
  const headLayerDef = manifest.layers.head
  if (headUnderBody && headLayerDef) {
    const bounds = headVisual.getLocalBounds()
    const centerX = (headPivot.x - bounds.x) / Math.max(1, bounds.width)
    const faceY =
      faceHeight != null && headPivotY != null
        ? clamp((headPivotY - 0.55 * faceHeight - bounds.y) / Math.max(1, bounds.height), 0.2, 0.7)
        : 0.42
    const chinCutY =
      faceHeight != null && headPivotY != null
        ? headPivotY - 0.1 * faceHeight
        : bounds.y + bounds.height * 0.85
    const neckY = clamp((chinCutY - bounds.y) / Math.max(1, bounds.height), 0.55, 0.95)
    headParallaxFilter = new Filter({
      glProgram: new GlProgram({ vertex: FILTER_VERTEX, fragment: HEAD_PARALLAX_FRAGMENT }),
      resources: {
        headParallaxUniforms: {
          uTurn: { value: 0, type: 'f32' },
          uPitch: { value: 0, type: 'f32' },
          uYaw: { value: 0, type: 'f32' },
          uCenterX: { value: centerX, type: 'f32' },
          uFaceY: { value: faceY, type: 'f32' },
          uNeckY: { value: neckY, type: 'f32' },
        },
      },
    })
    headVisual.filters = [headParallaxFilter]
  }

  const baseHeadX = headGroup.position.x
  const baseHeadY = headGroup.position.y
  const params: Record<string, number> = {}
  const targets: Record<string, number> = {}
  for (const param of rig.parameters) {
    params[param.id] = param.default
    targets[param.id] = param.default
  }
  const external: Record<string, number> = {}
  const tauFor = (id: string) => rig.parameters.find((param) => param.id === id)?.smoothingMs ?? 120

  let idleTime = 0
  let nextBlinkAt = 1.8 + Math.random() * 3
  let blinkStart = -1
  let doubleBlinkAt = -1
  const blinkDuration = 0.42
  const mouthStateMachine = new MouthStateMachine(90, 70)
  // The character holds still by default: only the hair keeps moving. The
  // full idle (head sway, breathing, blinking) is one click away.
  let idleEnabled = false
  let gesture: { type: GestureType; start: number; duration: number } | null = null
  let gazeX = 0
  let gazeY = 0
  let gazeTargetX = 0
  let gazeTargetY = 0
  let nextGazeAt = 0.7 + Math.random() * 1.5
  let expressionSquint = 0
  let expressionSquintTarget = 0
  let smileAmount = 0
  let smileTarget = 0
  /** Mouth shape driven by the audio analysis; null falls back to the levels. */
  let mouthShape: MouthShape | null = null
  let hairLagX = 0
  let hairLagY = 0
  let pointerX = 0
  let pointerY = 0
  let pointerActive = false

  const onPointerMove = (event: PointerEvent) => {
    const rect = host.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    pointerX = clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1)
    pointerY = clamp(((event.clientY - rect.top) / rect.height) * 2 - 1, -1, 1)
    pointerActive = true
  }
  const onPointerLeave = () => {
    pointerActive = false
    pointerX = 0
    pointerY = 0
  }
  host.addEventListener('pointermove', onPointerMove)
  host.addEventListener('pointerleave', onPointerLeave)

  const fit = () => {
    const width = host.clientWidth || 1
    const height = host.clientHeight || 1
    const scale = Math.min(width / manifest.canvas.width, height / manifest.canvas.height)
    root.scale.set(scale)
    root.position.set(
      (width - manifest.canvas.width * scale) / 2,
      (height - manifest.canvas.height * scale) / 2,
    )
  }
  fit()
  const resizeObserver = new ResizeObserver(() => fit())
  resizeObserver.observe(host)

  let lastFpsSample = performance.now()
  let frames = 0

  const updateHairMesh = (
    node: LayerNode,
    ax: number,
    ay: number,
    lagX: number,
    lagY: number,
  ) => {
    if (!node.mesh || !node.basePositions) return
    const positions = node.mesh.geometry.positions
    const base = node.basePositions
    const width = Math.max(1, node.def.size.w)
    const height = Math.max(1, node.def.size.h)
    const front = node.def.id === 'hairFront'
    // Hair is also baked into the head layer, so keep the relative motion
    // small enough that the duplicate underneath never peeks out.
    const amplitude = front ? 7 : 5
    const speed = front ? 1.9 : 1.35
    for (let i = 0; i < base.length; i += 2) {
      const x = base[i]
      const y = base[i + 1]
      const u = x / width
      const v = y / height
      const weight = Math.pow(clamp(v, 0, 1), front ? 1.35 : 1.55)
      const sideFactor = front ? 0.34 + 0.66 * smoothstep(Math.abs(u - 0.5) * 2) : 1
      const phase = idleTime * speed + u * 2.1 + v * 2.7 + (front ? 0.2 : 1.1)
      const sway = Math.sin(phase) * amplitude + Math.sin(phase * 2.17 + 1.1) * amplitude * 0.4
      const dx = ((sway - lagX * 0.3) * sideFactor + ax * (front ? 2 : 2.5)) * weight
      const dy = (Math.cos(phase * 0.83) * (front ? 2 : 1.5) - lagY * 0.15 + ay * 1.6) * weight
      positions[i] = x + dx
      positions[i + 1] = y + dy
    }
    node.mesh.geometry.getBuffer('aPosition').update()
  }

  const applyLayerVisibility = () => {
    visibility.apply(soloLayer, layerVisibility)
  }

  const tick = (ticker: { deltaMS: number }) => {
    const dt = Math.min(ticker.deltaMS / 1000, 0.05)
    idleTime += dt
    mouthPatch?.update(dt)
    frames += 1
    const now = performance.now()
    if (now - lastFpsSample > 1000) {
      emit('fps', { fps: (frames * 1000) / (now - lastFpsSample) })
      frames = 0
      lastFpsSample = now
    }

    // A single sine reads as a metronome. Three incommensurate periods per
    // axis give a slow, non-repeating sway without needing a noise library.
    const organic = (t: number, p1: number, p2: number, p3: number, phase: number) =>
      Math.sin(t / p1 + phase) * 0.55 +
      Math.sin(t / p2 + phase * 1.7) * 0.3 +
      Math.sin(t / p3 + phase * 0.6) * 0.15
    const idleAngleX = idleEnabled ? organic(idleTime, 7.4, 3.1, 11.3, 0.2) * 0.13 : 0
    const idleAngleY = idleEnabled ? organic(idleTime, 9.2, 4.3, 13.1, 1.1) * 0.06 : 0
    const idleAngleZ = idleEnabled ? organic(idleTime, 8.1, 3.7, 12.4, 2.0) * 0.035 : 0
    const idleBody = idleEnabled ? organic(idleTime, 6.9, 2.9, 10.7, 0.7) * 0.09 : 0
    const idleBreath = idleEnabled
      ? 0.5 + 0.5 * organic(idleTime, 4.7, 2.3, 8.8, 0.6)
      : 0.35

    expressionSquint = smooth(expressionSquint, expressionSquintTarget, 180, dt)
    if (pointerActive) {
      gazeTargetX = pointerX * 0.85
      gazeTargetY = pointerY * 0.55
      nextGazeAt = idleTime + 1.4
    } else if (idleEnabled && idleTime > nextGazeAt) {
      gazeTargetX = (Math.random() * 2 - 1) * 0.85
      gazeTargetY = (Math.random() * 2 - 1) * 0.5
      nextGazeAt = idleTime + 0.7 + Math.random() * 2.2
    } else if (!idleEnabled) {
      gazeTargetX = 0
      gazeTargetY = 0
    }
    const gazeAlpha = 1 - Math.exp(-dt * 22)
    gazeX += (gazeTargetX - gazeX) * gazeAlpha
    gazeY += (gazeTargetY - gazeY) * gazeAlpha
    for (const filter of gazeFilters) {
      filter.resources.gazeUniforms.uniforms.uGazeX = gazeX * 0.06
      filter.resources.gazeUniforms.uniforms.uGazeY = gazeY * 0.04
    }

    let gestureX = 0
    let gestureY = 0
    let gestureZ = 0
    let gestureBodyRot = 0
    let nodDip = 0
    if (gesture) {
      const progress = (idleTime - gesture.start) / gesture.duration
      if (progress >= 1) {
        gesture = null
      } else if (gesture.type === 'nod') {
        // Down only, a few pixels. The whole head moves together, so the
        // chin cannot separate from the neck.
        nodDip = Math.max(0, Math.sin(progress * Math.PI * 2)) * 24
      } else if (gesture.type === 'shake') {
        // A sideways drag of this drawing is not a shake. Leave the head still.
      } else {
        const env = Math.sin(progress * Math.PI)
        gestureZ = env * 0.55
        gestureX = env * 0.05
        gestureBodyRot = -env * 0.012
      }
    }

    // Following the pointer is a direct response, not ambient motion, so it
    // stays on even when the idle animation is off. Only the pointer angle
    // is used — the head leans towards the cursor.
    // Keep pointer influence mild: large yaw without side art looks wrong.
    const pointerAngleX = pointerActive ? pointerX * 0.35 : 0
    const pointerAngleY = pointerActive ? pointerY * 0.22 : 0
    targets.ParamAngleX = clamp(
      (external.ParamAngleX ?? 0) + idleAngleX + pointerAngleX + gestureX,
      -1,
      1,
    )
    targets.ParamAngleY = clamp(
      (external.ParamAngleY ?? 0) + idleAngleY + pointerAngleY + gestureY,
      -1,
      1,
    )
    targets.ParamAngleZ = clamp((external.ParamAngleZ ?? 0) + idleAngleZ + gestureZ, -1, 1)
    targets.ParamBodyAngleX = clamp(
      (external.ParamBodyAngleX ?? 0) + idleBody + pointerAngleX * 0.16,
      -1,
      1,
    )
    targets.ParamBreath = clamp(external.ParamBreath ?? idleBreath, 0, 1)
    targets.ParamMouthOpenY = clamp(external.ParamMouthOpenY ?? 0, 0, 1)
    targets.ParamMouthForm = clamp(external.ParamMouthForm ?? 0, -1, 1)

    // Blinking is its own clock. It does not wait for the idle sway.
    if (idleTime > nextBlinkAt && blinkStart < 0) {
      blinkStart = idleTime
      nextBlinkAt = idleTime + 2.5 + Math.random() * 4
    }
    if (doubleBlinkAt > 0 && idleTime >= doubleBlinkAt) {
      blinkStart = idleTime
      doubleBlinkAt = -1
    }
    let blinkClose = 0
    if (blinkStart >= 0) {
      const progress = (idleTime - blinkStart) / blinkDuration
      if (progress >= 1) {
        blinkStart = -1
        nextBlinkAt = idleTime + 2.4 + Math.random() * 4
        if (Math.random() < 0.28) doubleBlinkAt = idleTime + 0.14
      } else {
        blinkClose = blinkCurve(progress)
      }
    }
    targets.ParamEyeLOpen = 1 - blinkClose
    targets.ParamEyeROpen = 1 - blinkClose

    for (const key of Object.keys(params)) {
      params[key] = smooth(params[key], targets[key] ?? 0, tauFor(key), dt)
    }

    const ax = params.ParamAngleX
    const ay = params.ParamAngleY
    const az = params.ParamAngleZ
    const bodyAx = params.ParamBodyAngleX
    const breath = params.ParamBreath
    const shape = mouthShape
    // An analysed shape replaces the plain level so the lips can also narrow,
    // round up or show teeth.
    const mouth = clamp(shape ? shape.openness : params.ParamMouthOpenY, 0, 1)
    const mouthForm = clamp(params.ParamMouthForm, -1, 1)
    const lipWidth = clamp(shape ? shape.width : 0, -1, 1)
    const roundness = clamp(shape ? shape.roundness : 0, 0, 1)
    const teethAmount = clamp(shape ? shape.teeth : 0, 0, 1)
    const expressionForm = clamp(mouthForm, -1, 1)
    const smileWanted = smileTarget > 0 ? Math.max(smileTarget, expressionForm) : expressionForm
    smileAmount = smooth(smileAmount, smileWanted, 120, dt)

    bodyGroup.rotation = bodyAx * 0.024 + gestureBodyRot
    // Wallpaper-style depth: the head pack stays planted on the neck. Yaw and
    // pitch only drive the parallax filter + layered feature offsets — never a
    // whole-head tilt or x-slide.
    headGroup.position.x = baseHeadX
    headGroup.position.y = baseHeadY + nodDip - breath * 1.4
    headGroup.rotation = az * 0.1 + bodyAx * 0.008
    headGroup.scale.set(1, 1)
    if (headParallaxFilter) {
      const uniforms = headParallaxFilter.resources.headParallaxUniforms.uniforms as {
        uTurn: number
        uPitch: number
        uYaw: number
      }
      uniforms.uTurn = 0
      uniforms.uPitch = 0
      uniforms.uYaw = 0
    }

    const headOffsetX = ax * 5
    const headOffsetY = headGroup.position.y - baseHeadY
    hairLagX = smooth(hairLagX, headOffsetX, 170, dt)
    hairLagY = smooth(hairLagY, headOffsetY, 190, dt)

    const smileSquint = Math.max(0, smileAmount) * 0.16
    const eyeSquash = 1 - Math.max(0, smileAmount) * 0.22

    for (const node of layerNodes) {
      if (node.mesh) {
        if (node.isHair) updateHairMesh(node, ax, ay, hairLagX, hairLagY)
        continue
      }
      if (!node.sprite) continue
      if (node.isEye) {
        // A smile narrows the eye; the closed-eye overlay on top of this is
        // what turns it into a squint instead of a plain shrink.
        // The head filter already moves the eyes with the face. An extra
        // offset slides them out of the sockets.
        node.sprite.scale.y = (0.14 + 0.86 * (1 - blinkClose)) * eyeSquash
        node.sprite.position.x = node.baseX
        node.sprite.position.y = node.baseY
      } else if (node.isMouth) {
        // Mouth sprites stay planted; depth parallax owns any face-plane shift.
        node.sprite.position.x = node.baseX
        node.sprite.position.y = node.baseY
        if (!mouthOverlays && !mouthPatch) {
          node.sprite.scale.y = 0.94 + mouth * 0.35
          node.sprite.scale.x = 1 + mouth * 0.04 + mouthForm * 0.06 + lipWidth * 0.1
          node.sprite.position.y = node.baseY + mouth * 1.2 + mouthForm * 1.2
        }
      }
    }
    for (const overlay of eyeOverlays) {
      overlay.sprite.position.x = overlay.base.position.x
      overlay.sprite.position.y = overlay.base.position.y
    }
    if (mouthOverlays) {
      const mx = mouthOverlays.baseX
      const my = mouthOverlays.baseY
      if (mouthOverlays.resting) {
        mouthOverlays.resting.position.set(mx, my)
      }
      for (const key of ['half', 'open', 'round', 'teeth', 'smile'] as const) {
        mouthOverlays[key].position.set(mx, my)
      }
    }

    const eyeClose = clamp(blinkClose + smileSquint + expressionSquint, 0, 1)
    // The closed head is a drawing of this face with the eyes shut. It fades
    // in only at the end of the blink, and the iris sprites go with it so
    // they cannot sit on top of the shut eyes.
    for (const [id, cover] of expressionHeads) {
      cover.alpha = id === activeExpression ? 1 : 0
    }
    const expressionOn = activeExpression != null && expressionHeads.has(activeExpression)
    if (expressionOn && mouthPatch && mouthPatch.current() !== (mouthStateSet?.rest ?? 'rest')) {
      mouthPatch.setState(mouthStateSet?.rest ?? 'rest')
    }
    // Shut eyes stay on screen through the middle of the blink, long enough
    // to read. An expression cover already has its own eyes, so the neutral
    // closed head stays hidden while that cover is up.
    const closedShow =
      closedHead && !expressionOn ? clamp((blinkClose - 0.35) / 0.25, 0, 1) : 0
    if (closedHead) closedHead.alpha = closedShow
    for (const overlay of eyeOverlays) {
      overlay.base.alpha = expressionOn ? 0 : 1 - Math.max(eyeClose, closedShow)
      overlay.sprite.alpha = closedHead || expressionOn ? 0 : eyeClose
    }

    // The cavity only exists while the mouth is open. With it fully opaque the
    // dark interior leaks through the resting aperture and a closed mouth
    // reads as a black seam. Its vertical scale follows the opening, so the
    // teeth stay just under the upper lip instead of hiding at the top of a
    // full-open texture.
    // The smile overlay is a still picture of a smiling closed mouth. It is
    // only valid while the lips are together; once speech opens the mouth the
    // mesh takes over, with a smaller corner lift of its own.
    const mouthOpenForSmile = clamp(mouth / 0.25, 0, 1)
    const meshSmile =
      smileAmount >= 0
        ? smileAmount * mouthOpenForSmile
        : smileAmount
    const deformShape: MouthShape = {
      viseme: shape?.viseme ?? 'rest',
      openness: mouth,
      width: lipWidth,
      roundness,
      teeth: teethAmount,
      smile: meshSmile,
      level: shape?.level ?? mouth,
    }
    if (mouthCavityNode?.sprite) {
      const sprite = mouthCavityNode.sprite
      sprite.alpha = clamp(mouth * 2.4, 0, 1)
      if (mouthField && cavityMaxOpening) {
        const opening = mouthOpeningWindow(mouthField.control, deformShape)
        const ratio = clamp(opening.height / Math.max(1, cavityMaxOpening.height), 0.06, 1.5)
        const def = mouthCavityNode.def
        const baseCenter = def.offset.y + def.size.h / 2
        const windowCenter = (cavityMaxOpening.top + cavityMaxOpening.bottom) / 2
        sprite.scale.y = ratio
        // Scale about the opening's centre, not the layer's: the texture's
        // window is not exactly centred in its box.
        sprite.position.y = opening.center - ratio * (windowCenter - baseCenter)
      }
    }

    // Mesh mouth deform is opt-in only. Texture plates own speaking by default.
    if (mouthMeshes.length && !preferTextureMouth && !mouthOverlays && !mouthPatch) {
      for (const entry of mouthMeshes) {
        const positions = entry.mesh.geometry.positions
        deformMouthPositions(entry.base, entry.weights, entry.control, deformShape, positions)
        entry.mesh.geometry.getBuffer('aPosition').update()
      }
    }

    if (mouthOverlays) {
      const halfAlpha = clamp(mouth / 0.4, 0, 1)
      const openAlpha = clamp((mouth - 0.35) / 0.5, 0, 1)
      // Rounded and sibilant shapes take over the mouth completely; the rest
      // of the opening stays a plain jaw drop.
      const generic = 1 - Math.max(roundness, teethAmount)
      const shapedOpen = openAlpha * generic
      const shapedHalf = halfAlpha * generic * (1 - shapedOpen)
      const roundAlpha = roundness * clamp(mouth * 4, 0, 1)
      const teethAlpha = teethAmount * clamp(mouth * 4, 0, 1)
      mouthOverlays.half.alpha = Math.max(0, shapedHalf)
      mouthOverlays.open.alpha = shapedOpen
      mouthOverlays.round.alpha = roundAlpha
      mouthOverlays.teeth.alpha = teethAlpha
      mouthOverlays.smile.alpha =
        Math.max(0, smileAmount) * (1 - Math.max(shapedOpen, roundAlpha, teethAlpha))
      const spoken = Math.max(
        mouthOverlays.half.alpha,
        mouthOverlays.open.alpha,
        mouthOverlays.round.alpha,
        mouthOverlays.teeth.alpha,
        mouthOverlays.smile.alpha,
      )
      if (mouthOverlays.resting) {
        mouthOverlays.resting.alpha = 1 - clamp(spoken, 0, 1)
      }
      // Keep plates 1:1 with the resting mouth. Scaling them sideways reads as
      // the same tearing we are trying to leave behind.
      for (const key of ['half', 'open', 'round', 'teeth', 'smile'] as const) {
        mouthOverlays[key].scale.set(1, 1)
      }
    }
  }

  app.ticker.add(tick)

  const handle: StageHandle = {
    setParams(partial) {
      for (const [key, value] of Object.entries(partial)) external[key] = value
    },
    setMouthOpen(value) {
      external.ParamMouthOpenY = clamp(value, 0, 1)
      mouthShape = null
      mouthPatch?.setOpen(clamp(value, 0, 1))
    },
    setMouthShape(shape) {
      mouthShape = shape
      if (mouthPatch) {
        const next = mouthStateMachine.update(shape, performance.now())
        // The round plate is a circle. Speech uses the small opening instead.
        mouthPatch.setState(next)
      }
    },
    setMouthState(id) {
      mouthShape = null
      mouthPatch?.setState(id)
    },
    setLayerVisible(layerId, visible) {
      layerVisibility.set(layerId, visible)
      applyLayerVisibility()
    },
    setSoloLayer(layerId) {
      soloLayer = layerId
      applyLayerVisibility()
    },
    setExpression(id) {
      smileTarget = id === 'smile' ? 1 : 0
      external.ParamMouthForm = 0
      external.ParamMouthOpenY = 0
      external.ParamAngleY = 0
      external.ParamAngleZ = 0
      expressionSquintTarget = 0
      gazeTargetX = 0
      gazeTargetY = 0
      nextGazeAt = idleTime + 1.6
      if (id === 'smile') {
        external.ParamMouthForm = 0.65
        external.ParamAngleY = 0.05
      } else if (id === 'sad') {
        external.ParamMouthForm = -0.8
        external.ParamAngleY = -0.12
        expressionSquintTarget = 0.18
        gazeTargetY = -0.45
      } else if (id === 'angry') {
        external.ParamMouthForm = -0.65
        expressionSquintTarget = 0.42
      } else if (id === 'surprised') {
        external.ParamMouthOpenY = 0.35
        gazeTargetY = 0.2
      }
      activeExpression = expressionHeads.has(id) ? id : null
      if (mouthPatch) {
        // The expression cover already contains the mouth. A plate on top of
        // it would draw a second pair of lips.
        if (activeExpression) mouthPatch.setState(mouthStateSet?.rest ?? 'rest')
        else if (id === 'smile') mouthPatch.setState('wide')
        else if (id === 'surprised') mouthPatch.setState('open')
        else if (id === 'angry') mouthPatch.setState('frown')
        else mouthPatch.setState(mouthStateSet?.rest ?? 'rest')
      }
    },
    playMotion(id) {
      if (id === 'nod' || id === 'shake' || id === 'tilt') {
        gesture = {
          type: id,
          start: idleTime,
          duration: id === 'shake' ? 1.6 : 1.05,
        }
        return
      }
      idleEnabled = id !== 'none'
    },
    blink() {
      blinkStart = idleTime
      doubleBlinkAt = -1
      nextBlinkAt = idleTime + 2.4 + Math.random() * 4
    },
    stopSpeaking() {
      external.ParamMouthOpenY = 0
      mouthShape = null
      mouthPatch?.setState(mouthStateSet?.rest ?? 'rest')
      mouthStateMachine.reset(mouthStateSet?.rest ?? 'rest')
    },
    resize() {
      fit()
    },
    destroy() {
      host.removeEventListener('pointermove', onPointerMove)
      host.removeEventListener('pointerleave', onPointerLeave)
      resizeObserver.disconnect()
      app.ticker.remove(tick)
      for (const node of layerNodes) node.mesh?.geometry.destroy()
      for (const url of urls) URL.revokeObjectURL(url)
      for (const texture of textures) texture.destroy(true)
      app.destroy(true, { children: true, texture: true })
      if (stagedHost.__avatarStage === handle) stagedHost.__avatarStage = undefined
    },
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)?.add(cb)
      return () => listeners.get(event)?.delete(cb)
    },
  }
  stagedHost.__avatarStage = handle
  return handle
}

// The stage is a long-lived Pixi instance; a hot-swapped module cannot rebuild
// it, so force a full page reload instead of silently keeping the old runtime.
if (import.meta.hot) {
  import.meta.hot.accept(() => {
    import.meta.hot?.invalidate()
  })
}
