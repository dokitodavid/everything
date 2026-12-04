cmake_minimum_required(VERSION 3.20)
project(universe_core VERSION 0.2.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

# Núcleo puro em C++, sem dependências: o mesmo código vai para Python e para o navegador.
add_library(uvcore STATIC src/kepler.cpp src/nbody.cpp)
target_include_directories(uvcore PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
if(MSVC)
  target_compile_options(uvcore PRIVATE /W4 /utf-8)
else()
  target_compile_options(uvcore PRIVATE -Wall -Wextra)
endif()

if(EMSCRIPTEN)
  # ---- WebAssembly: gera web/src/wasm/universe_core.{js,wasm} ----
  add_executable(universe_core wasm/bindings.cpp)
  target_link_libraries(universe_core PRIVATE uvcore)
  target_link_options(universe_core PRIVATE
    -lembind
    -sMODULARIZE=1
    -sEXPORT_ES6=1
    -sEXPORT_NAME=createUniverseCore
    -sENVIRONMENT=web
    -sALLOW_MEMORY_GROWTH=1
    -sFILESYSTEM=0
  )
  # Link com -O1 (o código C++ continua compilado com -O3). O Emscripten 4.0.9 do
  # conda-forge para Windows vem com binaryen 117, que não entende as flags que o
  # wasm-opt recebe em -O2/-O3; em -O1 o wasm-opt não roda. Para usar -O3 no link,
  # aponte BINARYEN para um binaryen >= 123.
  if(NOT DEFINED ENV{BINARYEN})
    set(CMAKE_EXE_LINKER_FLAGS_RELEASE "-O1")
  endif()
  set(UV_WASM_OUT ${CMAKE_CURRENT_SOURCE_DIR}/../web/src/wasm)
  set_target_properties(universe_core PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${UV_WASM_OUT})
else()
  # ---- Módulo Python (pybind11) ----
  find_package(Python 3.10 REQUIRED COMPONENTS Interpreter Development.Module)
  find_package(pybind11 CONFIG REQUIRED)
  pybind11_add_module(universe_core python/module.cpp)
  target_link_libraries(universe_core PRIVATE uvcore)
  if(MSVC)
    target_compile_options(universe_core PRIVATE /utf-8)
  endif()
  install(TARGETS universe_core DESTINATION .)
endif()
