import * as ort from 'onnxruntime-web/wasm'
// Let Vite emit and hash the runtime assets. Pointing onnxruntime at these URLs
// avoids shipping a second, identical copy of the 14 MB wasm from public/.
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'

export { ort }

let envReady = false

export function ensureOrtEnv(): void {
  if (envReady) return
  ort.env.wasm.wasmPaths = { mjs: ortMjsUrl, wasm: ortWasmUrl }
  // WKWebView does not expose SharedArrayBuffer without cross-origin
  // isolation, so a single thread is the portable choice.
  ort.env.wasm.numThreads = 1
  ort.env.wasm.proxy = false
  envReady = true
}

export async function createSession(bytes: Uint8Array): Promise<ort.InferenceSession> {
  ensureOrtEnv()
  return ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  })
}
