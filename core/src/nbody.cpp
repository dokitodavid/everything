#include "universe/nbody.hpp"

#include <cmath>
#include <stdexcept>
#include <utility>

namespace uv {

NBody::NBody(std::vector<double> gm, std::vector<Vec3> r, std::vector<Vec3> v)
    : gm_(std::move(gm)), r_(std::move(r)), v_(std::move(v)) {
    if (r_.size() != gm_.size() || v_.size() != gm_.size())
        throw std::invalid_argument("gm, r e v precisam ter o mesmo tamanho");
    a_.resize(size());
}

void NBody::set_relativity(bool on, std::size_t central) {
    if (central >= size()) throw std::out_of_range("corpo central inválido");
    gr_ = on;
    central_ = central;
}

void NBody::accelerations(const std::vector<Vec3>& r, const std::vector<Vec3>& v, std::vector<Vec3>& a) const {
    newtonian(r, a);
    add_relativity(r, v, a);
}

void NBody::newtonian(const std::vector<Vec3>& r, std::vector<Vec3>& a) const {
    const std::size_t n = size();
    for (auto& ai : a) ai = {};
    // newtoniano: cada par uma vez (3ª lei de Newton)
    for (std::size_t i = 0; i < n; ++i) {
        for (std::size_t j = i + 1; j < n; ++j) {
            const Vec3 d = r[j] - r[i];
            const double r2 = dot(d, d);
            const double inv3 = 1.0 / (r2 * std::sqrt(r2));
            a[i] += d * (gm_[j] * inv3);
            a[j] -= d * (gm_[i] * inv3);
        }
    }
}

void NBody::add_relativity(const std::vector<Vec3>& r, const std::vector<Vec3>& v, std::vector<Vec3>& a) const {
    if (!gr_) return;
    const std::size_t n = size();
    // 1PN, aproximação de partícula de teste no campo de Schwarzschild do corpo central:
    // a = GM/(c² r³) [ (4GM/r − v²) r + 4 (r·v) v ]
    const double mu = gm_[central_];
    const double c2 = kSpeedOfLightKmS * kSpeedOfLightKmS;
    for (std::size_t i = 0; i < n; ++i) {
        if (i == central_) continue;
        const Vec3 rr = r[i] - r[central_];
        const Vec3 vv = v[i] - v[central_];
        const double rn = norm(rr);
        const double f = mu / (c2 * rn * rn * rn);
        a[i] += (rr * (4 * mu / rn - dot(vv, vv)) + vv * (4 * dot(rr, vv))) * f;
    }
}

void NBody::kick(double h) {
    const std::size_t n = size();
    newtonian(r_, a_);
    if (!gr_) {
        for (std::size_t i = 0; i < n; ++i) v_[i] += a_[i] * h;
        return;
    }
    // A força relativística depende da velocidade. Para o kick continuar simétrico no
    // tempo (e o integrador sem deriva secular), ela é avaliada na velocidade média do
    // impulso: v' = v + h·a(r, (v + v')/2), resolvido por iteração de ponto fixo.
    // O termo é ~1e-8 do newtoniano, então 3 iterações sobram.
    gr_a_.resize(n);
    v_mid_.resize(n);
    v_new_.assign(v_.begin(), v_.end());
    for (std::size_t i = 0; i < n; ++i) v_new_[i] += a_[i] * h;
    for (int it = 0; it < 3; ++it) {
        for (std::size_t i = 0; i < n; ++i) v_mid_[i] = (v_[i] + v_new_[i]) * 0.5;
        for (auto& g : gr_a_) g = {};
        add_relativity(r_, v_mid_, gr_a_);
        for (std::size_t i = 0; i < n; ++i) v_new_[i] = v_[i] + (a_[i] + gr_a_[i]) * h;
    }
    v_.swap(v_new_);
}

void NBody::drift(double h) {
    for (std::size_t i = 0; i < size(); ++i) r_[i] += v_[i] * h;
}

void NBody::step(double dt, Method m) {
    switch (m) {
        case Method::Leapfrog:
            kick(dt / 2);
            drift(dt);
            kick(dt / 2);
            break;
        case Method::Yoshida4: {
            // Yoshida (1990): composição simétrica de três leapfrogs com pesos w1, w0, w1
            static const double cbrt2 = std::cbrt(2.0);
            static const double w1 = 1.0 / (2.0 - cbrt2);
            static const double w0 = -cbrt2 / (2.0 - cbrt2);
            static const double c[4] = {w1 / 2, (w0 + w1) / 2, (w0 + w1) / 2, w1 / 2};
            static const double d[3] = {w1, w0, w1};
            for (int k = 0; k < 3; ++k) {
                drift(c[k] * dt);
                kick(d[k] * dt);
            }
            drift(c[3] * dt);
            break;
        }
        case Method::RK4:
            step_rk4(dt);
            break;
    }
    t_ += dt;
}

void NBody::step_rk4(double dt) {
    const std::size_t n = size();
    for (auto* buf : {&tmp_r_, &tmp_v_}) buf->resize(n);
    for (int s = 0; s < 4; ++s) {
        k_r_[s].resize(n);
        k_v_[s].resize(n);
    }
    static const double frac[4] = {0, 0.5, 0.5, 1};
    for (int s = 0; s < 4; ++s) {
        for (std::size_t i = 0; i < n; ++i) {
            if (s == 0) {
                tmp_r_[i] = r_[i];
                tmp_v_[i] = v_[i];
            } else {
                tmp_r_[i] = r_[i] + k_r_[s - 1][i] * (frac[s] * dt);
                tmp_v_[i] = v_[i] + k_v_[s - 1][i] * (frac[s] * dt);
            }
            k_r_[s][i] = tmp_v_[i];
        }
        accelerations(tmp_r_, tmp_v_, k_v_[s]);
    }
    for (std::size_t i = 0; i < n; ++i) {
        r_[i] += (k_r_[0][i] + k_r_[1][i] * 2 + k_r_[2][i] * 2 + k_r_[3][i]) * (dt / 6);
        v_[i] += (k_v_[0][i] + k_v_[1][i] * 2 + k_v_[2][i] * 2 + k_v_[3][i]) * (dt / 6);
    }
}

void NBody::advance(double duration, double max_dt, Method m) {
    if (duration == 0) return;
    max_dt = std::abs(max_dt);
    if (!(max_dt > 0)) throw std::invalid_argument("max_dt precisa ser positivo");
    const auto steps = static_cast<long long>(std::ceil(std::abs(duration) / max_dt));
    const double h = duration / static_cast<double>(steps);
    for (long long k = 0; k < steps; ++k) step(h, m);
}

double NBody::energy() const {
    double kin = 0, pot = 0;
    for (std::size_t i = 0; i < size(); ++i) {
        kin += 0.5 * gm_[i] * dot(v_[i], v_[i]);
        for (std::size_t j = i + 1; j < size(); ++j) pot -= gm_[i] * gm_[j] / norm(r_[j] - r_[i]);
    }
    return kin + pot;
}

Vec3 NBody::momentum() const {
    Vec3 p;
    for (std::size_t i = 0; i < size(); ++i) p += v_[i] * gm_[i];
    return p;
}

}  // namespace uv
