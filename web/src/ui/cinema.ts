/**
 * Camada de cinema: barras de letterbox (2,39:1), legendas e cartela de título (a vinheta e a
 * granulação ficam no passe final do WebGL, em render/grain.ts).
 * Tudo em CSS (transições na GPU do navegador); aqui só trocamos classes e textos.
 */
export interface Caption {
  kicker?: string;
  title: string;
  sub?: string;
}

const $ = (id: string) => document.getElementById(id)!;

export class Cinema {
  active = false;
  private readonly cap = $("caption");
  private readonly kicker = $("cap-kicker");
  private readonly title = $("cap-title");
  private readonly sub = $("cap-sub");
  private current = "";

  setActive(on: boolean): void {
    this.active = on;
    document.body.classList.toggle("cinema", on);
  }

  caption(c: Caption | null): void {
    const key = c ? `${c.kicker}|${c.title}|${c.sub}` : "";
    if (key === this.current) return;
    this.current = key;
    if (!c) {
      this.cap.classList.remove("show");
      return;
    }
    this.kicker.textContent = c.kicker ?? "";
    this.title.textContent = c.title;
    this.sub.textContent = c.sub ?? "";
    this.cap.classList.remove("show");
    void this.cap.offsetWidth; // reinicia a animação de entrada
    this.cap.classList.add("show");
  }

  titleCard(on: boolean): void {
    $("titlecard").classList.toggle("show", on);
  }

  toast(text: string, ms = 2600): void {
    const t = $("toast");
    t.textContent = text;
    t.classList.add("show");
    clearTimeout((t as HTMLElement & { _timer?: number })._timer);
    (t as HTMLElement & { _timer?: number })._timer = window.setTimeout(() => t.classList.remove("show"), ms);
  }
}
