import { radarBeep } from './radar';
import { TAIL, createHub, readHub } from './hub';

import { loops } from './sounds.json';

/** Valley sound. Wind, water, leaves and birds are generated on the fly; vehicles and horn are looped recordings (`app/tools/sounds.py`, licenses in `docs/activos.md`). */
export const LOOPS = loops;
export type Loop = keyof typeof LOOPS;
export const which = (q: { kind: 'car' | 'motorbike' }): Loop => q.kind;
/** Playback rate of a loop: lower if it goes slowly and, through the Doppler effect, higher if it's approaching (`aboutInfo`, m/s). */
export const tone = (force: number, aboutInfo: number): number =>
  (0.84 + 0.16 * Math.min(1.2, force)) * (343 / (343 - Math.max(-35, Math.min(35, aboutInfo))));
export type ToySound = 'prize' | 'pass' | 'bounce' | 'break';
export type Situation = {
  kmh: number;
  rpm: number;
  /** meters to the river */ river: number;
  /** 0 to 1 */ woodland: number;
  /** The car or motorbike passing closest. */ car?: { d: number; side: number; force: number; kind?: 'car' | 'motorbike'; id?: number };
  /** Meters to the train. */ train?: number;
  freight?: boolean;
};
export type Mix = Record<'wind' | 'river' | 'leaves' | 'car' | 'train', number>;
const gentle = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function mix({ kmh, river, woodland, car, train = Infinity }: Omit<Situation, 'rpm'>): Mix {
  const v = Math.min(1.6, kmh / 45);
  return {
    wind: 0.025 * v ** 2.2,
    river: 0.036 * (1 - gentle(8, 90, river)) ** 1.6,
    leaves: 0.004 + 0.022 * woodland,
    car: car ? (0.12 * car.force * (1 - gentle(20, 160, car.d))) / (1 + (car.d / 9) ** 2) ** 0.5 : 0,
    train: (0.18 * (1 - gentle(60, 420, train))) / (1 + (train / 35) ** 2) ** 0.5,
  };
}
/** Gust strength at second `t`, from 0.25 to 1.35: waves of different lengths that never repeat the same way. Without them the wind sounds like white noise. */
export const gust = (t: number): number => {
  const k = 0.5 + 0.24 * Math.sin(t * 0.41) + 0.16 * Math.sin(t * 0.173 + 1.3) + 0.1 * Math.sin(t * 0.97 + 0.6);
  return 0.25 + 1.1 * k ** 1.5;
};

/** The recordings all come at the same average volume; this levels them with everything else. */
const LEVEL = { car: 3.2, train: 2.2 };
type Audio = BaseAudioContext;
function noise(c: Audio, seconds: number, pink: boolean): AudioBuffer {
  const n = Math.floor(seconds * c.sampleRate),
    b = c.createBuffer(1, n, c.sampleRate),
    d = b.getChannelData(0);
  let a = 0,
    e = 0,
    f = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (pink) {
      a = 0.997 * a + 0.0296 * w;
      e = 0.985 * e + 0.0325 * w;
      f = 0.95 * f + 0.048 * w;
      d[i] = (a + e + f + w * 0.05) * 1.7;
    } else d[i] = w;
  }
  const junction = Math.floor(0.25 * c.sampleRate); // the end fades into the beginning: the loop doesn't click
  for (let i = 0; i < junction; i++) {
    const k = i / junction;
    d[n - junction + i] = d[n - junction + i]! * Math.sqrt(1 - k) + d[i]! * Math.sqrt(k);
  }
  return b;
}
/** An open chord whose notes come and go on their own, each at its own pace. Nothing recorded, and it never repeats. */
function pad(c: Audio, where: AudioNode): void {
  const out = c.createGain(),
    f = c.createBiquadFilter();
  out.gain.value = 0.02;
  f.type = 'lowpass';
  f.frequency.value = 1500;
  f.connect(out).connect(where);
  [110, 164.81, 220, 277.18, 329.63, 415.3, 493.88, 659.26].forEach((hz, i) => {
    const g = c.createGain(),
      p = c.createStereoPanner(),
      slow = c.createOscillator(),
      depth = c.createGain();
    g.gain.value = 0.5 / (1 + i * 0.35);
    slow.frequency.value = 0.021 + 0.0137 * ((i * 5) % 8);
    depth.gain.value = g.gain.value * 0.95;
    slow.connect(depth).connect(g.gain);
    slow.start();
    p.pan.value = ((i % 3) - 1) * 0.6;
    g.connect(p).connect(f);
    for (const cents of [-5, 5]) {
      const o = c.createOscillator();
      o.type = i < 3 ? 'triangle' : 'sine';
      o.frequency.value = hz;
      o.detune.value = cents;
      o.connect(g);
      o.start();
    }
  });
}
/** Builds the graph on any context; the test one needs no speakers. */
export function mountAmbience(c: Audio, withHub = readHub(), /** No birds, no leaves, no river: a slow chord. */ inSpace = false) {
  const ride = c.createGain(),
    limit = c.createDynamicsCompressor();
  limit.threshold.value = -14;
  limit.ratio.value = 6;
  ride.connect(limit).connect(c.destination);
  const white = noise(c, 5, false),
    pink = noise(c, 11, true);
  const layer = (b: AudioBuffer, kind: BiquadFilterType, frequencyHz: number, q: number, pace = 1, side = 0) => {
    const s = c.createBufferSource(),
      f = c.createBiquadFilter(),
      g = c.createGain(),
      p = c.createStereoPanner();
    s.buffer = b;
    s.loop = true;
    s.loopStart = 0.25;
    s.playbackRate.value = pace;
    f.type = kind;
    f.frequency.value = frequencyHz;
    f.Q.value = q;
    g.gain.value = 0;
    p.pan.value = side;
    s.connect(f).connect(g).connect(p).connect(ride);
    s.start(0, Math.random() * 3);
    return { f, g, p };
  };
  const sway = (p: AudioParam, hz: number, howMuch: number) => {
    const o = c.createOscillator(),
      g = c.createGain();
    o.frequency.value = hz;
    g.gain.value = howMuch;
    o.connect(g).connect(p);
    o.start();
  };
  const wind = layer(pink, 'lowpass', 300, 0.3),
    river = layer(white, 'bandpass', 950, 0.35, 0.8, 0.55),
    river2 = layer(white, 'bandpass', 2300, 0.5, 0.6, 0.4),
    leaves = layer(pink, 'bandpass', 2600, 0.5, 1.4, -0.3);
  // Vehicles: each loop always goes round and only the one passing is heard. Until its recording arrives, silence.
  const tracks = new Map<Loop, { g: GainNode; f: BiquadFilterNode; p: StereoPannerNode; s: AudioBufferSourceNode }>();
  let horn: AudioBuffer | null = null,
    last: { id: number; d: number } | null = null,
    trainBefore = Infinity;
  const put = (k: Loop | 'horn', b: AudioBuffer) => {
    if (k === 'horn') {
      horn = b;
      return;
    }
    const s = c.createBufferSource(),
      f = c.createBiquadFilter(),
      g = c.createGain(),
      p = c.createStereoPanner(),
      q = LOOPS[k];
    s.buffer = b;
    s.loop = true;
    s.loopStart = q.start;
    s.loopEnd = q.start + q.duration;
    f.type = 'lowpass';
    f.frequency.value = 2000;
    f.Q.value = 0.3;
    g.gain.value = 0;
    s.connect(f).connect(g).connect(p).connect(ride);
    s.start(0, q.start + Math.random() * q.duration);
    tracks.set(k, { g, f, p, s });
  };
  sway(wind.f.frequency, 0.13, 80);
  sway(wind.f.frequency, 0.37, 40);
  sway(leaves.f.frequency, 0.09, 500);
  sway(river.f.frequency, 0.7, 120);
  const hz = c.sampleRate,
    hub = withHub ? createHub(hz) : null;
  let until = 0;
  let chirp = 1.5;

  const bird = (en: number) => {
    const species = Math.floor(Math.random() * 3),
      notes = [2 + Math.floor(Math.random() * 3), 5 + Math.floor(Math.random() * 4), 3][species]!,
      base = [4300, 5200, 2700][species]! * (0.92 + Math.random() * 0.16),
      p = c.createStereoPanner(),
      far = c.createGain();
    p.pan.value = Math.random() * 1.7 - 0.85;
    far.gain.value = 0.008 + Math.random() * 0.022;
    far.connect(p).connect(ride);
    let t = en;
    for (let i = 0; i < notes; i++) {
      const o = c.createOscillator(),
        g = c.createGain(),
        duration = [0.09, 0.05, 0.2][species]! * (0.8 + Math.random() * 0.4),
        f = base * (1 + (Math.random() - 0.5) * 0.18);
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * [0.72, 1.22, 0.86][species]!, t + duration);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(1, t + duration * 0.2);
      g.gain.linearRampToValueAtTime(0, t + duration);
      o.connect(g).connect(far);
      o.start(t);
      o.stop(t + duration + 0.02);
      t += duration + [0.07, 0.035, 0.12][species]! * (0.8 + Math.random() * 0.5);
    }
  };
  if (inSpace) pad(c, ride);
  /** One note that is struck and dies away. */
  const strike = (at: number, from: number, to: number, lasts: number, force: number, side: number, wave: OscillatorType = 'sine') => {
    const o = c.createOscillator(),
      g = c.createGain(),
      p = c.createStereoPanner();
    o.type = wave;
    o.frequency.setValueAtTime(from, at);
    if (to !== from) o.frequency.exponentialRampToValueAtTime(to, at + lasts * 0.6);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(force, at + 0.004);
    g.gain.exponentialRampToValueAtTime(force * 0.001, at + lasts);
    p.pan.value = side;
    o.connect(g).connect(p).connect(ride);
    o.start(at);
    o.stop(at + lasts + 0.02);
  };
  let beepSound: AudioBuffer | null = null;
  return {
    ride,
    put,
    /** The one from behind, to someone who is stopped: it sounds somewhat to the left and without startling. */
    horn() {
      if (!horn) return;
      const s = c.createBufferSource(),
        g = c.createGain(),
        f = c.createBiquadFilter(),
        p = c.createStereoPanner();
      s.buffer = horn;
      g.gain.value = 0.3;
      f.type = 'lowpass';
      f.frequency.value = 3200;
      p.pan.value = -0.25;
      s.connect(f).connect(g).connect(p).connect(ride);
      s.start();
    },
    /** What happens on a circuit in space: a bottle picked up, a shell that goes by, hits the rail or breaks up. */
    toy(kind: ToySound) {
      const t = c.currentTime + 0.01;
      if (kind === 'prize')
        // Notes of the chord underneath, going up like a handful of little bells.
        [440, 554.37, 659.26, 880, 1108.73, 1318.51].forEach((hz, i) => {
          strike(t + i * 0.055, hz, hz, 0.9, 0.05, (i / 5 - 0.5) * 0.8);
          strike(t + i * 0.055, hz * 2.76, hz * 2.76, 0.25, 0.012, (i / 5 - 0.5) * 0.8);
        });
      else if (kind === 'bounce') {
        strike(t, 520, 210, 0.16, 0.09, -0.6, 'triangle');
        strike(t, 1900, 1300, 0.05, 0.03, -0.6);
      } else if (kind === 'break') [1318.51, 1108.73, 880, 659.26].forEach((hz, i) => strike(t + i * 0.04, hz, hz, 0.4, 0.04, -0.4));
      else {
        const s = c.createBufferSource(),
          f = c.createBiquadFilter(),
          g = c.createGain(),
          p = c.createStereoPanner();
        s.buffer = white;
        f.type = 'bandpass';
        f.Q.value = 1.4;
        f.frequency.setValueAtTime(500, t);
        f.frequency.exponentialRampToValueAtTime(1500, t + 0.25);
        f.frequency.exponentialRampToValueAtTime(420, t + 0.8);
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.24, t + 0.25);
        g.gain.linearRampToValueAtTime(0, t + 0.8);
        p.pan.value = -0.5;
        s.connect(f).connect(g).connect(p).connect(ride);
        s.start(t, Math.random() * 3, 0.85);
      }
    },
    /** Someone is coming up from behind. */
    notify() {
      if (!beepSound) {
        const d = radarBeep(hz);
        beepSound = c.createBuffer(1, d.length, hz);
        beepSound.getChannelData(0).set(d);
      }
      const s = c.createBufferSource();
      s.buffer = beepSound;
      s.connect(ride);
      s.start();
    },
    /** About ten times per second. `dt` in seconds. */
    refresh(s: Situation, dt: number) {
      const m = mix(s),
        t = c.currentTime,
        r = gust(t),
        a = (p: AudioParam, v: number) => p.setTargetAtTime(v, t, 0.25);
      a(wind.g.gain, m.wind * 2.4 * r);
      a(river.g.gain, m.river);
      a(river2.g.gain, m.river * 0.45);
      a(leaves.g.gain, inSpace ? 0 : m.leaves * 1.6 * r * r);
      const quickly = (p: AudioParam, v: number) => p.setTargetAtTime(v, t, 0.09),
        passes = s.car && Number.isFinite(s.car.d) ? s.car : null,
        own = passes && m.car ? which({ kind: passes.kind ?? 'car' }) : null,
        itsTrain: Loop | null = m.train ? (s.freight ? 'freight' : 'passengers') : null;
      for (const [k, q] of tracks) if (k !== own && k !== itsTrain) quickly(q.g.gain, 0);
      const v = own && tracks.get(own);
      if (v && passes) {
        const aboutInfo = last && last.id === passes.id && dt > 0 ? (last.d - passes.d) / dt : 0;
        quickly(v.g.gain, m.car * LEVEL.car);
        quickly(v.p.pan, passes.side * 0.75 * Math.min(1, passes.d / 5));
        quickly(v.f.frequency, 700 + 9000 / (1 + passes.d / 14));
        a(v.s.playbackRate, tone(passes.force, aboutInfo));
      }
      last = passes ? { id: passes.id ?? 0, d: passes.d } : null;
      const w = itsTrain && tracks.get(itsTrain),
        far = s.train ?? Infinity;
      if (w) {
        a(w.g.gain, m.train * LEVEL.train);
        a(w.f.frequency, 500 + 7000 / (1 + far / 45));
        a(w.s.playbackRate, tone(1, Number.isFinite(trainBefore) && dt > 0 ? (trainBefore - far) / dt : 0) / tone(1, 0));
      }
      trainBefore = far;
      // The freehub is rendered in pieces, a quarter of a second ahead. After a stall it starts again from now.
      const now = Math.ceil(t * hz);
      if (until < now) until = now + Math.floor(0.03 * hz);
      const n = now + Math.floor(0.25 * hz) - until;
      if (hub && n > 0) {
        const b = c.createBuffer(1, n + Math.ceil(TAIL * hz), hz);
        if (hub.paint(b.getChannelData(0), n, s)) {
          const f = c.createBufferSource();
          f.buffer = b;
          f.connect(ride);
          f.start(until / hz);
        }
        until += n;
      }
      if (!inSpace && (chirp -= dt) <= 0) {
        bird(t + 0.05);
        chirp = 1.2 + Math.random() * (7 - 4 * s.woodland);
      }
    },
  };
}

/** Plays on the iPad without cutting off any music that's playing. Has to be created after a tap. */
export function createAmbience(isActive: boolean, inSpace = false) {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = 'ambient';
  const c = new AudioContext({ latencyHint: 'playback' }),
    a = mountAmbience(c, undefined, inSpace);
  a.ride.gain.value = 0;
  let placed = isActive;
  /** When off, the sound really stops: going on computing it was wasting battery. */
  const put = (yes: boolean) => {
    placed = yes;
    if (yes) c.resume().catch(() => {});
    a.ride.gain.setTargetAtTime(yes ? 1 : 0, c.currentTime, 0.2);
    if (!yes)
      setTimeout(() => {
        if (!placed && c.state === 'running') c.suspend().catch(() => {});
      }, 1200);
  };
  put(isActive);
  // A call or switching to another app leaves the sound stopped, and nothing else resumes it.
  const goBack = () => {
    if (!document.hidden && placed && c.state !== 'running' && c.state !== 'closed') c.resume().catch(() => {});
  };
  document.addEventListener('visibilitychange', goBack);
  const sounding = () => placed && c.state === 'running';
  // Without a recording only that sound is missing.
  for (const k of [...(Object.keys(LOOPS) as Loop[]), 'horn'] as const)
    void fetch(`./sounds/${k}.m4a`)
      .then((r) => {
        if (!r.ok) throw new Error(k);
        return r.arrayBuffer();
      })
      .then((b) => c.decodeAudioData(b))
      .then((b) => {
        if (c.state !== 'closed') a.put(k, b);
      })
      .catch(() => {});
  return {
    refresh: (q: Situation, dt: number) => {
      if (sounding()) a.refresh(q, dt);
      else goBack();
    },
    notify: () => {
      if (sounding()) a.notify();
    },
    horn: () => {
      if (sounding()) a.horn();
    },
    toy: (kind: ToySound) => {
      if (sounding()) a.toy(kind);
    },
    activate: put,
    closeUp: () => {
      placed = false;
      document.removeEventListener('visibilitychange', goBack);
      void c.close().catch(() => {});
    },
  };
}
