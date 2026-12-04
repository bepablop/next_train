// What every source of departures shares: the kinds of transport, stations, departures, and the
// small helpers for names and times.

import { ascii } from "./stream.ts";

/** Kinds of transport to show; each is a switch in the settings. */
export type Modes = { metro: boolean; city: boolean; tram: boolean; train: boolean; bus: boolean; ferry: boolean };

export type Kind = keyof Modes;

/** The names a source uses for the kinds that are switched on. */
export function pick(modes: Modes, names: Record<Kind, string[]>): string[] {
  const out: string[] = [];
  for (const k in names) if (modes[k as Kind]) out.push(...names[k as Kind]);
  return out;
}

/** Which kind a source's own name stands for, or null when it is not one of them. */
export function kindOf(name: string, names: Record<Kind, string[]>): Kind | null {
  for (const k in names) if (names[k as Kind].indexOf(name) >= 0) return k as Kind;
  return null;
}

export type Station = {
  /** Transitous id of the station (its parent stop when it has one). */
  id: string;
  /** Every Transitous id folded into this station: platforms listed apart, e.g. Toronto's. */
  ids: string[];
  name: string;
  lat: number;
  lon: number;
  /** Metres from the chosen place. */
  distance: number;
  /** The switched-on kinds of transport that stop here. */
  kinds: Kind[];
};

export type Departure = {
  line: string;
  /** "#RRGGBB" of the line when known. */
  color: string | null;
  destination: string;
  /** Unix ms, with the delay when it is known. */
  time: number;
  realtime: boolean;
  cancelled: boolean;
  /** What it is, for the picture that drives it off the screen; a train when unknown. */
  kind?: Kind;
  /** The train itself when the API names it (TfL's vehicle id): one train whose prediction jumps stays one. */
  vehicle?: string;
};

/** `failed`: the city's own API that did not answer this time, so the board came from Transitous instead. */
export type Board = { departures: Departure[]; source: string; failed?: string };

/** Station and destination names without the words that only take room. */
export function tidy(name: string): string {
  return ascii(name)
    .replace(/ - (North|South|East|West)bound Platform$/i, "")
    .replace(/ (Underground|DLR|Rail|Overground|Elizabeth line)? ?Station$/i, "")
    .replace(/ \((London|Underground)\)$/i, "")
    .replace(/ T-bana$/, "")
    .replace(/^STATION /, "")
    .trim();
}

/** Minutes east of UTC at a moment, for times written without an offset. */
export type Zone = number | ((utcMs: number) => number);

function lastSunday(year: number, month: number): number {
  const last = Date.UTC(year, month + 1, 0);
  return last - new Date(last).getUTCDay() * 86400000;
}

/** Central or Western European time: `base` minutes, one hour more in summer (EU rules). */
export function euZone(base: number): Zone {
  return (utc) => {
    const y = new Date(utc).getUTCFullYear();
    const start = lastSunday(y, 2) + 3600000;
    const end = lastSunday(y, 9) + 3600000;
    return base + (utc >= start && utc < end ? 60 : 0);
  };
}

/**
 * "2026-12-02T16:55:11.000+0100", "2026-12-02 23:48:06", "...Z", "...-05:00" -> Unix ms.
 * Written out by hand: the bar's Date.parse knows only the strict ISO form. NaN when unreadable.
 */
export function parseTime(s: string, zone: Zone = 0): number {
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?\s*(Z|[+-]\d\d:?\d\d)?$/.exec(s.trim());
  if (!m) return NaN;
  const local = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, m[6] ? +m[6] : 0);
  const z = m[7];
  if (z === "Z") return local;
  if (z) {
    const sign = z[0] === "-" ? -1 : 1;
    const digits = z.replace(":", "");
    return local - sign * (+digits.slice(1, 3) * 60 + +digits.slice(3, 5)) * 60000;
  }
  const offset = typeof zone === "number" ? zone : zone(local - (zone(local) as number) * 60000);
  return local - offset * 60000;
}
