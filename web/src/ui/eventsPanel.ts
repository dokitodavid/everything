/** Painel de eventos reais (eclipses, trânsitos, oposições...), calculados no servidor. */
import { fetchEvents, type AstroEvent } from "../api";
import { eventWhen } from "./shots";

const ICONS: Record<AstroEvent["type"], string> = {
  solar_eclipse: "☀",
  lunar_eclipse: "☾",
  transit: "◉",
  opposition: "☍",
  conjunction: "☌",
  ring_plane: "♄",
};
const YEAR = 365.25 * 86_400;

export class EventsPanel {
  readonly el = document.getElementById("events")!;
  private readonly list = document.getElementById("event-list")!;
  private events: AstroEvent[] = [];
  private items: HTMLLIElement[] = [];
  private loading: Promise<void> | null = null;
  private nextIndex = -1;

  constructor(private readonly onPick: (ev: AstroEvent) => void) {
    document.getElementById("events-close")!.addEventListener("click", () => this.toggle(false));
  }

  get open(): boolean {
    return !this.el.classList.contains("hidden");
  }

  toggle(show = !this.open, t?: number): void {
    this.el.classList.toggle("hidden", !show);
    document.body.classList.toggle("events-open", show);
    if (show && t !== undefined) void this.ensureLoaded(t);
  }

  ensureLoaded(t: number): Promise<void> {
    this.loading ??= (async () => {
      this.list.innerHTML = `<li class="ev-loading">calculando eclipses e alinhamentos…</li>`;
      try {
        this.events = await fetchEvents(t - 3 * YEAR, t + 12 * YEAR);
        this.render();
      } catch (e) {
        const li = document.createElement("li");
        li.className = "ev-loading";
        li.textContent = `não consegui buscar os eventos (${String(e)})`;
        this.list.replaceChildren(li);
        this.loading = null;
      }
    })();
    return this.loading;
  }

  private render(): void {
    this.list.innerHTML = "";
    this.items = [];
    let year = "";
    for (const ev of this.events) {
      const y = new Date(ev.time_unix * 1000).getUTCFullYear().toString();
      if (y !== year) {
        year = y;
        const h = document.createElement("li");
        h.className = "ev-year";
        h.textContent = y;
        this.list.appendChild(h);
      }
      const li = document.createElement("li");
      li.className = `ev ev-${ev.type}`;
      li.innerHTML = `<span class="ev-icon"></span><div class="ev-body"><div class="ev-date"></div><div class="ev-title"></div><div class="ev-sub"></div></div>`;
      li.querySelector(".ev-icon")!.textContent = ICONS[ev.type];
      li.querySelector(".ev-date")!.textContent = eventWhen(ev.time_unix);
      li.querySelector(".ev-title")!.textContent = ev.title;
      li.querySelector(".ev-sub")!.textContent = ev.subtitle;
      li.addEventListener("click", () => this.onPick(ev));
      this.list.appendChild(li);
      this.items.push(li);
    }
  }

  /** Destaca o próximo evento depois do instante do relógio. */
  highlight(t: number): void {
    if (!this.events.length) return;
    let k = this.events.findIndex((e) => e.time_unix > t);
    if (k < 0) k = this.events.length;
    if (k === this.nextIndex) return;
    this.items[this.nextIndex]?.classList.remove("next");
    this.nextIndex = k;
    const li = this.items[k];
    if (li) {
      li.classList.add("next");
      if (this.open) li.scrollIntoView({ block: "nearest" });
    }
    this.items.forEach((x, i) => x.classList.toggle("past", i < k));
  }
}
