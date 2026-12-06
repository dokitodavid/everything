/** Roteiros: legendas dos corpos, o tour pelo Sistema Solar e as tomadas de cada tipo de evento. */
import type { AstroEvent } from "../api";
import type { Shot } from "../camera/rig";
import type { Caption } from "./cinema";
import type { Cue } from "./director";

const AU = 149_597_870.7;
const MIN = 60;
const HOUR = 3_600;
const DAY = 86_400;

export const BODY_CAPTIONS: Record<string, Caption> = {
  sun: { kicker: "Estrela · anã amarela G2V", title: "Sol", sub: "99,86% da massa do Sistema Solar. A luz que sai daqui leva 8 min 20 s até a Terra." },
  mercury: { kicker: "Planeta · 1º a partir do Sol", title: "Mercúrio", sub: "Um dia solar dura 176 dias terrestres: o dobro do seu ano." },
  venus: { kicker: "Planeta · 2º", title: "Vênus", sub: "Nuvens de ácido sulfúrico refletem 69% da luz: depois da Lua, o astro mais brilhante da noite." },
  earth: { kicker: "Planeta · 3º", title: "Terra", sub: "Oceanos, nuvens e as luzes das cidades, iluminados pelo Sol deste instante." },
  moon: { kicker: "Satélite da Terra", title: "Lua", sub: "Gira uma vez a cada órbita, por isso mostra sempre a mesma face para nós." },
  mars: { kicker: "Planeta · 4º", title: "Marte", sub: "Ar 100 vezes mais rarefeito que o nosso, com poeira que deixa o céu cor de caramelo." },
  jupiter: { kicker: "Planeta · 5º", title: "Júpiter", sub: "2,5 vezes a massa de todos os outros planetas somados. Um dia dura menos de 10 horas." },
  saturn: { kicker: "Planeta · 6º", title: "Saturno", sub: "Anéis de gelo de 280 mil km de diâmetro e só dezenas de metros de espessura." },
  uranus: { kicker: "Planeta · 7º", title: "Urano", sub: "Gira deitado: o eixo inclinado 98° dá a cada polo 42 anos de dia e 42 de noite." },
  neptune: { kicker: "Planeta · 8º", title: "Netuno", sub: "Ventos de até 2 100 km/h, os mais rápidos do Sistema Solar." },
  pluto: { kicker: "Planeta anão · cinturão de Kuiper", title: "Plutão", sub: "Visto de perto pela New Horizons em 2015: planícies de gelo de nitrogênio e uma névoa azul." },
};

export const OVERVIEW: Shot = { focus: "sun", view: { toward: "earth", az: 20, el: 35 }, distance: 12 * AU };

export function introCues(): Cue[] {
  return [{ shot: { focus: "earth", duration: 9 }, caption: BODY_CAPTIONS.earth, hold: 6 }];
}

export function tourCues(asteroidCount: number | null): Cue[] {
  const body = (id: string, hold = 7): Cue => ({ shot: { focus: id }, caption: BODY_CAPTIONS[id], hold });
  const n = asteroidCount ? asteroidCount.toLocaleString("pt-BR") : "Milhares de";
  return [
    {
      rate: 10 * MIN,
      shot: { ...OVERVIEW, distance: 14 * AU },
      caption: { kicker: "Tour", title: "O Sistema Solar, agora", sub: "Posições reais calculadas pelo JPL da NASA para este instante." },
      hold: 5,
    },
    body("sun"), body("mercury"), body("venus"), body("earth", 8), body("moon"), body("mars"),
    {
      shot: { focus: "sun", view: { toward: "jupiter", az: -35, el: 24 }, distance: 7 * AU },
      caption: { kicker: "Entre Marte e Júpiter", title: "Cinturão de asteroides", sub: `${n} órbitas reais do JPL, resolvidas na GPU a cada quadro.` },
      hold: 7,
    },
    body("jupiter"), body("saturn", 8), body("uranus"), body("neptune"), body("pluto"),
    {
      shot: { focus: "sun", view: { toward: "earth", az: 0, el: 40 }, distance: 95 * AU, duration: 8 },
      caption: { kicker: "Fim do tour", title: "Tudo o que o Sol ilumina", sub: "A 95 UA, a luz do Sol leva 13 horas para chegar." },
      hold: 8,
    },
  ];
}

const whenFmt = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "UTC", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
});
export const eventWhen = (t: number) => `${whenFmt.format(new Date(t * 1000))} UTC`;

const latlon = (lat: number, lon: number) =>
  `${Math.abs(lat).toFixed(1).replace(".", ",")}° ${lat >= 0 ? "N" : "S"} · ${Math.abs(lon).toFixed(1).replace(".", ",")}° ${lon >= 0 ? "L" : "O"}`;

/** Sequência de tomadas para mostrar um evento real. */
export function eventCues(ev: AstroEvent): Cue[] {
  const T = ev.time_unix;
  const cap: Caption = { kicker: eventWhen(T), title: ev.title, sub: ev.subtitle };
  const d = ev.details;
  switch (ev.type) {
    case "solar_eclipse": {
      const cues: Cue[] = [{
        time: T - 75 * MIN, rate: 10 * MIN,
        shot: { focus: "earth", view: { toward: "sun", az: 14, el: 6 }, radii: 3.4 },
        caption: { ...cap, sub: `A sombra da Lua atravessa a Terra · ${ev.subtitle}` },
        until: T - 5 * MIN,
      }];
      if (ev.subtype !== "partial") {
        cues.push({
          rate: 20,
          shot: { focus: "earth", lookAt: "sun", site: { lat: d.lat_deg, lon: d.lon_deg, alt: 12 }, fov: 2.4 },
          caption: {
            kicker: `Visto do ponto de máximo · ${latlon(d.lat_deg, d.lon_deg)}`,
            title: ev.subtype === "annular" ? "O anel de fogo" : "Totalidade",
            sub: ev.subtype === "annular"
              ? "A Lua está longe demais para cobrir o Sol inteiro."
              : "A coroa do Sol aparece quando a Lua cobre o disco inteiro.",
          },
          until: T + 5 * MIN,
        });
      }
      return cues;
    }
    case "lunar_eclipse": {
      const total = ev.subtype === "total";
      const cues: Cue[] = [{
        time: T - (total ? 100 : 60) * MIN, rate: 10 * MIN,
        shot: { focus: "moon", view: { toward: "earth", az: 28, el: 10 }, radii: 4.2 },
        caption: { ...cap, sub: `${ev.subtitle} · a Lua entra na sombra da Terra` },
        until: T + 10 * MIN,
      }];
      if (total) {
        cues.push({
          shot: { focus: "moon", lookAt: "earth", fov: 5 },
          caption: { kicker: "Visto da Lua", title: "A Terra encobre o Sol", sub: "O anel em volta é a luz atravessando a atmosfera: todos os nasceres e pores do sol de uma vez." },
          hold: 12,
        });
      }
      return cues;
    }
    case "transit":
      return [{
        time: T - 150 * MIN, rate: 10 * MIN,
        shot: { focus: "earth", lookAt: "sun", fov: 0.85 },
        caption: { ...cap, kicker: `${eventWhen(T)} · visto da Terra` },
        until: T + 150 * MIN,
      }];
    case "opposition":
      return [{
        time: T - 6 * HOUR, rate: HOUR,
        shot: { focus: ev.focus, view: { toward: "earth", az: 0, el: 3 } },
        caption: cap,
        hold: 12,
      }];
    case "conjunction": {
      const sep = d.separation_deg ?? 0.5;
      return [{
        time: T - 15 * DAY, rate: DAY,
        shot: { focus: "earth", lookAt: "jupiter", fov: Math.min(3, Math.max(0.35, sep * 3.2)) },
        caption: { ...cap, kicker: `${eventWhen(T)} · telescópio na Terra` },
        until: T + 10 * DAY,
      }];
    }
    case "ring_plane":
      return [{
        time: T - 12 * HOUR, rate: HOUR,
        shot: { focus: "saturn", view: { toward: ev.subtype === "sun" ? "sun" : "earth", az: 0, el: 0 }, radii: 6.5 },
        caption: cap,
        hold: 14,
      }];
  }
}
