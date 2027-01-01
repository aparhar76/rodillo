import { BufferAttribute, BufferGeometry, CustomBlending, MaxEquation, Mesh, OneFactor, ShaderMaterial } from 'three';
import { COLOR } from './glsl';
import type { Uniforms } from './road';

type Point = [number, number];
/** A glowing tube: its color as a hue from 0 to 1 (or -1, white) and the points it goes through. */
type Tube = [hue: number, points: Point[]];

const arc = (x: number, y: number, rx: number, ry = rx, from = 0, until = 360, n = 28): Point[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = ((from + ((until - from) * i) / n) * Math.PI) / 180;
    return [x + rx * Math.cos(a), y + ry * Math.sin(a)];
  });
const RED = 0,
  ORANGE = 0.09,
  YELLOW = 0.17,
  GREEN = 0.36,
  CYAN = 0.5,
  BLUE = 0.6,
  VIOLET = 0.77,
  PINK = 0.9,
  WHITE = -1;
/** Two closed eyes and a smile. */
const face = (x: number, y: number, k = 1): Tube[] => [
  [WHITE, arc(x - 0.17 * k, y, 0.07 * k, 0.07 * k, 0, 180, 8)],
  [WHITE, arc(x + 0.17 * k, y, 0.07 * k, 0.07 * k, 0, 180, 8)],
  [WHITE, arc(x, y - 0.06 * k, 0.09 * k, 0.09 * k, 180, 360, 8)],
];
/** Signs of our own, for things a rider likes. Inside a square from -1 to 1. */
export const FIGURES: Record<string, Tube[]> = {
  bottle: [
    [
      YELLOW,
      [
        [-0.4, 0.15],
        [-0.4, -0.85],
        [-0.3, -0.95],
        [0.3, -0.95],
        [0.4, -0.85],
        [0.4, 0.15],
        [0.3, 0.27],
        [0.4, 0.4],
        [0.3, 0.55],
        [-0.3, 0.55],
        [-0.4, 0.4],
        [-0.3, 0.27],
        [-0.4, 0.15],
      ],
    ],
    [
      WHITE,
      [
        [-0.3, 0.55],
        [-0.24, 0.74],
        [0.24, 0.74],
        [0.3, 0.55],
      ],
    ],
    [
      PINK,
      [
        [-0.1, 0.74],
        [-0.1, 0.95],
        [0.1, 0.95],
        [0.1, 0.74],
      ],
    ],
    ...face(0, -0.3, 1.1),
  ],
  bike: [
    [CYAN, arc(-0.55, -0.35, 0.38)],
    [CYAN, arc(0.55, -0.35, 0.38)],
    [
      PINK,
      [
        [-0.55, -0.35],
        [-0.2, 0.25],
        [0.36, 0.25],
        [-0.02, -0.38],
        [-0.55, -0.35],
      ],
    ],
    [
      PINK,
      [
        [-0.02, -0.38],
        [-0.26, 0.42],
      ],
    ],
    [
      PINK,
      [
        [0.55, -0.35],
        [0.32, 0.45],
      ],
    ],
    [
      YELLOW,
      [
        [-0.42, 0.44],
        [-0.12, 0.44],
      ],
    ],
    [
      YELLOW,
      [
        [0.2, 0.5],
        [0.44, 0.52],
        [0.52, 0.42],
        [0.44, 0.32],
      ],
    ],
  ],
  helmet: [
    [RED, [...arc(0, -0.2, 0.8, 0.8, 0, 180), [-0.86, -0.36], [0.6, -0.36], [0.8, -0.2]]],
    [WHITE, arc(-0.32, -0.12, 0.16, 0.5, 15, 150, 14)],
    [WHITE, arc(0.05, -0.12, 0.16, 0.58, 15, 150, 14)],
    [WHITE, arc(0.42, -0.12, 0.14, 0.44, 15, 150, 14)],
    [
      YELLOW,
      [
        [-0.4, -0.36],
        [-0.1, -0.8],
        [0.2, -0.36],
      ],
    ],
  ],
  mountain: [
    [
      GREEN,
      [
        [-0.95, -0.6],
        [-0.25, 0.65],
        [0.1, 0.05],
        [0.38, 0.42],
        [0.95, -0.6],
        [-0.95, -0.6],
      ],
    ],
    [
      WHITE,
      [
        [-0.5, 0.2],
        [-0.36, 0.08],
        [-0.25, 0.24],
        [-0.12, 0.1],
        [0, 0.22],
      ],
    ],
    [YELLOW, arc(0.62, 0.68, 0.18)],
    ...face(-0.2, -0.25, 0.9),
  ],
  cloud: [
    [
      CYAN,
      [
        ...arc(0.55, -0.15, 0.36, 0.36, -90, 70, 12),
        ...arc(0.08, 0.2, 0.46, 0.46, 20, 160, 16),
        ...arc(-0.52, -0.12, 0.38, 0.38, 100, 270, 14),
        [0.55, -0.51],
      ],
    ],
    [
      BLUE,
      [
        [-0.4, -0.7],
        [-0.48, -0.92],
      ],
    ],
    [
      BLUE,
      [
        [0, -0.7],
        [-0.08, -0.92],
      ],
    ],
    [
      BLUE,
      [
        [0.4, -0.7],
        [0.32, -0.92],
      ],
    ],
    ...face(0, -0.08, 1.2),
  ],
  cat: [
    [ORANGE, [...arc(0, -0.15, 0.75, 0.65, -230, 50, 36), [0.62, 0.85], [0.2, 0.5], [-0.2, 0.5], [-0.62, 0.85], [-0.48, 0.35]]],
    [
      WHITE,
      [
        [-0.5, -0.2],
        [-0.98, -0.1],
      ],
    ],
    [
      WHITE,
      [
        [-0.5, -0.32],
        [-0.95, -0.4],
      ],
    ],
    [
      WHITE,
      [
        [0.5, -0.2],
        [0.98, -0.1],
      ],
    ],
    [
      WHITE,
      [
        [0.5, -0.32],
        [0.95, -0.4],
      ],
    ],
    ...face(0, -0.1, 1.5),
  ],
  cup: [
    [
      RED,
      [
        [-0.6, 0.2],
        [-0.5, -0.6],
        [-0.35, -0.75],
        [0.3, -0.75],
        [0.45, -0.6],
        [0.55, 0.2],
        [-0.6, 0.2],
      ],
    ],
    [RED, arc(0.55, -0.2, 0.32, 0.26, -100, 85, 14)],
    [
      WHITE,
      [
        [-0.3, 0.4],
        [-0.2, 0.55],
        [-0.32, 0.7],
        [-0.22, 0.88],
      ],
    ],
    [
      WHITE,
      [
        [0.1, 0.4],
        [0.2, 0.55],
        [0.08, 0.7],
        [0.18, 0.88],
      ],
    ],
    ...face(-0.03, -0.2, 1.1),
  ],
  bolt: [
    [
      YELLOW,
      [
        [0.2, 0.95],
        [-0.55, -0.1],
        [-0.05, -0.1],
        [-0.25, -0.95],
        [0.55, 0.2],
        [0.05, 0.2],
        [0.2, 0.95],
      ],
    ],
  ],
  heart: [
    [
      PINK,
      Array.from({ length: 41 }, (_, i): Point => {
        const a = (i / 40) * Math.PI * 2;
        return [0.85 * Math.sin(a) ** 3, 0.053 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))];
      }),
    ],
    ...face(0, 0.12, 1.4),
  ],
  wheel: [
    [VIOLET, arc(0, 0, 0.92)],
    [CYAN, arc(0, 0, 0.74)],
    [WHITE, arc(0, 0, 0.12, 0.12, 0, 360, 12)],
    ...Array.from({ length: 8 }, (_, i): Tube => {
      const a = (i / 8) * Math.PI * 2;
      return [
        YELLOW,
        [
          [Math.cos(a) * 0.12, Math.sin(a) * 0.12],
          [Math.cos(a + 0.3) * 0.74, Math.sin(a + 0.3) * 0.74],
        ],
      ];
    }),
  ],
};
const GLOW = 0.13;

/** A neon sign that floats and always faces the camera. Every stretch of tube is a flat strip that carries its own glow, so nothing has to be blurred. */
export function createNeon(figure: string, r: number, u: Uniforms): Mesh<BufferGeometry, ShaderMaterial> {
  const pos: number[] = [],
    ends: number[] = [],
    hue: number[] = [],
    idx: number[] = [];
  for (const [h, p] of FIGURES[figure] ?? FIGURES.bolt!)
    for (let i = 1; i < p.length; i++) {
      const [a, b] = [p[i - 1]!, p[i]!],
        l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1,
        x = ((b[0] - a[0]) / l) * GLOW,
        y = ((b[1] - a[1]) / l) * GLOW,
        n = pos.length / 3;
      for (const [q, s, t] of [
        [a, -1, -1],
        [a, -1, 1],
        [b, 1, -1],
        [b, 1, 1],
      ] as const) {
        pos.push(q[0] + s * x - t * y, q[1] + s * y + t * x, 0);
        ends.push(...a, ...b);
        hue.push(h);
      }
      idx.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('aEnds', new BufferAttribute(new Float32Array(ends), 4));
  g.setAttribute('aHue', new BufferAttribute(new Float32Array(hue), 1));
  g.setIndex(idx);
  const o = new Mesh(
    g,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      // The brightest wins instead of adding up: that way the joints between stretches do not show.
      blending: CustomBlending,
      blendEquation: MaxEquation,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      uniforms: { uTime: u.uTime },
      vertexShader: /* glsl */ `attribute vec4 aEnds; attribute float aHue; varying vec2 vQ; varying vec4 vEnds; varying float vHue, vR;
      void main() { vQ = position.xy; vEnds = aEnds; vHue = aHue; vR = modelMatrix[3].x; vec4 c = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        c.xy += position.xy * length(modelMatrix[0].xyz); gl_Position = projectionMatrix * c; }`,
      fragmentShader: /* glsl */ `varying vec2 vQ; varying vec4 vEnds; varying float vHue, vR; uniform float uTime; ${COLOR}
      void main() {
        vec2 a = vQ - vEnds.xy, b = vEnds.zw - vEnds.xy; float t = dot(a, b) / max(dot(b, b), 1e-6);
        float d = length(a - b * clamp(t, 0.0, 1.0)), w = max(fwidth(d), 0.004);
        float core = 1.0 - smoothstep(0.020 - w * 0.5, 0.020 + w, d), glow = pow(max(0.0, 1.0 - d / ${GLOW.toFixed(2)}), 2.6);
        vec3 c = vHue < 0.0 ? vec3(0.85, 0.92, 1.0) : rainbow(vHue);
        float buzz = 0.93 + 0.07 * sin(uTime * 3.0 + vR);
        gl_FragColor = vec4((c * glow * 0.55 + mix(c, vec3(1.0), 0.45) * core) * buzz, 1.0);
        #include <colorspace_fragment>
      }`,
    }),
  );
  o.scale.setScalar(r);
  o.renderOrder = -3; // like the halos: before the road
  o.frustumCulled = false;
  o.name = 'neon';
  return o;
}
