// Talking JSON with the APIs. Answers are parsed by the runtime's own JSON.parse: on the bar it is
// native code and about fifty times faster than any scanning written in JavaScript (a 100 KB
// answer: 0.13 s against 7 s). The price is memory: an answer and its objects sit in the heap
// whole, so every request is shaped to stay small, and an answer that says it is bigger than
// MAX_BYTES is refused before it is read (the caller then falls back to Transitous).

const MAX_BYTES = 90 * 1024;

// No User-Agent of our own: the firmware already sends one, and a second makes some servers (TfL)
// answer 400. Transitous refuses requests with none at all, which the firmware never makes.
function withHeaders(init?: RequestInit): RequestInit | undefined {
  return init;
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class OfflineError extends Error {}

/** Two-byte UTF-8 letters of Latin scripts, folded to plain ASCII: "Großhadern" -> "Grosshadern". */
const FOLD: Record<number, string> = {
  0xc0: "A", 0xc1: "A", 0xc2: "A", 0xc3: "A", 0xc4: "Ae", 0xc5: "A", 0xc6: "Ae", 0xc7: "C", 0xc8: "E", 0xc9: "E", 0xca: "E",
  0xcb: "E", 0xcc: "I", 0xcd: "I", 0xce: "I", 0xcf: "I", 0xd1: "N", 0xd2: "O", 0xd3: "O", 0xd4: "O", 0xd5: "O", 0xd6: "Oe",
  0xd8: "O", 0xd9: "U", 0xda: "U", 0xdb: "U", 0xdc: "Ue", 0xdd: "Y", 0xdf: "ss", 0xe0: "a", 0xe1: "a", 0xe2: "a", 0xe3: "a",
  0xe4: "ae", 0xe5: "a", 0xe6: "ae", 0xe7: "c", 0xe8: "e", 0xe9: "e", 0xea: "e", 0xeb: "e", 0xec: "i", 0xed: "i", 0xee: "i",
  0xef: "i", 0xf1: "n", 0xf2: "o", 0xf3: "o", 0xf4: "o", 0xf5: "o", 0xf6: "oe", 0xf8: "o", 0xf9: "u", 0xfa: "u", 0xfb: "u",
  0xfc: "ue", 0xfd: "y", 0xff: "y", 0x105: "a", 0x107: "c", 0x10d: "c", 0x111: "d", 0x119: "e", 0x11b: "e", 0x142: "l",
  0x144: "n", 0x148: "n", 0x151: "o", 0x159: "r", 0x15b: "s", 0x161: "s", 0x163: "t", 0x165: "t", 0x16f: "u", 0x171: "u",
  0x17a: "z", 0x17c: "z", 0x17e: "z", 0x10c: "C", 0x160: "S", 0x17d: "Z", 0x141: "L", 0x15a: "S", 0x179: "Z", 0x17b: "Z",
};

/** More Latin letters (Turkish, Romanian, Czech, macrons) and typography. */
const FOLD2: Record<number, string> = {
  0x100: "A", 0x101: "a", 0x102: "A", 0x103: "a", 0x104: "A", 0x106: "C", 0x10e: "D", 0x10f: "d", 0x112: "E", 0x113: "e",
  0x118: "E", 0x11a: "E", 0x11e: "G", 0x11f: "g", 0x12a: "I", 0x12b: "i", 0x130: "I", 0x131: "i", 0x13d: "L", 0x13e: "l",
  0x143: "N", 0x147: "N", 0x14c: "O", 0x14d: "o", 0x150: "O", 0x155: "r", 0x158: "R", 0x15e: "S", 0x15f: "s", 0x164: "T",
  0x16a: "U", 0x16b: "u", 0x16e: "U", 0x170: "U", 0x218: "S", 0x219: "s", 0x21a: "T", 0x21b: "t", 0x1e9e: "SS",
  0xa0: " ", 0xb7: "-", 0x2018: "'", 0x2019: "'", 0x201c: '"', 0x201d: '"', 0x2026: "...", 0x2192: ">", 0x2013: "-", 0x2014: "-",
};
/** Cyrillic and Greek letters, one by one. */
const CYRILLIC = "A,B,V,G,D,E,Zh,Z,I,Y,K,L,M,N,O,P,R,S,T,U,F,Kh,Ts,Ch,Sh,Shch,,Y,,E,Yu,Ya".split(",");
const CYR_EXTRA: Record<number, string> = { 0x401: "E", 0x451: "e", 0x404: "Ye", 0x454: "ye", 0x406: "I", 0x456: "i", 0x407: "Yi", 0x457: "yi", 0x490: "G", 0x491: "g", 0x40e: "U", 0x45e: "u" };
const GREEK = "A,V,G,D,E,Z,I,Th,I,K,L,M,N,X,O,P,R,,S,T,Y,F,Ch,Ps,O".split(",");
const GREEK_ACCENTED: Record<number, string> = {
  0x386: "A", 0x388: "E", 0x389: "I", 0x38a: "I", 0x38c: "O", 0x38e: "Y", 0x38f: "O",
  0x3ac: "a", 0x3ad: "e", 0x3ae: "i", 0x3af: "i", 0x3cc: "o", 0x3cd: "y", 0x3ce: "o", 0x3c2: "s",
};

/** Georgian Mkhedruli ა..ჰ. */
const GEORGIAN = "a,b,g,d,e,v,z,t,i,k,l,m,n,o,p,zh,r,s,t,u,p,k,gh,q,sh,ch,ts,dz,ts,ch,kh,j,h".split(",");

function fold(c: number): string | undefined {
  if (c >= 0x10d0 && c <= 0x10f0) return GEORGIAN[c - 0x10d0];
  if (FOLD[c] !== undefined) return FOLD[c];
  if (FOLD2[c] !== undefined) return FOLD2[c];
  if (c >= 0x410 && c <= 0x42f) return CYRILLIC[c - 0x410];
  if (c >= 0x430 && c <= 0x44f) return CYRILLIC[c - 0x430]!.toLowerCase();
  if (CYR_EXTRA[c] !== undefined) return CYR_EXTRA[c];
  if (GREEK_ACCENTED[c] !== undefined) return GREEK_ACCENTED[c];
  if (c >= 0x391 && c <= 0x3a9) return GREEK[c - 0x391];
  if (c >= 0x3b1 && c <= 0x3c9) return GREEK[c - 0x3b1]!.toLowerCase();
  return undefined;
}

/** A string the device fonts can draw: accents dropped, Cyrillic and Greek spelled in Latin, the rest left out. */
export function ascii(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x20 && c < 0x7f) out += s[i];
    else {
      let f = fold(c);
      if (f === undefined) continue;
      // "ΘΕΣΗ" -> "THESI", not "ThESI": a letter in capitals is spelled in capitals.
      if (f.length > 1 && f[0] !== f[0]!.toLowerCase()) {
        const next = i + 1 < s.length ? fold(s.charCodeAt(i + 1)) ?? s[i + 1]! : "";
        if (next !== "" && next === next.toUpperCase() && next !== next.toLowerCase()) f = f.toUpperCase();
      }
      out += f;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

async function getAnswer(url: string, init: RequestInit | undefined): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, withHeaders(init));
  } catch (err) {
    throw new OfflineError(err instanceof Error ? err.message : String(err));
  }
  if (!res.ok) throw new HttpError(res.status, `HTTP ${res.status}`);
  const size = Number(res.headers.get("content-length"));
  if (size > MAX_BYTES) {
    try {
      await res.body?.cancel();
    } catch {
      // Not read either way.
    }
    throw new HttpError(413, `answer of ${size} bytes is too big`);
  }
  return res.json();
}

/** A whole JSON answer. */
export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  return (await getAnswer(url, init)) as T;
}

/** Every leaf object of the answer (an object with no object inside), in order, until `onLeaf` returns true. */
export async function eachLeaf(url: string, init: RequestInit | undefined, onLeaf: (leaf: Record<string, unknown>) => boolean): Promise<void> {
  const hasObject = (v: unknown): boolean => v !== null && typeof v === "object" && (!Array.isArray(v) || v.some(hasObject));
  const walk = (node: unknown): boolean => {
    if (node === null || typeof node !== "object") return false;
    if (Array.isArray(node)) {
      for (const v of node) if (walk(v)) return true;
      return false;
    }
    let leaf = true;
    for (const k in node as Record<string, unknown>) {
      const v = (node as Record<string, unknown>)[k];
      if (hasObject(v)) {
        leaf = false;
        if (walk(v)) return true;
      }
    }
    return leaf && onLeaf(node as Record<string, unknown>);
  };
  walk(await getAnswer(url, init));
}

export type Path = (string | number)[];
export type Scalar = string | number | boolean | null;

/**
 * Walks the answer SAX-style: `value(path, v)` gets every string, number, boolean and null with
 * the keys and indices that lead to it; `end(path)` is called as each object or array is done,
 * with that container's own path. Either returns true to stop. The path array is reused: read it
 * during the call. Lets a provider pick the few fields it needs out of a nested answer.
 */
export async function walkJson(
  url: string,
  init: RequestInit | undefined,
  value: (path: Path, v: Scalar) => boolean | void,
  end?: (path: Path) => boolean | void,
): Promise<void> {
  const path: Path = [];
  const walk = (node: unknown): boolean => {
    if (node === null || typeof node !== "object") return !!value(path, node as Scalar);
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        path.push(i);
        const stop = walk(node[i]);
        path.pop();
        if (stop) return true;
      }
    } else {
      for (const k in node as Record<string, unknown>) {
        path.push(k);
        const stop = walk((node as Record<string, unknown>)[k]);
        path.pop();
        if (stop) return true;
      }
    }
    return !!(end && end(path));
  };
  walk(await getAnswer(url, init));
}
