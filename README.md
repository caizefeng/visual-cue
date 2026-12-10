# Visual Cue — sketch & annotate figures for Claude Code

**A bridge for reviewing papers between LaTeX Workshop and Claude Code, locally or remotely.**

Describing figure edits in plain text is slow ("move panel (c) a bit to the right so its left edge lines up with (a), and make the legend smaller…"). Visual Cue lets you **draw** what you mean on top of an image, a PDF page (including the LaTeX Workshop viewer) or a blank canvas, then hands Claude Code an annotated PNG plus a Markdown notes file that spells out every mark in words and coordinates.

![Demo: in LaTeX Workshop's PDF viewer, click ✎; Visual Cue opens that page; draw a box, an arrow and a highlight, each with a note; Export for Claude pastes the marked-up page and its notes into Claude Code; Claude Code edits the figure script and the LaTeX source and rebuilds; LaTeX Workshop shows the new PDF](docs/demo.gif)

```
open figure / PDF ──▶ click ✎ (or Ctrl+Alt+A) ──▶ draw boxes, arrows, notes ──▶ Ctrl+Enter
        ──▶ .visual-cue/fig5_20261207-153000.png + .md written next to your project
        ──▶ "@…/fig5_….png @…/fig5_….md " pasted into Claude Code (or on the clipboard, or via /cue)
```

It works over **Remote-SSH**: files are read and written on the remote machine where Claude Code runs; only the drawing UI runs locally. Claude Code can run in VS Code's terminal or anywhere else (MobaXterm, tmux, another terminal emulator).

## Install

1. In VS Code's **Extensions** view (`Ctrl+Shift+X`), search for **Visual Cue** and click **Install**. It is on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=caizefeng18.visual-cue) as `caizefeng18.visual-cue`.
2. For a Remote-SSH host: open a window connected to it, find **Visual Cue** in the Extensions view and click **Install in SSH: ‹host›**. VS Code installs it in the VS Code Server that Remote-SSH runs on that host (in `~/.vscode-server`). Nothing needs to be installed on the host by hand, and no `code` command is needed.

The extension must run where your files are: SyncTeX and the `.tex` → PDF lookup read files directly. In an SSH window, VS Code only runs it once it is installed on that host.

VS Code keeps it up to date, on each SSH host too: a host's copy is updated while a window is connected to it. By default an update installs 12 hours after a release; set `extensions.autoUpdateDelay` to `0` to get it right away.

Every release's `.vsix` is also on the [Releases](https://github.com/caizefeng/visual-link/releases) page, for machines that can't reach the Marketplace (Extensions view → `…` menu → **Install from VSIX…**).

### Coming from Visual Link

Until 0.1.3 this extension was called Visual Link and was installed from `.vsix` files.
- Uninstall Visual Link first, locally and on each SSH host. Its extension ID is different, so VS Code would run both.
- Settings you set under the old names (`visualLink.*`) still apply until you set the `visualCue.*` ones.
- New exports go to `.visual-cue/`. You can delete old `.visual-link/` folders.
- The Claude Code skill is now `/cue`. **Add /cue Skill to Claude Code** removes the old `/vl` skill.
- Annotation sessions saved for Restore don't carry over: VS Code keeps them per extension ID.

## Opening the annotator

| From | How |
| --- | --- |
| An image or PDF tab (built-in image preview, LaTeX Workshop viewer, vscode-pdf) | ✎ button in the editor title bar, or `Ctrl+Alt+A` (`Cmd+Alt+A` on macOS) |
| The Explorer | right-click an image/PDF → **Annotate with Visual Cue** |
| A `.tex` file | right-click → **Annotate Compiled PDF Page at Cursor (SyncTeX)** — opens the compiled PDF at the page showing the cursor line |
| Anywhere | Command Palette → **Visual Cue: New Sketch (Blank Canvas)** / **Annotate Image from Clipboard (Screenshot)** / **Annotate Image or PDF File…** |

From LaTeX Workshop's viewer, or from a `.tex` line, the annotator opens only the page you were looking at, and only that page is exported. LaTeX Workshop doesn't report a page number, so Visual Cue works it out from the viewer's zoom and scroll position: the page that fills most of the view. If the guess is wrong, type the page number in the toolbar. From the Explorer, the annotator shows all pages with thumbnails, and exports every page you marked.

Other commands: **Add /cue Skill to Claude Code**, **Insert Last Export into Terminal**, **Reveal Output Folder**.

For any other document (Word, slides, a web page…), take a screenshot (`Win+Shift+S`, `Cmd+Shift+4`) and use **Annotate Image from Clipboard**, then paste with `Ctrl+V`.

## Tools

| Key | Tool | Use it for |
| --- | --- | --- |
| `V` | Select | select, drag, resize (handles), restyle marks |
| `R` | Box | "this region"; Enter adds a note |
| `A` | Arrow | point at something / show a direction |
| `M` | **Move** | box something, then click where it should go — the notes say "move by 3.6 % right and 1.4 % down (80 px, 20 px)" |
| `L` | Line | with **dashed** style: alignment guides ("align these to this line") |
| `D` | Double arrow | spacing / dimension ("make this gap smaller") |
| `P` / `H` | Pen / Highlighter | freehand loops, highlight text in a PDF |
| `O` | Ellipse | circle something |
| `T` | Text | write labels directly on the canvas (sketches) |
| `C` | Comment box | a boxed comment with a pointer to a spot |
| `N` | Pin | numbered pin with a note |
| `X` | Crop | export only a region |

Colours `1`–`8`, dashed toggle in the toolbar. Sizes S–XL (`[` `]`) are kept separately for lines, the highlighter and text: lines start thin (S), the highlighter and text at M. `Enter` or double-click adds a note to the selected mark — marks with notes get numbers that appear in the image legend and in the notes file. `Ctrl+Z` / `Ctrl+Shift+Z` undo/redo, `Space`-drag or middle-drag to pan, `Ctrl`+wheel to zoom, `0` to fit, `PageUp`/`PageDown` for PDF pages. While a drawing tool is active, style buttons set the style of the next mark; hold `Ctrl` (or press `V`) to adjust existing marks.

Type an overall request in the **Request** box (optional) and press **Export for Claude** (`Ctrl+Enter`).

## What Claude gets

For each annotated image/page:

- `<name>_<timestamp>.png` — the image with your marks and a numbered legend (longest side ≤ 2000 px by default).
- `<name>_<timestamp>.md` — the notes: what the image is (edit of an existing figure vs. new sketch), your request, and every mark described with positions as percentages of the image and, for images, source-pixel coordinates. Text under highlights/boxes on PDFs is extracted.
- For LaTeX PDFs with a `.synctex.gz` next to them: the `.tex` file and line under each mark (`LaTeX source: sections/results.tex:120–121`) and, for boxes around figures, the `\includegraphics` file (`Figure file: figures/fig5.pdf`).
- Optional: `_clean.png` (same region without marks) and `_d1.png`, `_d2.png`… full-resolution detail crops around marks on large figures.

The reference (by default `@<png> @<md> `) is always copied to the clipboard. If a VS Code terminal is running `claude`, it is also pasted at its prompt, without pressing Enter. That terminal is detected through VS Code shell integration, so it works even when the terminal is called "bash". Add your instruction and press Enter. Paths are relative to that terminal's folder. When Claude Code isn't running in VS Code, they are absolute, with symlinks resolved, so they work from any terminal and any login node.

Files go to `.visual-cue/` in the project root: the Claude terminal's working directory when VS Code knows it, otherwise the nearest folder with `.git`, `CLAUDE.md` or `.claude`. That's normally the folder where you start `claude`. A `.gitignore` inside keeps them out of git; exports older than 30 days are deleted.

Your marks are remembered per file: reopening the annotator on the same file offers to restore them.

### Notes on Claude Code

- `@file.md` puts the notes into your message; Claude Code accepts relative and absolute `@` paths. Claude Code (2.1.339) does not attach `@….png` as an image, but nothing is lost: the notes give the PNG path(s), and Claude opens them with its Read tool, which reads images (the demo above shows this). To send only the notes, set `visualCue.insertTemplate` to `${md} `.
- Exports go inside the project root, so Claude can read them without a permission prompt. An `outputDirectory` outside the folder where you started `claude` triggers a prompt.
- Optionally, tell Claude about the convention once in the paper project's `CLAUDE.md`:

  ```markdown
  ## Visual Cue annotations
  Files in `.visual-cue/` are my annotated figures/pages. When I mention one, read the `.md` notes and
  open the `.png` (and any `_d*.png` detail crops) before editing. Numbered marks in the image match the
  numbered notes; "LaTeX source" lines point at the .tex lines to change. Never commit `.visual-cue/`.
  ```

## Claude Code in another terminal (MobaXterm, tmux, …)

VS Code can't type into a terminal it doesn't own, so there are two ways to hand over an export:

- **Paste.** After **Export for Claude**, the reference is on your (local) clipboard, e.g. `@/global/cfs/…/paper/.visual-cue/fig5_20261207-153000.png @/…/fig5_20261207-153000.md `. Paste it at the Claude prompt (MobaXterm: right-click or `Shift+Insert`), add your instruction, press Enter.
- **`/cue`.** Run **Visual Cue: Add /cue Skill to Claude Code** once, from a window connected to the host where Claude Code runs. It writes `~/.claude/skills/cue/SKILL.md` there, after asking. From then on, typing `/cue` (or `/cue make panel b match panel a`) in any Claude Code session on that host opens your latest export. Every export overwrites `~/.visual-cue/latest.md` (setting `visualCue.latestFile`), which the skill reads; no clipboard needed. The first export made without a `claude` terminal in VS Code offers to set this up.

Nothing is pasted into VS Code terminals that aren't running `claude` (setting `visualCue.insertIntoTerminal`).

## Settings

| Setting | Default | |
| --- | --- | --- |
| `visualCue.outputDirectory` | `.visual-cue` | relative to the project root, or absolute / `~/…` |
| `visualCue.insertIntoTerminal` | `claude` | paste into a VS Code terminal running Claude Code; `claudeOrActive` also falls back to the active terminal; `never` only copies to the clipboard |
| `visualCue.terminalNamePattern` | `claude` | regex for the Claude terminal's running command or name |
| `visualCue.insertTemplate` | `${pngs} ${md} ` | also `${png}`, `${source}`, `${pages}` |
| `visualCue.latestFile` | `~/.visual-cue/latest.md` | copy of the latest notes for `/cue` (on the host with the files); empty: off |
| `visualCue.pathStyle` | `auto` | `relative` / `absolute` paths |
| `visualCue.useAtMentions` | `true` | write paths as `@` mentions |
| `visualCue.maxExportSize` | `2000` | longest side of exported images (px) |
| `visualCue.legend` | `true` | numbered legend inside the image |
| `visualCue.includeCleanCopy` | `false` | also export the region without marks |
| `visualCue.detailCrops` | `auto` | full-resolution crops around marks on large figures |
| `visualCue.synctex` | `true` | map marks on LaTeX PDFs to source lines |
| `visualCue.retentionDays` | `30` | delete old exports (`0` keeps them) |
| `visualCue.openBeside` | `false` | open the annotator beside the current editor |
| `visualCue.blankCanvasSize` | `1600x1000` | size of new sketches |

## Remote-SSH

Install it for the host as described in [Install](#install). The extension then runs on the remote machine, in the VS Code Server that Remote-SSH starts there. Exported files land next to your remote project, where Claude Code can read them. PDF rendering and drawing happen in the local webview. Clipboard copies go to your local clipboard, ready to paste into MobaXterm or any other local terminal; `/cue` and `latest.md` live on the remote host.

## Privacy

Everything stays in VS Code and the files it writes. The extension makes no network requests.

## Development

```bash
npm install
npm run build        # dist/extension.js, media/webview.js, media/pdfjs/
npm run typecheck
npm run test:unit    # notes builder, SyncTeX parser, path helpers
node test/webview/run.mjs all   # drives the annotator UI in Edge/Chrome, writes test-results/webview/
npm run package      # dist-vsix/visual-cue-<version>.vsix
node test/e2e/vscode.mjs        # real VS Code (isolated profile): buttons, export, SyncTeX, terminal
VL_REMOTE_HOST=myhost VL_REMOTE_DIR=/scratch/me/vl-e2e node test/e2e/remote.mjs   # same over Remote-SSH
node test/e2e/demo.mjs          # re-record docs/demo.gif + docs/demo.mp4 (needs ffmpeg, LaTeX Workshop, a logged-in Claude Code, pdflatex and matplotlib)
```

The E2E tests use separate user-data and extensions folders; the remote test installs its own VS Code server under `VL_REMOTE_DIR` (`remote.SSH.serverInstallPath`), so neither touches your normal setup.

Install a build with **Install from VSIX…** in the Extensions view, or with `code --install-extension dist-vsix/visual-cue-<version>.vsix` from a local shell.

Releases: bump the version in `package.json` and add a `CHANGELOG.md` entry, then publish a GitHub release `v<version>`. The [Publish workflow](.github/workflows/publish.yml) checks the tag against `package.json`, runs the type check and unit tests, attaches the `.vsix` to the release and publishes it to the Marketplace. It signs in with Marketplace Trusted Publishing, so there is no token to store.

## License

MIT. Bundles [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0).
