// Text fixes before Markdown parsing: math delimiters and what needs lazy-loaded renderers.

/** Code fences and inline code spans are left exactly as written. */
const CODE = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)|`[^`\n]+`/g;

/**
 * Bots write math as `$…$`, `$$…$$`, `\(…\)` or `\[…\]` (Hermes's own prompt says `$...$`).
 * remark-math runs with single-dollar math off, so prices stay prices; this rewrites the
 * forms it doesn't know into `$$` ones:
 * - `\[…\]` → a display block; `\(…\)` → inline `$$…$$`;
 * - `$…$` → inline `$$…$$` only under Pandoc's rule: a non-space after the opening `$`,
 *   a non-space before the closing `$`, and no digit right after it. So "$5 and $10" is money.
 */
export function prepMath(text: string): string {
  if (!/[$\\]/.test(text)) return text;
  let out = '';
  let last = 0;
  for (const m of text.matchAll(CODE)) {
    const start = m.index! + (m[1] ? m[1].length : 0);
    out += prose(text.slice(last, start)) + text.slice(start, m.index! + m[0].length);
    last = m.index! + m[0].length;
  }
  return out + prose(text.slice(last));
}

function prose(s: string): string {
  return s
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, body: string) => `\n$$\n${body.trim()}\n$$\n`)
    .replace(/\\\(([^\n]+?)\\\)/g, (_, body: string) => `$$${body.trim()}$$`)
    // A lone `$` (not part of `$$`, not escaped) opening a Pandoc-valid span.
    .replace(/(^|[^$\\])\$(?!\$)(\S(?:[^$\n]*?\S)?)\$(?![$\d])/g, (_, pre: string, body: string) => `${pre}$$${body}$$`);
}

/** Does this text need KaTeX? (Checked after prepMath.) */
export const hasMath = (text: string) => /\$\$[\s\S]+?\$\$/.test(text);

/** Does this text hold a ```mermaid block? */
export const hasMermaid = (text: string) => /(^|\n)(```|~~~)\s*mermaid\b/.test(text);
