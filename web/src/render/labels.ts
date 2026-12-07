/**
 * Rótulos sem amontoado. Os candidatos entram em ordem de prioridade e um rótulo só aparece se
 * não cobrir outro já posto. O DOM só é tocado quando algo muda (posição em pixel inteiro ou
 * visibilidade): com dezenas de rótulos, isso evita refazer o layout a cada quadro.
 */
export interface LabelCandidate {
  el: HTMLElement;
  x: number; // âncora, px CSS
  y: number;
  priority: number;
  dx?: number; // deslocamento do canto superior esquerdo do texto em relação à âncora
  dy?: number;
}

interface LabelState {
  tx: string;
  w: number;
  h: number;
}

export class LabelPlacer {
  private visible = new Set<HTMLElement>();
  private readonly state = new WeakMap<HTMLElement, LabelState>();
  private readonly boxes: number[] = [];

  place(cands: LabelCandidate[], maxCount = 80): void {
    cands.sort((a, b) => b.priority - a.priority);
    const W = innerWidth, H = innerHeight;
    const boxes = this.boxes;
    boxes.length = 0;
    const next = new Set<HTMLElement>();
    for (const c of cands) {
      let st = this.state.get(c.el);
      if (!st) {
        st = { tx: "", w: 0, h: 0 };
        this.state.set(c.el, st);
      }
      // até medir de verdade (uma vez), estima pelo número de letras
      const w = st.w || (c.el.textContent?.length ?? 4) * 6.6 + 4;
      const h = st.h || 15;
      const x0 = c.x + (c.dx ?? 6);
      const y0 = c.y + (c.dy ?? -19);
      const x1 = x0 + w, y1 = y0 + h;
      // fora da tela não conta: senão ocupava uma das vagas (maxCount) e um estilo no DOM
      if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) continue;
      let free = true;
      for (let i = 0; i < boxes.length; i += 4) {
        if (x0 < boxes[i + 2] && x1 > boxes[i] && y0 < boxes[i + 3] && y1 > boxes[i + 1]) {
          free = false;
          break;
        }
      }
      if (!free) continue;
      boxes.push(x0 - 4, y0 - 2, x1 + 4, y1 + 2);
      next.add(c.el);
      const tx = `translate(${Math.round(x0)}px,${Math.round(y0)}px)`;
      if (tx !== st.tx) {
        c.el.style.transform = tx;
        st.tx = tx;
      }
      if (!this.visible.has(c.el)) {
        c.el.style.display = "block";
        if (!st.w) {
          st.w = c.el.offsetWidth;
          st.h = c.el.offsetHeight;
        }
      }
      if (next.size >= maxCount) break;
    }
    for (const el of this.visible) if (!next.has(el)) el.style.display = "none";
    this.visible = next;
  }

  hideAll(): void {
    for (const el of this.visible) el.style.display = "none";
    this.visible.clear();
  }
}
