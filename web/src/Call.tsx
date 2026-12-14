// The call sheet: start a voice call with a bot now, or schedule one (a notification with Start call at that time).
import { useEffect, useRef, useState } from 'react';
import { api, SignedOut, type Bot, type ScheduledCall } from './api';
import { LiveCall, type CallView } from './live-call';

const STATUS: Record<CallView['status'], string> = { connecting: 'Connecting…', live: 'On the call', reconnecting: 'Reconnecting…', ended: 'Call ended' };

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A datetime-local value for `d` in the browser's own time zone. */
function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function CallSheet({ bot, face, onClose, onOut }: { bot: Bot; face: React.ReactNode; onClose: () => void; onOut: () => void }) {
  const call = useRef<LiveCall | null>(null);
  const [view, setView] = useState<CallView | null>(null);
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState<'now' | 'later'>('now');
  useEffect(() => () => { void call.current?.end(); }, []);
  useEffect(() => { if (!view || view.status === 'ended') return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [view?.status]);
  const lines = useRef<HTMLDivElement>(null);
  useEffect(() => { lines.current?.scrollTo({ top: lines.current.scrollHeight }); }, [view?.lines.length]);

  const start = () => {
    const c = new LiveCall(bot.name, (v) => setView(v));
    call.current = c;
    setView(c.view);
    void c.start().catch((e) => { if (e instanceof SignedOut) onOut(); });
  };
  const inCall = view && view.status !== 'ended';
  const close = () => { void call.current?.end(); onClose(); };

  return (
    <div className="modal-back" onClick={() => !inCall && close()}>
      <div className="modal call-sheet" role="dialog" aria-modal="true" aria-labelledby="call-title" onClick={(e) => e.stopPropagation()}>
        <div className={`call-face${view?.speaking ? ' speaking' : ''}${view?.asking ? ' asking' : ''}`}>{face}</div>
        <h2 id="call-title">{bot.title}</h2>
        {view ? <>
          <p className="faint call-status">{view.asking ? `${bot.title} is on it…` : STATUS[view.status]}{view.status !== 'ended' ? ` · ${clock(now - view.started)}` : ''}</p>
          {view.error && <p className="err">{view.error}</p>}
          <div className="call-lines" ref={lines} aria-live="polite">
            {view.lines.map((l, i) => <p key={i} className={`call-line ${l.who}`}>{l.who === 'you' ? 'You: ' : ''}{l.text}</p>)}
          </div>
          <div className="call-acts">
            {inCall ? <>
              <button className="ghost" onClick={() => call.current?.setMuted(!view.muted)} aria-pressed={view.muted}>{view.muted ? 'Unmute' : 'Mute'}</button>
              <button className="ghost" onClick={() => call.current?.setRoute(view.route === 'direct' ? 'element' : 'direct')}
                title="Switch how the voice is played. Try it if you see the words but hear nothing (e.g. Android Auto).">Sound {view.route === 'direct' ? '1' : '2'}</button>
              <button className="call-end" onClick={() => void call.current?.end()}>End call</button>
            </> : <>
              <button className="ghost" onClick={onClose}>Close</button>
              <button className="ws-primary" onClick={start}>Call again</button>
            </>}
          </div>
          {!inCall && <p className="faint">What you asked and the answers are in the chat.</p>}
        </> : <>
          <div className="seg" role="tablist">
            <button role="tab" aria-selected={tab === 'now'} className={tab === 'now' ? 'on' : ''} onClick={() => setTab('now')}>Call now</button>
            <button role="tab" aria-selected={tab === 'later'} className={tab === 'later' ? 'on' : ''} onClick={() => setTab('later')}>Schedule</button>
          </div>
          {tab === 'now' ? <>
            <p className="faint">Talk it through. Anything that needs work goes to {bot.title}&apos;s chat, and the answer is read back to you. Say goodbye to hang up.</p>
            <p className="faint">Calls run on Google&apos;s Gemini Live, so what you say and the bot&apos;s answers pass through Google.</p>
            <div className="call-acts">
              <button className="ghost" onClick={onClose}>Cancel</button>
              <button className="ws-primary" onClick={start} autoFocus>Start call</button>
            </div>
          </> : <Scheduler bot={bot} onOut={onOut} />}
        </>}
      </div>
    </div>
  );
}

function Scheduler({ bot, onOut }: { bot: Bot; onOut: () => void }) {
  const [calls, setCalls] = useState<ScheduledCall[] | null>(null);
  const [devices, setDevices] = useState<number | null>(null);
  const [at, setAt] = useState(() => localInput(new Date(Date.now() + 60 * 60_000)));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = () => api.calls().then((r) => { setCalls(r.calls.filter((c) => c.bot === bot.name)); setDevices(r.devices); },
    (e) => { if (e instanceof SignedOut) onOut(); else setErr(e.message); });
  useEffect(() => { void load(); }, [bot.name]);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const when = new Date(at).getTime();
    if (!Number.isFinite(when) || when < Date.now()) { setErr('Pick a time in the future.'); return; }
    setBusy(true); setErr('');
    try { await api.scheduleCall(bot.name, when, note); setNote(''); await load(); } catch (x: any) { setErr(x.message); }
    setBusy(false);
  };
  return (
    <form className="call-schedule" onSubmit={add}>
      <p className="faint">At that time you get a notification with a Start call button.</p>
      {devices === 0 && <p className="err">No device has notifications on. Turn them on in Settings, or the call won&apos;t ring.</p>}
      <label>When<input type="datetime-local" required value={at} onChange={(e) => setAt(e.target.value)} /></label>
      <label>About (optional)<input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Go over the week" /></label>
      {err && <p className="err">{err}</p>}
      <div className="call-acts"><button className="ws-primary" disabled={busy}>{busy ? 'Scheduling…' : 'Schedule call'}</button></div>
      {calls && calls.length > 0 && <>
        <h3 className="panel-h">Coming up</h3>
        <ul className="call-list">{calls.map((c) => (
          <li key={c.id}><span>{new Date(c.at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}{c.note ? ` · ${c.note}` : ''}</span>
            <button type="button" className="link-btn" onClick={() => api.cancelCall(c.id).then(load, (x) => setErr(x.message))}>Cancel</button></li>
        ))}</ul>
      </>}
    </form>
  );
}
