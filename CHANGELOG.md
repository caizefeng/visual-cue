# Changelog

## 0.1.1 — 2026-12-07

- Annotating a PDF from LaTeX Workshop's viewer, or from a `.tex` line, opens only the page you were looking at, and only that page is exported. LaTeX Workshop doesn't report a page number, so Visual Link works it out from the viewer's zoom and scroll position. If the guess is wrong, type the page number in the toolbar. From the Explorer, the annotator shows all pages with thumbnails, as before.
- The annotator's tab shows the page: `✎ paper.pdf · p. 12`.
- Lines are thin (S) by default. Line width, highlighter width and text size are now set separately; the highlighter and text stay at M.

## 0.1.0 — 2026-12-07

First release.

- Annotator for images (PNG, JPEG, GIF, WebP, BMP, SVG, AVIF), PDFs (multi-page, rendered with PDF.js) and blank sketch canvases, including pasted screenshots.
- Tools: box, ellipse, arrow, double arrow, line/guide (dashed), Move (box + target), freehand pen, highlighter, text label, comment box with pointer, numbered pin, placed image, crop to an export region.
- Export writes an annotated PNG per page (with a numbered legend), optional clean copy and full-resolution detail crops, and a Markdown notes file that describes every mark in words and coordinates.
- For LaTeX-compiled PDFs with SyncTeX, each mark is mapped to its `.tex` file and line, and boxes around figures to the `\includegraphics` file.
- The export reference (`@`-mentions) is copied to the clipboard and pasted into a VS Code terminal running `claude` (detected via shell integration or its name). Other terminals are left alone. Without a `claude` terminal in VS Code (Claude Code in MobaXterm, tmux…), paths are absolute and symlink-resolved.
- `/vl` Claude Code skill (command **Add /vl Skill to Claude Code**): every export writes `~/.visual-link/latest.md`, and `/vl` in any Claude Code session on that host opens the latest export.
- Runs where the files are (`extensionKind: workspace`): in Remote-SSH windows install it with **Install in SSH: ‹host›**.
- Toolbar button on images, PDFs and the LaTeX Workshop PDF viewer; "Annotate compiled PDF page at cursor" from a `.tex` file.
- Works over Remote-SSH: files are read and written on the remote machine; the drawing UI runs locally.
- Marks are kept per file and can be restored when the file is opened again.
