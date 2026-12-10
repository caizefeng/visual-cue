# Visual Cue — CLAUDE.md

VS Code extension: sketch on / annotate images, PDF pages (incl. LaTeX Workshop's viewer) and blank canvases, then export an annotated PNG + Markdown notes and hand `@png @md` to Claude Code. It pastes into a VS Code terminal running `claude`; otherwise it copies to the clipboard, and `/cue` works in MobaXterm/tmux. Built for paper writing with Claude Code, locally and over Remote-SSH.

The main user runs Claude Code in **MobaXterm**, not VS Code's terminal, and uses VS Code only through Remote-SSH. Never assume a `code` CLI on the remote; give UI-only instructions.

## Tech stack
- TypeScript (TS 7 `tsc`, `module: node16`), bundled with esbuild 0.28 → `dist/extension.js` (CJS, Node) and `media/webview.js` / `media/webview.css` (browser IIFE).
- VS Code API `^1.93.0`; `extensionKind: ["workspace"]`: it must run where the files are, since synctex.ts/target.ts use Node `fs`. A local-only install would otherwise run half-broken in SSH windows; now VS Code offers "Install in SSH: host". Activation is `onStartupFinished` (needed to track terminal commands) plus commands.
- pdfjs-dist 6.5 (copied to `media/pdfjs/` at build) renders PDFs and extracts text **in the webview**.
- No runtime dependencies. Dev: @vscode/vsce, playwright-core (UI + E2E tests driving Edge / VS Code over CDP).
- Local toolchain lives in `.tools/node` (portable Node 24): `export PATH="$PWD/.tools/node:$PATH"` in Git Bash.
- The demo recorder also needs `.tools/tinytex` (TinyTeX-1 for Windows: the `.exe` from github.com/rstudio/tinytex-releases is a 7-Zip archive, `7z x` it and rename `TinyTeX` → `tinytex`; ~300 MB) and `.tools/demo-py` (`python -m venv .tools/demo-py` + `pip install matplotlib numpy`; ~150 MB). This machine has no TeX or matplotlib otherwise. Local pdflatex lays the demo paper out exactly like the committed PDF (only the page-1 footnote asterisk differs: a bitmap TS1 glyph, no cm-super). TinyTeX also has the `synctex` CLI (`tlmgr install synctex`), used for the fixture's reference.

## Repo structure
- `src/` extension host
  - `extension.ts` commands, output channel, retention cleanup, public API `{openTarget, lastExport}`
  - `target.ts` what to annotate: active tab (image preview, LW PDF editor `latex-workshop-pdf-hook`, LW viewer webview `latex-workshop-pdf`, vscode-pdf), `.tex` cursor → SyncTeX forward → PDF page, QuickPick fallback
  - `lwviewer.ts` LW viewer's zoom + scroll offset for a PDF (read from LW's already loaded `pdfviewermanager.js` in `require.cache`; see Architecture)
  - `panel.ts` `AnnotatorPanel` webview (CSP + nonce), sessions in workspaceState, export (PNGs, notes, terminal insert), SyncTeX lookups for marks
  - `notes.ts` (pure) builds the Markdown notes; `paths.ts` (pure) path containment / relative paths; `synctex.ts` (pure-ish) parser, reverse/forward search, `\includegraphics` lookup
  - `output.ts` output dir resolution, `.gitignore`, display paths (absolute ones realpath'd), retention; `terminal.ts` Claude terminal detection (running `claude` via shell-integration events → name), modes `claude`/`claudeOrActive`/`never`, paste insert
  - `handoff.ts` (pure) `latest.md` + `/cue` SKILL.md builders; `claude.ts` writes the pointer, installs `~/.claude/skills/cue/SKILL.md` (respects `CLAUDE_CONFIG_DIR`)
  - `config.ts` `settings()`: the `visualCue.*` configuration. Read settings through it, never `getConfiguration` directly.
- `shared/` used by both sides: `protocol.ts` message types, `bytes.ts` binary transfer helpers, `viewerpage.ts` (pure) page in view of a pdf.js viewer from zoom + scrollTop
- `webview/src/` annotator UI: `app.ts` (state, messages, sidebar), `editor.ts` (tools, selection, handles), `model.ts` (marks, undo, restore; no DOM, unit-tested), `render.ts`/`exporter.ts` (SVG + canvas export, legend, crops), `pdf.ts`, `text.ts`, `geom.ts`, `icons.ts`, `style.css`
- `test/unit/` node:test (notes, synctex, paths, handoff, viewerpage, model); `test/webview/run.mjs` Playwright harness (annotator in Edge with a mocked host); `test/e2e/` real VS Code (`vscode.mjs` local, `remote.mjs` Remote-SSH, `demo.mjs` README video recorder, `lib.mjs` helpers); `test/fixtures/` LaTeX test doc (2 letter pages) + SyncTeX + CLI reference (see Fixture rebuild); `test/fixtures/demo/` demo paper (synthetic data; `make_figure.py`, built PDF + SyncTeX with neutral paths)
- `docs/` README demo: `demo.gif` (shown inline) and `demo.mp4`
- `media/` icons (toolbar svgs, icon.png) + build output; `dist-vsix/` packaged VSIX
- `.github/workflows/publish.yml` builds each GitHub release, attaches its VSIX and publishes it to the Marketplace (see Commands)

## Commands
```bash
export PATH="$PWD/.tools/node:$PATH"      # Git Bash on this machine
npm run build          # dev build (sourcemaps)
npm run typecheck      # host + webview tsconfigs
npm run test:unit      # esbuild --tests → node --test out-test/*.test.js
node test/webview/run.mjs all             # UI scenarios: image restore pdf single blank paste sidebar sidebarPdf editing tools restorePdf restoreLate (+ layout alone) → test-results/webview/
npm run package        # production build + vsce → dist-vsix/visual-cue-<ver>.vsix
node test/e2e/vscode.mjs [--keep]         # isolated real VS Code (needs package first; copies local LaTeX Workshop if installed)
VC_REMOTE_HOST=host VC_REMOTE_DIR=/abs/scratch node test/e2e/remote.mjs [--keep]   # Remote-SSH E2E
node test/e2e/demo.mjs [--check] [--keep] [--no-encode | --encode-only]   # re-record docs/demo.gif + demo.mp4 (ffmpeg, local LW, logged-in claude, .tools/tinytex + demo-py)
```
- Repo: https://github.com/caizefeng/visual-cue (public). `MEMORY.md` is gitignored (a local task log with the developer's cluster details); keep cluster paths, hosts and paper names out of committed files and fixtures.
- Name: **Visual Cue** (`caizefeng18.visual-cue`) since 0.2.0.
  - The user asked on 2026-12-09 for no trace of the extension's first name in code or docs, since nobody else used it. So there is no compatibility code, upgrade note or mention of it; don't bring any back.
  - 0.1.x were GitHub/VSIX-only, under the first name. The Marketplace's spam filter rejected 0.1.3 ("Your extension has suspicious content"); after the rename, 0.2.0 was accepted.
  - VS Code keeps state per extension ID, so saved sessions don't carry over between IDs.
  - The repo was renamed the same day. GitHub redirects the old URLs as long as no new repo takes the old name.
- Release:
  - Bump the version in `package.json` and both root entries of `package-lock.json`, add a CHANGELOG entry, commit, push.
  - Publish a GitHub release `vX.Y.Z` at that commit. There is no `gh` here: use the REST API with the Git Credential Manager token (`git credential fill`, never printed).
  - `publish.yml` runs on ubuntu: tag = version check, typecheck, unit tests, package. It attaches the VSIX to the release (don't upload one by hand), then runs `vsce publish --oidc --skip-duplicate`.
  - A manual run (workflow_dispatch) only builds and tests. A GitHub pre-release gets the VSIX but isn't published to the Marketplace.
  - Marketplace auth is Trusted Publishing: the publisher's policy names owner `caizefeng`, repo `visual-cue`, workflow `publish.yml` and no environment. Renaming the file or the repo breaks publishing until the policy is updated (publisher page → Trusted Publishing; only the user can).
  - A 503 from the OIDC token exchange is a Marketplace outage: rerun the failed jobs (`POST …/actions/runs/<id>/rerun-failed-jobs`).
  - The spam filter rejects at upload with no reason given. Only support (VSMarketplace@microsoft.com) can say why. Words that trip it in names and descriptions, from public reports: "LINK" (2022 warez spam), "free", blocked URL shorteners.
- Demo recorder: the window is forced to 1x (`--force-device-scale-factor=1`) and sized to 1360x850 with Win32 `MoveWindow`; cursor and captions are DOM overlays in the workbench; frames come from CDP `Page.startScreencast` (it includes webview iframes). The take fails if the window changes size (someone clicked or maximized it). The demo paper goes to `<work folder>\paper` (`%TEMP%\visual-cue-demo\paper`). Claude Code's header shows its path with the home folder shortened to `~` (`~\AppData\Local\Temp\visual-cue-demo\paper`, no username; 2.1.341). Never put work folders at a drive root (the user's rule; takes before 2026-12-09 used folders at `C:\`).
- Fixture rebuild (`test/fixtures/latex`, last 2026-12-09 for the caption rename, TeX Live 2026): build `test.tex` twice with `pdflatex -synctex=1` in a temp copy (`SOURCE_DATE_EPOCH` fixes the dates). Rewrite the SyncTeX paths to `/work/paper/./` and `/opt/texlive/<year>/texmf-dist/`: no local path may stay, it holds the username. Then regenerate `synctex_reference.txt` (`page x y file:line`) at the same 96 points with `synctex edit -o p:x:y:test.pdf`. The 2025 → 2026 rebuild left the layout identical: 1276 grid points and the 35 lines' boxes all matched. TeX Live 2026's CLI answers 8 points left of the figure with line 18 where 2025's gave 19.
- Demo recorder, Claude Code part: real `claude` runs in the demo's VS Code terminal (panel on the right, 660 px) and makes the edits.
  - encode() fast-forwards Claude's thinking and processing time between the `fastStart` and `fastEnd` marks in frames.json.
  - Timing comes from the session transcript (`WORK/claude-session.jsonl`; its wall-clock timestamps match the frame times). Each tool call, result or reply gets real time: `HOLD_DIFF` 3 s for Edit/Write diffs, `HOLD_LINE` 0.8 s for other tool lines, 1.2–4 s for text.
  - Idle gaps ≥ `FF_MIN` 1.5 s play up to `FF_SPEED` 8× faster, but last at least 0.6 s, under a "▶▶ fast-forward" badge (ffmpeg `drawtext`). The badge uses Segoe UI Symbol: Segoe UI Bold has no ▶.
  - With no transcript, everything plays in real time. `--encode-only` re-encodes a kept take after tuning these.
  - The demo project's `CLAUDE.md` gives the build commands and asks for Edit-tool changes. Without that, Claude may apply everything in one Python script, and the video shows no diffs. No demo file may describe the figure's flaws: Claude must learn them from the marks. An earlier `make_figure.py` docstring did, and Claude deleted it on camera.
  - The same `CLAUDE.md` asks for relative paths, without `cd`. Claude Code shows shell commands as written. In the temp folder's first take, Claude ran `cd "C:/Users/<name>/…/paper" && …`, which showed the username.
    - Read, Edit and Grep calls show relative paths or none.
    - After the take, `homeShown` checks the shell commands and replies in the transcript for the home folder. If it finds it, the take fails without encoding; the frames are kept for `--encode-only`.
  - Mode: `defaultMode: 'acceptEdits'` (footer "accept edits on"). `autoModeOptInDismissed` is pre-seeded, and `startClaude` also presses Esc on the "Make auto mode your default?" dialog. Ready = an empty `❯` input line, stable for 2 s.
  - Isolated: `CLAUDE_CONFIG_DIR` in the work folder, auth via `CLAUDE_CODE_OAUTH_TOKEN` = the current access token from `~/.claude/.credentials.json` (needs ≥ 25 min left). Never copy the credentials file: a second instance refreshing would rotate the refresh token and log out the real one. The header then shows "Opus 5.5 · Claude API", no account name.
  - Pre-seeded `.claude.json` (`hasCompletedOnboarding`, `hasSeenAutoDefaultNotice`, `lastClawdEntranceVersion`, project trust) → no first-run screens; `settings.json` allows Bash/Edit/Write and has a Stop hook (`echo stop >> "$VC_DEMO_EVENTS"`, runs in Git Bash) that ends the wait.
  - On Windows, Claude Code's Bash tool starts from the registry PATH (+ `~/.bashrc`), not the PATH it inherits: a SessionStart hook appends `export PATH="<.tools dirs>:$PATH"` to `$CLAUDE_ENV_FILE` (sourced before each command). Without it the take's Claude finds no python/pdflatex.
  - `CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1`, or Claude Code installs its extension into the real VS Code via `code`. Also off: claude.ai MCP servers, auto memory, feedback survey, nonessential traffic.
  - The terminal is `powershell -NoProfile` (the user's profile runs `conda init`: "(base)" prompt, conda Python first on PATH) and dot-sources VS Code's `shellIntegration.ps1` itself, so Visual Cue still sees `claude` running. Its prompt is only `PS paper>` (defined before the script, which wraps it). The full temp path holds the username, and in the panel's default width it wrapped, so the one-line prompt check missed it.
  - `--check` stops after starting Claude Code and saves `preroll.png`/`preroll.txt` (no prompt, no tokens).
  - Instruction files: in a folder under the home folder, Claude Code also loads the CLAUDE.md files of the folders above it. That includes `~/.claude/CLAUDE.md`, the user's own global instructions, as a "Project" file even with `CLAUDE_CONFIG_DIR` set (verified with 2.1.341).
    - The take's `settings.json` sets `claudeMdExcludes`: globs on absolute paths with `/`, both drive-letter cases, `**/.claude/CLAUDE.md`.
    - Before VS Code starts, `checkInstructionFiles` runs `claude -p "/context all"` (a local command, no model call). It runs on a copy of the config folder, so the take's has no extra session.
    - The recorder aborts unless the paper's `CLAUDE.md` is the only file listed.
- Quick Open can't find exports: `.visual-cue/.gitignore` (`*`) hides them from search. Open them from the Explorer ("Reveal Output Folder").
- Fresh VS Code profiles show an empty secondary side bar (Ctrl+Alt+B hides it) and, with LW installed, ask which PDF editor to use (`workbench.editorAssociations` `*.pdf` → `latex-workshop-pdf-hook`).
- In Git Bash, `/abs/...` env values get rewritten to Windows paths: `export MSYS2_ENV_CONV_EXCL=VC_REMOTE_DIR`.
- Launch remote windows with `--folder-uri=<uri>` as one argument (as two, Code.exe exits immediately on Windows).
- E2E windows pop up on the desktop and exports use the system clipboard (the scripts restore its text afterwards). Never run two E2E/harness runs at once: they share the clipboard.
- "Install in SSH" zips a local-only extension into `<user-data>/CachedExtensionVSIXs` and fails with ENOENT if that folder is missing. It always exists in a used profile, but not in a fresh test profile; remote.mjs creates it.
- Cluster cleanup: a `pkill -f` pattern must not match the shell running it (use `serve[r]`). remote.mjs records the server's node (`hostname` typed into the VS Code terminal) and stops the server there.
- E2E env: `E2E_DIR` (work folder), `VSCODE_DIR` (VS Code install, default `%LOCALAPPDATA%\Programs\Microsoft VS Code`).
- While VS Code's background updater waits for the user's running VS Code to restart (`CodeSetup-stable-*.exe /update` running; `new_Code.exe` and `updating_version` in the install folder), new instances never open a window. Test launches then fail with "timeout waiting for workbench window", and the profile's log folder stays empty. Restarting VS Code finishes the update.
- E2E: `runCommand` presses Enter on the first fuzzy match ("View: Close Editor" can run "Close Editor Group"): close tabs with their ×. Don't await rendering in a hidden webview (pdf.js waits for animation frames, which hidden webviews don't get).
- LW viewer frames in E2E: `lwViewerFrame`/`lwScrollTo` (lib.mjs) drive `PDFViewerApplication` in the `viewer.html` frame; both LW viewers keep their webviews alive when hidden.

## Conventions
- Pure logic (notes, synctex, paths) has no `vscode` import so it is unit-tested directly; keep it that way.
- Webview ↔ host binary data: **send `ArrayBuffer`s, normalize with `toBytes()`** on receipt. A Node `Buffer` posted to a webview arrives as `{type:'Buffer',data:[…]}` (JSON) and breaks image decoding.
- Marks list (`refreshList`): cards are kept per mark (keyed by page key, id and kind) and updated in place; never rebuild the list wholesale. A rebuild from a blur replaces the element under the pointer, so that click is lost. Skipping refreshes while the list has the focus left deleted marks' cards behind: a clicked × keeps the focus. Card handlers look their mark up by id (`doc.find`), because undo and restore replace the mark objects.
- Focus: closing the inline text editor or the note pop-up gives the canvas the keyboard only if the focus isn't going somewhere else (`Editor.refocus(next)`, `next` = the blur's `relatedTarget`). The pop-up closes on `focusout` to another control, and when another mark is selected. `closeOverlays()` finishes text and notes and also cancels a Move waiting for its target.
- VS Code turns Ctrl+Z / Ctrl+Y in a focused webview into `document.execCommand('undo' | 'redo')` in the webview, after our keydown handler has already run. `stopImmediatePropagation` doesn't prevent it. The browser's undo would also undo the last typing in any field (Request box, card notes), and that field's `input` event carries it into the doc. `App.hookHostUndo` overrides `document.execCommand`: in a text field the call goes through to the browser. Elsewhere it is skipped if a key undo ran in the last second (the echo, ~tens of ms later), and otherwise run as our undo (Edit menu). `app.hostUndo` counts the calls; the E2E test prints them. The Edge harness has no VS Code: its `editing` scenario calls `execCommand` itself.
- Undo snapshots cover restored pages not opened yet (`DocModel.pending`); `restoreSnapshot` rebuilds `pending`, and `numbering()` counts it, as the export does. Without that, an undo after opening such a page emptied it.
- Restore (`loadSession`) adds the saved marks to the ones already there. Ids and image keys already in use get new ones; Request and export-name text already typed is kept. Card handlers also look marks up by page (`doc.find(id, key)`).
- Undo first drops an unfinished gesture (`Editor.dropUnfinished`: a Move waiting for its target, a new empty text or comment box). The toolbar's Undo and Redo don't take the focus on mousedown, so that box is still open when the click arrives.
- A canvas press while a note or the inline text editor is open closes it and carries on as a drag (draw, move, pan). A plain click, with no movement, only closes it (`dismiss` in the drag state), so no stray mark appears.
- In Select mode the colour, size and dash buttons show the selected mark's own style (`App.styleTarget`, `sizeIndexOf`), and `[`, `]` and Dash step from it. Otherwise they show the presets for the next mark.
- `commitChange(mergeKey)`: commits with the same key within 1 s make one undo step (nudges). A commit that changed nothing pushes no step and doesn't save. `liveChanged` and card typing schedule saves, so a note being typed survives closing the tab.
- Saves leave out `blankBase` and `images` when they haven't changed (`sameBlobs` on `saveSession`), and the panel reuses the last ones it got (`lastBlobs`). They can be megabytes, and over Remote-SSH each save crosses the network twice.
- Controls that keep the focus (page box, canvas-size list) give it back to the canvas after use. Otherwise the next shortcut letter goes to them.
- Path comparisons go through `paths.ts` (drive-letter case, Windows case-insensitivity). Shell integration reports `C:\…`, VS Code uses `c:/…`.
- On the remote extension host, workspace and document URIs are plain `file:` URIs, with no `ssh-remote+alias` authority. `vscode.env.remoteName` gives only the remote type, and `os.hostname()` is a login node. Don't try to show the SSH alias.
- Notes describe positions as % of the exported region plus source pixels for images; dashed lines = guides; numbered marks = marks with notes.
- Write backslash-containing code with the Edit/Write tools (heredocs through Bash mangle `\` and Python writes CRLF here).
- Line endings LF.

## Settings (contributes.configuration, prefix `visualCue.`)
outputDirectory, insertIntoTerminal (claude/claudeOrActive/never; old booleans accepted), terminalNamePattern, insertTemplate (`${pngs} ${md} `), latestFile (`~/.visual-cue/latest.md`), pathStyle (auto/relative/absolute), useAtMentions, maxExportSize, legend, includeCleanCopy, detailCrops (auto/always/never), synctex, retentionDays, openBeside, blankCanvasSize. No secrets. `CLAUDE_CONFIG_DIR` (if set in the extension host's env) relocates the skill like Claude Code does.

## Architecture decisions
- **Webview does rendering, host does files**: PDF.js and canvas export run in the (local) webview; the host (remote under SSH) reads source bytes and writes exports. Works the same locally and remotely.
- **Own annotator panel** instead of hooking into LaTeX Workshop's viewer DOM (not possible across extensions); we detect LW's custom editor / webview panel and open the same PDF + page.
- **SyncTeX parsed in TS** (no `synctex` binary on the remote needed). Reverse search = smallest containing hbox, refined by children; `lineOk` skips non-content lines; `snapToContent`; `approx` flag when the point is outside any box. ≥ 90% agreement with the synctex CLI on the fixture.
- **One page from a viewer**: from LW's viewer (or a `.tex` line → SyncTeX), the annotator shows and exports only the page in view, numbered from 1. Other pages keep their marks; the page box switches. From the Explorer: all pages + thumbnails, as before.
  - LW 10.x has no API and its viewer state has **no page number**: `{scale (pdf.js currentScaleValue), scrollTop, scrollMode, spreadMode, sidebarView}`, uploaded on 'scrollend' only (none until the first scroll → page 1).
  - `lwviewer.ts` finds LW's loaded `out/src/preview/viewer/pdfviewermanager.js` in `require.cache` (same extension host; never `require()` a second copy) → `getPanels(uri)` → the visible/active panel's `.state`.
  - The webview computes the page (`shared/viewerpage.ts`): LW's pdf.js always uses `removePageBorders` → pages 10 px apart from y = 0, height `floor(pt × scale × 4/3)`; presets (`auto` = min(1.25, width fit)…) use this panel's size (same editor group), minus a native scrollbar and LW's 230 px sidebar when open. Spreads and horizontal/wrapped/page scrolling aren't followed (→ all pages).
- **Sizes per kind** (`SizeKind` in editor.ts): line width, highlighter width and text size are separate S/M/L/XL choices. Defaults: lines S, highlighter M (covers a text line), text M. The size buttons show the current tool's kind.
- Exports go to `<project root>/.visual-cue/` (inside Claude's working dir → no permission prompt) with a `.gitignore` of `*`.
- Terminal insert = clipboard + `workbench.action.terminal.paste` (bracketed paste in Claude Code), fallback `sendText(…, false)`. It never presses Enter, and pastes only into a terminal detected as running `claude`. An arbitrary active terminal would get paths relative to the wrong cwd.
- **Claude Code outside VS Code** (MobaXterm/tmux on any login node):
  - The clipboard gets absolute, realpath'd `@` paths. Claude Code records its cwd as the physical path (`/global/cfs/...`, not `~/WORK/...`), so reads stay inside the working dir.
  - Every export also writes `latest.md`, and the `/cue` skill reads it.
  - The skill uses Read + `allowed-tools: Read(~/…latest.md), Read(//**/.visual-cue/**)`, not `!cat` injection: a failed permission check on an injected command aborts the whole skill.
  - Docs: personal skills live in `~/.claude/skills/<name>/SKILL.md`; `.claude/commands/` is the older format.
- **Marketplace with Trusted Publishing**: VSIX installs never auto-update, and each SSH host keeps its own copy. VS Code updates a Marketplace copy everywhere, a host's copy while a window is connected to it. GitHub Actions signs in with OIDC instead of a PAT: Azure DevOps global PATs are being retired, and there is no secret to store.

## Status
- Working and E2E-verified on Windows VS Code 1.149: image preview button, LW PDF editor button, LW viewer-tab button, `.tex` cursor → page, SyncTeX notes, export files, terminal targeting (terminal running `claude`), relative `@` references, external-terminal flow (no paste, absolute clipboard paths, latest.md, /cue skill install via the offer → modal → SKILL.md).
- Not verified: `/cue` inside a live Claude Code session (no Claude Code runs were made on the user's account).
- Remote-SSH E2E-verified (Windows client → an HPC login node):
  - Install via the Extensions view's "Install in SSH: host" button (no `code` CLI); extension host runs remotely; exports + SyncTeX on the remote.
  - External-terminal flow: nothing pasted into VS Code's bash; the local clipboard gets `@/abs/...` remote paths; `latest.md` written on the remote; files readable from another login node.
  - The `/cue` dialog targets the remote home (dismissed in the test, never written).
  - Earlier run, before the claudeOrActive change: paste into a remote terminal running `claude`.
- v0.1.1 page in view, E2E-verified locally and over Remote-SSH (LW 10.20.1 in the test server):
  - LW editor at the top → page 1; scrolled → that page only (new panel and open panel); LW "View LaTeX PDF" tab in a half-width split → right page.
  - On a copy of a real 35-page A4 paper (`VC_REMOTE_PAPER`): auto zoom at page 12 → p12; page-width at page 8 → p8. The model reproduces LW's scrollTop exactly (11 × 1098 px).
  - Not yet verified in a real (non-test) window.
- README demo (`docs/demo.gif`, `docs/demo.mp4`) recorded with `test/e2e/demo.mjs`, last on 2026-12-09 with 0.2.1 in VS Code 1.150, from the temp folder (first take from v0.1.1). It runs 68 s; Claude's 24 s session is shown in 13 s, with idle time fast-forwarded. The README shows the GIF without a caption and no longer links the MP4. Claude Code's header shows `~\AppData\Local\Temp\visual-cue-demo\paper`; no frame shows the username. Flow:
  - Marks on p. 2 of the LW viewer → Export pastes `@png @md` into Claude Code (2.1.341, Opus 5.5) in a VS Code terminal.
  - Claude edits `make_figure.py` and `paper.tex` with diffs on screen and rebuilds; LW reloads the PDF.
  - In this take, Claude put panel (b)'s new legend below the plot, like (a)'s, instead of where the arrow points, and said why in its reply. Takes vary: the one before put it where the arrow pointed.
- Verified in the demo sessions (Claude Code 2.1.339, Windows): `@….md` is attached as a file, `@….png` is **not** attached. Claude opened the PNG with its Read tool as its first step. The notes always list the PNG paths, so this works; keep them there.
- v0.1.2 (2026-12-09): fixes to the Marks list, focus, undo, restore, the toolbar and saves (see CHANGELOG). The harness scenarios `sidebar`, `sidebarPdf`, `editing`, `tools`, `restorePdf` and `restoreLate` cover them with real clicks, and `paste` checks that saves send the screenshot once. `vscode.mjs` step [2a] checks the ×, Ctrl+Z and a Move cancelled by Ctrl+Z in a real VS Code webview, where VS Code's undo echo shows up. All pass: 28 unit tests, 12 harness scenarios plus `layout`, 39 E2E checks (VS Code 1.149, LW 10.20.1). Remote-SSH E2E not re-run for 0.1.2.
- v0.1.3 (2026-12-09): new publisher plus `publish.yml`. CI built, tested and attached the VSIX, and the OIDC sign-in worked, but the Marketplace rejected the upload as "suspicious content". GitHub-only.
- v0.2.0 (2026-12-09): renamed to Visual Cue (ID, commands, settings, `.visual-cue/`, `~/.visual-cue/latest.md`, `/cue`) to get past that filter. The same day the repo became `caizefeng/visual-cue` and the demo was re-recorded.
- v0.2.1 (2026-12-09): no extension changes. New repo links, re-recorded demo, test fixture caption "Visual Cue" (rebuilt PDF + SyncTeX + reference), the first name gone from test files. The user had switched the Trusted Publishing policy to `visual-cue` first. On the rebuilt fixture: unit tests 28/28, harness 12/12 scenarios (126 checks), and after VS Code updated to 1.150.0, all 40 E2E checks (0.2.1 VSIX, LW 10.20.1). The demo recorder's `--check` also passes on 1.150 (only the paper's CLAUDE.md loads; header `~\…\visual-cue-demo\paper`). Remote-SSH E2E not re-run.
- v0.2.2 (2026-12-09): every trace of the first name removed, at the user's request. They chose to keep the older GitHub releases (titles, notes, `.vsix` names) and the git history as they are.
  - Code: the old-settings fallback (`config.ts` is now just the `visualCue` configuration) and `claude.ts`'s removal of the old skill.
  - Tests: their E2E checks are gone, so the E2E now has 39 checks.
  - Docs: the README's upgrade notes, and the CHANGELOG mentions (older entries now use the current names).
- Not supported: annotating inside other extensions' webviews directly (we open our own panel); Office docs (use screenshot → "Annotate Image from Clipboard").
