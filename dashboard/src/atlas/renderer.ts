/**
 * THE ATLAS RENDERER — WebGL2, one instanced draw per layer (docs/codeatlas-starmap/plan.md T7,
 * eng-review.md for the measurements). Layers, back to front: system rings, hyperlanes and arcs,
 * stars (a glowing disc each), cycle highlights, planets, the selection ring; labels go on a 2D
 * overlay canvas with fillText, so text from the mapped repo is only ever drawn as text.
 *
 * Positions live in a static buffer written once per scene; colour and brightness live in their own
 * buffer, rewritten (bufferSubData) when a lens changes. The camera is three uniforms. The loop runs
 * on requestAnimationFrame but only draws when something changed. A lost WebGL context is restored
 * by rebuilding the programs and buffers from the scene it still holds.
 *
 * Driven imperatively from AtlasPanel through a ref — never through React state per frame.
 */
import { fitCamera, worldToScreen, starDrawnPx, laneEnds, PLANET_ZOOM, STAR_CAP_PX, type Camera, type Viewport } from './camera';
import { flightAt, FLIGHT_MS } from './flight';
import { placeLabels, type LabelBox } from './labels';
import type { Lane, Planet, Scene } from './scene';
import { rgb01, type AtlasStyle } from './style';

export { PLANET_ZOOM } from './camera';
const DPR_CAP = 2;
const STAR_MIN_PX = 1.4;       // a star never shrinks below this on screen
const STAR_LABEL_PX = 7;       // a star is named once it is this big on screen
const SYSTEM_LABEL_PX = 14;    // a system is named once its ring is this big on screen
const MAX_PLANETS = 4000;

export interface Drawn {
  planets: Planet[];
  lanes: Lane[];
  arcs: { a: string; b: string }[];
  highlighted: string[];
  labels: LabelBox[];
}

const DISC_VS = `#version 300 es
layout(location=0) in vec2 a_corner;
layout(location=1) in vec3 a_disc;     // x, y, r (world)
layout(location=2) in vec4 a_colour;   // r, g, b, brightness
uniform vec3 u_cam;                    // x, y, zoom
uniform vec2 u_vp;                     // CSS px
uniform float u_minPx;
uniform float u_spread;                // quad half-size / disc radius
uniform float u_cap;                   // > 0: compress the drawn radius towards this (camera.ts starDrawnPx)
out vec2 v_uv;
out vec4 v_colour;
out float v_rpx;
void main() {
  float raw = a_disc.z * u_cam.z;
  float rpx = max(u_cap > 0.0 ? u_cap * tanh(raw / u_cap) : raw, u_minPx);
  vec2 centre = (a_disc.xy - u_cam.xy) * u_cam.z;
  vec2 p = centre + a_corner * rpx * u_spread;
  v_uv = a_corner * u_spread;
  v_colour = a_colour;
  v_rpx = rpx;
  gl_Position = vec4(p / (u_vp * 0.5) * vec2(1.0, -1.0), 0.0, 1.0);
}`;

const DISC_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
in vec4 v_colour;
in float v_rpx;
uniform int u_kind;                    // 0 star (glow), 1 solid disc, 2 ring
uniform float u_alpha;
uniform float u_fill;
out vec4 o;
void main() {
  float d = length(v_uv);
  if (u_kind == 0) {
    float core = 1.0 - smoothstep(0.82, 1.0, d);
    float glow = exp(-d * d * 1.6) * 0.55;
    float a = (core + glow * (1.0 - core)) * v_colour.a;
    if (a < 0.004) discard;
    o = vec4(v_colour.rgb * a, a);
  } else if (u_kind == 1) {
    float a = (1.0 - smoothstep(0.85, 1.0, d)) * u_alpha;
    if (a < 0.004) discard;
    o = vec4(v_colour.rgb * a, a);
  } else {
    float edge = abs(d - 1.0) * v_rpx;
    float a = (1.0 - smoothstep(0.4, 1.4, edge)) * u_alpha + (d < 1.0 ? u_fill : 0.0);
    if (a < 0.004) discard;
    o = vec4(v_colour.rgb * a, a);
  }
}`;

const LINE_VS = `#version 300 es
layout(location=0) in vec2 a_pos;
uniform vec3 u_cam;
uniform vec2 u_vp;
void main() {
  vec2 p = (a_pos - u_cam.xy) * u_cam.z;
  gl_Position = vec4(p / (u_vp * 0.5) * vec2(1.0, -1.0), 0.0, 1.0);
}`;

const LINE_FS = `#version 300 es
precision mediump float;
uniform vec4 u_colour;
out vec4 o;
void main() { o = vec4(u_colour.rgb * u_colour.a, u_colour.a); }`;

interface DiscLayer { vao: WebGLVertexArrayObject; discs: WebGLBuffer; colours: WebGLBuffer; count: number }
interface LineLayer { vao: WebGLVertexArrayObject; buf: WebGLBuffer; count: number }

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const make = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`atlas shader: ${gl.getShaderInfoLog(s)}`);
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, make(gl.VERTEX_SHADER, vs)); gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`atlas program: ${gl.getProgramInfoLog(p)}`);
  return p;
}

export class AtlasRenderer {
  readonly gl: WebGL2RenderingContext;
  readonly glName = 'webgl2' as const;
  private disc!: WebGLProgram;
  private line!: WebGLProgram;
  private quad!: WebGLBuffer;
  private layers: Record<'systems' | 'stars' | 'planets' | 'marks', DiscLayer> = {} as never;
  private lines!: LineLayer;
  private overlay: CanvasRenderingContext2D | null;
  private raf = 0;
  private dirty = true;
  private linesZoom = 0;
  private lost = false;
  private widths = new Map<string, number>();

  scene: Scene | null = null;
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  viewport: Viewport = { width: 1, height: 1 };
  /** Frames drawn since the current scene was set. */
  frames = 0;
  colours: string[] = [];
  brightness: number[] = [];
  lanes: Lane[] = [];
  arcs: { a: string; b: string }[] = [];
  highlighted: string[] = [];
  selected: string | null = null;
  drawn: Drawn = { planets: [], lanes: [], arcs: [], highlighted: [], labels: [] };
  planetFiles = new Set<string>();
  onFrame: (() => void) | null = null;

  constructor(private canvas: HTMLCanvasElement, private labels: HTMLCanvasElement | null, public style: AtlasStyle) {
    const gl = canvas.getContext('webgl2', { antialias: true, premultipliedAlpha: true, alpha: false });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.overlay = labels?.getContext('2d') ?? null;
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.setup();
    this.raf = requestAnimationFrame(this.loop);
  }

  private onLost = (e: Event) => { e.preventDefault(); this.lost = true; };
  private onRestored = () => { this.lost = false; this.setup(); if (this.scene) this.upload(); this.dirty = true; };

  private setup() {
    const gl = this.gl;
    this.disc = compile(gl, DISC_VS, DISC_FS);
    this.line = compile(gl, LINE_VS, LINE_FS);
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    for (const k of ['systems', 'stars', 'planets', 'marks'] as const) this.layers[k] = this.discLayer();
    const vao = gl.createVertexArray()!; const buf = gl.createBuffer()!;
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.lines = { vao, buf, count: 0 };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private discLayer(): DiscLayer {
    const gl = this.gl;
    const vao = gl.createVertexArray()!; const discs = gl.createBuffer()!; const colours = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, discs);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, colours);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
    return { vao, discs, colours, count: 0 };
  }

  private fill(layer: DiscLayer, discs: Float32Array, colours: Float32Array, usage: number) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, layer.discs); gl.bufferData(gl.ARRAY_BUFFER, discs, usage);
    gl.bindBuffer(gl.ARRAY_BUFFER, layer.colours); gl.bufferData(gl.ARRAY_BUFFER, colours, gl.DYNAMIC_DRAW);
    layer.count = discs.length / 3;
  }

  /** A new map: positions are written once; colours follow setColours. */
  setScene(scene: Scene) {
    this.scene = scene;
    this.frames = 0;
    this.colours = scene.stars.map(() => this.style.star);
    this.brightness = scene.stars.map(() => this.style.starBrightness);
    this.lanes = []; this.arcs = []; this.highlighted = []; this.selected = null;
    this.planetFiles = new Set();
    this.upload();
    this.fit();
  }

  /** No map: forget the scene and blank both canvases, so a previous map is never left on screen. */
  clearScene() {
    this.scene = null;
    this.lanes = []; this.arcs = []; this.highlighted = []; this.selected = null;
    this.planetFiles = new Set();
    const gl = this.gl;
    const [br, bg, bb] = rgb01(this.style.background);
    gl.clearColor(br, bg, bb, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    this.overlay?.clearRect(0, 0, this.overlay.canvas.width, this.overlay.canvas.height);
  }

  private upload() {
    const s = this.scene!;
    const discs = new Float32Array(s.stars.length * 3);
    s.stars.forEach((st, i) => { discs[i * 3] = st.x; discs[i * 3 + 1] = st.y; discs[i * 3 + 2] = st.r; });
    this.fill(this.layers.stars, discs, this.colourArray(), this.gl.STATIC_DRAW);
    const ring = rgb01(this.style.systemRing);
    const sys = new Float32Array(s.systems.length * 3); const sc = new Float32Array(s.systems.length * 4);
    s.systems.forEach((y, i) => { sys.set([y.x, y.y, y.r], i * 3); sc.set([...ring, 1], i * 4); });
    this.fill(this.layers.systems, sys, sc, this.gl.STATIC_DRAW);
    this.layers.planets.count = 0; this.planetFiles = new Set();
    this.rebuildMarks(); this.rebuildLines();
  }

  private colourArray(): Float32Array {
    const out = new Float32Array(this.colours.length * 4);
    for (let i = 0; i < this.colours.length; i++) { const [r, g, b] = rgb01(this.colours[i]); out.set([r, g, b, this.brightness[i]], i * 4); }
    return out;
  }

  /** Recolour the stars (a lens): only the colour buffer is rewritten. */
  setColours(colours: string[], brightness: number[]) {
    this.colours = colours; this.brightness = brightness;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.layers.stars.colours);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.colourArray());
    this.dirty = true;
  }

  /** The impact shockwave's symbols lit so far (CodeAtlas 4) — their files are highlighted through setLinks. */
  impact: { id: string; distance: number }[] = [];
  setImpact(lit: { id: string; distance: number }[]) {
    this.impact = lit;
    this.dirty = true;
  }

  setLinks(opts: { lanes: Lane[]; arcs: { a: string; b: string }[]; highlighted: string[]; selected: string | null }) {
    this.lanes = opts.lanes; this.arcs = opts.arcs; this.highlighted = opts.highlighted; this.selected = opts.selected;
    this.rebuildMarks(); this.rebuildLines();
    this.dirty = true;
  }

  private pos(id: string): { x: number; y: number; r: number } | null {
    const s = this.scene!;
    const i = s.starIndex.get(id);
    if (i !== undefined) return s.stars[i];
    const file = id.includes('#') ? id.slice(0, id.indexOf('#')) : null;
    if (file) { const p = s.planetsOf(file).find((x) => x.id === id); if (p) return p; }
    const sys = s.systems.find((y) => y.id === id);
    return sys ?? null;
  }

  /** Rings: cycle highlights (red) and the selection (neon). */
  private rebuildMarks() {
    const marks: number[] = []; const cols: number[] = [];
    const cyc = rgb01(this.style.cycle); const sel = rgb01(this.style.selected);
    for (const id of this.highlighted) { const p = this.pos(id); if (p) { marks.push(p.x, p.y, p.r * 1.6); cols.push(...cyc, 1); } }
    if (this.selected) { const p = this.pos(this.selected); if (p) { marks.push(p.x, p.y, p.r * 1.5); cols.push(...sel, 1); } }
    this.fill(this.layers.marks, new Float32Array(marks), new Float32Array(cols), this.gl.DYNAMIC_DRAW);
  }

  /** Hyperlanes (straight, between star edges) and coupling arcs (bent), as line segments. */
  private rebuildLines() {
    const pts: number[] = [];
    this.laneCount = 0;
    // Lanes end at the stars' DRAWN edges, which depend on the zoom: draw() rebuilds them when it changes.
    this.linesZoom = this.camera.zoom;
    for (const l of this.lanes) {
      const a = this.pos(l.from); const b = this.pos(l.to);
      if (!a || !b) continue;
      pts.push(...laneEnds(a, b, this.camera.zoom, STAR_MIN_PX));
    }
    this.laneCount = pts.length / 2;
    for (const c of this.arcs) {
      const a = this.pos(c.a); const b = this.pos(c.b);
      if (!a || !b) continue;
      const mx = (a.x + b.x) / 2; const my = (a.y + b.y) / 2;
      const cx = mx - (b.y - a.y) * 0.3; const cy = my + (b.x - a.x) * 0.3;
      let px = a.x; let py = a.y;
      for (let k = 1; k <= 24; k++) {
        const t = k / 24; const u = 1 - t;
        const x = u * u * a.x + 2 * u * t * cx + t * t * b.x; const y = u * u * a.y + 2 * u * t * cy + t * t * b.y;
        pts.push(px, py, x, y); px = x; py = y;
      }
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lines.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.DYNAMIC_DRAW);
    this.lines.count = pts.length / 2;
  }
  private laneCount = 0;

  setCamera(c: Camera) { this.flight = null; this.camera = c; this.dirty = true; }
  private flight: { from: Camera; to: Camera; start: number } | null = null;
  /** Ease the camera to a target (a search result); any wheel or drag takes over at once. */
  flyTo(to: Camera) { this.flight = { from: { ...this.camera }, to, start: performance.now() }; this.dirty = true; }
  setViewport(vp: Viewport) {
    this.viewport = vp;
    const dpr = Math.min(DPR_CAP, globalThis.devicePixelRatio || 1);
    for (const cv of [this.canvas, this.labels]) {
      if (!cv) continue;
      cv.width = Math.max(1, Math.round(vp.width * dpr)); cv.height = Math.max(1, Math.round(vp.height * dpr));
    }
    this.overlay?.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dirty = true;
  }
  setStyle(style: AtlasStyle) { this.style = style; if (this.scene) this.upload(); this.dirty = true; }
  invalidate() { this.dirty = true; }

  fit() {
    if (!this.scene) return;
    this.camera = fitCamera([...this.scene.stars, ...this.scene.systems], this.viewport);
    this.dirty = true;
  }

  centreOn(id: string, zoom?: number) {
    const p = this.pos(id);
    if (!p) return;
    this.camera = { x: p.x, y: p.y, zoom: zoom ?? this.camera.zoom };
    this.dirty = true;
  }

  /** Page-space (CSS px, viewport) position of an item now; a planet that is not drawn has none. */
  screenOf(id: string): { x: number; y: number } | null {
    if (!this.scene) return null;
    if (id.includes('#') && !this.drawn.planets.some((p) => p.id === id)) return null;
    const p = this.pos(id);
    if (!p) return null;
    const rect = this.canvas.getBoundingClientRect();
    const s = worldToScreen(this.camera, this.viewport, p.x, p.y);
    return { x: rect.left + s.x, y: rect.top + s.y };
  }

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    if (this.flight) {
      const t = (now - this.flight.start) / FLIGHT_MS;
      this.camera = flightAt(this.flight.from, this.flight.to, t);
      if (t >= 1) this.flight = null;
      this.dirty = true;
    }
    if (!this.dirty || this.lost || !this.scene) return;
    this.dirty = false;
    this.draw();
    this.frames++;
    this.onFrame?.();
  };

  private visible(x: number, y: number, r: number): boolean {
    const s = worldToScreen(this.camera, this.viewport, x, y); const rr = r * this.camera.zoom;
    return s.x + rr >= 0 && s.y + rr >= 0 && s.x - rr <= this.viewport.width && s.y - rr <= this.viewport.height;
  }

  /** The planets of every visible file, once zoomed in far enough; the buffer changes only when the set does. */
  private updatePlanets(): Planet[] {
    const s = this.scene!;
    const files = new Set<string>();
    if (this.camera.zoom >= PLANET_ZOOM) for (const st of s.stars) if (this.visible(st.x, st.y, st.r * 4)) files.add(st.id);
    const same = files.size === this.planetFiles.size && [...files].every((f) => this.planetFiles.has(f));
    let planets: Planet[] = [];
    for (const f of files) { planets = planets.concat(s.planetsOf(f)); if (planets.length > MAX_PLANETS) break; }
    if (!same) {
      this.planetFiles = files;
      const discs = new Float32Array(planets.length * 3); const cols = new Float32Array(planets.length * 4);
      const pc = rgb01(this.style.planet);
      planets.forEach((p, i) => { discs.set([p.x, p.y, p.r], i * 3); cols.set([...pc, 1], i * 4); });
      this.fill(this.layers.planets, discs, cols, this.gl.DYNAMIC_DRAW);
    }
    return planets;
  }

  private draw() {
    if (this.lanes.length && this.camera.zoom !== this.linesZoom) this.rebuildLines();
    const gl = this.gl; const c = this.camera; const vp = this.viewport;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const [br, bg, bb] = rgb01(this.style.background);
    gl.clearColor(br, bg, bb, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    const planets = this.updatePlanets();

    gl.useProgram(this.disc);
    const u = (n: string) => gl.getUniformLocation(this.disc, n);
    gl.uniform3f(u('u_cam'), c.x, c.y, c.zoom); gl.uniform2f(u('u_vp'), vp.width, vp.height);
    const drawDiscs = (layer: DiscLayer, kind: number, spread: number, minPx: number, alpha: number, fillA: number, cap = 0) => {
      if (!layer.count) return;
      gl.uniform1i(u('u_kind'), kind); gl.uniform1f(u('u_cap'), cap); gl.uniform1f(u('u_spread'), spread); gl.uniform1f(u('u_minPx'), minPx);
      gl.uniform1f(u('u_alpha'), alpha); gl.uniform1f(u('u_fill'), fillA);
      gl.bindVertexArray(layer.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, layer.count);
    };
    drawDiscs(this.layers.systems, 2, 1.04, 2, this.style.systemRingAlpha, this.style.systemFillAlpha);

    if (this.lines.count) {
      gl.useProgram(this.line);
      const ul = (n: string) => gl.getUniformLocation(this.line, n);
      gl.uniform3f(ul('u_cam'), c.x, c.y, c.zoom); gl.uniform2f(ul('u_vp'), vp.width, vp.height);
      gl.bindVertexArray(this.lines.vao);
      const cycleSet = new Set(this.highlighted);
      const laneColour = rgb01(this.lanes.length && this.lanes.every((l) => cycleSet.has(l.from) && cycleSet.has(l.to)) && !this.selected ? this.style.cycle : this.style.lane);
      if (this.laneCount) { gl.uniform4f(ul('u_colour'), ...laneColour, 0.85); gl.drawArrays(gl.LINES, 0, this.laneCount); }
      if (this.lines.count > this.laneCount) { gl.uniform4f(ul('u_colour'), ...rgb01(this.style.arc), 0.75); gl.drawArrays(gl.LINES, this.laneCount, this.lines.count - this.laneCount); }
      gl.useProgram(this.disc);
    }
    drawDiscs(this.layers.stars, 0, 2.4, STAR_MIN_PX, 1, 0, STAR_CAP_PX);
    drawDiscs(this.layers.marks, 2, 1.1, 4, 0.95, 0, STAR_CAP_PX * 1.5);
    drawDiscs(this.layers.planets, 1, 1.1, 2, 1, 0);
    gl.bindVertexArray(null);

    const labels = this.drawLabels(planets);
    this.drawn = {
      planets,
      lanes: this.lanes.filter((l) => this.pos(l.from) && this.pos(l.to)),
      arcs: [...this.arcs],
      highlighted: [...this.highlighted],
      labels,
    };
  }

  private measure(text: string, font: string): number {
    const key = `${font}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined && this.overlay) { this.overlay.font = font; w = this.overlay.measureText(text).width; this.widths.set(key, w); }
    return w ?? text.length * 6;
  }

  private drawLabels(planets: Planet[]): LabelBox[] {
    const s = this.scene!; const c = this.camera; const vp = this.viewport; const st = this.style;
    const sysFont = `600 12px ${st.font}`; const starFont = `11px ${st.font}`; const planetFont = `10px ${st.font}`;
    type Cand = LabelBox & { font: string; colour: string };
    const cands: Cand[] = [];
    for (const y of s.systems) {
      const rpx = y.r * c.zoom;
      if (rpx < SYSTEM_LABEL_PX) continue;
      const p = worldToScreen(c, vp, y.x, y.y);
      const w = this.measure(y.label, sysFont);
      cands.push({ text: y.label, x: p.x - w / 2, y: p.y - rpx - 16, w, h: 14, priority: 1e6 + y.r, font: sysFont, colour: st.textSystem });
    }
    for (const x of s.stars) {
      const rpx = starDrawnPx(x.r, c.zoom);
      if (rpx < STAR_LABEL_PX) continue;
      const p = worldToScreen(c, vp, x.x, x.y);
      if (p.x < -200 || p.y < -50 || p.x > vp.width + 50 || p.y > vp.height + 50) continue;
      const name = x.id.split('/').pop() ?? x.id;
      const w = this.measure(name, starFont);
      // Right of the star, else left of it: the first spot that covers no other star wins.
      cands.push({ key: x.id, text: name, x: p.x + rpx + 4, y: p.y - 7, w, h: 13, priority: 1e3 + x.r, font: starFont, colour: st.textStar });
      cands.push({ key: x.id, text: name, x: p.x - rpx - 4 - w, y: p.y - 7, w, h: 13, priority: 1e3 + x.r, font: starFont, colour: st.textStar });
    }
    // Labels stay off the drawn stars (tiny ones are left out: there is nothing to cover).
    const discs: { x: number; y: number; w: number; h: number }[] = [];
    for (const x of s.stars) {
      const rpx = starDrawnPx(x.r, c.zoom);
      if (rpx < 3) continue;
      const p = worldToScreen(c, vp, x.x, x.y);
      if (p.x + rpx < 0 || p.y + rpx < 0 || p.x - rpx > vp.width || p.y - rpx > vp.height) continue;
      discs.push({ x: p.x - rpx, y: p.y - rpx, w: 2 * rpx, h: 2 * rpx });
    }
    for (const pl of planets) {
      const p = worldToScreen(c, vp, pl.x, pl.y);
      const w = this.measure(pl.name, planetFont);
      const pr = pl.r * c.zoom;
      // Right, left, above, below the planet: the first spot clear of other labels and stars wins.
      for (const [x, y] of [[p.x + pr + 3, p.y - 6], [p.x - pr - 3 - w, p.y - 6], [p.x - w / 2, p.y - pr - 14], [p.x - w / 2, p.y + pr + 2]] as const) {
        cands.push({ key: pl.id, text: pl.name, x, y, w, h: 12, priority: 10, font: planetFont, colour: st.textPlanet });
      }
    }
    const placed = placeLabels(cands, vp, discs) as Cand[];
    const g = this.overlay;
    if (g) {
      g.clearRect(0, 0, vp.width, vp.height);
      g.textBaseline = 'top';
      for (const l of placed) { g.font = l.font; g.fillStyle = l.colour; g.fillText(l.text, l.x, l.y + 1); }
    }
    return placed.map(({ text, x, y, w, h, priority }) => ({ text, x, y, w, h, priority }));
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
  }
}
