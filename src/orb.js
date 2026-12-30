// The voice orb: one WebGL shader, four states blended smoothly.
//   idle      slow, slight breathing
//   listening rim jumps with the microphone level
//   thinking  halo spins faster and the ball draws inward
//   speaking  smooth waves that follow the spoken output
const STATES = ["idle", "listening", "thinking", "speaking"];
const VERT = "attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }";
const FRAG = `precision highp float;
uniform vec2 res; uniform float time, spin, level, motion; uniform vec4 w; // w = idle, listening, thinking, speaking
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
float fbm(vec2 p) { float s = 0., a = .5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 7.1; a *= .5; } return s; }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
void main() {
  vec2 p = (2. * gl_FragCoord.xy - res) / res.y;
  float d = length(p), a = atan(p.y, p.x);
  vec2 dir = p / max(d, 1e-4);

  float R = .60;
  R += w.x * .014 * sin(time * 1.3) * motion;
  R += w.y * level * (.03 + .15 * (noise(dir * 3. + time * 2.4) - .35) + .05 * (noise(dir * 8. - time * 3.6) - .5));
  R -= w.z * (.11 + .012 * sin(time * 4.6) * motion);
  R += w.w * (.012 + .07 * level) * (sin(a * 3. + time * 2.1) * .55 + sin(a * 5. - time * 1.5) * .3 + sin(a * 2. - time) * .35);

  // flowing interior
  vec2 q = rot(spin + w.z * (1. - d) * 2.2) * p;
  float n1 = fbm(q * 1.9 + vec2(time * .16, 0.)), n2 = fbm(q * 2.4 + n1 * 1.8 - time * .11);
  vec3 deep = vec3(.05, .12, .46), blue = vec3(.10, .46, 1.), cyan = vec3(.30, .93, .98), pink = vec3(.93, .36, .86);
  vec3 col = mix(deep, blue, smoothstep(.2, .65, n1));
  col = mix(col, cyan, smoothstep(.42, .78, n2));
  col = mix(col, pink, smoothstep(.45, .8, fbm(rot(-spin * .7) * p * 1.7 + 3.)) * .75);
  float k = clamp(d / max(R, .01), 0., 1.), z = sqrt(1. - k * k);
  col *= .72 + .45 * z;
  col += cyan * pow(k, 7.) * .75;                                       // glassy rim
  col += vec3(1.) * smoothstep(.34, 0., length(p / R - vec2(-.34, .46))) * .38; // highlight
  col += (w.y + w.w) * level * .22;

  float px = 2. / res.y, ball = 1. - smoothstep(R - px, R + px, d), out_ = max(d - R, 0.);
  // halo: tight and rotating while thinking, wider with sound
  float reach = mix(9., 14., w.z) - 3.5 * level * (w.y + w.w);
  float comet = pow(.5 + .5 * cos(a - spin * 2.2), 3.);
  float halo = exp(-out_ * reach) * mix(.5, .15 + 1.0 * comet, w.z) * smoothstep(1., .8, d);
  vec3 glow = mix(blue, mix(cyan, pink, .5 + .5 * sin(a + spin)), .6);
  float alpha = max(ball, halo);
  gl_FragColor = vec4(mix(glow, min(col, 1.), ball) * alpha, alpha); // premultiplied
}`;

/** getState() -> one of STATES; getLevel(state) -> loudness 0..1 */
export function createOrb(canvas, getState, getLevel) {
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return false; // CSS draws a static ball instead
  const program = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn("orb shader:", gl.getShaderInfoLog(s)); return false; }
    gl.attachShader(program, s);
  }
  gl.linkProgram(program); gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries(["res", "time", "spin", "level", "motion", "w"].map((n) => [n, gl.getUniformLocation(program, n)]));

  const calm = matchMedia("(prefers-reduced-motion: reduce)"), weights = [1, 0, 0, 0], SPIN = [0.1, 0.25, 2.6, 0.4];
  let time = 0, spin = 0, level = 0, before = performance.now();
  let frame = requestAnimationFrame(function draw(now) {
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
    if (size && (canvas.width !== size || canvas.height !== size)) { canvas.width = canvas.height = size; gl.viewport(0, 0, size, size); }
    gl.uniform2f(u.res, canvas.width, canvas.height);
    gl.uniform1f(u.time, time); gl.uniform1f(u.spin, spin); gl.uniform1f(u.level, level);
    gl.uniform1f(u.motion, calm.matches ? 0 : 1); gl.uniform4fv(u.w, weights);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  });
  return () => cancelAnimationFrame(frame);
}
