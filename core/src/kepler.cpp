#include "universe/kepler.hpp"

#include <algorithm>
#include <cmath>

namespace uv {

namespace {
constexpr double kPi = 3.14159265358979323846;
constexpr double kTau = 2 * kPi;

double wrap_pi(double x) {
    x = std::fmod(x + kPi, kTau);
    if (x < 0) x += kTau;
    return x - kPi;
}

// Gira (sen x, cos x) para (sen(x+d), cos(x+d)) com séries de Taylor; |d| < 0,05
// dá erro < 1e-12 sem nenhuma chamada a sin/cos.
inline void rotate_small(double& s, double& c, double d) {
    const double d2 = d * d;
    const double sd = d * (1 - d2 / 6 * (1 - d2 / 20 * (1 - d2 / 42)));
    const double cd = 1 - d2 / 2 * (1 - d2 / 12 * (1 - d2 / 30));
    const double s0 = s;
    s = s0 * cd + c * sd;
    c = c * cd - s0 * sd;
}

// Vetores P (para o periapsis) e Q (90° à frente, no plano da órbita).
void perifocal_basis(double i, double raan, double argp, Vec3& P, Vec3& Q) {
    const double cO = std::cos(raan), sO = std::sin(raan);
    const double cw = std::cos(argp), sw = std::sin(argp);
    const double ci = std::cos(i), si = std::sin(i);
    P = {cO * cw - sO * sw * ci, sO * cw + cO * sw * ci, sw * si};
    Q = {-cO * sw - sO * cw * ci, -sO * sw + cO * cw * ci, cw * si};
}
}  // namespace

double solve_kepler(double M, double e) {
    M = wrap_pi(M);
    // chute inicial robusto também para e alto
    double E = e < 0.8 ? M + e * std::sin(M) : (M >= 0 ? kPi : -kPi);
    for (int k = 0; k < 50; ++k) {
        const double f = E - e * std::sin(E) - M;
        const double fp = 1 - e * std::cos(E);
        const double dE = f / fp;
        E -= dE;
        if (std::abs(dE) < 1e-14) break;
    }
    return E;
}

void elements_to_state(const Elements& el, double mu, Vec3& r, Vec3& v) {
    Vec3 P, Q;
    perifocal_basis(el.i, el.raan, el.argp, P, Q);
    const double E = solve_kepler(el.M, el.e);
    const double cE = std::cos(E), sE = std::sin(E);
    const double b = el.a * std::sqrt(1 - el.e * el.e);
    const double n = std::sqrt(mu / (el.a * el.a * el.a));
    const double Edot = n / (1 - el.e * cE);
    r = P * (el.a * (cE - el.e)) + Q * (b * sE);
    v = P * (-el.a * sE * Edot) + Q * (b * cE * Edot);
}

Elements state_to_elements(const Vec3& r, const Vec3& v, double mu) {
    const double rm = norm(r);
    const double v2 = dot(v, v);
    const Vec3 h = cross(r, v);
    const double hm = norm(h);
    const double rv = dot(r, v);
    const Vec3 evec = (r * (v2 - mu / rm) - v * rv) * (1 / mu);
    const double e = norm(evec);
    const double a = 1 / (2 / rm - v2 / mu);
    const double i = std::acos(std::clamp(h.z / hm, -1.0, 1.0));

    const Vec3 node{-h.y, h.x, 0};
    const double nm = norm(node);
    double raan = nm > 1e-12 ? std::atan2(node.y, node.x) : 0;
    if (raan < 0) raan += kTau;

    // direção de referência no plano: nó (ou x, se a órbita é equatorial)
    const Vec3 ref = nm > 1e-12 ? node * (1 / nm) : Vec3{1, 0, 0};
    const Vec3 refPerp = cross(h * (1 / hm), ref);

    double argp = 0, nu;
    if (e > 1e-12) {
        argp = std::atan2(dot(evec, refPerp), dot(evec, ref));
        if (argp < 0) argp += kTau;
        const Vec3 eh = evec * (1 / e);
        nu = std::atan2(dot(cross(eh, r), h) / hm, dot(eh, r));
    } else {
        nu = std::atan2(dot(r, refPerp), dot(r, ref));  // circular: mede a partir do nó
    }
    // anomalia verdadeira -> excêntrica -> média
    const double E = 2 * std::atan2(std::sqrt(std::max(0.0, 1 - e)) * std::sin(nu / 2),
                                    std::sqrt(1 + e) * std::cos(nu / 2));
    double M = E - e * std::sin(E);
    if (M < 0) M += kTau;
    return {a, e, i, raan, argp, M};
}

void OrbitBatch::set(const float* elems, std::size_t n, double mu) {
    orbits_.resize(n);
    for (std::size_t k = 0; k < n; ++k) {
        const float* el = elems + 6 * k;
        Orbit& o = orbits_[k];
        o.a = el[0];
        o.e = el[1];
        o.valid = o.a > 0 && o.e >= 0 && o.e < 1;
        if (!o.valid) continue;
        o.b = o.a * std::sqrt(1 - o.e * o.e);
        o.n = std::sqrt(mu / (o.a * o.a * o.a));
        o.M0 = el[5];
        Vec3 P, Q;
        perifocal_basis(el[2], el[3], el[4], P, Q);
        o.P[0] = P.x; o.P[1] = P.y; o.P[2] = P.z;
        o.Q[0] = Q.x; o.Q[1] = Q.y; o.Q[2] = Q.z;
        o.M = wrap_pi(o.M0);
        o.E = solve_kepler(o.M, o.e);
        o.sinE = std::sin(o.E);
        o.cosE = std::cos(o.E);
    }
}

void OrbitBatch::positions(double dt, float* out) {
    const std::size_t n = orbits_.size();
    for (std::size_t k = 0; k < n; ++k) {
        Orbit& o = orbits_[k];
        float* p = out + 3 * k;
        if (!o.valid) {
            p[0] = p[1] = p[2] = 0;
            continue;
        }
        const double M = wrap_pi(o.M0 + o.n * dt);
        double dM = M - o.M;
        if (dM > kPi) dM -= kTau;
        if (dM < -kPi) dM += kTau;
        double E, sE, cE;
        if (std::abs(dM) < 0.3) {
            // Newton partindo da solução anterior, no mesmo ramo (sem reduções módulo 2π).
            // Seno e cosseno são "girados" a partir dos valores anteriores; para passos
            // pequenos isso é só aritmética (Taylor), sem chamar sin/cos.
            const double Mu = o.M + dM;
            E = o.E;
            sE = o.sinE;
            cE = o.cosE;
            for (int it = 0; it < 10; ++it) {
                const double d = -(E - o.e * sE - Mu) / (1 - o.e * cE);
                if (std::abs(d) < 0.05) {
                    rotate_small(sE, cE, d);
                } else {
                    sE = std::sin(E + d);
                    cE = std::cos(E + d);
                }
                E += d;
                if (std::abs(d) < 1e-11) break;
            }
            // corrige o acúmulo de arredondamento em sen² + cos² = 1
            const double inv = 1 / std::sqrt(sE * sE + cE * cE);
            sE *= inv;
            cE *= inv;
            E -= Mu - M;  // volta ao ramo de M em [−π, π]
        } else {
            E = solve_kepler(M, o.e);
            sE = std::sin(E);
            cE = std::cos(E);
        }
        o.E = E;
        o.sinE = sE;
        o.cosE = cE;
        o.M = M;
        const double x = o.a * (cE - o.e);
        const double y = o.b * sE;
        p[0] = static_cast<float>(o.P[0] * x + o.Q[0] * y);
        p[1] = static_cast<float>(o.P[1] * x + o.Q[1] * y);
        p[2] = static_cast<float>(o.P[2] * x + o.Q[2] * y);
    }
}

void propagate_positions_f32(const float* elems, std::size_t n, double mu, double dt, float* out) {
    OrbitBatch batch;
    batch.set(elems, n, mu);
    batch.positions(dt, out);
}

}  // namespace uv
