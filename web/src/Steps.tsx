// A turn's working steps, folded to one line ("12 steps · edited notes.md +2 −1"); tap to see each
// tool call, thinking title, helper agent and file edit (with its diff).
import { useState, type ReactNode } from 'react';
import type { Diff, Step } from './api';

export function stepsSummary(steps: Step[]): string {
  const tools = steps.filter((s) => s.kind === 'tool');
  const diffs = tools.flatMap((s) => (s.kind === 'tool' && s.diff ? [s.diff] : []));
  const agents = steps.filter((s) => s.kind === 'agent').length;
  const parts = [`${tools.length} step${tools.length === 1 ? '' : 's'}`];
  if (agents) parts.push(`${agents} helper${agents === 1 ? '' : 's'}`);
  if (diffs.length) {
    const files = [...new Set(diffs.map((d) => d.file))];
    const add = diffs.reduce((n, d) => n + d.add, 0), del = diffs.reduce((n, d) => n + d.del, 0);
    parts.push(`edited ${files.length === 1 ? files[0] : `${files.length} files`} +${add} −${del}`);
  }
  return parts.join(' · ');
}

/** The folded row. `live` shows the current step shimmering instead of a plain summary. */
export function StepsRow({ steps, live, head }: { steps: Step[]; live?: boolean; head?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const any = steps.length > 0;
  return (
    <div className={`steps${open ? ' open' : ''}${live ? ' steps-live' : ''}`}>
      <button className="steps-head" onClick={() => any && setOpen((o) => !o)} aria-expanded={open} disabled={!any}>
        {head}
        {!live && <span className="steps-sum">{stepsSummary(steps)}</span>}
        {any && <span className="steps-caret" aria-hidden>{open ? '▾' : '▸'}</span>}
      </button>
      {open && <ol className="steps-list">{steps.map((s, i) => <StepItem key={i} s={s} />)}</ol>}
    </div>
  );
}

function StepItem({ s }: { s: Step }) {
  if (s.kind === 'thought') return <li className="step-thought">{s.text}</li>;
  if (s.kind === 'agent') return <li className="step-agent"><span className="step-label">Helper: {s.goal || 'a task'}</span> <span className="faint">{s.status}</span></li>;
  return (
    <li className="step-tool">
      <span className="step-label">{s.label}</span>
      {s.context && <span className="step-ctx">{s.context}</span>}
      {s.secs != null && s.secs >= 1 && <span className="faint step-secs">{Math.round(s.secs)}s</span>}
      {s.done === false && <span className="faint step-secs">…</span>}
      {s.diff && <DiffCard d={s.diff} />}
    </li>
  );
}

/** One file edit: name and counts, tap to see the coloured lines. */
export function DiffCard({ d }: { d: Diff }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="diff">
      <button className="diff-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="diff-file">{d.file}</span><span className="diff-add">+{d.add}</span><span className="diff-del">−{d.del}</span>
      </button>
      {open && (
        <pre className="diff-body">{d.text.split('\n').filter((l) => !l.startsWith('--- ') && !l.startsWith('+++ ')).map((l, i) => (
          <div key={i} className={l.startsWith('@@') ? 'diffl-hunk' : l.startsWith('+') ? 'diffl-add' : l.startsWith('-') ? 'diffl-del' : 'diffl-ctx'}>{l || ' '}</div>
        ))}{d.cut && <div className="diffl-hunk">… cut here (long edit)</div>}</pre>
      )}
    </div>
  );
}

/** Live events → the running turn's steps. */
export function applyLive(steps: Step[], e: { type: string } & Record<string, any>): Step[] {
  switch (e.type) {
    case 'tool': return [...steps, { kind: 'tool', id: e.id, name: e.name, label: e.label, context: e.context, done: false }];
    case 'tool.done': return steps.map((s) => (s.kind === 'tool' && s.id === e.id ? { ...s, done: true, secs: e.secs ?? undefined } : s));
    case 'thought': {
      const last = steps[steps.length - 1];
      return last?.kind === 'thought' ? [...steps.slice(0, -1), { kind: 'thought', text: (last.text + e.text).slice(-2000) }] : [...steps, { kind: 'thought', text: e.text }];
    }
    case 'agent': {
      const i = steps.findIndex((s) => s.kind === 'agent' && s.id === e.id);
      const step: Step = { kind: 'agent', id: e.id, goal: e.goal, status: e.status };
      return i < 0 ? [...steps, step] : steps.map((s, j) => (j === i ? step : s));
    }
    default: return steps;
  }
}
