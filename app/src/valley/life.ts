import { Group, Matrix4, Mesh, MeshStandardMaterial, SkinnedMesh, Quaternion, Vector3, type Object3D } from 'three';
import type { Rolling } from '../world/cars';
import type { World } from '../world/world';
import { readLife, Traffic, type Vehicle } from '../world/traffic';
import { Train } from '../world/train';
import { pointAt, type Route } from '../route/route';
import { createCyclist, type Clothing } from './cyclist';
import { inValley } from './light';
import { createMotorbike } from './motorbike';
import { Crouch, tilt } from './posture';
import { createCows } from './cows';

const OUTFITS: Clothing[] = [
  { jersey: 0xb23a2c, dark: 0x5e1a16, cream: 0xf0ece2, onFrame: 0x1c1d20, hull: 0x202225 },
  { jersey: 0x2f6f9f, dark: 0x173a57, cream: 0xf3f1ea, onFrame: 0xa9adb0, hull: 0xe9e9e4 },
];
const UP = new Vector3(0, 1, 0),
  SIDEWAYS = new Vector3(1, 0, 0),
  LENGTHWISE = new Vector3(0, 0, 1),
  ONE = new Vector3(1, 1, 1),
  /** Farther away, a cyclist is two pixels and twenty parts. */ BIKE_VIEW_RANGE = 280;
/** The closest thing, for the sound: meters, and from −1 (left) to 1 (right). */
export type Step = { d: number; side: number; force: number; kind: 'car' | 'motorbike'; id: number };

/** Cars, motorbikes, cyclists and train around the bike. */
export function createLife(route: Route, world: World, pickedOne = readLife()) {
  const traffic = new Traffic(route, pickedOne),
    group = new Group(),
    train =
      pickedOne === 'nothing' ? null : new Train(world.shared, () => world.tracksList(), Math.random, pickedOne === 'few' ? 380 : 150);
  group.name = 'life';
  const cows = pickedOne === 'nothing' ? null : createCows(route, world, pickedOne === 'few' ? 0.5 : 1);
  if (cows) group.add(cows.group);
  const mat = inValley(new MeshStandardMaterial({ vertexColors: true, roughness: 0.55 }), world.shared, { keyName: 'cyclist' });
  const bikes =
      pickedOne === 'nothing'
        ? []
        : OUTFITS.map((r) => ({ c: createCyclist(world.shared, false, r, undefined, true), crouch: new Crouch(), from: 0, m: 0 })),
    motorbikes =
      pickedOne === 'nothing'
        ? []
        : (
            [
              [0x9c2a20, 0xe4e4e0],
              [0x2a3f5c, 0x1c1e21],
            ] as const
          ).map(([a, b]) => {
            const o = new Mesh(createMotorbike(a, b), mat);
            o.castShadow = o.receiveShadow = true;
            return { o, from: 0 };
          });
  for (const { c } of bikes) {
    c.group.visible = false;
    group.add(c.group);
  }
  for (const { o } of motorbikes) {
    o.visible = false;
    group.add(o);
  }
  if (train) group.add(train.group);
  const loose: Matrix4[] = [],
    cars = new Map<number, Rolling & { width: number; extent: number }>(),
    q = new Quaternion(),
    q2 = new Quaternion(),
    high = new Vector3(),
    scale = new Vector3(),
    rider = new Vector3();
  const nobody: Step = { d: Infinity, side: 0, force: 0, kind: 'car', id: 0 };
  let step = nobody;
  /** Place and posture of each one on the roadway: follows the bend, the climb and its own change of side. */
  const put = (x: Vehicle, p: Vector3) => {
    const e = pointAt(route, x.s, x.lat),
      yaw = Math.atan2(x.vlat, Math.max(3, x.v)) * x.dir;
    p.set(e.x, e.y + 0.05, e.z);
    q.setFromAxisAngle(UP, -(e.heading + (x.dir < 0 ? Math.PI : 0) + yaw));
    q.multiply(q2.setFromAxisAngle(SIDEWAYS, Math.atan((e.slope * x.dir) / 100)));
  };
  const curve = (x: Vehicle) => {
    const a = pointAt(route, x.s - 5).heading,
      b = pointAt(route, x.s + 7).heading;
    return (Math.atan2(Math.sin(b - a), Math.cos(b - a)) / 12) * x.dir;
  };
  return {
    group,
    traffic,
    train,
    get step(): Step {
      return step;
    },
    get greeting(): boolean {
      return traffic.greeting;
    },
    /** What isn't reflected in Ultra: many parts for so little. */ get noReflection(): Object3D[] {
      return bikes.map((b) => b.c.group);
    },
    cows,
    restart(): void {
      traffic.restart();
      train?.restart();
      cows?.restart();
      cars.clear();
      world.cars.rollingOnes = [];
      world.cars.stains = [];
    },
    move(m: number, kmh: number, dt: number, where: Vector3, heading: number): void {
      if (pickedOne === 'nothing') return;
      rider.copy(where);
      cows?.move(m, where.x, where.z);
      const v = traffic.move(m, kmh, dt),
        aliveOnes = new Set(v.map((x) => x.id));
      for (const k of cars.keys()) if (!aliveOnes.has(k)) cars.delete(k);
      for (const b of bikes)
        if (b.from && !aliveOnes.has(b.from)) {
          b.from = 0;
          b.c.group.visible = false;
        }
      for (const b of motorbikes)
        if (b.from && !aliveOnes.has(b.from)) {
          b.from = 0;
          b.o.visible = false;
        }
      const items: Rolling[] = [],
        stains: Matrix4[] = [],
        stain = (o: Object3D, i: number, width: number, extent: number) => {
          const k = (loose[i] ??= new Matrix4());
          k.compose(high.set(0, 0.03, 0).add(o.position), q, scale.set(width, 1, extent));
          stains.push(k);
        };
      step = nobody;
      for (const x of v) {
        let p: Vector3;
        if (x.kind === 'car') {
          let c = cars.get(x.id);
          if (!c) cars.set(x.id, (c = world.cars.one(x.id * 31 + Math.floor(route.extent))));
          put(x, c.p);
          c.m.compose(c.p, q, ONE);
          c.shadow.compose(high.set(0, 0.03, 0).applyQuaternion(q).add(c.p), q, scale.set(c.width * 1.3, 1, c.extent * 1.12));
          items.push(c);
          p = c.p;
        } else if (x.kind === 'motorbike') {
          const b = motorbikes.find((o) => o.from === x.id) ?? motorbikes.find((o) => !o.from);
          if (!b) continue;
          b.from = x.id;
          b.o.visible = true;
          put(x, b.o.position);
          stain(b.o, motorbikes.indexOf(b), 0.75, 2.3);
          b.o.quaternion
            .copy(q)
            .multiply(q2.setFromAxisAngle(LENGTHWISE, -tilt(x.v * 3.6, curve(x)) - Math.max(-0.12, Math.min(0.12, x.vlat * x.dir * 0.08))));
          p = b.o.position;
        } else {
          const b = bikes.find((o) => o.from === x.id) ?? bikes.find((o) => !o.from);
          if (!b) continue;
          if (b.from !== x.id) {
            b.from = x.id;
            b.m = 0;
            b.crouch.release();
          }
          const g = b.c.group,
            d = Math.abs(x.s - m);
          g.visible = d < BIKE_VIEW_RANGE;
          if (!g.visible) continue;
          put(x, g.position);
          stain(g, 2 + bikes.indexOf(b), 0.3, 1.9);
          g.quaternion.copy(q).multiply(q2.setFromAxisAngle(LENGTHWISE, -tilt(x.v * 3.6, curve(x))));
          b.m += x.v * dt;
          const climbs = pointAt(route, x.s).slope * x.dir,
            pedals = climbs >= -5;
          b.c.move(b.m, pedals ? 82 - Math.max(0, climbs) * 2 : 0, dt, {
            foot: 0,
            ...b.crouch.watch(x.v * 3.6, pedals, dt),
            greets: x.greets ? 1 : 0,
          });
          continue;
        }
        const d = p.distanceTo(rider),
          f = Math.min(1, x.v / 14) * (x.kind === 'motorbike' ? 1.15 : 1);
        if (d < step.d) {
          const a = Math.atan2(p.x - rider.x, -(p.z - rider.z)) - heading;
          step = { d, side: Math.sin(a), force: f, kind: x.kind, id: x.id };
        }
      }
      world.cars.rollingOnes = items;
      world.cars.stains = stains;
      if (train) {
        const e = pointAt(route, m + 60);
        train.move(rider, e, dt);
      }
    },
    closeUp(): void {
      for (const { c } of bikes)
        c.group.traverse((o) => {
          if (o instanceof Mesh) {
            o.geometry.dispose();
            (o.material as MeshStandardMaterial).dispose();
            if (o instanceof SkinnedMesh) o.skeleton.dispose();
          }
        });
      for (const { o } of motorbikes) o.geometry.dispose();
      mat.dispose();
      train?.closeUp();
      cows?.closeUp();
    },
  };
}
