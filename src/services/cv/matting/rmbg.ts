import type { Mask } from '../masks'
import { createSession, ort } from '../ort'
import { getModelInfo, loadModelBlob, type StoredModelInfo } from '../../storage/modelRepo'
import {
  alphaToMask,
  imageDataToNchw,
  minMaxNormalize,
  resizeAlphaBilinear,
  type RgbaImage,
} from './preprocess'
import { RMBG_1_4, type MattingModelSpec } from './spec'

function sessionKey(info: StoredModelInfo): string {
  return `${info.id}:${info.size}:${info.importedAt}`
}

interface CachedSession {
  key: string
  promise: Promise<ort.InferenceSession>
}

let cachedSession: CachedSession | null = null

async function getSession(
  spec: MattingModelSpec,
  info: StoredModelInfo,
): Promise<ort.InferenceSession | null> {
  const key = sessionKey(info)
  if (cachedSession?.key === key) return cachedSession.promise
  const blob = await loadModelBlob(spec.id)
  if (!blob) return null
  const promise = (async () => createSession(new Uint8Array(await blob.arrayBuffer())))()
  cachedSession = { key, promise }
  // A failed creation must not poison the cache: the user may re-import a
  // different file after seeing the error.
  promise.catch(() => {
    if (cachedSession?.promise === promise) cachedSession = null
  })
  return promise
}

function drawToModelInput(source: HTMLCanvasElement, spec: MattingModelSpec): RgbaImage {
  const canvas = document.createElement('canvas')
  canvas.width = spec.inputWidth
  canvas.height = spec.inputHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  ctx.drawImage(source, 0, 0, spec.inputWidth, spec.inputHeight)
  return ctx.getImageData(0, 0, spec.inputWidth, spec.inputHeight)
}

/**
 * Runs the user-imported RMBG-1.4 model and returns a soft foreground mask at
 * the source resolution. Returns `null` when no model has been imported, so
 * the caller can keep using the built-in segmentation path.
 */
export async function buildMattingForeground(
  source: HTMLCanvasElement,
  spec: MattingModelSpec = RMBG_1_4,
): Promise<Mask | null> {
  const info = await getModelInfo(spec.id)
  if (!info) return null
  const session = await getSession(spec, info)
  if (!session) return null

  const inputName = session.inputNames[0]
  const outputName = session.outputNames[0]
  if (!inputName || !outputName) throw new Error('模型缺少输入或输出节点。')

  const image = drawToModelInput(source, spec)
  const tensor = new ort.Tensor('float32', imageDataToNchw(image, spec.mean, spec.std), [
    1,
    3,
    spec.inputHeight,
    spec.inputWidth,
  ])
  const results = await session.run({ [inputName]: tensor })
  const output = results[outputName]
  if (!output) throw new Error('模型没有返回输出。')
  if (!(output.data instanceof Float32Array)) throw new Error('模型输出不是 float32。')

  const dims = output.dims
  const srcHeight = dims[dims.length - 2] ?? spec.inputHeight
  const srcWidth = dims[dims.length - 1] ?? spec.inputWidth
  const resized = resizeAlphaBilinear(
    output.data,
    srcWidth,
    srcHeight,
    source.width,
    source.height,
  )
  return alphaToMask(minMaxNormalize(resized), source.width, source.height)
}
