import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ViewerHint } from '../../shared/protocol';
import { mostVisiblePage, pageInView, viewerLayout, viewerScale } from '../../shared/viewerpage';

const A4 = { width: 595.276, height: 841.89 };
const LETTER = { width: 612, height: 792 };
const pages = (n: number, size = A4) => Array.from({ length: n }, () => ({ ...size }));
const hint = (scale: string, scrollTop: number, extra: Partial<ViewerHint> = {}): ViewerHint => ({
  scale,
  scrollTop,
  scrollMode: 0,
  spreadMode: 0,
  sidebarOpen: false,
  ...extra,
});

test('viewerScale: numbers are used as is, presets follow pdf.js', () => {
  assert.equal(viewerScale('1.5', { width: 10, height: 10 }, A4), 1.5);
  assert.equal(viewerScale('page-actual', { width: 10, height: 10 }, A4), 1);
  // auto: capped at 1.25 when the column is wide enough
  assert.equal(viewerScale('auto', { width: 1400, height: 900 }, A4), 1.25);
  // auto on a narrow column: page width
  const w = viewerScale('auto', { width: 700, height: 900 }, A4)!;
  assert.ok(Math.abs(w - 700 / (595.276 * 4 / 3)) < 1e-9);
  assert.ok(Math.abs(viewerScale('page-width', { width: 900, height: 500 }, A4)! - 900 / (595.276 * 4 / 3)) < 1e-9);
  assert.ok(Math.abs(viewerScale('page-fit', { width: 1000, height: 700 }, A4)! - 700 / (841.89 * 4 / 3)) < 1e-9);
  // auto on a landscape page fits the height too
  const land = { width: 842, height: 595 };
  assert.ok(Math.abs(viewerScale('auto', { width: 1000, height: 500 }, land)! - 500 / (595 * 4 / 3)) < 1e-9);
  assert.equal(viewerScale('bogus', { width: 1000, height: 500 }, A4), undefined);
  assert.equal(viewerScale('0', { width: 1000, height: 500 }, A4), undefined);
});

test('pageInView: the most visible page at "auto" zoom', () => {
  const area = { width: 1200, height: 900 };
  // 1.25 × 4/3 px per pt: an A4 page is 1403 px tall, pages 1413 px apart
  const stride = Math.floor(841.89 * 1.25 * 4 / 3) + 10;
  assert.equal(stride, 1413);
  assert.equal(pageInView(hint('auto', 0), area, pages(30)), 1);
  assert.equal(pageInView(hint('auto', 11 * stride + 100), area, pages(30)), 12);
  // 300 px of page 12 and 590 px of page 13 visible: page 13
  assert.equal(pageInView(hint('auto', 12 * stride - 10 - 300), area, pages(30)), 13);
  // 600 px of page 12, 290 px of page 13: page 12
  assert.equal(pageInView(hint('auto', 12 * stride - 10 - 600), area, pages(30)), 12);
  // scrolled to the end
  assert.equal(pageInView(hint('auto', 30 * stride - 10 - 900), area, pages(30)), 30);
});

test('pageInView: numeric zoom ignores the area; page-fit uses it', () => {
  // 2.0 × 4/3: a letter page is 2112 px tall
  assert.equal(pageInView(hint('2', 2122 * 4 + 50), { width: 300, height: 600 }, pages(10, LETTER)), 5);
  // page-fit in a 1000×700 area: pages are 700 px tall (floor), 710 px apart
  assert.equal(pageInView(hint('page-fit', 5 * 710), { width: 1000, height: 700 }, pages(10)), 6);
});

test('pageInView: zoomed out with several whole pages in view picks the first whole one', () => {
  // 0.25 × 4/3: A4 = 280 px; 900 px band starting halfway down page 1
  assert.equal(pageInView(hint('0.25', 140), { width: 800, height: 900 }, pages(10)), 2);
  assert.equal(pageInView(hint('0.25', 0), { width: 800, height: 900 }, pages(10)), 1);
});

test('pageInView: mixed page sizes', () => {
  const doc = [A4, { width: 842, height: 595 }, A4, A4];
  // scale 1: A4 = 1122 px, landscape = 793 px
  const p3top = 1122 + 10 + 793 + 10;
  assert.equal(pageInView(hint('1', p3top + 20), { width: 1000, height: 800 }, doc), 3);
  assert.equal(pageInView(hint('1', 1122 + 10 + 100), { width: 1000, height: 800 }, doc), 2);
});

test('viewerLayout: layouts it cannot follow', () => {
  const area = { width: 1000, height: 800 };
  assert.equal(viewerLayout(hint('auto', 0, { scrollMode: 1 }), area, A4), undefined);
  assert.equal(viewerLayout(hint('auto', 0, { scrollMode: 2 }), area, A4), undefined);
  assert.equal(viewerLayout(hint('auto', 0, { scrollMode: 3 }), area, A4), undefined);
  assert.equal(viewerLayout(hint('auto', 0, { spreadMode: 1 }), area, A4), undefined);
  assert.equal(viewerLayout(hint('auto', -5), area, A4), undefined);
  assert.equal(viewerLayout(hint('auto', 0), { width: 1000, height: 0 }, A4), undefined);
  assert.equal(pageInView(hint('auto', 0), area, []), undefined);
  // heights needed only down to the bottom of the band
  const layout = viewerLayout(hint('1', 0), area, A4)!;
  assert.equal(mostVisiblePage(layout, [841.89]), 1);
});
