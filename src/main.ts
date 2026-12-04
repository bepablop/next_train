import { APP, displayClear, displayDraw, outstanding, readSettings, type Element } from "./device.ts";
import * as screens from "./screens.ts";
import { getJson, OfflineError } from "./stream.ts";
import { board, nearbyStations, type Departure, type Modes, type Station } from "./transit.ts";

// ---------------------------------------------------------------- settings

const SETTINGS_VERSION = 2;

type Settings = {
  place: { lat: number; lon: number } | null;
  radius: number;
  modes: Modes;
};

function num(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

async function loadSettings(): Promise<Settings> {
  const v = (await readSettings(SETTINGS_VERSION)) ?? {};
  const geo = v["location"] as { mode?: string; lat?: number; lon?: number } | undefined;
  const fixed = geo && geo.mode === "fixed" && typeof geo.lat === "number" && typeof geo.lon === "number";
  const flag = (key: string, fallback: boolean) => (typeof v[key] === "boolean" ? (v[key] as boolean) : fallback);
  const modes: Modes = { metro: flag("metro", true), city: flag("city", false), tram: flag("tram", false), train: flag("train", false), bus: flag("bus", false), ferry: flag("ferry", false) };
  // Everything switched off would show nothing: treat it as the default.
  if (!modes.metro && !modes.city && !modes.tram && !modes.train && !modes.bus && !modes.ferry) modes.metro = true;
  return {
    place: fixed ? { lat: geo!.lat!, lon: geo!.lon! } : null,
    radius: num(v["radius"], 200, 10000, 1000),
    modes,
  };
}

// ---------------------------------------------------------------- state

const REFRESH_MS = 30_000;
const TICK_MS = 5_000;
const RETRY_MS = [5_000, 15_000, 30_000, 60_000];
/** Stations asked at once: the nearest of each switched-on kind, then the nearest others. */
const STATIONS = 4;

/** A departure and the station it leaves from. */
type Row = Departure & { station: Station };

/** What one station last said. */
type Feed = { departures: Departure[]; source: string; misses: number; answered: boolean };

let settings: Settings | null = null;
let stations: Station[] = [];
let feeds: Record<string, Feed> = {};
/** The row the wheel is on: the front shows it and the one after, the back marks it. */
let cursor = 0;
let message: { label: string; hint: string } | null = { label: "NEXT TRAIN", hint: "loading..." };
let failures = 0;

let stopped = false;
let unbindInput: BusyUnbind | undefined;
let tickTimer: ReturnType<typeof setInterval> | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let resendTimer: ReturnType<typeof setTimeout> | undefined;

/** A train driving over a row whose departure has just left. */
type Anim = { slot: number; from: Row; start: number };
const ANIM_MS = 1100;
/** Answers a city's own API may miss before its station goes over to Transitous. */
const LOCAL_MISSES = 3;
const ANIM_STEP_MS = 60;
let anims: Anim[] = [];
let animTimer: ReturnType<typeof setInterval> | undefined;
/** What each row showed at the last paint, to notice a departure that is gone. */
let lastShown: (Row | undefined)[] = [];

/** The same train, its time maybe moved by a delay. */
function sameTrain(a: Departure, b: Departure): boolean {
  if (a.vehicle && b.vehicle) return a.vehicle === b.vehicle;
  // Close enough to be one train whose time moved; the next one on a metro line is minutes away.
  return a.line === b.line && a.destination === b.destination && Math.abs(a.time - b.time) <= 60_000;
}

/** Forget what the rows showed: the next change is the user's (the wheel), not a train leaving. */
function forgetRows() {
  lastShown = [];
  anims = [];
  if (animTimer !== undefined) {
    clearInterval(animTimer);
    animTimer = undefined;
  }
}

function report(err: unknown, context: string) {
  console.error(`${APP}: ${context}: ${err instanceof Error ? err.message : String(err)}`);
}

/**
 * The badge color for a line whose source gives none: trams red and buses orange, as in Munich and
 * many cities; in Britain buses red and trams green, as in London. Trains keep the grey badge.
 */
function kindColor(kind: Departure["kind"], st: Station): string | null {
  const uk = st.id.indexOf("gb-") === 0;
  if (kind === "tram") return uk ? "#7AB51D" : "#E30613";
  if (kind === "bus") return uk ? "#DC241F" : "#F07D00";
  return null;
}


/**
 * Every station's departures in one list, soonest first, each until it leaves; a bus that stops at two
 * stations nearby shows only once, at the nearer.
 */
function ranked(now: number): Row[] {
  const byDistance = stations.slice().sort((a, b) => a.distance - b.distance);
  const out: Row[] = [];
  for (const st of byDistance) {
    const feed = feeds[st.id];
    if (!feed) continue;
    // Every train shows until it leaves; half a minute of grace for a clock a little off.
    const from = now - 30_000;
    for (const d of feed.departures) {
      if (d.time < from) continue;
      if (out.some((o) => sameTrain(o, d))) continue;
      out.push({ ...d, color: d.color ?? kindColor(d.kind, st), station: st });
    }
  }
  out.sort((a, b) => a.time - b.time);
  return trimmed(out, now);
}

/** How far ahead the list goes at most. */
const HORIZON_MS = 60 * 60_000;

/**
 * The list goes as far as every line leaving within the hour has shown up in both directions (or in
 * its one direction, at a terminus), and no further: each way out of here, not a timetable.
 * Cancelled ones are left out: there is nothing to catch.
 */
function trimmed(list: Row[], now: number): Row[] {
  const hour = list.filter((d) => !d.cancelled && d.time <= now + HORIZON_MS);
  const ways: Record<string, string[]> = {};
  // At least six rows when the hour has them: fewer only when that is all there is.
  let end = Math.min(6, hour.length);
  hour.forEach((d, i) => {
    const seen = ways[d.line] ?? (ways[d.line] = []);
    if (seen.length < 2 && seen.indexOf(d.destination) < 0) {
      seen.push(d.destination);
      end = Math.max(end, i + 1);
    }
  });
  return hour.slice(0, end);
}

// ---------------------------------------------------------------- painting

let sent: Record<string, string> = {};
let held = false;

function frame(): Element[] {
  if (message) return screens.messageScreen(message.label, message.hint);
  const now = Date.now();
  const list = ranked(now);
  if (cursor > Math.max(0, list.length - 1)) cursor = Math.max(0, list.length - 1);
  const shown: (Row | undefined)[] = [list[cursor], list[cursor + 1]];

  // A row whose train is not on the board any more: it has left, and a train drives it away.
  for (let i = 0; i < 2; i++) {
    const before = lastShown[i];
    if (!before || (shown[i] && sameTrain(before, shown[i]!)) || anims.some((a) => a.slot === i)) continue;
    if (!list.some((d) => sameTrain(d, before))) anims.push({ slot: i, from: before, start: now });
  }
  lastShown = shown;

  const trains: (screens.Train | undefined)[] = [];
  anims = anims.filter((a) => {
    const w = screens.spriteWidth(a.from.kind);
    const x = ((now - a.start) / ANIM_MS) * (72 + w);
    if (x - w >= 72) return false;
    trains[a.slot] = { from: a.from, x, rounded: a.from.station.id.indexOf("gb-") === 0 };
    return true;
  });
  // Frames only while a train is moving; the minutes need no more than the 5 s tick.
  if (anims.length > 0 && animTimer === undefined) animTimer = setInterval(paint, ANIM_STEP_MS);
  else if (anims.length === 0 && animTimer !== undefined) {
    clearInterval(animTimer);
    animTimer = undefined;
  }

  const loaded = stations.some((st) => feeds[st.id]?.answered);
  const selected = list[cursor];
  return screens
    .boardScreen(shown, now, loaded, trains)
    .concat(screens.backScreen(list, cursor, now, selected ? selected.station : null, selected ? feeds[selected.station.id]?.source ?? "" : ""));
}

function settled() {
  if (held) paint();
}

function failedDraw(err: unknown) {
  report(err, "draw");
  sent = {};
  if (resendTimer === undefined && !stopped) {
    resendTimer = setTimeout(() => {
      resendTimer = undefined;
      paint();
    }, 1000);
  }
}

function paint() {
  if (stopped) return;
  if (outstanding() > 0) {
    held = true;
    return;
  }
  held = false;
  let elements: Element[];
  try {
    elements = frame();
  } catch (err) {
    report(err, "render");
    return;
  }
  const changed: Element[] = [];
  const seen: Record<string, boolean> = {};
  for (const el of elements) {
    seen[el.id] = true;
    const json = JSON.stringify(el);
    if (sent[el.id] !== json) {
      sent[el.id] = json;
      changed.push(el);
    }
  }
  const stale: string[] = [];
  for (const id in sent) {
    if (!seen[id]) {
      stale.push(id);
      delete sent[id];
    }
  }
  if (changed.length > 0) displayDraw(changed).then(settled, failedDraw);
  if (stale.length > 0) displayClear(stale).then(settled, failedDraw);
}

// ---------------------------------------------------------------- data

function scheduleRefresh(ms: number) {
  if (stopped) return;
  if (refreshTimer !== undefined) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    refresh().catch((err) => report(err, "refresh"));
  }, ms);
}

let refreshing = false;

/** Asks every station in turn, one request at a time, and paints after each answer. */
async function refresh() {
  if (!settings || refreshing) return;
  refreshing = true;
  let ok = 0;
  let offline = false;
  try {
    for (const st of stations) {
      if (stopped) return;
      const feed = feeds[st.id] ?? (feeds[st.id] = { departures: [], source: "", misses: 0, answered: false });
      try {
        const b = await board(st, settings.modes, 12);
        if (stopped) return;
        ok++;
        // The city's own API missed one answer (TfL sometimes takes over 5 s): its last board, still
        // counting down, beats switching to Transitous, whose names differ, and back.
        if (b.failed && b.failed === feed.source && feed.departures.length > 0 && feed.misses < LOCAL_MISSES) {
          feed.misses++;
          continue;
        }
        feed.misses = 0;
        // Another source names lines its own way: rows change, but no train left.
        if (feed.source && b.source !== feed.source) forgetRows();
        feed.departures = b.departures;
        feed.source = b.source;
        feed.answered = true;
      } catch (err) {
        report(err, `departures at ${st.name}`);
        if (err instanceof OfflineError) offline = true;
      }
      if (ok > 0) message = null;
      paint();
    }
  } finally {
    refreshing = false;
  }
  if (ok > 0) {
    failures = 0;
    message = null;
    scheduleRefresh(REFRESH_MS);
  } else {
    failures++;
    // Old minutes keep counting down meanwhile; only an empty board says what went wrong.
    if (ranked(Date.now()).length === 0) message = { label: offline ? "OFFLINE" : "NO DATA", hint: "retrying..." };
    scheduleRefresh(RETRY_MS[Math.min(failures - 1, RETRY_MS.length - 1)]!);
  }
  paint();
}

/**
 * "Auto-detect location" gives the app no coordinates, and the bar has no API for its own place: the
 * rough place of its internet connection stands in, which is the right district, not the right street.
 */
async function placeByIp(): Promise<{ lat: number; lon: number } | null> {
  try {
    const r = await getJson<{ status?: string; lat?: number; lon?: number }>("http://ip-api.com/json/?fields=status,lat,lon");
    if (r.status === "success" && typeof r.lat === "number" && typeof r.lon === "number") return { lat: r.lat, lon: r.lon };
  } catch (err) {
    report(err, "place by IP");
  }
  return null;
}

async function findStations(): Promise<void> {
  const s = settings!;
  if (!s.place) s.place = await placeByIp();
  if (!s.place) {
    message = { label: "SET A PLACE", hint: "in the app settings" };
    stations = [];
    return;
  }
  stations = await nearbyStations(s.place.lat, s.place.lon, s.radius, s.modes, STATIONS);
  if (stations.length === 0) message = { label: "NO STATIONS", hint: `within ${s.radius} m` };
}

async function start() {
  settings = await loadSettings();
  if (stopped) return;
  paint();
  for (let attempt = 0; !stopped; attempt++) {
    try {
      await findStations();
      break;
    } catch (err) {
      report(err, "stations");
      message = { label: err instanceof OfflineError ? "OFFLINE" : "NO DATA", hint: "retrying..." };
      paint();
      await new Promise<void>((resolve) => {
        refreshTimer = setTimeout(resolve, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]!);
      });
      refreshTimer = undefined;
    }
  }
  if (stopped) return;
  if (stations.length === 0) {
    paint();
    return;
  }
  // The minutes count down on their own between refreshes; the diff sends only what changed.
  tickTimer = setInterval(paint, TICK_MS);
  message = null;
  paint();
  scheduleRefresh(0);
}

// ---------------------------------------------------------------- input

function stop() {
  if (stopped) return;
  stopped = true;
  for (const t of [refreshTimer, resendTimer]) if (t !== undefined) clearTimeout(t);
  if (tickTimer !== undefined) clearInterval(tickTimer);
  if (animTimer !== undefined) clearInterval(animTimer);
  const unbind = unbindInput;
  unbindInput = undefined;
  if (unbind !== undefined) setTimeout(unbind, 0);
}

function main(): void {
  unbindInput = listen("input", (event) => {
    if (stopped) return;
    if (event.key === "back") {
      if (event.action === "short") stop();
      return;
    }
    if (event.key === "encoder") {
      // Down and up the list; the front follows.
      const next = Math.max(0, cursor + event.delta);
      if (next !== cursor && next < ranked(Date.now()).length) {
        cursor = next;
        forgetRows();
        paint();
      }
      return;
    }
    if (event.action !== "short") return;
    if (event.key === "start") {
      // Back to the top of the list, and fresh times.
      if (cursor !== 0) {
        cursor = 0;
        forgetRows();
        paint();
      }
      scheduleRefresh(0);
    }
  });
  start().catch((err) => report(err, "start"));
}

main();
