# Visual Link — CLAUDE.md

VS Code extension: sketch on / annotate images, PDF pages (incl. LaTeX Workshop's viewer) and blank canvases, then export an annotated PNG + Markdown notes and hand `@png @md` to Claude Code. It pastes into a VS Code terminal running `claude`; otherwise it copies to the clipboard, and `/vl` works in MobaXterm/tmux. Built for paper writing with Claude Code, locally and over Remote-SSH.

The main user runs Claude Code in **MobaXterm**, not VS Code's terminal, and uses VS Code only through Remote-SSH. Never assume a `code` CLI on the remote; give UI-only instructions.

## Tech stack
- TypeScript (TS 7 `tsc`, `module: node16`), bundled with esbuild 0.28 → `dist/extension.js` (CJS, Node) and `media/webview.js` / `media/webview.css` (browser IIFE).
- VS Code API `^1.93.0`; `extensionKind: ["workspace"]`: it must run where the files are, since synctex.ts/target.ts use Node `fs`. A local-only install would otherwise run half-broken in SSH windows; now VS Code offers "Install in SSH: host". Activation is `onStartupFinished` (needed to track terminal commands) plus commands.
- pdfjs-dist 6.5 (copied to `media/pdfjs/` at build) renders PDFs and extracts text **in the webview**.
- No runtime dependencies. Dev: @vscode/vsce, playwright-core (UI + E2E tests driving Edge / VS Code over CDP).
- Local toolchain lives in `.tools/node` (portable Node 24): `export PATH="$PWD/.tools/node:$PATH"` in Git Bash.

## Repo structure
- `src/` extension host
  - `extension.ts` commands, output channel, retention cleanup, public API `{openTarget, lastExport}`
  - `target.ts` what to annotate: active tab (image preview, LW PDF editor `latex-workshop-pdf-hook`, LW viewer webview `latex-workshop-pdf`, vscode-pdf), `.tex` cursor → SyncTeX forward → PDF page, QuickPick fallback
  - `lwviewer.ts` LW viewer's zoom + scroll offset for a PDF (read from LW's already loaded `pdfviewermanager.js` in `require.cache`; see Architecture)
  - `panel.ts` `AnnotatorPanel` webview (CSP + nonce), sessions in workspaceState, export (PNGs, notes, terminal insert), SyncTeX lookups for marks
  - `notes.ts` (pure) builds the Markdown notes; `paths.ts` (pure) path containment / relative paths; `synctex.ts` (pure-ish) parser, reverse/forward search, `\includegraphics` lookup
  - `output.ts` output dir resolution, `.gitignore`, display paths (absolute ones realpath'd), retention; `terminal.ts` Claude terminal detection (running `claude` via shell-integration events → name), modes `claude`/`claudeOrActive`/`never`, paste insert
  - `handoff.ts` (pure) `latest.md` + `/vl` SKILL.md builders; `claude.ts` writes the pointer, installs `~/.claude/skills/vl/SKILL.md` (respects `CLAUDE_CONFIG_DIR`)
- `shared/` used by both sides: `protocol.ts` message types, `bytes.ts` binary transfer helpers, `viewerpage.ts` (pure) page in view of a pdf.js viewer from zoom + scrollTop
- `webview/src/` annotator UI: `app.ts` (state, messages, sidebar), `editor.ts` (tools, selection, handles), `model.ts` (marks, undo), `render.ts`/`exporter.ts` (SVG + canvas export, legend, crops), `pdf.ts`, `text.ts`, `geom.ts`, `icons.ts`, `style.css`
- `test/unit/` node:test (notes, synctex, paths, handoff, viewerpage); `test/webview/run.mjs` Playwright harness (annotator in Edge with a mocked host); `test/e2e/` real VS Code (`vscode.mjs` local, `remote.mjs` Remote-SSH, `demo.mjs` README video recorder, `lib.mjs` helpers); `test/fixtures/` LaTeX test doc (2 letter pages) + SyncTeX + CLI reference; `test/fixtures/demo/` demo paper (synthetic data; `make_figure.py`, built PDF + SyncTeX with neutral paths)
- `docs/` README demo: `demo.gif` (shown inline) and `demo.mp4`
- `media/` icons (toolbar svgs, icon.png) + build output; `dist-vsix/` packaged VSIX

## Commands
```bash
export PATH="$PWD/.tools/node:$PATH"      # Git Bash on this machine
npm run build          # dev build (sourcemaps)
npm run typecheck      # host + webview tsconfigs
npm run test:unit      # esbuild --tests → node --test out-test/*.test.js
node test/webview/run.mjs all             # UI scenarios: image restore pdf single blank paste (+ layout alone) → test-results/webview/
npm run package        # production build + vsce → dist-vsix/visual-link-<ver>.vsix
node test/e2e/vscode.mjs [--keep]         # isolated real VS Code (needs package first; copies local LaTeX Workshop if installed)
VL_REMOTE_HOST=host VL_REMOTE_DIR=/abs/scratch node test/e2e/remote.mjs [--keep]   # Remote-SSH E2E
node test/e2e/demo.mjs [--keep] [--no-encode | --encode-only]   # re-record docs/demo.gif + demo.mp4 (needs ffmpeg, local LW)
```
- Repo: https://github.com/caizefeng/visual-link (private at creation). `MEMORY.md` is gitignored (a local task log with the developer's cluster details); keep cluster paths, hosts and paper names out of committed files and fixtures.
- Demo recorder: the window is forced to 1x (`--force-device-scale-factor=1`) and sized to 1360x850 with Win32 `MoveWindow`; cursor and captions are DOM overlays in the workbench; frames come from CDP `Page.startScreencast` (it includes webview iframes). The take fails if the window changes size (someone clicked or maximized it). The workspace path shows in the video, so it defaults to `C:\vl-demo\paper`.
- Quick Open can't find exports: `.visual-link/.gitignore` (`*`) hides them from search. Open them from the Explorer ("Reveal Output Folder").
- Fresh VS Code profiles show an empty secondary side bar (Ctrl+Alt+B hides it) and, with LW installed, ask which PDF editor to use (`workbench.editorAssociations` `*.pdf` → `latex-workshop-pdf-hook`).
- In Git Bash, `/abs/...` env values get rewritten to Windows paths: `export MSYS2_ENV_CONV_EXCL=VL_REMOTE_DIR`.
- Launch remote windows with `--folder-uri=<uri>` as one argument (as two, Code.exe exits immediately on Windows).
- E2E windows pop up on the desktop and exports use the system clipboard (the scripts restore its text afterwards). Never run two E2E/harness runs at once: they share the clipboard.
- "Install in SSH" zips a local-only extension into `<user-data>/CachedExtensionVSIXs` and fails with ENOENT if that folder is missing. It always exists in a used profile, but not in a fresh test profile; remote.mjs creates it.
- Cluster cleanup: a `pkill -f` pattern must not match the shell running it (use `serve[r]`). remote.mjs records the server's node (`hostname` typed into the VS Code terminal) and stops the server there.
- E2E env: `E2E_DIR` (work folder), `VSCODE_DIR` (VS Code install, default `%LOCALAPPDATA%\Programs\Microsoft VS Code`).
- E2E: `runCommand` presses Enter on the first fuzzy match ("View: Close Editor" can run "Close Editor Group"): close tabs with their ×. Don't await rendering in a hidden webview (pdf.js waits for animation frames, which hidden webviews don't get).
- LW viewer frames in E2E: `lwViewerFrame`/`lwScrollTo` (lib.mjs) drive `PDFViewerApplication` in the `viewer.html` frame; both LW viewers keep their webviews alive when hidden.

## Conventions
- Pure logic (notes, synctex, paths) has no `vscode` import so it is unit-tested directly; keep it that way.
- Webview ↔ host binary data: **send `ArrayBuffer`s, normalize with `toBytes()`** on receipt. A Node `Buffer` posted to a webview arrives as `{type:'Buffer',data:[…]}` (JSON) and breaks image decoding.
- Path comparisons go through `paths.ts` (drive-letter case, Windows case-insensitivity). Shell integration reports `C:\…`, VS Code uses `c:/…`.
- On the remote extension host, workspace and document URIs are plain `file:` URIs, with no `ssh-remote+alias` authority. `vscode.env.remoteName` gives only the remote type, and `os.hostname()` is a login node. Don't try to show the SSH alias.
- Notes describe positions as % of the exported region plus source pixels for images; dashed lines = guides; numbered marks = marks with notes.
- Write backslash-containing code with the Edit/Write tools (heredocs through Bash mangle `\` and Python writes CRLF here).
- Line endings LF.

## Settings (contributes.configuration, prefix `visualLink.`)
outputDirectory, insertIntoTerminal (claude/claudeOrActive/never; old booleans accepted), terminalNamePattern, insertTemplate (`${pngs} ${md} `), latestFile (`~/.visual-link/latest.md`), pathStyle (auto/relative/absolute), useAtMentions, maxExportSize, legend, includeCleanCopy, detailCrops (auto/always/never), synctex, retentionDays, openBeside, blankCanvasSize. No secrets. `CLAUDE_CONFIG_DIR` (if set in the extension host's env) relocates the skill like Claude Code does.

## Architecture decisions
- **Webview does rendering, host does files**: PDF.js and canvas export run in the (local) webview; the host (remote under SSH) reads source bytes and writes exports. Works the same locally and remotely.
- **Own annotator panel** instead of hooking into LaTeX Workshop's viewer DOM (not possible across extensions); we detect LW's custom editor / webview panel and open the same PDF + page.
- **SyncTeX parsed in TS** (no `synctex` binary on the remote needed). Reverse search = smallest containing hbox, refined by children; `lineOk` skips non-content lines; `snapToContent`; `approx` flag when the point is outside any box. ≥ 90% agreement with the synctex CLI on the fixture.
- **One page from a viewer**: from LW's viewer (or a `.tex` line → SyncTeX), the annotator shows and exports only the page in view, numbered from 1. Other pages keep their marks; the page box switches. From the Explorer: all pages + thumbnails, as before.
  - LW 10.x has no API and its viewer state has **no page number**: `{scale (pdf.js currentScaleValue), scrollTop, scrollMode, spreadMode, sidebarView}`, uploaded on 'scrollend' only (none until the first scroll → page 1).
  - `lwviewer.ts` finds LW's loaded `out/src/preview/viewer/pdfviewermanager.js` in `require.cache` (same extension host; never `require()` a second copy) → `getPanels(uri)` → the visible/active panel's `.state`.
  - The webview computes the page (`shared/viewerpage.ts`): LW's pdf.js always uses `removePageBorders` → pages 10 px apart from y = 0, height `floor(pt × scale × 4/3)`; presets (`auto` = min(1.25, width fit)…) use this panel's size (same editor group), minus a native scrollbar and LW's 230 px sidebar when open. Spreads and horizontal/wrapped/page scrolling aren't followed (→ all pages).
- **Sizes per kind** (`SizeKind` in editor.ts): line width, highlighter width and text size are separate S/M/L/XL choices. Defaults: lines S, highlighter M (covers a text line), text M. The size buttons show the current tool's kind.
- Exports go to `<project root>/.visual-link/` (inside Claude's working dir → no permission prompt) with a `.gitignore` of `*`.
- Terminal insert = clipboard + `workbench.action.terminal.paste` (bracketed paste in Claude Code), fallback `sendText(…, false)`. It never presses Enter, and pastes only into a terminal detected as running `claude`. An arbitrary active terminal would get paths relative to the wrong cwd.
- **Claude Code outside VS Code** (MobaXterm/tmux on any login node):
  - The clipboard gets absolute, realpath'd `@` paths. Claude Code records its cwd as the physical path (`/global/cfs/...`, not `~/WORK/...`), so reads stay inside the working dir.
  - Every export also writes `latest.md`, and the `/vl` skill reads it.
  - The skill uses Read + `allowed-tools: Read(~/…latest.md), Read(//**/.visual-link/**)`, not `!cat` injection: a failed permission check on an injected command aborts the whole skill.
  - Docs: personal skills live in `~/.claude/skills/<name>/SKILL.md`; `.claude/commands/` is the older format.

## Status
- Working and E2E-verified on Windows VS Code 1.149: image preview button, LW PDF editor button, LW viewer-tab button, `.tex` cursor → page, SyncTeX notes, export files, terminal targeting (terminal running `claude`), relative `@` references, external-terminal flow (no paste, absolute clipboard paths, latest.md, /vl skill install via the offer → modal → SKILL.md).
- Not verified: `/vl` inside a live Claude Code session (no Claude Code runs were made on the user's account).
- Remote-SSH E2E-verified (Windows client → an HPC login node):
  - Install via the Extensions view's "Install in SSH: host" button (no `code` CLI); extension host runs remotely; exports + SyncTeX on the remote.
  - External-terminal flow: nothing pasted into VS Code's bash; the local clipboard gets `@/abs/...` remote paths; `latest.md` written on the remote; files readable from another login node.
  - The `/vl` dialog targets the remote home (dismissed in the test, never written).
  - Earlier run, before the claudeOrActive change: paste into a remote terminal running `claude`.
- v0.1.1 page in view, E2E-verified locally and over Remote-SSH (LW 10.20.1 in the test server):
  - LW editor at the top → page 1; scrolled → that page only (new panel and open panel); LW "View LaTeX PDF" tab in a half-width split → right page.
  - On a copy of a real 35-page A4 paper (`VL_REMOTE_PAPER`): auto zoom at page 12 → p12; page-width at page 8 → p8. The model reproduces LW's scrollTop exactly (11 × 1098 px).
  - Not yet verified in a real (non-test) window.
- README demo (`docs/demo.gif`, `docs/demo.mp4`) recorded with `test/e2e/demo.mjs` from v0.1.1.
- Not verified: whether Claude Code attaches `@….png` as an image (undocumented); the notes always list PNG paths so Claude can open them with Read.
- Not supported: annotating inside other extensions' webviews directly (we open our own panel); Office docs (use screenshot → "Annotate Image from Clipboard").
