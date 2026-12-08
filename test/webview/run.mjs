// Browser harness for the annotator webview: serves media/ + fixtures, fakes
// the VS Code webview API, drives the UI with real mouse/keyboard input and
// simulates the extension host's export handling (files + notes).
//
//   node test/webview/run.mjs [image|pdf|single|blank|restore|paste|layout|all] [--headed]
//
// Output: test-results/webview/<scenario>/ (screenshots, exported PNGs, notes).

import { build } from 'esbuild';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'test-results', 'webview');
const FIX = path.join(ROOT, 'test', 'fixtures');
const args = process.argv.slice(2);
const which = args.find((a) => !a.startsWith('--')) ?? 'all';
const headed = args.includes('--headed');

// ------------------------------------------------------------ host-side modules

async function loadHostModules() {
  const outfile = path.join(OUT, '.host.cjs');
  fs.mkdirSync(OUT, { recursive: true });
  await build({
    stdin: {
      contents: "export * from './src/notes'; export * from './src/synctex';",
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'error',
  });
  return createRequire(import.meta.url)(outfile);
}

// ------------------------------------------------------------ static server

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};

const THEME = `
  --vscode-font-family: "Segoe UI", system-ui, sans-serif;
  --vscode-editor-font-family: Consolas, monospace;
  --vscode-foreground: #cccccc;
  --vscode-descriptionForeground: #9d9d9d;
  --vscode-editor-background: #1f1f1f;
  --vscode-sideBar-background: #181818;
  --vscode-editorGroupHeader-tabsBackground: #181818;
  --vscode-panel-border: #2b2b2b;
  --vscode-focusBorder: #0078d4;
  --vscode-button-background: #0078d4;
  --vscode-button-foreground: #ffffff;
  --vscode-button-hoverBackground: #026ec1;
  --vscode-input-background: #313131;
  --vscode-input-foreground: #cccccc;
  --vscode-input-border: #3c3c3c;
  --vscode-inputOption-activeBackground: rgba(36, 137, 219, 0.51);
  --vscode-inputOption-activeBorder: #2488db;
  --vscode-toolbar-hoverBackground: rgba(90, 93, 94, 0.31);
  --vscode-editorWidget-background: #202020;
  --vscode-editorWidget-foreground: #cccccc;
  --vscode-editorWidget-border: #454545;
  --vscode-notifications-background: #1f1f1f;
  --vscode-notifications-foreground: #cccccc;
`;

const HARNESS = `<!DOCTYPE html>
<html lang="en" style='${THEME.replace(/\n/g, ' ')}'>
<head>
<meta charset="UTF-8">
<link rel="stylesheet" href="/media/webview.css">
<script>
  window.__posted = [];
  window.__state = undefined;
  window.acquireVsCodeApi = () => ({
    postMessage: (m) => window.__posted.push(m),
    setState: (s) => { window.__state = s; },
    getState: () => window.__state,
  });
</script>
<script type="module" src="/media/webview.js"></script>
</head>
<body class="vscode-dark"></body>
</html>`;

function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/harness.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(HARNESS);
      return;
    }
    const file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ------------------------------------------------------------ browser helpers

function findBrowser() {
  const cands = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  return cands.find((c) => fs.existsSync(c));
}

class Harness {
  constructor(page, dir) {
    this.page = page;
    this.dir = dir;
    this.shot = 0;
    this.errors = [];
    page.on('console', (m) => {
      if ((m.type() === 'error' || m.type() === 'warning') && !/Failed to load resource/.test(m.text())) this.errors.push(`[console.${m.type()}] ${m.text()}`);
    });
    page.on('pageerror', (e) => this.errors.push(`[pageerror] ${e.message}`));
    page.on('response', (r) => {
      if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) this.errors.push(`[http ${r.status()}] ${r.url()}`);
    });
  }

  async open(port) {
    await this.page.goto(`http://127.0.0.1:${port}/harness.html`);
    await this.page.waitForFunction(() => window.__posted.some((m) => m.type === 'ready'));
  }

  /** Send the host's init message; `file` is a path under the project root. */
  async init(opts) {
    await this.page.evaluate(async (o) => {
      const base = location.origin + '/media/pdfjs/';
      const init = {
        type: 'init',
        sessionKey: 'test',
        kind: o.kind,
        title: o.title,
        settings: { maxExportSize: 2000, legend: true, includeCleanCopy: !!o.clean, detailCrops: o.detailCrops ?? 'auto' },
        assets: {
          workerUrl: base + 'pdf.worker.min.mjs',
          cMapUrl: base + 'cmaps/',
          standardFontDataUrl: base + 'standard_fonts/',
          wasmUrl: base + 'wasm/',
          iccUrl: base + 'iccs/',
        },
        restore: o.restore,
      };
      if (o.file) {
        init.bytes = new Uint8Array(await (await fetch('/' + o.file)).arrayBuffer());
        init.mime = o.mime;
        init.source = { name: o.title, path: '/remote/project/' + o.file };
        init.page = o.page;
        init.viewer = o.viewer;
      } else {
        init.canvasSize = o.canvasSize ?? { width: 1600, height: 1000 };
        init.expectPaste = !!o.expectPaste;
      }
      window.dispatchEvent(new MessageEvent('message', { data: init }));
    }, opts);
    await this.page.waitForFunction(() => document.querySelector('.loading')?.hidden === true, null, { timeout: 30000 });
    await this.page.waitForTimeout(400);
  }

  async screenshot(name) {
    const f = path.join(this.dir, `${String(++this.shot).padStart(2, '0')}_${name}.png`);
    await this.page.screenshot({ path: f });
    return f;
  }

  /** Screen position of a document point. */
  async screen(x, y) {
    return this.page.evaluate(
      ([x, y]) => {
        const ed = window.__visualLink.editor;
        const r = document.querySelector('.viewport').getBoundingClientRect();
        return { x: r.left + ed.tx + x * ed.z, y: r.top + ed.ty + y * ed.z };
      },
      [x, y],
    );
  }

  async key(k) {
    await this.page.keyboard.press(k);
    await this.page.waitForTimeout(60);
  }

  async drag(x1, y1, x2, y2, opts = {}) {
    const a = await this.screen(x1, y1);
    const b = await this.screen(x2, y2);
    await this.page.mouse.move(a.x, a.y);
    await this.page.mouse.down();
    const steps = opts.steps ?? 12;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const wob = opts.wobble ? Math.sin(t * Math.PI * 3) * opts.wobble : 0;
      await this.page.mouse.move(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + wob);
    }
    await this.page.mouse.up();
    await this.page.waitForTimeout(80);
  }

  async stroke(points) {
    const pts = [];
    for (const [x, y] of points) pts.push(await this.screen(x, y));
    await this.page.mouse.move(pts[0].x, pts[0].y);
    await this.page.mouse.down();
    for (let i = 1; i < pts.length; i++) await this.page.mouse.move(pts[i].x, pts[i].y, { steps: 4 });
    await this.page.mouse.up();
    await this.page.waitForTimeout(80);
  }

  async click(x, y) {
    const a = await this.screen(x, y);
    await this.page.mouse.click(a.x, a.y);
    await this.page.waitForTimeout(80);
  }

  async hover(x, y) {
    const a = await this.screen(x, y);
    await this.page.mouse.move(a.x, a.y, { steps: 8 });
    await this.page.waitForTimeout(60);
  }

  async type(text) {
    await this.page.keyboard.type(text, { delay: 5 });
    await this.page.waitForTimeout(60);
  }

  async state() {
    return this.page.evaluate(() => {
      const app = window.__visualLink;
      const out = {};
      for (const [k, s] of app.doc.surfaces) out[k] = { n: s.annotations.length, kinds: s.annotations.map((a) => a.kind), crop: s.crop };
      return { surfaces: out, numbers: [...app.numbers().entries()], instruction: app.doc.instruction };
    });
  }

  /** Click Export and return the payload (PNG bytes as base64). */
  async exportPayload() {
    const before = await this.page.evaluate(() => window.__posted.length);
    await this.page.click('header.toolbar button.export');
    await this.page.waitForFunction((n) => window.__posted.slice(n).some((m) => m.type === 'export'), before, { timeout: 60000 });
    return this.page.evaluate((n) => {
      const msg = window.__posted.slice(n).find((m) => m.type === 'export');
      const b64 = (x) => {
        const u8 = x instanceof ArrayBuffer ? new Uint8Array(x) : x;
        let s = '';
        for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(s);
      };
      const p = msg.payload;
      return {
        ...p,
        surfaces: p.surfaces.map((s) => ({
          ...s,
          png: b64(s.png),
          clean: s.clean ? b64(s.clean) : undefined,
          crops: s.crops.map((c) => ({ ...c, png: b64(c.png) })),
        })),
      };
    }, before);
  }

  async sendExportResult(files) {
    await this.page.evaluate((files) => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'exportResult', ok: true, message: `Saved ${files.length} files. Inserted into terminal “claude”.`, files },
        }),
      );
    }, files);
    await this.page.waitForTimeout(200);
  }

  async lastSession() {
    return this.page.evaluate(() => [...window.__posted].reverse().find((m) => m.type === 'saveSession')?.session);
  }
}

// ------------------------------------------------------------ simulated host

function writeExport(host, dir, payload, opts) {
  const stamp = '20261207-153000';
  const base = `${opts.stem}_${stamp}`;
  const files = [];
  payload.surfaces.forEach((s) => {
    const sb = s.page && payload.kind === 'pdf' ? `${base}_p${s.page}` : base;
    const png = `${sb}.png`;
    fs.writeFileSync(path.join(dir, png), Buffer.from(s.png, 'base64'));
    const entry = { png: `.visual-link/${png}`, crops: [] };
    if (s.clean) {
      fs.writeFileSync(path.join(dir, `${sb}_clean.png`), Buffer.from(s.clean, 'base64'));
      entry.clean = `.visual-link/${sb}_clean.png`;
    }
    s.crops.forEach((c, i) => {
      fs.writeFileSync(path.join(dir, `${sb}_d${i + 1}.png`), Buffer.from(c.png, 'base64'));
      entry.crops.push(`.visual-link/${sb}_d${i + 1}.png`);
    });
    files.push(entry);
  });
  const md = host.buildNotes(payload, {
    title: opts.title,
    sourcePath: opts.sourcePath,
    createdAt: new Date(2026, 11, 7, 15, 30),
    files,
    sources: opts.sources ?? new Map(),
    pastedBase: opts.pastedBase,
  });
  fs.writeFileSync(path.join(dir, `${base}.md`), md);
  const slim = { ...payload, surfaces: payload.surfaces.map((s) => ({ ...s, png: `<${s.png.length} b64>`, clean: undefined, crops: s.crops.map((c) => ({ ...c, png: '<b64>' })) })) };
  fs.writeFileSync(path.join(dir, `${base}.payload.json`), JSON.stringify(slim, null, 1));
  return { md, files };
}

/** What panel.lookupSources does, with the cluster paths mapped onto the local fixture copy. */
async function pdfSources(host, payload) {
  const data = await host.loadSynctex(path.join(FIX, 'latex', 'test.synctex.gz'));
  const local = (f) => (path.basename(f) === 'test.tex' ? path.join(FIX, 'latex', 'test.tex') : f);
  const texLines = await host.loadSourceLines(path.join(FIX, 'latex', 'test.tex'));
  const lineOk = (f, l) => path.basename(f) !== 'test.tex' || host.isContentLine(texLines, l);
  const out = new Map();
  payload.surfaces.forEach((s, si) => {
    s.items.forEach((it, ii) => {
      if (!it.probes?.length || !s.page) return;
      const locs = [];
      for (const p of it.probes) {
        const loc = host.reverse(data, s.page, p.x, p.y, { lineOk });
        if (!loc) continue;
        if (path.basename(loc.file) === 'test.tex') loc.line = host.snapToContent(texLines, loc.line);
        locs.push(loc);
      }
      if (!locs.length) return;
      out.set(`${si}:${ii}`, {
        ref: host.summarizeRefs(locs.map((l) => ({ file: path.basename(l.file), line: l.line }))),
        approx: locs.every((l) => l.approx),
        _first: { file: local(locs[0].file), line: locs[0].line },
        _kind: it.kind,
        _textUnder: it.textUnder,
      });
    });
  });
  for (const v of out.values()) {
    if (!v._textUnder || ['rect', 'move', 'ellipse', 'pen'].includes(v._kind)) {
      const g = await host.graphicsNear(v._first.file, v._first.line);
      if (g) v.graphics = g.written;
    }
    delete v._first;
    delete v._kind;
    delete v._textUnder;
  }
  return out;
}

// ------------------------------------------------------------ scenarios

const scenarios = {
  async image(h, host) {
    await h.init({ kind: 'image', title: 'mock_fig.png', file: 'test/fixtures/latex/figures/mock_fig.png', mime: 'image/png' });
    await h.screenshot('loaded');
    // Box around panel (b) + a note.
    await h.key('r');
    await h.drag(1120, 40, 2160, 690);
    await h.key('Enter');
    await h.type('Make panel (b) 20% larger and add axis labels');
    await h.key('Control+Enter');
    // Arrow.
    await h.key('a');
    await h.drag(700, 1000, 420, 1180);
    // Text label.
    await h.key('t');
    await h.click(200, 980);
    await h.type('use log scale');
    await h.key('Control+Enter');
    // Comment box with pointer.
    await h.key('c');
    await h.drag(1700, 150, 1650, 420);
    await h.type('Legend outside the axes,\nupper right');
    await h.key('Escape');
    // Move: box panel (c) then click the target.
    await h.key('m');
    await h.drag(60, 720, 1060, 1400);
    await h.hover(700, 1080);
    await h.click(640, 1080);
    // Dashed horizontal guide.
    await h.key('l');
    await h.page.click('header.toolbar button.dash');
    await h.drag(60, 705, 2180, 705);
    await h.page.click('header.toolbar button.dash');
    // Double arrow (spacing).
    await h.key('d');
    await h.drag(1060, 1000, 1180, 1000);
    // Pin with note (blue).
    await h.key('5');
    await h.key('n');
    await h.click(2050, 1150);
    await h.type('colorbar label missing');
    await h.key('Escape');
    // Freehand loop and highlight (green / yellow).
    await h.key('4');
    await h.key('p');
    await h.stroke([[1500, 900], [1700, 860], [1850, 950], [1800, 1120], [1580, 1150], [1470, 1030], [1505, 905]]);
    await h.key('h');
    await h.stroke([[300, 690], [820, 690]]);
    // Request text.
    await h.page.fill('textarea.instruction', 'Fig. 1 clean-up for the revision.');
    await h.page.click('.viewport');
    await h.screenshot('annotated');

    // Undo / redo round trip.
    const n0 = (await h.state()).surfaces.main.n;
    await h.key('Control+z');
    const n1 = (await h.state()).surfaces.main.n;
    await h.key('Control+Shift+z');
    const n2 = (await h.state()).surfaces.main.n;
    console.log(`  undo/redo: ${n0} -> ${n1} -> ${n2}`);
    if (!(n1 === n0 - 1 && n2 === n0)) throw new Error('undo/redo mismatch');

    // Select the box and open its note from the list.
    await h.key('v');
    await h.click(1640, 45);
    await h.screenshot('selected');

    const payload = await h.exportPayload();
    const { md, files } = writeExport(host, h.dir, payload, { stem: 'mock_fig', title: 'mock_fig.png', sourcePath: 'figures/mock_fig.png' });
    await h.sendExportResult([...files.map((f) => f.png), '.visual-link/mock_fig_20261207-153000.md']);
    await h.screenshot('exported');
    console.log(md);
    return { session: await h.lastSession() };
  },

  async pdf(h, host) {
    // No page given (Explorer): all pages, with thumbnails.
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf' });
    await h.page.waitForTimeout(800);
    await h.screenshot('page1');
    const thumbs = await h.page.evaluate(() => ({ hidden: document.querySelector('.thumbs').hidden, n: document.querySelectorAll('.thumb').length }));
    if (thumbs.hidden || thumbs.n !== 2) throw new Error(`expected 2 thumbnails, got ${JSON.stringify(thumbs)}`);
    // Box around the figure with a note.
    await h.key('r');
    await h.drag(104, 66, 508, 336);
    await h.key('Enter');
    await h.type('Swap panels (c) and (d)');
    await h.key('Control+Enter');
    // Highlight a phrase in the Results paragraph (page 1).
    await h.key('h');
    const words = await h.page.evaluate(async () => {
      const app = window.__visualLink;
      const ws = await app.pdf.words(1);
      return ws.filter((w) => /screening|results\.|summarises/.test(w.text)).map((w) => ({ t: w.text, x: w.x0, y: w.y0, w: w.x1 - w.x0, h: w.y1 - w.y0 }));
    });
    console.log('  words:', JSON.stringify(words));
    const w0 = words.find((w) => w.t.startsWith('summarises'));
    const w1 = words.find((w) => w.t.startsWith('results'));
    if (w0 && w1) await h.stroke([[w0.x + 1, w0.y + w0.h / 2], [w1.x + w1.w - 1, w1.y + w1.h / 2]]);
    await h.screenshot('page1_marked');
    // Page 2: strike-through style line + a pin.
    await h.key('PageDown');
    await h.page.waitForTimeout(900);
    const w2 = await h.page.evaluate(async () => {
      const ws = await window.__visualLink.pdf.words(2);
      return ws.slice(0, 6).map((w) => ({ t: w.text, x: w.x0, y: w.y0, w: w.x1 - w.x0, h: w.y1 - w.y0 }));
    });
    console.log('  page2 words:', JSON.stringify(w2));
    await h.key('o');
    const the2 = w2[3];
    await h.drag(w2[2].x - 3, w2[2].y - 3, the2.x + the2.w + 3, the2.y + the2.h + 3);
    await h.key('Enter');
    await h.type('duplicated "the"');
    await h.key('Control+Enter');
    await h.key('n');
    await h.click(300, 300);
    await h.type('Add a paragraph on limitations here');
    await h.key('Escape');
    await h.screenshot('page2_marked');
    const payload = await h.exportPayload();
    if (payload.surfaces.map((s) => s.page).join(',') !== '1,2') throw new Error(`expected pages 1,2 exported, got ${payload.surfaces.map((s) => s.page)}`);
    const sources = await pdfSources(host, payload);
    const { md } = writeExport(host, h.dir, payload, { stem: 'test', title: 'test.pdf', sourcePath: 'test.pdf', sources });
    console.log(md);
    await h.screenshot('after_export');
  },

  /** Opened from LaTeX Workshop's viewer: only the page in view; default sizes. */
  async single(h) {
    const check = (ok, what) => {
      if (!ok) throw new Error(what);
      console.log(`  ok: ${what}`);
    };
    // test.pdf is US letter (612×792 pt). At zoom 1.25 ("auto" in a wide panel) a page is
    // floor(792 × 1.25 × 4/3) = 1320 px tall, so 1330 px from one page top to the next.
    const hint = (scale, scrollTop) => ({ scale, scrollTop, scrollMode: 0, spreadMode: 0, sidebarOpen: false });
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf', viewer: hint('auto', 1330 + 120) });
    await h.page.waitForTimeout(600);
    const ui = () =>
      h.page.evaluate(() => ({
        page: document.querySelector('.page-input').value,
        thumbsHidden: document.querySelector('.thumbs').hidden,
        pagerHidden: document.querySelector('.pager').hidden,
        status: document.querySelector('span.src')?.textContent ?? '',
        titles: window.__posted.filter((m) => m.type === 'page').map((m) => `${m.page}${m.single ? 's' : ''}`),
      }));
    let u = await ui();
    console.log('  ui:', JSON.stringify(u));
    check(u.page === '2' && u.thumbsHidden && !u.pagerHidden, 'viewer at "auto", 120 px into page 2 → page 2 only, no thumbnails');
    check(u.titles.at(-1) === '2s', 'host told: page 2, single-page (tab title)');
    await h.screenshot('page2_only');

    // Default sizes: thin lines, medium highlighter and text.
    const unit = await h.page.evaluate(() => {
      const s = window.__visualLink.doc.current();
      return Math.max(0.6, Math.max(s.width, s.height) / 1200);
    });
    await h.key('r');
    await h.drag(80, 80, 300, 200);
    await h.key('Enter');
    await h.type('page 2 box');
    await h.key('Control+Enter');
    await h.key('h');
    await h.stroke([[80, 400], [300, 400]]);
    await h.key('t');
    await h.click(80, 500);
    await h.type('label');
    await h.key('Control+Enter');
    const widths = await h.page.evaluate(() =>
      window.__visualLink.doc.current().annotations.map((a) => ({ kind: a.kind, width: a.width, fontSize: a.fontSize })),
    );
    console.log('  marks:', JSON.stringify(widths), 'unit', unit.toFixed(3));
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    check(near(widths[0].width, 2 * unit), 'box line width = S (2 × unit)');
    check(near(widths[1].width, 14 * unit), 'highlighter = M (14 × unit)');
    check(near(widths[2].fontSize, 20 * unit), 'text = M (20 × unit)');
    const sizeButtons = async () =>
      h.page.evaluate(() => {
        const b = document.querySelector('header.toolbar button.size.active');
        return `${b?.textContent} ${b?.title.split(' ').slice(0, 2).join(' ')}`;
      });
    await h.key('r');
    const sRect = await sizeButtons();
    await h.key('t');
    const sText = await sizeButtons();
    await h.key('h');
    const sHl = await sizeButtons();
    console.log(`  size buttons: box "${sRect}", text "${sText}", highlighter "${sHl}"`);
    check(sRect.startsWith('S Line') && sText.startsWith('M Text') && sHl.startsWith('M Highlighter'), 'size buttons follow the tool');
    await h.key('r');
    await h.key(']');
    await h.drag(400, 80, 520, 200);
    const w2 = await h.page.evaluate(() => window.__visualLink.doc.current().annotations.at(-1).width);
    check(near(w2, 4 * unit), '] makes the next box M');
    await h.key('t');
    check((await sizeButtons()).startsWith('M Text'), 'text size unchanged by ] on the box tool');
    await h.key('Control+z');

    // Export: only page 2, numbered from 1.
    let payload = await h.exportPayload();
    check(payload.surfaces.length === 1 && payload.surfaces[0].page === 2, 'export = page 2 only');
    check(payload.surfaces[0].items.find((i) => i.kind === 'rect')?.num === 1, 'page 2 box is #1');
    await h.sendExportResult(['.visual-link/test_p2.png', '.visual-link/test.md']);

    // Switch page with the page box: page 1, its own numbering, page 2 kept but not exported.
    await h.page.click('.viewport');
    await h.key('PageUp');
    await h.page.waitForTimeout(700);
    await h.key('r');
    await h.drag(100, 300, 400, 420);
    await h.key('Enter');
    await h.type('page 1 box');
    await h.key('Control+Enter');
    const list = await h.page.evaluate(() => ({
      marks: document.querySelectorAll('.marks li.mark').length,
      other: document.querySelector('.marks li.pending')?.textContent ?? '',
    }));
    console.log('  list:', JSON.stringify(list));
    check(list.marks === 1 && /Page 2 also has marks/.test(list.other), 'list shows page 1 only, mentions page 2');
    payload = await h.exportPayload();
    check(payload.surfaces.length === 1 && payload.surfaces[0].page === 1, 'export = page 1 only');
    check(payload.surfaces[0].items.find((i) => i.kind === 'rect')?.num === 1, 'page 1 box is #1');
    await h.sendExportResult(['.visual-link/test_p1.png', '.visual-link/test.md']);
    await h.screenshot('page1_only');

    // The ✎ button again, viewer now at the top (numeric zoom): page 1.
    await h.page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'goto', viewer: { scale: '0.8', scrollTop: 0, scrollMode: 0, spreadMode: 0, sidebarOpen: false } } })));
    await h.page.waitForTimeout(500);
    // …and further down: 0.8 × 4/3 → 844 px pages, 854 px apart; 600 px into page 2.
    await h.page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'goto', viewer: { scale: '0.8', scrollTop: 854 + 600, scrollMode: 0, spreadMode: 0, sidebarOpen: false } } })));
    await h.page.waitForTimeout(700);
    u = await ui();
    check(u.page === '2', `goto from the viewer (zoom 0.8, 600 px into page 2) → page 2`);
    const n = await h.page.evaluate(() => window.__visualLink.doc.current().annotations.length);
    check(n === 3, 'page 2 marks are back (box, highlight, text)');
    // Horizontal scrolling is not followed: no page known, nothing changes.
    await h.page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'goto', viewer: { scale: 'auto', scrollTop: 0, scrollMode: 1, spreadMode: 0, sidebarOpen: false } } })));
    await h.page.waitForTimeout(300);
    check((await ui()).page === '2', 'horizontal scroll mode: stays');
  },

  async blank(h, host) {
    await h.init({ kind: 'blank', title: 'Sketch', canvasSize: { width: 1600, height: 1000 } });
    await h.screenshot('blank');
    await h.key('7');
    await h.key('r');
    await h.drag(80, 80, 760, 560);
    await h.drag(840, 80, 1520, 560);
    await h.page.click('header.toolbar button.dash');
    await h.drag(80, 640, 1520, 920);
    await h.page.click('header.toolbar button.dash');
    await h.key('t');
    await h.click(300, 300);
    await h.type('(a) workflow schematic');
    await h.key('Control+Enter');
    await h.click(1060, 300);
    await h.type('(b) energy vs strain');
    await h.key('Control+Enter');
    await h.click(560, 780);
    await h.type('(c) table of interfaces, full width');
    await h.key('Control+Enter');
    await h.key('1');
    await h.key('a');
    await h.drag(760, 320, 840, 320);
    // Place an image as the host would after "pickImage".
    await h.page.evaluate(async () => {
      const bytes = new Uint8Array(await (await fetch('/test/fixtures/latex/figures/mock_fig.png')).arrayBuffer());
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'insertImage', bytes, mime: 'image/png', name: 'mock_fig.png' } }));
    });
    await h.page.waitForTimeout(600);
    await h.screenshot('sketched');
    const payload = await h.exportPayload();
    const { md } = writeExport(host, h.dir, payload, { stem: 'sketch', title: 'Sketch' });
    console.log(md);
  },

  async paste(h, host) {
    await h.init({ kind: 'blank', title: 'Screenshot', expectPaste: true });
    await h.screenshot('paste_hint');
    await h.page.evaluate(async () => {
      const blob = await (await fetch('/test/fixtures/latex/figures/mock_fig.png')).blob();
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await h.page.waitForTimeout(800);
    await h.key('r');
    await h.drag(1100, 40, 2160, 690);
    await h.screenshot('pasted');
    const payload = await h.exportPayload();
    const { md } = writeExport(host, h.dir, payload, { stem: 'screenshot', title: 'Screenshot', pastedBase: true });
    console.log(md);
  },

  async layout(h) {
    await h.init({ kind: 'pdf', title: 'test.pdf', file: 'test/fixtures/latex/test.pdf', page: 1 });
    for (const [w, hh] of [
      [1500, 900],
      [1250, 850],
      [1050, 800],
      [860, 760],
    ]) {
      await h.page.setViewportSize({ width: w, height: hh });
      await h.page.waitForTimeout(500);
      const rows = await h.page.evaluate(() => {
        const tb = document.querySelector('header.toolbar');
        const tops = new Set([...tb.children].filter((c) => c.offsetParent).map((c) => Math.round(c.getBoundingClientRect().top / 10)));
        return { rows: tops.size, height: Math.round(tb.getBoundingClientRect().height) };
      });
      console.log(`  ${w}px: toolbar rows ${rows.rows} (height ${rows.height}px)`);
      await h.screenshot(`w${w}`);
    }
  },

  async restore(h, host, prev) {
    const session = prev?.session;
    if (!session) throw new Error('run the image scenario first (restore needs its session)');
    await h.init({ kind: 'image', title: 'mock_fig.png', file: 'test/fixtures/latex/figures/mock_fig.png', mime: 'image/png', restore: session });
    await h.screenshot('banner');
    await h.page.click('.banner button.primary');
    await h.page.waitForTimeout(300);
    const st = await h.state();
    console.log(`  restored marks: ${st.surfaces.main.n}, instruction: ${JSON.stringify(st.instruction)}`);
    await h.screenshot('restored');
  },
};

// ------------------------------------------------------------ main

const host = await loadHostModules();
const server = await serve();
const port = server.address().port;
const exe = findBrowser();
if (!exe) throw new Error('No Edge/Chrome found');
const browser = await chromium.launch({ executablePath: exe, headless: !headed });
const order = which === 'all' ? ['image', 'restore', 'pdf', 'single', 'blank', 'paste'] : which === 'restore' ? ['image', 'restore'] : [which];
let prev;
let failed = 0;
for (const name of order) {
  const dir = path.join(OUT, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 920 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const h = new Harness(page, dir);
  console.log(`\n=== ${name}`);
  try {
    await h.open(port);
    const r = await scenarios[name](h, host, prev);
    if (r) prev = r;
    const logs = await page.evaluate(() => window.__posted.filter((m) => m.type === 'log'));
    for (const l of logs) h.errors.push(`[posted log] ${l.level}: ${l.message}`);
    if (h.errors.length) console.log('  page errors:\n   ' + h.errors.join('\n   '));
    console.log(`  ok (${dir})`);
  } catch (e) {
    failed++;
    console.log(`  FAILED: ${e.stack}`);
    if (h.errors.length) console.log('  page errors:\n   ' + h.errors.join('\n   '));
    await h.screenshot('failure').catch(() => {});
  }
  await ctx.close();
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
