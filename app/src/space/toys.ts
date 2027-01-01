import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Group,
  LatheGeometry,
  Mesh,
  Points,
  ShaderMaterial,
  Vector2,
  Vector3,
  type Object3D,
} from 'three';
import { lane, type Route } from '../route/route';
import type { ToySound } from '../valley/ambience';
import { COLOR } from './glsl';
import { along, frameAt } from './ribbon';
import { bottleGeometry, candy, stand, VERTEX } from './props';
import type { Uniforms } from './road';

/** Half a shell without its rim (0.78 m across with it), plus the air it leaves to the rider. */
const RADIUS = 0.34,
  AIR = 0.75,
  REACH = 75;
export type Throw = {
  /** From behind it overtakes; from ahead it comes at you. */ from: 'behind' | 'ahead';
  /** Of its own, on top of the rider's, in m/s. */ speed: number;
  /** Meters per second across the road, on the side with more room. */ drift: number;
  /** Which side of the rider it stays on: -1 left, 1 right. */ side: -1 | 1;
};
/** Where a shell is `t` seconds after being thrown: meters from the rider along the road, and across it.
 *  It leaves from beside the rider toward the rail on its side, bounces once and is gone before it is back: it never crosses the rider's line.
 *  Where the rail is closer it goes across more slowly, so it bounces and breaks at the same moment on both sides. */
export function shellAt(q: Throw, t: number, half: number, rider: number): { d: number; x: number; bounced: boolean; gone: boolean } {
  const gap = AIR + RADIUS * 2,
    room = half - RADIUS - 0.1,
    start = rider + q.side * gap,
    way = Math.max(0.01, room - q.side * rider - gap),
    done = ((q.drift * way) / (room + Math.abs(rider) - gap)) * t,
    back = Math.max(0, done - way);
  return {
    d: q.from === 'behind' ? -14 + q.speed * t : REACH - q.speed * t,
    x: start + q.side * (done < way ? done : way - Math.min(back, way)),
    bounced: done >= way,
    gone: back >= way,
  };
}

export const newThrow = (from: Throw['from'], side: Throw['side'], random: () => number): Throw =>
  from === 'behind'
    ? { from, side, speed: 8 + 4 * random(), drift: 0.95 + 0.4 * random() }
    : { from, side, speed: 13 + 5 * random(), drift: 0.5 + 0.15 * random() };

const shellMaterial = (u: Uniforms) =>
  new ShaderMaterial({
    uniforms: u,
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `varying vec3 vWorld, vN, vLocal, vTint; uniform samplerCube uSky; uniform float uTime; ${COLOR}
    void main() {
      vec3 V = normalize(cameraPosition - vWorld), N = normalize(vN); vec3 q = vLocal / ${RADIUS.toFixed(2)};
      vec3 c;
      float shine = 1.0;
      if (q.y < 0.30) { c = mix(vec3(0.98, 0.93, 0.80), vec3(1.0, 0.98, 0.93), smoothstep(-0.1, 0.3, q.y)); } // cream rim and belly
      else {
        // One plate on top and six around it: the nearest center wins, and between two there is a groove.
        vec3 d = normalize(vec3(q.x, (q.y - 0.18) * 1.1, q.z)); float a = -2.0, b = -2.0; vec3 mine = vec3(0.0, 1.0, 0.0);
        for (int i = 0; i < 13; i++) {
          float k = float(i - 1) * 1.047198 + (i > 6 ? 0.523599 : 0.0), h = i == 0 ? 1.0 : (i > 6 ? 0.18 : 0.60), r = sqrt(1.0 - h * h);
          vec3 p = vec3(cos(k) * r, h, sin(k) * r); float s = dot(d, p);
          if (s > a) { b = a; a = s; mine = p; } else if (s > b) b = s;
        }
        float edge = a - b, groove = smoothstep(0.012, 0.050, edge);
        N = normalize(N + (d - mine) * 0.9 * groove);
        c = mix(vec3(0.01, 0.16, 0.04), mix(vec3(0.02, 0.62, 0.08), vec3(0.16, 0.98, 0.18), smoothstep(0.05, 0.32, edge)), groove);
        shine = groove;
      }
      float light = 0.42 + 0.62 * max(dot(N, STAR), 0.0) + 0.30 * max(N.y, 0.0); vec3 R = reflect(-V, N); float F = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
      vec3 col = c * light * 1.25 + textureCube(uSky, R, 1.0).rgb * mix(c, vec3(0.8), 0.25) * (0.15 + 1.1 * F) * shine;
      col += vec3(1.0) * (pow(max(dot(R, STAR), 0.0), 70.0) * 1.4 + pow(max(dot(R, normalize(vec3(0.2, 1.0, 0.3))), 0.0), 40.0) * 0.55) * shine;
      gl_FragColor = vec4(finish(col), 1.0);
      #include <colorspace_fragment>
    }`,
  });
function shellGeometry(): BufferGeometry {
  const r = RADIUS,
    p: Vector2[] = [new Vector2(0.001, 0.02 * r), new Vector2(0.72 * r, 0.02 * r), new Vector2(0.98 * r, 0.1 * r)];
  for (let i = 0; i <= 6; i++) {
    const a = -0.5 + (i / 6) * 1.7;
    p.push(new Vector2((0.97 + 0.17 * Math.cos(a)) * r, (0.2 + 0.15 * Math.sin(a)) * r));
  }
  for (let i = 0; i <= 14; i++) {
    const a = (i / 14) * (Math.PI / 2);
    p.push(new Vector2(Math.max(0.001, 0.93 * r * Math.cos(a)), (0.3 + 0.74 * Math.sin(a)) * r));
  }
  return new LatheGeometry(p, 40);
}
/** The wake a shell leaves on the glass. */
const wakeMaterial = (u: Uniforms) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: u,
    vertexShader:
      'attribute vec2 aAt; varying vec2 vAt; void main() { vAt = aAt; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `varying vec2 vAt; ${COLOR}
    void main() { float a = pow(clamp(1.0 - vAt.x, 0.0, 1.0), 1.5) * exp(-vAt.y * vAt.y * 3.2); gl_FragColor = vec4(mix(vec3(0.10, 1.0, 0.35), vec3(0.6, 1.0, 0.5), a) * a * 0.5, 1.0);
      #include <colorspace_fragment>
    }`,
  });
/** A cube of rainbow glass: there is a bottle inside. */
const prizeMaterial = (u: Uniforms) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: u,
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `varying vec3 vWorld, vN, vLocal, vTint; uniform float uTime; uniform samplerCube uSky; ${COLOR}
    void main() {
      vec3 V = normalize(cameraPosition - vWorld), N = normalize(vN), a = abs(vLocal) * 2.0;
      float top = max(a.x, max(a.y, a.z)), low = min(a.x, min(a.y, a.z)), mid = a.x + a.y + a.z - top - low, F = pow(1.0 - min(abs(dot(N, V)), 1.0), 2.0);
      float edge = smoothstep(0.80, 0.98, mid), hue = dot(vLocal, vec3(0.45, 0.7, 0.3)) + uTime * 0.22 + vWorld.x * 0.05;
      vec3 c = rainbow(hue), col = c * (0.35 + 0.5 * F) + (c * 0.5 + 0.8) * edge + textureCube(uSky, reflect(-V, N), 0.0).rgb * (0.4 + F);
      gl_FragColor = vec4(finish(col), 0.30 + 0.45 * F + 0.65 * edge);
      #include <colorspace_fragment>
    }`,
  });

/** Little stars that jump out when something is hit. A single pool: the newest replace the oldest. */
class Sparks {
  readonly points: Points;
  private n = 90;
  private pos = new Float32Array(this.n * 3);
  private look = new Float32Array(this.n * 3);
  private v = Array.from({ length: this.n }, () => new Vector3());
  private next = 0;
  constructor() {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.pos, 3));
    g.setAttribute('aLook', new BufferAttribute(this.look, 3)); // hue, life from 1 to 0, size
    this.points = new Points(
      g,
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uPixel: { value: 1 } },
        vertexShader: /* glsl */ `attribute vec3 aLook; uniform float uPixel; varying vec4 vC; varying float vSpin; ${COLOR}
        void main() { vec4 v = viewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * v; vSpin = aLook.x * 20.0 + aLook.y * 5.0;
          vC = vec4(rainbow(aLook.x) * 0.55 + 0.6, smoothstep(0.0, 0.35, aLook.y)); gl_PointSize = aLook.y > 0.0 ? min(aLook.z * uPixel * 760.0 / max(-v.z, 0.6), 90.0 * uPixel) : 0.0; }`,
        fragmentShader: /* glsl */ `varying vec4 vC; varying float vSpin; ${COLOR}
        void main() { vec2 q = (gl_PointCoord - 0.5) * 2.0; float t = atan(q.y, q.x) + vSpin, r = length(q);
          /* Straight sides from tip to notch: otherwise it looks like a flower. */
          float k = abs(fract(t * 0.795775) - 0.5) * 1.256637, edge = 0.2264 / (0.4230 * sin(k) + 0.2383 * cos(k)); float a = smoothstep(edge, edge - 0.09, r); if (a * vC.a < 0.01) discard;
          gl_FragColor = vec4(finish(vC.rgb * (1.5 - r * 0.5)), a * vC.a);
          #include <colorspace_fragment>
        }`,
      }),
    );
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.points.name = 'sparks';
  }
  fire(p: Vector3, up: Vector3, howMany: number, force: number, random: () => number): void {
    for (let i = 0; i < howMany; i++) {
      const k = this.next++ % this.n;
      p.toArray(this.pos, k * 3);
      this.look.set([random(), 0.7 + 0.3 * random(), 0.16 + 0.16 * random()], k * 3);
      this.v[k]!.set(random() - 0.5, random() - 0.5, random() - 0.5)
        .multiplyScalar(force * 1.6)
        .addScaledVector(up, force * (0.4 + 0.7 * random()));
    }
  }
  move(dt: number): void {
    for (let k = 0; k < this.n; k++) {
      if (this.look[k * 3 + 1]! <= 0) continue;
      this.look[k * 3 + 1]! -= dt / 0.9;
      this.v[k]!.y -= 6 * dt;
      for (let c = 0; c < 3; c++) this.pos[k * 3 + c]! += this.v[k]!.getComponent(c) * dt;
    }
    this.points.geometry.getAttribute('position').needsUpdate = this.points.geometry.getAttribute('aLook').needsUpdate = true;
  }
}

const WAKE = 14;
/** Mischief along the way: shells that someone throws and never hit, and prizes to ride through. */
export function createToys(
  route: Route,
  u: Uniforms,
  random: () => number,
  /** What has just happened, for whoever makes it sound. */ tell: (what: ToySound) => void = () => {},
) {
  const group = new Group(),
    lap = route.world!.lap,
    shell = new Mesh(shellGeometry(), shellMaterial(u)),
    glass = prizeMaterial(u),
    cube = new BoxGeometry(1, 1, 1),
    bottle = bottleGeometry(32),
    drink = candy(u, true, true),
    sparks = new Sparks(),
    prizes: { o: Group; m: number; x: number; at: Vector3; up: Vector3; out: number }[] = [];
  group.name = 'toys';
  shell.name = 'shell';
  shell.visible = false;
  const wakeGeometry = new BufferGeometry(),
    wakePos = new Float32Array(WAKE * 6),
    wakeAt = new Float32Array(WAKE * 4),
    idx: number[] = [];
  for (let i = 0; i < WAKE; i++) {
    wakeAt.set([i / (WAKE - 1), -1, i / (WAKE - 1), 1], i * 4);
    if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
  }
  wakeGeometry.setAttribute('position', new BufferAttribute(wakePos, 3));
  wakeGeometry.setAttribute('aAt', new BufferAttribute(wakeAt, 2));
  wakeGeometry.setIndex([...idx, ...idx.slice().reverse()]);
  const wake = new Mesh(wakeGeometry, wakeMaterial(u));
  wake.frustumCulled = false;
  wake.renderOrder = 2;
  wake.visible = false;
  wake.name = 'wake';
  group.add(shell, wake, sparks.points);
  for (const m of route.world!.prizes ?? [])
    for (const side of [-4.8, -2.4, 0, 2.4]) {
      const f = frameAt(route, m),
        x = lane(route, m) + side;
      if (Math.abs(x) > f.half - 0.8) continue;
      const o = new Group(),
        box = new Mesh(cube, glass),
        inside = new Mesh(bottle, drink);
      box.scale.setScalar(1.35);
      box.renderOrder = 5;
      inside.scale.setScalar(0.95);
      inside.rotation.z = 0.2;
      o.add(inside, box);
      o.applyMatrix4(stand(f, x, 1.15, 1));
      o.name = 'prize';
      group.add(o);
      prizes.push({ o, m, x, at: o.position.clone(), up: new Vector3(...f.up), out: 0 });
    }
  let flying: Throw | null = null,
    t = 0,
    wait = 9,
    spin = 0,
    clock = 0,
    hit = false,
    passed = 0,
    before = -1;
  const at = new Vector3(),
    up = new Vector3(),
    trail: number[][] = [];
  const end = () => {
    flying = null;
    shell.visible = wake.visible = false;
    trail.length = 0;
    wait = 16 + random() * 22;
  };
  return {
    group,
    sparks: sparks.points,
    /** Throws one now. */
    toss(from: Throw['from'] = random() < 0.6 ? 'behind' : 'ahead', side: Throw['side'] = random() < 0.5 ? -1 : 1) {
      flying = newThrow(from, side, random);
      t = 0;
      hit = false;
      passed = 0;
      trail.length = 0;
    },
    move(m: number, kmh: number, dt: number): void {
      clock += dt;
      const s = ((m % lap) + lap) % lap;
      if (before >= 0 && Math.abs(m - before) > 40 && flying) end(); // taken somewhere else
      if (!flying && kmh > 8 && dt > 0 && (wait -= dt) <= 0) this.toss();
      if (flying) {
        t += dt;
        const f0 = frameAt(route, m),
          q = shellAt(flying, t, f0.half, lane(route, m)),
          f = frameAt(route, m + q.d),
          y = 0.02 + 0.05 * Math.abs(Math.sin(t * 9));
        if (passed !== Math.sign(q.d)) {
          if (passed) tell('pass');
          passed = Math.sign(q.d);
        }
        at.set(...along(f, q.x, y));
        up.set(...f.up);
        spin += dt * 11;
        stand(f, q.x, y, 1, spin).decompose(shell.position, shell.quaternion, shell.scale);
        shell.visible = true;
        if (q.bounced && !hit) {
          hit = true;
          if (Math.abs(q.d) < 60) tell('bounce');
          sparks.fire(at.clone().addScaledVector(up, RADIUS / 2), up, 12, 2.6, random);
        }
        const r = f.right;
        trail.unshift([at.x, at.y, at.z, r[0], r[1], r[2]]);
        trail.length = Math.min(trail.length, WAKE);
        for (let i = 0; i < WAKE; i++) {
          const p = trail[Math.min(i, trail.length - 1)]!,
            w = RADIUS * 0.75 * (1 - (i / WAKE) * 0.7);
          for (let c = 0; c < 3; c++) {
            wakePos[i * 6 + c] = p[c]! - p[c + 3]! * w + up.getComponent(c) * 0.06;
            wakePos[i * 6 + 3 + c] = p[c]! + p[c + 3]! * w + up.getComponent(c) * 0.06;
          }
        }
        wakeGeometry.getAttribute('position').needsUpdate = true;
        wake.visible = trail.length > 2;
        if (q.gone || q.d < -18 || q.d > 160) {
          if (q.gone) {
            sparks.fire(at, up, 18, 3.6, random);
            if (Math.abs(q.d) < 60) tell('break');
          }
          end();
        }
      }
      // After a hitch the rider may have gone past one in a single step.
      const jump = before >= 0 && m - before < 40 ? m - before : 0;
      for (const p of prizes) {
        if (p.out > 0) {
          p.out -= dt;
          p.o.visible = p.out <= 0;
          continue;
        }
        const d = ((p.m - s + lap * 1.5) % lap) - lap / 2; // the shortest way, also over the start line
        if (Math.abs(p.x - lane(route, p.m)) < 0.5 && d < 0.7 && d > -Math.max(3, jump) && kmh > 0) {
          p.out = 14;
          tell('prize');
          p.o.visible = false;
          sparks.fire(p.at, p.up, 34, 4.4, random);
          continue;
        }
        p.o.visible = Math.abs(d) < 260; // further away it is a few pixels and two draws
        if (!p.o.visible) continue;
        p.o.position.copy(p.at).addScaledVector(p.up, 0.12 * Math.sin(clock * 2 + p.x));
        p.o.children[1]!.rotation.set(clock * 0.7 + p.x, clock * 0.9, 0);
        p.o.children[0]!.rotation.y = 0.75 * Math.sin(clock * 1.3 + p.x); // sways, so the face is never out of sight
      }
      sparks.move(dt);
      before = m;
    },
    closeUp(): void {
      group.traverse((o: Object3D) => {
        const x = o as Mesh;
        x.geometry?.dispose();
        (x.material as ShaderMaterial | undefined)?.dispose();
      });
    },
  };
}
