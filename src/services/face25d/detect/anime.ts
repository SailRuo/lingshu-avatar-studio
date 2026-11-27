import { imageDataToNchw } from '../../cv/matting/preprocess'
import { createSession, ort } from '../../cv/ort'
import {
  bestFace,
  decodeHeatmaps,
  FACE_SCORE,
  landmarkCrop,
  shapesFromAnimeLandmarks,
  type AnimeShapes,
} from './animeLandmarks'

/** deepghs/anime_face_detection face_detect_v1.4_n, YOLOv8 (MIT). */
const FACE_MODEL = '/models/anime-face.onnx'
/** hysts/anime-face-detector HRNetV2, 28 points (MIT), as exported by ailia. */
const LANDMARK_MODEL = '/models/anime-landmarks.onnx'
const FACE_INPUT = 640
const LANDMARK_INPUT = 256

const sessions = new Map<string, Promise<ort.InferenceSession>>()

function session(url: string): Promise<ort.InferenceSession> {
  let found = sessions.get(url)
  if (!found) {
    found = (async () => {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`没有找到模型 ${url}，请运行 npm run prepare:assets`)
      return createSession(new Uint8Array(await res.arrayBuffer()))
    })()
    found.catch(() => sessions.delete(url))
    sessions.set(url, found)
  }
  return found
}

function draw(size: number, fill: string, paint: (ctx: CanvasRenderingContext2D) => void): ImageData {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  ctx.fillStyle = fill
  ctx.fillRect(0, 0, size, size)
  ctx.imageSmoothingQuality = 'high'
  paint(ctx)
  return ctx.getImageData(0, 0, size, size)
}

async function run(model: ort.InferenceSession, input: Float32Array, size: number): Promise<ort.Tensor> {
  const tensor = new ort.Tensor('float32', input, [1, 3, size, size])
  const results = await model.run({ [model.inputNames[0]]: tensor })
  const output = results[model.outputNames[0]]
  if (!output || !(output.data instanceof Float32Array)) throw new Error('模型没有返回 float32 输出。')
  return output
}

/**
 * Finds the drawn face and its eyes, brows and mouth with two local models:
 * a face box, then 28 landmarks inside it. Null when no face is found.
 */
export async function detectAnimeShapes(source: HTMLCanvasElement): Promise<AnimeShapes | null> {
  const [faceModel, landmarkModel] = await Promise.all([session(FACE_MODEL), session(LANDMARK_MODEL)])

  const scale = FACE_INPUT / Math.max(source.width, source.height)
  const letterbox = draw(FACE_INPUT, 'rgb(114, 114, 114)', (ctx) =>
    ctx.drawImage(source, 0, 0, source.width * scale, source.height * scale),
  )
  const faces = await run(faceModel, imageDataToNchw(letterbox, [0, 0, 0], [1, 1, 1]), FACE_INPUT)
  const face = bestFace(faces.data as Float32Array, faces.dims[2], scale)
  if (!face || face.score < FACE_SCORE * 0.5) return null

  const crop = landmarkCrop(face, LANDMARK_INPUT)
  const patch = draw(LANDMARK_INPUT, '#000', (ctx) => {
    ctx.setTransform(crop.scale, 0, 0, crop.scale, LANDMARK_INPUT / 2 - crop.cx * crop.scale, LANDMARK_INPUT / 2 - crop.cy * crop.scale)
    ctx.drawImage(source, 0, 0)
  })
  const heatmaps = await run(
    landmarkModel,
    imageDataToNchw(patch, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    LANDMARK_INPUT,
  )
  const [, count, side] = heatmaps.dims
  const points = decodeHeatmaps(heatmaps.data as Float32Array, count, side, LANDMARK_INPUT / side, crop, LANDMARK_INPUT)
  return shapesFromAnimeLandmarks(points, face.score)
}
