// ```brief blocks in a bot reply:
// first line = title, lines up to the first blank = one-line summary, the rest = Markdown body.
// Bots are told to open with four backticks so code blocks inside survive; three still work,
// with inner fences counted so an inner closing fence does not end the brief.

export type Brief = { title: string; summary: string; body: string };
export type Segment = { kind: 'md'; text: string } | { kind: 'brief'; brief: Brief | null };

export function parseBrief(src: string): Brief | null {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const title = (lines[i++] ?? '').replace(/^#+\s*/, '').trim();
  if (!title) return null;
  const sum: string[] = [];
  while (i < lines.length && lines[i].trim() && !/^(#|\||[-*]\s|\d+[.)]\s|```|~~~)/.test(lines[i].trim())) sum.push(lines[i++].trim());
  return { title, summary: sum.join(' '), body: lines.slice(i).join('\n').trim() };
}

/** Split a reply into Markdown and brief segments. An unclosed brief (still streaming) is `brief: null`. */
export function splitBriefs(text: string): Segment[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: Segment[] = [];
  let md: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s{0,3}(`{3,}|~{3,})\s*brief\s*$/i.exec(lines[i]);
    if (!open) { md.push(lines[i]); continue; }
    const fence = open[1];
    const body: string[] = [];
    let depth = 0, closed = false, j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j].trim();
      if (fence.length === 3 && fence[0] === '`') {
        if (/^```+\S/.test(l)) depth++;
        else if (/^```+$/.test(l)) { if (depth) depth--; else { closed = true; break; } }
      } else if (l.length >= fence.length && l === fence[0].repeat(l.length)) { closed = true; break; }
      body.push(lines[j]);
    }
    if (md.join('').trim()) out.push({ kind: 'md', text: md.join('\n') });
    md = [];
    out.push({ kind: 'brief', brief: closed ? parseBrief(body.join('\n')) : null });
    i = j;
  }
  if (md.join('').trim()) out.push({ kind: 'md', text: md.join('\n') });
  return out;
}

export const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'section';

/** `##` headings outside code fences, for "On this page". */
export function headings(body: string): string[] {
  const out: string[] = [];
  let fence = '';
  for (const line of body.split('\n')) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1]; else if (line.trim().startsWith(fence)) fence = ''; continue; }
    if (!fence) { const h = /^##\s+(.+?)\s*#*\s*$/.exec(line); if (h) out.push(h[1].replace(/[*`_]/g, '')); }
  }
  return out;
}

/** Where bot.space serves a file a chat named (the server re-checks the chat named it). */
export const mediaUrl = (bot: string, path: string) => `/api/bots/${encodeURIComponent(bot)}/media?p=${encodeURIComponent(path)}`;

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/**
 * Hermes marks files a bot sends with `MEDIA:<absolute path>` lines (what a Telegram bot sends as a photo or file).
 * An image shows inline; a file in the bot's workspace or attachments links through its Library; any other file
 * downloads through the media route. Never the machine path as text.
 */
export function mediaLinks(t: string, bot: string): string {
  return t.replace(/^[ \t]*MEDIA:[ \t]*(\S.*?)[ \t]*$/gm, (_m, path: string) => {
    const name = (path.split('/').pop() || path).replace(/[[\]]/g, '');
    if (IMAGE.test(path)) return `\n![${name}](<${mediaUrl(bot, path)}>)\n`;
    const hit = /\/\.hermes\/(?:profiles\/[^/]+\/)?(workspace|attachments)\/(.+)$/.exec(path);
    if (!hit) return `📎 [${name}](<${mediaUrl(bot, path)}>)`;
    const area = hit[1] === 'workspace' ? 'bot' : 'sent';
    const url = `/api/bots/${encodeURIComponent(bot)}/files/${area}/${hit[2].split('/').map(encodeURIComponent).join('/')}`;
    return `📎 [${name}](${url})`;
  });
}

/** The first picture in a brief (a bot's MEDIA photo, already a media URL, or an https image), for its card thumbnail. */
export function firstImage(body: string): string | null {
  const m = /!\[[^\]]*\]\(<?((?:\/api\/bots\/[^)\s>]+)|(?:https:\/\/[^)\s>]+))>?\)/.exec(body);
  return m ? m[1] : null;
}
