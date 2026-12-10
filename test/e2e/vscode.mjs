// End-to-end test in a real, isolated VS Code instance (separate user-data and
// extensions folders, so the developer's own VS Code is untouched).
//
//   npm run package && node test/e2e/vscode.mjs [--keep]
//
// Installs dist-vsix/*.vsix (+ a copy of the developer's LaTeX Workshop when
// available), opens a fixture workspace, drives VS Code over the Chrome
// DevTools Protocol and checks: toolbar button on images / LaTeX Workshop
// PDFs, export files, SyncTeX lookups, terminal targeting, "annotate PDF at
// cursor", LaTeX Workshop's viewer tab, Claude Code outside VS Code (clipboard,
// latest.md, /cue skill).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  annotateButton,
  annotatorFrame,
  annotatorPage,
  check,
  clickAnnotateButton,
  clickDialogButton,
  clickNotificationButton,
  codeCli,
  connect,
  copyLocalExtension,
  currentVsix,
  docToPage,
  dragDoc,
  extensionLog,
  fail,
  failureCount,
  launchCode,
  log,
  lwScrollTo,
  lwViewerFrame,
  quickOpen,
  readClipboard,
  restoreClipboard,
  runCommand,
  saveClipboard,
  setShotDir,
  shot,
  sleep,
  terminalText,
  waitFor,
} from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const keep = process.argv.includes('--keep');
const WORK = process.env.E2E_DIR ?? path.join(os.tmpdir(), 'visual-cue-e2e');
const UD = path.join(WORK, 'user-data');
const EXT = path.join(WORK, 'extensions');
const WS = path.join(WORK, 'workspace');
const PORT = 9333;
const LATEST = path.join(WORK, 'home', '.visual-cue', 'latest.md');
const CLAUDE_DIR = path.join(WORK, 'claude-config'); // CLAUDE_CONFIG_DIR of the test instance
const OLD_SKILL = path.join(CLAUDE_DIR, 'skills', 'vl', 'SKILL.md');
const FIXTURE_PREFIX = '/work/paper/./'; // SyncTeX input prefix in the fixture

function setup() {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(path.join(UD, 'User'), { recursive: true });
  fs.mkdirSync(EXT, { recursive: true });
  fs.mkdirSync(path.join(WS, 'figures'), { recursive: true });
  setShotDir(path.join(ROOT, 'test-results', 'e2e'));

  const fx = path.join(ROOT, 'test', 'fixtures', 'latex');
  for (const f of ['test.tex', 'test.pdf']) fs.copyFileSync(path.join(fx, f), path.join(WS, f));
  fs.copyFileSync(path.join(fx, 'figures', 'mock_fig.png'), path.join(WS, 'figures', 'mock_fig.png'));
  fs.writeFileSync(path.join(WS, 'CLAUDE.md'), '# test project\n');
  // The /vl skill an earlier version (Visual Link) wrote: adding /cue replaces it.
  fs.mkdirSync(path.dirname(OLD_SKILL), { recursive: true });
  fs.writeFileSync(OLD_SKILL, '---\nname: vl\n---\n<!-- Written by Visual Link: "Add /vl Skill to Claude Code". -->\n');
  // Point the fixture's SyncTeX inputs at this copy.
  const sync = zlib.gunzipSync(fs.readFileSync(path.join(fx, 'test.synctex.gz'))).toString('utf8');
  fs.writeFileSync(path.join(WS, 'test.synctex.gz'), zlib.gzipSync(sync.split(FIXTURE_PREFIX).join(WS.replace(/\\/g, '/') + '/./')));

  fs.writeFileSync(
    path.join(UD, 'User', 'settings.json'),
    JSON.stringify(
      {
        'security.workspace.trust.enabled': false,
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'window.restoreWindows': 'none',
        'window.commandCenter': false,
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'extensions.autoCheckUpdates': false,
        'telemetry.telemetryLevel': 'off',
        'git.enabled': false,
        'chat.disableAIFeatures': true,
        'terminal.integrated.gpuAcceleration': 'off',
        'terminal.integrated.defaultProfile.windows': 'PowerShell',
        'latex-workshop.view.pdf.viewer': 'tab',
        'latex-workshop.latex.autoBuild.run': 'never',
        'latex-workshop.message.update.show': false,
        'visualCue.retentionDays': 0,
        'visualLink.latestFile': LATEST, // the pre-0.2.0 name of the setting still applies
        'window.dialogStyle': 'custom',
      },
      null,
      1,
    ),
  );

  const vsix = currentVsix(ROOT);
  if (!vsix) throw new Error('package first: npm run package');
  codeCli(['--user-data-dir', UD, '--extensions-dir', EXT, '--install-extension', path.join(ROOT, 'dist-vsix', vsix), '--force'], { stdio: 'pipe' });
  copyLocalExtension(EXT, 'james-yu.latex-workshop');
  const list = codeCli(['--user-data-dir', UD, '--extensions-dir', EXT, '--list-extensions', '--show-versions'], { encoding: 'utf8' });
  log('extensions:', list.trim().split(/\r?\n/).join(', '));
  return { hasLW: /latex-workshop/.test(list) };
}

const exportsIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

const { hasLW } = setup();
const savedClipboard = saveClipboard();
const proc = launchCode([WS, '--user-data-dir', UD, '--extensions-dir', EXT], PORT, { CLAUDE_CONFIG_DIR: CLAUDE_DIR });
let browser;
try {
  let page;
  ({ browser, page } = await connect(PORT));
  await sleep(4000);
  await shot(page, 'workbench');
  const outDir = path.join(WS, '.visual-cue');

  // ---- 1. image preview button → export → reference goes to the terminal running "claude"
  log('\n[1] image preview → annotate → export (to the terminal running "claude")');
  await page.keyboard.press('Control+`'); // terminal A
  await sleep(3000);
  await runCommand(page, 'Terminal: Create New Terminal'); // terminal B runs a fake claude
  await sleep(3000);
  await page.keyboard.type('function claude { Read-Host "claude>" }; claude', { delay: 5 });
  await page.keyboard.press('Enter');
  await sleep(1500);
  await runCommand(page, 'Terminal: Focus Previous Terminal in Terminal Group'); // back to A
  await sleep(800);
  await quickOpen(page, 'mock_fig.png');
  await clickAnnotateButton(page);
  const f1 = await annotatorFrame(page);
  check(true, 'annotator opened from the image preview title button');
  await shot(page, 'image_annotator');
  await f1.evaluate(() => window.__visualCue.selectTool('rect'));
  await dragDoc(page, f1, 1120, 40, 2160, 690);
  await f1.locator('.viewport').focus();
  await page.keyboard.press('Enter');
  await sleep(300);
  await page.keyboard.type('Make panel (b) larger', { delay: 5 });
  await page.keyboard.press('Control+Enter');
  await sleep(300);
  await f1.click('header.toolbar button.export');
  const files1 = await waitFor(() => exportsIn(outDir).filter((f) => f.endsWith('.md')).length >= 1 && exportsIn(outDir), 'export files', 30000);
  log('   files:', files1.join(', '));
  check(files1.includes('.gitignore'), '.gitignore created in .visual-cue/');
  check(files1.some((f) => /^mock_fig_\d{8}-\d{6}\.png$/.test(f)), 'annotated PNG written');
  const md1 = fs.readFileSync(path.join(outDir, files1.find((f) => f.endsWith('.md'))), 'utf8');
  check(/1\. \*\*Box\*\*.*“Make panel \(b\) larger”/.test(md1), 'notes contain the numbered box with its note');
  await sleep(1500);
  await shot(page, 'image_exported');
  const flat1 = (await terminalText(page)).replace(/\s+/g, ' ');
  const inserted = /claude>:?\s*@\.visual-cue\/mock_fig_\d{8}-\d{6}\.png @\.visual-cue\/mock_fig_\d{8}-\d{6}\.md/.test(flat1);
  check(inserted, 'reference typed into the terminal running claude (not the active one)');
  if (!inserted) log('   terminal text:', JSON.stringify(flat1.slice(-400)));

  if (hasLW) {
    // ---- 2. LaTeX Workshop's PDF editor → annotate → SyncTeX notes
    log('\n[2] LaTeX Workshop PDF editor → annotate → SyncTeX');
    const seen = new Set(page.frames());
    await quickOpen(page, 'test.pdf');
    const lwEditor = await lwViewerFrame(page, seen);
    await sleep(1000);
    await shot(page, 'lw_pdf_editor');
    await clickAnnotateButton(page);
    const f2 = await annotatorFrame(page, seen);
    check(true, 'annotator opened from the LaTeX Workshop PDF editor title button');
    await sleep(1500);
    const p2 = await annotatorPage(f2);
    check(p2.page === 1 && p2.single, `viewer at the top → page 1 only, no thumbnails (${JSON.stringify(p2)})`);
    await f2.evaluate(() => window.__visualCue.selectTool('rect'));
    await dragDoc(page, f2, 104, 66, 508, 336);
    await f2.evaluate(() => window.__visualCue.selectTool('highlighter'));
    await dragDoc(page, f2, 116, 535, 272, 535);
    await shot(page, 'lw_pdf_annotated');
    const before = new Set(exportsIn(outDir));
    await f2.click('header.toolbar button.export');
    const md2name = await waitFor(() => exportsIn(outDir).find((f) => f.endsWith('.md') && !before.has(f)), 'pdf export', 30000);
    const md2 = fs.readFileSync(path.join(outDir, md2name), 'utf8');
    log(md2.split('\n').filter((l) => /LaTeX source|Figure file|Text under/.test(l)).map((l) => '   ' + l.trim()).join('\n'));
    check(/LaTeX source: `test\.tex:18`/.test(md2), 'box on the figure → test.tex:18');
    check(/Figure file: `figures\/mock_fig\.png`/.test(md2), 'box on the figure → figures/mock_fig.png');
    check(/Text under the mark: “summarises the screening results\.”/.test(md2), 'highlight → extracted text');
    check(/LaTeX source: `test\.tex:24`/.test(md2), 'highlight → test.tex:24');
    check(exportsIn(outDir).some((f) => /^test_\d{8}-\d{6}_p1\.png$/.test(f)), 'per-page PNG written');
    await sleep(1500);
    const flat2 = (await terminalText(page)).replace(/\s+/g, ' ');
    check(/@\.visual-cue\/test_\d{8}-\d{6}_p1\.png @\.visual-cue\/test_\d{8}-\d{6}\.md/.test(flat2), 'PDF export reference uses relative @-mentions');

    // ---- 2a. the Marks list in the real webview: × deletes with one click, also right after typing a note
    log('\n[2a] Marks list: × and notes with real clicks');
    const cards = () => f2.evaluate(() => [...document.querySelectorAll('.marks li.mark')].map((li) => li.dataset.id));
    const marks = () => f2.evaluate(() => window.__visualCue.doc.current().annotations.map((a) => ({ id: a.id, note: a.note ?? '' })));
    await f2.evaluate(() => window.__visualCue.selectTool('rect'));
    await dragDoc(page, f2, 330, 420, 520, 500);
    const ids = (await marks()).map((m) => m.id);
    check(ids.length === 3 && (await cards()).join() === ids.join(), `three marks, three cards (${ids})`);
    await f2.click(`.marks li.mark[data-id="${ids[1]}"] .del`);
    const afterDel = await cards();
    check(afterDel.join() === [ids[0], ids[2]].join() && (await marks()).length === 2, `× on the highlight: card and mark gone with one click (${afterDel})`);
    await f2.click(`.marks li.mark[data-id="${ids[0]}"] textarea`);
    await page.keyboard.press('End');
    await page.keyboard.type('swap (c) and (d)', { delay: 5 });
    await f2.click(`.marks li.mark[data-id="${ids[2]}"] .del`);
    const m2a = await marks();
    check((await cards()).join() === ids[0] && m2a.length === 1, `× right after typing in another card's note: one click (${await cards()})`);
    check(m2a[0]?.note === 'swap (c) and (d)', `the note typed before is kept ("${m2a[0]?.note}")`);
    await page.keyboard.press('Control+z');
    await sleep(400);
    check((await cards()).length === 2, `Ctrl+Z after × brings the card back (${await cards()})`);
    // VS Code turns Ctrl+Z in a webview into its Undo command too (document.execCommand('undo')):
    // the text typed last must not be undone along with the mark.
    const typed = () =>
      f2.evaluate((id) => ({
        model: window.__visualCue.doc.current().annotations.find((a) => a.id === id)?.note,
        field: document.querySelector(`.marks li.mark[data-id="${id}"] textarea`)?.value,
        request: document.querySelector('textarea.instruction').value,
        doc: window.__visualCue.doc.instruction,
        focus: document.activeElement?.className || document.activeElement?.tagName,
      }), ids[0]);
    let ty = await typed();
    check(ty.model === 'swap (c) and (d)' && ty.field === ty.model, `card note untouched by Ctrl+Z on the canvas (model "${ty.model}", field "${ty.field}", focus ${ty.focus})`);
    await f2.click('textarea.instruction');
    await page.keyboard.type('Fig. 1 only', { delay: 5 });
    await f2.evaluate(() => window.__visualCue.selectTool('rect'));
    await dragDoc(page, f2, 330, 560, 520, 640);
    const n2a = (await marks()).length;
    await page.keyboard.press('Control+z');
    await sleep(400);
    ty = await typed();
    check((await marks()).length === n2a - 1, `Ctrl+Z on the canvas removes the new box (${n2a} → ${(await marks()).length})`);
    check(ty.request === 'Fig. 1 only' && ty.doc === 'Fig. 1 only', `Request text untouched by that Ctrl+Z (field "${ty.request}", doc "${ty.doc}", focus ${ty.focus})`);
    const hu = await f2.evaluate(() => window.__visualCue.hostUndo);
    log(`   VS Code's Undo in the webview: ${JSON.stringify(hu)}`);
    check(hu.run === 0 && hu.echoes === 2, `VS Code's Undo after each Ctrl+Z was recognized as an echo (${hu.echoes} echoes, slowest ${hu.slowestEchoMs} ms)`);
    // Ctrl+Z while typing still undoes text (VS Code's undo reaches the focused field).
    await f2.click('textarea.instruction');
    await page.keyboard.press('End');
    await page.keyboard.type(' please', { delay: 5 });
    const nBefore = (await marks()).length;
    await page.keyboard.press('Control+z');
    await sleep(400);
    ty = await typed();
    check(ty.request !== 'Fig. 1 only please' && (await marks()).length === nBefore, `Ctrl+Z in the Request box undoes typing, not marks ("${ty.request}", marks ${nBefore} → ${(await marks()).length})`);
    // Ctrl+Z while a move waits for its target drops just the move (VS Code's echo included).
    await f2.click('.viewport', { position: { x: 5, y: 5 } });
    await f2.evaluate(() => window.__visualCue.selectTool('move'));
    const nMove = (await marks()).length;
    await dragDoc(page, f2, 330, 300, 520, 380);
    const tgt = await docToPage(f2, 450, 700);
    await page.mouse.move(tgt.x, tgt.y, { steps: 5 });
    const echoes0 = (await f2.evaluate(() => window.__visualCue.hostUndo)).echoes;
    await page.keyboard.press('Control+z');
    await sleep(400);
    const mv = await f2.evaluate(() => ({ moving: !!window.__visualCue.editor.pendingMove, hu: window.__visualCue.hostUndo }));
    check(!mv.moving && (await marks()).length === nMove && mv.hu.run === 0 && mv.hu.echoes === echoes0 + 1, `Ctrl+Z during a move drops just the move (marks ${nMove} → ${(await marks()).length}, VS Code's Undo ${JSON.stringify(mv.hu)})`);
    await f2.evaluate(() => window.__visualCue.selectTool('rect'));
    await shot(page, 'lw_marks_list');

    // ---- 2b. scrolled in LaTeX Workshop's viewer → the annotator opens that page only
    log('\n[2b] LaTeX Workshop viewer scrolled → annotator on that page only');
    // Close the annotator with its tab's ×: the palette's "Close Editor" can match "Close Editor Group".
    const annTab = page.locator('.editor-group-container.active .tab', { hasText: 'test.pdf · p. 1' }).first();
    await annTab.hover();
    await annTab.locator('.tab-actions .action-label').first().click();
    await sleep(800);
    await quickOpen(page, 'test.pdf'); // back to LaTeX Workshop's tab
    await sleep(1000);
    const at2 = await lwScrollTo(lwEditor, 2);
    log('   viewer:', JSON.stringify(at2));
    const seen2b = new Set(page.frames());
    await clickAnnotateButton(page);
    const f2b = await annotatorFrame(page, seen2b);
    const p2b = await waitFor(async () => {
      const s = await annotatorPage(f2b);
      return s.page === 2 ? s : undefined;
    }, 'annotator on page 2', 15000).catch(async () => annotatorPage(f2b));
    check(p2b.page === 2 && p2b.single, `viewer on page 2 → new annotator shows page 2 only (${JSON.stringify(p2b)})`);
    check(/LaTeX Workshop viewer: zoom \S+, scrollTop \d+/.test(extensionLog(UD)), 'scroll state read from LaTeX Workshop');
    const tab2b = await page.locator('.editor-group-container.active .tab.active').first().getAttribute('aria-label').catch(() => '');
    check(/p\. 2/.test(tab2b ?? ''), `tab title shows the page (${tab2b})`);
    await shot(page, 'lw_scrolled_page2');
    // Zoom in, back to page 1, click again: the open annotator follows.
    await quickOpen(page, 'test.pdf');
    await sleep(1000);
    const at1 = await lwScrollTo(lwEditor, 1, '1.6');
    log('   viewer:', JSON.stringify(at1));
    await clickAnnotateButton(page);
    const p2c = await waitFor(async () => {
      const s = await annotatorPage(f2b);
      return s.page === 1 ? s : undefined;
    }, 'annotator on page 1', 15000).catch(async () => annotatorPage(f2b));
    check(p2c.page === 1 && p2c.single, `zoom 1.6, page 1 → the open annotator switches to page 1 (${JSON.stringify(p2c)})`);

    // ---- 3. .tex cursor → compiled PDF page (SyncTeX forward search)
    log('\n[3] annotate PDF page at .tex cursor');
    await quickOpen(page, 'test.tex');
    await page.keyboard.press('Control+G');
    await page.keyboard.type('33', { delay: 10 });
    await page.keyboard.press('Enter');
    await sleep(500);
    await runCommand(page, 'Visual Cue: Annotate Compiled PDF Page at Cursor');
    await sleep(1500);
    const pageNo = await waitFor(
      async () => {
        for (const f of page.frames()) {
          const n = await f.evaluate(() => (window.__visualCue?.pdf ? window.__visualCue.page : 0)).catch(() => 0);
          if (n === 2) return n;
        }
        return undefined;
      },
      'annotator at page 2',
      20000,
    ).catch(() => 0);
    check(pageNo === 2, '.tex line 33 → PDF page 2');
    await shot(page, 'tex_cursor_page2');

    // ---- 4. LaTeX Workshop's "View LaTeX PDF" tab (a webview panel)
    log('\n[4] LaTeX Workshop viewer tab → annotate');
    await quickOpen(page, 'test.tex');
    const seen4 = new Set(page.frames());
    await runCommand(page, 'LaTeX Workshop: View LaTeX PDF file');
    const lwPanel = await lwViewerFrame(page, seen4).catch(() => undefined);
    await sleep(1500);
    // The viewer opens in a side group without focus: click its tab.
    const groups = page.locator('.editor-group-container');
    await groups.nth((await groups.count()) - 1).locator('.tab.active').first().click();
    await sleep(1000);
    const lwTab = await page.locator('.editor-group-container.active .tab.active').first().getAttribute('aria-label').catch(() => '');
    log('   active tab:', lwTab);
    await shot(page, 'lw_viewer_tab');
    const btnVisible = await annotateButton(page).isVisible().catch(() => false);
    check(btnVisible, 'title button shown on the LaTeX Workshop viewer tab');
    if (btnVisible) {
      // So that page 2 below comes from the viewer. Not awaited: the annotator is hidden
      // now, and pdf.js rendering waits for animation frames, which hidden webviews don't get.
      await f2b.evaluate(() => {
        void window.__visualCue.gotoPage(1);
      });
      await sleep(500);
      if (lwPanel) log('   viewer:', JSON.stringify(await lwScrollTo(lwPanel, 2)));
      await annotateButton(page).click();
      await sleep(2000);
      const activeTab = await page.locator('.editor-group-container.active .tab.active').first().getAttribute('aria-label').catch(() => '');
      check(/test\.pdf/.test(activeTab ?? ''), `annotator for test.pdf active (${activeTab})`);
      const p4 = await waitFor(async () => {
        const s = await annotatorPage(f2b);
        return s.page === 2 ? s : undefined;
      }, 'annotator on page 2', 15000).catch(async () => annotatorPage(f2b));
      check(!!lwPanel && p4.page === 2, `viewer tab on page 2 → annotator on page 2 (${JSON.stringify(p4)})`);
      await shot(page, 'lw_viewer_annotate');
    }
  } else {
    log('\n(LaTeX Workshop not available locally: skipped PDF/LaTeX checks)');
  }

  // ---- 5. Claude Code outside VS Code (MobaXterm, tmux…): no claude terminal in VS Code
  log('\n[5] Claude Code in an external terminal: clipboard + latest.md + /cue skill');
  await runCommand(page, 'Terminal: Focus Terminal');
  await page.keyboard.press('Enter'); // ends the fake claude prompt
  await sleep(1500);
  await runCommand(page, 'Terminal: Kill the Active Terminal Instance');
  await sleep(1500);
  await quickOpen(page, 'mock_fig.png');
  await sleep(800);
  await clickAnnotateButton(page);
  await sleep(1500);
  const f5 = f1; // the image annotator panel is revealed again
  await f5.evaluate(() => window.__visualCue.selectTool('arrow'));
  await dragDoc(page, f5, 400, 1000, 700, 700);
  const before5 = new Set(exportsIn(outDir));
  await f5.click('header.toolbar button.export');
  const md5 = await waitFor(() => exportsIn(outDir).find((f) => f.endsWith('.md') && !before5.has(f)), 'external-terminal export', 30000);
  const base5 = md5.replace(/\.md$/, '');
  await sleep(1500);
  const termAfter = (await terminalText(page)).replace(/\s+/g, ' ');
  check(!termAfter.includes(base5), 'nothing pasted into a VS Code terminal that does not run claude');
  const clip = readClipboard();
  const realOut = fs.realpathSync.native(outDir).toLowerCase();
  log('   clipboard:', clip);
  check(
    clip.toLowerCase().includes(path.join(realOut, `${base5}.png`)) && clip.toLowerCase().includes(path.join(realOut, `${base5}.md`)),
    'clipboard holds absolute paths of the PNG and notes',
  );
  const latest = fs.existsSync(LATEST) ? fs.readFileSync(LATEST, 'utf8') : '';
  check(latest.includes('# Latest Visual Cue export') && latest.toLowerCase().includes(path.join(realOut, `${base5}.md`)), 'latest.md written with the absolute notes path');
  check(/\*\*Arrow\*\*/.test(latest), 'latest.md embeds the notes');
  await shot(page, 'external_terminal_export');
  await clickNotificationButton(page, 'Add /cue Skill');
  await sleep(800);
  await shot(page, 'cue_skill_dialog');
  await clickDialogButton(page, 'Add');
  const skillPath = path.join(CLAUDE_DIR, 'skills', 'cue', 'SKILL.md');
  const skill = await waitFor(() => fs.existsSync(skillPath) && fs.readFileSync(skillPath, 'utf8'), 'SKILL.md', 15000).catch(() => '');
  check(/^name: cue$/m.test(skill) && skill.includes(LATEST.replace(/\\/g, '/')) && skill.includes('$ARGUMENTS'), '/cue skill written to the Claude config folder, pointing at latest.md');
  check(!fs.existsSync(OLD_SKILL) && !fs.existsSync(path.dirname(OLD_SKILL)), 'the old /vl skill from Visual Link removed');
  await sleep(1000);
  const tab5 = await page.locator('.editor-group-container.active .tab.active').first().getAttribute('aria-label').catch(() => '');
  check(/SKILL\.md/.test(tab5 ?? ''), `SKILL.md opened for review (${tab5})`);
  await shot(page, 'cue_skill_written');
  // with the skill installed, the export message mentions /cue
  await quickOpen(page, 'mock_fig.png');
  await sleep(800);
  await clickAnnotateButton(page);
  await sleep(1500);
  const f6 = f1;
  await f6.click('header.toolbar button.export');
  const toast6 = await waitFor(
    async () => {
      const t = (await f6.locator('.toast').allTextContents()).join(' ');
      return /type \/cue/.test(t) && t;
    },
    'export message mentioning /cue',
    20000,
  ).catch(() => '');
  check(!!toast6, `export message mentions /cue (${String(toast6).trim()})`);
} catch (e) {
  fail();
  log('ERROR', e.stack ?? e);
  const pages = browser ? browser.contexts().flatMap((c) => c.pages()) : [];
  if (pages[0]) await shot(pages[0], 'error');
} finally {
  log('\n--- Visual Cue log (tail)\n' + extensionLog(UD).trim().split('\n').slice(-12).join('\n'));
  await browser?.close().catch(() => {});
  proc.kill();
  restoreClipboard(savedClipboard);
  await sleep(1500);
  if (!keep) fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
log(failureCount() ? `\n${failureCount()} check(s) failed` : '\nall checks passed');
process.exit(failureCount() ? 1 : 0);
