import {
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
  type BufferGeometry,
} from 'three';
import type { World } from '../world/world';
import { EVERY_HERD, herd, type Cow } from '../world/herd';
import type { Route } from '../route/route';
import { Part } from './parts';
import { inValley } from './light';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
/** A mountain beef breed: chestnut, with dark extremities, pale muzzle and lyre-shaped horns. Faces -z and measures 1.35 m at the withers. */
const T = { layer: 0x80583a, spine: 0x6f4a30, dark: 0x34241a, belly: 0x9a7552, muzzle: 0xb9a68c, black: 0x17120f, horns: 0xcfc4a6 };
export function cow(pose: Cow['pose']): BufferGeometry {
  const p = new Part(),
    y = pose === 'lying' ? -0.6 : 0,
    skin = (t: number, g: number) => (Math.sin(g) < -0.72 ? T.belly : Math.sin(g) > 0.86 ? T.spine : t > 0.93 ? T.dark : T.layer);
  p.sleeveMesh(
    [
      [v(0, 1.12 + y, 0.93), 0.07, 0.1],
      [v(0, 1.07 + y, 0.83), 0.23, 0.27],
      [v(0, 1.02 + y, 0.5), 0.29, 0.33],
      [v(0, 0.97 + y, 0.08), 0.34, 0.375],
      [v(0, 0.99 + y, -0.36), 0.3, 0.36],
      [v(0, 1.04 + y, -0.7), 0.22, 0.31],
      [v(0, 1.06 + y, -0.88), 0.13, 0.19],
    ],
    (t, g) => skin(t, g),
    14,
    3,
  );
  const descends = pose === 'foliageMass',
    crossMark = v(0, 1.1 + y, -0.7),
    nape = descends ? v(0, 0.64, -1.34) : v(0, 1.42 + y * 0.8, -1.17),
    middle = descends ? v(0, 0.9, -1.06) : v(0, 1.29 + y * 0.9, -0.98),
    snout = descends ? v(0, 0.12, -1.66) : v(0, 1.14 + y * 0.8, -1.56),
    face = nape
      .clone()
      .lerp(snout, 0.5)
      .add(descends ? v(0, 0, -0.03) : v(0, 0.02, 0));
  p.sleeveMesh(
    [
      [crossMark, 0.17, 0.27],
      [middle, 0.105, 0.2],
      [nape, 0.075, 0.115],
    ],
    (t, g) => (Math.sin(g) > 0.8 ? T.spine : t > 0.7 ? T.dark : T.layer),
    12,
    3,
  );
  p.sleeveMesh(
    [
      [nape.clone().add(descends ? v(0, 0.1, 0.02) : v(0, 0.02, 0.1)), 0.08, 0.07],
      [nape, 0.135, 0.13],
      [face, 0.105, 0.115],
      [nape.clone().lerp(snout, 0.8), 0.072, 0.078],
      [nape.clone().lerp(snout, 0.93), 0.092, 0.075],
      [snout, 0.07, 0.045],
    ],
    (t) => (t > 0.86 ? T.black : t > 0.7 ? T.muzzle : t < 0.42 ? T.dark : T.layer),
    12,
    3,
  );
  const high = descends ? v(0, 0.1, -0.06) : v(0, 0.12, 0.02);
  for (const s of [-1, 1]) {
    const root = nape
      .clone()
      .add(v(s * 0.075, 0, 0))
      .addScaledVector(high, 0.55);
    p.sleeveMesh(
      [
        [root, 0.026, 0.026],
        [root.clone().add(v(s * 0.13, 0.03, -0.02)), 0.022, 0.022],
        [root.clone().add(v(s * 0.2, 0.13, -0.05)), 0.014, 0.014],
        [root.clone().add(v(s * 0.17, 0.25, -0.05)), 0.005, 0.005],
      ],
      (t) => (t > 0.8 ? T.black : T.horns),
      6,
      2,
    );
    const ear = nape.clone().add(v(s * 0.1, 0, 0.01));
    p.sleeveMesh(
      [
        [ear, 0.02, 0.03],
        [ear.clone().add(v(s * 0.1, -0.02, 0.02)), 0.018, 0.055],
        [ear.clone().add(v(s * 0.19, -0.05, 0.03)), 0.006, 0.015],
      ],
      () => T.dark,
      6,
      2,
    );
    for (const [z, rear] of [
      [0.66, true],
      [-0.56, false],
    ] as const) {
      if (pose === 'lying') {
        const q = rear ? 0.45 : -0.62;
        p.sleeveMesh(
          [
            [v(s * 0.22, 0.34, q), 0.1, 0.16],
            [v(s * 0.33, 0.16, q - 0.18), 0.075, 0.08],
            [v(s * 0.3, 0.08, q + (rear ? -0.42 : 0.12)), 0.045, 0.045],
          ],
          (t) => (t > 0.6 ? T.dark : T.layer),
          8,
          2,
        );
        continue;
      }
      const gives = pose === 'foliageMass' ? s * 0.09 * (rear ? -1 : 1) : 0,
        x = s * (rear ? 0.17 : 0.15);
      p.sleeveMesh(
        [
          [v(x, 0.92, z), 0.11, rear ? 0.19 : 0.13],
          [v(x, 0.66, z + (rear ? 0.02 : 0)), 0.075, rear ? 0.12 : 0.085],
          [v(x, 0.42, z + (rear ? 0.09 : 0.01) + gives * 0.5), 0.048, 0.055],
          [v(x, 0.13, z + (rear ? 0.04 : 0) + gives), 0.036, 0.04],
          [v(x, 0.0, z - 0.02 + gives), 0.052, 0.062],
        ],
        (t) => (t > 0.88 ? T.black : t > 0.52 ? T.dark : T.layer),
        8,
        2,
      );
    }
  }
  p.sleeveMesh(
    [
      [v(0, 1.22 + y, 0.9), 0.025, 0.03],
      [v(0, 1.05 + y, 1.01), 0.02, 0.02],
      [v(0.02, Math.max(0.12, 0.62 + y), 1.0), 0.014, 0.014],
      [v(0.03, Math.max(0.05, 0.42 + y), 0.99), 0.035, 0.035],
      [v(0.03, Math.max(0.03, 0.28 + y), 0.99), 0.008, 0.008],
    ],
    (t) => (t > 0.6 ? T.dark : T.layer),
    6,
    2,
  );
  if (pose !== 'lying')
    p.sleeveMesh(
      [
        [v(0, 0.7, 0.44), 0.1, 0.12],
        [v(0, 0.6, 0.43), 0.11, 0.13],
        [v(0, 0.53, 0.42), 0.05, 0.06],
      ],
      () => T.muzzle,
      8,
      2,
    );
  return p.geo();
}

const VIEW_SPAN = 260,
  AHEAD = 620,
  BACK = 160,
  POSES = ['foliageMass', 'looks', 'lying'] as const,
  SLOT_AT = 24;
/** The herds near the bike. Standing still, so they're only rebuilt on advancing: three draw calls at most, and none where there's no meadow. */
export function createCows(route: Route, world: World, portion: number) {
  const group = new Group(),
    mat = inValley(new MeshLambertMaterial({ vertexColors: true }), world.shared, { keyName: 'cow' }),
    doneItems = new Map<number, Cow[]>(),
    m4 = new Matrix4(),
    q = new Quaternion(),
    above = v(0, 1, 0),
    c = new Color();
  group.name = 'cows';
  let last = -1e9;
  const meshes = POSES.map((k) => {
    const o = new InstancedMesh(cow(k), mat, SLOT_AT);
    o.instanceMatrix.setUsage(DynamicDrawUsage);
    o.setColorAt(0, c.set(0xffffff));
    o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false;
    o.count = 0;
    o.name = 'cows';
    group.add(o);
    return o;
  });
  return {
    group,
    get howManyF(): number {
      return meshes.reduce((s, o) => s + o.count, 0);
    },
    /** `x`, `z`: the bike. */
    move(m: number, x: number, z: number): void {
      if (Math.abs(m - last) < 12) return;
      last = m;
      for (let k = Math.max(0, Math.floor((m - BACK) / EVERY_HERD)); k * EVERY_HERD < Math.min(route.extent, m + AHEAD); k++)
        if (!doneItems.has(k)) {
          const p = herdReady(k);
          if (p) doneItems.set(k, p);
        }
      for (const k of doneItems.keys()) if ((k + 2) * EVERY_HERD < m - BACK || (k - 1) * EVERY_HERD > m + AHEAD) doneItems.delete(k);
      const n = [0, 0, 0];
      for (const l of doneItems.values())
        for (const w of l) {
          if (Math.hypot(w.x - x, w.z - z) > VIEW_SPAN) continue;
          const i = POSES.indexOf(w.pose),
            o = meshes[i]!;
          if (n[i]! >= SLOT_AT) continue;
          o.setMatrixAt(
            n[i]!,
            m4.compose(v(w.x, w.y - 0.03, w.z), q.setFromAxisAngle(above, w.spin), v(w.sizeScale, w.sizeScale, w.sizeScale)),
          );
          const t = 0.7 + 0.55 * w.tone;
          o.setColorAt(n[i]!, c.setRGB(t, t * (0.94 + 0.08 * w.tone), t * (0.92 + 0.12 * w.tone)));
          n[i]!++;
        }
      meshes.forEach((o, i) => {
        o.count = n[i]!;
        o.visible = n[i]! > 0;
        o.instanceMatrix.needsUpdate = true;
        o.instanceColor!.needsUpdate = true;
      });
    },
    restart(): void {
      last = -1e9;
      doneItems.clear();
    },
    closeUp(): void {
      for (const o of meshes) {
        o.geometry.dispose();
        o.dispose();
      }
      mat.dispose();
    },
  };
  /** Null if its terrain hasn't arrived yet: tried again later. */
  function herdReady(k: number): Cow[] | null {
    const s = Math.min(route.extent, (k + 0.5) * EVERY_HERD),
      e = route.centerline,
      i = Math.min(e.length / 5 - 1, Math.round(s / route.step)) * 5;
    for (const [a, b] of [
      [0, 0],
      [200, 200],
      [-200, 200],
      [200, -200],
      [-200, -200],
    ] as const)
      if (!Number.isFinite(world.height(e[i]! + a, e[i + 2]! + b))) return null;
    return herd(route, k, world, portion);
  }
}
