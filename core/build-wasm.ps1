# Compiles the C++ core to WebAssembly -> web/src/wasm/universe_core.{js,wasm}
# Compila o nucleo C++ para WebAssembly (ambiente conda "universe" ativo):
#   .\core\build-wasm.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

# O Emscripten do conda-forge procura o Node dentro do ambiente; usamos o Node do sistema.
if (-not $env:NODE_JS) {
    $env:NODE_JS = (Get-Command node -ErrorAction Stop).Source
}

$build = Join-Path $root "core\build-wasm"
emcmake cmake -S (Join-Path $root "core") -B $build -G Ninja -DCMAKE_BUILD_TYPE=Release
if ($LASTEXITCODE -ne 0) { throw "cmake configure failed" }
cmake --build $build
if ($LASTEXITCODE -ne 0) { throw "build failed" }
Get-ChildItem (Join-Path $root "web\src\wasm") | Select-Object Name, Length
