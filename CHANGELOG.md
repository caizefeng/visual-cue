# Changelog

## 0.2.1 — 2026-12-09

No changes to the extension itself.

- The GitHub repository is now [caizefeng/visual-cue](https://github.com/caizefeng/visual-cue). Links to the old address keep working.
- The demo in the README is re-recorded under the new name.

## 0.2.0 — 2026-12-09

Visual Link is now **Visual Cue**. It is on the VS Code Marketplace as `caizefeng18.visual-cue`, so VS Code keeps it up to date, on Remote-SSH hosts too.

- Install it from the Extensions view (search for "Visual Cue"). Uninstall Visual Link first, locally and on each SSH host: the extension ID changed, so VS Code would run both.
- Commands and settings are now `visualCue.*`. Settings you set as `visualLink.*` still apply until you set the new ones.
- Exports go to `.visual-cue/`, and the copy of the latest notes to `~/.visual-cue/latest.md`. Old `.visual-link/` folders can be deleted.
- The Claude Code skill is now `/cue`. **Add /cue Skill to Claude Code** removes the `/vl` skill that Visual Link added, so it can't open an old export.
- Annotation sessions saved for Restore don't carry over: VS Code keeps them per extension ID.

## 0.1.3 — 2026-12-09

Prepared for the VS Code Marketplace, but the Marketplace's automatic screening rejected the upload, so this version is only on GitHub. 0.2.0 is the first Marketplace version, under the new name.

- The extension ID changed from `visual-link.visual-link` to `caizefeng18.visual-link`.
- Each GitHub release now gets its `.vsix` from GitHub Actions, built from the release's tag.

## 0.1.2 — 2026-12-09

Fixes for clicks that were lost or hit the wrong thing, for undo, and for slow saves in the annotator.

Marks list and notes:

- The × on a mark's card deleted the mark but left its card, and clicking × again did nothing. One click now removes both, for every kind of mark. On a multi-page PDF it no longer jumps to the mark's page first.
- After typing a note, the first click on another card (its note, ×, or title) was lost, and what you typed next went to the tool shortcuts. The same happened after typing a text label on the canvas.
- The first drag on the canvas while a note or text label was open only closed it. Now it also draws, moves or pans; a plain click still only closes it.
- The note pop-up stayed open when you clicked into a card. It now closes and keeps its note; clicking its own title no longer closes it. The mouse wheel over it scrolls the note instead of the canvas.
- A mark's number appeared one keystroke late while typing its first note.
- A text label emptied in its card stayed as an invisible label; it is now removed, as on the canvas.

Undo:

- In VS Code, Ctrl+Z on the canvas also undid the text typed last in the Request box or in a card's note, sometimes all of it. It now undoes only the last mark change. Ctrl+Z in a text field still undoes typing.
- Ctrl+Z or Undo while a Move waited for its target, or while a new text label or comment box was still empty, also undid the change before it. It now drops just that. Switching pages or exporting at that point drops it too.
- Restored marks on pages not opened yet were outside the undo history. Undoing a later change after opening such a page deleted them, and the autosave kept that. Undoing the restore left them in place. Their numbers on screen now also match the export.
- Holding an arrow key to nudge a mark made one undo step per key repeat, and could push all older steps out of the history. A burst of nudges is now one step.

Restore:

- Clicking Restore after you had started marking replaced your marks, and the Request and export name you had typed. The old marks are now added to yours, and your text is kept.
- A restored mark could share an id with one of yours: × on its card then deleted yours. Restored marks now get new ids where needed.
- Pasting a new screenshot hides the offer, since its marks belong to another picture.

Toolbar and keys:

- Delete or the trash right after drawing or moving the export region (crop) deleted the mark drawn before it. They now remove the region. A slip of a few pixels with the crop tool no longer removes it.
- In Select mode the colour, size and dash buttons now show the selected mark's style. `[` and `]` step from its size: an L box went to M when the preset was S. Dash on a dashed line makes it solid with one click; it took two.
- After picking a canvas size, the next shortcut changed the size again (A picked "A4 portrait"). The page box had the same problem: after Enter, letters and Delete edited the box. Both now give the keys back to the canvas. An invalid page number now shows the current page again.
- Text typed into the Request box while a file was loading was missing from the export, and the focus jumped to the canvas mid-word.
- The status line no longer says "selected · Del: delete" once the mark is deselected or deleted, or "Type the text" after the text is done.
- Placing an image switched to the Select tool without lighting its button.
- Ctrl+A on the canvas no longer selects all the text in the panel.
- The × is a little larger.

Saving:

- A click that changes nothing no longer saves. A note is saved while you type it, so closing the tab right away keeps it.
- A pasted screenshot or placed image is sent to the extension once, not with every save. Over Remote-SSH it crossed the network twice per save.

## 0.1.1 — 2026-12-07

- Annotating a PDF from LaTeX Workshop's viewer, or from a `.tex` line, opens only the page you were looking at, and only that page is exported. LaTeX Workshop doesn't report a page number, so the extension works it out from the viewer's zoom and scroll position. If the guess is wrong, type the page number in the toolbar. From the Explorer, the annotator shows all pages with thumbnails, as before.
- The annotator's tab shows the page: `✎ paper.pdf · p. 12`.
- Lines are thin (S) by default. Line width, highlighter width and text size are now set separately; the highlighter and text stay at M.

## 0.1.0 — 2026-12-07

First release.

- Annotator for images (PNG, JPEG, GIF, WebP, BMP, SVG, AVIF), PDFs (multi-page, rendered with PDF.js) and blank sketch canvases, including pasted screenshots.
- Tools: box, ellipse, arrow, double arrow, line/guide (dashed), Move (box + target), freehand pen, highlighter, text label, comment box with pointer, numbered pin, placed image, crop to an export region.
- Export writes an annotated PNG per page (with a numbered legend), optional clean copy and full-resolution detail crops, and a Markdown notes file that describes every mark in words and coordinates.
- For LaTeX-compiled PDFs with SyncTeX, each mark is mapped to its `.tex` file and line, and boxes around figures to the `\includegraphics` file.
- The export reference (`@`-mentions) is copied to the clipboard and pasted into a VS Code terminal running `claude` (detected via shell integration or its name). Other terminals are left alone. Without a `claude` terminal in VS Code (Claude Code in MobaXterm, tmux…), paths are absolute and symlink-resolved.
- `/vl` Claude Code skill (command **Add /vl Skill to Claude Code**): every export writes `~/.visual-link/latest.md`, and `/vl` in any Claude Code session on that host opens the latest export. Since 0.2.0 it is `/cue`, reading `~/.visual-cue/latest.md`.
- Runs where the files are (`extensionKind: workspace`): in Remote-SSH windows install it with **Install in SSH: ‹host›**.
- Toolbar button on images, PDFs and the LaTeX Workshop PDF viewer; "Annotate compiled PDF page at cursor" from a `.tex` file.
- Works over Remote-SSH: files are read and written on the remote machine; the drawing UI runs locally.
- Marks are kept per file and can be restored when the file is opened again.
