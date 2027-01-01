import { Bone, BufferAttribute, BufferGeometry, DetachedBindMode, Matrix4, Skeleton, SkinnedMesh, Sphere, Vector3 } from 'three';
import { C, color, v } from './parts';
import { polish } from './shine';
import fullBody from './rider.json';
import lightBody from './riderLight.json';

/** The rider: one mesh over a skeleton. The body, a MakeHuman one dressed for the road, is made by `app/tools/rider.py`, which has these same points.
 *  It is modeled seated with the cranks level, halfway through what each joint does: that is where bending distorts it least. */
export const THIGH = 0.425,
  CALF = 0.415,
  ARM = 0.27,
  FOREARM = 0.25;
export const PELVIS = v(0, 0.965, 0.215),
  HIP = (s: number) => v(s * 0.09, 0, 0),
  HAND = (s: number) => v(s * 0.205, 1.0, -0.435);
const LUMBAR = v(0, 1.045, 0.155),
  CHEST = v(0, 1.19, 0.02),
  NAPE = v(0, 1.405, -0.208),
  SKULL = v(0, 1.478, -0.258),
  SHOULDER = (s: number) => v(s * 0.178, 1.328, -0.172);
const X = v(1, 0, 0);

/** Two-bone joint: where the elbow or knee falls, bending towards `poleDir`. */
export function bend(a: Vector3, b: Vector3, l1: number, l2: number, poleDir: Vector3): Vector3 {
  const d = b.clone().sub(a),
    l = Math.min(l1 + l2 - 0.002, d.length()),
    k = (l1 * l1 - l2 * l2 + l * l) / (2 * l),
    h = Math.sqrt(Math.max(0, l1 * l1 - k * k));
  d.normalize();
  return a
    .clone()
    .addScaledVector(d, k)
    .addScaledVector(poleDir.clone().addScaledVector(d, -poleDir.dot(d)).normalize(), h);
}
const base = new Matrix4();
/** Puts a limb bone at a joint, looking down its -y at the next one. */
export function orient(o: Bone, from: Vector3, to: Vector3): void {
  const y = from.clone().sub(to).normalize(),
    z = X.clone().cross(y).normalize();
  o.position.copy(from);
  o.quaternion.setFromRotationMatrix(base.makeBasis(y.clone().cross(z), y, z));
}
/** Elbows: down and back, a little outward. The further out, the more it looks like carrying two buckets. */
export const elbowPole = (s: number, out = 0, back = 0): Vector3 => v(s * (0.3 + out), -0.85 + back, 0.42 + back);
export const kneePole = (s: number, out = 0): Vector3 => v(s * 0.04 + out, 0, -1);

export type Pair = readonly [left: Bone, right: Bone];
export type Bones = {
  pelvis: Bone;
  lumbar: Bone;
  chest: Bone;
  neck: Bone;
  head: Bone;
  thighs: Pair;
  calves: Pair;
  feet: Pair;
  arms: Pair;
  forearms: Pair;
  hands: Pair;
};

type Asset = { vertices: number; triangles: number; palette: string[]; data: string };
type Sheet = Record<'position' | 'normal' | 'color' | 'skinIndex' | 'skinWeight', BufferAttribute> & {
  index: BufferAttribute;
  front: number;
  shade: Uint8Array;
};
/** The bones in the order the file numbers them, left before right. */
const order = (b: Bones): Bone[] => [
  ...[b.pelvis, b.lumbar, b.chest, b.neck, b.head],
  ...[b.thighs, b.calves, b.feet, b.arms, b.forearms, b.hands].flat(),
];
const TRUNK = 5,
  /** Calves, feet and hands: all that the eyes see of the body. */ seen = new Set([7, 8, 9, 10, 15, 16]);
/** Opens the file of `app/tools/rider.py`: half a body, dressed and sitting with the cranks level. The other half is its mirror. */
function unfold(asset: Asset): Sheet {
  const raw = Uint8Array.from(atob(asset.data), (q) => q.charCodeAt(0)),
    n = asset.vertices,
    from = <A>(make: new (b: ArrayBuffer, at: number, many: number) => A, at: number, many: number) => new make(raw.buffer, at, many),
    p = from(Int16Array, 0, n * 3),
    normal = from(Int8Array, n * 6, n * 3),
    bones = from(Uint8Array, n * 9, n * 4),
    weights = from(Uint8Array, n * 13, n * 4),
    dark = from(Uint8Array, n * 17, n),
    tone = from(Uint8Array, n * 18, n),
    tris = new Uint16Array(raw.slice(n * 19).buffer),
    tints = asset.palette.map((k) => color(C[k as keyof typeof C])),
    P = new Float32Array(n * 6),
    N = new Int8Array(n * 6),
    K = new Float32Array(n * 6),
    I = new Uint8Array(n * 8),
    W = new Uint8Array(n * 8),
    shade = new Uint8Array(n * 2);
  for (const [at, x] of [
    [0, 1],
    [n, -1],
  ] as const)
    for (let i = 0; i < n; i++) {
      const o = (at + i) * 3,
        c = tints[tone[i]!]!;
      P.set([(x * p[i * 3]!) / 16000, p[i * 3 + 1]! / 16000, p[i * 3 + 2]! / 16000], o);
      N.set([x * normal[i * 3]!, normal[i * 3 + 1]!, normal[i * 3 + 2]!], o);
      K.set([c.r, c.g, c.b], o);
      shade[at + i] = dark[i]!;
      for (let j = 0; j < 4; j++) {
        const b = bones[i * 4 + j]!;
        // On the other side, the other bone of the pair.
        I[(at + i) * 4 + j] = x > 0 || b < TRUNK ? b : ((b - TRUNK) ^ 1) + TRUNK;
        W[(at + i) * 4 + j] = weights[i * 4 + j]!;
      }
    }
  const cover: number[] = [],
    rest: number[] = [];
  for (let i = 0; i < tris.length; i += 3) {
    const [a, b, c] = [tris[i]!, tris[i + 1]!, tris[i + 2]!];
    ([a, b, c].every((k) => seen.has(I[k * 4]!)) ? rest : cover).push(a, b, c, a + n, c + n, b + n);
  }
  return {
    position: new BufferAttribute(P, 3),
    normal: new BufferAttribute(N, 3, true),
    color: new BufferAttribute(K, 3),
    skinIndex: new BufferAttribute(I, 4),
    skinWeight: new BufferAttribute(W, 4, true),
    index: new BufferAttribute(new Uint16Array([...cover, ...rest]), 1),
    front: cover.length,
    shade,
  };
}
const sheets = new Map<Asset, Sheet>();
/** Every rider shares the shape; the colors are each one's own. Group 0 is what would cover the road from the eyes. */
function outfit(asset: Asset): BufferGeometry {
  let s = sheets.get(asset);
  if (!s) sheets.set(asset, (s = unfold(asset)));
  const g = new BufferGeometry();
  for (const k of ['position', 'normal', 'skinIndex', 'skinWeight'] as const) g.setAttribute(k, s[k]);
  g.setAttribute('color', s.color.clone());
  g.setIndex(s.index);
  g.addGroup(0, s.front, 0);
  g.addGroup(s.front, s.index.count - s.front, 1);
  g.boundingSphere = new Sphere(v(0, 0.95, -0.05), 1.15);
  g.userData.shade = s.shade;
  return g;
}

/** Mesh, skeleton and bones. `light`: half the triangles, for whoever is never seen up close. */
export function createBody(light = false): {
  geometry: BufferGeometry;
  skeleton: Skeleton;
  bones: Bones;
  shoulder(s: number): Vector3;
  settle(): void;
} {
  const bone = (at: Vector3, parent?: Bone, from?: Vector3) => {
      const b = new Bone();
      b.position.copy(at);
      if (parent) {
        b.position.sub(from!);
        parent.add(b);
      }
      return b;
    },
    // The bones hang from nothing: their matrices are the rider's own, and the same skeleton serves the reflection.
    root = new Bone(),
    pelvis = bone(PELVIS),
    lumbar = bone(LUMBAR, pelvis, PELVIS),
    chest = bone(CHEST, lumbar, LUMBAR),
    neckBone = bone(NAPE, chest, CHEST),
    headBone = bone(SKULL, neckBone, NAPE),
    pair = (): Pair => [new Bone(), new Bone()],
    bones: Bones = {
      pelvis,
      lumbar,
      chest,
      neck: neckBone,
      head: headBone,
      thighs: pair(),
      calves: pair(),
      feet: pair(),
      arms: pair(),
      forearms: pair(),
      hands: pair(),
    },
    limbs = [bones.thighs, bones.calves, bones.feet, bones.arms, bones.forearms, bones.hands].flat();
  root.add(pelvis, ...limbs);
  for (const [i, s] of [
    [0, -1],
    [1, 1],
  ] as const) {
    const hip = HIP(s).add(PELVIS),
      ankle = v(s * 0.112, 0.367, -0.005),
      knee = bend(hip, ankle, THIGH, CALF, kneePole(s)),
      shoulder = SHOULDER(s),
      hand = HAND(s),
      elbow = bend(shoulder, hand, ARM, FOREARM, elbowPole(s));
    orient(bones.thighs[i], hip, knee);
    orient(bones.calves[i], knee, ankle);
    bones.feet[i].position.copy(ankle);
    bones.feet[i].quaternion.setFromAxisAngle(X, -0.24);
    orient(bones.arms[i], shoulder, elbow);
    orient(bones.forearms[i], elbow, hand);
    bones.hands[i].position.copy(hand);
  }
  root.updateMatrixWorld(true);
  const geometry = polish(outfit(light ? (lightBody as Asset) : (fullBody as Asset))),
    skeleton = new Skeleton(order(bones));
  const local = [-1, 1].map((s) => SHOULDER(s).sub(CHEST));
  return {
    geometry,
    skeleton,
    bones,
    /** Where a shoulder is with the back as it is now. */
    shoulder(s) {
      pelvis.updateMatrixWorld(true);
      return local[s < 0 ? 0 : 1]!.clone().applyMatrix4(chest.matrixWorld);
    },
    settle: () => root.updateMatrixWorld(true),
  };
}
/** A mesh over that skeleton. It is measured by hand: three would take the box of the first pose for good. */
export function dressBones(
  geometry: BufferGeometry,
  skeleton: Skeleton,
  material: ConstructorParameters<typeof SkinnedMesh>[1],
): SkinnedMesh {
  const o = new SkinnedMesh(geometry, material);
  o.bindMode = DetachedBindMode;
  o.bind(skeleton, new Matrix4());
  o.boundingSphere = geometry.boundingSphere!.clone();
  return o;
}
