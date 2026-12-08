// Text measurement and wrapping shared by on-screen rendering, the inline
// editor and export, so that all three lay text out identically.

export const FONT_FAMILY =
  '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, "Noto Sans", "PingFang SC", "Microsoft YaHei", sans-serif';

let ctx: CanvasRenderingContext2D | null = null;
function c2d(): CanvasRenderingContext2D {
  if (!ctx) {
    const c = document.createElement('canvas');
    ctx = c.getContext('2d')!;
  }
  return ctx;
}

export function fontSpec(size: number, weight = 600): string {
  return `${weight} ${size}px ${FONT_FAMILY}`;
}

export function measure(text: string, size: number, weight = 600): number {
  const g = c2d();
  g.font = fontSpec(size, weight);
  return g.measureText(text).width;
}

export interface FontMetrics {
  ascent: number;
  descent: number;
  lineHeight: number;
}

const metricsCache = new Map<string, FontMetrics>();

/** Ascent/descent/line height for a font size (font-wide, not glyph-specific). */
export function fontMetrics(size: number, weight = 600): FontMetrics {
  const key = `${weight}:${size.toFixed(3)}`;
  const hit = metricsCache.get(key);
  if (hit) return hit;
  const g = c2d();
  g.font = fontSpec(size, weight);
  const m = g.measureText('Hg');
  const ascent = m.fontBoundingBoxAscent || size * 0.92;
  const descent = m.fontBoundingBoxDescent || size * 0.24;
  const result = { ascent, descent, lineHeight: Math.max(size * 1.2, ascent + descent) };
  metricsCache.set(key, result);
  return result;
}

/**
 * Wrap text to `maxWidth`. Explicit newlines are kept; words longer than the
 * width (and CJK runs without spaces) are broken between characters.
 */
export function wrapText(text: string, size: number, maxWidth: number, weight = 600): string[] {
  const out: string[] = [];
  const g = c2d();
  g.font = fontSpec(size, weight);
  const w = (s: string) => g.measureText(s).width;
  for (const para of text.split('\n')) {
    if (para.length === 0) {
      out.push('');
      continue;
    }
    // Split into tokens keeping whitespace so spacing is preserved.
    const tokens = para.match(/\S+|\s+/g) ?? [para];
    let line = '';
    for (const tok of tokens) {
      const candidate = line + tok;
      if (w(candidate) <= maxWidth || line.length === 0 && /\s/.test(tok)) {
        line = candidate;
        continue;
      }
      if (/^\s+$/.test(tok)) {
        // Whitespace that overflows: break here, drop the whitespace.
        out.push(line.trimEnd());
        line = '';
        continue;
      }
      if (line.trim().length > 0) {
        out.push(line.trimEnd());
        line = '';
      }
      // Token alone may still be too wide: break by characters.
      if (w(tok) <= maxWidth) {
        line = tok;
      } else {
        let chunk = '';
        for (const ch of Array.from(tok)) {
          if (w(chunk + ch) > maxWidth && chunk.length > 0) {
            out.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        line = chunk;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** Width of the widest line. */
export function maxLineWidth(lines: string[], size: number, weight = 600): number {
  let m = 0;
  for (const l of lines) m = Math.max(m, measure(l, size, weight));
  return m;
}
