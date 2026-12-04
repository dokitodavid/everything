/**
 * Interpolação cúbica de Hermite entre dois estados (posição + velocidade).
 *
 * Como o servidor envia posição E velocidade em cada amostra, a curva respeita
 * as duas: o erro cai com h^4. Para a Lua com passo de 1 dia o erro fica em ~km.
 */
export function hermiteState(
  p0: ArrayLike<number>, o0: number, // amostra i  (offset no array)
  p1: ArrayLike<number>, o1: number, // amostra i+1
  h: number, // passo em segundos
  s: number, // fração [0,1] entre as amostras
  out: Float64Array, // [x, y, z, vx, vy, vz]
): void {
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  const d00 = (6 * s2 - 6 * s) / h;
  const d10 = 3 * s2 - 4 * s + 1;
  const d01 = (-6 * s2 + 6 * s) / h;
  const d11 = 3 * s2 - 2 * s;
  for (let k = 0; k < 3; k++) {
    const x0 = p0[o0 + k], v0 = p0[o0 + 3 + k];
    const x1 = p1[o1 + k], v1 = p1[o1 + 3 + k];
    out[k] = h00 * x0 + h10 * h * v0 + h01 * x1 + h11 * h * v1;
    out[3 + k] = d00 * x0 + d10 * v0 + d01 * x1 + d11 * v1;
  }
}
