import { type Bone, DataTexture, type Group, type Mesh, SkinnedMesh, type Sprite, Vector2, Vector3 } from 'three';
import { expect, test } from 'vitest';
import { createCyclist, type Pose } from '../src/valley/cyclist';

const T = { value: new DataTexture() },
  shared = { uBackground: { value: 0 }, uNoise: T, uShade: T, uSide: { value: new Vector2(1, 1) }, uTime: { value: 0 } };
const wheels = (c: ReturnType<typeof createCyclist>) => c.group.children[0]!.children.slice(1, 3) as Mesh[];
const meshes = () => {
  const c = createCyclist(shared),
    l: Mesh[] = [];
  c.group.traverse((o) => {
    if ((o as Mesh).isMesh) l.push(o as Mesh);
  });
  return { c, l, b: c.bones };
};
const SIDES = [0, 1] as const,
  /** Where a bone of that length ends. */ tip = (o: Bone, length: number) => new Vector3(0, -length, 0).applyMatrix4(o.matrixWorld),
  at = (o: Bone) => new Vector3().setFromMatrixPosition(o.matrixWorld),
  SEATED = { foot: 0, aero: 0 },
  POSES: Pose[] = [
    SEATED,
    { foot: 0, aero: 0.5 },
    { foot: 0, aero: 1 },
    { foot: 0, aero: 1, tuck: 1 },
    { foot: 1, aero: 0 },
    { foot: 0, aero: 0, lean: 0.3 },
    { foot: 0, aero: 1, lean: -0.3 },
  ];
test('throughout the pedal stroke the leg reaches the pedal and the knee bends forward', () => {
  const { c, b } = meshes();
  for (let i = 0; i < 72; i++) {
    c.move(i, 60, 1 / 72);
    for (const k of SIDES) {
      const knee = tip(b.thighs[k], 0.425),
        foot = at(b.feet[k]);
      expect(knee.distanceTo(at(b.calves[k]))).toBeLessThan(0.003);
      expect(tip(b.calves[k], 0.415).distanceTo(foot)).toBeLessThan(0.006);
      expect(knee.z).toBeLessThan(at(b.thighs[k]).lerp(foot, 0.5).z);
      expect(foot.y).toBeGreaterThan(0.12);
    }
  }
});
test('without pedalling the legs stop and the wheels keep turning', () => {
  const { c, b } = meshes(),
    q = b.thighs[0].quaternion.clone(),
    r = wheels(c)[0]!.rotation.x;
  c.move(5, 0, 0.1);
  expect(b.thighs[0].quaternion.equals(q)).toBe(true);
  expect(wheels(c)[0]!.rotation.x).not.toBe(r);
});
test('measures what a person on a bike does and stays lightweight', () => {
  const { l } = meshes();
  let high = 0,
    tris = 0;
  for (const o of l) {
    const g = o.geometry;
    g.computeBoundingBox();
    tris += g.index!.count / 3;
    expect([...g.getAttribute('position').array].every(Number.isFinite)).toBe(true);
    high = Math.max(high, g.boundingBox!.max.y);
  }
  expect(high).toBeGreaterThan(1.6);
  expect(high).toBeLessThan(1.75);
  expect(tris).toBeLessThan(46500); // up to 22000 of them, the bike, and 24500 the body
  expect(l.length).toBeLessThan(7); // one for the whole body and one for the patch under the tires
  const body = l.find((o) => o instanceof SkinnedMesh)!.geometry.index!.count / 3,
    lighter = createCyclist(shared, false, {}, undefined, true).group.children.find((o) => o instanceof SkinnedMesh) as SkinnedMesh;
  expect(body).toBeLessThan(24500);
  expect(lighter.geometry.index!.count / 3).toBeLessThan(body * 0.55);
});
test('seated, tucked, standing or leaning, hands and feet never come off the bike', () => {
  for (const pose of POSES) {
    const { c, b } = meshes();
    for (let i = 0; i < 60; i++) c.move(i, 80, 0.1, pose);
    const bike = c.group.children[0]!,
      grip = pose.aero === 1 ? [0.212, 0.845, -0.395] : [0.205, 1.0, -0.435];
    for (let i = 0; i < 48; i++) {
      c.move(i, 60, 1 / 48, pose);
      c.group.updateMatrixWorld(true);
      for (const k of SIDES) {
        const hand = tip(b.forearms[k], 0.25),
          way = tip(b.arms[k], 1)
            .sub(at(b.arms[k]))
            .angleTo(tip(b.forearms[k], 1).sub(at(b.forearms[k])));
        expect(tip(b.arms[k], 0.27).distanceTo(at(b.forearms[k])), JSON.stringify(pose)).toBeLessThan(0.004);
        expect(
          hand.distanceTo(new Vector3((k ? 1 : -1) * grip[0]!, grip[1], grip[2]).applyMatrix4(bike.matrixWorld)),
          JSON.stringify(pose),
        ).toBeLessThan(
          0.018, // on the drops the wrist goes just outside the bar, so that the palm is on it
        );
        expect(way, JSON.stringify(pose)).toBeGreaterThan(0.25); // never a locked elbow
        expect(way, JSON.stringify(pose)).toBeLessThan(2.3);
        expect(tip(b.calves[k], 0.415).distanceTo(at(b.feet[k])), JSON.stringify(pose)).toBeLessThan(0.02);
      }
    }
  }
});
test('each posture is plainly lower than the one before, with the eyes on the road and the way down taking over a second', () => {
  const measure = (pose: Pose) => {
      const { c, b } = meshes();
      for (let i = 0; i < 80; i++) c.move(i, pose.tuck ? 0 : 80, 0.1, pose);
      const back = at(b.neck).sub(at(b.pelvis));
      return {
        back: (Math.atan2(back.y, -back.z) * 180) / Math.PI,
        head: at(b.head).y,
        looks: new Vector3(0, 0, -1).transformDirection(b.head.matrixWorld).y,
      };
    },
    [hoods, low, drops, tuck] = POSES.slice(0, 4).map(measure);
  expect(hoods!.back).toBeGreaterThan(44);
  expect(low!.back).toBeLessThan(hoods!.back - 8);
  expect(drops!.back).toBeLessThan(low!.back - 10);
  expect(drops!.back).toBeLessThan(28);
  expect(tuck!.back).toBeLessThan(drops!.back - 2);
  expect(drops!.head).toBeLessThan(hoods!.head - 0.15);
  for (const q of [hoods, low, drops, tuck]) expect(Math.abs(q!.looks)).toBeLessThan(0.2);
  const { c, b } = meshes(),
    fall = (s: number) => {
      for (let i = 0; i < s * 30; i++) c.move(i, 80, 1 / 30, { foot: 0, aero: 1 });
      return at(b.head).y;
    };
  for (let i = 0; i < 80; i++) c.move(i, 80, 0.1, SEATED);
  expect(fall(0.5)).toBeGreaterThan(drops!.head + 0.04);
  expect(fall(1.7)).toBeLessThan(drops!.head + 0.03);
});
test('the colors can be changed one by one, and the shape is shared between riders', () => {
  const body = (c: ReturnType<typeof createCyclist>) => (c.group.children.find((o) => o instanceof SkinnedMesh) as SkinnedMesh).geometry,
    a = body(createCyclist(shared)),
    z = body(createCyclist(shared, false, { jersey: 0x0000ff }));
  expect(z.getAttribute('position')).toBe(a.getAttribute('position'));
  let changed = 0,
    blue = 0;
  for (let i = 0; i < a.getAttribute('color').count; i++) {
    const [p, q] = [a, z].map((g) => new Vector3().fromBufferAttribute(g.getAttribute('color'), i));
    if (!p!.equals(q!)) changed++;
    if (q!.z > 0 && q!.x === 0 && q!.y === 0) blue++;
  }
  expect(changed).toBeGreaterThan(1500);
  expect(blue).toBe(changed);
});
test('elbows stay in: seated and tucked, barely wider than the shoulders', () => {
  for (const pose of POSES.slice(0, 4)) {
    const { c, b } = meshes();
    for (let i = 0; i < 90; i++) {
      c.move(i, 80, 0.05, pose);
      for (const k of SIDES) expect(Math.abs(at(b.forearms[k]).x)).toBeLessThan(0.27);
    }
  }
});
test('the skin follows the bones without tearing or stretching out of shape', () => {
  const p = new Vector3(),
    q = new Vector3();
  for (const pose of [...POSES, { foot: 0, aero: 0, greets: 1 }, { foot: 1, aero: 0, celebrates: 1 }]) {
    const { c, l } = meshes(),
      body = l.find((o) => o instanceof SkinnedMesh) as SkinnedMesh,
      g = body.geometry,
      idx = g.index!,
      weights = g.getAttribute('skinWeight');
    for (let i = 0; i < 60; i++) c.move(i, 80, 0.1, pose);
    for (let i = 0; i < weights.count; i += 7)
      expect(weights.getX(i) + weights.getY(i) + weights.getZ(i) + weights.getW(i)).toBeCloseTo(1, 4);
    let longest = 0; // how much an edge grows over its size at rest
    for (let i = 0; i < idx.count; i += 3) {
      const [a, z] = [idx.getX(i), idx.getX(i + 1)];
      body.getVertexPosition(a, p);
      body.getVertexPosition(z, q);
      expect(p.distanceTo(body.boundingSphere!.center)).toBeLessThan(body.boundingSphere!.radius);
      const stretched = p.distanceTo(q);
      p.fromBufferAttribute(g.getAttribute('position'), a);
      q.fromBufferAttribute(g.getAttribute('position'), z);
      longest = Math.max(longest, stretched - p.distanceTo(q));
    }
    expect(longest, JSON.stringify(pose)).toBeLessThan(pose.greets || pose.celebrates ? 0.045 : 0.03); // the armpit opens with the arm up
  }
});
test('without pedalling the feet end up level, and in a bend the outside one goes down', () => {
  const { c, b } = meshes(),
    coast = (pose: Pose) => {
      for (let i = 0; i < 80; i++) c.move(i, 0, 0.05, pose);
      return at(b.feet[0]).y - at(b.feet[1]).y;
    };
  expect(Math.abs(coast(SEATED))).toBeLessThan(0.03);
  expect(coast({ ...SEATED, lean: 0.25 })).toBeLessThan(-0.3);
  expect(coast({ ...SEATED, lean: -0.25 })).toBeGreaterThan(0.3);
  expect(Math.abs(coast(SEATED))).toBeLessThan(0.03);
});
test('a mirrored copy of the rider follows the same bones, on its own side', () => {
  const { c } = meshes(),
    copy = c.group.clone(true),
    of = (g: Group) => g.children.find((o) => o instanceof SkinnedMesh) as SkinnedMesh;
  copy.matrixAutoUpdate = false;
  copy.matrix.makeScale(1, -1, 1);
  c.move(1, 80, 0.3, POSES[4]);
  c.group.updateMatrixWorld(true);
  copy.updateMatrixWorld(true);
  const p = of(c.group).getVertexPosition(500, new Vector3()).applyMatrix4(of(c.group).matrixWorld),
    q = of(copy).getVertexPosition(500, new Vector3()).applyMatrix4(of(copy).matrixWorld);
  expect(q.distanceTo(p.multiply(new Vector3(1, -1, 1)))).toBeLessThan(1e-4);
});
test('the rear light blinks while moving, never fully off or above three flashes per second, and stays steady when stopped', () => {
  const c = createCyclist(shared),
    light = c.group.getObjectByName('light') as Sprite,
    shine = () => light.material.opacity,
    dt = 1 / 30;
  let m = 0;
  const ve: number[] = [];
  for (let i = 0; i < 120; i++) {
    m += 7 * dt;
    c.move(m, 80, dt);
    ve.push(shine());
  }
  const max = Math.max(...ve),
    min = Math.min(...ve),
    flashes = ve.filter((q, i) => i && q > max * 0.8 && ve[i - 1]! <= max * 0.8).length / 4;
  expect(min).toBeGreaterThan(0);
  expect(max).toBeGreaterThan(min * 2);
  expect(flashes).toBeGreaterThan(0.7);
  expect(flashes).toBeLessThanOrEqual(3);
  const idleState: number[] = [];
  for (let i = 0; i < 90; i++) {
    c.move(m, 0, dt);
    if (i > 15) idleState.push(shine());
  }
  expect(new Set(idleState).size).toBe(1);
  expect(idleState[0]).toBeGreaterThan(min);
});
