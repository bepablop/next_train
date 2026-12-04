// Cities' own APIs, used where they know more than Transitous: live times where the worldwide feed
// has only the timetable. Each takes a Transitous station and turns its id into the city's own.
// All of them are open and need no key. Requests are shaped to keep answers small (see stream.ts).

import { kindOf, euZone, parseTime, pick, tidy, type Departure, type Kind, type Modes, type Station } from "./model.ts";
import { ascii, getJson, walkJson, type Path, type Scalar } from "./stream.ts";
import { MTR_STATIONS, SL_SITES, WL_METRO } from "./tables.ts";

export type Local = {
  name: string;
  /** Whether this API knows the station. */
  serves(station: Station): boolean;
  board(station: Station, modes: Modes, count: number): Promise<Departure[]>;
};

/** The first id of the station that matches, with its first group. */
function idMatch(station: Station, re: RegExp): string | null {
  for (const id of station.ids) {
    const m = re.exec(id);
    if (m) return m[1]!;
  }
  return null;
}

function allMatches(station: Station, re: RegExp): string[] {
  const out: string[] = [];
  for (const id of station.ids) {
    const m = re.exec(id);
    if (m && out.indexOf(m[1]!) < 0) out.push(m[1]!);
  }
  return out;
}

const str = (v: Scalar | undefined) => (v === null || v === undefined ? "" : String(v));

// ---------------------------------------------------------------- Munich: MVG

const MVG_COLORS: Record<string, string> = {
  U1: "#52822F", U2: "#C20831", U3: "#EC6725", U4: "#00A984", U5: "#BC7A00", U6: "#0065AE", U7: "#52822F", U8: "#C20831",
  S1: "#16BAE7", S2: "#76B82A", S3: "#951B81", S4: "#E30613", S6: "#00975F", S7: "#943126", S8: "#000000", S20: "#EA516D",
};
const MVG_KINDS: Record<Kind, string[]> = { metro: ["UBAHN"], city: ["SBAHN"], tram: ["TRAM"], train: ["BAHN"], bus: ["BUS", "REGIONAL_BUS"], ferry: [] };

/** "de-DELFI_de:09162:70" -> "de:09162:70": Munich and the districts around it. */
const mvg: Local = {
  name: "MVG",
  serves: (s) => idMatch(s, /^de-DELFI_(de:09(?:162|184|174|175|177|178|179|186|187|188):\d+)/) !== null,
  async board(station, modes, count) {
    const id = idMatch(station, /^de-DELFI_(de:09\d{3}:\d+)/)!;
    const rows = await getJson<Record<string, unknown>[]>(
      `https://www.mvg.de/api/bgw-pt/v3/departures?globalId=${encodeURIComponent(id)}&limit=${count}&transportTypes=${pick(modes, MVG_KINDS).join(",")}`,
    );
    const out: Departure[] = [];
    for (const r of rows) {
      const line = ascii(String(r["label"] ?? ""));
      const when = Number(r["realtimeDepartureTime"] ?? r["plannedDepartureTime"]);
      if (!Number.isFinite(when)) continue;
      out.push({
        line,
        color: MVG_COLORS[line] ?? null,
        kind: kindOf(String(r["transportType"] ?? ""), MVG_KINDS) ?? undefined,
        destination: tidy(String(r["destination"] ?? "")),
        time: when,
        realtime: r["realtime"] === true,
        cancelled: r["cancelled"] === true,
      });
    }
    return out;
  },
};

// ---------------------------------------------------------------- London: TfL

const TFL_LINES: Record<string, [string, string]> = {
  bakerloo: ["Bak", "#B36305"], central: ["Cen", "#E32017"], circle: ["Cir", "#FFD300"], district: ["Dis", "#00782A"],
  "hammersmith-city": ["H&C", "#F3A9BB"], jubilee: ["Jub", "#A0A5A9"], metropolitan: ["Met", "#9B0056"],
  northern: ["Nor", "#000000"], piccadilly: ["Pic", "#003688"], victoria: ["Vic", "#0098D4"],
  "waterloo-city": ["W&C", "#95CDBA"], elizabeth: ["Liz", "#6950A1"], dlr: ["DLR", "#00A4A7"],
  liberty: ["Lib", "#61686B"], lioness: ["Lio", "#FFA600"], mildmay: ["Mil", "#006FE6"], suffragette: ["Suf", "#18A95D"],
  weaver: ["Wea", "#9B0058"], windrush: ["Win", "#DC241F"], tram: ["Trm", "#5FB526"],
};
const TFL_KINDS: Record<Kind, string[]> = {
  metro: ["tube"],
  city: ["dlr", "elizabeth-line", "overground"],
  tram: ["tram"],
  train: ["national-rail"],
  bus: ["bus"],
  ferry: ["river-bus"],
};

/** "gb-dft-bods_940GZZLUOXC" -> NaPTAN hub "940GZZLUOXC"; hubs exist all over Britain, TfL answers for London's. */
const tfl: Local = {
  name: "TfL",
  serves: (s) => idMatch(s, /^gb-dft-bods_(9[14]0G[A-Z0-9]+)$/) !== null && s.lat > 51.2 && s.lat < 51.8 && s.lon > -0.6 && s.lon < 0.35,
  async board(station, modes) {
    const filter = pick(modes, TFL_KINDS);
    const out: Departure[] = [];
    let row: Record<string, string> = {};
    // A list of arrivals, ~35 KB, of which a few fields are kept.
    await walkJson(
      `https://api.tfl.gov.uk/StopPoint/${idMatch(station, /^gb-dft-bods_(9[14]0G[A-Z0-9]+)$/)}/Arrivals`,
      undefined,
      (p, v) => {
        if (p.length === 2) row[p[1] as string] = str(v);
      },
      (p) => {
        if (p.length !== 1) return;
        const r = row;
        row = {};
        if (filter.indexOf(r["modeName"] ?? "") < 0) return;
        const when = parseTime(r["expectedArrival"] ?? "");
        if (!Number.isFinite(when)) return;
        const known = TFL_LINES[r["lineId"] ?? ""];
        out.push({
          line: known ? known[0] : ascii(r["lineName"] ?? "").slice(0, 3),
          color: known ? known[1] : null,
          kind: kindOf(r["modeName"] ?? "", TFL_KINDS) ?? undefined,
          destination: tidy(r["towards"] || r["destinationName"] || ""),
          time: when,
          realtime: true,
          cancelled: false,
          vehicle: r["vehicleId"] ? `${r["lineId"]}:${r["vehicleId"]}` : undefined,
        });
      },
    );
    return out;
  },
};

// ---------------------------------------------------------------- Vienna: Wiener Linien

const WL_COLORS: Record<string, string> = { U1: "#E3000F", U2: "#A862A4", U3: "#EF7C00", U4: "#00963F", U5: "#008F95", U6: "#9D6930" };
const WL_KINDS: Record<Kind, string[]> = {
  metro: ["ptMetro"],
  city: ["ptTrainS"],
  tram: ["ptTram", "ptTramWLB", "ptTramVRT"],
  train: ["ptTrain"],
  bus: ["ptBusCity", "ptBusNight", "ptBusRegion"],
  ferry: [],
};

let wlMetro: Record<string, string> | null = null;

/** The U-Bahn platforms of a station, "4111&stopId=4118...", or null when it has none. */
function wlPlatforms(n: string): string | null {
  if (wlMetro === null) {
    wlMetro = {};
    for (const entry of WL_METRO.split(";")) {
      const [k, v] = entry.split(":");
      wlMetro[k!] = v!.split(",").join("&stopId=");
    }
  }
  return wlMetro[n] ?? null;
}

/** "at-PTA-..._Pat:49:1320" -> DIVA "60201320" (49 is Vienna). */
const wl: Local = {
  name: "Wiener Linien",
  serves: (s) => idMatch(s, /_Pat:49:(\d{1,5})$/) !== null,
  async board(station, modes) {
    const n = String(Number(idMatch(station, /_Pat:49:(\d{1,5})$/)));
    // The whole station answers with every bus and tram too (60 KB at Stephansplatz): when only
    // the U-Bahn is wanted, only its platforms are asked for (a few KB).
    const platforms = modes.metro && !modes.tram && !modes.bus && !modes.ferry ? wlPlatforms(n) : null;
    const query = platforms ? `stopId=${platforms}` : `diva=602${`00000${n}`.slice(-5)}`;
    const out: Departure[] = [];
    // Line facts and departures may come in either order, so each line's departures wait for its end.
    let line: Record<string, string> = {};
    let deps: { real: string; planned: string; towards: string }[] = [];
    let dep = { real: "", planned: "", towards: "" };
    await walkJson(
      `https://www.wienerlinien.at/ogd_realtime/monitor?${query}`,
      undefined,
      (p: Path, v) => {
        if (p[1] !== "monitors" || p[3] !== "lines") return;
        if (p.length === 6) line[p[5] as string] = str(v);
        else if (p.length === 10 && p[8] === "departureTime") {
          if (p[9] === "timeReal") dep.real = str(v);
          else if (p[9] === "timePlanned") dep.planned = str(v);
        } else if (p.length === 10 && p[8] === "vehicle" && p[9] === "towards") dep.towards = str(v);
      },
      (p) => {
        if (p.length === 8 && p[3] === "lines" && p[6] === "departure") {
          deps.push(dep);
          dep = { real: "", planned: "", towards: "" };
        } else if (p.length === 5 && p[3] === "lines") {
          const kind = kindOf(line["type"] ?? "", WL_KINDS);
          if (kind !== null && modes[kind]) {
            for (const d of deps) {
              const when = parseTime(d.real || d.planned);
              if (!Number.isFinite(when)) continue;
              const name = ascii(line["name"] ?? "");
              out.push({
                line: name,
                color: WL_COLORS[name] ?? null,
                kind,
                destination: tidy(d.towards || line["towards"] || ""),
                time: when,
                realtime: d.real !== "",
                cancelled: false,
              });
            }
          }
          line = {};
          deps = [];
        }
      },
    );
    return out;
  },
};

// ---------------------------------------------------------------- Stockholm: SL

let slSites: Record<string, number> | null = null;

function slSite(station: Station): number | null {
  const n = idMatch(station, /^se-Trafiklab_7400(\d+)$/);
  if (n === null) return null;
  if (slSites === null) {
    slSites = {};
    for (const pair of SL_SITES.split(",")) {
      const [k, v] = pair.split(":");
      slSites[k!] = Number(v);
    }
  }
  return slSites[n] ?? null;
}

const SL_KINDS: Record<Kind, string[]> = { metro: ["METRO"], city: ["TRAIN"], tram: ["TRAM"], train: [], bus: ["BUS"], ferry: ["SHIP", "FERRY"] };
const SL_LIVE = ["EXPECTED", "ATSTOP", "BOARDING", "BOARDINGCLOSED", "DEPARTED"];

function slColor(mode: string, group: string): string | null {
  if (mode === "METRO") {
    if (/gr.n/i.test(group)) return "#4BA946";
    if (/r.d/i.test(group)) return "#E31F26";
    if (/bl/i.test(group)) return "#0089CA";
  }
  if (mode === "TRAIN") return "#EC619F";
  return null;
}

const sl: Local = {
  name: "SL",
  serves: (s) => slSite(s) !== null,
  async board(station, modes) {
    const filter = pick(modes, SL_KINDS);
    const out: Departure[] = [];
    let r: Record<string, string> = {};
    // A big station is 50 KB with every bus: one small request per kind instead. Times are
    // Stockholm's, without an offset.
    for (const transport of filter) {
    await walkJson(
      `https://transport.integration.sl.se/v1/sites/${slSite(station)}/departures?forecast=60&transport=${transport}`,
      undefined,
      (p, v) => {
        if (p[0] !== "departures") return;
        if (p.length === 3) r[p[2] as string] = str(v);
        else if (p.length === 4 && (p[2] === "line" || p[2] === "journey")) r[`${p[2]}.${p[3]}`] = str(v);
      },
      (p) => {
        if (p.length !== 2 || p[0] !== "departures") return;
        const d = r;
        r = {};
        const mode = d["line.transport_mode"] ?? "";
        if (filter.indexOf(mode) < 0) return;
        const when = parseTime(d["expected"] || d["scheduled"] || "", euZone(60));
        if (!Number.isFinite(when)) return;
        out.push({
          line: ascii(d["line.designation"] ?? ""),
          color: slColor(mode, d["line.group_of_lines"] ?? ""),
          kind: kindOf(mode, SL_KINDS) ?? undefined,
          destination: tidy(d["destination"] ?? ""),
          time: when,
          realtime: SL_LIVE.indexOf(d["state"] ?? "") >= 0 && !!d["expected"],
          cancelled: d["state"] === "CANCELLED" || d["journey.state"] === "CANCELLED",
        });
      },
    );
    }
    return out;
  },
};

// ---------------------------------------------------------------- Boston: MBTA

const MBTA_TYPES: Record<Kind, string[]> = { metro: ["0", "1"], city: [], tram: [], train: ["2"], bus: ["3"], ferry: ["4"] };
const MBTA_LABELS: Record<string, string> = { Red: "RL", Orange: "OL", Blue: "BL", Mattapan: "M" };

/** "us-ma-MBTA_place-pktrm" -> stop "place-pktrm". */
const mbta: Local = {
  name: "MBTA",
  serves: (s) => idMatch(s, /^us-ma-MBTA_(place-[a-z0-9]+)$/) !== null,
  async board(station, modes, count) {
    const types = pick(modes, MBTA_TYPES);
    if (types.length === 0) return [];
    const stop = idMatch(station, /^us-ma-MBTA_(place-[a-z0-9]+)$/)!;
    const preds: { time: string; status: string; route: string; trip: string }[] = [];
    const routes: Record<string, { label: string; color: string; type: string }> = {};
    const headsigns: Record<string, string> = {};
    let cur: Record<string, string> = {};
    const q =
      `filter%5Bstop%5D=${stop}&filter%5Broute_type%5D=${types.join(",")}&include=route,trip&sort=departure_time` +
      `&page%5Blimit%5D=${count * 2}&fields%5Bprediction%5D=departure_time,schedule_relationship` +
      `&fields%5Broute%5D=short_name,color,type&fields%5Btrip%5D=headsign`;
    await walkJson(
      `https://api-v3.mbta.com/predictions?${q}`,
      undefined,
      (p, v) => {
        if (p.length === 3) cur[p[2] as string] = str(v);
        // A route's own "type" (0 light rail, 1 subway, 2 rail, 3 bus, 4 ferry) apart from the object's "type".
        else if (p.length === 4 && p[2] === "attributes") cur[p[3] === "type" ? "a.type" : (p[3] as string)] = str(v);
        else if (p.length === 6 && p[2] === "relationships" && p[4] === "data" && p[5] === "id") cur[`rel.${p[3]}`] = str(v);
      },
      (p) => {
        if (p.length !== 2) return;
        const o = cur;
        cur = {};
        if (p[0] === "data") {
          preds.push({ time: o["departure_time"] ?? "", status: o["schedule_relationship"] ?? "", route: o["rel.route"] ?? "", trip: o["rel.trip"] ?? "" });
        } else if (p[0] === "included" && o["type"] === "route") {
          const id = o["id"] ?? "";
          const label = o["short_name"] || MBTA_LABELS[id] || (id.indexOf("Green-") === 0 ? `G${id.slice(6)}` : id.slice(0, 3));
          routes[id] = { label, color: o["color"] ? `#${o["color"].toUpperCase()}` : "", type: o["a.type"] ?? "" };
        } else if (p[0] === "included" && o["type"] === "trip") {
          headsigns[o["id"] ?? ""] = o["headsign"] ?? "";
        }
      },
    );
    const out: Departure[] = [];
    for (const pr of preds) {
      const when = parseTime(pr.time);
      // No departure time: the train ends here, or the trip is cancelled and has no time left.
      if (!Number.isFinite(when)) continue;
      const route = routes[pr.route];
      out.push({
        line: ascii(route?.label ?? pr.route.slice(0, 3)),
        color: route?.color || null,
        // Light rail (the Green Line) is a tram.
        kind: route?.type === "0" ? "tram" : (kindOf(route?.type ?? "", MBTA_TYPES) ?? undefined),
        destination: tidy(headsigns[pr.trip] ?? ""),
        time: when,
        realtime: true,
        cancelled: pr.status === "CANCELLED",
      });
    }
    return out;
  },
};

// ---------------------------------------------------------------- Hong Kong: MTR

const MTR_COLORS: Record<string, string> = {
  AEL: "#00888A", TCL: "#F7943E", TML: "#923011", TKL: "#7D499D", EAL: "#53B7E8",
  SIL: "#BAC429", TWL: "#E2231A", ISL: "#0071CE", KTL: "#00AB4E", DRL: "#F173AC",
};
let mtrTable: Record<string, { name: string; lines: string[] }> | null = null;

function mtrStation(code: string): { name: string; lines: string[] } | null {
  if (mtrTable === null) {
    mtrTable = {};
    for (const entry of MTR_STATIONS.split(";")) {
      const [c, name, lines] = entry.split("=");
      mtrTable[c!] = { name: name!, lines: lines!.split("/") };
    }
  }
  return mtrTable[code] ?? null;
}

/** "hk-Hong-Kong-Transit_MTR-CEN" -> station "CEN"; one small request per line through it. */
const mtr: Local = {
  name: "MTR",
  serves: (s) => {
    const code = idMatch(s, /^hk-Hong-Kong-Transit_MTR-([A-Z]{3})$/);
    return code !== null && mtrStation(code) !== null;
  },
  async board(station, modes) {
    if (!modes.metro && !modes.city) return [];
    const code = idMatch(station, /^hk-Hong-Kong-Transit_MTR-([A-Z]{3})$/)!;
    const out: Departure[] = [];
    for (const line of mtrStation(code)!.lines) {
      const res = await getJson<{ data?: Record<string, { UP?: { dest: string; time: string }[]; DOWN?: { dest: string; time: string }[] }> }>(
        `https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php?line=${line}&sta=${code}`,
      );
      const board = res.data?.[`${line}-${code}`];
      if (!board) continue;
      for (const list of [board.UP ?? [], board.DOWN ?? []]) {
        for (const t of list) {
          // Hong Kong time, UTC+8 all year.
          const when = parseTime(t.time, 480);
          if (!Number.isFinite(when)) continue;
          out.push({ line, color: MTR_COLORS[line] ?? null, destination: mtrStation(t.dest)?.name ?? t.dest, time: when, realtime: true, cancelled: false });
        }
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------- Toronto: TTC

const TTC_COLORS: Record<string, string> = { "1": "#F8C300", "2": "#00923F", "4": "#A21A68", "6": "#969594" };

/** "ca-on-TTC_13810" -> subway platform 13810; each platform is a stop of its own, one direction each. */
const ttc: Local = {
  name: "TTC",
  serves: (s) => idMatch(s, /^ca-on-TTC_(1[34]\d{3})$/) !== null,
  async board(station, modes) {
    if (!modes.metro) return [];
    const out: Departure[] = [];
    const now = Date.now();
    for (const code of allMatches(station, /^ca-on-TTC_(1[34]\d{3})$/).slice(0, 4)) {
      const rows = await getJson<{ line?: string; nextTrains?: string; directionText?: string }[]>(`https://ntas.ttc.ca/api/ntas/get-next-train-time/${code}`);
      for (const r of rows) {
        // "Southbound to Vaughan Metropolitan Centre via Union" -> "Vaughan Metropolitan Centre".
        const m = / to (.+?)(?: via .*)?$/.exec(r.directionText ?? "");
        for (const min of (r.nextTrains ?? "").split(",")) {
          const n = parseInt(min, 10);
          if (!Number.isFinite(n)) continue;
          out.push({ line: r.line ?? "?", color: TTC_COLORS[r.line ?? ""] ?? null, destination: tidy(m ? m[1]! : ""), time: now + n * 60000, realtime: true, cancelled: false });
        }
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------- Netherlands: OVapi

const OV_KINDS: Record<Kind, string[]> = { metro: ["METRO"], city: [], tram: ["TRAM"], train: [], bus: ["BUS"], ferry: ["BOAT"] };
const GVB_METRO: Record<string, string> = { "50": "#009A44", "51": "#F18A00", "52": "#0095D9", "53": "#E3051B", "54": "#FFD500" };

/** "nl-OpenOV_NL:S:30009575" -> timing point 30009575. Plain HTTP, as OVapi serves it. */
const ovapi: Local = {
  name: "OVapi",
  serves: (s) => idMatch(s, /^nl-OpenOV_NL:[SQ]:(\d+)$/) !== null,
  async board(station, modes) {
    const filter = pick(modes, OV_KINDS);
    if (filter.length === 0) return [];
    const codes = allMatches(station, /^nl-OpenOV_NL:[SQ]:(\d+)$/).slice(0, 4).join(",");
    const out: Departure[] = [];
    let r: Record<string, string> = {};
    await walkJson(
      `http://v0.ovapi.nl/tpc/${codes}`,
      undefined,
      (p, v) => {
        if (p.length === 4 && p[1] === "Passes") r[p[3] as string] = str(v);
      },
      (p) => {
        if (p.length !== 3 || p[1] !== "Passes") return;
        const d = r;
        r = {};
        const status = d["TripStopStatus"] ?? "";
        if (filter.indexOf(d["TransportType"] ?? "") < 0 || status === "PASSED") return;
        // Dutch time, without an offset.
        const when = parseTime(d["ExpectedDepartureTime"] || d["TargetDepartureTime"] || "", euZone(60));
        if (!Number.isFinite(when)) return;
        const line = ascii(d["LinePublicNumber"] ?? "");
        out.push({
          line,
          color: d["OperatorCode"] === "GVB" && d["TransportType"] === "METRO" ? (GVB_METRO[line] ?? null) : null,
          kind: kindOf(d["TransportType"] ?? "", OV_KINDS) ?? undefined,
          destination: tidy(d["DestinationName50"] ?? ""),
          time: when,
          realtime: status === "DRIVING" || status === "ARRIVED",
          cancelled: status === "CANCEL",
        });
      },
    );
    return out;
  },
};

// ---------------------------------------------------------------- Rennes: STAR

const STAR_COLORS: Record<string, string> = { a: "#E3051B", b: "#00893E" };

/** STAR's metro stops are found by where they are: its ids are not the ones in Transitous. */
const star: Local = {
  name: "STAR",
  serves: (s) => idMatch(s, /^(fr-reseau-urbain-STAR)_/) !== null,
  async board(station, modes) {
    if (!modes.metro) return [];
    const where = encodeURIComponent(`within_distance(coordonnees, geom'POINT(${station.lon} ${station.lat})', 250m)`);
    const res = await getJson<{ results?: { nomcourtligne?: string; destination?: string; depart?: string; precision?: string[] | string }[] }>(
      `https://data.explore.star.fr/api/explore/v2.1/catalog/datasets/tco-metro-circulation-passages-tr/records?where=${where}&order_by=depart&limit=20`,
    );
    const out: Departure[] = [];
    for (const r of res.results ?? []) {
      const when = parseTime(r.depart ?? "");
      if (!Number.isFinite(when)) continue;
      const line = (r.nomcourtligne ?? "").toLowerCase();
      out.push({
        line: line.toUpperCase(),
        color: STAR_COLORS[line] ?? null,
        destination: tidy(r.destination ?? ""),
        time: when,
        realtime: String(r.precision ?? "").indexOf("el") >= 0,
        cancelled: false,
      });
    }
    return out;
  },
};

// ---------------------------------------------------------------- New York: subway

const NYC_COLORS: Record<string, string> = {
  "1": "#EE352E", "2": "#EE352E", "3": "#EE352E", "4": "#00933C", "5": "#00933C", "6": "#00933C", "7": "#B933AD",
  A: "#0039A6", C: "#0039A6", E: "#0039A6", B: "#FF6319", D: "#FF6319", F: "#FF6319", M: "#FF6319", G: "#6CBE45",
  J: "#996633", Z: "#996633", L: "#A7A9AC", N: "#FCCC0A", Q: "#FCCC0A", R: "#FCCC0A", W: "#FCCC0A", S: "#808183",
};
/** Where "north" and "south" go, as the signs say; most lines simply run up- and downtown. */
const NYC_ENDS: Record<string, [string, string]> = {
  "7": ["Flushing", "Hudson Yards"],
  L: ["8 Av", "Canarsie"],
  G: ["Court Sq", "Church Av"],
  S: ["Grand Central", "Times Sq"],
};

/**
 * "us-ny-MTA-NYCSubway_725" -> GTFS stop 725. The MTA's own live feed is binary and 100-180 KB,
 * too much for the bar; this open-source service turns it into a few KB of JSON per place.
 */
const nyct: Local = {
  name: "MTA",
  serves: (s) => idMatch(s, /^us-ny-MTA-NYCSubway_([A-Z0-9]+)$/) !== null,
  async board(station, modes) {
    if (!modes.metro) return [];
    const ids = allMatches(station, /^us-ny-MTA-NYCSubway_([A-Z0-9]+)$/);
    const res = await getJson<{ data?: { stops?: Record<string, unknown>; N?: { route: string; time: string }[]; S?: { route: string; time: string }[] }[] }>(
      `https://api.wheresthefuckingtrain.com/by-location?lat=${station.lat}&lon=${station.lon}`,
    );
    const here = (res.data ?? []).find((st) => ids.some((id) => st.stops && id in st.stops));
    if (!here) return [];
    const out: Departure[] = [];
    for (const [dir, list] of [["N", here.N ?? []], ["S", here.S ?? []]] as const) {
      for (const a of list) {
        const when = parseTime(a.time);
        if (!Number.isFinite(when)) continue;
        // Expresses ("6X", "7X") look like their line.
        const base = a.route.replace(/X$/, "");
        const ends = NYC_ENDS[base];
        out.push({
          line: a.route,
          color: NYC_COLORS[base] ?? null,
          destination: ends ? ends[dir === "N" ? 0 : 1] : dir === "N" ? "Uptown" : "Downtown",
          time: when,
          realtime: true,
          cancelled: false,
        });
      }
    }
    return out;
  },
};

export const LOCALS: Local[] = [mvg, tfl, wl, sl, mbta, mtr, ttc, ovapi, star, nyct];
