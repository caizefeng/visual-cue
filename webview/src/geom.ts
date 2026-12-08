import type { Annotation, Pt, Rect } from '../../shared/protocol';

export function normRect(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

export function rectContains(r: Rect, p: Pt, pad = 0): boolean {
  return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function rectInside(inner: Rect, outer: Rect, tol = 0.5): boolean {
  return (
    inner.x >= outer.x - tol &&
    inner.y >= outer.y - tol &&
    inner.x + inner.w <= outer.x + outer.w + tol &&
    inner.y + inner.h <= outer.y + outer.h + tol
  );
}

export function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function inflate(r: Rect, d: number): Rect {
  return { x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d };
}

export function clampRect(r: Rect, bounds: Rect): Rect {
  const x0 = Math.max(bounds.x, r.x);
  const y0 = Math.max(bounds.y, r.y);
  const x1 = Math.min(bounds.x + bounds.w, r.x + r.w);
  const y1 = Math.min(bounds.y + bounds.h, r.y + r.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function distToPolyline(p: Pt, pts: number[]): number {
  if (pts.length < 2) return Infinity;
  if (pts.length === 2) return Math.hypot(p.x - pts[0], p.y - pts[1]);
  let best = Infinity;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    best = Math.min(best, distToSegment(p, { x: pts[i], y: pts[i + 1] }, { x: pts[i + 2], y: pts[i + 3] }));
  }
  return best;
}

export function distToRectEdge(p: Pt, r: Rect): number {
  const a = { x: r.x, y: r.y };
  const b = { x: r.x + r.w, y: r.y };
  const c = { x: r.x + r.w, y: r.y + r.h };
  const d = { x: r.x, y: r.y + r.h };
  return Math.min(distToSegment(p, a, b), distToSegment(p, b, c), distToSegment(p, c, d), distToSegment(p, d, a));
}

export function pointInPolygon(p: Pt, pts: number[]): boolean {
  let inside = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[2 * i];
    const yi = pts[2 * i + 1];
    const xj = pts[2 * j];
    const yj = pts[2 * j + 1];
    if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polylineBBox(pts: number[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]);
    x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]);
    y1 = Math.max(y1, pts[i + 1]);
  }
  if (!isFinite(x0)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Snap the end point so the segment angle is a multiple of `stepDeg`. */
export function snapAngle(start: Pt, end: Pt, stepDeg = 15): Pt {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return end;
  const step = (stepDeg * Math.PI) / 180;
  const ang = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: start.x + len * Math.cos(ang), y: start.y + len * Math.sin(ang) };
}

/** Make the rectangle from start to end square (keeps the drag direction). */
export function squareEnd(start: Pt, end: Pt): Pt {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const s = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: start.x + Math.sign(dx || 1) * s, y: start.y + Math.sign(dy || 1) * s };
}

/** Ramer–Douglas–Peucker simplification of a flat point list. */
export function simplify(pts: number[], tol: number): number[] {
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = { x: pts[2 * s], y: pts[2 * s + 1] };
    const b = { x: pts[2 * e], y: pts[2 * e + 1] };
    let maxD = -1;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment({ x: pts[2 * i], y: pts[2 * i + 1] }, a, b);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[2 * i], pts[2 * i + 1]);
  return out;
}

/** Translate an annotation in place. */
export function translate(a: Annotation, dx: number, dy: number): void {
  switch (a.kind) {
    case 'rect':
    case 'ellipse':
    case 'image':
    case 'move':
    case 'text':
    case 'pin':
      a.x += dx;
      a.y += dy;
      break;
    case 'line':
    case 'arrow':
      a.x1 += dx;
      a.y1 += dy;
      a.x2 += dx;
      a.y2 += dy;
      break;
    case 'pen':
    case 'highlighter':
      for (let i = 0; i < a.pts.length; i += 2) {
        a.pts[i] += dx;
        a.pts[i + 1] += dy;
      }
      break;
    case 'callout':
      a.x += dx;
      a.y += dy;
      a.ax += dx;
      a.ay += dy;
      break;
  }
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
