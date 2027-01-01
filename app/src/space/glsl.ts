import { Vector3 } from 'three';

/** The sun, low over the edge of the planet. */
export const STAR = new Vector3(0.78, 0.13, -0.42).normalize();
/** Toward the center of the planet: leaning, so its edge climbs on one side and sinks on the other. */
export const DOWN = new Vector3(0.44, -1, 0.14).normalize();

/** Colors of the road and how a color that glows ends up on screen: it saturates softly, without going gray. */
export const COLOR = /* glsl */ `
const vec3 STAR = vec3(${STAR.toArray().map((x) => x.toFixed(4))});
vec3 rainbow(float h) {
  vec3 c = 0.5 + 0.5 * cos(6.28318 * (h + vec3(0.0, 0.667, 0.333)));
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.75);
  return c * (1.0 + 0.45 * min(c.r, c.g) * (1.0 - c.b)); // a dark yellow is olive: that one shines more
}
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec3 finish(vec3 c) { return 1.0 - exp(-c * 1.35); }`;
/** From the drone, the road that passes over the rider would hide them. `seen` says how much of a point is left, from 0 to 1. */
export const SEEN = /* glsl */ `
uniform vec3 uOver; // height from which it is in the way, how far from the camera, and how much is left of the glass
float seen(vec3 w) { return w.y > uOver.x ? mix(uOver.z, 1.0, smoothstep(uOver.y - 25.0, uOver.y, distance(cameraPosition, w))) : 1.0; }`;
