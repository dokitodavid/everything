/**
 * O navegador tem GPU de verdade? Sem driver de vídeo (máquina virtual, área de trabalho remota,
 * driver genérico), o WebGL roda na CPU: WARP no Windows, SwiftShader no Chrome, llvmpipe no
 * Linux. Aí o app entra no "modo leve": sem MSAA, atmosfera com menos amostras, texturas sem
 * filtro anisotrópico e uma amostra dos asteroides em segmentos de 1 px.
 *
 * Dá para forçar com ?lite=1 ou ?lite=0 na URL.
 */
export interface GpuInfo {
  lite: boolean;
  renderer: string;
}

export function detectGpu(): GpuInfo {
  let renderer = "";
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") ?? c.getContext("webgl");
    if (gl) {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      renderer = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "");
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    // sem WebGL: o renderer principal mostra o erro
  }
  const forced = new URLSearchParams(location.search).get("lite");
  const software = /swiftshader|basic render|llvmpipe|softpipe|software|\bwarp\b/i.test(renderer);
  return { lite: forced === "1" ? true : forced === "0" ? false : software, renderer };
}
