import {
  BufferGeometry,
  CanvasTexture,
  DataTexture,
  LinearFilter,
  Color,
  Group,
  Mesh,
  type Material,
  MeshBasicMaterial,
  PlaneGeometry,
  MeshStandardMaterial,
  Quaternion,
  type Skeleton,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  type Vector3,
} from 'three';
import {
  bend,
  createBody,
  dressBones,
  elbowPole,
  HAND,
  HIP,
  kneePole,
  orient,
  PELVIS,
  THIGH,
  CALF,
  ARM,
  FOREARM,
  type Bones,
} from './body';
import { bicycle, bottomBracket, CENTERLINE, CRANK, DOWN_HAND, FRONT_WHEEL, REAR_WHEEL, rearLight, WHEEL, wheel } from './bicycle';
import { inValley, type Commons } from './light';
import { C, color, v } from './parts';
import { SHINE } from './shine';

const PATCH = { width: 0.36, length: 1.5, z: (REAR_WHEEL + FRONT_WHEEL) / 2 };
const PEDAL_TO_ANKLE = v(0, 0.092, 0.098); // the cleat goes under the metatarsal

/** `ghost`: translucent and with no shadow. It first writes its depth and is then painted: that way the inner parts aren't seen. */
/** Clothing and bike in another color, so they don't all look the same. */
export type Clothing = Partial<Record<keyof typeof C, number>>;
function dress(g: BufferGeometry, clothing: Clothing): BufferGeometry {
  const c = g.getAttribute('color'),
    t = (Object.entries(clothing) as [keyof typeof C, number][]).map(
      ([k, h]) => [color(C[k]).toArray().map(Math.fround), color(h)] as const,
    );
  for (let i = 0; i < c.count; i++) {
    const q = t.find(([a]) => a[0] === c.getX(i) && a[1] === c.getY(i) && a[2] === c.getZ(i));
    if (q) c.setXYZ(i, q[1].r, q[1].g, q[1].b);
  }
  // Only then what is always in shadow: folds, the inside of the helmet, between the fingers.
  const shade: Uint8Array | undefined = g.userData.shade;
  if (shade)
    for (let i = 0; i < c.count; i++) for (let k = 0; k < 3; k++) c.setComponent(i, k, c.getComponent(i, k) * (1 - shade[i]! / 255));
  return g;
}
/** The dark patch under the tires. The sun's shadow starts a few centimeters away from them, and without this the bike floated. */
let patch: Mesh | null = null;
function contact(): Mesh {
  if (!patch) {
    const w = 32,
      h = 128,
      px = new Uint8Array(w * h * 4);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const x = ((i + 0.5) / w - 0.5) * PATCH.width,
          z = (0.5 - (j + 0.5) / h) * PATCH.length,
          tire = Math.max(...[REAR_WHEEL, FRONT_WHEEL].map((q) => Math.exp(-((x / 0.028) ** 2) - ((z - q + PATCH.z) / 0.085) ** 2))),
          fades = Math.max(0, 1 - (Math.abs(x) / (PATCH.width / 2)) ** 2) * Math.max(0, 1 - (Math.abs(z) / (PATCH.length / 2)) ** 4),
          body = 0.3 * Math.exp(-((x / 0.09) ** 2)) * fades;
        px[(j * w + i) * 4 + 3] = Math.round(255 * Math.min(1, 0.85 * tire + body));
      }
    const map = new DataTexture(px, w, h);
    map.magFilter = map.minFilter = LinearFilter;
    map.needsUpdate = true;
    patch = new Mesh(
      new PlaneGeometry(PATCH.width, PATCH.length).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -16 }),
    );
    patch.name = 'contact';
  }
  const o = patch.clone();
  o.position.set(0, -0.002, PATCH.z); // the asphalt is a little above the line of the route
  return o;
}
export type Pose = {
  /** 1, waves with the left hand */ greets?: number;
  /** 1, fist raised: has topped out or has passed their ghost */ celebrates?: number;
  /** 0 seated, 1 standing */ foot: number;
  /** 0 on the hoods, 0.5 low on the hoods with the forearms level, 1 on the drops with a flat back */ aero: number;
  /** 1, descending without pedaling: chin to the stem, hips back, knees in */ tuck?: number;
  /** Lean in the bend, in radians; positive, to the right. */ lean?: number;
};
export function createCyclist(
  shared: Commons,
  ghost = false,
  clothing: Clothing = {},
  /** Color of the light that outlines them, in space. */ rim?: { value: Color },
  /** For whoever is never seen up close: the body with half the triangles. */ light = ghost,
): {
  group: Group;
  /** In the rider's own space, not the world's. */ bones: Bones;
  move(meters: number, rpm: number, dt: number, pose?: Pose): void;
  firstOne(yes: boolean): void;
  markUp(yes: boolean): void;
} {
  const group = new Group();
  group.name = 'cyclist';
  const make = (op = {}) => new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, ...op }),
    mat = inValley(
      make(ghost ? { transparent: true, opacity: 0.62, depthWrite: false } : {}),
      shared,
      ghost
        ? {
            keyName: 'ghost',
            color: 'diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1))), vec3(0.45, 0.80, 1.0), 0.75) + 0.12;',
            final: 'gl_FragColor.rgb += vec3(0.10, 0.22, 0.30);',
          }
        : rim
          ? {
              ...SHINE,
              keyName: 'cyclist-rim',
              fragment: `${SHINE.fragment} uniform vec3 uRim;`,
              uniforms: { uRim: rim },
              final: 'gl_FragColor.rgb += uRim * pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.5) * 0.5;',
            }
          : { ...SHINE, keyName: 'cyclist-shine' },
    );
  const dressed = new Set<BufferGeometry>();
  // No color but in place: that way the shadow keeps the whole body.
  const nothing = make({ colorWrite: false, depthWrite: false }),
    nothing2 = make({ colorWrite: false });
  const mesh = (rawFile: BufferGeometry, where: Group = group, skeleton?: Skeleton) => {
    const g = dressed.has(rawFile) ? rawFile : dress(rawFile, clothing);
    dressed.add(g);
    const make = (m: MeshStandardMaterial) =>
        skeleton ? dressBones(g, skeleton, m) : new Mesh<BufferGeometry, Material | Material[]>(g, m),
      o = make(mat);
    o.castShadow = o.receiveShadow = !ghost;
    if (ghost) {
      const p = make(nothing2);
      p.renderOrder = 20;
      o.renderOrder = 21;
      o.add(p);
    }
    where.add(o);
    return o;
  };
  // The whole bike rocks when standing up; hands and feet follow it.
  const bike = new Group();
  group.add(bike);
  const detail = light ? 0.5 : 1;
  mesh(bicycle(detail), bike);
  const r = wheel(detail),
    wheels = [REAR_WHEEL, FRONT_WHEEL].map((z) => {
      const o = mesh(r, bike);
      o.position.set(0, WHEEL, z);
      return o;
    }),
    crank = mesh(bottomBracket(detail), bike);
  crank.position.copy(CENTERLINE);
  const under = ghost || rim ? null : contact();
  if (under) group.add(under);
  const illuminate = ghost ? null : rearLight(bike),
    { geometry, skeleton, bones, shoulder, settle } = createBody(light),
    skin = mesh(geometry, group, skeleton),
    withoutBody = [nothing, mat];
  const SIDES = [
    [0, -1],
    [1, 1],
  ] as const;
  let phase = 0.6,
    foot = 0,
    aero = 0,
    tuck = 0,
    lean = 0,
    /** 1, without pedaling */ coasts = 0,
    greets = 0,
    waves = 0,
    fist = 0;
  const DOWN = v(0, -1, 0),
    Q = new Quaternion(),
    tilted = new Quaternion(),
    X = v(1, 0, 0),
    Z = v(0, 0, 1);
  const place = () => {
    crank.rotation.x = -phase;
    const gentle = (t: number) => t * t * (3 - 2 * t),
      P = gentle(foot),
      low = gentle(Math.min(1, aero * 2)) * (1 - P),
      A = gentle(Math.max(0, aero * 2 - 1)) * (1 - P),
      K = gentle(tuck) * A,
      /** From one posture to the next: on the hoods, low on them, on the drops and tucked. */
      among = (high: number, level: number, drops: number, tucked: number) =>
        (high + (level - high) * low + (drops - level) * A + (tucked - drops) * K) * (1 - P),
      sway = Math.sin(phase);
    bike.rotation.z = -0.105 * P * sway;
    const onBike = (q: Vector3) => q.applyQuaternion(bike.quaternion);
    // Standing, the pelvis rises and moves forward, and bounces a little twice per revolution.
    const { pelvis, lumbar, chest, neck, head } = bones;
    pelvis.position.set(0.018 * P * sway, PELVIS.y + P * (0.058 - 0.012 * Math.cos(2 * phase)), PELVIS.z - 0.165 * P + 0.03 * K);
    // The hips rock with each leg and the chest turns the other way: the shoulders stay almost still.
    const rock = Math.sin(phase + 0.4),
      turn = sway * (0.02 + 0.045 * P);
    pelvis.quaternion
      .setFromAxisAngle(X, among(0.02, -0.07, -0.21, -0.25) - 0.02 * P)
      .multiply(Q.setFromAxisAngle(DOWN, turn))
      .multiply(Q.setFromAxisAngle(Z, rock * 0.026 + 0.05 * P * sway));
    // Down on the drops the back flattens from the waist; standing, it arches.
    lumbar.quaternion
      .setFromAxisAngle(X, among(0.05, -0.05, -0.15, -0.19))
      .multiply(Q.setFromAxisAngle(Z, -rock * 0.012 - 0.02 * P * sway - lean * 0.12));
    chest.quaternion
      .setFromAxisAngle(X, among(0.02, -0.04, -0.12, -0.16) + 0.02 * P)
      .multiply(Q.setFromAxisAngle(DOWN, -turn * 0.8))
      .multiply(Q.setFromAxisAngle(Z, -rock * 0.01 - 0.015 * P * sway - lean * 0.12));
    // Eyes on the road and level, whatever the back and the bike do.
    neck.quaternion.setFromAxisAngle(X, among(-0.03, 0.03, 0.1, 0.12)).multiply(Q.setFromAxisAngle(Z, -lean * 0.3));
    head.quaternion.setFromAxisAngle(X, among(-0.04, 0.08, 0.28, 0.38)).multiply(Q.setFromAxisAngle(Z, -lean * 0.3 - 0.015 * P * sway));
    for (const [i, s] of SIDES) {
      const a = phase + (s > 0 ? Math.PI : 0),
        pedal = v(s * 0.112, CENTERLINE.y + CRANK * Math.cos(a), CENTERLINE.z - CRANK * Math.sin(a)),
        tip = -0.24 - 0.17 * Math.cos(a + 0.5) - 0.1 * P, // the toe drops further on the upstroke
        foot = bones.feet[i];
      foot.quaternion.setFromAxisAngle(X, tip);
      const ankle = onBike(PEDAL_TO_ANKLE.clone().applyQuaternion(foot.quaternion).add(pedal));
      foot.quaternion.premultiply(bike.quaternion);
      foot.position.copy(ankle);
      // Coasting into a bend, the inside knee opens.
      const opens = coasts * Math.max(0, lean * s - 0.08) * 1.6,
        hip = HIP(s).applyQuaternion(pelvis.quaternion).add(pelvis.position),
        knee = bend(hip, ankle, THIGH, CALF, kneePole(s, s * (opens - 0.03 * A - 0.05 * K)));
      orient(bones.thighs[i], hip, knee);
      orient(bones.calves[i], knee, ankle);
    }
    const descends = v(0, (DOWN_HAND(1).y - HAND(1).y) * A, (DOWN_HAND(1).z - HAND(1).z) * A);
    for (const [i, s] of SIDES) {
      const from = shoulder(s),
        hand = HAND(s).add(descends),
        o = bones.hands[i];
      // On the drops the fist turns: thumb up and the wrist straight behind it. On the way down it goes around the bar.
      hand.x += s * (0.014 * A + 0.05 * Math.sin(A * Math.PI));
      o.quaternion
        .setFromAxisAngle(DOWN, s * 0.16 * A)
        .multiply(Q.setFromAxisAngle(X, 0.3 * A))
        .multiply(Q.setFromAxisAngle(Z, -s * 0.45 * A));
      let out = 0.12 * P;
      if (s < 0 && greets > 0.001) {
        const k = gentle(greets),
          goes = Math.sin(waves * 8.5) * (1 - 0.75 * fist),
          raised = v(-0.46 + 0.05 * goes + 0.05 * fist, 1.46 + (0.22 + 0.04 * Math.sin(waves * 11)) * fist, -0.4 + 0.02 * fist)
            .add(pelvis.position)
            .sub(PELVIS);
        hand.lerp(raised, k);
        hand.y += 0.05 * Math.sin(k * Math.PI);
        o.quaternion.slerp(Q.setFromAxisAngle(Z, 0.28 * goes).multiply(tilted.setFromAxisAngle(X, 1.45)), k);
        out += 0.5 * k;
        from.y += (0.02 + 0.03 * fist) * k;
      }
      onBike(hand);
      o.quaternion.premultiply(bike.quaternion);
      o.position.copy(hand);
      // Low, the shoulders close towards each other.
      from.x -= s * (0.012 * A + 0.006 * K);
      // The shoulder goes a little after a hand that is far away.
      const reach = hand.clone().sub(from),
        l = reach.length();
      from.addScaledVector(reach, Math.max(0, Math.min(0.035, (l - 0.455) * 0.6)) / l);
      const elbow = bend(from, hand, ARM, FOREARM, elbowPole(s, out - 0.14 * low, 0.35 * low));
      orient(bones.arms[i], from, elbow);
      orient(bones.forearms[i], elbow, hand);
    }
    settle();
  };
  place();
  let mark: Sprite | null = null;
  const putMark = () => {
    // the same size on screen at any distance: at 60 m the body can't be made out
    const c = document.createElement('canvas'),
      f = c.getContext('2d')!;
    c.width = c.height = 64;
    f.beginPath();
    f.moveTo(12, 14);
    f.lineTo(52, 14);
    f.lineTo(32, 48);
    f.closePath();
    f.lineJoin = 'round';
    f.lineWidth = 8;
    f.strokeStyle = '#10181a';
    f.stroke();
    f.fillStyle = ghost ? '#8fdcff' : '#d6ef4a';
    f.fill();
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace;
    const s = new Sprite(new SpriteMaterial({ map: t, sizeAttenuation: false, depthTest: false, toneMapped: false }));
    s.scale.setScalar(0.036);
    s.position.y = 2.05;
    s.renderOrder = 30;
    group.add(s);
    return s;
  };
  if (ghost) mark = putMark();
  return {
    group,
    bones,
    /** Created the first time it's needed. */ markUp(yes) {
      if (yes) mark ??= putMark();
      if (mark) mark.visible = yes;
    },
    /** From the eyes you see handlebar, hands and wheel: the rest would cover the road. */
    firstOne(yes) {
      skin.material = yes ? withoutBody : mat;
    },
    move(meters, rpm, dt, pose) {
      illuminate?.(meters, dt);
      wheels.forEach((o) => {
        o.rotation.x = -meters / WHEEL;
      });
      const k = 1 - Math.exp(-dt * 3.2),
        before = phase;
      if (pose) {
        foot += (pose.foot - foot) * k;
        // Going down on the bike takes its time: a second and a half.
        const slow = 1 - Math.exp(-dt * 2);
        aero += (pose.aero - aero) * slow;
        tuck += ((pose.tuck ?? 0) - tuck) * slow;
        const arm = Math.max(pose.greets ?? 0, pose.celebrates ?? 0);
        if (arm && greets < 0.05) fist = pose.celebrates ? 1 : 0;
        greets += Math.sign(arm - greets) * Math.min(Math.abs(arm - greets), dt * 2.6);
        waves = greets ? waves + dt : 0;
        lean += ((pose.lean ?? 0) - lean) * k;
        if (under) under.rotation.z = lean; // the patch stays flat on the road
      }
      if (rpm > 0) phase = (phase + (rpm / 60) * Math.PI * 2 * dt) % (Math.PI * 2);
      else if (pose) {
        // Without pedaling the feet end up level; in a bend, with the outside one down, which is the one that carries the weight.
        const turns = Math.PI * 2,
          wants = Math.abs(lean) > 0.1 ? (lean > 0 ? Math.PI : 0) : phase % turns < Math.PI ? Math.PI / 2 : Math.PI * 1.5,
          missing = ((((wants - phase + Math.PI) % turns) + turns) % turns) - Math.PI;
        phase = (phase + Math.sign(missing) * Math.min(Math.abs(missing), 1.6 * dt) + turns) % turns;
      }
      coasts += ((rpm > 0 ? 0 : 1) - coasts) * k;
      if (phase !== before || pose) place();
    },
  };
}
