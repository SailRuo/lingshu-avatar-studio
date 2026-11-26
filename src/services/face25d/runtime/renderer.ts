import type { BodyMesh } from './bodyMesh'

const VERTEX = `
  attribute vec2 aPos;
  attribute vec2 aUv;
  uniform vec2 uCanvas;
  uniform vec2 uImage;
  varying vec2 vUv;
  void main() {
    float scale = min(uCanvas.x / uImage.x, uCanvas.y / uImage.y);
    vec2 offset = (uCanvas - uImage * scale) * 0.5;
    vec2 clip = (offset + aPos * scale) / uCanvas * 2.0 - 1.0;
    clip.y = -clip.y;
    gl_Position = vec4(clip, 0.0, 1.0);
    vUv = aUv;
  }`

const FRAGMENT = `
  precision mediump float;
  uniform sampler2D uTex;
  varying vec2 vUv;
  void main() { gl_FragColor = texture2D(uTex, vUv); }`

/** Draws one texture through the body mesh, fitted inside the canvas. */
export class MeshRenderer {
  private gl: WebGLRenderingContext
  private program: WebGLProgram
  private posBuf: WebGLBuffer
  private uvBuf: WebGLBuffer
  private idxBuf: WebGLBuffer
  private tex: WebGLTexture
  private locPos: number
  private locUv: number
  private locCanvas: WebGLUniformLocation | null
  private locImage: WebGLUniformLocation | null
  private count = 0
  private image = { width: 1, height: 1 }

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', { alpha: true, antialias: true, preserveDrawingBuffer: true })
    if (!gl) throw new Error('当前环境不支持 WebGL，无法显示角色。')
    this.gl = gl
    const program = gl.createProgram()
    if (!program) throw new Error('WebGL 初始化失败。')
    gl.attachShader(program, this.shader(gl.VERTEX_SHADER, VERTEX))
    gl.attachShader(program, this.shader(gl.FRAGMENT_SHADER, FRAGMENT))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`WebGL 着色器链接失败：${gl.getProgramInfoLog(program) ?? ''}`)
    }
    this.program = program
    gl.useProgram(program)
    this.locPos = gl.getAttribLocation(program, 'aPos')
    this.locUv = gl.getAttribLocation(program, 'aUv')
    this.locCanvas = gl.getUniformLocation(program, 'uCanvas')
    this.locImage = gl.getUniformLocation(program, 'uImage')
    this.posBuf = gl.createBuffer()!
    this.uvBuf = gl.createBuffer()!
    this.idxBuf = gl.createBuffer()!
    this.tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  }

  private shader(type: number, src: string): WebGLShader {
    const gl = this.gl
    const sh = gl.createShader(type)!
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(`WebGL 着色器编译失败：${gl.getShaderInfoLog(sh) ?? ''}`)
    }
    return sh
  }

  setMesh(mesh: BodyMesh): void {
    const gl = this.gl
    this.image = { width: mesh.width, height: mesh.height }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf)
    gl.bufferData(gl.ARRAY_BUFFER, mesh.uv, gl.STATIC_DRAW)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW)
    this.count = mesh.indices.length
  }

  upload(source: TexImageSource): void {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const width = Math.max(1, Math.round(this.canvas.clientWidth * dpr))
    const height = Math.max(1, Math.round(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
  }

  draw(positions: Float32Array): void {
    const gl = this.gl
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.useProgram(this.program)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf)
    gl.enableVertexAttribArray(this.locUv)
    gl.vertexAttribPointer(this.locUv, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf)
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW)
    gl.enableVertexAttribArray(this.locPos)
    gl.vertexAttribPointer(this.locPos, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf)
    gl.uniform2f(this.locCanvas, this.canvas.width, this.canvas.height)
    gl.uniform2f(this.locImage, this.image.width, this.image.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0)
  }

  destroy(): void {
    const gl = this.gl
    gl.deleteBuffer(this.posBuf)
    gl.deleteBuffer(this.uvBuf)
    gl.deleteBuffer(this.idxBuf)
    gl.deleteTexture(this.tex)
    gl.deleteProgram(this.program)
  }
}
