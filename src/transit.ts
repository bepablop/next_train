// Where departures come from. Transitous (an open, worldwide planner) finds the stations and serves
// every city it has data for; a city's own API takes over where it knows more (live times the
// worldwide feed lacks), and Transitous stands in again whenever the local one fails.

import { LOCALS } from "./locals.ts";
import { kindOf, parseTime, pick, tidy, type Board, type Departure, type Kind, type Modes, type Station } from "./model.ts";
import { ascii, getJson, eachLeaf } from "./stream.ts";

export type { Board, Departure, Modes, Station } from "./model.ts";

const TRANSITOUS = "https://api.transitous.org/api/v1";
/** Side of the squares the station search asks for, in metres. */
const TILE = 1000;

const TRANSITOUS_KINDS: Record<Kind, string[]> = {
  metro: ["SUBWAY"],
  city: ["METRO", "SUBURBAN"],
  tram: ["TRAM", "CABLE_CAR", "FUNICULAR"],
  train: ["REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "RAIL", "LONG_DISTANCE", "HIGHSPEED_RAIL", "NIGHT_RAIL"],
  bus: ["BUS", "COACH"],
  ferry: ["FERRY"],
};

/** The switched-on kinds a stop serves: none means the stop is of no use. */
function wanted(modes: Modes, stopModes: unknown): Kind[] {
  const out: Kind[] = [];
  if (!Array.isArray(stopModes)) return out;
  for (const m of stopModes) {
    const k = kindOf(String(m), TRANSITOUS_KINDS);
    if (k && modes[k] && out.indexOf(k) < 0) out.push(k);
  }
  return out;
}

/** The order the first stations follow: the nearest station of each kind, fastest kind first. */
const KIND_ORDER: Kind[] = ["metro", "city", "train", "tram", "bus", "ferry"];

function addKinds(to: Kind[], from: Kind[]): void {
  for (const k of from) if (to.indexOf(k) < 0) to.push(k);
}

function metres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  const y = (lat2 - lat1) * rad;
  return Math.round(Math.sqrt(x * x + y * y) * 6371000);
}

/**
 * Stations with the wanted kinds of transport within `radius` metres. The nearest station of each
 * switched-on kind comes first (underground, then suburban, rail, tram, bus, ferry), so a bus stop
 * next door does not hide the underground three minutes away; the rest follow nearest first.
 */
export async function nearbyStations(lat: number, lon: number, radius: number, modes: Modes, limit = 6): Promise<Station[]> {
  // The circle is asked for in squares of TILE metres, nearest first: a whole kilometre of a city
  // centre is 100 KB of stops, too much for the heap at once; a square is a quarter of that.
  const n = Math.ceil((2 * radius) / TILE);
  const side = (2 * radius) / n;
  const mLat = 111320;
  const mLon = 111320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const tiles: { x0: number; y0: number; near: number }[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x0 = -radius + i * side;
      const y0 = -radius + j * side;
      // How close the square comes to the centre.
      const dx = Math.max(0, x0, -(x0 + side));
      const dy = Math.max(0, y0, -(y0 + side));
      const near = Math.sqrt(dx * dx + dy * dy);
      if (near <= radius) tiles.push({ x0, y0, near });
    }
  }
  tiles.sort((a, b) => a.near - b.near);

  // Platforms of one station share its parent id: they are folded into one station.
  const byId: Record<string, Station> = {};
  const found: Station[] = [];
  const on = KIND_ORDER.filter((k) => modes[k]);
  const seen: Kind[] = [];
  for (const t of tiles) {
    // Enough stations, all nearer than anything this square (and those after it) could hold, and a
    // station for every kind; a kind not found yet keeps the search going to the edge of the radius.
    if (found.length >= limit && found[limit - 1]!.distance <= t.near && on.every((k) => seen.indexOf(k) >= 0)) break;
    const min = `${(lat + t.y0 / mLat).toFixed(5)},${(lon + t.x0 / mLon).toFixed(5)}`;
    const max = `${(lat + (t.y0 + side) / mLat).toFixed(5)},${(lon + (t.x0 + side) / mLon).toFixed(5)}`;
    await eachLeaf(`${TRANSITOUS}/map/stops?min=${min}&max=${max}`, undefined, (stop) => {
      const kinds = wanted(modes, stop["modes"]);
      if (kinds.length === 0) return false;
      const id = String(stop["parentId"] ?? stop["stopId"] ?? "");
      const sLat = Number(stop["lat"]);
      const sLon = Number(stop["lon"]);
      if (!id || !Number.isFinite(sLat) || !Number.isFinite(sLon)) return false;
      const d = metres(lat, lon, sLat, sLon);
      if (d > radius) return false;
      const known = byId[id];
      if (known === undefined) {
        const s: Station = { id, ids: [id], name: tidy(String(stop["name"] ?? "")), lat: sLat, lon: sLon, distance: d, kinds };
        byId[id] = s;
        found.push(s);
      } else {
        if (d < known.distance) known.distance = d;
        addKinds(known.kinds, kinds);
      }
      addKinds(seen, kinds);
      return false;
    });
    found.sort((a, b) => a.distance - b.distance);
  }
  const list = found;
  // One name, several ids close together (platforms listed apart): one station with all the ids.
  const out: Station[] = [];
  for (const s of list) {
    const same = s.name ? out.find((o) => o.name === s.name && metres(o.lat, o.lon, s.lat, s.lon) < 400) : undefined;
    if (same) {
      same.ids.push(s.id);
      addKinds(same.kinds, s.kinds);
    } else out.push(s);
  }
  const first: Station[] = [];
  for (const k of on) {
    const s = out.find((o) => o.kinds.indexOf(k) >= 0);
    if (s && first.indexOf(s) < 0) first.push(s);
  }
  const ordered = first.concat(out.filter((o) => first.indexOf(o) < 0));
  // Names in scripts the bar cannot draw come out empty.
  let unnamed = 0;
  for (const s of ordered) if (!s.name) s.name = `Station ${++unnamed}`;
  return ordered.slice(0, Math.max(limit, first.length));
}

type StopTime = {
  place: { departure?: string; scheduledDeparture?: string; cancelled?: boolean };
  routeShortName?: string;
  mode?: string;
  routeColor?: string;
  headsign?: string;
  tripTo?: { name?: string };
  realTime?: boolean;
  cancelled?: boolean;
};

async function transitousBoard(station: Station, modes: Modes, count: number): Promise<Board> {
  const modeParam = `&mode=${pick(modes, TRANSITOUS_KINDS).join(",")}`;
  const out: Departure[] = [];
  for (const id of station.ids.slice(0, 3)) {
    const data = await getJson<{ stopTimes?: StopTime[] }>(`${TRANSITOUS}/stoptimes?stopId=${encodeURIComponent(id)}&n=${count}${modeParam}`);
    for (const st of data.stopTimes ?? []) {
      const when = parseTime(st.place.departure ?? st.place.scheduledDeparture ?? "");
      if (!Number.isFinite(when)) continue;
      out.push({
        line: ascii(st.routeShortName ?? "") || "?",
        color: st.routeColor && /^[0-9a-fA-F]{6}$/.test(st.routeColor) ? `#${st.routeColor.toUpperCase()}` : null,
        kind: kindOf(st.mode ?? "", TRANSITOUS_KINDS) ?? undefined,
        destination: tidy(st.headsign || st.tripTo?.name || ""),
        time: when,
        realtime: st.realTime === true,
        cancelled: st.cancelled === true || st.place.cancelled === true,
      });
    }
  }
  return { departures: out, source: "Transitous" };
}

/** The best board for the station: its city's own API when there is one that answers, else Transitous. */
export async function board(station: Station, modes: Modes, count = 10): Promise<Board> {
  let result: Board | null = null;
  let failed: string | undefined;
  for (const local of LOCALS) {
    if (!local.serves(station)) continue;
    try {
      const departures = await local.board(station, modes, count);
      // Nothing from the local API (a stop it does not know, or a kind it does not carry): ask Transitous too.
      if (departures.length > 0) result = { departures, source: local.name };
    } catch (err) {
      failed = local.name;
      console.log(`local ${local.name} failed for ${station.id}, using Transitous: ${err instanceof Error ? err.message : String(err)}`);
    }
    break;
  }
  if (result === null) {
    result = await transitousBoard(station, modes, count);
    if (failed) result.failed = failed;
  }
  result.departures.sort((a, b) => a.time - b.time);
  result.departures = result.departures.slice(0, count);
  return result;
}
