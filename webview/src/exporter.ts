// Turns the annotated surfaces into PNGs plus a structured description of
// every mark, which the extension host turns into the Markdown notes.

import type {
  Annotation,
  DetailCrop,
  ExportSurface,
  NoteItem,
  Pt,
  Rect,
  SourceKind,
  WebviewSettings,
} from '../../shared/protocol';
import { clampRect, inflate, polylineBBox, rectInside, rectsIntersect, unionRect } from './geom';
import type { Surface } from './model';
import {
  joinWords,
  PdfSource,
  Word,
  wordsAlongStroke,
  wordsInEllipse,
  wordsInPolygon,
  wordsInRect,
  wordsNear,
} from './pdf';
import { annBounds, calloutLayout, el, isNumbered, renderAnnotation, surfaceUnit, SVG_NS } from './render';
import { FONT_FAMILY, fontMetrics, wrapText } from './text';

export type BaseSource =
  | { type: 'image'; el: HTMLImageElement | HTMLCanvasElement }
  | { type: 'pdf'; page: number }
  | { type: 'blank'; el?: HTMLImageElement };

export interface ExportEnv {
  kind: SourceKind;
  settings: WebviewSettings;
  numbers: Map<string, number>;
  resolveImage(src: string): string | undefined;
  baseFor(s: Surface): BaseSource;
  pdf?: PdfSource;
}

const LEGEND_WEIGHT = 500;
const MAX_CROPS = 8;

export async function exportSurface(s: Surface, env: ExportEnv): Promise<ExportSurface> {
  const region: Rect = s.crop && s.crop.w > 1 && s.crop.h > 1 ? s.crop : { x: 0, y: 0, w: s.width, h: s.height };
  const base = env.baseFor(s);
  const scale = exportScale(base.type, region, env.settings.maxExportSize);
  const W = Math.max(1, Math.round(region.w * scale));
  const H = Math.max(1, Math.round(region.h * scale));

  const baseCanvas = await renderBase(s, base, region, scale, W, H, env);
  const overlay = await rasterizeOverlay(s, region, W, H, env);

  // Legend with the numbered notes.
  const entries = env.settings.legend ? legendEntries(s, env.numbers) : [];
  const longEdge = Math.max(W, H);
  const fontPx = Math.round(Math.min(30, Math.max(14, longEdge / 70)));
  let placement: ExportSurface['legendPlacement'] = 'none';
  let lw = 0;
  let lh = 0;
  if (entries.length) {
    placement = H > W * 1.15 ? 'right' : 'bottom';
    lw = placement === 'right' ? Math.round(Math.min(900, Math.max(320, W * 0.45))) : W;
    lh = measureLegend(entries, fontPx, lw);
  }
  const outW = placement === 'right' ? W + lw : W;
  const outH = placement === 'right' ? Math.max(H, lh) : H + lh;
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const g = out.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, outW, outH);
  g.drawImage(baseCanvas, 0, 0);
  g.drawImage(overlay, 0, 0, W, H);
  if (placement === 'right') drawLegend(g, entries, fontPx, W, 0, lw, outH, 'right');
  if (placement === 'bottom') drawLegend(g, entries, fontPx, 0, H, lw, lh, 'bottom');
  const png = await toPng(out);
  const clean = env.settings.includeCleanCopy ? await toPng(baseCanvas) : undefined;

  // Per-mark descriptions.
  const words = base.type === 'pdf' && env.pdf ? await env.pdf.words(base.page) : undefined;
  const unit = surfaceUnit(s.width, s.height);
  const items = s.annotations.map((a) => describe(a, region, env.numbers, unit, words));

  // Full-resolution detail crops around marks when the overview is downscaled.
  const crops: DetailCrop[] = [];
  const wantCrops =
    env.settings.detailCrops === 'always' ||
    (env.settings.detailCrops === 'auto' && base.type !== 'pdf' && scale < 0.75 && s.annotations.length > 0);
  if (wantCrops) {
    const groups = cropGroups(s, region, unit);
    for (const grp of groups.slice(0, MAX_CROPS)) {
      const cs = cropScale(base.type, grp.rect, scale);
      const cw = Math.max(1, Math.round(grp.rect.w * cs));
      const ch = Math.max(1, Math.round(grp.rect.h * cs));
      const cb = await renderBase(s, base, grp.rect, cs, cw, ch, env);
      const co = await rasterizeOverlay(s, grp.rect, cw, ch, env);
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const cg = c.getContext('2d')!;
      cg.drawImage(cb, 0, 0);
      cg.drawImage(co, 0, 0, cw, ch);
      const idx = crops.length;
      crops.push({ png: await toPng(c), region: grp.rect, pixelWidth: cw, pixelHeight: ch });
      for (const i of grp.members) items[i].crop = idx;
    }
  }

  return {
    key: s.key,
    page: s.page,
    png,
    clean,
    pixelWidth: outW,
    pixelHeight: outH,
    docWidth: s.width,
    docHeight: s.height,
    unit: base.type === 'pdf' ? 'pt' : 'px',
    region,
    cropped: region.w < s.width - 0.5 || region.h < s.height - 0.5,
    scale,
    legendPlacement: placement,
    items,
    crops,
  };
}

function exportScale(type: BaseSource['type'], region: Rect, maxExport: number): number {
  const long = Math.max(region.w, region.h);
  if (type === 'pdf') return Math.min(8, maxExport / long);
  if (long > maxExport) return maxExport / long;
  if (long < 1000) return Math.min(3, 1000 / long);
  return 1;
}

function cropScale(type: BaseSource['type'], r: Rect, overviewScale: number): number {
  const long = Math.max(r.w, r.h);
  if (type === 'pdf') return Math.min(8, 1600 / long);
  // Native resolution, but never more than 1600 px on the long edge.
  return Math.max(overviewScale, Math.min(1, 1600 / long));
}

async function renderBase(
  s: Surface,
  base: BaseSource,
  region: Rect,
  scale: number,
  W: number,
  H: number,
  env: ExportEnv,
): Promise<HTMLCanvasElement> {
  if (base.type === 'pdf' && env.pdf) {
    const c = await env.pdf.render(base.page, scale, region);
    if (c.width === W && c.height === H) return c;
    const fixed = document.createElement('canvas');
    fixed.width = W;
    fixed.height = H;
    fixed.getContext('2d')!.drawImage(c, 0, 0, W, H);
    return fixed;
  }
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  const img = base.type === 'image' ? base.el : base.type === 'blank' ? base.el : undefined;
  if (img) {
    // Document units are the base element's pixels (blank: canvas pixels).
    const nw = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
    const nh = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
    const kx = nw / s.width;
    const ky = nh / s.height;
    g.drawImage(img, region.x * kx, region.y * ky, region.w * kx, region.h * ky, 0, 0, W, H);
  }
  return c;
}

async function rasterizeOverlay(s: Surface, region: Rect, W: number, H: number, env: ExportEnv): Promise<HTMLImageElement> {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('xmlns', SVG_NS);
  svg.setAttribute('width', String(W));
  svg.setAttribute('height', String(H));
  svg.setAttribute('viewBox', `${region.x} ${region.y} ${region.w} ${region.h}`);
  const ctx = {
    unit: surfaceUnit(s.width, s.height),
    numbers: env.numbers,
    resolveImage: (src: string) => env.resolveImage(src),
  };
  const g = el('g', {}, svg);
  for (const a of s.annotations) renderAnnotation(g, a, ctx);
  const xml = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.width = W;
    img.height = H;
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // Revoke after the image has been decoded and drawn by the caller's frame.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

function toPng(c: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    c.toBlob(async (b) => {
      if (!b) return reject(new Error('PNG encoding failed (image too large?)'));
      resolve(new Uint8Array(await b.arrayBuffer()));
    }, 'image/png');
  });
}

// ------------------------------------------------------------------ legend

interface LegendEntry {
  num: number;
  color: string;
  text: string;
}

function legendEntries(s: Surface, numbers: Map<string, number>): LegendEntry[] {
  const out: LegendEntry[] = [];
  for (const a of s.annotations) {
    const num = numbers.get(a.id);
    if (num === undefined || !isNumbered(a)) continue;
    const note = (a.note ?? '').trim();
    out.push({ num, color: a.color, text: note || (a.kind === 'pin' ? '(marked spot)' : '') });
  }
  return out;
}

function legendGeometry(fontPx: number) {
  const m = fontMetrics(fontPx, LEGEND_WEIGHT);
  const pad = Math.round(fontPx * 0.8);
  const r = fontPx * 0.62;
  return { m, pad, r, gap: fontPx * 0.45 };
}

function measureLegend(entries: LegendEntry[], fontPx: number, width: number): number {
  const { m, pad, r, gap } = legendGeometry(fontPx);
  const textW = width - pad * 2 - r * 2 - gap * 1.5;
  let h = pad;
  for (const e of entries) {
    const lines = wrapText(e.text, fontPx, textW, LEGEND_WEIGHT);
    h += Math.max(lines.length * m.lineHeight, r * 2) + gap;
  }
  return Math.ceil(h + pad - gap);
}

function drawLegend(
  g: CanvasRenderingContext2D,
  entries: LegendEntry[],
  fontPx: number,
  x: number,
  y: number,
  w: number,
  h: number,
  placement: 'right' | 'bottom',
): void {
  const { m, pad, r, gap } = legendGeometry(fontPx);
  g.fillStyle = '#f6f6f4';
  g.fillRect(x, y, w, h);
  g.fillStyle = '#c9c9c4';
  if (placement === 'right') g.fillRect(x, y, Math.max(1, fontPx / 10), h);
  else g.fillRect(x, y, w, Math.max(1, fontPx / 10));
  const textX = x + pad + r * 2 + gap * 1.5;
  const textW = w - (textX - x) - pad;
  let cy = y + pad;
  for (const e of entries) {
    const lines = wrapText(e.text, fontPx, textW, LEGEND_WEIGHT);
    const rowH = Math.max(lines.length * m.lineHeight, r * 2);
    // Badge.
    const bx = x + pad + r;
    const by = cy + Math.min(m.lineHeight, rowH) / 2;
    g.beginPath();
    g.arc(bx, by, r, 0, Math.PI * 2);
    g.fillStyle = e.color;
    g.fill();
    g.lineWidth = r * 0.16;
    g.strokeStyle = '#ffffff';
    g.stroke();
    g.fillStyle = contrast(e.color);
    g.font = `700 ${String(e.num).length > 1 ? r * 1.0 : r * 1.2}px ${FONT_FAMILY}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(e.num), bx, by + r * 0.05);
    // Text.
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `${LEGEND_WEIGHT} ${fontPx}px ${FONT_FAMILY}`;
    g.fillStyle = '#1b1b1b';
    lines.forEach((line, i) => {
      g.fillText(line, textX, cy + i * m.lineHeight + m.ascent + (m.lineHeight - m.ascent - m.descent) / 2);
    });
    cy += rowH + gap;
  }
}

function contrast(hex: string): string {
  const v = parseInt(hex.replace('#', ''), 16);
  if (!Number.isFinite(v)) return '#ffffff';
  const lum = 0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255);
  return lum > 165 ? '#1b1b1b' : '#ffffff';
}

// ------------------------------------------------------------------ crops

function cropGroups(s: Surface, region: Rect, unit: number): { rect: Rect; members: number[] }[] {
  const full = { x: 0, y: 0, w: s.width, h: s.height };
  const groups: { rect: Rect; members: number[] }[] = [];
  s.annotations.forEach((a, i) => {
    if (a.kind === 'image') return;
    const b = annBounds(a, unit);
    const margin = Math.max(Math.max(b.w, b.h) * 0.35, 60 * unit);
    let r = clampRect(inflate(b, margin), full);
    if (!rectsIntersect(r, region)) return;
    // Merge with any overlapping group.
    let merged = true;
    let members = [i];
    while (merged) {
      merged = false;
      for (let k = 0; k < groups.length; k++) {
        if (rectsIntersect(groups[k].rect, r)) {
          r = unionRect(groups[k].rect, r);
          members = members.concat(groups[k].members);
          groups.splice(k, 1);
          merged = true;
          break;
        }
      }
    }
    groups.push({ rect: r, members });
  });
  // A crop that covers most of the region adds nothing over the overview.
  return groups
    .filter((g) => g.rect.w * g.rect.h < region.w * region.h * 0.6)
    .sort((a, b) => Math.min(...a.members) - Math.min(...b.members));
}

// ------------------------------------------------------------------ descriptions

function describe(a: Annotation, region: Rect, numbers: Map<string, number>, unit: number, words?: Word[]): NoteItem {
  const item: NoteItem = { kind: a.kind, color: a.color };
  const num = numbers.get(a.id);
  if (num !== undefined) item.num = num;
  const note = (a.note ?? '').trim();
  if (note && a.kind !== 'text' && a.kind !== 'callout') item.note = note;
  let probes: Pt[] = [];
  let under: Word[] | undefined;
  let near: Word[] | undefined;
  switch (a.kind) {
    case 'rect':
    case 'ellipse': {
      const r = { x: a.x, y: a.y, w: a.w, h: a.h };
      item.box = r;
      if (a.dash) item.dashed = true;
      if (words) under = a.kind === 'rect' ? wordsInRect(words, r) : wordsInEllipse(words, r);
      probes = [center(r)];
      break;
    }
    case 'image':
      item.box = { x: a.x, y: a.y, w: a.w, h: a.h };
      break;
    case 'move': {
      const r = { x: a.x, y: a.y, w: a.w, h: a.h };
      item.box = r;
      item.delta = { x: a.dx, y: a.dy };
      if (words) {
        under = wordsInRect(words, r);
        near = wordsNear(words, { x: a.x + a.w / 2 + a.dx, y: a.y + a.h / 2 + a.dy }, 20, 8);
      }
      probes = [center(r)];
      break;
    }
    case 'line':
    case 'arrow': {
      item.from = { x: a.x1, y: a.y1 };
      item.to = { x: a.x2, y: a.y2 };
      if (a.dash) item.dashed = true;
      if (a.kind === 'arrow') item.heads = a.heads ?? 'end';
      if (words) {
        if (a.kind === 'line') under = wordsAlongStroke(words, [a.x1, a.y1, a.x2, a.y2], a.width / 2);
        else near = wordsNear(words, { x: a.x2, y: a.y2 }, 24, 8);
      }
      probes = a.kind === 'line' ? [{ x: (a.x1 + a.x2) / 2, y: (a.y1 + a.y2) / 2 }] : [{ x: a.x2, y: a.y2 }];
      break;
    }
    case 'pen':
    case 'highlighter': {
      // Highlighter strokes are wide bands: report the area they cover.
      const b = a.kind === 'highlighter' ? inflate(polylineBBox(a.pts), a.width / 2) : polylineBBox(a.pts);
      item.box = b;
      const n = a.pts.length;
      item.from = { x: a.pts[0], y: a.pts[1] };
      item.to = { x: a.pts[n - 2], y: a.pts[n - 1] };
      if (words) {
        const closed =
          a.kind === 'pen' &&
          n >= 8 &&
          Math.hypot(a.pts[0] - a.pts[n - 2], a.pts[1] - a.pts[n - 1]) < Math.max(b.w, b.h) * 0.3;
        under = closed ? wordsInPolygon(words, a.pts) : wordsAlongStroke(words, a.pts, a.width / 2);
      }
      probes = [center(b)];
      break;
    }
    case 'text':
      item.at = { x: a.x, y: a.y };
      item.text = a.text;
      break;
    case 'callout': {
      item.at = { x: a.ax, y: a.ay };
      item.box = calloutLayout(a).box;
      item.text = a.text;
      if (words) near = wordsNear(words, { x: a.ax, y: a.ay }, 20, 8);
      probes = [{ x: a.ax, y: a.ay }];
      break;
    }
    case 'pin':
      item.at = { x: a.x, y: a.y };
      if (words) near = wordsNear(words, { x: a.x, y: a.y }, 20, 8);
      probes = [{ x: a.x, y: a.y }];
      break;
  }
  if (!rectInside(annBounds(a, unit), region, unit)) item.outsideRegion = true;
  if (words) {
    if (under && under.length) {
      item.textUnder = joinWords(under);
      // Probe where the covered text actually is (first and last word).
      const sorted = under.slice().sort((p, q) => p.cy - q.cy || p.x0 - q.x0);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      probes = [{ x: first.cx, y: first.cy }];
      if (last !== first) probes.push({ x: last.cx, y: last.cy });
    }
    if (near && near.length) item.textNear = joinWords(near);
    if (probes.length) item.probes = probes.map((p) => ({ x: round(p.x), y: round(p.y) }));
  }
  return item;
}

function center(r: Rect): Pt {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}
