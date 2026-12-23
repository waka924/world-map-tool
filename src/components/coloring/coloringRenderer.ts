import type { Segmentation } from '../../lib/coloring/segment';

/** 表示の変換：画面 CSS px = o + 画像 px × scale */
export interface ColoringView {
  scale: number;
  ox: number;
  oy: number;
}

/** LUT の 4 バイト目（区画ごとの表示フラグ） */
export const FLAG = { painted: 1, hatched: 2, hover: 4, selected: 8, neighbor: 16, group: 32 } as const;
/** LUT テクスチャの幅 */
export const LUT_WIDTH = 256;

export interface ColoringDrawOptions {
  spread: number;
  opacity: number;
  showLines: boolean;
  /** 白背景の線画（乗算で重ねる） */
  multiply: boolean;
}

const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uOwner;
uniform usampler2D uDist;
uniform usampler2D uLut;
uniform sampler2D uLine;
uniform vec2 uOrigin;   // 画像の左上（デバイス px）
uniform float uScale;   // 画像 1px あたりのデバイス px
uniform ivec2 uSize;
uniform float uCanvasH;
uniform float uDpr;
uniform uint uSpread;
uniform float uOpacity;
uniform bool uShowLines;
uniform bool uMultiply;
uniform bool uHasSeg;
out vec4 outColor;

uvec4 lut(uint r) { return texelFetch(uLut, ivec2(int(r) & ${LUT_WIDTH - 1}, int(r) >> 8), 0); }

uint flagsAt(vec2 p) {
  ivec2 i = ivec2(floor(p));
  if (i.x < 0 || i.y < 0 || i.x >= uSize.x || i.y >= uSize.y) return 0u;
  return lut(texelFetch(uOwner, i, 0).r).a;
}

vec3 fillAt(vec2 p, vec2 dev) {
  ivec2 i = clamp(ivec2(floor(p)), ivec2(0), uSize - 1);
  uvec4 c = lut(texelFetch(uOwner, i, 0).r);
  uint d = texelFetch(uDist, i, 0).r;
  if ((c.a & ${FLAG.painted}u) != 0u && d <= uSpread) return mix(vec3(1.0), vec3(c.rgb) / 255.0, uOpacity);
  // 除外中の区画（除外ツールのときだけ斜線で示す）
  if ((c.a & ${FLAG.hatched}u) != 0u && d <= 1u) return mod(dev.x + dev.y, 9.0 * uDpr) < 1.5 * uDpr ? vec3(0.68, 0.74, 0.82) : vec3(0.95, 0.965, 0.98);
  return vec3(1.0);
}

void main() {
  vec2 dev = vec2(gl_FragCoord.x, uCanvasH - gl_FragCoord.y);
  vec2 p = (dev - uOrigin) / uScale;
  if (p.x < 0.0 || p.y < 0.0 || p.x >= float(uSize.x) || p.y >= float(uSize.y)) {
    outColor = vec4(0.0);
    return;
  }
  vec3 col = vec3(1.0);
  uint own = 0u;
  if (uHasSeg) {
    own = flagsAt(p);
    if (uScale >= 1.0) col = fillAt(p, dev);
    else {
      col = vec3(0.0);
      for (int j = 0; j < 3; j++) for (int i = 0; i < 3; i++) col += fillAt(p + (vec2(float(i), float(j)) - 1.0) / (3.0 * uScale), dev);
      col /= 9.0;
    }
    if ((own & ${FLAG.hover}u) != 0u) col *= 0.9;
  }
  if (uShowLines) {
    vec4 l = textureLod(uLine, p / vec2(uSize), max(0.0, -log2(uScale) - 0.35)); // プリマルチプライ済み
    col = uMultiply ? col * (l.rgb + 1.0 - l.a) : l.rgb + col * (1.0 - l.a);
  }
  if (uHasSeg) {
    // 強調する区画の内側に、太さ一定の枠を描く
    const uint MARK = ${FLAG.hover | FLAG.selected | FLAG.neighbor | FLAG.group}u;
    if ((own & MARK) != 0u) {
      uint near = MARK, far = MARK;
      for (int k = 0; k < 8; k++) {
        float a = float(k) * 0.7853981634;
        vec2 d = vec2(cos(a), sin(a)) * uDpr / uScale;
        near &= flagsAt(p + d * 2.0);
        far &= flagsAt(p + d * 4.0);
      }
      uint thin = own & ~near, thick = own & ~far;
      if ((thick & ${FLAG.selected}u) != 0u) col = vec3(0.01, 0.42, 0.75);
      else if ((thick & ${FLAG.group}u) != 0u) col = vec3(0.49, 0.23, 0.93);
      else if ((thick & ${FLAG.neighbor}u) != 0u) col = vec3(0.95, 0.4, 0.05);
      else if ((thin & ${FLAG.hover}u) != 0u) col = mix(col, vec3(0.06, 0.09, 0.16), 0.6);
    }
  }
  outColor = vec4(col, 1.0);
}`;

const UNIFORMS = [
  'uOwner',
  'uDist',
  'uLut',
  'uLine',
  'uOrigin',
  'uScale',
  'uSize',
  'uCanvasH',
  'uDpr',
  'uSpread',
  'uOpacity',
  'uShowLines',
  'uMultiply',
  'uHasSeg',
] as const;

/**
 * 白地図塗り分けの表示（WebGL2）。区画の番号と線からの距離をテクスチャに持ち、
 * 色は区画ごとの LUT だけを差し替える（色見本を動かしても、画素の作り直しはない）。
 */
export class ColoringRenderer {
  private readonly gl: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private loc!: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  private line: WebGLTexture | null = null;
  private owner: WebGLTexture | null = null;
  private dist: WebGLTexture | null = null;
  private lut: WebGLTexture | null = null;
  private size = { w: 0, h: 0 };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** コンテキストが復活したとき（テクスチャを載せ直す） */
    private readonly onRestored: () => void,
  ) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: true });
    if (!gl) throw new Error('WebGL2 を使えません。');
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.lost);
    canvas.addEventListener('webglcontextrestored', this.restored);
    this.init();
  }

  get maxSide(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
  }

  private readonly lost = (e: Event) => e.preventDefault();
  private readonly restored = () => {
    this.line = this.owner = this.dist = this.lut = null;
    this.init();
    this.onRestored();
  };

  private init(): void {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(`シェーダーのコンパイルに失敗しました: ${gl.getShaderInfoLog(sh)}`);
      return sh;
    };
    const prog = gl.createProgram()!;
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`シェーダーのリンクに失敗しました: ${gl.getProgramInfoLog(prog)}`);
    this.program = prog;
    this.loc = Object.fromEntries(UNIFORMS.map((u) => [u, gl.getUniformLocation(prog, u)])) as typeof this.loc;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  private texture(old: WebGLTexture | null, filter: number): WebGLTexture {
    const gl = this.gl;
    if (old) gl.deleteTexture(old);
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  setLineImage(bitmap: ImageBitmap | null): void {
    const gl = this.gl;
    if (this.line) gl.deleteTexture(this.line);
    this.line = null;
    this.size = { w: 0, h: 0 };
    if (!bitmap || bitmap.width === 0) return;
    this.line = this.texture(null, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.size = { w: bitmap.width, h: bitmap.height };
  }

  setSegmentation(seg: Segmentation | null): void {
    const gl = this.gl;
    for (const t of [this.owner, this.dist]) if (t) gl.deleteTexture(t);
    this.owner = this.dist = null;
    if (!seg) return;
    this.owner = this.texture(null, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, seg.width, seg.height, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, seg.owner);
    this.dist = this.texture(null, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, seg.width, seg.height, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, seg.dist);
  }

  /** 区画ごとの [r, g, b, FLAG]（長さは LUT_WIDTH × 4 の倍数） */
  setLut(data: Uint8Array): void {
    const gl = this.gl;
    this.lut = this.texture(this.lut, gl.NEAREST);
    const rows = data.length / (LUT_WIDTH * 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, LUT_WIDTH, rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, data);
  }

  draw(view: ColoringView, o: ColoringDrawOptions): void {
    const gl = this.gl;
    const { width, height } = this.canvas;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.line) return;
    const dpr = window.devicePixelRatio || 1;
    const l = this.loc;
    const hasSeg = !!(this.owner && this.dist && this.lut);
    gl.useProgram(this.program);
    // 使わないサンプラーにも型の合うテクスチャの番号を割り当てておく（整数と小数のサンプラーは同じ番号にできない）
    const bind = (unit: number, tex: WebGLTexture | null, at: WebGLUniformLocation | null) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(at, unit);
    };
    bind(1, this.owner, l.uOwner);
    bind(2, this.dist, l.uDist);
    bind(3, this.lut, l.uLut);
    bind(4, this.line, l.uLine);
    gl.uniform2f(l.uOrigin, view.ox * dpr, view.oy * dpr);
    gl.uniform1f(l.uScale, view.scale * dpr);
    gl.uniform2i(l.uSize, this.size.w, this.size.h);
    gl.uniform1f(l.uCanvasH, height);
    gl.uniform1f(l.uDpr, dpr);
    gl.uniform1ui(l.uSpread, o.spread);
    gl.uniform1f(l.uOpacity, o.opacity);
    gl.uniform1i(l.uShowLines, o.showLines ? 1 : 0);
    gl.uniform1i(l.uMultiply, o.multiply ? 1 : 0);
    gl.uniform1i(l.uHasSeg, hasSeg ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    const gl = this.gl;
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.canvas.removeEventListener('webglcontextrestored', this.restored);
    for (const t of [this.line, this.owner, this.dist, this.lut]) if (t) gl.deleteTexture(t);
    gl.deleteProgram(this.program);
    this.line = this.owner = this.dist = this.lut = null;
  }
}
