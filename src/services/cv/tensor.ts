export interface RgbaImage {
  width: number
  height: number
  data: Uint8ClampedArray
}

/**
 * Converts RGBA pixels to the NCHW float tensor the ONNX models expect:
 * `(channel / 255 - mean) / std` per channel.
 */
export function imageDataToNchw(
  image: RgbaImage,
  mean: [number, number, number],
  std: [number, number, number],
): Float32Array {
  const { width, height, data } = image
  const plane = width * height
  const out = new Float32Array(plane * 3)
  for (let i = 0; i < plane; i += 1) {
    const offset = i * 4
    out[i] = (data[offset] / 255 - mean[0]) / std[0]
    out[plane + i] = (data[offset + 1] / 255 - mean[1]) / std[1]
    out[plane * 2 + i] = (data[offset + 2] / 255 - mean[2]) / std[2]
  }
  return out
}
