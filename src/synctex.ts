// Minimal SyncTeX reader: maps a point on a PDF page to the .tex file/line
// that produced it (reverse search) and a .tex line to a page (forward
// search). Pure TypeScript so it works on clusters without the synctex binary.

import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

export interface SyncRecord {
  /** Record type: '(' hbox, '[' vbox, 'h'/'v' void boxes, 'x' 'k' 'g' '$' 'r' points/rules. */
  t: string;
  tag: number;
  line: number;
  /** Left edge / baseline, in PDF points (top-left origin). */
  h: number;
  v: number;
  /** Width, height above baseline, depth below baseline (points); 0 for point records. */
  W: number;
  H: number;
  D: number;
  /** Index of the enclosing box in the page's record list, or -1. */
  parent: number;
}

export interface SynctexData {
  inputs: Map<number, string>;
  pages: Map<number, SyncRecord[]>;
}

export interface SourceLoc {
  file: string;
  line: number;
  /** True when the point was not on any line of text (nearest text was used). */
  approx?: boolean;
}

const SP_PER_BP = 65781.76;
const RECORD = /^([[(hvxkg$r])(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/;

export function parseSynctex(text: string): SynctexData {
  const inputs = new Map<number, string>();
  const pages = new Map<number, SyncRecord[]>();
  let unit = 1;
  let mag = 1000;
  let xOff = 0;
  let yOff = 0;
  let page = 0;
  let recs: SyncRecord[] = [];
  const stack: number[] = [];
  let inContent = false;
  let k = 1 / SP_PER_BP;
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    if (!raw) continue;
    const c = raw[0];
    if (c === 'I' && raw.startsWith('Input:')) {
      const m = /^Input:(\d+):(.*)$/.exec(raw);
      if (m) inputs.set(Number(m[1]), m[2]);
      continue;
    }
    if (!inContent) {
      if (raw.startsWith('Unit:')) unit = Number(raw.slice(5)) || 1;
      else if (raw.startsWith('Magnification:')) mag = Number(raw.slice(14)) || 1000;
      else if (raw.startsWith('X Offset:')) xOff = Number(raw.slice(9)) || 0;
      else if (raw.startsWith('Y Offset:')) yOff = Number(raw.slice(9)) || 0;
      else if (raw.startsWith('Content:')) {
        inContent = true;
        k = (unit * mag) / 1000 / SP_PER_BP;
      }
      continue;
    }
    if (c === '{') {
      page = Number(raw.slice(1));
      recs = [];
      stack.length = 0;
      pages.set(page, recs);
      continue;
    }
    if (c === '}') {
      page = 0;
      continue;
    }
    if (c === ')' || c === ']') {
      stack.pop();
      continue;
    }
    if (!page) continue;
    const m = RECORD.exec(raw);
    if (!m) continue;
    const rec: SyncRecord = {
      t: m[1],
      tag: Number(m[2]),
      line: Number(m[3]),
      h: Number(m[4]) * k + xOff * k,
      v: Number(m[5]) * k + yOff * k,
      W: m[6] !== undefined ? Number(m[6]) * k : 0,
      H: m[7] !== undefined ? Number(m[7]) * k : 0,
      D: m[8] !== undefined ? Number(m[8]) * k : 0,
      parent: stack.length ? stack[stack.length - 1] : -1,
    };
    recs.push(rec);
    if (c === '(' || c === '[') stack.push(recs.length - 1);
  }
  return { inputs, pages };
}

function boxContains(r: SyncRecord, x: number, y: number, tol: number): boolean {
  const w = Math.abs(r.W);
  return x >= r.h - tol && x <= r.h + w + tol && y >= r.v - r.H - tol && y <= r.v + r.D + tol;
}

function boxDistance(r: SyncRecord, x: number, y: number): { dx: number; dy: number } {
  const w = Math.abs(r.W);
  return {
    dx: Math.max(r.h - x, 0, x - (r.h + w)),
    dy: Math.max(r.v - r.H - y, 0, y - (r.v + r.D)),
  };
}

const NON_SOURCE_EXT = /\.(cls|sty|clo|cfg|def|fd|ldf|bbx|cbx|lbx|dict|aux|out|toc|lof|lot|nav|snm|mkii|mkiv)$/i;

/** True for inputs that are document sources rather than classes/packages/aux files. */
export function isDocumentSource(file: string): boolean {
  if (/[\\/]texmf(-dist|-local|-var|-config)?[\\/]/i.test(file)) return false;
  if (/[\\/]tex[\\/](latex|generic|plain|context|luatex|xelatex|xetex)[\\/]/i.test(file)) return false;
  return !NON_SOURCE_EXT.test(file);
}

export interface ReverseOptions {
  /** Return false for source lines without text (blank or comment-only); those hits are de-prioritised. */
  lineOk?: (file: string, line: number) => boolean;
  /** Give up when the point is farther than this (pt) from every line of text. Default: no limit. */
  maxDistance?: number;
}

/**
 * Reverse search: PDF page/point (points, top-left origin) to a source location.
 * 1. the smallest horizontal box (line of text, figure, ...) containing the
 *    point, else the nearest one within `maxDistance`;
 * 2. inside it, the closest record (word/kern/glue/nested box) horizontally.
 */
export function reverse(data: SynctexData, page: number, x: number, y: number, opts: ReverseOptions = {}): SourceLoc | undefined {
  const recs = data.pages.get(page);
  if (!recs || !recs.length) return undefined;
  const srcTags = new Map<number, string | undefined>();
  const fileOf = (tag: number): string | undefined => {
    if (!srcTags.has(tag)) {
      const f = data.inputs.get(tag);
      srcTags.set(tag, f && isDocumentSource(f) ? path.normalize(f) : undefined);
    }
    return srcTags.get(tag);
  };
  const lineOk = (r: SyncRecord) => !opts.lineOk || opts.lineOk(fileOf(r.tag)!, r.line);
  const maxDistance = opts.maxDistance ?? Infinity;

  let best = -1;
  let bestKey = Infinity;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.t !== '(' || Math.abs(r.W) < 0.5 || r.H + r.D < 0.5 || !fileOf(r.tag)) continue;
    let key: number;
    if (boxContains(r, x, y, 0.25)) {
      key = Math.abs(r.W) * (r.H + r.D);
    } else {
      const d = boxDistance(r, x, y);
      const dist = Math.hypot(d.dx, d.dy);
      if (dist > maxDistance) continue;
      key = 1e12 + dist;
    }
    if (key < bestKey) {
      bestKey = key;
      best = i;
    }
  }
  if (best < 0) return undefined;

  let pick = recs[best];
  let pickScore = lineOk(pick) ? 1e6 : 2e6;
  for (let i = best + 1; i < recs.length && recs[i].parent >= best; i++) {
    const r = recs[i];
    if (r.t === '[' || r.t === 'v' || !fileOf(r.tag)) continue;
    let dx: number;
    let dy: number;
    if (r.t === '(' || r.t === 'h' || r.t === 'r') {
      ({ dx, dy } = boxDistance(r, x, y));
    } else {
      dx = Math.abs(x - r.h);
      dy = Math.abs(y - r.v);
    }
    const score = dx + 0.5 * dy + (lineOk(r) ? 0 : 40);
    if (score < pickScore) {
      pickScore = score;
      pick = r;
    }
  }
  const loc: SourceLoc = { file: fileOf(pick.tag)!, line: pick.line };
  if (bestKey >= 1e12) loc.approx = true;
  return loc;
}

/** Forward search: source line to the first page (and position) showing it. */
export function forward(data: SynctexData, file: string, line: number): { page: number; x: number; y: number } | undefined {
  const target = path.normalize(file);
  const base = path.basename(target);
  const tags: number[] = [];
  for (const [tag, f] of data.inputs) if (path.normalize(f) === target) tags.push(tag);
  if (!tags.length) for (const [tag, f] of data.inputs) if (path.basename(f) === base) tags.push(tag);
  if (!tags.length) return undefined;
  const tagSet = new Set(tags);
  // Look at the requested line, then the following lines (blank lines have no records).
  for (let l = line; l <= line + 30; l++) {
    const pages = [...data.pages.keys()].sort((a, b) => a - b);
    for (const p of pages) {
      const hits = data.pages.get(p)!.filter((r) => tagSet.has(r.tag) && r.line === l && (r.t !== '[' || l === line));
      if (hits.length) {
        const xs = hits.map((r) => r.h);
        const ys = hits.map((r) => r.v);
        return { page: p, x: xs.reduce((a, b) => a + b, 0) / xs.length, y: ys.reduce((a, b) => a + b, 0) / ys.length };
      }
    }
  }
  return undefined;
}

// ------------------------------------------------------------------ files

const cache = new Map<string, { mtime: number; data: SynctexData }>();

export function synctexPathFor(pdfPath: string): string | undefined {
  const stem = pdfPath.replace(/\.pdf$/i, '');
  for (const ext of ['.synctex.gz', '.synctex']) {
    const p = stem + ext;
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

export async function loadSynctex(file: string): Promise<SynctexData> {
  const st = await fs.promises.stat(file);
  const hit = cache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.data;
  let buf = await fs.promises.readFile(file);
  if (file.endsWith('.gz')) buf = zlib.gunzipSync(buf);
  const data = parseSynctex(buf.toString('utf8'));
  cache.set(file, { mtime: st.mtimeMs, data });
  return data;
}

/** All document source files a synctex file references. */
export function documentInputs(data: SynctexData): string[] {
  return [...data.inputs.values()].filter(isDocumentSource).map((f) => path.normalize(f));
}

// ------------------------------------------------------------------ source lines

const sourceCache = new Map<string, { mtime: number; lines: string[] }>();

/** Lines of a source file (cached by mtime); undefined when unreadable. */
export async function loadSourceLines(file: string): Promise<string[] | undefined> {
  try {
    const st = await fs.promises.stat(file);
    const hit = sourceCache.get(file);
    if (hit && hit.mtime === st.mtimeMs) return hit.lines;
    const lines = (await fs.promises.readFile(file, 'utf8')).split(/\r?\n/);
    sourceCache.set(file, { mtime: st.mtimeMs, lines });
    return lines;
  } catch {
    return undefined;
  }
}

function stripComment(l: string): string {
  return l.replace(/(^|[^\\])%.*$/, '$1');
}

/** True when 1-based `line` holds something other than whitespace/comments. */
export function isContentLine(lines: string[], line: number): boolean {
  const l = lines[line - 1];
  return l !== undefined && stripComment(l).trim().length > 0;
}

/** Nearest content line at or above `line` (paragraph-end records point at the blank line after a paragraph). */
export function snapToContent(lines: string[], line: number): number {
  for (let l = line; l >= 1 && l > line - 50; l--) if (isContentLine(lines, l)) return l;
  return line;
}

// ------------------------------------------------------------------ graphics

const INCLUDE = /\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g;

/**
 * Look around `line` of `file` for an \includegraphics and return the
 * graphics path (as written and resolved), if any.
 */
export async function graphicsNear(file: string, line: number): Promise<{ written: string; resolved?: string; line: number } | undefined> {
  const lines = await loadSourceLines(file);
  if (!lines) return undefined;
  let best: { written: string; line: number; dist: number } | undefined;
  for (let i = Math.max(0, line - 9); i < Math.min(lines.length, line + 4); i++) {
    const l = stripComment(lines[i]);
    INCLUDE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INCLUDE.exec(l))) {
      const dist = Math.abs(i + 1 - line);
      if (!best || dist < best.dist) best = { written: m[1].trim(), line: i + 1, dist };
    }
  }
  if (!best) return undefined;
  const dir = path.dirname(file);
  const cands = [best.written];
  if (!path.extname(best.written)) for (const e of ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg']) cands.push(best.written + e);
  for (const c of cands) {
    const p = path.isAbsolute(c) ? c : path.join(dir, c);
    if (fs.existsSync(p)) return { written: best.written, resolved: p, line: best.line };
  }
  return { written: best.written, line: best.line };
}
