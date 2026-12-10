// Handing exports to Claude Code when it runs outside VS Code (MobaXterm,
// tmux, another terminal emulator): a "latest export" pointer file and a
// /cue Claude Code skill that reads it. Pure text builders, unit-tested.

import { formatDate } from './notes';

export const SKILL_NAME = 'cue';
export const SKILL_MARKER = 'Written by Visual Cue';

export interface LatestInfo {
  createdAt: Date;
  /** Absolute path of the notes file. */
  notes: string;
  /** Absolute paths of the annotated images. */
  images: string[];
  /** Absolute paths of clean copies and detail crops. */
  extras: string[];
  /** The notes, with absolute paths. */
  notesText: string;
}

const code = (p: string) => `\`${p}\``;

/** Contents of the pointer file (default ~/.visual-cue/latest.md). */
export function buildLatest(i: LatestInfo): string {
  return [
    `<!-- ${SKILL_MARKER} (VS Code). The /${SKILL_NAME} Claude Code skill reads this file. -->`,
    `# Latest Visual Cue export (${formatDate(i.createdAt)})`,
    '',
    `- Notes file: ${code(i.notes)}`,
    `- Annotated image${i.images.length > 1 ? 's' : ''}: ${i.images.map(code).join(', ')}`,
    ...(i.extras.length ? [`- Also exported: ${i.extras.map(code).join(', ')}`] : []),
    '',
    '---',
    '',
    i.notesText.trim(),
    '',
  ].join('\n');
}

export function emptyLatest(): string {
  return [
    `<!-- ${SKILL_MARKER} (VS Code). The /${SKILL_NAME} Claude Code skill reads this file. -->`,
    '# Latest Visual Cue export',
    '',
    'Nothing exported yet. In VS Code: open a figure or PDF, click the ✎ button, draw, press Ctrl+Enter.',
    '',
  ].join('\n');
}

/**
 * Permission rule for reading `file` without a prompt: "~/…" inside the home
 * folder, "//abs/path" elsewhere (Claude Code's Read rule syntax).
 */
export function readRule(file: string, home: string, caseInsensitive: boolean): string {
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
  const f = norm(file);
  const h = norm(home);
  const cmp = (s: string) => (caseInsensitive ? s.toLowerCase() : s);
  if (h && cmp(f).startsWith(cmp(h) + '/')) return `Read(~/${f.slice(h.length + 1)})`;
  return `Read(/${f.startsWith('/') ? f : '/' + f})`;
}

/** SKILL.md for ~/.claude/skills/cue/: `/cue [request]` opens the latest export. */
export function buildSkill(latestFile: string, home: string, posix: boolean): string {
  const rules = [readRule(latestFile, home, !posix)];
  if (posix) rules.push('Read(//**/.visual-cue/**)');
  const shown = latestFile.replace(/\\/g, '/');
  return [
    '---',
    `name: ${SKILL_NAME}`,
    'description: Open the user\'s latest Visual Cue annotation, i.e. a figure, PDF page or sketch they marked up in VS Code, with notes describing every mark. Use when the user types /cue or refers to their latest annotation, sketch or marked-up figure.',
    'argument-hint: "[what to change]"',
    `allowed-tools: ${rules.join(', ')}`,
    '---',
    '',
    `<!-- ${SKILL_MARKER}: "Add /cue Skill to Claude Code". Re-run that command after changing visualCue.latestFile. -->`,
    '',
    `My latest Visual Cue annotation is described in ${code(shown)}.`,
    '',
    '1. Read that file. It holds my notes on every mark and the paths of the annotated image(s).',
    '2. Open every image it lists with the Read tool. Numbered marks in the images match the numbered notes. "LaTeX source" lines point at the .tex lines to change; "Figure file" points at the file to regenerate or edit.',
    '3. If I asked for something below, do it. Otherwise, summarize what the marks ask for and wait for my go-ahead.',
    '',
    '$ARGUMENTS',
    '',
  ].join('\n');
}
