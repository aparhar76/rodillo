/** Bare rock on steep ground. Seen from above, the aerial photo has nothing to say about a wall: it stretches into streaks.
 *  Here the rock is projected from the sides, and the photo only decides where it is and how light it is. Needs `tRock` (`tools/rock.py`). */
export const ROCK = /* glsl */ `varying vec3 vUpright; uniform sampler2D tRock; vec3 vTilt = vec3(0.0);
/** Steepness from 0, flat, to 1, vertical. Of the smoothed relief, not of each triangle. */
float steepness() { return 1.0 - clamp(normalize(vUpright).y, 0.0, 1.0); }
/** How gray the photo is: rock and scree, not grass. */
float grayness(vec3 photo) {
  float sum = photo.r + photo.g + photo.b + 1e-3, green = (2.0 * photo.g - photo.r - photo.b) / sum;
  return (1.0 - smoothstep(0.015, 0.10, green)) * smoothstep(0.10, 0.30, sum);
}
/** The photo with more color, greener where there is grass: a gray summit stays gray. */
vec3 livelyPhoto(vec3 photo) {
  return mix(vec3(dot(photo, vec3(0.3, 0.6, 0.1))), photo, 1.35) * mix(vec3(0.86, 1.05, 0.72), vec3(0.93, 0.92, 0.84), grayness(photo)) + vec3(0.006, 0.016, 0.0);
}
/** A ground texture seen from the side, for slopes where from above it would stretch. */
vec3 sideways(sampler2D t, float size, vec3 dx, vec3 dy) {
  vec3 p = vWorld / size; vec2 w = pow(abs(vUpright.xz), vec2(4.0)) + 1e-5; w /= w.x + w.y;
  return w.x * textureGrad(t, p.zy, dx.zy / size, dy.zy / size).rgb + w.y * textureGrad(t, p.xy, dx.xy / size, dy.xy / size).rgb;
}
/** How much rock there is, from 0 to 1: gray and light in the photo on a slope, or a slope so steep that nothing holds on. */
float rockiness(vec3 photo, float steep, float noise) {
  return clamp(grayness(photo) * smoothstep(0.10, 0.27, steep + (noise - 0.5) * 0.10) + smoothstep(0.36, 0.52, steep + (noise - 0.5) * 0.30), 0.0, 1.0);
}
vec3 rockLayer(vec2 w, vec3 dx, vec3 dy, float size, inout vec3 tilt, float weight) {
  vec3 p = vWorld / size, a = textureGrad(tRock, p.zy, dx.zy / size, dy.zy / size).xyz, b = textureGrad(tRock, p.xy, dx.xy / size, dy.xy / size).xyz;
  tilt += weight * (w.x * vec3(0.0, a.y * 2.0 - 1.0, a.x * 2.0 - 1.0) + w.y * vec3(b.xy * 2.0 - 1.0, 0.0));
  return vec3(w.x * a.z + w.y * b.z);
}
/** Paints the rock over \`col\`. The scale grows with distance, so it is neither a smear nearby nor sand far away. */
vec3 withRock(vec3 col, vec3 photo, float rock, float d, vec3 dx, vec3 dy) {
  if (rock < 0.01) return col;
  vec3 n = normalize(vUpright), tilt = vec3(0.0);
  vec2 w = pow(abs(n.xz), vec2(4.0)) + 1e-5; w /= w.x + w.y;
  float far = smoothstep(350.0, 900.0, d), tone = 0.55 * rockLayer(w, dx, dy, 83.0, tilt, 0.75).x;
  if (far < 1.0) tone += (1.0 - far) * 0.45 * rockLayer(w, dx, dy, 13.0, tilt, 0.6 * (1.0 - far)).x;
  if (far > 0.0) tone += far * 0.45 * rockLayer(w, dx, dy, 470.0, tilt, 0.9 * far).x;
  vTilt = tilt * rock;
  float light = dot(photo, vec3(0.3, 0.6, 0.1));
  vec3 stone = mix(vec3(0.30, 0.285, 0.255), vec3(0.42, 0.41, 0.385), smoothstep(0.08, 0.35, light));
  stone = mix(stone, stone * vec3(0.72, 0.78, 0.56), smoothstep(0.45, 0.8, texture2D(uNoise, vWorld.xz / 61.0 + vWorld.y / 90.0).g) * 0.6); // moss and damp
  return mix(col, stone * smoothstep(0.05, 0.95, tone) * 1.35, smoothstep(0.25, 0.75, rock + (tone - 0.55) * 0.8));
}`;
/** The smoothed normal, in the world. No mesh of the relief is rotated. */
export const ROCK_VERTEX: [string, string] = ['varying vec3 vUpright;', 'vUpright = normal;'];
/** Goes in \`normal\`: the relief of the rock catches the light. */
export const ROCK_NORMAL = 'normal = normalize(normal + (viewMatrix * vec4(vTilt, 0.0)).xyz * 1.1);';
