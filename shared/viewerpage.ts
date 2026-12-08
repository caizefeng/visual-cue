// Which page a pdf.js viewer shows, from its zoom and scroll offset (LaTeX Workshop's
// viewer reports only those). Pure: used by the webview, unit-tested directly.
//
// Layout of LaTeX Workshop's pdf.js (10.x): pages stacked vertically from y = 0 (its
// toolbar floats over the pages), always without borders (`removePageBorders`), so
// 10 px apart; a page is pt × scale × 96/72 CSS px tall, rounded down. Zoom presets
// ("auto", "page-width", …) depend on the size of the scroll area, which the caller
// has to estimate.

import type { ViewerHint } from './protocol';

export const PDF_TO_CSS = 96 / 72;
export const PAGE_GAP = 10;
const MAX_AUTO_SCALE = 1.25;

export interface Box {
  width: number;
  height: number;
}

/**
 * The scale pdf.js uses for a zoom value. `area`: the scroll area without scrollbars
 * (CSS px); `page`: the page the preset was fitted to, in pt.
 */
export function viewerScale(value: string, area: Box, page: Box): number | undefined {
  const n = parseFloat(value);
  if (n > 0) return n;
  if (!(page.width > 0 && page.height > 0)) return undefined;
  const widthScale = area.width / (page.width * PDF_TO_CSS);
  const heightScale = area.height / (page.height * PDF_TO_CSS);
  let s: number;
  switch (value) {
    case 'page-actual':
      s = 1;
      break;
    case 'page-width':
      s = widthScale;
      break;
    case 'page-height':
      s = heightScale;
      break;
    case 'page-fit':
      s = Math.min(widthScale, heightScale);
      break;
    case 'auto':
      s = Math.min(MAX_AUTO_SCALE, page.width <= page.height ? widthScale : Math.min(widthScale, heightScale));
      break;
    default:
      return undefined;
  }
  return s > 0 ? s : undefined;
}

export interface ViewerLayout {
  /** CSS px per pt. */
  k: number;
  /** Visible band of the page column, CSS px. */
  top: number;
  bottom: number;
}

/**
 * Scale and visible band of the viewer, or undefined for layouts this doesn't follow
 * (spreads, horizontal/wrapped/page-by-page scrolling, unknown zoom values).
 */
export function viewerLayout(hint: ViewerHint, area: Box, firstPage: Box): ViewerLayout | undefined {
  if ((hint.scrollMode ?? 0) !== 0 || (hint.spreadMode ?? 0) !== 0) return undefined;
  if (!(hint.scrollTop >= 0) || !(area.height > 0)) return undefined;
  const scale = viewerScale(String(hint.scale), area, firstPage);
  if (!scale) return undefined;
  return { k: scale * PDF_TO_CSS, top: hint.scrollTop, bottom: hint.scrollTop + area.height };
}

/** CSS px height of a page of `heightPt` (pdf.js rounds down). */
export function pageHeightPx(layout: ViewerLayout, heightPt: number): number {
  return Math.floor(heightPt * layout.k);
}

/**
 * The page pdf.js reports as current: the largest visible share of its height (whole
 * percent), ties to the lower page. `heightsPt`: page heights in pt from page 1, at
 * least down to the bottom of the visible band.
 */
export function mostVisiblePage(layout: ViewerLayout, heightsPt: number[]): number | undefined {
  let y = 0;
  let best: number | undefined;
  let bestPct = -1;
  for (let i = 0; i < heightsPt.length && y < layout.bottom; i++) {
    const h = pageHeightPx(layout, heightsPt[i]);
    const visible = Math.min(y + h, layout.bottom) - Math.max(y, layout.top);
    if (visible > 0 && h > 0) {
      const pct = Math.floor((visible * 100) / h);
      if (pct > bestPct) {
        bestPct = pct;
        best = i + 1;
      }
    }
    y += h + PAGE_GAP;
  }
  return best;
}

/** Convenience when all page sizes are known. */
export function pageInView(hint: ViewerHint, area: Box, pages: Box[]): number | undefined {
  if (!pages.length) return undefined;
  const layout = viewerLayout(hint, area, pages[0]);
  return layout ? mostVisiblePage(layout, pages.map((p) => p.height)) : undefined;
}
