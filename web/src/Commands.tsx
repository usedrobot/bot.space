// Slash commands in a Bot Chat: the `/` menu above the composer, the model picker, the restart/update
// sheet, and the notes a command leaves in the chat. The command list comes from the server (commands.ts).
import { useEffect, useMemo, useState } from 'react';
import { Reply } from './Brief';
import { api, type ChatInfo, type Cmd, type Job, type ModelChoices, type SystemOp } from './api';
export { matchCommand, menuFor } from './slash';

export function CommandMenu({ items, active, onPick }: { items: Cmd[]; active: number; onPick: (c: Cmd) => void }) {
  if (!items.length) return null;
  let group = '';
  return (
    <div className="cmd-menu" role="listbox" aria-label="Commands">
      {items.map((c, i) => {
        const head = c.group !== group ? (group = c.group) : null;
        return (
          <div key={c.name}>
            {head && <div className="cmd-group">{head}</div>}
            <button type="button" role="option" aria-selected={i === active} className={`cmd-item${i === active ? ' on' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); onPick(c); }}>
              <span className="cmd-name">/{c.name}{c.args && <span className="cmd-args"> {c.args}</span>}</span>
              <span className="cmd-desc">{c.desc}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

export type Note = { id: string; title: string; text: string; tone?: 'err' };

/** What a command said, shown in the chat only (never sent to the bot). */
export function NoteCard({ note, bot, onClose }: { note: Note; bot: string; onClose: () => void }) {
  return (
    <div className={`cmd-note${note.tone === 'err' ? ' err' : ''}`}>
      <div className="cmd-note-head"><span>{note.title}</span><button className="link" aria-label="Dismiss" onClick={onClose}>✕</button></div>
      {/* Hermes reports use single line breaks; keep them as breaks instead of one run-on paragraph. */}
      {note.text && <div className="cmd-note-body"><Reply text={note.text.replace(/([^\n])\n(?=[^\n])/g, '$1  \n')} bot={bot} /></div>}
    </div>
  );
}

/** Settings line under the bot's name: model, plus YOLO when it's on (every approval skipped). */
/** Under the message box: model settings and how full the context window is. */
export function InfoLine({ info }: { info: ChatInfo | null }) {
  if (!info?.model) return null;
  const c = info.context;
  const k = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
  return (
    <div className="chat-info">
      {info.yolo && <span className="yolo" title="YOLO is on: this chat skips every approval. /yolo turns it off.">YOLO</span>}
      <span className="faint model">{info.model}{info.reasoning ? ` · ${info.reasoning}` : ''}{info.fast ? ' · fast' : ''}</span>
      {c && (c.max > 0 ? (
        <span className="ctx" title={`Context: ${c.used.toLocaleString()} of ${c.max.toLocaleString()} tokens${c.estimated ? ' (estimated)' : ''}`}>
          <span className={`ctx-bar${c.pct >= 80 ? ' high' : ''}`} role="progressbar" aria-label="Context used" aria-valuenow={c.pct} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${c.pct}%` }} />
          </span>
          <span className="faint">{c.pct}%</span>
        </span>
      ) : (
        <span className="ctx faint" title="Hermes doesn't know this model's context window, so this is its estimate of the prompt.">~{k(c.used)} tokens</span>
      ))}
    </div>
  );
}

export function ModelSheet({ bot, title, choices, filter, onClose, onDone }:
  { bot: string; title: string; choices: ModelChoices; filter: string; onClose: () => void; onDone: (text: string) => void }) {
  const [q, setQ] = useState(filter);
  const [pick, setPick] = useState<{ model: string; provider: string } | null>(null);
  const [global, setGlobal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState<{ token: string | true; message: string } | null>(null);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc);
  }, [busy, onClose]);
  const shown = useMemo(() => choices.providers.map((p) => ({ ...p, models: p.models.filter((m) => m.toLowerCase().includes(q.trim().toLowerCase())) }))
    .filter((p) => p.models.length), [choices, q]);
  // A pick the filter has hidden is no longer what Switch would act on.
  const visible = !!pick && shown.some((p) => p.slug === pick.provider && p.models.includes(pick.model));
  const go = async (token?: string | true) => {
    if (!pick) return;
    setBusy(true); setErr('');
    try {
      const r = await api.setModel(bot, { ...pick, global, ...(token !== undefined ? { confirm: token } : {}) });
      if ('confirm' in r) { setConfirm({ token: r.confirm, message: r.message }); setBusy(false); return; }
      onDone(r.text);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <div className="modal-back" onClick={() => !busy && onClose()}>
      <div className="modal model-sheet" role="dialog" aria-modal="true" aria-labelledby="model-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="model-title">Model for {title}</h2>
        <p className="faint">Now: {choices.model || 'unknown'}{choices.provider ? ` (${choices.provider})` : ''}</p>
        <input autoFocus placeholder="Filter models" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter models" />
        <div className="model-list">
          {shown.length === 0 && <p className="faint center">No models match.</p>}
          {shown.map((p) => (
            <div key={p.slug} className="model-group">
              <div className="cmd-group">{p.name}</div>
              {p.models.map((m) => {
                const on = pick?.model === m && pick.provider === p.slug;
                const now = choices.model === m && choices.provider === p.slug;
                return (
                  <button key={m} type="button" className={`model-row${on ? ' on' : ''}`} aria-pressed={on}
                    onClick={() => { setPick({ model: m, provider: p.slug }); setConfirm(null); }}>
                    <span>{m}</span>{now && <span className="faint">current</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <label className="check"><input type="checkbox" checked={global} onChange={(e) => setGlobal(e.target.checked)} />
          Make it the default for {title} (saves the bot&apos;s config; /new keeps it)</label>
        {confirm && <div className="warn"><Reply text={confirm.message} bot={bot} /></div>}
        {err && <p className="err">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
          {confirm
            ? <button className="ws-primary" disabled={busy} onClick={() => go(confirm.token)}>{busy ? 'Switching…' : 'Switch anyway'}</button>
            : <button className="ws-primary" disabled={busy || !visible} onClick={() => go()}>{busy ? 'Switching…' : global ? 'Set default' : 'Switch'}</button>}
        </div>
      </div>
    </div>
  );
}

const OP_WORDS: Record<SystemOp, string> = { restart: 'Restart', 'restart-interrupt': 'Interrupt and restart', update: 'Update' };

/**
 * /restart and /update. Both restart the Hermes gateway: every bot and Telegram drop for a moment.
 * Restart without interrupting is refused by Hermes while work is live; then the sheet offers to interrupt.
 */
export function SystemSheet({ op, busy, onClose, onDone }: { op: 'restart' | 'update'; busy: string[]; onClose: () => void; onDone: (title: string, text: string, ok: boolean) => void }) {
  const [check, setCheck] = useState<string | null>(op === 'update' ? null : '');
  const [job, setJob] = useState<Job | null>(null);
  const [err, setErr] = useState('');
  const running = job?.state === 'running';
  useEffect(() => { if (op === 'update') api.updateCheck().then(setCheck, (e) => setCheck(`Couldn't check: ${e.message}`)); }, [op]);
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(async () => {
      try {
        const j = await api.system();
        if (j && j.state !== 'running') {
          setJob(j);
          const refused = j.op === 'restart' && j.state === 'failed';
          if (!refused) onDone(`/${op}`, j.output || (j.state === 'done' ? 'Done.' : 'Failed.'), j.state === 'done');
        }
      } catch { /* bot.space itself is fine; the gateway may be mid-restart */ }
    }, 2000);
    return () => window.clearInterval(t);
  }, [running, op, onDone]);
  const start = async (o: SystemOp) => {
    setErr('');
    try { setJob(await api.systemStart(o)); } catch (e: any) { setErr(e.message); }
  };
  const refused = job?.op === 'restart' && job.state === 'failed';
  return (
    <div className="modal-back" onClick={() => !running && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="sys-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="sys-title">{op === 'update' ? 'Update Hermes?' : 'Restart Hermes?'}</h2>
        <p className="faint">
          {op === 'update' ? 'Installs the latest Hermes, then restarts the gateway.' : 'Restarts the Hermes gateway.'}{' '}
          Every bot and Telegram drop for a moment; bot.space reconnects by itself.
        </p>
        {busy.length > 0 && <p className="warn">Working right now: {busy.join(', ')}.</p>}
        {op === 'update' && <pre className="sys-out">{check ?? 'Checking for an update…'}</pre>}
        {running && <p className="faint center"><span className="spin" aria-hidden /> {op === 'update' ? 'Updating… this can take a few minutes.' : 'Restarting…'}</p>}
        {refused && <><p className="warn">Hermes didn’t restart, probably because work is running:</p><pre className="sys-out">{job!.output}</pre></>}
        {err && <p className="err">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={running}>Cancel</button>
          {op === 'update'
            ? <button className="ws-primary" disabled={running || check === null} onClick={() => start('update')}>{OP_WORDS.update}</button>
            : refused || busy.length > 0
              ? <button className="ws-primary danger" disabled={running} onClick={() => start('restart-interrupt')}>{OP_WORDS['restart-interrupt']}</button>
              : <button className="ws-primary" disabled={running} onClick={() => start('restart')}>{OP_WORDS.restart}</button>}
        </div>
      </div>
    </div>
  );
}
