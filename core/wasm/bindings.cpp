// Bindings WebAssembly (embind): o mesmo núcleo C++ rodando no navegador.
//
// Para evitar cópias, os buffers vivem na memória do WASM e o JS recebe
// "views" (Float32Array/Float64Array) diretamente sobre eles.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <memory>
#include <vector>

#include "universe/kepler.hpp"
#include "universe/nbody.hpp"

using emscripten::typed_memory_view;
using emscripten::val;

// Campo de asteroides: elementos orbitais -> posições, em lote.
class AsteroidField {
public:
    explicit AsteroidField(int n) : n_(n), elems_(6 * static_cast<std::size_t>(n)), out_(3 * static_cast<std::size_t>(n)) {}
    int count() const { return n_; }
    // view para o JS preencher: [a(km), e, i, Ω, ω, M0(rad)] x n
    val elements() { return val(typed_memory_view(elems_.size(), elems_.data())); }
    // pré-calcula a orientação das órbitas (chamar depois de preencher elements())
    void prepare(double mu) { batch_.set(elems_.data(), elems_.size() / 6, mu); }
    // posições heliocêntricas (km) após dt segundos desde a época dos elementos
    val propagate(double dt) {
        batch_.positions(dt, out_.data());
        return val(typed_memory_view(out_.size(), out_.data()));
    }

private:
    int n_;
    std::vector<float> elems_, out_;
    uv::OrbitBatch batch_;
};

// Simulação N-corpos para o navegador.
class Simulation {
public:
    explicit Simulation(int n) : gm_(n), r_(n), v_(n), state_(6 * static_cast<std::size_t>(n)) {}

    void setBody(int i, double gm, double x, double y, double z, double vx, double vy, double vz) {
        gm_[i] = gm;
        r_[i] = {x, y, z};
        v_[i] = {vx, vy, vz};
    }
    // cria o integrador com os corpos definidos por setBody
    void start(bool relativity, int central) {
        sim_ = std::make_unique<uv::NBody>(gm_, r_, v_);
        sim_->set_relativity(relativity, static_cast<std::size_t>(central));
    }
    void setRelativity(bool on, int central) { if (sim_) sim_->set_relativity(on, static_cast<std::size_t>(central)); }
    // method: 0 = leapfrog, 1 = yoshida4, 2 = rk4
    void advance(double duration, double maxDt, int method) {
        if (sim_) sim_->advance(duration, maxDt, static_cast<uv::Method>(method));
    }
    double time() const { return sim_ ? sim_->time() : 0; }
    double energy() const { return sim_ ? sim_->energy() : 0; }
    // [x,y,z,vx,vy,vz] x n, em km e km/s
    val state() {
        if (sim_) {
            const auto& r = sim_->positions();
            const auto& v = sim_->velocities();
            for (std::size_t i = 0; i < r.size(); ++i) {
                double* s = &state_[6 * i];
                s[0] = r[i].x; s[1] = r[i].y; s[2] = r[i].z;
                s[3] = v[i].x; s[4] = v[i].y; s[5] = v[i].z;
            }
        }
        return val(typed_memory_view(state_.size(), state_.data()));
    }

private:
    std::vector<double> gm_;
    std::vector<uv::Vec3> r_, v_;
    std::vector<double> state_;
    std::unique_ptr<uv::NBody> sim_;
};

EMSCRIPTEN_BINDINGS(universe_core) {
    emscripten::class_<AsteroidField>("AsteroidField")
        .constructor<int>()
        .function("count", &AsteroidField::count)
        .function("elements", &AsteroidField::elements)
        .function("prepare", &AsteroidField::prepare)
        .function("propagate", &AsteroidField::propagate);

    emscripten::class_<Simulation>("Simulation")
        .constructor<int>()
        .function("setBody", &Simulation::setBody)
        .function("start", &Simulation::start)
        .function("setRelativity", &Simulation::setRelativity)
        .function("advance", &Simulation::advance)
        .function("time", &Simulation::time)
        .function("energy", &Simulation::energy)
        .function("state", &Simulation::state);

    emscripten::function("solveKepler", &uv::solve_kepler);
}
