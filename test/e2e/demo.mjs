// Records the README demo (docs/demo.mp4 + docs/demo.gif) in a real, isolated
// VS Code, set up like vscode.mjs: the demo paper (test/fixtures/demo) in
// LaTeX Workshop's viewer → ✎ → marks with notes → Export → the files Claude
// Code gets. A drawn cursor and captions are added to the workbench DOM; the
// window is captured with the DevTools screencast and encoded with ffmpeg.
//
//   npm run package && node test/e2e/demo.mjs [--keep] [--no-encode | --encode-only]
//
// Needs ffmpeg on PATH and a local LaTeX Workshop (copied like in vscode.mjs).
// The workspace path is visible in the video (the exported file list), so it
// defaults to a neutral folder: DEMO_WS (C:\vl-demo\paper on Windows).
// Don't touch the mouse over the window while it records.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  annotateButton,
  annotatorFrame,
  codeCli,
  connect,
  copyLocalExtension,
  docToPage,
  launchCode,
  log,
  lwViewerFrame,
  quickOpen,
  restoreClipboard,
  runCommand,
  saveClipboard,
  sleep,
  waitFor,
} from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = new Set(process.argv.slice(2));
const WORK = process.env.E2E_DIR ?? path.join(os.tmpdir(), 'visual-link-demo');
const UD = path.join(WORK, 'user-data');
const EXT = path.join(WORK, 'extensions');
const FRAMES = path.join(WORK, 'frames');
const WS = process.env.DEMO_WS ?? (process.platform === 'win32' ? 'C:\\vl-demo\\paper' : '/tmp/vl-demo/paper');
const OUT = path.join(ROOT, 'docs');
const PORT = 9335;
const W = 1360; // window content size in CSS px (the window is forced to 1x); the annotator toolbar fits in one row
const H = 850;
const FIXTURE_PREFIX = '/work/paper/./'; // SyncTeX input prefix in the fixture

// ------------------------------------------------------------------ setup

function setup() {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.rmSync(WS, { recursive: true, force: true });
  fs.mkdirSync(path.join(UD, 'User'), { recursive: true });
  fs.mkdirSync(EXT, { recursive: true });
  fs.mkdirSync(FRAMES, { recursive: true });
  fs.mkdirSync(path.join(WS, 'figures'), { recursive: true });

  const fx = path.join(ROOT, 'test', 'fixtures', 'demo');
  for (const f of ['paper.tex', 'paper.pdf', 'make_figure.py']) fs.copyFileSync(path.join(fx, f), path.join(WS, f));
  fs.copyFileSync(path.join(fx, 'figures', 'cycling.png'), path.join(WS, 'figures', 'cycling.png'));
  fs.writeFileSync(path.join(WS, 'CLAUDE.md'), '# Paper\n\nFigures are made by make_figure.py; build with pdflatex -synctex=1.\n');
  const sync = zlib.gunzipSync(fs.readFileSync(path.join(fx, 'paper.synctex.gz'))).toString('utf8');
  fs.writeFileSync(path.join(WS, 'paper.synctex.gz'), zlib.gzipSync(sync.split(FIXTURE_PREFIX).join(WS.replace(/\\/g, '/') + '/./')));

  fs.writeFileSync(
    path.join(UD, 'User', 'settings.json'),
    JSON.stringify(
      {
        'security.workspace.trust.enabled': false,
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'workbench.layoutControl.enabled': false,
        'workbench.editor.enablePreview': false,
        'workbench.editorAssociations': { '*.pdf': 'latex-workshop-pdf-hook' },
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'window.menuStyle': 'custom',
        'window.restoreWindows': 'none',
        'window.commandCenter': false,
        'window.dialogStyle': 'custom',
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'extensions.autoCheckUpdates': false,
        'extensions.ignoreRecommendations': true,
        'telemetry.telemetryLevel': 'off',
        'git.enabled': false,
        'chat.disableAIFeatures': true,
        'editor.minimap.enabled': false,
        'editor.wordWrap': 'on',
        'editor.stickyScroll.enabled': false,
        'editor.scrollBeyondLastLine': false,
        'breadcrumbs.enabled': false,
        'latex-workshop.view.pdf.viewer': 'tab',
        'latex-workshop.latex.autoBuild.run': 'never',
        'latex-workshop.message.update.show': false,
        'visualLink.retentionDays': 0,
        'visualLink.latestFile': '', // no "/vl skill" offer in the video
      },
      null,
      1,
    ),
  );

  const vsix = fs.readdirSync(path.join(ROOT, 'dist-vsix')).filter((f) => f.endsWith('.vsix')).sort().pop();
  if (!vsix) throw new Error('package first: npm run package');
  codeCli(['--user-data-dir', UD, '--extensions-dir', EXT, '--install-extension', path.join(ROOT, 'dist-vsix', vsix), '--force'], { stdio: 'pipe' });
  if (!copyLocalExtension(EXT, 'james-yu.latex-workshop')) throw new Error('the demo needs LaTeX Workshop installed in your VS Code');
}

/** Size the window so its content is W x H CSS px (Windows; physical px = CSS px at 1x). */
function moveWindow(pid, outerW, outerH) {
  const ps = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class VlDemoWin {
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
"@
[VlDemoWin]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$hwnd = (Get-Process -Id ${pid}).MainWindowHandle
if ($hwnd -eq [IntPtr]::Zero) { throw 'no window yet' }
[VlDemoWin]::ShowWindow($hwnd, 9) | Out-Null
[VlDemoWin]::MoveWindow($hwnd, 80, 60, ${outerW}, ${outerH}, $true) | Out-Null
[VlDemoWin]::SetForegroundWindow($hwnd) | Out-Null`;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 30000, stdio: 'pipe' });
}

async function sizeWindow(page, pid) {
  let outer = { w: W + 16, h: H + 8 };
  for (let i = 0; i < 3; i++) {
    await waitFor(
      () => {
        try {
          moveWindow(pid, outer.w, outer.h);
          return true;
        } catch {
          return false;
        }
      },
      'VS Code window handle',
      30000,
      1000,
    );
    await sleep(800);
    const inner = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }));
    if (inner.w === W && inner.h === H) return inner;
    outer = { w: outer.w + (W - inner.w), h: outer.h + (H - inner.h) };
  }
  return page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }));
}

// ------------------------------------------------------------------ overlay: cursor, clicks, captions

async function installOverlay(page) {
  await page.evaluate(() => {
    document.getElementById('vl-demo-overlay')?.remove();
    const NS = 'http://www.w3.org/2000/svg';
    const root = document.createElement('div');
    root.id = 'vl-demo-overlay';
    Object.assign(root.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483647' });

    const ring = document.createElement('div');
    Object.assign(ring.style, {
      position: 'absolute',
      width: '34px',
      height: '34px',
      marginLeft: '-17px',
      marginTop: '-17px',
      borderRadius: '50%',
      background: 'rgba(255, 196, 0, 0.45)',
      border: '2px solid rgba(255, 170, 0, 0.9)',
      opacity: '0',
      transform: 'scale(0.4)',
    });

    const cursor = document.createElementNS(NS, 'svg');
    cursor.setAttribute('width', '24');
    cursor.setAttribute('height', '30');
    cursor.setAttribute('viewBox', '0 0 24 30');
    const arrow = document.createElementNS(NS, 'path');
    arrow.setAttribute('d', 'M2 2 L2 23 L7.5 17.8 L11.2 26.5 L15 24.9 L11.4 16.4 L18.6 16.4 Z');
    arrow.setAttribute('fill', '#ffffff');
    arrow.setAttribute('stroke', '#111111');
    arrow.setAttribute('stroke-width', '1.6');
    arrow.setAttribute('stroke-linejoin', 'round');
    cursor.appendChild(arrow);
    Object.assign(cursor.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      marginLeft: '-2px',
      marginTop: '-2px',
      filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.55))',
      transformOrigin: '2px 2px',
    });

    const caption = document.createElement('div');
    Object.assign(caption.style, {
      position: 'absolute',
      left: '50%',
      bottom: '4px', // over the status bar, clear of the editors' controls
      transform: 'translateX(-50%)',
      maxWidth: '86%',
      background: 'rgba(16, 18, 24, 0.94)',
      color: '#ffffff',
      font: '600 17px/1.3 "Segoe UI", system-ui, sans-serif',
      padding: '7px 18px',
      borderRadius: '12px',
      border: '1px solid rgba(255,255,255,0.14)',
      boxShadow: '0 6px 24px rgba(0,0,0,0.45)',
      whiteSpace: 'nowrap',
      opacity: '0',
      transition: 'opacity 0.25s ease',
    });

    root.append(ring, caption, cursor);
    document.body.appendChild(root);
    window.__demo = {
      move(x, y) {
        cursor.style.left = `${x}px`;
        cursor.style.top = `${y}px`;
      },
      press(down) {
        cursor.style.transform = down ? 'scale(0.86)' : '';
      },
      click(x, y) {
        ring.style.left = `${x}px`;
        ring.style.top = `${y}px`;
        ring.animate(
          [
            { opacity: 1, transform: 'scale(0.4)' },
            { opacity: 0, transform: 'scale(1.5)' },
          ],
          { duration: 450, easing: 'ease-out' },
        );
      },
      caption(text) {
        if (!text) {
          caption.style.opacity = '0';
          return;
        }
        caption.textContent = text;
        caption.style.opacity = '1';
      },
    };
  });
}

// ------------------------------------------------------------------ recording

async function startRecording(page) {
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  const writes = [];
  let resized;
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = `f${String(frames.length).padStart(5, '0')}.png`;
    frames.push({ file, t: metadata?.timestamp ?? Date.now() / 1000 });
    if (!resized && metadata && (Math.round(metadata.deviceWidth) !== W || Math.round(metadata.deviceHeight) !== H)) {
      resized = `${Math.round(metadata.deviceWidth)}x${Math.round(metadata.deviceHeight)} at ${(frames.at(-1).t - frames[0].t).toFixed(1)} s`;
    }
    writes.push(fs.promises.writeFile(path.join(FRAMES, file), Buffer.from(data, 'base64')));
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  return {
    async stop() {
      // one last frame so the final hold is long enough
      await sleep(300);
      await cdp.send('Page.stopScreencast').catch(() => {});
      await Promise.all(writes);
      frames.push({ ...frames.at(-1), t: Date.now() / 1000 + 0.5, hold: true });
      fs.writeFileSync(path.join(FRAMES, 'frames.json'), JSON.stringify(frames));
      // Something outside the script (a click on the window, Win+Up…) resized it.
      if (resized) throw new Error(`the window changed size during the recording (${resized}); record again`);
      return frames;
    },
  };
}

function ffmpeg(argv) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...argv], { cwd: FRAMES, stdio: 'inherit' });
}

function encode() {
  const frames = JSON.parse(fs.readFileSync(path.join(FRAMES, 'frames.json'), 'utf8'));
  let list = 'ffconcat version 1.0\n';
  for (let i = 0; i < frames.length - 1; i++) {
    const d = Math.max(0.001, frames[i + 1].t - frames[i].t);
    list += `file '${frames[i].file}'\nduration ${d.toFixed(4)}\n`;
  }
  list += `file '${frames.at(-1).file}'\n`;
  fs.writeFileSync(path.join(FRAMES, 'list.txt'), list);
  fs.mkdirSync(OUT, { recursive: true });
  const mp4 = path.join(OUT, 'demo.mp4');
  const gif = path.join(OUT, 'demo.gif');
  ffmpeg(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-movflags', '+faststart', mp4]);
  ffmpeg([
    '-f', 'concat', '-safe', '0', '-i', 'list.txt',
    '-vf', 'fps=12,split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle',
    '-loop', '0', gif,
  ]);
  for (const f of [mp4, gif]) log(`${path.relative(ROOT, f)}: ${(fs.statSync(f).size / 1e6).toFixed(2)} MB`);
}

// ------------------------------------------------------------------ the demo

async function demo(page, lw) {
  let mouse = { x: W * 0.62, y: H * 0.45 };
  const overlay = (fn, ...a) => page.evaluate(([f, b]) => window.__demo[f](...b), [fn, a]);
  const caption = (text) => overlay('caption', text);
  const moveTo = async (x, y, ms = 450) => {
    const steps = Math.max(6, Math.round(ms / 16));
    const { x: x0, y: y0 } = mouse;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const px = x0 + (x - x0) * e;
      const py = y0 + (y - y0) * e;
      await page.mouse.move(px, py);
      await overlay('move', px, py);
    }
    mouse = { x, y };
  };
  const click = async (x, y) => {
    await moveTo(x, y);
    await sleep(150);
    await overlay('click', x, y);
    await page.mouse.down();
    await sleep(70);
    await page.mouse.up();
  };
  const clickOn = async (locator) => {
    const b = await locator.boundingBox();
    await click(b.x + b.width / 2, b.y + b.height / 2);
  };
  const drag = async (from, to, ms) => {
    await moveTo(from.x, from.y);
    await sleep(180);
    await page.mouse.down();
    await overlay('press', true);
    await moveTo(to.x, to.y, ms);
    await sleep(100);
    await page.mouse.up();
    await overlay('press', false);
  };
  const type = (text, delay = 30) => page.keyboard.type(text, { delay });

  await overlay('move', mouse.x, mouse.y);
  await sleep(500);

  // 1. the paper in LaTeX Workshop's viewer: scroll to the top of page 2
  await caption('A LaTeX paper in LaTeX Workshop’s PDF viewer');
  await sleep(1800);
  const ed = await page.locator('.editor-group-container.active .editor-container').first().boundingBox();
  await moveTo(ed.x + ed.width * 0.58, ed.y + ed.height * 0.55, 600);
  const scroll = await lw.evaluate(() => {
    const c = document.getElementById('viewerContainer');
    return window.PDFViewerApplication.pdfViewer.getPageView(1).div.offsetTop - 6 - c.scrollTop;
  });
  const notches = Math.max(1, Math.round(scroll / 100));
  for (let i = 0; i < notches; i++) {
    await page.mouse.wheel(0, scroll / notches);
    await sleep(55);
  }
  await sleep(1300); // LaTeX Workshop reports its position on 'scrollend'

  // 2. ✎ opens that page
  await caption('Click ✎ in the editor title bar (or press Ctrl+Alt+A)');
  await sleep(900);
  await clickOn(annotateButton(page));
  const f = await annotatorFrame(page);
  await waitFor(() => f.evaluate(() => window.__visualLink.page === 2), 'annotator on page 2', 15000);
  await caption('Visual Link opens the page you were reading, page 2 only');
  await sleep(2000);

  // Zoom (Ctrl+wheel) so the figure and the paragraph under it fill the view:
  // doc y 58..400 pt, page centred. The point under the cursor stays put, so
  // pick it to land exactly on that view.
  const vp = await f.locator('.viewport').boundingBox();
  const t0 = await f.evaluate(() => {
    const e = window.__visualLink.editor;
    return { z: e.z, tx: e.tx, ty: e.ty };
  });
  const z1 = Math.min(1.75, (vp.height - 12) / 342, (vp.width - 40) / 453.5);
  const k = z1 / t0.z;
  const tx1 = (vp.width - 595.28 * z1) / 2;
  const ty1 = 6 - 58 * z1;
  await moveTo(vp.x + (tx1 - t0.tx * k) / (1 - k), vp.y + (ty1 - t0.ty * k) / (1 - k), 500);
  await page.keyboard.down('Control');
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, -Math.log(k) / 0.0018 / 8);
    await sleep(45);
  }
  await page.keyboard.up('Control');
  await sleep(700);

  const tool = (id) => f.locator(`header.toolbar button.tool[data-tool="${id}"]`);
  const marks = () => f.evaluate(() => window.__visualLink.doc.current().annotations.length);
  const mark = async (id, from, to, ms, text) => {
    const before = await marks();
    await clickOn(tool(id));
    await drag(await docToPage(f, from[0], from[1]), await docToPage(f, to[0], to[1]), ms);
    await waitFor(async () => (await marks()) > before, `${id} mark drawn`, 5000);
    await sleep(250);
    await f.locator('.viewport').focus();
    await page.keyboard.press('Enter');
    await waitFor(() => f.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'), `note editor for the ${id}`, 5000);
    await sleep(250);
    await type(text);
    await sleep(450);
    await page.keyboard.press('Control+Enter'); // closes the note
    await sleep(600);
  };

  // 3-5. marks with notes
  await caption('Box what you mean, press Enter, write a note');
  await mark('rect', [147, 88], [221, 131], 700, 'Legend hides the curves: move it below the plot');
  await caption('Arrows, highlights, guides, pins… each can carry a note');
  await mark('arrow', [372, 168], [328, 119], 600, 'Add a legend here and use the colours of (a)');
  await caption('Highlight text: the notes quote it and give its LaTeX line');
  await mark('highlighter', [88, 384.5], [523, 384.5], 1000, 'Too long: split this sentence in two');

  // 6. request + export
  await caption('Optional: one request for the whole page');
  await clickOn(f.locator('textarea.instruction'));
  await type('Fix the figure script and the text, then recompile.', 30);
  await sleep(700);
  await caption('Export for Claude (Ctrl+Enter)');
  await clickOn(f.locator('aside.sidebar button.export'));
  await waitFor(async () => /Saved/.test((await f.locator('.toast').allTextContents()).join(' ')), 'export toast', 20000);
  await caption('Saved: the marked-up page + notes; the reference is on the clipboard');
  await sleep(3000);

  // 7. what Claude Code gets (Quick Open skips .visual-link: its .gitignore ignores everything)
  const files = fs.readdirSync(path.join(WS, '.visual-link'));
  const png = files.find((x) => /_p2\.png$/.test(x));
  const md = files.find((x) => /\.md$/.test(x));
  if (!png || !md) throw new Error(`export files missing: ${files.join(', ')}`);
  await caption('The files land in .visual-link/ in your project');
  await runCommand(page, 'Visual Link: Reveal Output Folder');
  const row = (name) => page.locator('.explorer-folders-view .monaco-list-row', { hasText: name }).first();
  await row(md).waitFor({ state: 'visible', timeout: 10000 });
  await sleep(1200);
  await caption('Claude Code gets the page with numbered marks…');
  await clickOn(row(png));
  await sleep(1800);
  await caption('…and the notes: each mark in words, with its LaTeX line and figure file');
  const r = await row(md).boundingBox();
  await moveTo(r.x + r.width / 2, r.y + r.height / 2);
  await sleep(150);
  await overlay('click', mouse.x, mouse.y);
  await page.mouse.click(mouse.x, mouse.y, { button: 'right' });
  const openSide = page.locator('.monaco-menu .action-item', { hasText: 'Open to the Side' }).first();
  await openSide.waitFor({ state: 'visible', timeout: 5000 });
  await sleep(500);
  await clickOn(openSide);
  await sleep(1200);
  await page.keyboard.press('Control+B'); // hide the Explorer again
  await sleep(2800);
  const notesEd = await page.locator('.editor-group-container.active .editor-container').first().boundingBox();
  await moveTo(notesEd.x + notesEd.width * 0.6, notesEd.y + notesEd.height * 0.6, 500);
  for (let i = 0; i < 9; i++) {
    await page.mouse.wheel(0, 100); // to the end: the numbered notes
    await sleep(70);
  }
  await sleep(4200);
  await caption('Paste it into Claude Code, or type /vl. Works over Remote-SSH too.');
  await sleep(3600);
}

// ------------------------------------------------------------------ main

if (args.has('--encode-only')) {
  encode();
  process.exit(0);
}

setup();
const savedClipboard = saveClipboard();
const proc = launchCode([WS, '--user-data-dir', UD, '--extensions-dir', EXT, '--force-device-scale-factor=1', '--disable-features=CalculateNativeWinOcclusion'], PORT);
let browser;
let failed = false;
try {
  let page;
  ({ browser, page } = await connect(PORT));
  const size = await sizeWindow(page, proc.pid);
  log(`window content ${size.w}x${size.h} @${size.dpr}x`);
  await sleep(3000);
  // The empty secondary side bar (chat) takes 300 px: hide it (Ctrl+Alt+B toggles it).
  const auxWidth = () => page.evaluate(() => document.querySelector('.part.auxiliarybar')?.getBoundingClientRect().width ?? 0);
  if ((await auxWidth()) > 0) {
    await page.keyboard.press('Control+Alt+B');
    await sleep(800);
  }
  if ((await auxWidth()) > 0) throw new Error('the secondary side bar is still visible');
  await quickOpen(page, 'paper.pdf');
  const lw = await lwViewerFrame(page);
  await runCommand(page, 'View: Close Primary Side Bar');
  await lw.evaluate(() => {
    window.PDFViewerApplication.page = 1;
  });
  await runCommand(page, 'Notifications: Clear All Notifications');
  await sleep(1500);
  await installOverlay(page);
  const rec = await startRecording(page);
  await demo(page, lw);
  const frames = await rec.stop();
  log(`${frames.length} frames, ${(frames.at(-1).t - frames[0].t).toFixed(1)} s`);
} catch (e) {
  failed = true;
  log('ERROR', e.stack ?? e);
} finally {
  await browser?.close().catch(() => {});
  proc.kill();
  restoreClipboard(savedClipboard);
  await sleep(1500);
  if (!args.has('--keep')) {
    fs.rmSync(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    try {
      fs.rmdirSync(path.dirname(WS)); // only if empty
    } catch {
      // not ours or not empty
    }
  }
}
if (failed) process.exit(1);
if (!args.has('--no-encode')) encode();
if (!args.has('--keep')) fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
