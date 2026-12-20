/**
 * THE AGENTS SCENE IN 3D — the only file that touches three.js and WebGL.
 *
 * It draws a `Scene3D` (world3d.ts) and nothing else: it reads no records and decides nothing.
 * Models are loaded once and cloned; each crew member has its own skeleton and plays the clip the
 * scene model names. A figure whose place changes WALKS there (the `walk` clip), as in 2D.
 *
 * The look is the concept art's (designs/3d-concepts): a low sunset sun, a warm sky, the land
 * running on to mesas at the horizon. Night Glass still frames it (docs/DESIGN.md "The World in
 * 3D"): the scene's edges fall away to the page colour; name tags are DOM, not WebGL; neon marks
 * what is selected and ember marks what needs you — and nothing else glows in those colours.
 *
 * Loaded lazily (WorldScene.tsx): a dashboard that never turns 3D on never downloads this.
 */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { CREW_SCALE, crewCue, motionOf, shuttleFlight, SHUTTLE_FLIGHT_SECONDS } from './world3d';
import type { Scene3D, Crew3D, CrewCue } from './world3d';

const INK = 0x04060c;
const NEON = 0x5aaeff;
const EMBER = 0xff8a3d;
/** Metres a second: about the plate's width in nine seconds, as WALK_SECONDS_PER_PLATE in 2D. */
const WALK_SPEED = 3.6;
const FRAME_MS = 1000 / 30;
const TAG_HEIGHT = 2.05 * CREW_SCALE + 0.15;
/** The meadow's green, matched by eye to the terrain's grass under the same light (its texture is too varied to measure one colour from). */
const GRASS: readonly [number, number, number] = [0.43, 0.53, 0.2];
/** The sky at the horizon — and so the haze far land fades into: the two must be one colour or the land ends in a line. */
const HAZE = 0xf0b08a;
/** A ship comes in from the east, out of the far sky. */
const APPROACH = { x: 0.75, z: -0.66 };
/** The land beyond the map: level at the map's edge, rolling further out, rising to low ridges far off. */
function landAt(b: { x: [number, number]; z: [number, number] }, x: number, z: number): number {
  const dx = Math.max(b.x[0] - x, 0, x - b.x[1]), dz = Math.max(b.z[0] - z, 0, z - b.z[1]);
  const d = Math.hypot(dx, dz);
  const step = (a: number, c: number) => { const t = Math.min(1, Math.max(0, (d - a) / (c - a))); return t * t * (3 - 2 * t); };
  const n1 = Math.sin(x * 0.083 + 1.3) * Math.cos(z * 0.071 - 0.7) + 0.5 * Math.sin(x * 0.19 + z * 0.23);
  const n2 = 0.5 + 0.5 * Math.sin(x * 0.031 - 2.1) * Math.cos(z * 0.027 + 0.4);
  return -0.06 + step(5, 42) * (1.1 + 1.7 * n1) + step(70, 210) * 11 * n2;
}

/** The ground's height across the map, read from the grid made with the terrain. */
interface Heights { n: number; x: [number, number]; z: [number, number]; heights: (number | null)[]; water?: { level: number; runs: [number, number, number][] } }
function groundAt(h: Heights | null, x: number, z: number): number {
  if (!h) return 0;
  const fx = ((x - h.x[0]) / (h.x[1] - h.x[0])) * (h.n - 1), fz = ((z - h.z[0]) / (h.z[1] - h.z[0])) * (h.n - 1);
  if (!(fx >= 0 && fz >= 0 && fx <= h.n - 1 && fz <= h.n - 1)) return 0;
  const i = Math.min(h.n - 2, Math.floor(fx)), j = Math.min(h.n - 2, Math.floor(fz)), tx = fx - i, tz = fz - j;
  const at = (a: number, b: number) => h.heights[b * h.n + a] ?? 0;
  return (at(i, j) * (1 - tx) + at(i + 1, j) * tx) * (1 - tz) + (at(i, j + 1) * (1 - tx) + at(i + 1, j + 1) * tx) * tz;
}

interface Figure {
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  playing: string;
  target: THREE.Vector3;
  want: Crew3D;
  ring: THREE.Mesh;
  /** The mark beside its head (needs you, stuck, waiting) and the sparks at its hands (working). */
  mark: THREE.Sprite;
  sparks: THREE.Points;
  cue: CrewCue | null;
}

/** Something of the scene that moves by itself. `tick` returns false when it is over and gone. */
interface Mover { tick: (dt: number, now: number) => boolean; parts: THREE.Object3D[]; leave?: () => void }

const STATUS_WORD: Record<Crew3D['status'], string> = { working: 'Working', waiting: 'Waiting', idle: 'Idle' };
const ATTENTION_WORD: Record<NonNullable<Crew3D['attention']>, string> = { approval: 'Needs you · approval', question: 'Needs you · question', stuck: 'Stuck', review: 'Needs review' };

export default function World3D({ scene, selectedKey, onSelect, onLost }: {
  scene: Scene3D;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  /** The GPU context was lost, or a model would not load: the caller goes back to sprites. */
  onLost: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tagsRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef(scene);
  const selectedRef = useRef(selectedKey);
  const handlers = useRef({ onSelect, onLost });
  const syncRef = useRef<() => void>(() => {});
  sceneRef.current = scene;
  selectedRef.current = selectedKey;
  handlers.current = { onSelect, onLost };

  useEffect(() => {
    const canvas = canvasRef.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
    } catch {
      handlers.current.onLost();
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setClearColor(INK);
    // Colours as the models were painted: no filmic curve pulling the midtones down.
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const world = new THREE.Scene();
    const BOUNDS = sceneRef.current.bounds ?? { x: [-18, 18] as [number, number], z: [-19, 17] as [number, number] };
    // The sunset sky is a dome around the viewer: warm at the horizon, violet overhead. Its horizon
    // colour IS the haze, so far land fades into the sky instead of ending against it.
    const domeGeo = new THREE.SphereGeometry(330, 32, 20);
    {
      const stops: [number, number][] = [[-1, HAZE], [0.0, HAZE], [0.07, 0xf6c08a], [0.2, 0xee9468], [0.42, 0xb86c8c], [1, 0x6d5596]];
      const pos = domeGeo.getAttribute('position'), cols = new Float32Array(pos.count * 3), a = new THREE.Color(), b = new THREE.Color();
      for (let i = 0; i < pos.count; i += 1) {
        const e = pos.getY(i) / 330;
        let k = 0;
        while (k < stops.length - 2 && e > stops[k + 1][0]) k += 1;
        a.setHex(stops[k][1]); b.setHex(stops[k + 1][1]);
        a.lerp(b, Math.min(1, Math.max(0, (e - stops[k][0]) / (stops[k + 1][0] - stops[k][0]))));
        cols.set([a.r, a.g, a.b], i * 3);
      }
      domeGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    }
    const dome = new THREE.Mesh(domeGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
    dome.renderOrder = -1;
    world.add(dome);
    world.fog = new THREE.Fog(HAZE, 48, 185);
    world.add(new THREE.HemisphereLight(0xfff1e2, 0x8c7a6a, 1.35));
    // The sun is low and in FRONT of the crew (they face the viewer), so faces are lit, not silhouettes.
    const sun = new THREE.DirectionalLight(0xffdcb4, 2.5);
    sun.position.set(-15, 19, 17);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 90 });
    sun.shadow.bias = -0.0006;
    world.add(sun);
    // The sunset behind: an orange rim on everything's far edge.
    const rim = new THREE.DirectionalLight(0xff9050, 1.1);
    rim.position.set(18, 9, -24);
    world.add(rim);
    // A soft light from where the viewer is, so whatever faces the camera can be read at any turn of it.
    const fill = new THREE.DirectionalLight(0xfff4e8, 0.85);
    world.add(fill, fill.target);

    // The meadow runs on past the map's edge: the same green, clay showing through, rolling out to far ridges.
    const landGeo = new THREE.PlaneGeometry(640, 640, 128, 128).rotateX(-Math.PI / 2);
    {
      const pos = landGeo.getAttribute('position'), cols = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i += 1) {
        const x = pos.getX(i), z = pos.getZ(i);
        pos.setY(i, landAt(BOUNDS, x, z));
        const n = Math.sin(x * 0.21 + z * 0.13) * Math.cos(z * 0.17 - x * 0.05), clay = Math.max(0, Math.sin(x * 0.057 + 2) * Math.cos(z * 0.049 + x * 0.02) - 0.55) * 2.2;
        const shade = 1 + 0.1 * n;
        cols.set([shade * (1 + 0.22 * clay), shade * (1 - 0.3 * clay), shade * (1 - 0.38 * clay)], i * 3);
      }
      landGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      landGeo.computeVertexNormals();
    }
    const grass = new THREE.Color().setRGB(GRASS[0], GRASS[1], GRASS[2], THREE.SRGBColorSpace);
    const landMat = new THREE.MeshStandardMaterial({ color: grass, vertexColors: true, roughness: 0.8, metalness: 0 });
    const land = new THREE.Mesh(landGeo, landMat);
    land.receiveShadow = true;
    world.add(land);
    // Two lines of far hills, hazed: the horizon is land, not an edge.
    for (const [radius, high, colour] of [[150, 13, 0xa06a78], [205, 24, 0x8f6690]] as const) {
      const n = 96, pos: number[] = [], idx: number[] = [];
      for (let i = 0; i <= n; i += 1) {
        const a = (i / n) * Math.PI * 2, x = Math.cos(a) * radius, z = Math.sin(a) * radius;
        const h = high * (0.35 + 0.65 * Math.abs(Math.sin(a * 5 + radius) * Math.cos(a * 11 + 1) + 0.4 * Math.sin(a * 23)));
        pos.push(x, -2, z, x, h, z);
        if (i < n) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      world.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: colour, side: THREE.DoubleSide })));
    }

    const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 400);
    // Low and wide, as the concept art is framed: the map in front, the sky and the mesas above it.
    camera.position.set(0, 11, 31.5);
    const controls = new OrbitControls(camera, canvas);
    controls.target.set(0, 0, -2.5);
    controls.enableDamping = true;
    controls.minDistance = 8;
    controls.maxDistance = 44;
    controls.minPolarAngle = 0.5;
    controls.maxPolarAngle = 1.42;
    controls.minAzimuthAngle = -0.8;
    controls.maxAzimuthAngle = 0.8;
    controls.screenSpacePanning = false;
    controls.addEventListener('change', () => {
      controls.target.x = THREE.MathUtils.clamp(controls.target.x, -15, 15);
      controls.target.z = THREE.MathUtils.clamp(controls.target.z, -18, 16);
      controls.target.y = 0;
    });

    const loader = new GLTFLoader();
    const cache = new Map<string, Promise<GLTF>>();
    let dead = false;
    const load = (url: string): Promise<GLTF> => {
      let p = cache.get(url);
      if (!p) {
        p = loader.loadAsync(url);
        p.catch(() => { if (!dead) handlers.current.onLost(); });
        cache.set(url, p);
      }
      return p;
    };
    const shade = (o: THREE.Object3D, receive: boolean) => o.traverse((c) => {
      if ((c as THREE.Mesh).isMesh) { c.castShadow = true; c.receiveShadow = receive; }
    });

    // ── light that glows: holograms, flames, thrusters, sparks ──
    const glow = (color: number, opacity: number) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
    const dot = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 32;
      const g = c.getContext('2d');
      if (g) { const r = g.createRadialGradient(16, 16, 0, 16, 16, 16); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.45, 'rgba(255,255,255,0.7)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 32, 32); }
      return new THREE.CanvasTexture(c);
    })();
    const points = (count: number, color: number, size: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      const p = new THREE.Points(g, new THREE.PointsMaterial({ color, size, map: dot, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
      p.frustumCulled = false;
      return p;
    };
    /** The marks a figure shows beside its head, drawn once each. */
    const markTextures = new Map<CrewCue, THREE.Texture>();
    const markTexture = (cue: CrewCue): THREE.Texture => {
      let t = markTextures.get(cue);
      if (t) return t;
      const c = document.createElement('canvas'); c.width = c.height = 96;
      const g = c.getContext('2d');
      if (g) {
        g.lineJoin = 'round';
        if (cue === 'waiting') {
          g.fillStyle = 'rgba(10,16,32,0.92)'; g.strokeStyle = '#5AAEFF'; g.lineWidth = 5;
          g.beginPath(); g.roundRect(8, 22, 80, 46, 20); g.fill(); g.stroke();
          g.fillStyle = '#DCEBFF';
          for (const x of [30, 48, 66]) { g.beginPath(); g.arc(x, 45, 6, 0, Math.PI * 2); g.fill(); }
        } else {
          g.fillStyle = '#FF8A3D'; g.strokeStyle = '#1b0f06'; g.lineWidth = 6;
          g.beginPath();
          if (cue === 'stuck') { g.moveTo(48, 8); g.lineTo(90, 84); g.lineTo(6, 84); g.closePath(); } else g.arc(48, 48, 38, 0, Math.PI * 2);
          g.fill(); g.stroke();
          g.fillStyle = '#1b0f06'; g.font = '900 54px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText('!', 48, cue === 'stuck' ? 58 : 50);
        }
      }
      t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      markTextures.set(cue, t);
      return t;
    };

    // ── what moves by itself: the ship, the meeting table, the heater, the fountain ──
    const movers = new Map<string, Mover>();
    let leavers = 0;
    /** False until the first records are drawn: a ship that is already down when you arrive is simply there. */
    let primed = false;
    const makeMover = (model: string, root: THREE.Object3D, arriving: boolean): Mover | null => {
      const motion = motionOf(model);
      if (!motion) return null;
      const box = new THREE.Box3().setFromObject(root);
      const base = root.position.clone();
      const top = box.max.y - base.y, wide = Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
      const fx = new THREE.Group();
      fx.position.copy(base);
      world.add(fx);
      if (motion === 'hologram') {
        // The table projects: rings turn about the globe, motes rise through the beam, the light breathes.
        const y = top - wide * 0.17;
        const r1 = new THREE.Mesh(new THREE.TorusGeometry(wide * 0.27, 0.018, 6, 40), glow(NEON, 0.9));
        const r2 = new THREE.Mesh(new THREE.TorusGeometry(wide * 0.33, 0.012, 6, 40), glow(0x7ff0ff, 0.7));
        const beam = new THREE.Mesh(new THREE.CylinderGeometry(wide * 0.2, wide * 0.1, wide * 0.5, 20, 1, true), glow(0x56d8ff, 0.1));
        r1.position.y = r2.position.y = y; beam.position.y = y - wide * 0.05;
        const motes = points(18, 0x9fe8ff, 0.11);
        const seeds = Array.from({ length: 18 }, (_, i) => [Math.random() * Math.PI * 2, 0.1 + Math.random() * 0.26, i / 18]);
        const light = new THREE.PointLight(0x56c8ff, 6, 9, 1.6);
        light.position.y = y;
        fx.add(r1, r2, beam, motes, light);
        return { parts: [fx], tick: (dt, now) => {
          r1.rotation.set(Math.PI / 2 + 0.35 * Math.sin(now * 0.7), now * 0.9, 0);
          r2.rotation.set(Math.PI / 2 + 0.5 * Math.cos(now * 0.5), 0, now * 0.6);
          (beam.material as THREE.MeshBasicMaterial).opacity = 0.09 + 0.05 * Math.sin(now * 2.3);
          light.intensity = 6 + 2.5 * Math.sin(now * 2.3);
          const a = motes.geometry.getAttribute('position') as THREE.BufferAttribute;
          seeds.forEach(([ang, rad, ph], i) => { const k = (now * 0.22 + ph) % 1; a.setXYZ(i, Math.cos(ang + now * 0.8) * rad * wide, y - wide * 0.25 + k * wide * 0.6, Math.sin(ang + now * 0.8) * rad * wide); });
          a.needsUpdate = true;
          void dt;
          return true;
        } };
      }
      if (motion === 'flame') {
        const outer = new THREE.Mesh(new THREE.ConeGeometry(wide * 0.2, wide * 0.62, 7, 1, true), glow(0xff7a22, 0.6));
        const inner = new THREE.Mesh(new THREE.ConeGeometry(wide * 0.11, wide * 0.42, 7, 1, true), glow(0xffe08a, 0.85));
        outer.position.y = top + wide * 0.2; inner.position.y = top + wide * 0.12;
        const light = new THREE.PointLight(0xff8a3a, 10, 10, 1.5);
        light.position.y = top + 0.3;
        fx.add(outer, inner, light);
        return { parts: [fx], tick: (_dt, now) => {
          const f = 0.5 + 0.5 * Math.sin(now * 13) * Math.sin(now * 7.3) + 0.25 * Math.sin(now * 29);
          outer.scale.set(1 + 0.12 * Math.sin(now * 17), 1 + 0.22 * f, 1 + 0.12 * Math.cos(now * 19));
          inner.scale.set(1, 1 + 0.3 * Math.sin(now * 23), 1);
          outer.rotation.y = now * 2;
          light.intensity = 9 + 4 * f;
          return true;
        } };
      }
      if (motion === 'spray') {
        // Water thrown up from the bowl and falling back into it.
        const n = 80, drops = points(n, 0xcdf6ff, 0.13);
        const seeds = Array.from({ length: n }, (_, i) => [Math.random() * Math.PI * 2, 0.35 + Math.random() * 0.75, i / n]);
        const light = new THREE.PointLight(0x4fd8e8, 3, 7, 1.6);
        light.position.y = top;
        fx.add(drops, light);
        return { parts: [fx], tick: (_dt, now) => {
          const a = drops.geometry.getAttribute('position') as THREE.BufferAttribute;
          seeds.forEach(([ang, out, ph], i) => { const k = ((now * 0.8 + ph) % 1) * 1.15; a.setXYZ(i, Math.cos(ang) * out * k * wide * 0.3, top * 0.82 + 2.6 * k - 2.9 * k * k, Math.sin(ang) * out * k * wide * 0.3); });
          a.needsUpdate = true;
          return true;
        } };
      }
      if (motion === 'blink') {
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(wide * 0.12, 10, 8), glow(EMBER, 0.9));
        const light = new THREE.PointLight(EMBER, 0, 8, 1.6);
        lamp.position.y = light.position.y = top;
        fx.add(lamp, light);
        return { parts: [fx], tick: (_dt, now) => { const on = now % 1.6 < 0.3; lamp.visible = on; light.intensity = on ? 8 : 0; return true; } };
      }
      // The ship: it comes down out of the far sky on its thrusters, settles on the pad, and leaves the same way.
      const beams = [-1, 1].map((side) => { const m = new THREE.Mesh(new THREE.ConeGeometry(wide * 0.09, 1, 10, 1, true), glow(0x66e6ff, 0.55)); m.position.set(side * wide * 0.2, 0, 0); return m; });
      const flare = new THREE.PointLight(0x66e0ff, 0, 16, 1.4);
      const dust = Array.from({ length: 5 }, () => new THREE.Mesh(new THREE.RingGeometry(0.72, 1, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xe8c9a4, transparent: true, opacity: 0, depthWrite: false })));
      const ground = new THREE.Group();
      ground.position.set(base.x, base.y + 0.12, base.z);
      ground.add(...dust);
      fx.add(...beams, flare);
      world.add(ground);
      let t = arriving ? 0 : 1, dir = arriving ? 1 : 0;
      return { parts: [fx, ground], leave: () => { dir = -1; }, tick: (dt, now) => {
        if (dir !== 0) t = Math.min(1, Math.max(0, t + (dir * dt) / SHUTTLE_FLIGHT_SECONDS));
        if (dir === 1 && t >= 1) dir = 0;
        const f = shuttleFlight(t);
        const hover = f.thrust > 0 && f.away === 0 ? 0.07 * Math.sin(now * 5.5) : 0;
        root.position.set(base.x + f.away * APPROACH.x, base.y + f.height + hover, base.z + f.away * APPROACH.z);
        root.rotation.z = (dir >= 0 ? 1 : -1) * f.tilt * 0.5;
        fx.position.copy(root.position);
        const len = f.thrust * (2.2 + 0.5 * Math.sin(now * 31));
        for (const b of beams) { b.visible = f.thrust > 0; b.scale.set(1 + 0.5 * f.thrust, Math.max(0.01, len), 1 + 0.5 * f.thrust); b.position.y = top * 0.25 - len / 2; }
        flare.intensity = 26 * f.thrust;
        // Dust rolls out across the pad while the thrusters are close to it.
        const near = f.thrust * Math.max(0, 1 - f.height / 7) * (f.away === 0 ? 1 : 0);
        dust.forEach((d, i) => { const k = (now * 0.55 + i / dust.length) % 1; d.scale.setScalar(wide * (0.25 + 1.1 * k)); (d.material as THREE.MeshBasicMaterial).opacity = near * 0.5 * (1 - k); });
        return !(dir === -1 && t <= 0);
      } };
    };
    const endMover = (id: string, root: THREE.Object3D | null) => {
      const m = movers.get(id);
      if (!m) { if (root) world.remove(root); return; }
      movers.delete(id);
      if (m.leave && root) {
        // A ship is not taken away: it flies off, and is gone when it is out of sight.
        m.leave();
        const tick = m.tick;
        leavers += 1;
        movers.set(`${id}:leaving:${leavers}`, { parts: m.parts, tick: (dt, now) => { const on = tick(dt, now); if (!on) world.remove(root); return on; } });
      } else {
        for (const part of m.parts) world.remove(part);
        if (root) world.remove(root);
      }
    };

    // ── the pond: one sheet of water over the terrain's painted one, always moving ──
    let water: { mesh: THREE.Mesh; base: Float32Array; rings: THREE.Mesh[]; spots: [number, number][]; level: number } | null = null;
    const makeWater = (h: Heights) => {
      if (!h.water || water) return;
      const { level, runs } = h.water;
      const wet = new Set<number>();
      for (const [j, a, b] of runs) for (let i = a; i <= b; i += 1) wet.add(j * h.n + i);
      const sx = (h.x[1] - h.x[0]) / (h.n - 1), sz = (h.z[1] - h.z[0]) / (h.n - 1);
      const index = new Map<number, number>(), pos: number[] = [], idx: number[] = [], spots: [number, number][] = [];
      const vert = (i: number, j: number) => { const k = j * (h.n + 1) + i; let v = index.get(k); if (v === undefined) { v = pos.length / 3; pos.push(h.x[0] + (i - 0.5) * sx, 0, h.z[0] + (j - 0.5) * sz); index.set(k, v); } return v; };
      // The sheet stops a cell short of the painted bank, and its last cell fades out: no stepped edge.
      const inner = (i: number, j: number) => [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]].every(([di, dj]) => wet.has((j + dj) * h.n + i + di));
      for (const k of wet) {
        const i = k % h.n, j = Math.floor(k / h.n);
        if (!inner(i, j)) continue;
        const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), d = vert(i + 1, j + 1);
        idx.push(a, c, b, b, c, d);
        // Open water, well away from the bank: where a ripple may start.
        if ([[3, 0], [-3, 0], [0, 3], [0, -3]].every(([di, dj]) => wet.has((j + dj) * h.n + i + di))) spots.push([h.x[0] + i * sx, h.z[0] + j * sz]);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      // A corner shared by fewer than four cells of the sheet is on its edge: clear there, full inside.
      const uses = new Map<number, number>();
      for (const v of idx) uses.set(v, (uses.get(v) ?? 0) + 1);
      const rgba = new Float32Array((pos.length / 3) * 4);
      for (let v = 0; v < pos.length / 3; v += 1) rgba.set([1, 1, 1, (uses.get(v) ?? 0) >= 6 ? 1 : 0], v * 4);
      g.setAttribute('color', new THREE.BufferAttribute(rgba, 4));
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x3fdccd, emissive: 0x128a8a, emissiveIntensity: 0.7, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.62, vertexColors: true, flatShading: true, depthWrite: false }));
      mesh.position.y = level + 0.04;
      mesh.receiveShadow = true;
      const rings = Array.from({ length: 4 }, () => { const r = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xdffcff, transparent: true, opacity: 0, depthWrite: false })); r.userData.at = -1; return r; });
      world.add(mesh, ...rings);
      water = { mesh, base: Float32Array.from(pos), rings, spots, level: level + 0.1 };
    };
    // ── the map's edge: a grassy bank from the terrain's rim down to the land around, so the model has no cut side ──
    let bank: THREE.Mesh | null = null;
    const makeBank = (h: Heights) => {
      if (bank) return;
      const rimAt = (x: number, z: number, nx: number, nz: number) => {
        let best = 0;
        for (const inn of [0.3, 0.8, 1.4]) {
          const fx = ((x - nx * inn - h.x[0]) / (h.x[1] - h.x[0])) * (h.n - 1), fz = ((z - nz * inn - h.z[0]) / (h.z[1] - h.z[0])) * (h.n - 1);
          const v = h.heights[Math.min(h.n - 1, Math.max(0, Math.round(fz))) * h.n + Math.min(h.n - 1, Math.max(0, Math.round(fx)))];
          if (v !== null && v !== undefined) best = Math.max(best, v);
        }
        return best;
      };
      const ring: [number, number, number, number][] = [];
      const [x0, x1] = BOUNDS.x, [z0, z1] = BOUNDS.z, STEP = 0.9;
      const side = (ax: number, az: number, bx: number, bz: number, nx: number, nz: number) => { const n = Math.round(Math.hypot(bx - ax, bz - az) / STEP); for (let i = 0; i < n; i += 1) ring.push([ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n, nx, nz]); };
      side(x0, z0, x1, z0, 0, -1); side(x1, z0, x1, z1, 1, 0); side(x1, z1, x0, z1, 0, 1); side(x0, z1, x0, z0, -1, 0);
      const pos: number[] = [], idx: number[] = [];
      ring.forEach(([x, z, nx, nz], i) => {
        const prev = ring[(i + ring.length - 1) % ring.length], next = ring[(i + 1) % ring.length];
        // At a corner the bank goes out along the diagonal.
        let ox = nx + (prev[2] !== nx || prev[3] !== nz ? prev[2] : 0), oz = nz + (prev[2] !== nx || prev[3] !== nz ? prev[3] : 0);
        const ol = Math.hypot(ox, oz); ox /= ol; oz /= ol;
        const rim = Math.max(rimAt(x, z, nx, nz), rimAt(prev[0], prev[1], prev[2], prev[3]), rimAt(next[0], next[1], next[2], next[3]));
        const run = 2.4 + rim * 2.6 + 0.7 * Math.sin(i * 0.9);
        const fx = x + ox * run, fz = z + oz * run;
        pos.push(x - ox * 0.7, rim - 0.3, z - oz * 0.7, x + ox * 0.2, rim + 0.04, z + oz * 0.2, x + ox * run * 0.55, rim * 0.34, z + oz * run * 0.55, fx, landAt(BOUNDS, fx, fz) - 0.04, fz);
        const a = i * 4, b = ((i + 1) % ring.length) * 4;
        for (let k = 0; k < 3; k += 1) idx.push(a + k, a + k + 1, b + k, b + k, a + k + 1, b + k + 1);
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      bank = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: landMat.color, roughness: 0.8, metalness: 0, side: THREE.DoubleSide }));
      bank.receiveShadow = true;
      world.add(bank);
    };

    // ── terrain and structures ──
    const statics = new Map<string, { model: string; root: THREE.Object3D | null }>();
    let heights: Heights | null = null;
    let heightsUrl: string | null = null;
    let terrainUrl: string | null = null;
    let terrain: THREE.Object3D | null = null;
    const widthOf = new Map<string, number>();
    const place = (id: string, model: string, x: number, z: number, width: number | undefined, turn: number | undefined) => {
      const slot = { model, root: null as THREE.Object3D | null };
      statics.set(id, slot);
      const arriving = primed;
      void load(model).then((g) => {
        if (dead || statics.get(id) !== slot) return;
        const root = g.scene.clone(true);
        if (width !== undefined) {
          let natural = widthOf.get(model);
          if (natural === undefined) {
            const size = new THREE.Box3().setFromObject(g.scene).getSize(new THREE.Vector3());
            natural = Math.max(size.x, size.z) || 1;
            widthOf.set(model, natural);
          }
          root.scale.setScalar(width / natural);
        }
        root.position.set(x, groundAt(heights, x, z), z);
        root.rotation.y = turn ?? 0;
        shade(root, true);
        slot.root = root;
        world.add(root);
        const mover = makeMover(model, root, arriving);
        if (mover) movers.set(id, mover);
      }).catch(() => {});
    };

    // ── crew ──
    const figures = new Map<string, Figure>();
    const pending = new Set<string>();
    const ringGeo = new THREE.RingGeometry(0.55, 0.78, 28).rotateX(-Math.PI / 2);
    const play = (f: Figure, clip: string) => {
      if (f.playing === clip) return;
      const next = f.actions.get(clip) ?? f.actions.get('idle');
      if (!next) return;
      const prev = f.actions.get(f.playing);
      next.reset().setEffectiveWeight(1).play();
      if (prev && prev !== next) prev.crossFadeTo(next, 0.25, false);
      f.playing = clip;
    };
    const addFigure = (c: Crew3D) => {
      pending.add(c.key);
      void load(c.model).then((g) => {
        pending.delete(c.key);
        const now = sceneRef.current.crew.find((x) => x.key === c.key);
        if (dead || !now || figures.has(c.key)) return;
        const root = cloneSkinned(g.scene);
        shade(root, false);
        root.traverse((o) => { o.userData.crewKey = c.key; if ((o as THREE.SkinnedMesh).isSkinnedMesh) o.frustumCulled = false; });
        const mixer = new THREE.AnimationMixer(root);
        const actions = new Map(g.animations.map((a) => [a.name, mixer.clipAction(a)] as const));
        const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: EMBER, transparent: true, opacity: 0, depthWrite: false }));
        ring.position.y = 0.08;
        const mark = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, fog: false }));
        mark.visible = false;
        const sparks = points(10, 0xffc46a, 0.14);
        sparks.visible = false;
        root.scale.setScalar(CREW_SCALE);
        root.position.set(now.x, groundAt(heights, now.x, now.z), now.z);
        const f: Figure = { root, mixer, actions, playing: '', target: new THREE.Vector3(now.x, 0, now.z), want: now, ring, mark, sparks, cue: null };
        // Each figure starts its cycle at its own moment, so a crew does not move in step.
        play(f, now.clip);
        mixer.update(Math.random() * 3);
        world.add(root, ring, mark, sparks);
        figures.set(c.key, f);
      }).catch(() => {});
    };

    const sync = () => {
      const s = sceneRef.current;
      if (s.heights !== heightsUrl) {
        heightsUrl = s.heights;
        heights = null;
        const url = s.heights;
        if (url) void fetch(url).then((r) => r.json() as Promise<Heights>).then((h) => {
          if (dead || heightsUrl !== url) return;
          heights = h;
          makeWater(h);
          makeBank(h);
          for (const slot of statics.values()) if (slot.root) slot.root.position.y = groundAt(h, slot.root.position.x, slot.root.position.z);
        }).catch(() => {});
      }
      if (s.terrain !== terrainUrl) {
        if (terrain) world.remove(terrain);
        terrain = null;
        terrainUrl = s.terrain;
        const url = s.terrain;
        if (url) void load(url).then((g) => {
          if (dead || terrainUrl !== url) return;
          terrain = g.scene;
          terrain.traverse((c) => { if ((c as THREE.Mesh).isMesh) c.receiveShadow = true; });
          world.add(terrain);
        }).catch(() => {});
      }
      const keep = new Set(s.nodes.map((n) => n.id));
      for (const [id, slot] of statics) {
        const n = s.nodes.find((x) => x.id === id);
        if (!keep.has(id) || n?.model !== slot.model) { endMover(id, slot.root); statics.delete(id); }
      }
      for (const n of s.nodes) if (!statics.has(n.id)) place(n.id, n.model, n.x, n.z, n.width, n.turn);
      for (const [key, f] of figures) {
        const c = s.crew.find((x) => x.key === key);
        if (!c || c.model !== (f.want.model)) { world.remove(f.root, f.ring, f.mark, f.sparks); f.mixer.stopAllAction(); figures.delete(key); continue; }
        f.want = c;
        f.target.set(c.x, 0, c.z);
      }
      for (const c of s.crew) if (!figures.has(c.key) && !pending.has(c.key)) addFigure(c);
    };
    syncRef.current = sync;
    sync();
    // The far landscape: there for the whole life of the scene, and never part of what is picked.
    for (const b of sceneRef.current.backdrop) {
      void load(b.model).then((g) => {
        if (dead) return;
        const root = g.scene.clone(true);
        const size = new THREE.Box3().setFromObject(g.scene).getSize(new THREE.Vector3());
        root.scale.setScalar(b.width / (Math.max(size.x, size.z) || 1));
        root.position.set(b.x, landAt(BOUNDS, b.x, b.z) - 0.15, b.z);
        root.rotation.y = b.turn;
        world.add(root);
      }).catch(() => {});
    }
    primed = true;

    // ── size ──
    const fit = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (w === 0 || h === 0) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    fit();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    ro?.observe(canvas);

    // ── a click on a figure selects it (a drag turns the camera) ──
    const ray = new THREE.Raycaster();
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      const d = down; down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObjects([...figures.values()].map((f) => f.root), true)[0];
      const key = hit?.object.userData.crewKey as string | undefined;
      if (key) handlers.current.onSelect(key);
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    const onContextLost = (e: Event) => { e.preventDefault(); handlers.current.onLost(); };
    canvas.addEventListener('webglcontextlost', onContextLost);

    // ── the loop: 30 frames a second, and none at all while the tab is hidden ──
    const clock = new THREE.Clock();
    const v = new THREE.Vector3();
    const right = new THREE.Vector3();
    let raf = 0, last = 0, pulse = 0;
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      if (document.hidden || t - last < FRAME_MS - 1) return;
      last = t;
      const dt = Math.min(clock.getDelta(), 0.1);
      pulse += dt;
      controls.update();
      dome.position.copy(camera.position);
      fill.position.copy(camera.position);
      fill.target.position.copy(controls.target);
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      for (const [id, m] of movers) if (!m.tick(dt, pulse)) { for (const part of m.parts) world.remove(part); movers.delete(id); }
      if (water) {
        // Low facets rising and falling: the light slides across them. And now and then a ripple opens.
        const a = water.mesh.geometry.getAttribute('position') as THREE.BufferAttribute, b = water.base;
        for (let i = 0; i < a.count; i += 1) a.setY(i, 0.028 * Math.sin(b[i * 3] * 1.5 + pulse * 1.7) + 0.022 * Math.sin(b[i * 3 + 2] * 1.9 - pulse * 1.3) + 0.012 * Math.sin((b[i * 3] - b[i * 3 + 2]) * 2.7 + pulse * 2.4));
        a.needsUpdate = true;
        water.rings.forEach((r, i) => {
          const k = (pulse * 0.32 + i / water!.rings.length) % 1;
          if (k < (r.userData.at as number) || (r.userData.at as number) < 0) { const sp = water!.spots[Math.floor(Math.random() * water!.spots.length)]; if (sp) r.position.set(sp[0], water!.level, sp[1]); }
          r.userData.at = k;
          r.scale.setScalar(0.15 + 1.25 * k);
          (r.material as THREE.MeshBasicMaterial).opacity = water!.spots.length ? 0.55 * (1 - k) : 0;
        });
      }
      for (const [key, f] of figures) {
        const dx = f.target.x - f.root.position.x, dz = f.target.z - f.root.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.06) {
          const step = Math.min(dist, WALK_SPEED * dt);
          f.root.position.x += (dx / dist) * step;
          f.root.position.z += (dz / dist) * step;
          f.root.rotation.y = Math.atan2(dx, dz);
          play(f, 'walk');
        } else {
          // Standing: turned a little to its site's side, and otherwise towards the viewer.
          // One that wants you turns to you; the rest keep to their work, a little to their site's side.
          const cueNow = crewCue(f.want);
          const yaw = cueNow && cueNow !== 'working' ? Math.atan2(camera.position.x - f.root.position.x, camera.position.z - f.root.position.z) : f.want.faces * 0.5;
          f.root.rotation.y += (yaw - f.root.rotation.y) * Math.min(1, dt * 8);
          play(f, f.want.clip);
        }
        const ground = groundAt(heights, f.root.position.x, f.root.position.z);
        f.root.position.y = ground;
        f.mixer.update(dt);
        // What it is doing, said without words: a mark beside the head, or sparks where it works.
        const cue = dist > 0.06 ? null : crewCue(f.want);
        if (cue !== f.cue) {
          f.cue = cue;
          f.mark.visible = cue !== null && cue !== 'working';
          f.sparks.visible = cue === 'working';
          if (f.mark.visible && cue) { f.mark.material.map = markTexture(cue); f.mark.material.needsUpdate = true; }
        }
        if (f.mark.visible) {
          const urgent = cue !== 'waiting';
          const bob = urgent ? Math.abs(Math.sin(pulse * 5)) * 0.16 : 0.05 * Math.sin(pulse * 2);
          f.mark.position.set(f.root.position.x + right.x * 0.52, ground + 1.32 * CREW_SCALE + 0.38 + bob, f.root.position.z + right.z * 0.52);
          f.mark.scale.setScalar((urgent ? 0.52 + 0.05 * Math.sin(pulse * 10) : 0.5));
          if (cue === 'stuck') f.mark.material.rotation = 0.12 * Math.sin(pulse * 14);
        }
        if (f.sparks.visible) {
          const a = f.sparks.geometry.getAttribute('position') as THREE.BufferAttribute;
          const fwd = f.root.rotation.y, ox = f.root.position.x + Math.sin(fwd) * 0.42, oz = f.root.position.z + Math.cos(fwd) * 0.42;
          for (let i = 0; i < a.count; i += 1) {
            const k = (pulse * 2.4 + i * 0.37) % 1, ang = i * 2.4 + Math.floor(pulse * 2.4 + i * 0.37) * 1.7;
            a.setXYZ(i, ox + Math.cos(ang) * 0.34 * k, ground + 0.5 * CREW_SCALE + 0.2 + 0.75 * k - 1.1 * k * k, oz + Math.sin(ang) * 0.34 * k);
          }
          a.needsUpdate = true;
          (f.sparks.material as THREE.PointsMaterial).opacity = 0.55 + 0.45 * Math.sin(pulse * 37 + f.root.position.x);
        }
        const needs = f.want.attention !== null || f.want.status === 'waiting';
        const chosen = key === selectedRef.current;
        const mat = f.ring.material as THREE.MeshBasicMaterial;
        mat.color.setHex(needs ? EMBER : NEON);
        mat.opacity = needs ? 0.55 + 0.35 * Math.sin(pulse * 4) : chosen ? 0.8 : 0;
        f.ring.position.set(f.root.position.x, ground + 0.08, f.root.position.z);
        f.ring.scale.setScalar((needs ? 1 + 0.12 * Math.sin(pulse * 4) : 1) * 0.8);
      }
      renderer.render(world, camera);
      // Tags follow what they name. Set straight on the elements: no React work per frame.
      const box = tagsRef.current;
      if (box) {
        const w = canvas.clientWidth, h = canvas.clientHeight;
        for (const el of Array.from(box.children) as HTMLElement[]) {
          const f = el.dataset.crew ? figures.get(el.dataset.crew) : undefined;
          if (el.dataset.crew && !f) { el.style.visibility = 'hidden'; continue; }
          if (f) v.set(f.root.position.x, f.root.position.y + TAG_HEIGHT, f.root.position.z);
          else { const lx = Number(el.dataset.x), lz = Number(el.dataset.z); v.set(lx, groundAt(heights, lx, lz) + Number(el.dataset.h), lz); }
          v.project(camera);
          const seen = v.z < 1 && v.x > -1.1 && v.x < 1.1 && v.y > -1.1 && v.y < 1.1;
          el.style.visibility = seen ? 'visible' : 'hidden';
          if (seen) el.style.transform = `translate(-50%, -100%) translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px)`;
        }
      }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      ro?.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      controls.dispose();
      world.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
          (mat as THREE.MeshStandardMaterial).map?.dispose();
          mat.dispose();
        }
      });
      renderer.dispose();
      syncRef.current = () => {};
    };
  }, []);

  // The records changed: bring the drawn world in line with the scene model.
  useEffect(() => { syncRef.current(); }, [scene]);

  return (
    <div className="absolute inset-0" data-world-3d={scene.plateId}>
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full block cursor-grab active:cursor-grabbing" style={{ touchAction: 'none' }} aria-label="The outpost in 3D. Drag to turn, scroll to zoom." />
      {/* The scene's edges fall away to the page: it is a view INTO a world, framed by Night Glass. */}
      <div aria-hidden="true" className="absolute inset-0 pointer-events-none" style={{ background: 'radial-gradient(ellipse at 50% 55%, rgba(4,6,12,0) 62%, rgba(4,6,12,0.55) 100%)' }} />
      <div ref={tagsRef} className="absolute inset-0 overflow-hidden pointer-events-none">
        {scene.labels.map((l) => (
          <div key={l.id} data-label-3d={l.id} data-x={l.x} data-z={l.z} data-h={l.height}
            className="absolute left-0 top-0 px-2 py-0.5 rounded-md border border-white/[0.14] bg-[rgba(10,16,32,0.86)] font-display text-[12px] font-semibold tracking-[0.06em] text-gray-100 whitespace-nowrap"
            style={{ visibility: 'hidden' }}>
            <span aria-hidden="true" className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle" style={{ backgroundColor: l.colour }} />{l.text}
          </div>
        ))}
        {scene.crew.map((c) => {
          const needs = c.attention !== null || c.status === 'waiting';
          const on = c.key === selectedKey;
          return (
            <button key={c.key} type="button" data-crew={c.key} data-anim={c.clip} aria-pressed={on} onClick={() => onSelect(c.key)}
              aria-label={`${c.name}: ${c.attention ? ATTENTION_WORD[c.attention] : STATUS_WORD[c.status]}`}
              className={`absolute left-0 top-0 pointer-events-auto flex items-center gap-1.5 px-2 py-1 rounded-lg border text-left whitespace-nowrap bg-[rgba(10,16,32,0.88)] ${needs ? 'border-ember-500/80' : on ? 'border-neon-500/80' : 'border-white/[0.14]'}`}
              style={{ visibility: 'hidden' }}>
              <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: c.engine }} />
              <span className="font-mono text-[11px] leading-4 text-gray-100">{c.name}</span>
              <span className={`text-[10px] leading-4 font-semibold ${needs ? 'text-ember-300' : 'text-gray-400'}`}>{c.attention ? ATTENTION_WORD[c.attention] : STATUS_WORD[c.status]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
