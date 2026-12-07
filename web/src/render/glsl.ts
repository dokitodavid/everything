/** Trechos GLSL compartilhados pelos shaders do Sistema Solar. */

/** Ruído simplex 3D (Ashima Arts / Stefan Gustavson, licença MIT). */
export const NOISE = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 10.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0))
    + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`;

/**
 * Eclipses: fração do disco solar visível de um ponto, com até MAX_OCC ocultadores esféricos.
 * Ângulos pequenos calculados com atan(|a×b|, a·b): acos perde precisão em float32 perto de 0.
 */
export const ECLIPSE = /* glsl */ `
#define MAX_OCC 2
uniform vec3 sunPosView;
uniform float sunRadius;
uniform vec4 occluders[MAX_OCC];
uniform int occCount;

// área de sobreposição de dois discos (raios r, R; separação d), como fração do disco r
float diskOverlap(float r, float R, float d) {
  if (d >= r + R) return 0.0;
  if (d <= abs(R - r)) return R >= r ? 1.0 : (R * R) / (r * r);
  float r2 = r * r, R2 = R * R;
  float a1 = acos(clamp((d * d + r2 - R2) / (2.0 * d * r), -1.0, 1.0));
  float a2 = acos(clamp((d * d + R2 - r2) / (2.0 * d * R), -1.0, 1.0));
  float k = sqrt(max(0.0, (-d + r + R) * (d + r - R) * (d - r + R) * (d + r + R)));
  return (r2 * a1 + R2 * a2 - 0.5 * k) / (3.14159265 * r2);
}

float sunVisibility(vec3 p) {
  float vis = 1.0;
  if (occCount == 0) return vis;
  vec3 toSun = sunPosView - p;
  float ds = length(toSun);
  vec3 sd = toSun / ds;
  float sinS = min(1.0, sunRadius / ds);
  for (int i = 0; i < MAX_OCC; i++) {
    if (i >= occCount) break;
    vec3 to = occluders[i].xyz - p;
    float d = length(to);
    if (d < occluders[i].w * 1.0001 || dot(to, sd) <= 0.0) continue;
    vec3 od = to / d;
    // os discos só se tocam se a separação < soma dos raios: cos(sep) > cos(rs + ro), sem trigonometria.
    // Quase sempre não há eclipse, e o pixel sai daqui sem asin/atan
    float sinO = min(1.0, occluders[i].w / d);
    float c = dot(sd, od);
    if (c <= sqrt(1.0 - sinS * sinS) * sqrt(1.0 - sinO * sinO) - sinS * sinO) continue;
    float sep = atan(length(cross(sd, od)), c);
    vis *= 1.0 - diskOverlap(asin(sinS), asin(sinO), sep);
  }
  return vis;
}
`;

export const PHASE = /* glsl */ `
float phaseRayleigh(float c) { return 0.0596831 * (1.0 + c * c); }
float phaseHG(float c, float g) {
  float g2 = g * g;
  float k = max(1e-4, 1.0 + g2 - 2.0 * g * c);
  return 0.0795775 * (1.0 - g2) / (k * sqrt(k));  // k^1,5 sem pow
}
`;
