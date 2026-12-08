// PDF rendering (pdf.js) and text extraction for describing what a mark covers.

import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { InitMessage, Pt, Rect } from '../../shared/protocol';
import { distToPolyline, pointInPolygon } from './geom';

export interface Word {
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  cx: number;
  cy: number;
  h: number;
}

let workerReady: Promise<void> | null = null;

function ensureWorker(workerUrl: string): Promise<void> {
  if (!workerReady) {
    workerReady = (async () => {
      // Webview resources live on another origin, so the module worker is
      // started from a same-origin blob URL holding the worker source.
      const res = await fetch(workerUrl);
      if (!res.ok) throw new Error(`Could not load the PDF worker (${res.status})`);
      const code = await res.text();
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      pdfjs.GlobalWorkerOptions.workerPort = new Worker(url, { type: 'module', name: 'pdf.worker' });
    })();
  }
  return workerReady;
}

export class PdfSource {
  private wordsCache = new Map<number, Promise<Word[]>>();
  private sizeCache = new Map<number, { width: number; height: number }>();
  private displayTask: RenderTask | null = null;

  private constructor(readonly doc: PDFDocumentProxy) {}

  static async load(bytes: Uint8Array, assets: InitMessage['assets']): Promise<PdfSource> {
    await ensureWorker(assets.workerUrl);
    const task = pdfjs.getDocument({
      data: bytes,
      cMapUrl: assets.cMapUrl,
      cMapPacked: true,
      standardFontDataUrl: assets.standardFontDataUrl,
      wasmUrl: assets.wasmUrl,
      iccUrl: assets.iccUrl,
      useWorkerFetch: false,
      isEvalSupported: false,
      enableXfa: false,
      disableWorkerRendering: true,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    const doc = await task.promise;
    return new PdfSource(doc);
  }

  get numPages(): number {
    return this.doc.numPages;
  }

  async pageSize(n: number): Promise<{ width: number; height: number }> {
    const hit = this.sizeCache.get(n);
    if (hit) return hit;
    const page = await this.doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const size = { width: vp.width, height: vp.height };
    this.sizeCache.set(n, size);
    return size;
  }

  /**
   * Render page `n` at `scale` device pixels per PDF point, optionally only
   * `region` (in points). `slot` 'display' cancels the previous display render.
   */
  async render(n: number, scale: number, region?: Rect, slot: 'display' | 'other' = 'other'): Promise<HTMLCanvasElement> {
    const page = await this.doc.getPage(n);
    const vp = page.getViewport({
      scale,
      offsetX: region ? -region.x * scale : 0,
      offsetY: region ? -region.y * scale : 0,
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(region ? region.w * scale : vp.width));
    canvas.height = Math.max(1, Math.round(region ? region.h * scale : vp.height));
    if (slot === 'display' && this.displayTask) {
      this.displayTask.cancel();
      this.displayTask = null;
    }
    const task = page.render({ canvas, viewport: vp, background: 'rgb(255,255,255)' } as Parameters<typeof page.render>[0]);
    if (slot === 'display') this.displayTask = task;
    try {
      await task.promise;
    } finally {
      if (this.displayTask === task) this.displayTask = null;
    }
    return canvas;
  }

  words(n: number): Promise<Word[]> {
    let p = this.wordsCache.get(n);
    if (!p) {
      p = this.extractWords(n).catch(() => []);
      this.wordsCache.set(n, p);
    }
    return p;
  }

  private async extractWords(n: number): Promise<Word[]> {
    const page = await this.doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const words: Word[] = [];
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const str = it.str;
      if (!str || !str.trim()) continue;
      const m = pdfjs.Util.transform(vp.transform, it.transform) as number[];
      const fontH = Math.hypot(m[2], m[3]);
      if (fontH <= 0) continue;
      const angle = Math.atan2(m[1], m[0]);
      const chars = Array.from(str);
      const total = (it.width || fontH * 0.5 * chars.length) * vp.scale;
      if (Math.abs(angle) > 0.05) {
        // Rotated text (e.g. y-axis labels): one word box around the origin.
        const x = m[4];
        const y = m[5];
        const len = total;
        const ex = x + Math.cos(angle) * len;
        const ey = y + Math.sin(angle) * len;
        const x0 = Math.min(x, ex) - fontH * 0.5;
        const x1 = Math.max(x, ex) + fontH * 0.5;
        const y0 = Math.min(y, ey) - fontH * 0.5;
        const y1 = Math.max(y, ey) + fontH * 0.5;
        words.push({ text: str.trim(), x0, x1, y0, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, h: fontH });
        continue;
      }
      const x0 = m[4];
      const base = m[5];
      const top = base - fontH * 0.8;
      const bottom = base + fontH * 0.22;
      const cw = total / Math.max(1, chars.length);
      let i = 0;
      while (i < chars.length) {
        while (i < chars.length && /\s/.test(chars[i])) i++;
        let j = i;
        while (j < chars.length && !/\s/.test(chars[j])) j++;
        if (j > i) {
          const wx0 = x0 + i * cw;
          const wx1 = x0 + j * cw;
          words.push({
            text: chars.slice(i, j).join(''),
            x0: wx0,
            x1: wx1,
            y0: top,
            y1: bottom,
            cx: (wx0 + wx1) / 2,
            cy: (top + bottom) / 2,
            h: fontH,
          });
        }
        i = j;
      }
    }
    return words;
  }
}

// ------------------------------------------------------------------ text queries

const MAX_TEXT = 400;

export function joinWords(words: Word[]): string {
  if (!words.length) return '';
  const sorted = words.slice().sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
  const lines: Word[][] = [];
  for (const w of sorted) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].cy - w.cy) < Math.max(line[0].h, w.h) * 0.5) line.push(w);
    else lines.push([w]);
  }
  let out = '';
  for (const line of lines) {
    line.sort((a, b) => a.x0 - b.x0);
    let text = '';
    let prev: Word | undefined;
    for (const w of line) {
      if (prev) text += w.x0 - prev.x1 > Math.min(w.h, prev.h) * 0.12 ? ' ' : '';
      text += w.text;
      prev = w;
    }
    if (!out) out = text;
    else if (/\p{L}-$/u.test(out) && /^\p{Ll}/u.test(text)) out = out.slice(0, -1) + text;
    else out += ' ' + text;
  }
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > MAX_TEXT ? out.slice(0, MAX_TEXT - 1) + '…' : out;
}

export function wordsInRect(words: Word[], r: Rect): Word[] {
  return words.filter((w) => {
    const ox = Math.min(w.x1, r.x + r.w) - Math.max(w.x0, r.x);
    const vInside = w.cy >= r.y && w.cy <= r.y + r.h;
    return vInside && ox >= (w.x1 - w.x0) * 0.5;
  });
}

export function wordsInEllipse(words: Word[], r: Rect): Word[] {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const rx = Math.max(r.w / 2, 1e-6);
  const ry = Math.max(r.h / 2, 1e-6);
  return words.filter((w) => ((w.cx - cx) / rx) ** 2 + ((w.cy - cy) / ry) ** 2 <= 1);
}

export function wordsInPolygon(words: Word[], pts: number[]): Word[] {
  return words.filter((w) => pointInPolygon({ x: w.cx, y: w.cy }, pts));
}

/** Words lying on or just above a stroke (highlights, underlines, strike-throughs). */
export function wordsAlongStroke(words: Word[], pts: number[], halfWidth: number): Word[] {
  return words.filter((w) => {
    const band = Math.max(halfWidth, w.h * 0.6);
    // Check the word centre and a point slightly below it (underline).
    const d1 = distToPolyline({ x: w.cx, y: w.cy }, pts);
    const d2 = distToPolyline({ x: w.cx, y: w.y1 }, pts);
    return Math.min(d1, d2) <= band;
  });
}

export function wordsNear(words: Word[], p: Pt, radius: number, max = 10): Word[] {
  const scored = words
    .map((w) => {
      const dx = Math.max(w.x0 - p.x, 0, p.x - w.x1);
      const dy = Math.max(w.y0 - p.y, 0, p.y - w.y1);
      return { w, d: Math.hypot(dx, dy) };
    })
    .filter((s) => s.d <= radius)
    .sort((a, b) => a.d - b.d)
    .slice(0, max);
  return scored.map((s) => s.w);
}
