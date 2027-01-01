import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  PlaneGeometry,
  Quaternion,
  Vector2,
  Vector3,
  type Material,
  type Texture,
} from 'three';
import { loadTextureFile, inValley, type Commons } from '../valley/light';
import { MIRROR, type Reflection } from '../valley/reflection';
import type { Thing } from './props';

/** Parked cars: nine licensed models (docs/activos.md) prepared by `tools/cars.py`, in three levels of detail.
 *  Each model and level is a single draw call, however many cars it has. */
export type Card = { name: string; extent: number; width: number; levels: { start: number; points: number; indices: number }[] };
export type Models = { cards: Card[]; meshes: BufferGeometry[][]; photos: Texture[]; far: Texture };
/** How many times each model appears per 30 cars. The large van only goes where it fits. */
const DISTRIBUTION: Record<string, number> = {
  supermini: 5,
  threeDoor: 3,
  small: 3,
  hatchback: 5,
  sedan: 3,
  suv: 4,
  wagon: 3,
  minivan: 2,
  van: 2,
};
/** The colors you see parked: almost all white, grey and black. */
const PALETTE = [
  0xe4e4e1, 0xb4b8bb, 0x1d1f22, 0xe4e4e1, 0x5d6469, 0x7c1a1c, 0xe4e4e1, 0x8d9398, 0x1f3a63, 0xe4e4e1, 0x3a3f44, 0xb4b8bb, 0xe4e4e1,
  0x1d1f22, 0x2f5486, 0xb4b8bb, 0xe4e4e1, 0x5d6469, 0x7c1a1c, 0xe4e4e1, 0x3a3f44, 0x857661, 0xb4b8bb, 0x1d1f22,
];
/** How far each level reaches, in meters. */
const FAR = 260,
  REACH = [24, 68, FAR] as const,
  /** Meters advanced before they are shared out again. */ STEP = 1.5,
  SHADE = 90;

/** Fixed assignment: the same car shows up every time you pass. `free`: meters to the nearest car. */
export function pick(cards: readonly Pick<Card, 'name'>[], k: number, free: number): { model: number; color: number } {
  const total = cards.reduce((s, f) => s + (DISTRIBUTION[f.name] ?? 1), 0),
    indexFile = (n: string) =>
      Math.max(
        0,
        cards.findIndex((f) => f.name === n),
      );
  let q = (k * 7919) % total,
    model = 0;
  while (q >= (DISTRIBUTION[cards[model]!.name] ?? 1)) q -= DISTRIBUTION[cards[model++]!.name] ?? 1;
  const large = cards[model]!.name === 'van';
  if (large && free < 6.4) model = indexFile('minivan');
  return { model, color: large ? PALETTE[0]! : PALETTE[(k * 104729 + 13) % PALETTE.length]! };
}

/** Height of the front and rear license plates and how far the rear one is from the middle, as `tools/cars.py` put them. */
const PLATES: Record<string, readonly [number, number, number]> = {
  supermini: [0.46, 0.77, 0],
  threeDoor: [0.41, 0.32, 0],
  small: [0.49, 0.73, 0],
  hatchback: [0.47, 0.79, 0],
  sedan: [0.44, 0.68, 0],
  suv: [0.42, 0.82, 0],
  wagon: [0.45, 0.77, 0],
  minivan: [0.44, 0.8, 0],
  van: [0.39, 0.61, -0.35],
};

type P2 = readonly [number, number];
const inside = (p: readonly P2[], x: number, z: number): boolean => {
  let yes = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [ax, az] = p[i]!,
      [bx, bz] = p[j]!;
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) yes = !yes;
  }
  return yes;
};
/** Whether any corner of the car, or the middle of one of its sides, falls inside a house. */
export function recessed(c: Pick<Thing, 'p' | 'r'>, plants: readonly (readonly P2[])[], boxes = plants.map(bounds)): boolean {
  const r = (c.r * Math.PI) / 180,
    dx = Math.sin(r),
    dz = -Math.cos(r),
    [x, , z] = c.p;
  return plants.some((p, i) => {
    const q = boxes[i]!;
    return (
      x > q[0] - 2.5 &&
      x < q[1] + 2.5 &&
      z > q[2] - 2.5 &&
      z < q[3] + 2.5 &&
      [-2.1, 0, 2.1].some((a) => [-0.85, 0.85].some((b) => inside(p, x + dx * a - dz * b, z + dz * a + dx * b)))
    );
  });
}
/** What a footprint covers: min and max x, min and max z. Checking every car against every wall of a village chunk stalled the frame. */
function bounds(p: readonly P2[]): [number, number, number, number] {
  let a = Infinity,
    b = -Infinity,
    c = Infinity,
    d = -Infinity;
  for (const [x, z] of p) {
    if (x < a) a = x;
    if (x > b) b = x;
    if (z < c) c = z;
    if (z > d) d = z;
  }
  return [a, b, c, d];
}

/** From the binary to the GPU: 16 bytes per point (position in mm, class, normal and uv) and its indices after. */
export function openMeshes(cards: readonly Card[], b: ArrayBuffer): BufferGeometry[][] {
  return cards.map((f) =>
    f.levels.map(({ start, points, indices }) => {
      const mm = new Int16Array(b, start, points * 8),
        n8 = new Int8Array(b, start, points * 16),
        u16 = new Uint16Array(b, start, points * 8),
        pos = new Float32Array(points * 3),
        nor = new Int8Array(points * 4),
        uv = new Uint16Array(points * 2);
      for (let i = 0; i < points; i++) {
        for (let e = 0; e < 3; e++) {
          pos[i * 3 + e] = mm[i * 8 + e]! / 1000;
          nor[i * 4 + e] = n8[i * 16 + 8 + e]!;
        }
        nor[i * 4 + 3] = mm[i * 8 + 3]!;
        uv[i * 2] = u16[i * 8 + 6]!;
        uv[i * 2 + 1] = u16[i * 8 + 7]!;
      }
      const g = new BufferGeometry(),
        category = new Float32Array(points);
      for (let i = 0; i < points; i++) {
        category[i] = nor[i * 4 + 3]!;
        nor[i * 4 + 3] = 0;
      } // in fours: Metal is slow with three
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('normal', new BufferAttribute(nor, 4, true));
      g.setAttribute('aUv', new BufferAttribute(uv, 2, true));
      g.setAttribute('aClass', new BufferAttribute(category, 1));
      g.setIndex(new BufferAttribute(new Uint16Array(b.slice(start + points * 16, start + points * 16 + indices * 2)), 1));
      return g;
    }),
  );
}
export async function loadCars(): Promise<Models> {
  const [cards, b] = await Promise.all([
    fetch('./cars/cars.json').then((r) => r.json() as Promise<Card[]>),
    fetch('./cars/cars.bin').then((r) => r.arrayBuffer()),
  ]);
  const [far, ...photos] = await Promise.all(['far', ...cards.map((f) => f.name)].map((n) => loadTextureFile(`../cars/${n}`)));
  return { cards, meshes: openMeshes(cards, b), photos, far: far! };
}

/** Where a model's wheels touch, lengthwise: front and rear. */
export function axles(g: BufferGeometry): [number, number] {
  const p = g.getAttribute('position'),
    v: [number[], number[]] = [[], []];
  for (let i = 0; i < p.count; i++) if (p.getY(i) < 0.03) v[p.getZ(i) < 0 ? 0 : 1].push(p.getZ(i));
  return v.map((q) => q.sort((a, b) => a - b)[q.length >> 1] ?? 99) as [number, number];
}
function material(
  c: Commons,
  photo: Texture,
  reflection: Reflection | null,
  wheels: [number, number] = [99, 99],
  /** Blank ones: the painted ones are Spanish. */ plates: readonly [number, number, number] = [-9, -9, 0],
): Material {
  const m = inValley(new MeshLambertMaterial(), c, {
    keyName: reflection ? 'car-ultra' : 'car',
    uniforms: {
      tCar: { value: photo },
      uAxles: { value: new Vector2(...wheels) },
      uPlates: { value: new Vector3(...plates) },
      ...reflection?.uniforms,
    },
    vertex: [
      'attribute vec2 aUv; attribute float aClass; attribute vec3 aTint; varying vec2 vUvC; varying float vClass; varying vec3 vTint, vNorC, vLoc; varying float vSpin;',
      'vUvC = aUv; vClass = aClass; vSpin = step(3.0, aTint.r); vTint = aTint - 4.0 * vSpin; vLoc = position; vNorC = mat3(modelMatrix) * mat3(instanceMatrix) * normal;',
    ],
    fragment: `uniform sampler2D tCar; uniform vec2 uAxles; uniform vec3 uPlates; varying vec2 vUvC; varying float vClass; varying vec3 vTint, vNorC, vLoc; varying float vSpin;${reflection ? MIRROR : ''}
      // What is seen in the bodywork when there's no real reflection: sky above, hillsides on the horizon and asphalt below.
      vec3 surroundings(vec3 r) { vec3 sky = mix(vec3(0.56, 0.64, 0.72), vec3(0.20, 0.30, 0.44), smoothstep(0.0, 0.75, r.y)); vec2 q = r.xz / (max(r.y, 0.0) + 0.35);
        sky = mix(sky, vec3(0.80, 0.80, 0.78), 0.75 * smoothstep(0.46, 0.68, texture2D(uNoise, q * 0.13).r * 0.7 + texture2D(uNoise, q * 0.4).g * 0.3));
        return mix(mix(vec3(0.07, 0.07, 0.068), vec3(0.15, 0.17, 0.14), smoothstep(-0.12, 0.0, r.y)), sky, smoothstep(0.10, 0.34, r.y)); }`,
    // In the texture the paint is grey and the opacity says where it is: that way a model can be any color.
    color: `vec4 fCar = texture2D(tCar, vUvC);
      // When moving the spokes aren't seen: the rim is a blurred disc.
      if (vSpin > 0.5) { float q = min(distance(vLoc.zy, vec2(uAxles.x, 0.3)), distance(vLoc.zy, vec2(uAxles.y, 0.3))); fCar = mix(fCar, vec4(vec3(0.15 + 0.05 * sin(q * 70.0)), 0.0), (1.0 - smoothstep(0.17, 0.215, q)) * step(0.5, abs(vLoc.x))); }
      diffuseColor.rgb = fCar.rgb * mix(vec3(1.0), vTint / 0.604, clamp(fCar.a * 2.0 - 1.0, 0.0, 1.0));
      { float back = step(0.0, vLoc.z); vec2 q = abs(vec2(vLoc.x - back * uPlates.z, vLoc.y - mix(uPlates.x, uPlates.y, back)));
        if (q.x < 0.258 && q.y < 0.053 && abs(vLoc.z) > 1.5) diffuseColor.rgb = vec3(0.62) * (1.0 - 0.6 * step(0.247, q.x) - 0.6 * step(0.044, q.y) * step(q.x, 0.247)); }`,
    final: `if (vClass > 0.5) { vec3 V = normalize(vWorld - cameraPosition), N = normalize(vNorC), R = reflect(V, N); float friction = pow(1.0 - max(-dot(V, N), 0.0), 5.0);
        bool glass = vClass > 1.5 && vClass < 2.5, metal = vClass > 2.5; float f = glass ? 0.075 + 0.80 * friction : metal ? 0.10 + 0.40 * friction : 0.045 + 0.60 * friction; vec3 e = surroundings(R);
        ${reflection ? '{ vec3 s = mirror(R, glass ? 0.5 : metal ? 3.0 : 1.5); s = mix(s, vec3(dot(s, vec3(0.3, 0.6, 0.1))), glass ? 0.45 : 0.15); e = mix(e, s, uMirror); } // the glass is tinted: it cools less than the sky' : ''}
        gl_FragColor.rgb = gl_FragColor.rgb * (1.0 - f) + e * f + directLight.color * pow(max(dot(R, V_SOL), 0.0), metal ? 60.0 : 700.0) * (metal ? 0.12 : 0.9); }`,
  });
  m.shadowSide = DoubleSide;
  return m; // the car has no underside: with single-sided faces light would get in there
}

/** A moving car: whoever drives it changes its matrices every frame. */
export type Rolling = { m: Matrix4; p: Vector3; model: number; tint: Color; shadow: Matrix4 };
type Spot = { m: Matrix4; p: Vector3; model: number; tint: Color; shadow: Matrix4 };
const UP = new Vector3(0, 1, 0),
  NOBODY: Spot[] = [];
export class Cars {
  readonly group = new Group();
  private chunks = new Map<string, Spot[]>();
  private parts: InstancedMesh[][] = [];
  private shadows: InstancedMesh;
  private materials: Material[];
  private before = new Vector3(1e9, 0, 0);
  private toward = new Vector3();
  private dirty = false;
  private fits = 64;
  private fixedOnes: number[][] = [];
  private fixShadows = 0;
  private hadPreviously = false;
  /** Those on the road. Appended after the parked ones, with no new draw calls. */
  rollingOnes: Rolling[] = [];
  /** Contact shadows of motorbikes and cyclists. */ stains: Matrix4[] = [];
  /** A car from the usual assignment, with its color. */
  one(k: number): Rolling & { width: number; extent: number } {
    const { model, color } = pick(this.models.cards, k, Infinity),
      f = this.models.cards[model]!;
    return { m: new Matrix4(), p: new Vector3(), model, tint: new Color(color), shadow: new Matrix4(), width: f.width, extent: f.extent };
  }
  /** From 0 to 1.5: brings detail switches closer or farther according to quality. */
  private detail = 1;
  constructor(
    private models: Models,
    private c: Commons,
    reflection: Reflection | null,
    /** Without the Spanish license plates. */ abroad = false,
  ) {
    this.group.name = 'cars';
    this.materials = [...models.photos, models.far].map((f, i) =>
      material(
        c,
        f,
        reflection,
        models.meshes[i] && axles(models.meshes[i]![0]!),
        abroad ? PLATES[models.cards[i]?.name ?? ''] : undefined,
      ),
    );
    const latest = this.materials.length - 1;
    this.parts = models.meshes.map((n, i) => n.map((g, k) => this.part(g, this.materials[k === 2 ? latest : i]!, this.fits)));
    this.shadows = this.ground(this.fits);
    this.group.add(this.shadows);
  }
  private part(g: BufferGeometry, m: Material, fits: number): InstancedMesh {
    const o = new InstancedMesh(g, m, fits);
    o.instanceMatrix.setUsage(DynamicDrawUsage);
    g.setAttribute('aTint', new InstancedBufferAttribute(new Float32Array(fits * 3), 3).setUsage(DynamicDrawUsage));
    o.frustumCulled = false;
    o.castShadow = o.receiveShadow = true;
    o.count = 0;
    o.name = 'cars';
    this.group.add(o);
    return o;
  }
  /** Contact shadow: the shadow map does not capture the darkness underneath. */
  private ground(fits: number): InstancedMesh {
    const m = inValley(
      new MeshLambertMaterial({
        color: 0x000000,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
      this.c,
      {
        keyName: 'car-ground',
        vertex: ['varying vec2 vSu; varying float vThin;', 'vSu = position.xz * 2.0; vThin = step(length(instanceMatrix[0].xyz), 1.0);'],
        fragment: 'varying vec2 vSu; varying float vThin;',
        color: `{ vec2 q = max(abs(vSu) - vec2(0.62, 0.80), 0.0) / vec2(0.38, 0.20); diffuseColor.a = mix(0.82 * pow(1.0 - min(length(q), 1.0), 1.6), 0.6 * pow(1.0 - min(length(vSu), 1.0), 0.9), vThin) * (1.0 - smoothstep(${SHADE * 0.6}.0, ${SHADE}.0, distance(vWorld, cameraPosition))); }`,
      },
    );
    this.materials.push(m);
    const o = new InstancedMesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), m, fits);
    o.instanceMatrix.setUsage(DynamicDrawUsage);
    o.frustumCulled = false;
    o.count = 0;
    o.renderOrder = 1;
    o.name = 'cars-ground';
    return o;
  }
  /** `height`: that of the terrain in world coordinates, so the car follows the street's slope. */
  put(keyName: string, things: readonly Thing[], height: (x: number, z: number) => number, plants: readonly (readonly P2[])[] = []): void {
    const boxes = plants.map(bounds),
      v = things.filter((c) => c.t === 'car' && !recessed(c, plants, boxes));
    if (!v.length) return;
    this.chunks.set(
      keyName,
      v.map((c) => {
        let free = Infinity;
        for (const o of v) if (o !== c) free = Math.min(free, Math.hypot(o.p[0] - c.p[0], o.p[2] - c.p[2]));
        const { model, color } = pick(this.models.cards, Number(c.k) || 0, free),
          f = this.models.cards[model]!,
          r = (c.r * Math.PI) / 180,
          dx = Math.sin(r),
          dz = -Math.cos(r),
          p = new Vector3(...c.p),
          h = (a: number, b: number) => height(p.x + dx * a - dz * b, p.z + dz * a + dx * b);
        const cap = (x: number, t: number) => (Number.isFinite(x) ? Math.max(-t, Math.min(t, x)) : 0),
          pitch = cap((h(2, 0) - h(-2, 0)) / 4, 0.16),
          roll = cap((h(0, 1.2) - h(0, -1.2)) / 2.4, 0.05);
        const q = new Quaternion()
            .setFromAxisAngle(UP, -r)
            .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.atan(pitch)))
            .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.atan(roll))),
          one = new Vector3(1, 1, 1);
        return {
          m: new Matrix4().compose(p, q, one),
          p,
          model,
          tint: new Color(color),
          shadow: new Matrix4().compose(
            new Vector3(0, 0.025, 0).applyQuaternion(q).add(p),
            q,
            new Vector3(f.width * 1.3, 1, f.extent * 1.12),
          ),
        };
      }),
    );
    this.dirty = true;
  }
  remove(keyName: string): void {
    if (this.chunks.delete(keyName)) this.dirty = true;
  }
  reach(detail: number): void {
    if (detail !== this.detail) {
      this.detail = detail;
      this.dirty = true;
    }
  }
  get howMany(): number {
    let n = 0;
    for (const v of this.chunks.values()) n += v.length;
    return n;
  }
  /** Distributes the cars among their levels. Those behind you use the lightest level: they only cast shadows and reflections. */
  refresh(eye: Vector3, looks: Vector3): void {
    this.distribute(eye, looks);
    if (this.rollingOnes.length || this.stains.length || this.hadPreviously) this.rollOn(eye);
  }
  private rollOn(eye: Vector3): void {
    const d = this.toward,
      count = this.fixedOnes.map((v) => [...v]);
    let ground = this.fixShadows;
    this.hadPreviously = this.rollingOnes.length + this.stains.length > 0;
    if (
      this.fixedOnes.some((v) => v.some((n) => n + this.rollingOnes.length > this.fits)) ||
      ground + this.rollingOnes.length + this.stains.length > this.fits
    ) {
      this.grow();
      this.distribute(eye, this.toward.clone().add(eye));
      this.rollOn(eye);
      return;
    }
    for (const c of this.rollingOnes) {
      const x = c.p.x - eye.x,
        z = c.p.z - eye.z,
        far = Math.hypot(x, c.p.y - eye.y, z),
        after = x * d.x + z * d.z < -6,
        k = after || far > REACH[1] * this.detail ? 2 : far > REACH[0] * this.detail ? 1 : 0,
        n = count[c.model]!,
        o = this.parts[c.model]![k]!;
      // An extra 4 in the color says the wheels are turning.
      o.setMatrixAt(n[k]!, c.m);
      (o.geometry.getAttribute('aTint') as InstancedBufferAttribute).setXYZ(n[k]!, c.tint.r + 4, c.tint.g + 4, c.tint.b + 4);
      n[k]!++;
      if (far < SHADE && !after) this.shadows.setMatrixAt(ground++, c.shadow);
    }
    for (const m of this.stains) this.shadows.setMatrixAt(ground++, m);
    this.parts.forEach((v, i) =>
      v.forEach((o, k) => {
        const from = this.fixedOnes[i]![k]!,
          n = count[i]![k]!;
        o.count = n;
        o.visible = n > 0;
        if (n > from)
          for (const [a, e] of [
            [o.instanceMatrix, 16],
            [o.geometry.getAttribute('aTint') as InstancedBufferAttribute, 3],
          ] as const) {
            a.addUpdateRange(from * e, (n - from) * e);
            a.needsUpdate = true;
          }
      }),
    );
    this.shadows.count = ground;
    this.shadows.visible = ground > 0;
    this.shadows.instanceMatrix.needsUpdate = true;
  }
  private distribute(eye: Vector3, looks: Vector3): void {
    const d = looks.clone().sub(eye).setY(0).normalize();
    if (!this.dirty && eye.distanceToSquared(this.before) < STEP * STEP && d.dot(this.toward) > 0.995) return;
    this.dirty = false;
    this.before.copy(eye);
    this.toward.copy(d);
    const count = this.parts.map(() => [0, 0, 0]);
    let ground = 0,
      missing = false;
    for (const v of this.chunks.values())
      for (const c of v.length ? v : NOBODY) {
        const x = c.p.x - eye.x,
          y = c.p.y - eye.y,
          z = c.p.z - eye.z,
          far = Math.hypot(x, y, z);
        if (far > FAR) continue;
        const after = x * d.x + z * d.z < -6,
          k = after || far > REACH[1] * this.detail ? 2 : far > REACH[0] * this.detail ? 1 : 0,
          n = count[c.model]!,
          o = this.parts[c.model]![k]!;
        if (n[k]! >= this.fits || ground >= this.fits) {
          missing = true;
          break;
        }
        o.setMatrixAt(n[k]!, c.m);
        (o.geometry.getAttribute('aTint') as InstancedBufferAttribute).setXYZ(n[k]!, c.tint.r, c.tint.g, c.tint.b);
        n[k]!++;
        if (far < SHADE && !after) this.shadows.setMatrixAt(ground++, c.shadow);
      }
    if (missing) {
      this.grow();
      this.distribute(eye, looks);
      return;
    }
    this.fixedOnes = count;
    this.fixShadows = ground;
    this.parts.forEach((v, i) =>
      v.forEach((o, k) => {
        const n = count[i]![k]!;
        o.count = n;
        o.visible = n > 0;
        if (!n) return;
        const t = o.geometry.getAttribute('aTint') as InstancedBufferAttribute;
        for (const [a, e] of [
          [o.instanceMatrix, 16],
          [t, 3],
        ] as const) {
          a.clearUpdateRanges();
          a.addUpdateRange(0, n * e);
          a.needsUpdate = true;
        }
      }),
    );
    this.shadows.count = ground;
    this.shadows.visible = ground > 0;
    this.shadows.instanceMatrix.needsUpdate = true;
  }
  /** A full parking lot does not fit in what was planned: the space is doubled. */
  private grow(): void {
    this.fits *= 2;
    this.dirty = true;
    const redo = (o: InstancedMesh, tint: boolean) => {
      o.instanceMatrix = new InstancedBufferAttribute(new Float32Array(this.fits * 16), 16).setUsage(DynamicDrawUsage);
      if (tint)
        o.geometry.setAttribute('aTint', new InstancedBufferAttribute(new Float32Array(this.fits * 3), 3).setUsage(DynamicDrawUsage));
    };
    this.parts.flat().forEach((o) => {
      o.dispose();
      redo(o, true);
    });
    this.shadows.dispose();
    redo(this.shadows, false);
  }
  closeUp(): void {
    this.parts.flat().forEach((o) => {
      o.geometry.dispose();
      o.dispose();
    });
    this.shadows.geometry.dispose();
    this.shadows.dispose();
    this.materials.forEach((m) => m.dispose());
    [...this.models.photos, this.models.far].forEach((t) => t.dispose());
    this.chunks.clear();
  }
}
