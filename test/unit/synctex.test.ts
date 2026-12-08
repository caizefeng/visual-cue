import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { forward, graphicsNear, isContentLine, isDocumentSource, loadSourceLines, loadSynctex, parseSynctex, reverse, snapToContent } from '../../src/synctex';

const FIX = path.resolve(__dirname, '..', 'test', 'fixtures');

test('parses inputs, pages and records', async () => {
  const data = await loadSynctex(path.join(FIX, 'latex', 'test.synctex.gz'));
  assert.ok(data.inputs.size > 5);
  assert.deepEqual([...data.pages.keys()].sort(), [1, 2]);
  const main = [...data.inputs.values()].find((f) => f.endsWith('test.tex'));
  assert.ok(main, 'main input present');
  assert.ok(isDocumentSource(main!));
  assert.ok(!isDocumentSource('/x/texmf-dist/tex/latex/base/article.cls'));
});

test('reverse search agrees with the synctex CLI on most points', async () => {
  const data = await loadSynctex(path.join(FIX, 'latex', 'test.synctex.gz'));
  const texLines = (await loadSourceLines(path.join(FIX, 'latex', 'test.tex')))!;
  const lineOk = (file: string, line: number) => path.basename(file) !== 'test.tex' || isContentLine(texLines, line);
  // Lines where pages were shipped out (\newpage, \end{document}): the CLI
  // answers those for empty page areas; we answer the nearest text instead.
  const shipout = new Set<string>();
  for (const [p, recs] of data.pages) if (recs[0]) shipout.add(`${p}:${recs[0].line}`);
  const ref = fs
    .readFileSync(path.join(FIX, 'synctex_reference.txt'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/));
  let agree = 0;
  let near = 0;
  let total = 0;
  const misses: string[] = [];
  for (const [p, x, y, r] of ref) {
    const m = /:(\d+)$/.exec(r);
    if (!m || !r.includes('test.tex')) continue;
    total++;
    const want = Number(m[1]);
    const got = reverse(data, Number(p), Number(x), Number(y), { lineOk });
    const line = got ? snapToContent(texLines, got.line) : undefined;
    if (line === want || shipout.has(`${p}:${want}`)) agree++;
    else if (line !== undefined && Math.abs(line - want) <= 1) near++;
    else misses.push(`p${p} (${x},${y}) want ${want} got ${got ? `${got.line}→${line}` : 'none'}`);
  }
  // Report for debugging when it degrades.
  if (misses.length) console.log(`synctex misses (${misses.length}/${total}):\n  ` + misses.join('\n  '));
  assert.ok(total > 40, `enough reference points (${total})`);
  assert.ok((agree + near) / total >= 0.9, `agreement ${agree}+${near}/${total}`);
});

test('reverse search on words and figures', async () => {
  const data = await loadSynctex(path.join(FIX, 'latex', 'test.synctex.gz'));
  // Inside the figure (page 1, figure spans x≈107–505, y≈72–330).
  const fig = reverse(data, 1, 300, 200);
  assert.equal(fig?.line, 18);
  assert.equal(fig?.approx, undefined);
  // On a word of the Discussion paragraph (page 2, first line: baseline 107.3, x≈300).
  const word = reverse(data, 2, 300, 104);
  assert.equal(word?.line, 31);
  assert.equal(word?.approx, undefined);
  // Far below the text on page 2: nearest text, flagged approximate.
  const below = reverse(data, 2, 300, 600);
  assert.ok(below && below.approx && below.line >= 31 && below.line <= 35);
  // With a distance cap: nothing.
  assert.equal(reverse(data, 2, 300, 600, { maxDistance: 48 }), undefined);
  // Pages that do not exist.
  assert.equal(reverse(data, 9, 100, 100), undefined);
});

test('forward search finds the page of a source line', async () => {
  const data = await loadSynctex(path.join(FIX, 'latex', 'test.synctex.gz'));
  const main = [...data.inputs.values()].find((f) => f.endsWith('test.tex'))!;
  const f18 = forward(data, main, 18);
  assert.equal(f18?.page, 1);
  const f33 = forward(data, main, 33);
  assert.equal(f33?.page, 2);
  // Blank line 22 resolves to the next line with content.
  const f22 = forward(data, main, 22);
  assert.ok(f22 && f22.page === 1);
  // Matching by basename when the absolute path differs (e.g. local copy).
  const byName = forward(data, '/elsewhere/test.tex', 33);
  assert.equal(byName?.page, 2);
});

test('includegraphics near a source line', async () => {
  const tex = path.join(FIX, 'latex', 'test.tex');
  const g = await graphicsNear(tex, 19);
  assert.equal(g?.written, 'figures/mock_fig.png');
  assert.ok(g?.resolved && fs.existsSync(g.resolved));
  assert.equal(await graphicsNear(tex, 7), undefined);
});

test('parser tolerates unknown records and CRLF', () => {
  const text = [
    'SyncTeX Version:1',
    'Input:1:/a/./main.tex',
    'Output:pdf',
    'Magnification:1000',
    'Unit:1',
    'X Offset:0',
    'Y Offset:0',
    'Content:',
    '!100',
    '{1',
    '[1,5:4736286,9472572:30000000,4736286,0',
    '(1,5:4736286,9472572:30000000,655360,163840',
    'x1,5:5000000,9472572',
    'g1,6:9000000,9472572',
    'f1000:1,2',
    ')',
    ']',
    '}1',
    'Postamble:',
  ].join('\r\n');
  const d = parseSynctex(text);
  assert.equal(d.pages.get(1)?.length, 4);
  const hit = reverse(d, 1, 9000000 / 65781.76 + 5, 9472572 / 65781.76 - 2);
  assert.equal(hit?.line, 6);
  assert.equal(path.basename(hit!.file), 'main.tex');
});
