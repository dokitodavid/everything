#pragma once
// Integrador gravitacional de N corpos (soma direta, O(N²)).
//
// Unidades: km, s, GM em km^3/s^2. Guardamos GM em vez de massa porque é o que as
// efemérides medem com precisão (G só é conhecido com ~5 dígitos).
#include <cstddef>
#include <vector>

#include "vec3.hpp"

namespace uv {

enum class Method {
    Leapfrog,  // simplético, 2ª ordem (kick-drift-kick)
    Yoshida4,  // simplético, 4ª ordem (composição de Yoshida 1990)
    RK4,       // Runge-Kutta clássico, 4ª ordem, não simplético
};

constexpr double kSpeedOfLightKmS = 299792.458;

class NBody {
public:
    NBody(std::vector<double> gm, std::vector<Vec3> r, std::vector<Vec3> v);

    std::size_t size() const { return gm_.size(); }
    double time() const { return t_; }
    const std::vector<double>& gm() const { return gm_; }
    const std::vector<Vec3>& positions() const { return r_; }
    const std::vector<Vec3>& velocities() const { return v_; }

    // Correção pós-newtoniana (1PN) do campo do corpo central (Schwarzschild).
    // Responsável, por exemplo, pelos 43"/século extras no periélio de Mercúrio.
    void set_relativity(bool on, std::size_t central = 0);
    bool relativity() const { return gr_; }

    void step(double dt, Method m);
    // Avança exatamente `duration` segundos com passos de no máximo |max_dt| (aceita negativo).
    void advance(double duration, double max_dt, Method m);

    double energy() const;  // energia newtoniana em unidades de G (Σ ½GM v² − Σ GMᵢGMⱼ/r)
    Vec3 momentum() const;  // momento linear em unidades de G

private:
    void accelerations(const std::vector<Vec3>& r, const std::vector<Vec3>& v, std::vector<Vec3>& a) const;
    void newtonian(const std::vector<Vec3>& r, std::vector<Vec3>& a) const;
    void add_relativity(const std::vector<Vec3>& r, const std::vector<Vec3>& v, std::vector<Vec3>& a) const;
    void kick(double h);
    void drift(double h);
    void step_rk4(double dt);

    std::vector<double> gm_;
    std::vector<Vec3> r_, v_, a_;
    std::vector<Vec3> gr_a_, v_mid_, v_new_;  // buffers do kick relativístico
    std::vector<Vec3> k_r_[4], k_v_[4], tmp_r_, tmp_v_;  // buffers do RK4
    double t_ = 0;
    bool gr_ = false;
    std::size_t central_ = 0;
};

}  // namespace uv
