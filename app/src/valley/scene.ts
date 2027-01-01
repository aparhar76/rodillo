import { t } from '../i18n';
import {
  CustomToneMapping,
  DirectionalLight,
  HemisphereLight,
  InstancedMesh,
  Mesh,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  Quaternion,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { loadCars } from '../world/cars';
import { World } from '../world/world';
import { emptyLife, SpaceWorld } from '../space/world';
import { lane, pointAt, type Read, type Route } from '../route/route';
import { createAmbience } from './ambience';
import { WITH_MARK, shadowFrame, clearUp, Drone, levelOut } from './camera';
import { createCyclist } from './cyclist';
import { climbList } from '../workout/climbs';
import { readJersey, JERSEYS } from './jerseys';
import { tilt, Achievements, Posture } from './posture';
import { createWind, force } from './wind';
import { createLife } from './life';
import { Horn, withRadar, Radar } from './radar';
import { createRoadSigns } from './roadSigns';
import { createSky, createNoise, LUZ, setTones, SPACE_LIGHT, SUN } from './light';
import { loadTextures } from './materials';
import { createMinimap } from './minimap';
import { STAIRS, type Level } from '../metrics/quality';
import { createReflection } from './reflection';

/** `ghost`: meter the other one is at, if there is one. */
export type Motion = {
  m: number;
  kmh: number;
  rpm: number;
  dt: number;
  firstOne: boolean;
  /** Height of the drone in meters, if looking from it. */ drone?: number | null;
  ghost?: number | null;
  /** From 1, high camera looking at the rider to one side of the screen, to 0, the usual one. */ presents?: number;
  /** For the posture: watts and FTP. */ effort?: { watts: number; ftp: number } | null;
};
export interface SceneView {
  world: World | SpaceWorld;
  life: ReturnType<typeof createLife> | ReturnType<typeof emptyLife>;
  cameraRig: PerspectiveCamera;
  place(x: Motion): void;
  draw(): { calls: number; triangles: number };
  /** Takes the scenery to another point. Finishes when what's nearby is in place. */
  goTo(m: number): Promise<void>;
  sharpness(v: number): void;
  quality(q: Level): void;
  sound(yes: boolean): void;
  closeUp(): void;
}
const drawFailure = () => t('valley.drawFailure');
const UP = new Vector3(0, 1, 0),
  /** How far the detailed cars reach: more in Ultra, less when it's lowered. */ carDetail = (q: Level) => (q.ultra ? 1.5 : q.trees);

type Options = {
  sharpness?: number;
  /** The quality it is built with. Ultra can't be turned on afterwards: it changes the materials. */ level?: Level;
  sound?: boolean;
  start?: number;
  alive?: () => boolean;
};
let tail: Promise<unknown> = Promise.resolve();
/** They are created one at a time: two scenes at once don't fit on the iPad. If whoever asked for it is gone, it's cancelled at the next step. */
export function createScene(
  drawingArea: HTMLCanvasElement,
  mapView: HTMLCanvasElement,
  route: Route,
  read: Read,
  op: Options = {},
): Promise<SceneView> {
  const goesOn = () => {
      if (op.alive && !op.alive()) throw new Error('cancelled');
    },
    turnNo = tail.then(async () => {
      goesOn();
      const leftovers: (() => void)[] = [];
      try {
        return await mount(drawingArea, mapView, route, read, op, goesOn, leftovers);
      } catch (e) {
        leftovers.reverse().forEach((f) => {
          try {
            f();
          } catch {
            /* the rest is closed all the same */
          }
        });
        throw e;
      }
    });
  tail = turnNo.catch(() => {});
  return turnNo;
}
async function mount(
  drawingArea: HTMLCanvasElement,
  mapView: HTMLCanvasElement,
  route: Route,
  read: Read,
  op: Options,
  goesOn: () => void,
  leftovers: (() => void)[],
): Promise<SceneView> {
  const renderer = new WebGLRenderer({ canvas: drawingArea, antialias: true, powerPreference: 'high-performance' });
  leftovers.push(() => {
    renderer.dispose();
    renderer.forceContextLoss();
  });
  let broken = false;
  renderer.debug.onShaderError = (gl, program, v, f) => {
    broken = true;
    console.error(gl.getProgramInfoLog(program), gl.getShaderInfoLog(v), gl.getShaderInfoLog(f));
  };
  const light = route.world ? SPACE_LIGHT : LUZ;
  setTones(light);
  renderer.toneMapping = CustomToneMapping;
  renderer.toneMappingExposure = light.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  let level = op.level ?? STAIRS[0]!,
    scale = op.sharpness ?? level.sharpness;
  const scene = new Scene(),
    cameraRig = new PerspectiveCamera(58, 1, 0.12, 9000);
  const sun = new DirectionalLight(light.sun, light.sunStrength);
  sun.castShadow = true;
  sun.shadow.mapSize.set(level.shadow.points, level.shadow.points);
  sun.shadow.normalBias = 0.06;
  sun.shadow.bias = -0.0004;
  sun.shadow.radius = 2;
  Object.assign(sun.shadow.camera, { left: -42, right: 42, top: 42, bottom: -42, near: 1, far: 320 });
  if (!route.world) scene.add(new HemisphereLight(LUZ.sky, LUZ.ground, LUZ.skyStrength));
  scene.add(sun, sun.target);
  let resized = () => {};
  const measure = () => {
    renderer.setPixelRatio(Math.min(scale, devicePixelRatio));
    renderer.setSize(innerWidth, innerHeight, false);
    cameraRig.aspect = innerWidth / innerHeight;
    cameraRig.updateProjectionMatrix();
    resized();
  };
  addEventListener('resize', measure);
  leftovers.push(() => removeEventListener('resize', measure));
  measure();
  const shared = { uBackground: { value: pointAt(route, op.start ?? 0).y }, uNoise: { value: createNoise() }, uTime: { value: 0 } };
  const reflection = level.ultra && !route.world ? createReflection(renderer) : null;
  const onEarth = async () => {
    const [textures, cars] = await Promise.all([loadTextures(), loadCars()]);
    if (reflection) {
      leftovers.push(() => reflection.closeUp());
      Object.values(textures).forEach((t) => {
        t.anisotropy = 16;
      });
    }
    goesOn();
    return World.open(route, read, renderer, scene, textures, shared, cars, reflection);
  };
  const space = route.world ? new SpaceWorld(route, renderer, scene, shared, sun, (what) => ambience.toy(what)) : null,
    earth = space ? null : await onEarth(),
    world: World | SpaceWorld = space ?? earth!;
  world.cars.reach(carDetail(level));
  if (space) resized = () => space.resize();
  leftovers.push(() => world.closeUp());
  goesOn();
  const cyclist = createCyclist(world.shared, false, JERSEYS[readJersey()].clothing, space?.rim),
    achievements = new Achievements(climbList(route).map((q) => q.until));
  scene.add(cyclist.group);
  if (space) space.reflect(cyclist.group);
  else scene.add(createSky(world.shared));
  const focusArea = new Vector3(),
    noReflection = () => [
      cyclist.group,
      world.vegetation.group,
      ...(roadSigns ? [roadSigns.group] : []),
      ...(other ? [other.group] : []),
      ...life.noReflection,
    ];
  const horn = new Horn(),
    radar = withRadar() ? new Radar() : null,
    roadSigns = earth && createRoadSigns(route, earth);
  if (roadSigns) scene.add(roadSigns.group);
  const life = earth ? createLife(route, earth) : emptyLife();
  scene.add(life.group);
  leftovers.push(() => life.closeUp());
  let other: ReturnType<typeof createCyclist> | null = null,
    subsection = 0;
  const flatPlane = createMinimap(mapView, route, world),
    ambience = createAmbience(op.sound ?? false, !!space);
  leftovers.push(() => ambience.closeUp());
  const eye = new Vector3(),
    looks = new Vector3(),
    spin = new Quaternion(),
    raised = new Vector3(),
    descends = new Vector3();
  const posture = new Posture(),
    wind = createWind(cyclist.group),
    calmRide = matchMedia('(prefers-reduced-motion: reduce)').matches;
  leftovers.push(() => wind.closeUp());
  let roll = 0,
    quickness = 0,
    run = false;
  let sinceNotice = 1,
    clock = 0;
  const overhang = new Drone(),
    where = new Vector3(1e9, 0, 0);
  let minimum = -Infinity,
    onFrame = 42;

  /** Point on the lane, also a little before the start and after the end. */
  const en = (m: number, side = 0) => {
    const p = pointAt(route, m, lane(route, m) + side),
      f = m < 0 ? m : m > route.extent ? m - route.extent : 0;
    return new Vector3(p.x + Math.sin(p.heading) * f, p.y, p.z - Math.cos(p.heading) * f);
  };
  const closeUp = () => {
    removeEventListener('resize', measure);
    ambience.closeUp();
    life.closeUp();
    world.closeUp();
    flatPlane.emptyOut();
    roadSigns?.closeUp();
    wind.closeUp();
    reflection?.closeUp();
    renderer.dispose();
    renderer.forceContextLoss();
  };
  const rider: SceneView = {
    world,
    life,
    cameraRig,
    place({ m, kmh, rpm, dt, firstOne, drone = null, ghost = null, presents = 0, effort = null }) {
      if (ghost !== null && Math.abs(ghost - m) < 700) {
        if (!other) {
          other = createCyclist(world.shared, true);
          scene.add(other.group);
        }
        // When they ride together it moves to the left, so they don't cover each other.
        subsection += ((Math.abs(ghost - m) < 12 ? 1.05 : 0) - subsection) * Math.min(1, dt * 2);
        const q = pointAt(route, ghost, lane(route, ghost) - subsection),
          g = other.group;
        g.visible = true;
        g.position.set(q.x, q.y + 0.02, q.z);
        g.quaternion.setFromAxisAngle(UP, -q.heading);
        g.rotateX(Math.atan(q.slope / 100));
        other.move(ghost, kmh > 0 ? 82 : 0, dt);
      } else if (other) other.group.visible = false;
      const p = pointAt(route, m, lane(route, m)),
        c = cyclist.group;
      clock += dt;
      const spinM =
        Math.atan2(
          Math.sin(pointAt(route, m + 7).heading - pointAt(route, m - 3).heading),
          Math.cos(pointAt(route, m + 7).heading - pointAt(route, m - 3).heading),
        ) / 10;
      roll += (tilt(kmh, spinM) - roll) * (1 - Math.exp(-dt * 2.5));
      quickness += (kmh - quickness) * (1 - Math.exp(-dt * 1.2));
      c.position.set(p.x, p.y + 0.02, p.z);
      c.quaternion.copy(spin.setFromAxisAngle(UP, -p.heading));
      c.rotateX(Math.atan(p.slope / 100));
      c.rotateZ(-roll);
      cyclist.move(
        m,
        rpm,
        dt,
        effort
          ? {
              ...posture.watch({ kmh, rpm, gradient: p.slope, ...effort }, dt),
              lean: roll,
              greets: life.greeting && kmh > 5 && !firstOne ? 1 : 0,
              celebrates: achievements.watch(m, kmh, ghost === null ? null : ghost - m, dt) && !firstOne ? 1 : 0,
            }
          : (achievements.release(), { ...posture.release(), greets: life.greeting && kmh > 5 && !firstOne ? 1 : 0 }),
      );
      cyclist.firstOne(firstOne);
      space?.ride(m, kmh, dt, c);
      wind.move(calmRide ? 0 : kmh, dt);
      if (firstOne) {
        // rider's eyes, with a minimal sway in time with the pedaling
        eye
          .set(Math.sin((clock * rpm * Math.PI * 2) / 60) * 0.012, 1.56, 0.42)
          .applyQuaternion(c.quaternion)
          .add(c.position);
        looks.copy(en(m + 16, -0.2));
        looks.y += 0.35 - levelOut(looks.y - p.y, 16, true);
      } else {
        eye.copy(en(m - 5.6, -0.25));
        const ground = eye.y;
        eye.y = Math.max(eye.y + 2.25, world.height(eye.x, eye.z) + 1.4);
        looks.copy(en(m + 9, -0.5));
        looks.y += 1.25 - levelOut(looks.y - ground, 14.6);
      }
      cyclist.markUp(false);
      let high = 0;
      if (!firstOne && (drone !== null || !overhang.outside)) {
        // takes off from the usual camera and lands in it
        const v = overhang.move(
          { x: p.x, y: p.y, z: p.z, heading: p.heading },
          drone,
          dt,
          (x, z) => {
            if (Math.hypot(x - where.x, z - where.z) > 3) {
              where.set(x, 0, z);
              minimum = clearUp(p, { x, z }, world.covers(p, { x, z }));
            }
            return minimum;
          },
          calmRide,
        );
        high = overhang.weight;
        eye.lerp(raised.copy(v.eye), high);
        looks.lerp(descends.copy(v.looks), high);
        cyclist.markUp(overhang.h > WITH_MARK);
      } else if (firstOne) overhang.h = 0;
      if (presents > 0) {
        // three quarters from behind, with a slow sway. It blends with the normal camera: at the start it comes down without a cut
        const a = p.heading + 0.52 + 0.17 * Math.sin(clock * 0.16),
          d = 8.6 + 0.8 * Math.sin(clock * 0.11),
          q = raised.set(c.position.x - Math.sin(a) * d, c.position.y + 3.1, c.position.z + Math.cos(a) * d);
        q.y = Math.max(q.y, world.height(q.x, q.z) + 1.6);
        eye.lerp(q, presents);
        looks.lerp(descends.copy(en(m + 7)).setY(c.position.y + 1.5), presents);
      }
      if (presents > 0 || run) {
        if (presents > 0) cameraRig.setViewOffset(innerWidth, innerHeight, -innerWidth * 0.12 * presents, 0, innerWidth, innerHeight);
        else cameraRig.clearViewOffset();
        run = presents > 0;
      }
      const fov = (firstOne ? 68 : 58 - 12 * high) + (calmRide ? 0 : 5 * (1 - high) * force(quickness));
      if (Math.abs(cameraRig.fov - fov) > 0.02) {
        cameraRig.fov = fov;
        cameraRig.updateProjectionMatrix();
      }
      cameraRig.position.copy(eye);
      cameraRig.lookAt(looks);
      world.shared.uTime.value += dt;
      life.move(m, kmh, dt, c.position, p.heading);
      if (radar?.watch(life.traffic.vehicles, m, kmh, dt)) ambience.notify();
      if (horn.watch(life.traffic.vehicles, m, kmh, dt)) ambience.horn();
      world.refresh(m, eye, looks);
      focusArea.copy(c.position).y += 2.6;
      if ((sinceNotice += dt) >= 0.099) {
        if (!mapView.hidden) flatPlane.draw(m);
        roadSigns?.refresh(m);
        ambience.refresh(
          {
            kmh,
            /* no cadence data but with watts, so there is pedaling */ rpm: rpm || ((effort?.watts ?? 0) >= 20 ? 80 : 0),
            ...world.environment(p.x, p.z),
            car: life.step,
            train: life.train?.near ?? Infinity,
            freight: !life.train?.isPassenger,
          },
          sinceNotice,
        );
        sinceNotice = 0;
      }
      // The shadow focus advances in one-texel jumps: otherwise the edges shimmer.
      const S = Math.max(level.shadow.side, shadowFrame(firstOne ? 0 : (drone ?? 0))),
        P = sun.shadow.mapSize.x;
      if (S !== onFrame) {
        onFrame = S;
        Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S });
        sun.shadow.camera.updateProjectionMatrix();
        sun.shadow.normalBias = 0.06 * (S / 42) * (2048 / P);
      }
      const f = en(m + 24),
        tx = ((S * 2) / P) * 8;
      f.set(Math.round(f.x / tx) * tx, Math.round(f.y), Math.round(f.z / tx) * tx);
      sun.target.position.copy(f);
      sun.position.copy(f).addScaledVector(space ? space.sun : SUN, 160);
    },
    draw() {
      reflection?.move(scene, focusArea, noReflection());
      renderer.render(scene, cameraRig);
      if (broken) throw new Error(drawFailure());
      const { calls, triangles } = renderer.info.render;
      return { calls: calls, triangles: triangles };
    },
    async goTo(m) {
      life.restart();
      await world.goTo(m);
      if (!level.ultra || space) return;
      await world.fillIn(m, goesOn);
      focusArea.copy(en(m)).y += 2.6;
      reflection!.fill(scene, focusArea, noReflection());
    },
    sharpness(v) {
      scale = v;
      measure();
    },
    quality(q) {
      if (q.shadow.points !== level.shadow.points) {
        sun.shadow.mapSize.set(q.shadow.points, q.shadow.points);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
        onFrame = 0;
      }
      level = q;
      reflection?.turnOn(q.ultra);
      if (scale !== q.sharpness) {
        scale = q.sharpness;
        measure();
      }
      world.vegetation.reach(q.trees);
      world.cars.reach(carDetail(q));
    },
    sound(yes) {
      ambience.activate(yes);
    },
    closeUp,
  };
  // Everything is drawn once, unseen: otherwise the graphics freeze for almost half a second when the first train or motorbike appears.
  const warm = () => {
    other ??= createCyclist(world.shared, true);
    other.group.visible = false;
    scene.add(other.group); // the ghost can appear with the ride already under way
    life.train?.prepare();
    const g = world.sampleSet(),
      before: [Object3D, boolean, boolean, number][] = [];
    g.position.copy(eye);
    scene.add(g);
    scene.traverse((o) => {
      const n = o instanceof InstancedMesh ? o.count : -1;
      before.push([o, o.visible, o.frustumCulled, n]);
      o.visible = true;
      o.frustumCulled = false;
      if (n === 0) (o as InstancedMesh).count = 1;
    });
    try {
      renderer.render(scene, cameraRig);
      reflection?.fill(scene, focusArea, [cyclist.group, world.vegetation.group, ...(roadSigns ? [roadSigns.group] : [])]);
    } finally {
      for (const [o, v, f, n] of before) {
        o.visible = v;
        o.frustumCulled = f;
        if (n >= 0) (o as InstancedMesh).count = n;
      }
      scene.remove(g);
      (g.children[0] as Mesh | undefined)?.geometry.dispose();
    }
  };
  const m0 = op.start ?? 0;
  await rider.goTo(m0);
  goesOn();
  rider.place({ m: m0, kmh: 0, rpm: 0, dt: 0.1, firstOne: false });
  await renderer.compileAsync(scene, cameraRig);
  goesOn();
  warm();
  rider.draw();
  if (import.meta.env.DEV) Object.assign(window, { valley: { renderer, scene, cameraRig, world, rider } });
  return rider;
}
