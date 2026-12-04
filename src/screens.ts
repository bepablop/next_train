// Front 72x16 RGB: one departure, big — a square badge in the line's color, the destination, the
// minutes large on the right, and that line's next trains in small print underneath.
// Back 160x80 grey: every departure nearby, soonest first, six at a time under the wheel. Device fonts are ASCII only.

import type { Element } from "./device.ts";
import type { Departure, Station } from "./transit.ts";
import type { Kind } from "./model.ts";

const WHITE = "#FFFFFFFF";
const DIM = "#808080FF";
const GOLD = "#FFD24AFF";
const RED = "#FF4136FF";
const DEFAULT_BADGE = "#5A5A5AFF";

function text(id: string, x: number, y: number, value: string, font: string, color: string, display = "front"): Element {
  return { id, type: "text", x, y, text: value, font, color, display };
}

function scrolling(id: string, x: number, y: number, value: string, font: string, color: string, width: number): Element {
  return { ...text(id, x, y, value, font, color), width, scroll_rate: 1200, scroll_start_delay: 1500, scroll_repeat_delay: 2000 };
}

/** White or black text, whichever reads better on the badge color. */
function inkOn(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#000000FF" : WHITE;
}

function dark(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 40;
}

export function minutes(d: Departure, now: number): string {
  const m = Math.floor((d.time - now) / 60000);
  if (m <= 0) return "now";
  return m > 99 ? ">99" : `${m}'`;
}

export function messageScreen(label: string, hint: string): Element[] {
  return [scrolling("label", 1, 0, label, "small", WHITE, 70), scrolling("hint", 1, 9, hint, "tiny", DIM, 70)];
}

const BADGE_W = 15;

/** One row of the front: a fixed-width badge with the line centered, the destination, the minutes. */
function row(i: number, d: Departure, now: number): Element[] {
  const y = i * 9;
  const label = d.line.slice(0, 3);
  // A line as dark as the screen (the Northern line is black) is drawn the other way round, black
  // on white, or its badge would vanish.
  const color = d.color ? (dark(`${d.color}FF`) ? "#E6E6E6FF" : `${d.color}FF`) : DEFAULT_BADGE;
  const mins = minutes(d, now);
  // "now" and ">99" need more room than "3'".
  const minW = mins.length >= 3 ? 19 : 13;
  const destX = BADGE_W + 3;
  // Layer 1, under a passing train (8 and up).
  return [
    { id: `badge${i}`, type: "rectangle", x: 0, y, width: BADGE_W, height: 7, fill: "solid", fill_colors: [color], border_width: 0, radius: 1, z_index: 1 },
    { ...text(`line${i}`, Math.floor(BADGE_W / 2) + 1, y + 1, label, "tiny", inkOn(color)), align: "top_mid", z_index: 2 },
    { ...scrolling(`dest${i}`, destX, y + 1, d.cancelled ? "cancelled" : d.destination || "-", "tiny", d.cancelled ? DIM : WHITE, 72 - destX - minW - 1), z_index: 1 },
    // Live times white, timetable ones grey: you can tell how much to trust the minute.
    { ...text(`min${i}`, 72, y, mins, "small", d.cancelled ? RED : d.realtime ? WHITE : DIM), align: "top_right", z_index: 1 },
  ];
}

/** A train crossing a row: `x` is where its nose is, from 0 to 72 + TRAIN_W. */
export type Train = { from: Departure; x: number; rounded: boolean };
export const TRAIN_W = 58;

/** A rectangle cut to the screen, or nothing when none of it is on it. */
function rect(id: string, x: number, y: number, w: number, h: number, color: string, z: number, radius = 0): Element | null {
  const x0 = Math.max(0, x);
  const x1 = Math.min(72, x + w);
  if (x1 <= x0) return null;
  return { id, type: "rectangle", x: x0, y, width: x1 - x0, height: h, fill: "solid", fill_colors: [color], border_width: 0, radius: x0 === x && x1 === x + w ? radius : 0, z_index: z };
}

/**
 * A two-car train, nose to the right, as rectangles: [dx, dy, width, height, part]: a car, a
 * coupling, and the locomotive, whose body rows step down to a raked cab; windows, the
 * windscreen, a headlight, the frame and wheels go on top. The locomotive alone:
 *
 *   ..BBBBBBBBBBBBBBBBBBBBBB......
 *   .BBBBBBBBBBBBBBBBBBBBBBBBB....
 *   BBBwwwBBwwwBBwwwBBwwwBBBBgggB.
 *   BBBwwwBBwwwBBwwwBBwwwBBBBgggBB
 *   BBBBBBBBBBBBBBBBBBBBBBBBBBBByy
 *   .kkkkkkkkkkkkkkkkkkkkkkkkkkkk.
 *   ...kk..kk...........kk..kk....
 */
const LOCO: [number, number, number, number, string][] = [
  // The car, then the coupling.
  [2, 0, 22, 1, "body"],
  [1, 1, 24, 1, "body"],
  [0, 2, 26, 3, "body"],
  [3, 2, 3, 2, "window"],
  [8, 2, 3, 2, "window"],
  [13, 2, 3, 2, "window"],
  [18, 2, 3, 2, "window"],
  [1, 5, 24, 1, "frame"],
  [3, 6, 2, 1, "frame"],
  [7, 6, 2, 1, "frame"],
  [17, 6, 2, 1, "frame"],
  [21, 6, 2, 1, "frame"],
  [26, 4, 2, 1, "frame"],
  // The locomotive.
  [30, 0, 22, 1, "body"],
  [29, 1, 25, 1, "body"],
  [28, 2, 29, 1, "body"],
  [28, 3, 30, 2, "body"],
  [31, 2, 3, 2, "window"],
  [36, 2, 3, 2, "window"],
  [41, 2, 3, 2, "window"],
  [46, 2, 3, 2, "window"],
  [53, 2, 3, 2, "glass"],
  [56, 4, 2, 1, "lamp"],
  [29, 5, 28, 1, "frame"],
  [31, 6, 2, 1, "frame"],
  [35, 6, 2, 1, "frame"],
  [48, 6, 2, 1, "frame"],
  [52, 6, 2, 1, "frame"],
];

/**
 * A three-part tram with a pantograph on the roof, nose to the right:
 *
 *   ....................kkkkkk..................
 *   ......................kk....................
 *   .BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB.
 *   BBwwwBwwwBBBjBBwwwBwwwBBjBBwwwBwwwBBBBBBggBB
 *   BBwwwBwwwBBBjBBwwwBwwwBBjBBwwwBwwwBBBBBBggBB
 *   BBBBBBBBBBBBjBBBBBBBBBBBjBBBBBBBBBBBBBBBBBBy
 *   ....kkk............kkk..............kkk.....
 */
const TRAM: [number, number, number, number, string][] = [
  [20, 0, 6, 1, "frame"],
  [22, 1, 2, 1, "frame"],
  [1, 2, 42, 1, "body"],
  [0, 3, 44, 3, "body"],
  [2, 3, 3, 2, "window"],
  [6, 3, 3, 2, "window"],
  [15, 3, 3, 2, "window"],
  [19, 3, 3, 2, "window"],
  [27, 3, 3, 2, "window"],
  [31, 3, 3, 2, "window"],
  [12, 2, 1, 4, "window"],
  [24, 2, 1, 4, "window"],
  [40, 3, 2, 2, "glass"],
  [43, 5, 1, 1, "lamp"],
  [4, 6, 3, 1, "frame"],
  [19, 6, 3, 1, "frame"],
  [36, 6, 3, 1, "frame"],
];

/**
 * A bus, nose to the right:
 *
 *   .BBBBBBBBBBBBBBBBBBBBBBBB.
 *   BBwwwwBwwwwBwwwwBwwwwBgggB
 *   BBwwwwBwwwwBwwwwBwwwwBgggB
 *   BBBBBBBBBBBBBBBBBBBBBBBBBy
 *   BBBBkkkBBBBBBBBBBBBkkkBBBB
 *   ....kkk............kkk....
 */
const BUS: [number, number, number, number, string][] = [
  [1, 1, 24, 1, "body"],
  [0, 2, 26, 4, "body"],
  [2, 2, 4, 2, "window"],
  [7, 2, 4, 2, "window"],
  [12, 2, 4, 2, "window"],
  [17, 2, 4, 2, "window"],
  [22, 2, 3, 2, "glass"],
  [25, 4, 1, 1, "lamp"],
  [4, 5, 3, 2, "frame"],
  [19, 5, 3, 2, "frame"],
];

const SPRITES: Record<string, { parts: [number, number, number, number, string][]; w: number }> = {
  train: { parts: LOCO, w: TRAIN_W },
  tram: { parts: TRAM, w: 44 },
  bus: { parts: BUS, w: 26 },
};

function sprite(kind: Kind | undefined) {
  return kind === "tram" ? SPRITES["tram"]! : kind === "bus" ? SPRITES["bus"]! : SPRITES["train"]!;
}

/** How long the picture that drives a departure off is: a train, a tram or a bus. */
export function spriteWidth(kind: Kind | undefined): number {
  return sprite(kind).w;
}

const LOCO_COLORS: Record<string, string> = { window: "#101820FF", glass: "#9FD8FFFF", lamp: "#FFE066FF", frame: "#3A3A3AFF" };

/**
 * A train in the line's color drives over the row, nose first, left to right: what it has
 * passed is wiped, what it has not reached is still the departure that has just left.
 */
function trainOver(i: number, t: Train): Element[] {
  const y = i * 9;
  const { parts, w } = sprite(t.from.kind);
  const tail = Math.round(t.x) - w;
  // A black line's train would not show on a black screen: it drives by in dark grey.
  const body = t.from.color ? (dark(`${t.from.color}FF`) ? "#5A5A5AFF" : `${t.from.color}FF`) : "#B0B0B0FF";
  const out: Element[] = [];
  const mask = rect(`mask${i}`, 0, y, tail, 8, "#000000FF", 8);
  if (mask) out.push(mask);
  // Black under the frame and between the wheels, so no text shows through there.
  const under = rect(`under${i}`, tail, y + 5, w, 3, "#000000FF", 8);
  if (under) out.push(under);
  parts.forEach(([dx, dy, w, h, part], k) => {
    const r = rect(`loco${i}_${k}`, tail + dx, y + dy, w, h, part === "body" ? body : LOCO_COLORS[part]!, part === "body" ? 9 : 10);
    if (r) out.push(r);
  });
  return out;
}

/** The two rows of the front: `shown[i]` is the departure in row i, `trains[i]` drives over it. */
export function boardScreen(shown: (Departure | undefined)[], now: number, loaded: boolean, trains: (Train | undefined)[]): Element[] {
  if (!shown[0] && !shown[1] && !trains[0] && !trains[1]) {
    return [scrolling("top", 1, 0, "NEXT TRAIN", "small", GOLD, 70), text("bottom", 1, 9, loaded ? "nothing soon" : "loading...", "tiny", DIM)];
  }
  const out: Element[] = [];
  for (let i = 0; i < 2; i++) {
    const t = trains[i];
    if (!t) {
      if (shown[i]) out.push(...row(i, shown[i]!, now));
      continue;
    }
    // Under a passing train the row keeps the departure that has just left; whatever the train
    // has passed is gone (text cannot be clipped, so a piece goes once the tail is past it).
    const tail = Math.round(t.x) - spriteWidth(t.from.kind);
    for (const el of row(i, t.from, now)) {
      const right = el.align === "top_right" ? 72 : (el.x as number) + ((el.width as number | undefined) ?? 16);
      if (tail < right) out.push(el);
    }
    out.push(...trainOver(i, t));
  }
  return out;
}

const BACK_ROWS = 6;

/**
 * Every departure nearby, soonest first, six at a time: the wheel moves the ">" down the list and
 * the list scrolls with it. The top line says where the marked one leaves from.
 */
export function backScreen(list: Departure[], cursor: number, now: number, station: Station | null, source: string): Element[] {
  if (!station) return [];
  const out: Element[] = [
    { ...text("b_name", 2, 1, station.name, "small", WHITE, "back"), width: 100, scroll_rate: 1200, scroll_start_delay: 1500, scroll_repeat_delay: 2000 },
    { ...text("b_where", 142, 1, `${station.distance} m`, "tiny", DIM, "back"), align: "top_right" },
  ];
  const first = Math.max(0, Math.min(cursor - 2, list.length - BACK_ROWS));
  for (let i = 0; i < BACK_ROWS && first + i < list.length; i++) {
    const d = list[first + i]!;
    const on = first + i === cursor;
    const y = 13 + i * 10;
    const ink = on ? WHITE : "#A0A0A0FF";
    if (on) out.push(text(`b_c`, 1, y, ">", "small", WHITE, "back"));
    out.push(text(`b_l${i}`, 8, y, d.line.slice(0, 4), "small", ink, "back"));
    out.push({ ...text(`b_d${i}`, 34, y, d.cancelled ? "cancelled" : d.destination, "small", d.cancelled ? DIM : ink, "back"), width: 86 });
    out.push({ ...text(`b_m${i}`, 142, y, minutes(d, now), "small", d.cancelled ? DIM : ink, "back"), align: "top_right" });
  }
  out.push({ ...text("b_src", 142, 73, source, "tiny", "#606060FF", "back"), align: "top_right" });
  return out;
}
