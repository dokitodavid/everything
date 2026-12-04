// Módulo Python `universe_core`: expõe o núcleo C++ com arrays NumPy.
#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <vector>

#include "universe/kepler.hpp"
#include "universe/nbody.hpp"

namespace py = pybind11;
using uv::Vec3;

namespace {

using F64 = py::array_t<double, py::array::c_style | py::array::forcecast>;
using F32 = py::array_t<float, py::array::c_style | py::array::forcecast>;

std::vector<Vec3> to_vecs(const F64& a, const char* name) {
    if (a.ndim() != 2 || a.shape(1) != 3) throw std::invalid_argument(std::string(name) + " precisa ter forma (n, 3)");
    auto u = a.unchecked<2>();
    std::vector<Vec3> out(static_cast<std::size_t>(a.shape(0)));
    for (py::ssize_t i = 0; i < a.shape(0); ++i) out[i] = {u(i, 0), u(i, 1), u(i, 2)};
    return out;
}

py::array_t<double> from_vecs(const std::vector<Vec3>& v) {
    py::array_t<double> out({static_cast<py::ssize_t>(v.size()), py::ssize_t{3}});
    auto u = out.mutable_unchecked<2>();
    for (std::size_t i = 0; i < v.size(); ++i) {
        u(i, 0) = v[i].x;
        u(i, 1) = v[i].y;
        u(i, 2) = v[i].z;
    }
    return out;
}

Vec3 to_vec(const F64& a) {
    if (a.size() != 3) throw std::invalid_argument("esperado vetor de 3 componentes");
    auto p = a.data();
    return {p[0], p[1], p[2]};
}

}  // namespace

PYBIND11_MODULE(universe_core, m) {
    m.doc() = "Núcleo C++ do Universe: Kepler e integrador gravitacional de N corpos";

    py::enum_<uv::Method>(m, "Method")
        .value("leapfrog", uv::Method::Leapfrog)
        .value("yoshida4", uv::Method::Yoshida4)
        .value("rk4", uv::Method::RK4);

    m.attr("SPEED_OF_LIGHT_KM_S") = uv::kSpeedOfLightKmS;

    py::class_<uv::NBody>(m, "NBody")
        .def(py::init([](const F64& gm, const F64& r, const F64& v) {
                 std::vector<double> g(gm.data(), gm.data() + gm.size());
                 return uv::NBody(std::move(g), to_vecs(r, "r"), to_vecs(v, "v"));
             }),
             py::arg("gm"), py::arg("r"), py::arg("v"),
             "gm: (n,) km³/s², r: (n,3) km, v: (n,3) km/s")
        .def_property_readonly("n", &uv::NBody::size)
        .def_property_readonly("t", &uv::NBody::time, "tempo integrado (s)")
        .def_property_readonly("relativity", &uv::NBody::relativity)
        .def("set_relativity", &uv::NBody::set_relativity, py::arg("on"), py::arg("central") = 0)
        .def("step", &uv::NBody::step, py::arg("dt"), py::arg("method") = uv::Method::Yoshida4)
        .def("advance", &uv::NBody::advance, py::arg("duration"), py::arg("max_dt"),
             py::arg("method") = uv::Method::Yoshida4, py::call_guard<py::gil_scoped_release>())
        .def("positions", [](const uv::NBody& s) { return from_vecs(s.positions()); })
        .def("velocities", [](const uv::NBody& s) { return from_vecs(s.velocities()); })
        .def("energy", &uv::NBody::energy)
        .def("momentum", [](const uv::NBody& s) { auto p = s.momentum(); return py::make_tuple(p.x, p.y, p.z); })
        .def(
            "integrate",
            [](uv::NBody& s, const F64& times, double max_dt, uv::Method method) {
                // Avança até cada instante (relativo ao início) e grava [x,y,z,vx,vy,vz].
                const auto nt = times.size();
                py::array_t<double> out({static_cast<py::ssize_t>(nt), static_cast<py::ssize_t>(s.size()), py::ssize_t{6}});
                auto u = out.mutable_unchecked<3>();
                const double t0 = s.time();
                const double* tp = times.data();
                for (py::ssize_t k = 0; k < static_cast<py::ssize_t>(nt); ++k) {
                    {
                        py::gil_scoped_release release;
                        s.advance(t0 + tp[k] - s.time(), max_dt, method);
                    }
                    const auto& r = s.positions();
                    const auto& v = s.velocities();
                    for (std::size_t i = 0; i < s.size(); ++i) {
                        u(k, i, 0) = r[i].x; u(k, i, 1) = r[i].y; u(k, i, 2) = r[i].z;
                        u(k, i, 3) = v[i].x; u(k, i, 4) = v[i].y; u(k, i, 5) = v[i].z;
                    }
                }
                return out;
            },
            py::arg("times"), py::arg("max_dt"), py::arg("method") = uv::Method::Yoshida4,
            "Integra e devolve (len(times), n, 6); times em segundos desde o estado atual.");

    m.def("solve_kepler", py::vectorize(uv::solve_kepler), py::arg("M"), py::arg("e"),
          "Anomalia excêntrica E tal que M = E − e·sin E");

    m.def(
        "elements_to_state",
        [](double a, double e, double i, double raan, double argp, double M, double mu) {
            Vec3 r, v;
            uv::elements_to_state({a, e, i, raan, argp, M}, mu, r, v);
            return py::make_tuple(from_vecs({r}).attr("reshape")(3), from_vecs({v}).attr("reshape")(3));
        },
        py::arg("a"), py::arg("e"), py::arg("i"), py::arg("raan"), py::arg("argp"), py::arg("M"), py::arg("mu"));

    m.def(
        "state_to_elements",
        [](const F64& r, const F64& v, double mu) {
            const auto el = uv::state_to_elements(to_vec(r), to_vec(v), mu);
            py::dict d;
            d["a"] = el.a; d["e"] = el.e; d["i"] = el.i;
            d["raan"] = el.raan; d["argp"] = el.argp; d["M"] = el.M;
            return d;
        },
        py::arg("r"), py::arg("v"), py::arg("mu"));

    py::class_<uv::OrbitBatch>(m, "OrbitBatch",
                               "Muitas órbitas de Kepler em lote, com chute inicial da chamada anterior")
        .def(py::init([](const F32& elems, double mu) {
                 if (elems.ndim() != 2 || elems.shape(1) != 6) throw std::invalid_argument("elems precisa ter forma (n, 6)");
                 uv::OrbitBatch b;
                 b.set(elems.data(), static_cast<std::size_t>(elems.shape(0)), mu);
                 return b;
             }),
             py::arg("elems"), py::arg("mu"))
        .def("__len__", &uv::OrbitBatch::size)
        .def("positions", [](uv::OrbitBatch& b, double dt) {
            py::array_t<float> out({static_cast<py::ssize_t>(b.size()), py::ssize_t{3}});
            b.positions(dt, out.mutable_data());
            return out;
        }, py::arg("dt"));

    m.def(
        "propagate",
        [](const F32& elems, double mu, double dt) {
            if (elems.ndim() != 2 || elems.shape(1) != 6) throw std::invalid_argument("elems precisa ter forma (n, 6)");
            const auto n = static_cast<std::size_t>(elems.shape(0));
            py::array_t<float> out({static_cast<py::ssize_t>(n), py::ssize_t{3}});
            {
                py::gil_scoped_release release;
                uv::propagate_positions_f32(elems.data(), n, mu, dt, out.mutable_data());
            }
            return out;
        },
        py::arg("elems"), py::arg("mu"), py::arg("dt"),
        "Propaga órbitas elípticas: elems (n,6) = [a,e,i,Ω,ω,M0]; devolve posições (n,3) após dt segundos.");
}
