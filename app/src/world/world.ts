import { makeSigns, sampleSigns, releaseSigns } from '../valley/signs';
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Group,
  LinearFilter,
  Mesh,
  MeshLambertMaterial,
  Sphere,
  SRGBColorSpace,
  Texture,
  Vector2,
  Vector3,
  type Material,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { openChunk } from '../route/container';
import { pointAt, type Read, type Route } from '../route/route';
import { inValley, SUN, type Commons } from '../valley/light';
import { createMaterials, type Textures } from '../valley/materials';
import { ROCK, ROCK_NORMAL, ROCK_VERTEX } from '../valley/rock';
import type { Reflection } from '../valley/reflection';
import { createVegetation } from '../valley/vegetation';
import { Loader } from './loader';
import { FLOOR } from './houses';
import { Cars, type Models } from './cars';
import { HIGH, TREE, COVER_CELLS, splice, corner, SIDE, reader, COVER_STEP, GROUND, type MeshPart, type Part } from './build';
import { prepare, type ChunkReady } from './prepare';
import { Window, WINDOW } from './window';

/** Small things are only drawn up close: at 750 m they cannot be made out and each piece is a draw call. */
const DETAIL = 750,
  /** Side, in chunks, of each backdrop sector. */ SECTOR = 8,
  SMALL_ONES: Part[] = ['shoulder', 'sidewalk', 'wall', 'guardrail', 'posts', 'streets', 'marks', 'ballast', 'rails', 'patches'],
  CAST_SHADOW: Part[] = ['wall', 'guardrail', 'posts', 'buildings'];
/** The slab of a bridge is part of the sidewalk. Without its shadow, those of the railing, the cars and the rider went through the roadway and showed up again on the water. */
const hasBridge = (o: ChunkReady['objects']): boolean => [...(o.roadways ?? []), ...(o.streets ?? [])].some((c) => c.bridge);
const insideOf = (p: [number, number][], x: number, z: number): boolean => {
  let yes = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [ax, az] = p[i]!,
      [bx, bz] = p[j]!;
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) yes = !yes;
  }
  return yes;
};
type Spot = { group: Group; data: ChunkReady; height: (x: number, z: number) => number };

function geometryData(m: MeshPart): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(m.pos, 3));
  g.setAttribute('normal', new BufferAttribute(m.nor, 3));
  if (m.uv) g.setAttribute('uv', new BufferAttribute(m.uv, 2));
  if (m.house) g.setAttribute('aHouse', new BufferAttribute(m.house, 4));
  if (m.facadeData) g.setAttribute('aFacade', new BufferAttribute(m.facadeData, 4));
  if (m.flow) g.setAttribute('aFlow', new BufferAttribute(m.flow, 3));
  g.setIndex(new BufferAttribute(m.idx, 1));
  g.computeBoundingSphere();
  return g;
}

/** Backdrop mountains at 100 m. Leaves a gap where there is already a detailed chunk. */
class Background {
  mesh = new Group();
  private sectors: { m: Mesh; c0: number; f0: number }[] = [];
  private cols: number;
  private rows: number;
  private perSide: number;
  private photo: Texture;
  private light: DataTexture;
  constructor(
    private route: Route,
    heights: Uint16Array,
    color: ImageBitmap | null,
    c: Commons,
    rock: Texture,
  ) {
    const { step, columns: n, rows: k } = route.background,
      pos = new Float32Array(n * k * 3),
      nor = new Float32Array(n * k * 3),
      h = (f: number, q: number) => heights[Math.min(k - 1, Math.max(0, f)) * n + Math.min(n - 1, Math.max(0, q))]! / 10;
    for (let f = 0; f < k; f++)
      for (let q = 0; q < n; q++) {
        const o = (f * n + q) * 3,
          dx = (h(f, q - 1) - h(f, q + 1)) / (2 * step),
          dz = (h(f - 1, q) - h(f + 1, q)) / (2 * step),
          l = Math.hypot(dx, 1, dz);
        pos.set([q * step, h(f, q) - 8, f * step], o);
        nor.set([dx / l, 1 / l, dz / l], o);
      }
    this.perSide = SIDE / step;
    this.cols = Math.floor((n - 1) / this.perSide);
    this.rows = Math.floor((k - 1) / this.perSide);
    const aPos = new BufferAttribute(pos, 3),
      aNorm = new BufferAttribute(nor, 3);
    // Shadow of some mountains on others, at the same scale.
    const s = new Uint8Array(n * k),
      dx = SUN.x / Math.hypot(SUN.x, SUN.z),
      dz = SUN.z / Math.hypot(SUN.x, SUN.z),
      climbs = (SUN.y / Math.hypot(SUN.x, SUN.z)) * step;
    for (let f = 0; f < k; f++)
      for (let q = 0; q < n; q++) {
        let v = 1;
        for (let i = 1; i < 40; i++) {
          const a = f + dz * i,
            b = q + dx * i;
          if (a < 0 || b < 0 || a > k - 1 || b > n - 1) break;
          v = Math.min(v, 1 - (h(Math.round(a), Math.round(b)) - h(f, q) - 5 - climbs * i) / (0.1 * i * step) - 0.5);
          if (v <= 0) break;
        }
        s[f * n + q] = 255 * Math.max(0, Math.min(1, v));
      }
    const rgba = new Uint8Array(n * k * 4);
    s.forEach((v, i) => rgba.fill(v, i * 4, i * 4 + 4));
    this.light = new DataTexture(rgba, n, k);
    this.light.magFilter = this.light.minFilter = LinearFilter;
    this.light.needsUpdate = true;
    this.photo = color ? new Texture(color) : new DataTexture(new Uint8Array([70, 88, 58, 255]), 1, 1);
    this.photo.flipY = false;
    this.photo.colorSpace = SRGBColorSpace;
    this.photo.needsUpdate = true;
    const m = inValley(
      new MeshLambertMaterial(),
      { ...c, uShade: { value: this.light }, uSide: { value: new Vector2(route.frame.width, route.frame.high) } },
      {
        keyName: 'background',
        uniforms: { tPhoto: { value: this.photo }, tRock: { value: rock } },
        fragment: `uniform sampler2D tPhoto;\n${ROCK}`,
        normal: ROCK_NORMAL,
        vertex: ROCK_VERTEX,
        color: `{ vec2 x = vWorld.xz; vec3 o = texture2D(tPhoto, x / uSide).rgb; vec4 b = texture2D(uNoise, x / 210.0);
        diffuseColor.rgb = livelyPhoto(o) * (0.8 + 0.4 * b.g);
        diffuseColor.rgb = withRock(diffuseColor.rgb, o, rockiness(o, steepness(), b.b), distance(vWorld, cameraPosition), dFdx(vWorld), dFdy(vWorld)); }`,
      },
    );
    // In sectors that share points: what is behind you is not drawn.
    let lo = Infinity,
      hi = -Infinity;
    for (const v of heights) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const side = SECTOR * SIDE,
      y = (lo + hi) / 20;
    for (let f0 = 0; f0 < this.rows; f0 += SECTOR)
      for (let c0 = 0; c0 < this.cols; c0 += SECTOR) {
        const g = new BufferGeometry();
        g.setAttribute('position', aPos);
        g.setAttribute('normal', aNorm);
        g.setIndex(new BufferAttribute(new Uint32Array(SECTOR * SECTOR * this.perSide * this.perSide * 6), 1));
        g.boundingSphere = new Sphere(
          new Vector3((c0 + SECTOR / 2) * SIDE, y, (f0 + SECTOR / 2) * SIDE),
          Math.hypot(side * 0.7072, (hi - lo) / 20 + 10),
        );
        const o = new Mesh(g, m);
        o.name = 'background';
        this.sectors.push({ m: o, c0, f0 });
        this.mesh.add(o);
      }
    this.material = m;
    this.trimTo(new Set());
  }
  private material: Material;
  private removed = new Map<Mesh, string>();
  trimTo(spots: ReadonlySet<string>): void {
    for (const s of this.sectors) this.sector(s, spots);
  }
  private sector({ m, c0, f0 }: { m: Mesh; c0: number; f0: number }, spots: ReadonlySet<string>): void {
    const n = this.route.background.columns,
      L = this.perSide,
      F = Math.min(this.rows, f0 + SECTOR),
      C = Math.min(this.cols, c0 + SECTOR),
      without: string[] = [];
    let o = 0;
    for (let f = f0; f < F; f++) for (let c = c0; c < C; c++) if (spots.has(`${c}_${f}`)) without.push(`${c}_${f}`);
    const k = without.join();
    if (this.removed.get(m) === k) return;
    this.removed.set(m, k);
    const idx = m.geometry.index!.array as Uint32Array;
    for (let f = f0; f < F; f++)
      for (let c = c0; c < C; c++) {
        if (spots.has(`${c}_${f}`)) continue;
        for (let i = 0; i < L; i++)
          for (let j = 0; j < L; j++) {
            const a = (f * L + i) * n + c * L + j;
            idx[o++] = a;
            idx[o++] = a + n;
            idx[o++] = a + 1;
            idx[o++] = a + 1;
            idx[o++] = a + n;
            idx[o++] = a + n + 1;
          }
      }
    m.geometry.index!.needsUpdate = true;
    m.geometry.setDrawRange(0, o);
    m.visible = o > 0;
  }
  closeUp(): void {
    this.sectors.forEach((s) => s.m.geometry.dispose());
    this.material.dispose();
    this.photo.dispose();
    this.light.dispose();
  }
}

/** Requests chunks from the worker. If the worker does not start, they are built here: slower, but visible. */
function createWorkshop(centerline: (keyName: string) => Float32Array) {
  let w: Worker | null = null,
    n = 0;
  const waiting = new Map<number, { ok: (r: ChunkReady) => void; badly: (e: Error) => void; keyName: string; data: ArrayBuffer }>();
  const here = () => {
    const v = [...waiting.values()];
    waiting.clear();
    w?.terminate();
    w = null;
    v.forEach((e) => {
      if (e.data.byteLength) prepare(e.keyName, e.data, centerline(e.keyName)).then(e.ok, e.badly);
      else e.badly(new Error('worker'));
    });
  };
  try {
    w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onerror = here;
    w.onmessage = (m: MessageEvent<{ n: number; r?: ChunkReady; error?: string }>) => {
      const e = waiting.get(m.data.n);
      if (!e) return;
      waiting.delete(m.data.n);
      if (m.data.r) e.ok(m.data.r);
      else e.badly(new Error(m.data.error));
    };
  } catch {
    w = null;
  }
  return {
    make: (keyName: string, data: ArrayBuffer) =>
      w
        ? new Promise<ChunkReady>((ok, badly) => {
            waiting.set(++n, { ok, badly, keyName, data });
            w!.postMessage({ n, keyName, data, centerline: centerline(keyName) });
          })
        : prepare(keyName, data, centerline(keyName)),
    inWorker: () => !!w,
    closeUp: () => {
      w?.terminate();
      waiting.clear();
    },
  };
}

export class World {
  readonly shared: Commons;
  private pane: Window;
  private materials: ReturnType<typeof createMaterials>;
  readonly vegetation: ReturnType<typeof createVegetation>;
  private spots = new Map<string, Spot>();
  private tail: { keyName: string; make: () => void }[] = [];
  private forceIt: Mesh[] = [];
  private photos = new Map<string, ChunkReady>();
  private background!: Background;
  private loader: Loader<ChunkReady>;
  private workshop: ReturnType<typeof createWorkshop>;
  private group = new Group();
  private alive = true;
  private always: MeshLambertMaterial[];
  readonly cars: Cars;
  private constructor(
    private route: Route,
    private read: Read,
    renderer: WebGLRenderer,
    private scene: Scene,
    textures: Textures,
    shared: Omit<Commons, 'uShade' | 'uSide'>,
    reflection: Reflection | null,
    models: Models,
  ) {
    this.pane = new Window(renderer);
    this.shared = { ...shared, uShade: { value: this.pane.shadow }, uSide: { value: new Vector2(WINDOW, WINDOW) } };
    this.materials = createMaterials(this.pane, this.shared, textures, reflection);
    this.vegetation = createVegetation(this.shared, textures, renderer);
    this.always = sampleSigns(this.shared);
    this.cars = new Cars(models, this.shared, reflection, route.approximate);
    this.group.name = 'world';
    scene.add(this.group, this.vegetation.group, this.cars.group);
    const n = route.centerline.length / 5,
      every = Math.max(1, Math.round(10 / route.step));
    // Only the part of the route that passes near each chunk: searching all 36 km would be slow.
    const centerlineOf = (keyName: string) => {
      const [x, z] = corner(keyName),
        s: number[] = [];
      for (let i = 0; i < n; i += every) {
        const a = route.centerline[i * 5]!,
          b = route.centerline[i * 5 + 2]!;
        if (a > x - 1600 && a < x + SIDE + 1600 && b > z - 1600 && b < z + SIDE + 1600) s.push(a, b);
      }
      return new Float32Array(s);
    };
    this.workshop = createWorkshop(centerlineOf);
    this.loader = new Loader(route, async (k) => this.workshop.make(k, await this.read(`t/${k}`)), {
      put: (k, t) => this.enqueue(k, t),
      remove: (k) => this.remove(k),
    });
  }
  static async open(
    route: Route,
    read: Read,
    renderer: WebGLRenderer,
    scene: Scene,
    textures: Textures,
    shared: Omit<Commons, 'uShade' | 'uSide'>,
    models: Models,
    reflection: Reflection | null = null,
  ): Promise<World> {
    const f = await openChunk(await read('background')),
      m = new World(route, read, renderer, scene, textures, shared, reflection, models);
    const color = await createImageBitmap(new Blob([f['color.webp']! as Uint8Array<ArrayBuffer>], { type: 'image/webp' }), {
      colorSpaceConversion: 'none',
    }).catch(() => null);
    m.background = new Background(route, new Uint16Array(f['heights.u16']!.buffer as ArrayBuffer), color, m.shared, textures.rock);
    scene.add(m.background.mesh);
    return m;
  }

  /** Uploading a chunk to the GPU all at once would be noticeable: one piece per frame. */
  private enqueue(keyName: string, t: ChunkReady): void {
    const g = new Group(),
      [x, z] = corner(keyName);
    g.position.set(x, 0, z);
    g.name = keyName;
    this.photos.set(keyName, t); // visible from the start: three uploads nothing from a hidden group
    const steps: (() => void)[] = [() => this.pane.putGround(keyName, t), () => this.pane.putPhoto(keyName, t)];
    for (const [k, m] of Object.entries(t.meshes) as [Part, MeshPart][])
      steps.push(() => {
        const mat = this.material(k),
          o = new Mesh(geometryData(m), mat);
        o.name = k;
        o.receiveShadow = true;
        o.castShadow = CAST_SHADOW.includes(k) || (k === 'sidewalk' && hasBridge(t.objects));
        if (m.basic) o.userData.basic = m.basic;
        if (m.far) {
          o.userData.far = m.far;
          o.geometry.setDrawRange(0, m.far);
        }
        g.add(o);
        this.rise(o);
      });
    if (t.objects.signs?.length)
      steps.push(() => {
        const o = makeSigns(t.objects.signs!, x, z, this.shared);
        if (o) {
          g.add(o);
          this.rise(o);
        }
      });
    steps.push(
      () => {
        this.vegetation.put(t);
      },
      () => {
        const { height } = reader(t);
        this.cars.put(
          keyName,
          t.objects.things ?? [],
          (a, b) => height(a - x, b - z),
          (t.objects.buildings ?? []).map((e) => e.footprint),
        );
      },
      () => {
        this.spots.set(keyName, { group: g, data: t, height: reader(t).height });
        this.photos.delete(keyName);
        this.background.trimTo(new Set(this.spots.keys()));
      },
    );
    this.group.add(g);
    this.tail.push(...steps.map((make) => ({ keyName, make })));
  }
  /** Drawn once even if out of view: that way the upload happens now and not when the camera turns. */
  private rise(o: Mesh): void {
    o.frustumCulled = false;
    this.forceIt.push(o);
  }
  private material(k: Part): Material {
    const m = this.materials;
    return (
      {
        ground: m.ground,
        roadway: m.roadway,
        footpath: m.footpath,
        sidewalk: m.sidewalk,
        shoulder: m.shoulder,
        wall: m.wall,
        guardrail: m.metal,
        posts: m.metal,
        streets: m.pavement,
        marks: m.paintwork,
        ballast: m.ballast,
        rails: m.rail,
        river: m.river,
        buildings: m.house,
        patches: m.patch,
        numbers: m.numbers,
      } as Record<Part, Material>
    )[k];
  }
  private remove(keyName: string): void {
    this.tail = this.tail.filter((c) => c.keyName !== keyName);
    this.vegetation.remove(keyName);
    this.cars.remove(keyName);
    this.photos.get(keyName)?.color?.close();
    this.photos.delete(keyName);
    const g = this.group.children.find((o) => o.name === keyName);
    if (g) {
      this.group.remove(g);
      g.children.forEach((o) => {
        (o as Mesh).geometry.dispose();
        if (o.name === 'signs') releaseSigns(o as Mesh);
      });
    }
    this.spots.get(keyName)?.data.color?.close();
    if (this.spots.delete(keyName) && this.alive) this.background.trimTo(new Set(this.spots.keys()));
  }

  get pending(): number {
    return this.loader.pending + this.tail.length;
  }
  get lateCount(): number {
    return this.loader.lateCount;
  }
  get charges(): number {
    return this.loader.charges;
  }
  get chunks(): number {
    return this.spots.size;
  }
  get inWorker(): boolean {
    return this.workshop.inWorker();
  }
  /** Finishes when what is seen up close is in place. */
  async goTo(m: number): Promise<void> {
    await this.loader.goTo(m);
    this.emptyOut();
    this.commuter(m);
  }
  /** Waits for everything visible around, not just what is near: that way nothing pops in once you are riding. */
  async fillIn(m: number, goesOn: () => void): Promise<void> {
    for (let i = 0; i < 1500; i++) {
      goesOn();
      this.loader.advanceBy(m);
      this.emptyOut();
      if (!this.pending) break;
      await new Promise((ok) => setTimeout(ok, 20));
    }
    this.commuter(m);
  }
  private emptyOut(): void {
    while (this.tail.length) this.tail.shift()!.make();
  }
  refresh(m: number, eye: Vector3, looks: Vector3): void {
    this.forceIt.forEach((o) => {
      o.frustumCulled = true;
    });
    this.forceIt = [];
    this.loader.advanceBy(m);
    this.tail.shift()?.make();
    this.commuter(m);
    this.vegetation.refresh(eye);
    this.cars.refresh(eye, looks);
  }
  private commuter(m: number): void {
    const p = pointAt(this.route, m);
    this.shared.uBackground.value +=
      (p.y - this.shared.uBackground.value) * (Math.abs(p.y - this.shared.uBackground.value) > 60 ? 1 : 0.02);
    for (const [k, t] of this.spots) {
      const [x, z] = corner(k),
        d = Math.hypot(Math.max(x - p.x, 0, p.x - x - SIDE), Math.max(z - p.z, 0, p.z - z - SIDE));
      for (const o of t.group.children) {
        if (SMALL_ONES.includes(o.name as Part)) o.visible = d < DETAIL;
        else if (o.name === 'numbers') o.visible = d < 45;
        const b = o.userData.basic as number | undefined;
        if (b) (o as Mesh).geometry.setDrawRange(0, d < 300 ? Infinity : b);
        const l = o.userData.far as number | undefined;
        if (l) (o as Mesh).geometry.setDrawRange(d < DETAIL ? 0 : l, d < DETAIL ? l : Infinity);
      }
    }
  }
  private en(x: number, z: number): [Spot, number, number] | null {
    const c = Math.floor(x / SIDE),
      f = Math.floor(z / SIDE),
      p = this.spots.get(`${c}_${f}`);
    return p ? [p, x - c * SIDE, z - f * SIDE] : null;
  }
  height(x: number, z: number): number {
    const p = this.en(x, z);
    return p ? p[0].height(p[1], p[2]) : -Infinity;
  }
  /** The highest thing at a point: terrain, house or treetop. `near` narrows the search when checking several points in a row. */
  covers(a: { x: number; z: number }, b: { x: number; z: number }): (x: number, z: number) => number {
    const M = 5,
      x0 = Math.min(a.x, b.x) - M,
      x1 = Math.max(a.x, b.x) + M,
      z0 = Math.min(a.z, b.z) - M,
      z1 = Math.max(a.z, b.z) + M,
      houses: { p: [number, number][]; y: number }[] = [],
      canopies: [number, number, number][] = [];
    for (const [k, { data }] of this.spots) {
      const [X, Z] = corner(k);
      if (x1 < X || x0 > X + SIDE || z1 < Z || z0 > Z + SIDE) continue;
      for (const e of data.objects.buildings ?? [])
        if (
          e.footprint.some(([x]) => x > x0) &&
          e.footprint.some(([x]) => x < x1) &&
          e.footprint.some(([, z]) => z > z0) &&
          e.footprint.some(([, z]) => z < z1)
        )
          houses.push({ p: e.footprint, y: e.elevation + e.n * FLOOR + 3 });
      const q = data.trees;
      for (let i = 0; i < q.length; i += TREE) {
        const x = q[i]! + X,
          z = q[i + 2]! + Z;
        if (x > x0 && x < x1 && z > z0 && z < z1) canopies.push([x, z, q[i + 1]! + HIGH[q[i + 6]! as 0]! * q[i + 5]!]);
      }
    }
    return (x, z) => {
      let y = this.height(x, z);
      for (const c of canopies) if (c[2] > y && Math.abs(c[0] - x) < 2.5 && Math.abs(c[1] - z) < 2.5) y = c[2];
      for (const c of houses) if (c.y > y && insideOf(c.p, x, z)) y = c.y;
      return y;
    };
  }
  ground(x: number, z: number): number {
    const p = this.en(x, z);
    return p ? p[0].data.landCover[Math.floor(p[2] / COVER_STEP) * COVER_CELLS + Math.floor(p[1] / COVER_STEP)]! : GROUND.meadow;
  }
  /** What is around, for the sound: meters to the river and how much woodland. */
  environment(x: number, z: number): { river: number; woodland: number } {
    let d = 1e9,
      woodland = 0;
    for (const [k, t] of this.spots) {
      const [a, b] = corner(k);
      if (x < a - 150 || x > a + SIDE + 150 || z < b - 150 || z > b + SIDE + 150) continue;
      for (const r of t.data.objects.rivers ?? [])
        if (r.kind === 'river') for (const q of r.points) d = Math.min(d, Math.hypot(q[0] - x, q[2] - z));
      const v = t.data.objects.water?.v ?? [];
      for (let i = 0; i < v.length; i += 12) d = Math.min(d, Math.hypot(v[i]! - x, v[i + 2]! - z));
    }
    for (let i = 0; i < 12; i++)
      if (this.ground(x + Math.cos(i * 2.1) * (8 + i * 4), z + Math.sin(i * 2.1) * (8 + i * 4)) === GROUND.woodland) woodland++;
    return { river: d, woodland: woodland / 12 };
  }
  /** The railway of everything loaded, with the joints at the same height, as it is drawn. */
  tracksList(): { points: [number, number, number][] }[] {
    return [...this.spots.values()].flatMap((t) => splice(t.data.objects.tracksList ?? []));
  }
  /** A triangle with no area for each material: drawing it on open avoids compiling on the fly. */
  sampleSet(): Group {
    const g = new Group(),
      t = new BufferGeometry();
    for (const [k, n] of [
      ['position', 3],
      ['normal', 3],
      ['uv', 2],
      ['aHouse', 4],
      ['aFacade', 4],
    ] as const)
      t.setAttribute(k, new BufferAttribute(new Float32Array(n * 3), n));
    for (const m of new Set<Material>([...Object.values(this.materials), ...this.always])) {
      const o = new Mesh(t, m);
      o.castShadow = o.receiveShadow = true;
      g.add(o);
    }
    return g;
  }
  /** Chunks in view of the plane. */
  near(x: number, z: number, radius: number): ChunkReady[] {
    return [...this.spots]
      .filter(([k]) => {
        const [a, b] = corner(k);
        return x > a - radius && x < a + SIDE + radius && z > b - radius && z < b + SIDE + radius;
      })
      .map(([, t]) => t.data);
  }
  closeUp(): void {
    this.alive = false;
    this.loader.closeUp();
    this.workshop.closeUp();
    this.tail = [];
    this.vegetation.closeUp();
    this.cars.closeUp();
    this.background.closeUp();
    this.pane.closeUp();
    Object.values(this.materials).forEach((m) => m.dispose());
    this.always.forEach((m) => {
      m.map?.dispose();
      m.dispose();
    });
    this.scene.remove(this.group, this.vegetation.group, this.cars.group, this.background.mesh);
  }
}
