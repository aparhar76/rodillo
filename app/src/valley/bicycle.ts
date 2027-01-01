import {
  AdditiveBlending,
  type BufferGeometry,
  DataTexture,
  type Group,
  LinearFilter,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { chainRun, type Profile, type Pulley, Shaper, type Station } from './loft';
import { C, v } from './parts';
import { polish } from './shine';

/** The bike, on its own: where the rider touches it (saddle, hoods, drops, pedals) is what `cyclist.ts` and `body.ts` pose against. */
export const CENTERLINE = v(0, 0.275, 0.07),
  WHEEL = 0.34,
  CRANK = 0.1725,
  REAR_WHEEL = 0.485,
  FRONT_WHEEL = -0.5;
export const DOWN_HAND = (s: number) => v(s * 0.212, 0.845, -0.395);

const REAR_AXLE = v(0, WHEEL, REAR_WHEEL),
  FRONT_AXLE = v(0, WHEEL, FRONT_WHEEL),
  SIDES = [-1, 1] as const,
  /** Half an inch from link to link, the measure of every chain and sprocket. */ PITCH = 0.0127,
  radius = (teeth: number) => (teeth * PITCH) / (Math.PI * 2),
  COGS = [11, 12, 13, 14, 15, 17, 19, 21, 24, 27, 30],
  /** From the smallest, outside, towards the wheel. */ cogX = (i: number) => 0.0595 - i * 0.0037,
  /** The one the chain is on. */ GEAR = 5,
  RING_X = 0.047,
  RING = 50,
  PULLEYS: readonly Pulley[] = [
    { c: CENTERLINE.clone().setX(RING_X), r: radius(RING), way: 1 },
    { c: v(cogX(GEAR), 0.189, 0.473), r: 0.0245, way: 1 },
    { c: v(cogX(GEAR), 0.249, 0.458), r: 0.0225, way: -1 },
    { c: REAR_AXLE.clone().setX(cogX(GEAR)), r: radius(COGS[GEAR]!), way: 1 },
  ];

const made = new Map<string, BufferGeometry>();
/** Models it the first time; each rider then takes a copy, which is painted in its own colors. */
function once(name: string, detail: number, model: (p: Shaper) => void): BufferGeometry {
  const key = `${name} ${detail}`;
  let g = made.get(key);
  if (!g) {
    const p = new Shaper(detail);
    model(p);
    made.set(key, (g = polish(p.geo())));
  }
  return g.clone();
}

/** Everything that neither rolls nor turns with the pedals. `detail` below 1 thins out the mesh, for bikes seen from afar. */
export const bicycle = (detail = 1): BufferGeometry => once('bicycle', detail, still);
function still(p: Shaper): void {
  frame(p);
  fork(p);
  seat(p);
  cockpit(p);
  drivetrain(p);
  for (const [from, along, back] of [
    [v(0, 0.275, 0.07), v(0, 0.7236, -0.6902), 0.198],
    [v(0, 0.275, 0.07), v(0, 0.959, 0.2834), 0.186],
  ] as const)
    bottle(p, from.clone().addScaledVector(along, back), along, along.z < 0 ? 0.0705 : 0.058);
}

/** Points on the steering axis, by height: 73 degrees. */
const steer = (y: number) => v(0, y, -0.453 + (y - 0.34) / 3.27);

function frame(p: Shaper): void {
  const c = C.onFrame;
  // Down tube: the deepest one, wide at the bottom bracket and at the head.
  p.loft(
    [
      [v(0, 0.272, 0.078), 0.034, 0.026, 2.6],
      [v(0, 0.33, 0.018), 0.0285, 0.031, 2.8],
      [v(0, 0.462, -0.103), 0.0225, 0.031, 2.5],
      [v(0, 0.603, -0.231), 0.021, 0.028, 2.4],
      [v(0, 0.69, -0.317), 0.022, 0.038, 2.3],
      [v(0, 0.716, -0.343), 0.02, 0.04, 2.3],
    ],
    c,
    { faces: 12, steps: 2, tail: -1 },
  );
  p.loft(
    [
      [steer(0.688), 0.0275, 0.0345, 2.2],
      [steer(0.72), 0.024, 0.032, 2.2],
      [steer(0.785), 0.0195, 0.029, 2.2],
      [steer(0.84), 0.0205, 0.028, 2.2],
      [steer(0.866), 0.0225, 0.0275, 2.1],
    ],
    c,
    { faces: 14, steps: 2 },
  );
  p.loft(
    [
      [v(0, 0.742, 0.222), 0.0145, 0.022, 2.6],
      [v(0, 0.752, 0.17), 0.0155, 0.0185, 2.8],
      [v(0, 0.783, -0.02), 0.0175, 0.0155, 3],
      [v(0, 0.81, -0.2), 0.02, 0.018, 2.8],
      [v(0, 0.817, -0.265), 0.02, 0.026, 2.5],
      [v(0, 0.817, -0.303), 0.0175, 0.034, 2.3],
    ],
    c,
    { faces: 12, steps: 2 },
  );
  // Seat tube, with a flat tail for the wheel, and its collar.
  p.loft(
    [
      [v(0, 0.272, 0.07), 0.033, 0.03, 2.8],
      [v(0, 0.335, 0.088), 0.0215, 0.0235, 2.6],
      [v(0, 0.48, 0.131), 0.0155, 0.0225, 2.4],
      [v(0, 0.65, 0.181), 0.0148, 0.0235, 2.4],
      [v(0, 0.768, 0.216), 0.0148, 0.0225, 2.4],
    ],
    c,
    { faces: 12, steps: 3, tail: -1 },
  );
  p.loft(
    [
      [v(0, 0.7655, 0.2153), 0.0162, 0.024, 2.4],
      [v(0, 0.7735, 0.2177), 0.0162, 0.024, 2.4],
    ],
    C.alloy,
    { faces: 14, steps: 1, tail: -1 },
  );
  // Bottom bracket shell and its cups.
  p.lathe(
    CENTERLINE,
    [
      [-0.041, 0.024],
      [-0.0385, 0.0285],
      [0, 0.0305],
      [0.0365, 0.0285],
      [0.0385, 0.024],
    ],
    c,
    20,
  );
  p.lathe(
    CENTERLINE,
    [
      [-0.05, 0.0145],
      [-0.05, 0.0225],
      [-0.04, 0.0235],
      [0.038, 0.0235],
      [0.0425, 0.0225],
      [0.0425, 0.0145],
    ],
    C.shell,
    18,
  );
  for (const s of SIDES) {
    const out = s > 0 ? 0.0685 : 0.0665;
    // Chainstays: tall and tight between tyre and chainring, then outwards to the axle.
    p.loft(
      [
        [v(s * 0.022, 0.274, 0.082), 0.014, 0.019, 2.6],
        [v(s * 0.0305, 0.277, 0.135), 0.0085, 0.0165, 2.8],
        [v(s * 0.035, 0.285, 0.2), 0.0072, 0.0145, 2.8],
        [v(s * 0.0475, 0.306, 0.32), 0.0078, 0.012, 2.6],
        [v(s * out, 0.334, 0.462), 0.0052, 0.0115, 2.4],
        [v(s * out, 0.34, 0.488), 0.0048, 0.013, 2.2],
      ],
      c,
      { faces: 9, steps: 2, dome: 0.008 },
    );
    // Seatstays: thin, and dropped well below the top tube.
    p.loft(
      [
        [v(s * 0.007, 0.654, 0.181), 0.0075, 0.013, 2.2],
        [v(s * 0.0165, 0.632, 0.204), 0.0072, 0.0105, 2.3],
        [v(s * 0.0275, 0.595, 0.241), 0.006, 0.0088, 2.4],
        [v(s * 0.047, 0.49, 0.343), 0.0054, 0.0078, 2.4],
        [v(s * out, 0.368, 0.4605), 0.005, 0.009, 2.4],
        [v(s * out, 0.342, 0.483), 0.0048, 0.013, 2.2],
      ],
      c,
      { faces: 9, steps: 2, open: true },
    );
    axleEnd(p, REAR_AXLE, s, out + 0.005);
  }
  caliper(p, v(-0.0445, 0.3665, 0.408), v(0, -0.32, 0.95), v(-0.0525, 0.312, 0.372));
}

/** Thru-axle: a turned cap with its hexagon hole. */
function axleEnd(p: Shaper, axle: Vector3, s: number, x: number): void {
  const end: Profile = [
    [-0.004, 0.0085],
    [0.001, 0.0085],
    [0.0022, 0.0065],
    [0.0022, 0.0035],
    [-0.002, 0.0032],
    [-0.002, 0.0002],
  ];
  p.lathe(axle.clone().setX(s * x), s > 0 ? end : end.map(([a, r]) => [-a, r] as const).reverse(), (i) => (i > 2 ? C.shell : C.alloy), 8);
}

/** Flat-mount caliper: two halves over the rotor, `along` its length, with the hose going to `hose`. */
function caliper(p: Shaper, c: Vector3, along: Vector3, hose: Vector3): void {
  const at = (x: number, t: number) =>
    c
      .clone()
      .addScaledVector(along, t)
      .add(v(x, 0, 0));
  for (const x of [-0.0085, 0.0085])
    p.loft(
      [
        [at(x, -0.024), 0.0065, 0.009, 4],
        [at(x, 0), 0.0072, 0.0125, 4],
        [at(x, 0.024), 0.0065, 0.009, 4],
      ],
      C.alloy,
      { faces: 8, steps: 1, dome: 0.003 },
    );
  p.loft(
    [
      [at(0, -0.018), 0.0075, 0.0135, 4],
      [at(0, 0.014), 0.0075, 0.0135, 4],
    ],
    C.shell,
    { faces: 8, steps: 1 },
  );
  p.wire([at(-0.006, -0.022), at(-0.008, -0.04).lerp(hose, 0.35), hose], 0.0024, C.shell, 5);
}

function fork(p: Shaper): void {
  const leg = (s: number): Station[] => [
      [v(s * 0.0565, 0.34, -0.501), 0.0062, 0.0125, 2.2],
      [v(s * 0.056, 0.362, -0.4925), 0.0066, 0.0118, 2.3],
      [v(s * 0.051, 0.44, -0.4585), 0.0078, 0.0145, 2.4],
      [v(s * 0.0415, 0.56, -0.403), 0.0088, 0.0195, 2.4],
      [v(s * 0.034, 0.64, -0.3685), 0.0105, 0.0245, 2.4],
      [v(s * 0.022, 0.673, -0.355), 0.0115, 0.028, 2.4],
    ],
    top: Station = [steer(0.68).add(v(0, 0, 0.0005)), 0.0115, 0.0315, 2.4];
  // A single sweep from axle to axle, over the tyre.
  p.loft([...leg(-1), top, ...leg(1).reverse()], C.onFrame, { faces: 12, steps: 2, tail: -1, dome: 0.009 });
  p.loft(
    [
      [steer(0.676), 0.024, 0.0325, 2.3],
      [steer(0.6865), 0.0272, 0.0342, 2.2],
    ],
    C.onFrame,
    { faces: 18, steps: 1, open: true },
  );
  p.loft(
    [
      [steer(0.6863), 0.0266, 0.0336, 2.2],
      [steer(0.6882), 0.0266, 0.0336, 2.2],
    ],
    C.shell,
    { faces: 18, steps: 1, open: true },
  ); // headset gap
  for (const s of SIDES) axleEnd(p, FRONT_AXLE, s, 0.0625);
  caliper(p, v(-0.0395, 0.4, -0.4515), v(0, 0.907, 0.42), v(-0.049, 0.47, -0.436));
}

/** Seatpost, saddle with its rails and rear light. */
function seat(p: Shaper): void {
  const post = (y: number) => v(0, y, 0.215 + (y - 0.765) * 0.295);
  p.loft(
    [
      [post(0.76), 0.0128, 0.0195, 2.4],
      [post(0.83), 0.0128, 0.0195, 2.4],
      [post(0.856), 0.0125, 0.0175, 2.4],
      [post(0.868), 0.0145, 0.02, 3],
    ],
    C.carbon,
    { faces: 12, steps: 2, tail: -1, dome: 0.004 },
  );
  p.loft(
    [
      [v(-0.03, 0.8745, 0.247), 0.013, 0.0055, 3],
      [v(0.03, 0.8745, 0.247), 0.013, 0.0055, 3],
    ],
    C.alloy,
    { faces: 10, steps: 1, dome: 0.004 },
  );
  for (const s of SIDES)
    p.wire(
      [
        v(s * 0.036, 0.8975, 0.372),
        v(s * 0.03, 0.885, 0.338),
        v(s * 0.0225, 0.8765, 0.29),
        v(s * 0.0225, 0.8765, 0.2),
        v(s * 0.013, 0.887, 0.158),
        v(s * 0.007, 0.899, 0.14),
      ],
      0.0036,
      C.steel,
      5,
      2,
    );
  // Shell by slices from tail to nose: [z, half width, height of the middle, how much the sides fall].
  const slices = [
      [0.3885, 0.0002, 0.9125, 0.0002],
      [0.388, 0.014, 0.914, 0.004],
      [0.386, 0.04, 0.9165, 0.007],
      [0.376, 0.06, 0.9185, 0.012],
      [0.356, 0.07, 0.92, 0.017],
      [0.33, 0.071, 0.9195, 0.021],
      [0.3, 0.061, 0.918, 0.022],
      [0.268, 0.044, 0.917, 0.021],
      [0.235, 0.0305, 0.917, 0.018],
      [0.2, 0.0235, 0.9175, 0.015],
      [0.165, 0.02, 0.918, 0.013],
      [0.14, 0.018, 0.9175, 0.012],
      [0.127, 0.0135, 0.915, 0.009],
      [0.122, 0.005, 0.912, 0.005],
    ] as const,
    around = 18,
    grid: Vector3[] = [];
  for (const [z, w, top, falls] of slices)
    for (let j = 0; j < around; j++) {
      const g = ((j + 0.5) / around) * Math.PI * 2,
        x = Math.cos(g),
        up = Math.sin(g) > 0,
        a = Math.abs(x),
        edge = top - falls,
        channel = up && z > 0.15 && z < 0.37 ? 0.0055 * Math.max(0, 1 - (a / 0.3) ** 2) * Math.min(1, w / 0.03) : 0;
      grid.push(
        v(x * w, up ? edge + falls * (1 - a ** 2.6) - channel : edge - 0.007 * Math.abs(Math.sin(g)) ** 0.5 * Math.min(1, w / 0.02), z),
      );
    }
  // The rows go forwards, so the columns have to go the other way round.
  p.skin(
    grid.map((_, i) => grid[i - (i % around) + ((around - (i % around)) % around)]!),
    around,
    (_, j) => (j > around / 2 ? C.rubber : C.shell),
  );
  // Rear light, strapped to the post.
  p.loft(
    [
      [v(0, 0.797, 0.2505), 0.0105, 0.009, 3],
      [v(0, 0.834, 0.2615), 0.0105, 0.009, 3],
    ],
    C.shell,
    { faces: 10, steps: 1, dome: 0.004 },
  );
  p.loft(
    [
      [v(0, 0.7985, 0.2575), 0.0085, 0.006, 3],
      [v(0, 0.8335, 0.268), 0.0085, 0.006, 3],
    ],
    C.light,
    { faces: 10, steps: 1, dome: 0.004 },
  );
}

/** One-piece bar and stem, tape, hoods, levers and computer. */
function cockpit(p: Shaper): void {
  // Spacers and stem, which opens into the bar.
  p.loft(
    [
      [steer(0.8655), 0.0205, 0.0255, 2.2],
      [steer(0.903), 0.0195, 0.0235, 2.2],
    ],
    C.shell,
    { faces: 14, steps: 1, open: true },
  );
  p.loft(
    [
      [v(0, 0.9045, -0.262), 0.0165, 0.0135, 2.6],
      [v(0, 0.908, -0.285), 0.0205, 0.0175, 2.6],
      [v(0, 0.917, -0.335), 0.0185, 0.0165, 2.8],
      [v(0, 0.926, -0.378), 0.024, 0.0125, 2.8],
      [v(0, 0.929, -0.402), 0.036, 0.0095, 2.6],
    ],
    C.carbon,
    { faces: 12, steps: 2, dome: 0.006 },
  );
  p.loft(
    [
      [v(-0.168, 0.928, -0.4035), 0.0125, 0.0115, 2.1],
      [v(-0.13, 0.9295, -0.4), 0.0185, 0.0085, 2.2],
      [v(-0.05, 0.93, -0.3985), 0.02, 0.0082, 2.2],
      [v(0.05, 0.93, -0.3985), 0.02, 0.0082, 2.2],
      [v(0.13, 0.9295, -0.4), 0.0185, 0.0085, 2.2],
      [v(0.168, 0.928, -0.4035), 0.0125, 0.0115, 2.1],
    ],
    C.carbon,
    { faces: 10, steps: 2, open: true },
  );
  for (const s of SIDES) {
    // Bar tape: from the tops, around the hood and down to the drops.
    p.wire(
      [
        v(s * 0.158, 0.9285, -0.4025),
        v(s * 0.184, 0.928, -0.406),
        v(s * 0.2, 0.9275, -0.422),
        v(s * 0.2045, 0.925, -0.45),
        v(s * 0.2065, 0.909, -0.4775),
        v(s * 0.2085, 0.878, -0.4895),
        v(s * 0.2105, 0.842, -0.4775),
        v(s * 0.212, 0.816, -0.445),
        v(s * 0.213, 0.805, -0.405),
        v(s * 0.214, 0.802, -0.355),
      ],
      0.0142,
      C.tape,
      9,
      2,
    );
    p.lathe(
      v(s * 0.158, 0.9285, -0.4025),
      [
        [-0.004, 0.0136],
        [-0.004, 0.0148],
        [0.004, 0.0148],
        [0.004, 0.0136],
      ],
      C.shell,
      12,
    );
    p.loft(
      [
        [v(s * 0.214, 0.802, -0.3555), 0.0128, 0.0128],
        [v(s * 0.214, 0.8018, -0.351), 0.0128, 0.0128],
      ],
      C.shell,
      { faces: 10, steps: 1, dome: 0.003 },
    );
    // Hood: the palm rests on its flat top and the horn stops it.
    p.loft(
      [
        [v(s * 0.2025, 0.9335, -0.418), 0.0125, 0.0125, 2.4],
        [v(s * 0.2035, 0.941, -0.44), 0.0165, 0.0195, 2.5],
        [v(s * 0.2035, 0.948, -0.474), 0.0168, 0.0225, 2.6],
        [v(s * 0.203, 0.959, -0.508), 0.0162, 0.0235, 2.6],
        [v(s * 0.202, 0.978, -0.533), 0.0148, 0.0205, 2.5],
        [v(s * 0.2015, 0.995, -0.5425), 0.0126, 0.0152, 2.3],
        [v(s * 0.2012, 1.0045, -0.5455), 0.0088, 0.0105, 2.1],
      ],
      C.rubber,
      { faces: 12, steps: 2, dome: 0.0022 },
    );
    // Lever: a curved blade, wide at the tip, and its pivot.
    p.loft(
      [
        [v(s * 0.2035, 0.96, -0.532), 0.0095, 0.0075, 2.6],
        [v(s * 0.2045, 0.935, -0.5405), 0.009, 0.006, 2.6],
        [v(s * 0.207, 0.9, -0.541), 0.0072, 0.0042, 2.6],
        [v(s * 0.2105, 0.862, -0.532), 0.0078, 0.0036, 2.6],
        [v(s * 0.214, 0.828, -0.5145), 0.0092, 0.0034, 2.6],
      ],
      C.carbon,
      { faces: 7, steps: 2, dome: 0.006 },
    );
    p.loft(
      [
        [v(s * 0.205, 0.938, -0.524), 0.0062, 0.005, 3],
        [v(s * 0.208, 0.898, -0.5265), 0.005, 0.004, 3],
      ],
      C.alloy,
      { faces: 8, steps: 1, dome: 0.003 },
    ); // gear paddle, behind
  }
  // Computer on its mount, out in front.
  p.loft(
    [
      [v(0, 0.922, -0.405), 0.011, 0.0045, 3],
      [v(0, 0.924, -0.432), 0.0075, 0.0038, 3],
      [v(0, 0.932, -0.455), 0.013, 0.0032, 3],
      [v(0, 0.9335, -0.47), 0.013, 0.0032, 3],
    ],
    C.shell,
    { faces: 8, steps: 2 },
  );
  const face = v(0, 0.978, 0.208),
    along = v(0, 0.208, -0.978),
    at = (t: number, up: number) => v(0, 0.944, -0.46).addScaledVector(along, t).addScaledVector(face, up);
  p.loft(
    [
      [at(-0.041, 0), 0.0245, 0.0072, 5],
      [at(0.041, 0), 0.0245, 0.0072, 5],
    ],
    C.shell,
    { faces: 12, steps: 1, dome: 0.003 },
  );
  // Screen: three rows of figures, too small to be read.
  const xs = [-1, -0.78, -0.42, -0.3, 0.06, 0.18, 0.54, 1],
    ts = [-1, -0.82, -0.4, -0.28, 0.08, 0.2, 0.56, 1];
  p.skin(
    ts.flatMap((t) => xs.map((x) => at(t * 0.034, 0.0076).setX(x * 0.0205))),
    xs.length,
    (i, j) => (i % 2 && j % 2 && i + j < 10 ? C.digit : C.screen),
    false,
  );
}

/** Cassette, chain, rear derailleur and front derailleur. */
function drivetrain(p: Shaper): void {
  COGS.forEach((teeth, i) => {
    const c = REAR_AXLE.clone().setX(cogX(i)),
      next = COGS[i - 1];
    p.washer(c, 0.0017, next ? radius(next) - 0.006 : 0.008, radius(teeth) + 0.0022, i > 8 ? C.alloy : C.steel, 30, {
      teeth,
      tall: 0.0042,
      left: i === COGS.length - 1,
      rim: C.steel,
    });
    // What joins it to the next one, in shadow.
    p.lathe(
      c,
      [
        [-0.0028, radius(teeth) - 0.0075],
        [0, radius(teeth) - 0.0075],
      ],
      C.shell,
      9,
    );
  });
  p.lathe(
    REAR_AXLE,
    [
      [0.058, 0.0165],
      [0.0632, 0.0165],
      [0.0632, 0.006],
    ],
    C.alloy,
    16,
  );

  // Chain: wide and narrow links in turn.
  const run = chainRun(PULLEYS, PITCH),
    X = v(1, 0, 0);
  run.forEach((a, i) => {
    const b = run[(i + 1) % run.length]!,
      T = b.clone().sub(a).normalize(),
      up = T.clone().cross(X).normalize(),
      outer = i % 2 === 0,
      w = outer ? 0.0028 : 0.0019,
      d = outer ? 0.0043 : 0.0037,
      over = outer ? 0.0025 : 0,
      grid: Vector3[] = [];
    for (const [q, back] of [
      [a, -over],
      [b, over],
    ] as const)
      for (const [x, y] of [
        [w, -d],
        [w, d],
        [-w, d],
        [-w, -d],
      ] as const)
        grid.push(
          q
            .clone()
            .addScaledVector(T, back)
            .addScaledVector(up, y)
            .add(v(x, 0, 0)),
        );
    p.skin(grid, 4, outer ? C.chain : C.pin);
  });

  // Rear derailleur: hanger, body with its battery, cage and pulleys.
  const [, low, high] = PULLEYS as [Pulley, Pulley, Pulley, Pulley];
  p.loft(
    [
      [v(0.0665, 0.336, 0.487), 0.0035, 0.009, 3],
      [v(0.0675, 0.308, 0.4955), 0.004, 0.009, 3],
    ],
    C.shell,
    { faces: 8, steps: 1, dome: 0.004 },
  );
  p.lathe(
    v(0.073, 0.307, 0.496),
    [
      [-0.008, 0.0115],
      [0.004, 0.0115],
      [0.006, 0.009],
      [0.006, 0.0002],
    ],
    C.alloy,
    14,
  );
  p.loft(
    [
      [v(0.0745, 0.305, 0.502), 0.0095, 0.0135, 4],
      [v(0.0725, 0.281, 0.488), 0.0115, 0.0165, 5],
      [v(0.0655, 0.256, 0.4665), 0.0095, 0.0145, 4],
    ],
    C.carbon,
    { faces: 12, steps: 1, dome: 0.004 },
  );
  p.loft(
    [
      [v(0.0745, 0.308, 0.522), 0.0095, 0.01, 5],
      [v(0.0745, 0.273, 0.514), 0.0095, 0.01, 5],
    ],
    C.shell,
    { faces: 12, steps: 1, dome: 0.002 },
  );
  p.lathe(
    high.c,
    [
      [0.009, 0.0135],
      [0.0255, 0.0135],
      [0.0275, 0.0115],
      [0.0275, 0.0002],
    ],
    C.alloy,
    12,
  );
  for (const [dx, h] of [
    [0.0075, C.carbon],
    [-0.0075, C.shell],
  ] as const) {
    const q = v(dx, 0, 0);
    p.loft(
      [
        [
          high.c
            .clone()
            .add(q)
            .add(v(0, 0.008, -0.002)),
          0.0011,
          0.0125,
          3,
        ],
        [
          high.c
            .clone()
            .lerp(low.c, 0.55)
            .add(q)
            .add(v(0, 0, 0.005)),
          0.0011,
          0.01,
          3,
        ],
        [
          low.c
            .clone()
            .add(q)
            .add(v(0, -0.007, 0.002)),
          0.0011,
          0.014,
          3,
        ],
      ],
      h,
      { faces: 8, steps: 3 },
    );
  }
  for (const [o, teeth] of [
    [low, 13],
    [high, 12],
  ] as const) {
    p.washer(o.c, 0.0022, 0.004, o.r + 0.001, C.shell, 13, { teeth, tall: 0.005 });
    p.lathe(
      o.c,
      [
        [0.0075, 0.0062],
        [0.0098, 0.0055],
        [0.0098, 0.0002],
      ],
      C.steel,
      10,
    );
  }

  // Front derailleur: body against the seat tube and cage around the chain.
  p.loft(
    [
      [v(0.034, 0.394, 0.1185), 0.0095, 0.011, 5],
      [v(0.031, 0.426, 0.1225), 0.0115, 0.0135, 5],
    ],
    C.shell,
    { faces: 12, steps: 1, dome: 0.003 },
  );
  for (const x of [0.0405, 0.0535])
    p.loft(
      [
        [v(x, 0.392, 0.062), 0.0008, 0.008, 3],
        [v(x, 0.386, 0.1), 0.0008, 0.0115, 3],
        [v(x, 0.366, 0.15), 0.0008, 0.0085, 3],
      ],
      C.alloy,
      { faces: 6, steps: 2 },
    );
}

/** Bottle in its cage: `at`, the bottom, `along` the tube and `off`, how far its middle is from the middle of the tube. */
function bottle(p: Shaper, at: Vector3, along: Vector3, off: number): void {
  const out = v(0, -along.z, along.y).multiplyScalar(along.z < 0 ? 1 : -1),
    q = (t: number, o = 0, x = 0) =>
      at
        .clone()
        .addScaledVector(along, t)
        .addScaledVector(out, off + o)
        .add(v(x, 0, 0)),
    r = 0.0365;
  p.loft(
    [
      [q(0.002), r - 0.003, r - 0.003],
      [q(0.008), r, r],
      [q(0.085), r, r],
      [q(0.096), r - 0.0035, r - 0.0035],
      [q(0.107), r, r],
      [q(0.137), r - 0.0015, r - 0.0015],
      [q(0.15), r - 0.008, r - 0.008],
    ],
    C.waterBottle,
    { faces: 16, steps: 1 },
  );
  p.loft(
    [
      [q(0.147), 0.0275, 0.0275],
      [q(0.16), 0.0265, 0.0265],
      [q(0.165), 0.018, 0.018],
      [q(0.17), 0.0105, 0.0105],
      [q(0.184), 0.0095, 0.0095],
    ],
    C.bottleCap,
    { faces: 11, steps: 1, dome: 0.002 },
  );
  // Cage: a foot, a spine against the tube and two arms that hug the bottle.
  const R = r + 0.0022,
    around = (t: number, a: number) => q(t, -Math.cos(a) * R, Math.sin(a) * R);
  p.loft(
    [
      [q(-0.002, -r + 0.004), 0.013, 0.0016, 3],
      [q(-0.002, r * 0.55), 0.009, 0.0016, 3],
    ],
    C.shell,
    { faces: 6, steps: 1 },
  );
  p.loft(
    [
      [q(-0.002, -R), 0.0125, 0.0022, 3],
      [q(0.1, -R), 0.0125, 0.0022, 3],
    ],
    C.shell,
    { faces: 6, steps: 1 },
  );
  for (const s of SIDES)
    p.wire(
      [around(0.006, s * 0.25), around(0.03, s * 1.1), around(0.06, s * 1.95), around(0.092, s * 1.75), around(0.1, s * 0.25)],
      0.003,
      C.shell,
      5,
      2,
    );
}

/** Wheel with its rim, spokes, hub and rotor. The same one in front and behind: the rotor goes on the left. */
export const wheel = (detail = 1): BufferGeometry => once('wheel', detail, rolling);
function rolling(p: Shaper): void {
  const O = v(0, 0, 0),
    laps = 64,
    arc = (from: number, to: number, n: number, r: number): Profile =>
      Array.from({ length: n + 1 }, (_, i) => {
        const a = from + ((to - from) * i) / n;
        return [Math.sin(a) * r, WHEEL - r + Math.cos(a) * r] as const;
      });
  // 28 mm tyre, wedged into a rim 45 mm deep.
  p.lathe(O, arc(-2.2, 2.2, 6, 0.0142), C.tyre, laps);
  const half: Profile = [
      [0.0104, 0.319],
      [0.0143, 0.306],
      [0.0136, 0.29],
      [0.0105, 0.277],
      [0.0055, 0.2695],
      [0, 0.2675],
    ],
    // Plain marks on the sides of the rim, which let you see it turn.
    marked = (k: number) => Math.floor((k / p.columns(laps)) * 24) % 8 === 1;
  p.lathe(
    O,
    [
      ...half,
      ...half
        .slice(0, -1)
        .reverse()
        .map(([x, r]) => [-x, r] as const),
    ],
    (i, k) => ((i === 1 || i === 8) && marked(k) ? C.decal : C.rim),
    laps,
  );
  p.loft(
    [
      [v(0, 0.27, 0), 0.0024, 0.0024],
      [v(0, 0.238, 0), 0.0024, 0.0024],
    ],
    C.steel,
    { faces: 6, steps: 1 },
  ); // valve
  p.lathe(
    O,
    [
      [-0.048, 0.0001],
      [-0.048, 0.0095],
      [-0.037, 0.011],
      [-0.0335, 0.022],
      [-0.0295, 0.022],
      [-0.0265, 0.0135],
      [0, 0.0115],
      [0.0165, 0.0135],
      [0.0195, 0.0235],
      [0.0225, 0.0235],
      [0.0245, 0.0145],
      [0.048, 0.0115],
      [0.048, 0.0001],
    ],
    C.shell,
    10,
  );
  // 24 flat spokes, twelve per side, that leave the hub at a tangent.
  for (let i = 0; i < 24; i++) {
    const s = i % 2 ? 1 : -1,
      a = (i / 24) * Math.PI * 2,
      b = a + (i % 4 < 2 ? 1.15 : -1.15),
      from = v(s > 0 ? 0.0205 : -0.031, Math.cos(b) * 0.021, Math.sin(b) * 0.021),
      to = v(s * 0.003, Math.cos(a) * 0.271, Math.sin(a) * 0.271);
    p.loft(
      [
        [from, 0.0008, 0.0013, 2],
        [to, 0.0008, 0.0013, 2],
      ],
      C.spoke,
      { faces: 3, steps: 1, open: true },
    );
  }
  // Rotor: a vented track on a dark spider.
  const track: Profile = [
    [0, 0.08],
    [0, 0.0745],
    [0, 0.0715],
    [0, 0.0655],
  ];
  for (const s of SIDES)
    p.lathe(v(-0.0405 + s * 0.0009, 0, 0), s > 0 ? track : [...track].reverse(), (i, k) => (i === 1 && k % 3 === 0 ? null : C.steel), 36);
  p.lathe(
    v(-0.0405, 0, 0),
    [
      [-0.0009, 0.08],
      [0.0009, 0.08],
    ],
    C.steel,
    36,
  );
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    p.loft(
      [
        [v(-0.0405, Math.cos(a) * 0.014, Math.sin(a) * 0.014), 0.0016, 0.007, 4],
        [v(-0.0405, Math.cos(a + 0.35) * 0.068, Math.sin(a + 0.35) * 0.068), 0.0012, 0.0035, 4],
      ],
      C.alloy,
      { faces: 6, steps: 1, open: true },
    );
  }
}

/** Chainrings and cranks around their axle. The right one, down when the rotation is zero. */
export const bottomBracket = (detail = 1): BufferGeometry => once('bottomBracket', detail, pedalled);
function pedalled(p: Shaper): void {
  const O = v(0, 0, 0);
  p.lathe(
    O,
    [
      [-0.064, 0.0135],
      [0.064, 0.0135],
    ],
    C.steel,
    14,
  );
  const ring = O.clone().setX(RING_X);
  p.washer(ring, 0.0022, 0.0885, radius(RING) + 0.0022, C.steel, 60, { teeth: RING, tall: 0.0044 });
  p.washer(ring, 0.0044, 0.0745, 0.0925, C.alloy, 34);
  p.washer(O.clone().setX(0.0402), 0.0022, 0.056, radius(34) + 0.0022, C.steel, 36, { teeth: 34, tall: 0.0044, right: false });
  // Spider with four arms, in two pairs, and their bolts.
  for (const a of [0.62, 1.95, 0.62 + Math.PI, 1.95 + Math.PI]) {
    const at = (r: number, x: number, turn = 0) => v(x, Math.cos(a + turn) * r, Math.sin(a + turn) * r);
    p.loft(
      [
        [at(0.012, 0.055), 0.0055, 0.017, 3],
        [at(0.045, 0.0535), 0.0042, 0.0105, 3],
        [at(0.08, 0.0505), 0.0032, 0.0125, 3],
      ],
      C.carbon,
      { faces: 8, steps: 1, open: true },
    );
    p.lathe(
      at(0.08, 0.0535),
      [
        [-0.001, 0.0045],
        [0.0012, 0.0045],
        [0.0012, 0.0002],
      ],
      C.steel,
      8,
    );
  }
  for (const s of SIDES) {
    // Crank: a boss at the axle, a waist and a rounded end at the pedal.
    p.loft(
      [
        [v(s * 0.0625, s * 0.006, 0), 0.0085, 0.0185, 2.8],
        [v(s * 0.0645, -s * 0.03, 0), 0.0078, 0.0165, 2.8],
        [v(s * 0.0685, -s * CRANK * 0.55, 0), 0.0068, 0.0132, 2.8],
        [v(s * 0.0715, -s * CRANK * 0.94, 0), 0.0064, 0.0125, 2.8],
        [v(s * 0.072, -s * CRANK, 0), 0.0064, 0.0125, 2.6],
      ],
      C.carbon,
      { faces: 10, steps: 2, dome: 0.012 },
    );
    const cap: Profile = [
        [0, 0.0125],
        [0.0022, 0.0115],
        [0.0022, 0.0002],
      ],
      face = (q: Profile) => (s > 0 ? q : q.map(([x, r]) => [-x, r] as const).reverse());
    p.lathe(v(s * 0.0702, 0, 0), face(cap), C.alloy, 14);
    // Pedal: the axle and a round body, which looks the same however it turns under the shoe.
    p.lathe(
      v(s * 0.112, -s * CRANK, 0),
      face([
        [-0.036, 0.0055],
        [-0.022, 0.0055],
        [-0.0215, 0.0095],
        [-0.012, 0.0115],
        [0.008, 0.0115],
        [0.0145, 0.008],
        [0.0155, 0.0002],
      ]),
      C.shell,
      12,
    );
  }
}

/** Brightness of the rear light, from 0 to 1: two flashes in a row every 1.2 s over a faint light. */
const flash = (t: number): number => {
  const q = t % 1.2;
  return q < 0.1 || (q >= 0.25 && q < 0.35) ? 1 : 0.22;
};
/** The rear light on, with its halo: a single flat part, so as not to add draw calls. When moving it blinks; when stopped it stays steady, like real ones. */
export function rearLight(where: Group): (meters: number, dt: number) => void {
  const n = 64,
    px = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const r = Math.hypot((i % n) - 31.5, Math.floor(i / n) - 31.5) / 31.5,
      kernel = Math.min(1, Math.max(0, (0.16 - r) / 0.07)),
      k = Math.max(kernel, 0.75 * Math.max(0, 1 - r) ** 2.4);
    px.set([255, 50 + 130 * kernel, 36 + 110 * kernel, Math.round(255 * k)], i * 4);
  }
  const tex = new DataTexture(px, n, n);
  tex.colorSpace = SRGBColorSpace;
  tex.magFilter = tex.minFilter = LinearFilter;
  tex.needsUpdate = true;
  const halo = new Sprite(new SpriteMaterial({ map: tex, blending: AdditiveBlending, transparent: true, depthWrite: false }));
  halo.scale.setScalar(0.34);
  halo.position.set(0, 0.816, 0.29);
  halo.renderOrder = 22;
  halo.name = 'light';
  where.add(halo);
  let t = 0,
    before: number | null = null,
    idleState = 0;
  return (meters, dt) => {
    idleState = before !== null && Math.abs(meters - before) < 0.3 * dt ? idleState + dt : 0;
    before = meters;
    t += dt;
    const b = idleState > 0.3 ? 0.7 : flash(t);
    halo.material.opacity = b;
  };
}
