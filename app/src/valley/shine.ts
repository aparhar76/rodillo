import { BufferAttribute, type BufferGeometry } from 'three';
import { C, color } from './parts';
import type { Chunks } from './light';

/** What each surface is like: roughness, how much of a metal it is and how much sky it reflects. */
type Surface = [roughness: number, metal: number, sky: number];
const SURFACES: Partial<Record<keyof typeof C, Surface>> = {
  onFrame: [0.24, 0.3, 1],
  carbon: [0.38, 0, 1],
  shell: [0.6, 0, 0.7],
  rim: [0.42, 0, 1],
  decal: [0.42, 0, 0.9],
  metal: [0.3, 0.9, 1],
  steel: [0.34, 0.9, 1],
  chain: [0.42, 0.85, 0.9],
  pin: [0.5, 0.8, 0.8],
  alloy: [0.4, 0.8, 1],
  spoke: [0.4, 0.6, 0.8],
  tyre: [0.88, 0, 0.35],
  rubber: [0.8, 0, 0.4],
  tape: [0.78, 0, 0.4],
  waterBottle: [0.42, 0, 0.7],
  bottleCap: [0.55, 0, 0.6],
  screen: [0.12, 0, 1],
  digit: [0.12, 0, 1],
  light: [0.2, 0, 1],
  lens: [0.16, 0, 1],
  hull: [0.45, 0, 0.5],
  shoeItem: [0.5, 0, 0.4],
};
/** Notes the surface of every vertex by its color. It has to come before the bike and the clothing are painted in another one. */
export function polish(g: BufferGeometry): BufferGeometry {
  const c = g.getAttribute('color'),
    known = new Map(
      (Object.entries(SURFACES) as [keyof typeof C, Surface][]).map(([k, s]) => [color(C[k]).toArray().map(Math.fround).join(), s]),
    ),
    a = new Uint8Array(c.count * 3);
  for (let i = 0; i < c.count; i++) {
    const s = known.get(`${c.getX(i)},${c.getY(i)},${c.getZ(i)}`);
    if (s)
      a.set(
        s.map((x) => Math.round(x * 255)),
        i * 3,
      );
  }
  g.setAttribute('surface', new BufferAttribute(a, 3, true));
  return g;
}
/** A single material with paint, rubber, carbon and metal in it. What is not on the list, skin and cloth, reads zeros and stays matt. */
export const SHINE = {
  vertex: ['attribute vec3 surface; varying vec3 vSurface;', 'vSurface = surface;'] as [string, string],
  fragment: 'varying vec3 vSurface;',
  normal: 'if (vSurface.x > 0.0) { roughnessFactor = vSurface.x; metalnessFactor = vSurface.y; }',
  // There is no environment map: a sky, a bright horizon and the ground, taken from the hemisphere light so that space has its own.
  ambience: `#if NUM_HEMI_LIGHTS > 0
  if (vSurface.z > 0.0) {
    float up = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix).y, blur = 0.03 + 0.7 * material.roughness * material.roughness;
    vec3 sky = hemisphereLights[0].skyColor * mix(1.7, 0.9, sqrt(max(up, 0.0)));
    // The bike reflects the roadway, not the meadows.
    vec3 road = vec3(0.75 * dot(hemisphereLights[0].groundColor, vec3(0.2126, 0.7152, 0.0722)));
    radiance += vSurface.z * RECIPROCAL_PI * mix(road, sky, smoothstep(-blur, blur, up));
  }
#endif`,
} satisfies Partial<Chunks>;
