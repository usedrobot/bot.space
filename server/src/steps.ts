// A turn's working steps (tool calls, thinking titles, file edits) for the folded "N steps" row.
// Built from stored history rows (session.resume `messages`) so they survive a reload, and from
// live stream events while a turn runs. Never carries tool output, only what was asked and edits.

export type Diff = { file: string; add: number; del: number; text: string; cut: boolean };
export type Step =
  | { kind: 'tool'; name: string; label: string; context: string; diff?: Diff; secs?: number; done?: boolean; id?: string }
  | { kind: 'thought'; text: string }
  | { kind: 'agent'; goal: string; status: string; id?: string };

const MAX_CONTEXT = 100;
const MAX_DIFF = 16_000;
const MAX_STEPS = 400;
const PREFERRED = ['path', 'file_path', 'command', 'query', 'pattern', 'url', 'urls', 'goal', 'task', 'name', 'title', 'id', 'action'];

const one = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, n = MAX_CONTEXT) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A one-line hint of what a call was about: its path, command, query… (never the whole argument set). */
export function argsPreview(args: unknown): string {
  if (!args || typeof args !== 'object') return typeof args === 'string' ? clip(one(args)) : '';
  const a = args as Record<string, unknown>;
  // The `tool_call` wrapper (calls: [{name, arguments}]) holds the real call inside.
  if (Array.isArray(a.calls) && a.calls[0] && typeof a.calls[0] === 'object') return argsPreview((a.calls[0] as any).arguments);
  const key = PREFERRED.find((k) => a[k] != null && a[k] !== '') ?? Object.keys(a).find((k) => typeof a[k] === 'string' && a[k]);
  if (!key) return '';
  const v = a[key];
  return clip(one(Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : typeof v === 'string' ? v : JSON.stringify(v)));
}

/** A unified diff → file name, +/- counts and (capped) text. */
export function parseDiff(diff: string): Diff | null {
  if (typeof diff !== 'string' || !diff.includes('@@')) return null;
  let add = 0, del = 0;
  const files: string[] = [];
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) files.push(l.slice(4).replace(/^b\//, '').trim());
    else if (l.startsWith('+') && !l.startsWith('+++')) add++;
    else if (l.startsWith('-') && !l.startsWith('---')) del++;
  }
  const file = files.length ? files.map((f) => f.split('/').pop()).join(', ') : 'file';
  return { file, add, del, text: diff.slice(0, MAX_DIFF), cut: diff.length > MAX_DIFF };
}

/** A tool's stored result → the edit it made, for patch-style tools only. */
export function resultDiff(name: string, content: unknown): Diff | undefined {
  if (name !== 'patch' || typeof content !== 'string') return undefined;
  try { const r = JSON.parse(content); return parseDiff(r?.diff) ?? undefined; } catch { return undefined; }
}

function parseArgs(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return raw; }
}

/** Collects one turn's steps from history rows, in order. */
export class StepsCollector {
  private steps: Step[] = [];
  private args = new Map<string, unknown>();
  private first: number | null = null;

  /** An assistant row: remember its calls' arguments, keep its thinking title. */
  assistant(m: any, ts: number | null) {
    for (const c of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
      const id = c?.id ?? c?.call_id;
      if (id) this.args.set(String(id), parseArgs(c?.function?.arguments ?? c?.arguments));
    }
    const thought = typeof m.reasoning === 'string' ? m.reasoning : typeof m.reasoning_content === 'string' ? m.reasoning_content : '';
    const t = one(thought.replace(/\*\*/g, ''));
    if (t) this.push({ kind: 'thought', text: clip(t, 400) }, ts);
  }

  tool(m: any, ts: number | null) {
    const name = String(m.tool_name ?? m.name ?? 'tool');
    const args = this.args.get(String(m.tool_call_id ?? '')) ?? m.args;
    const context = typeof m.context === 'string' && m.context ? clip(one(m.context)) : argsPreview(args);
    this.push({ kind: 'tool', name, label: stepLabel(name), context, diff: resultDiff(name, m.content), done: true }, ts);
  }

  private push(s: Step, ts: number | null) {
    if (this.steps.length >= MAX_STEPS) return;
    this.first ??= ts;
    this.steps.push(s);
  }

  /** The collected steps (if any tool ran) and when they began; resets for the next turn. Thinking alone isn't a row. */
  take(): { steps: Step[]; ts: number | null } | null {
    const out = { steps: this.steps, ts: this.first };
    this.steps = []; this.first = null;
    return out.steps.some((x) => x.kind !== 'thought') ? out : null;
  }
}

const STEP_WORDS: Record<string, string> = {
  message_agent: 'Checking with a teammate', web_search: 'Searching the web', web_extract: 'Reading a page',
  terminal: 'Running a command', read_file: 'Reading files', write_file: 'Writing a file', patch: 'Editing a file',
  search_files: 'Searching files', browser_navigate: 'Opening a page', execute_code: 'Running code',
  memory: 'Checking notes', session_search: 'Looking back through chats', delegate_task: 'Handing off a task',
  todo: 'Updating the plan', process: 'Checking a background job', image_generate: 'Making an image',
};
export function stepLabel(tool: string): string {
  // MCP tools come as mcp__<server>__<tool>: "work space: read".
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) return `${mcp[1].replace(/[_-]+/g, ' ')}: ${mcp[2].replace(/[_-]+/g, ' ')}`;
  return STEP_WORDS[tool] ?? (tool ? tool.replace(/[_.]/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : 'Working');
}
