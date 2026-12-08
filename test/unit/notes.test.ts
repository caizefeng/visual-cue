import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ExportPayload, ExportSurface, NoteItem } from '../../shared/protocol';
import { buildNotes, describeGeometry, renderTemplate, summarizeRefs } from '../../src/notes';

function surface(items: NoteItem[], extra: Partial<ExportSurface> = {}): ExportSurface {
  return {
    key: 'main',
    png: new Uint8Array(),
    pixelWidth: 2000,
    pixelHeight: 1400,
    docWidth: 4000,
    docHeight: 2600,
    unit: 'px',
    region: { x: 0, y: 0, w: 4000, h: 2600 },
    cropped: false,
    scale: 0.5,
    legendPlacement: 'bottom',
    items,
    crops: [],
    ...extra,
  };
}

test('describes geometry in percent and source pixels', () => {
  const s = surface([]);
  const box = describeGeometry({ kind: 'rect', color: '#E53935', box: { x: 400, y: 260, w: 1600, h: 1040 } }, s);
  assert.match(box, /\*\*Box\*\* \(10%, 10%\)–\(50%, 50%\) \[px x 400–2000, y 260–1300\]/);
  const hline = describeGeometry({ kind: 'line', color: '#1E88E5', dashed: true, from: { x: 400, y: 1300 }, to: { x: 3600, y: 1310 } }, s);
  assert.match(hline, /Horizontal guide line\*\* at y = 50%/);
  const vline = describeGeometry({ kind: 'line', color: '#1E88E5', from: { x: 2000, y: 100 }, to: { x: 2005, y: 2500 } }, s);
  assert.match(vline, /Vertical line\*\* at x = 50%/);
  const dbl = describeGeometry({ kind: 'arrow', heads: 'both', color: '#E53935', from: { x: 1000, y: 500 }, to: { x: 1400, y: 520 } }, s);
  assert.match(dbl, /Double arrow\*\* .* horizontal span 10% of the width \(400 px\)/);
});

test('move marks state direction and amount', () => {
  const s = surface([]);
  const mv = describeGeometry({ kind: 'move', color: '#E53935', box: { x: 2000, y: 1300, w: 800, h: 600 }, delta: { x: 120, y: -26 } }, s);
  assert.match(mv, /by 3% right and 1% up \(120 px right, 26 px up\)/);
  const none = describeGeometry({ kind: 'move', color: '#E53935', box: { x: 2000, y: 1300, w: 800, h: 600 }, delta: { x: 0, y: 0 } }, s);
  assert.match(none, /target not set/);
});

test('builds notes with numbered notes, written text and other marks', () => {
  const items: NoteItem[] = [
    { kind: 'arrow', color: '#E53935', from: { x: 100, y: 100 }, to: { x: 900, y: 900 } },
    { kind: 'rect', num: 1, color: '#E53935', note: 'make panel (b) larger', box: { x: 2000, y: 0, w: 2000, h: 1300 }, crop: 0 },
    { kind: 'callout', color: '#1E88E5', text: 'legend outside', at: { x: 3800, y: 200 }, box: { x: 3000, y: 300, w: 600, h: 100 } },
    { kind: 'pin', num: 2, color: '#43A047', note: 'typo', at: { x: 50, y: 2500 } },
  ];
  const payload: ExportPayload = { kind: 'image', instruction: 'Fix Fig. 5', label: 'round3', surfaces: [surface(items)] };
  const md = buildNotes(payload, {
    title: 'fig5.png',
    sourcePath: 'figures/fig5.png',
    createdAt: new Date(2026, 11, 7, 15, 30),
    files: [{ png: '.visual-link/fig5_x.png', crops: ['.visual-link/fig5_x_d1.png'] }],
    sources: new Map(),
  });
  assert.match(md, /^# Visual Link annotations — fig5\.png \(round3\)/);
  assert.match(md, /## Request\n\nFix Fig\. 5/);
  assert.match(md, /## Numbered notes\n\n1\. \*\*Box\*\*.*— “make panel \(b\) larger”\n {3}- Full-resolution detail: `\.visual-link\/fig5_x_d1\.png`/);
  assert.match(md, /2\. \*\*Pin\*\* at \(1\.3%, 96%\)/);
  assert.match(md, /## Text written on the image\n\n- \*\*Comment box\*\* pointing at \(95%, 7\.7%\).*“legend outside”/);
  assert.match(md, /## Other marks \(no note\)\n\n- \*\*Arrow\*\* from/);
  assert.match(md, /2026-12-07 15:30/);
  assert.ok(md.indexOf('1. **Box**') < md.indexOf('2. **Pin**'));
});

test('PDF notes include page sections, text under marks and LaTeX sources', () => {
  const s3 = surface(
    [{ kind: 'highlighter', num: 1, color: '#FDD835', note: 'rephrase', box: { x: 72, y: 300, w: 200, h: 12 }, from: { x: 72, y: 306 }, to: { x: 272, y: 306 }, textUnder: 'We further find that' }],
    { key: 'p3', page: 3, unit: 'pt', docWidth: 612, docHeight: 792, region: { x: 0, y: 0, w: 612, h: 792 }, legendPlacement: 'right' },
  );
  const payload: ExportPayload = { kind: 'pdf', instruction: '', label: '', pageCount: 12, surfaces: [s3] };
  const md = buildNotes(payload, {
    title: 'main.pdf',
    sourcePath: 'paper/main.pdf',
    createdAt: new Date(2026, 11, 7, 9, 5),
    files: [{ png: '.visual-link/main_p3.png', crops: [] }],
    sources: new Map([['0:0', { ref: 'sections/results.tex:120–121', graphics: undefined }]]),
  });
  assert.match(md, /PDF, 12 pages; annotated page 3/);
  assert.match(md, /## Page 3/);
  assert.match(md, /### Numbered notes/);
  assert.match(md, /Text under the mark: “We further find that”/);
  assert.match(md, /LaTeX source: `sections\/results\.tex:120–121`/);
  assert.doesNotMatch(md, /\[px /, 'no pixel coordinates for PDF points');
});

test('summarizeRefs and renderTemplate', () => {
  assert.equal(summarizeRefs([]), undefined);
  assert.equal(
    summarizeRefs([
      { file: 'a.tex', line: 12 },
      { file: 'a.tex', line: 10 },
      { file: 'b.tex', line: 3 },
    ]),
    'a.tex:10–12, b.tex:3',
  );
  assert.equal(renderTemplate('${pngs} (notes: ${md}) ${nope}', { pngs: '@a.png', md: '@a.md' }), '@a.png (notes: @a.md) ${nope}');
});
