// The voice orb: a 3D sphere of flowing particles over a softly lit core. Four states, blended smoothly.
//   idle      slow, slight breathing
//   listening the surface jumps with the microphone level
//   thinking  draws inward while the streams and halo spin up
//   speaking  smooth waves that follow the spoken output
const STATES = ["idle", "listening", "thinking", "speaking"];
const COUNT = 9000;

const COMMON = `precision highp float;
uniform float res, time, spin, level, dark, motion; uniform vec4 w; // w = idle, listening, thinking, speaking
float radius() { return .64 + w.x * .012 * sin(time * 1.3) * motion - w.z * (.12 + .012 * sin(time * 4.6) * motion); }
`;
// ---- core: a shaded ball and its halo
const CORE_VERT = "attribute vec3 p; void main() { gl_Position = vec4(p.xy, 0., 1.); }";
const CORE_FRAG = COMMON + `void main() {
  vec2 p = (2. * gl_FragCoord.xy - res) / res;
  float R = radius() * .97, d = length(p), a = atan(p.y, p.x), k = min(d / R, 1.), z = sqrt(1. - k * k);
  vec3 n = vec3(p / R, z);
  float light = clamp(dot(n, normalize(vec3(-.45, .6, .66))), 0., 1.);
  vec3 c = mix(vec3(.10, .10, .48), vec3(.16, .50, 1.), light);
  c = mix(c, vec3(.92, .36, .88), smoothstep(.1, 1., dot(n, normalize(vec3(.7, -.55, .4)))) * .75);
  c = mix(c, vec3(.55, .95, 1.), pow(light, 5.) * .7);
  float ball = (1. - smoothstep(.72, 1.02, d / R)) * mix(.62, .5, dark) + level * .12 * (w.y + w.w) * (1. - k);
  float comet = pow(.5 + .5 * cos(a - spin * 2.2), 3.);
  float halo = exp(-max(d - R * .8, 0.) * (9. - level * 3. * (w.y + w.w))) * mix(mix(.2, .34, dark), .1 + .75 * comet, w.z) * smoothstep(1., .75, d) * smoothstep(.6, 1., d / R);
  vec3 glow = mix(vec3(.18, .62, 1.), vec3(.86, .42, .95), .5 + .5 * sin(a + spin + 2.4));
  float A = max(ball, halo);
  gl_FragColor = vec4(mix(glow, c, clamp(ball / max(A, .001), 0., 1.)) * A, A);
}`;
// ---- particles: evenly spread points, warped so they gather into streams, then pushed along their normal
const DOT_VERT = COMMON + `attribute vec3 p; varying vec4 tint;
float hash(vec3 q) { q = fract(q * vec3(.1031, .1030, .0973)); q += dot(q, q.yxz + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec3 q) {
  vec3 i = floor(q), f = fract(q); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + 1.), f.x), f.y), f.z);
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
void main() {
  vec3 q = p; float t = time * .35;
  q.xz = rot(spin + w.z * q.y * 1.4) * q.xz;                     // twist while thinking
  vec3 flow = vec3(sin(q.y * 3.1 + t) + sin(q.z * 2.3 - t * .7), sin(q.z * 2.7 + t * .8) + sin(q.x * 3.3 + t * .5), sin(q.x * 2.9 - t) + sin(q.y * 2.1 + t * .6));
  vec3 n = normalize(q + flow * .20);
  float ridge = noise(n * 2.6 + vec3(0., t * .8, t * .5));
  float push = (ridge - .5) * .10;
  push += w.y * level * (.03 + .34 * (noise(n * 3.4 + time * 2.2) - .42) + .14 * (noise(n * 8. - time * 3.2) - .5));
  push += w.w * (.015 + .11 * level) * (sin(n.y * 5. + time * 2.4) * .6 + sin(n.x * 4. - time * 1.7) * .5);
  vec3 v = n * radius() * (1. + push);
  v.yz = rot(-.38) * v.yz; vec3 m = n; m.yz = rot(-.38) * m.yz;  // tip the axis toward the viewer
  float persp = 1. / (1. - v.z * .28);
  gl_Position = vec4(v.xy * persp, 0., 1.);
  float front = smoothstep(-.9, .9, m.z), rim = pow(1. - abs(m.z), 3.);
  float light = clamp(dot(m, normalize(vec3(-.45, .6, .66))), 0., 1.), crest = smoothstep(.45, .8, ridge);
  gl_PointSize = res / 300. * (.75 + 1.5 * front + 1.3 * crest * front) * persp;
  vec3 cold = mix(vec3(.10, .34, .96), vec3(.12, .78, .98), light), warm = vec3(.90, .28, .84);
  vec3 c = mix(cold, warm, smoothstep(.38, .72, noise(n * 1.5 + vec3(t * .3, 4., 0.))) * .85);
  c = mix(c, vec3(1.), front * (crest * .35 + light * light * .35) * mix(.75, 1., dark) + rim * .15 * dark);
  tint = vec4(c, mix(.10, .95, front * front) * mix(.55, 1., max(crest, light)) + rim * .3);
}`;
const DOT_FRAG = `precision mediump float; varying vec4 tint;
void main() { float a = smoothstep(.5, .28, length(gl_PointCoord - .5)) * min(tint.a, 1.); gl_FragColor = vec4(tint.rgb * a, a); }`;

/** getState() -> one of STATES; getLevel(state) -> loudness 0..1; isDark() -> on a dark page */
export function createOrb(canvas, getState, getLevel, isDark) {
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return false; // CSS draws a static ball instead
  const build = (vert, frag, data) => {
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn("orb shader:", gl.getShaderInfoLog(s)); return null; }
      gl.attachShader(program, s);
    }
    gl.bindAttribLocation(program, 0, "p");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.warn("orb program:", gl.getProgramInfoLog(program)); return null; }
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const u = Object.fromEntries(["res", "time", "spin", "level", "dark", "motion", "w"].map((n) => [n, gl.getUniformLocation(program, n)]));
    return { program, buffer, u };
  };
  const points = new Float32Array(COUNT * 3);
  for (let i = 0; i < COUNT; i++) { // Fibonacci sphere
    const y = 1 - (2 * i + 1) / COUNT, r = Math.sqrt(1 - y * y), a = i * 2.399963;
    points.set([Math.cos(a) * r, y, Math.sin(a) * r], i * 3);
  }
  const core = build(CORE_VERT, CORE_FRAG, new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0])), dots = build(DOT_VERT, DOT_FRAG, points);
  if (!core || !dots) return false;
  gl.enableVertexAttribArray(0);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const calm = matchMedia("(prefers-reduced-motion: reduce)"), weights = STATES.map((s) => +(s === getState())), SPIN = [0.12, 0.25, 2.4, 0.35];
  let time = 8, spin = 0, level = 0, before = performance.now();
  const draw = (now) => {
    frame = requestAnimationFrame(draw);
    if (now - before < 15) return; // 60 fps is plenty; leave the GPU to speech recognition
    const dt = Math.min(0.1, Math.max(0, (now - before) / 1000)), state = getState(), slow = calm.matches ? 0.2 : 1;
    before = now;
    const ease = 1 - Math.exp(-dt * 7), target = getLevel(state);
    weights.forEach((v, i) => { weights[i] = v + ((STATES[i] === state ? 1 : 0) - v) * ease; });
    level += (target - level) * (1 - Math.exp(-dt * (target > level ? 22 : 10))); // jump up fast, fall gently
    time += dt * slow;
    spin += dt * slow * weights.reduce((s, v, i) => s + v * SPIN[i], 0);
    canvas.dataset.state = state;
    const size = Math.round(canvas.clientWidth * Math.min(2, devicePixelRatio));
    if (size && (canvas.width !== size || canvas.height !== size)) canvas.width = canvas.height = size;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const [{ program, buffer, u }, mode, count] of [[core, gl.TRIANGLES, 3], [dots, gl.POINTS, COUNT]]) {
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.uniform1f(u.res, canvas.width); gl.uniform1f(u.time, time); gl.uniform1f(u.spin, spin); gl.uniform1f(u.level, level);
      gl.uniform1f(u.dark, isDark() ? 1 : 0); gl.uniform1f(u.motion, calm.matches ? 0 : 1); gl.uniform4fv(u.w, weights);
      gl.drawArrays(mode, 0, count);
    }
  };
  let frame = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(frame);
}
