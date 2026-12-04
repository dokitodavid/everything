#pragma once
// Problema de dois corpos: equação de Kepler e conversão elementos <-> estado.
// Unidades livres, desde que consistentes (aqui: km, s, km^3/s^2). Ângulos em radianos.
#include <cstddef>
#include <vector>

#include "vec3.hpp"

namespace uv {

struct Elements {
    double a;     // semieixo maior
    double e;     // excentricidade (< 1: elíptica)
    double i;     // inclinação
    double raan;  // longitude do nó ascendente (Ω)
    double argp;  // argumento do periapsis (ω)
    double M;     // anomalia média
};

// Resolve M = E - e sin E (órbita elíptica) por Newton-Raphson. Retorna E.
double solve_kepler(double M, double e);

// Elementos -> posição e velocidade, com parâmetro gravitacional mu = G(M+m).
void elements_to_state(const Elements& el, double mu, Vec3& r, Vec3& v);

// Estado -> elementos osculadores.
Elements state_to_elements(const Vec3& r, const Vec3& v, double mu);

// Muitas órbitas de Kepler propagadas em lote (ex.: 128 mil asteroides a cada quadro).
// A orientação de cada órbita é pré-calculada uma vez; a cada chamada só resta
// resolver a equação de Kepler, partindo da solução anterior (coerência temporal):
// com passos pequenos basta ~1 iteração de Newton.
class OrbitBatch {
public:
    // elems: [a, e, i, Ω, ω, M0] x n (float32). Órbitas com e >= 1 ou a <= 0 ficam na origem.
    void set(const float* elems, std::size_t n, double mu);
    // Escreve [x, y, z] x n (float32) para dt segundos após a época dos elementos.
    void positions(double dt, float* out_xyz);
    std::size_t size() const { return orbits_.size(); }

private:
    struct Orbit {
        double M0, n, e, a, b;  // b = a·sqrt(1 − e²)
        double P[3], Q[3];      // base perifocal
        double E;               // última anomalia excêntrica (chute inicial)
        double sinE, cosE;      // sen(E) e cos(E) correspondentes
        double M;               // última anomalia média
        bool valid;
    };
    std::vector<Orbit> orbits_;
};

// Atalho sem estado: propaga N órbitas por dt segundos.
void propagate_positions_f32(const float* elems, std::size_t n, double mu, double dt, float* out_xyz);

}  // namespace uv
