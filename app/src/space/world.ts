import {
  Color,
  DataTexture,
  Group,
  HemisphereLight,
  Matrix4,
  Mesh,
  Points,
  Sprite,
  Vector2,
  Vector3,
  type DirectionalLight,
  type Material,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';
import type { Commons } from '../valley/light';
import type { ToySound } from '../valley/ambience';
import type { createLife } from '../valley/life';
import type { ChunkReady } from '../world/prepare';
import { pointAt, type Route } from '../route/route';
import { createProps, createDust } from './props';
import { createToys } from './toys';
import { createRoad, type Uniforms } from './road';
import { createMeteor, createSpaceSky, createStars } from './sky';
import { STAR } from './glsl';

/** Repeatable: the same circuit always has the same rocks in the same place. */
export function dice(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const spectrum = (h: number, c: Color) =>
  c.setRGB(...([0, 0.667, 0.333].map((o) => 0.5 + 0.5 * Math.cos(2 * Math.PI * (h + o))) as [number, number, number]));

/** What `World` is for a road on Earth, for a circuit in space: same questions, and everything loaded from the start. */
export class SpaceWorld {
  readonly shared: Commons;
  readonly pending = 0;
  readonly lateCount = 0;
  readonly charges = 0;
  readonly chunks = 0;
  readonly inWorker = false;
  readonly vegetation: { group: Group; reach(k: number): void };
  readonly cars = { reach: (_: number) => {} };
  private group = new Group();
  private uniforms: Uniforms;
  private road: ReturnType<typeof createRoad>;
  private props: ReturnType<typeof createProps>;
  readonly toys: ReturnType<typeof createToys>;
  private points: Points[];
  private environment_: ReturnType<ReturnType<typeof createSpaceSky>['environment']>;
  private sky: Mesh;
  private night: boolean;
  private white: DataTexture;
  private glow = new HemisphereLight(0x8f8cff, 0xffffff, 3.2);
  /** The color of the road where the rider is: it outlines them. */ readonly rim = { value: new Color(1, 1, 1) };
  private under = new Color();
  private meteor = createMeteor();
  private twin: { from: Object3D; to: Object3D }[] = [];
  private mirror: Group | null = null;
  private size = new Vector2();
  constructor(
    private route: Route,
    private renderer: WebGLRenderer,
    private scene: Scene,
    shared: Omit<Commons, 'uShade' | 'uSide'>,
    sun: DirectionalLight,
    tell?: (what: ToySound) => void,
  ) {
    this.white = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.white.needsUpdate = true;
    // The valley haze stays on the ground: with the ground this far down there is none.
    shared.uBackground.value = -1e5;
    this.shared = { ...shared, uShade: { value: this.white }, uSide: { value: new Vector2(1, 1) } };
    const night = (this.night = route.world!.look === 'night'),
      sky = createSpaceSky(shared.uNoise, shared.uTime, night);
    this.sky = sky.mesh;
    this.environment_ = sky.environment(renderer);
    this.uniforms = {
      uTime: shared.uTime,
      uNoise: shared.uNoise,
      uSky: { value: this.environment_.texture },
      uRider: { value: 0 },
      uDrive: { value: 0 },
      uLap: { value: route.world!.lap },
      uOver: { value: new Vector3(1e9, -1, 0.2) },
    };
    this.road = createRoad(route, this.uniforms);
    this.props = createProps(route, this.uniforms, dice(7));
    const dust = createDust(this.uniforms, dice(11));
    this.toys = createToys(route, this.uniforms, Math.random, tell);
    this.points = [createStars(shared.uTime, dice(3), night), dust, this.toys.sparks];
    this.vegetation = {
      group: new Group(),
      reach: (k) => {
        dust.geometry.setDrawRange(0, Math.round(700 * k));
      },
    };
    this.group.add(this.sky, this.road.group, this.props.group, this.toys.group, this.glow, this.meteor.mesh, ...this.points.slice(0, 2));
    this.group.name = 'space';
    scene.add(this.group);
    sun.castShadow = false;
    sun.color.setRGB(1, 0.9, 0.78);
    sun.intensity = 3.4;
    this.resize();
  }
  /** Where the light comes from. */
  readonly sun = STAR;
  resize(): void {
    this.renderer.getDrawingBufferSize(this.size);
    for (const p of this.points)
      (p.material as unknown as { uniforms: { uPixel: { value: number } } }).uniforms.uPixel.value = this.size.y / 834;
  }
  /** The rider, upside down under the glass: that is all a reflection needs on a roadway that is flat up close. */
  reflect(o: Group): void {
    const copy = o.clone(true),
      a: Object3D[] = [],
      b: Object3D[] = [];
    o.traverse((x) => a.push(x));
    copy.traverse((x) => b.push(x));
    a.forEach((from, i) => {
      const to = b[i]!;
      to.matrixAutoUpdate = false;
      if (i) this.twin.push({ from, to });
    });
    copy.name = 'mirror';
    this.mirror = copy;
    this.scene.add(copy);
  }
  private at = new Vector3();
  private flip = new Matrix4().makeScale(1, -1, 1);
  private follow(o: Group): void {
    if (!this.mirror) return;
    o.updateMatrix();
    this.mirror.matrix.multiplyMatrices(o.matrix, this.flip);
    this.mirror.matrixWorldNeedsUpdate = true;
    for (const { from, to } of this.twin) {
      if (from.matrixAutoUpdate) from.updateMatrix();
      to.matrix.copy(from.matrix);
      to.visible = from.visible && !(from instanceof Sprite);
      if (from instanceof Mesh) (to as Mesh).material = from.material;
    }
  }
  /** Every frame, once the rider is in place. */
  ride(m: number, kmh: number, dt: number, rider: Group): void {
    const u = this.uniforms,
      lap = u.uLap.value;
    u.uRider.value = ((m % lap) + lap) % lap;
    u.uDrive.value += (Math.min(1, kmh / 32) - u.uDrive.value) * (1 - Math.exp(-dt * 2));
    this.props.move(dt);
    this.toys.move(m, kmh, dt);
    // The road lights the rider from below with the color it has there.
    const turns = Math.floor(lap / 130 + 0.5),
      bands = Math.floor(lap / 23.334 + 0.5) * 7;
    spectrum(this.night ? -Math.floor((m * bands) / lap) / 7 : (m * turns) / lap - u.uTime.value * 0.045, this.under);
    this.rim.value.lerp(this.under, 1 - Math.exp(-dt * 5));
    this.glow.groundColor.copy(this.rim.value).lerp(this.under.set(0xffffff), 0.3);
    this.meteor.move(dt, pointAt(this.route, m).heading);
    this.at.copy(rider.position);
    this.follow(rider);
  }
  height(_x: number, _z: number): number {
    return -Infinity;
  }
  covers(): (x: number, z: number) => number {
    return () => -Infinity;
  }
  near(): ChunkReady[] {
    return [];
  }
  environment(): { river: number; woodland: number } {
    return { river: Infinity, woodland: 0 };
  }
  refresh(_m: number, eye: Vector3, _looks: Vector3): void {
    // Only from high up: from behind the rider, a road overhead is part of the view.
    const high = eye.y - this.at.y > 9;
    this.uniforms.uOver.value.set(this.at.y + 5, high ? eye.distanceTo(this.at) + 15 : -1, 0.2);
  }
  async goTo(): Promise<void> {}
  async fillIn(): Promise<void> {}
  sampleSet(): Group {
    return new Group();
  }
  closeUp(): void {
    this.road.closeUp();
    this.props.closeUp();
    this.toys.closeUp();
    this.environment_.dispose();
    this.white.dispose();
    this.sky.geometry.dispose();
    (this.sky.material as Material).dispose();
    this.meteor.closeUp();
    for (const p of this.points) {
      p.geometry.dispose();
      (p.material as Material).dispose();
    }
    this.scene.remove(this.group);
    if (this.mirror) this.scene.remove(this.mirror);
  }
}

/** Nobody else out there. */
export function emptyLife(): Pick<
  ReturnType<typeof createLife>,
  'group' | 'greeting' | 'step' | 'noReflection' | 'train' | 'cows' | 'restart' | 'move' | 'closeUp'
> & { traffic: { vehicles: [] } } {
  return {
    group: new Group(),
    greeting: false,
    step: { d: Infinity, side: 0, force: 0, kind: 'car', id: 0 },
    noReflection: [],
    train: null,
    cows: null,
    traffic: { vehicles: [] },
    restart() {},
    move() {},
    closeUp() {},
  };
}
