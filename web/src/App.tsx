import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BriefPage, Reply } from './Brief';
import { mediaUrl } from './brief-format';
import { appearance, BotFace, FACE_COLORS, FACE_SHAPES, KIND_SHAPE, SHAPE_LABEL, spriteKind } from './BotFace';
import { notifyState, resync, turnOff, turnOn, type NotifyState } from './notify';
import { currentTheme, toggleTheme } from './theme';
import { bubbleColor, setBubbleColor, type Who } from './bubbles';
import { buildSchedule, DAY_NAMES, HOURS, humanCron, parseSchedule, type Freq } from './cron';
import { failedAnchors } from './feed';
import { ROLES } from './roles';
import { appWord, live as stillOpen, needLine, tickFor, timeLeft } from './needs';
import { sayYes } from './say-yes';
import * as sec from './sections';
import { activity, api, stream, SignedOut, type Attached, type StagedImage, type Bot, type BotEvent, type ChatInfo, type ChatMessage, type Cmd, type CommandResult, type LibFile, type Group, type ModelChoices, type Connection, type Prompt, type Usage, type Waiting, type CatalogApp, type AppAccount, type Shelf, type Thread, type Step, type RoomEvent, type RoutineInput, type RoutineRun, type RoomStatus, type Routine } from './api';
import { LiveView } from './Live';
import { applyLive, StepsRow } from './Steps';
import { CallSheet } from './Call';

/** Set when the page opened from a scheduled call's notification; the chat for that bot opens its call sheet. */
let callFor: string | null = null;
import { CommandMenu, InfoLine, matchCommand, menuFor, ModelSheet, NoteCard, SystemSheet, type Note } from './Commands';

/** The command list, fetched once per page load (it only changes with a deploy). */
let cmdList: Promise<Cmd[]> | null = null;
function useCommands(): Cmd[] {
  const [cmds, setCmds] = useState<Cmd[]>([]);
  useEffect(() => {
    cmdList ??= api.commands().catch(() => { cmdList = null; return []; });
    let live = true; cmdList.then((c) => live && setCmds(c)); return () => { live = false; };
  }, []);
  return cmds;
}

const LAST_BOT = 'bs.lastBot';
const SECTIONS = 'bs.sections';
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

export default function App() {
  const [state, setState] = useState<'loading' | 'out' | 'in'>('loading');
  useEffect(() => { api.me().then((r) => setState(r.signedIn ? 'in' : 'out'), () => setState('out')); }, []);
  if (state === 'loading') return <div className="splash" />;
  if (state === 'out') return <Login onIn={() => setState('in')} />;
  const brief = /^\/briefs\/([0-9a-f]{20})\/?$/.exec(location.pathname);
  if (brief) return <BriefPage id={brief[1]} onSignedOut={() => setState('out')} />;
  return <Shell onOut={() => setState('out')} />;
}

function Login({ onIn }: { onIn: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <section className="signin ws-grid" aria-labelledby="signin-title">
      <div className="signin-card">
        <span className="ws-logo signin-logo">bot<span className="ws-logo__dot">.</span>space</span>
        <h1 id="signin-title">Sign in<span className="accent-dot">.</span></h1>
        <p className="subtitle">Your Hermes bots.</p>
        <form className="signin-form" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setErr('');
          try { await api.login(email, password); onIn(); } catch (x: any) { setErr(x instanceof SignedOut ? 'Wrong email or password.' : x.message); }
          setBusy(false);
        }}>
          <label>Email<input type="email" required autoComplete="username" autoCapitalize="off" spellCheck={false}
            value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Password<input type="password" required autoComplete="current-password"
            value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <button className="ws-primary" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
        {err && <p className="signin-status" role="status">{err}</p>}
        <p className="signin-note">One account, set on the server with npm run set-password. Signing in lasts 30 days on this device.</p>
      </div>
    </section>
  );
}

function Shell({ onOut }: { onOut: () => void }) {
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const groupsRef = useRef(groups); groupsRef.current = groups;
  const [err, setErr] = useState('');
  // The open chat: a bot's name, or "g:<room id>" for a group chat.
  const [active, setActive] = useState<string | null>(null);
  const [working, setWorking] = useState<Record<string, boolean>>({});
  // Every bot that's mid-turn, open or not (server-tracked); merged with the open chat's own instant signal.
  const [busy, setBusy] = useState<string[]>([]);
  // Every approval, question and connect card waiting on the user, across all bots (server-tracked).
  const [waitingRaw, setWaiting] = useState<Waiting[]>([]);
  useEffect(() => activity(setBusy, setWaiting), []);
  // Coarse: drops expired items. The countdown words tick in NeedsList itself, so the open chat never re-renders per second.
  const waiting = stillOpen(waitingRaw, useNow(15_000));
  const [panel, setPanel] = useState(false);
  // The open topic thread per bot (null = its main Bot Chat).
  const [threadOf, setThreadOf] = useState<Record<string, Thread | null>>({});
  const [modal, setModal] = useState<Modal>(null);
  // Bot sections (per device). None stored = the flat list, exactly as before.
  const [sections, setSectionsRaw] = useState<sec.Sections>(() => sec.parse(store.get(SECTIONS)));
  const setSections = useCallback((s: sec.Sections) => { setSectionsRaw(s); store.set(SECTIONS, JSON.stringify(s)); }, []);
  // Phones get a home list (the default bot on top) instead of the rail; a chat opens over it and Back returns.
  const mobile = useMobile();
  const [home, setHome] = useState(() => !new URLSearchParams(location.search).get('bot'));
  const open = useCallback((key: string) => {
    setActive(key); setHome(false);
    if (mobile) history.pushState({ bsChat: key }, '');
  }, [mobile]);
  const goHome = useCallback(() => { if (history.state?.bsChat) history.back(); else setHome(true); }, []);
  useEffect(() => {
    const pop = () => setHome(!history.state?.bsChat);
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);

  const load = useCallback(() => Promise.all([api.bots(), api.groups().catch(() => null)]).then(([b, gNew]) => {
    // A failed group read keeps the last list, so an open group chat isn't swapped out from under the user.
    const g = gNew ?? groupsRef.current;
    setBots(b); if (gNew) setGroups(gNew); setErr('');
    setActive((cur) => cur && (b.some((x) => x.name === cur) || g.some((x) => `g:${x.id}` === cur)) ? cur
      : [store.get(LAST_BOT)].find((k) => k && (b.some((x) => x.name === k) || g.some((x) => `g:${x.id}` === k)))
        ?? b.find((x) => x.isDefault)?.name ?? b[0]?.name ?? null);
  }, (e) => { if (e instanceof SignedOut) onOut(); else setErr(e.message); }), [onOut]);
  useEffect(() => {
    // Opened from a notification: /?bot=<name>.
    const q = new URLSearchParams(location.search);
    const want = q.get('bot');
    // A scheduled call's notification: /?bot=<name>&call=1 opens that bot's call sheet (one tap starts the audio).
    if (want && q.get('call') === '1') callFor = want;
    if (want) {
      store.set(LAST_BOT, want); history.replaceState(null, '', '/');
      if (matchMedia(MOBILE_Q).matches) history.pushState({ bsChat: want }, '');
    }
    load();
  }, [load]);
  // Unread dots: re-read the roster now and then, and whenever the app comes back to the front.
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 20_000);
    const vis = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [load]);
  useEffect(() => { if (active) store.set(LAST_BOT, active); setPanel(false); }, [active]);

  if (!bots) return <div className="splash">{err && <div className="banner">{err} <button onClick={load}>Retry</button></div>}</div>;
  const bot = bots.find((b) => b.name === active) ?? null;
  const live: Record<string, boolean> = { ...working };
  for (const n of busy) live[n] = true;
  const group = groups.find((g) => `g:${g.id}` === active) ?? null;
  const needs = (name: string) => waiting.some((w) => w.bot === name && !w.group);
  const seenBot = (name: string) => setBots((bs) => bs && bs.map((b) => (b.name === name && b.unread ? { ...b, unread: false } : b)));
  const signOut = async () => { await turnOff().catch(() => {}); await api.logout().catch(() => {}); onOut(); };
  const modals = <>
    {modal === 'bot' && <AddBot onClose={() => setModal(null)} onDone={async (name) => { setModal(null); await load(); open(name); }} />}
    {modal === 'group' && <NewGroup bots={bots} onClose={() => setModal(null)} onDone={async (id) => { setModal(null); await load(); open(`g:${id}`); }} />}
    {modal === 'sections' && <SectionsSheet bots={bots} sections={sections} onChange={setSections} onClose={() => setModal(null)} />}
  </>;
  const unreadBot = (name: string) => !!bots.find((b) => b.name === name)?.unread && name !== active;
  if (mobile && (home || (!bot && !group))) return <>
    <Home bots={bots} groups={groups} working={live} waiting={waiting} err={err} onOpen={open} modal={modal} setModal={setModal} onSignOut={signOut}
      sections={sections} onToggle={(id) => setSections(sec.toggle(sections, id))} />
    {modals}
  </>;
  return (
    <div className="shell">
      <nav className="rail" aria-label="Bots">
        <div className="rail-list">
        {/* The default profile is chief of staff: first, with a divider under it. Then any sections, then the rest. */}
        {(() => {
          const chief = bots.find((b) => b.isDefault);
          const rest = bots.filter((b) => b !== chief);
          const lay = sec.layout(rest.map((b) => b.name), sections);
          const railBot = (name: string) => {
            const b = bots.find((x) => x.name === name)!;
            return <RailBot key={b.name} bot={b} on={b.name === active} working={!!live[b.name]} needs={needs(b.name)} unread={b.unread && b.name !== active} onClick={() => open(b.name)} />;
          };
          return [
            chief && railBot(chief.name),
            chief && bots.length > 1 ? <div key="chief-sep" className="rail-sep" /> : null,
            ...lay.sections.flatMap((x) => [
              <RailSection key={`s:${x.id}`} section={x} needs={x.shown.some(needs)} unread={x.shown.some(unreadBot)}
                onToggle={() => setSections(sec.toggle(sections, x.id))} />,
              // A collapsed section still shows the bot whose chat is open.
              ...x.shown.filter((n) => !x.collapsed || n === active).map(railBot),
            ]),
            lay.sections.length > 0 && lay.ungrouped.length > 0 ? <div key="sec-sep" className="rail-sep" /> : null,
            ...lay.ungrouped.map(railBot),
          ];
        })()}
        {groups.length > 0 && <div className="rail-sep" />}
        {groups.map((g) => (
          <RailGroup key={g.id} group={g} bots={bots} on={`g:${g.id}` === active} needs={waiting.some((w) => w.group?.id === g.id)} unread={!!g.unread && `g:${g.id}` !== active} onClick={() => open(`g:${g.id}`)} />
        ))}
        </div>
        <div className="rail-add-wrap">
          <button className="rail-add" title="New" aria-label="Add a bot or group chat" aria-expanded={modal === 'menu'} onClick={() => setModal(modal === 'menu' ? null : 'menu')}>+</button>
          {modal === 'menu' && (
            <div className="rail-menu" role="menu">
              <button role="menuitem" onClick={() => setModal('bot')}>Add a bot</button>
              <button role="menuitem" onClick={() => setModal('group')} disabled={bots.length < 2}>New group chat</button>
              <button role="menuitem" onClick={() => setModal('sections')} disabled={bots.length < 2}>{sections.length ? 'Sections' : 'New section'}</button>
            </div>
          )}
        </div>
        <div className="rail-fill" />
        <NeedsButton waiting={waiting} bots={bots} onOpen={open} />
        <Settings onSignOut={signOut} />
      </nav>
      {bot ? (
        threadOf[bot.name]
          ? <ThreadChat key={`${bot.name}:${threadOf[bot.name]!.id}`} bot={bot} thread={threadOf[bot.name]!} onBack={mobile ? goHome : undefined} onPanel={() => setPanel((p) => !p)}
              picker={<ThreadPicker bot={bot} current={threadOf[bot.name]!} onPick={(t) => setThreadOf((m) => ({ ...m, [bot.name]: t }))} />}
              onLost={() => setThreadOf((m) => ({ ...m, [bot.name]: null }))} />
          : <Chat key={bot.name} bot={bot} onOut={onOut} onBack={mobile ? goHome : undefined} onPanel={() => setPanel((p) => !p)} onSeen={() => seenBot(bot.name)}
              picker={<ThreadPicker bot={bot} current={null} onPick={(t) => setThreadOf((m) => ({ ...m, [bot.name]: t }))} />}
              onWorking={(w) => setWorking((m) => (m[bot.name] === w ? m : { ...m, [bot.name]: w }))} />
      ) : group ? (
        <GroupChat key={group.id} group={group} bots={bots} onOut={onOut} onBack={mobile ? goHome : undefined} />
      ) : <main className="chat empty">No bots yet.</main>}
      {bot && panel && <BotPanel bot={bot} onClose={() => setPanel(false)} onLook={load} />}
      {modals}
    </div>
  );
}

const MOBILE_Q = '(max-width: 640px)';
function useMobile() {
  const [m, setM] = useState(() => matchMedia(MOBILE_Q).matches);
  useEffect(() => {
    const q = matchMedia(MOBILE_Q); const on = () => setM(q.matches);
    q.addEventListener('change', on); return () => q.removeEventListener('change', on);
  }, []);
  return m;
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="chat-back" aria-label="Back to all chats" onClick={onClick}>
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 18l-6-6 6-6" /></svg>
    </button>
  );
}

/** One line of a message for the home list: markdown and file markers stripped. */
function previewText(t: string) {
  return t.replace(/^[ \t]*MEDIA:\s*\S*\/([^/\s]+)\s*$/gm, '📎 $1').replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>|~]+/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
}
function when(ts: number) {
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  if (now.getTime() - ts < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** Phone home: the default bot (chief of staff) up top, then every other bot and group chat, most recent first. */
type Modal = null | 'menu' | 'bot' | 'group' | 'sections';

function Home({ bots, groups, working, waiting, err, onOpen, modal, setModal, onSignOut, sections, onToggle }: {
  bots: Bot[]; groups: Group[]; working: Record<string, boolean>; waiting: Waiting[]; err: string; onOpen: (key: string) => void;
  modal: Modal; setModal: (m: Modal) => void; onSignOut: () => void; sections: sec.Sections; onToggle: (id: string) => void;
}) {
  const chief = bots.find((b) => b.isDefault) ?? null;
  const botRow = (b: Bot) => ({ key: b.name, at: b.last?.ts ?? b.lastActive ?? 0, bot: b, group: null as Group | null });
  const lay = sec.layout(bots.filter((b) => b !== chief).map((b) => b.name), sections);
  const byName = (n: string) => bots.find((b) => b.name === n)!;
  // Sections keep their own order; everything not in one (and every group chat) stays newest first.
  const rows = [
    ...lay.ungrouped.map((n) => botRow(byName(n))),
    ...groups.map((g) => ({ key: `g:${g.id}`, at: g.updatedAt, bot: null as Bot | null, group: g })),
  ].sort((a, b) => b.at - a.at);
  const needsBot = (n: string) => waiting.some((w) => w.bot === n && !w.group);
  const botFor = (id: string) => bots.find((b) => b.name === id) ?? { name: id, shape: null, color: null };
  const homeRow = (r: { key: string; at: number; bot: Bot | null; group: Group | null }) => (
    <li key={r.key}>
            <button className="home-row" onClick={() => onOpen(r.key)}>
              {r.bot ? <span className="needs-wrap"><Avatar bot={r.bot} size={48} working={!!working[r.bot.name]} />
                {waiting.some((w) => w.bot === r.bot!.name && !w.group) && <span className="needs-badge" aria-label="needs you">!</span>}</span>
                : <span className="needs-wrap"><span className="home-group-face">{r.group!.members.slice(0, 2).map((m) => <Avatar key={m.id} bot={botFor(m.id)} size={30} />)}</span>
                  {waiting.some((w) => w.group?.id === r.group!.id) && <span className="needs-badge" aria-label="needs you">!</span>}</span>}
              <span className="home-row-main">
                <span className="home-row-top">
                  <span className="home-row-name">{r.bot ? r.bot.title : r.group!.name}{r.group && <span className="home-group-icon" aria-label="group chat"> 👥</span>}</span>
                  {r.at > 0 && <span className="home-row-time">{when(r.at)}</span>}
                </span>
                <span className="home-row-sub">
                  {r.bot ? (r.bot.last ? `${r.bot.last.role === 'user' ? 'You: ' : ''}${previewText(r.bot.last.text)}` : r.bot.description || 'Say hi')
                    : r.group!.members.map((m) => (bots.find((b) => b.name === m.id)?.title ?? m.id)).join(', ')}
                </span>
              </span>
              {(r.bot ? r.bot.unread : r.group!.unread) && <span className="home-dot" aria-label="new messages" />}
            </button>
          </li>
  );
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (modal !== 'menu') return;
    const away = (e: PointerEvent) => { if (!menu.current?.contains(e.target as Node)) setModal(null); };
    document.addEventListener('pointerdown', away); return () => document.removeEventListener('pointerdown', away);
  }, [modal, setModal]);
  return (
    <main className="home">
      <header className="home-head">
        <Settings where="top" onSignOut={onSignOut} />
        <div className="home-new" ref={menu}>
          <button className="home-btn" aria-label="Add a bot or group chat" aria-expanded={modal === 'menu'} onClick={() => setModal(modal === 'menu' ? null : 'menu')}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
          </button>
          {modal === 'menu' && (
            <div className="rail-menu home-menu" role="menu">
              <button role="menuitem" onClick={() => setModal('bot')}>Add a bot</button>
              <button role="menuitem" onClick={() => setModal('group')} disabled={bots.length < 2}>New group chat</button>
              <button role="menuitem" onClick={() => setModal('sections')} disabled={bots.length < 2}>{sections.length ? 'Sections' : 'New section'}</button>
            </div>
          )}
        </div>
      </header>
      {err && <div className="banner">{err}</div>}
      {waiting.length > 0 && (
        <section className="needs-home" aria-label="Needs you">
          <h2 className="needs-title">Needs you <span className="needs-count">{waiting.length}</span></h2>
          <NeedsList waiting={waiting} bots={bots} onOpen={onOpen} />
        </section>
      )}
      {chief && (
        <button className="home-chief" onClick={() => onOpen(chief.name)} aria-label={`${chief.title}, chief of staff`}>
          <span className="home-chief-face">
            <BotFace name={chief.name} size={104} mood={working[chief.name] ? 'work' : 'idle'} look={chief} />
            <span className="home-star" aria-hidden>★</span>
            {waiting.some((w) => w.bot === chief.name && !w.group) ? <span className="needs-badge big" aria-label="needs you">!</span>
              : chief.unread && <span className="home-dot big" aria-label="new messages" />}
          </span>
          <span className="home-chief-name">{chief.title}</span>
          <span className="home-chief-role">Chief of staff</span>
        </button>
      )}
      {lay.sections.map((x) => (
        <section key={x.id} className="home-section" aria-label={sec.label(x)}>
          <button className="home-section-head" aria-expanded={!x.collapsed} onClick={() => onToggle(x.id)}>
            <span className="chev" aria-hidden>{x.collapsed ? '▸' : '▾'}</span>
            <span className="home-section-name">{sec.label(x)}</span>
            {x.collapsed && (x.shown.some(needsBot) ? <span className="needs-badge inline" aria-label="needs you">!</span>
              : x.shown.some((n) => byName(n).unread) && <span className="home-dot" aria-label="new messages" />)}
          </button>
          {!x.collapsed && <ul className="home-list">{x.shown.map((n) => homeRow(botRow(byName(n))))}</ul>}
        </section>
      ))}
      {lay.sections.length > 0 && rows.length > 0 && <div className="home-section-rest" aria-hidden />}
      <ul className="home-list">
        {rows.map(homeRow)}
      </ul>
    </main>
  );
}

const NOTIFY_TIP: Record<NotifyState, string> = {
  on: 'On for this device',
  off: 'Off for this device',
  blocked: 'Blocked for this site in your browser settings',
  install: 'On iPhone, add bot.space to your Home Screen first (Share → Add to Home Screen)',
  unsupported: 'This browser can’t show notifications',
};

/** A click anywhere on a Settings row works its control (the switch or the color picker), so the hover tells the truth. */
function rowClick(e: React.MouseEvent<HTMLDivElement>) {
  if ((e.target as HTMLElement).closest('button, input, a')) return;
  (e.currentTarget.querySelector('button[role="switch"]:not(:disabled), input[type="color"]') as HTMLElement | null)?.click();
}

/** The bubble's color as it renders now (a pick, else the theme's), as #rrggbb for the native picker. */
function shownBubble(who: Who): string {
  const probe = document.createElement('div');
  probe.style.background = `var(--bubble-${who})`;
  document.body.appendChild(probe);
  const rgb = getComputedStyle(probe).backgroundColor.match(/\d+(\.\d+)?/g) ?? ['0', '0', '0'];
  probe.remove();
  return '#' + rgb.slice(0, 3).map((n) => Math.round(Number(n)).toString(16).padStart(2, '0')).join('');
}

function BubbleRow({ who, label, theme }: { who: Who; label: string; theme: string }) {
  const [picked, setPicked] = useState(bubbleColor(who));
  const value = useMemo(() => picked ?? shownBubble(who), [picked, who, theme]);
  return (
    <div className="settings-row" onClick={rowClick}>
      <span>{label}<small>{picked ? <button className="link" onClick={() => { setBubbleColor(who, null); setPicked(null); }}>Reset to default</button> : 'Theme default'}</small></span>
      <input type="color" className="swatch" aria-label={`${label} color`} value={value}
        onChange={(e) => { setBubbleColor(who, e.target.value); setPicked(e.target.value); }} />
    </div>
  );
}

function Settings({ onSignOut, where = 'rail' }: { onSignOut?: () => void; where?: 'rail' | 'top' } = {}) {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<NotifyState | null>(null);
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState(currentTheme());
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState('');
  const [ver, setVer] = useState<{ commit: string | null; dirty?: boolean; at?: string } | null>(null);
  useEffect(() => { if (open && !ver) api.version().then(setVer, () => {}); }, [open, ver]);
  // Plan limits: re-read each time Settings opens (it's one read-only /usage call).
  const [usage, setUsage] = useState<Usage | null | 'failed'>(null);
  const [apps, setApps] = useState(false);
  const [live, setLive] = useState(false);
  useEffect(() => { if (open) api.usage().then(setUsage, () => setUsage('failed')); }, [open]);
  useEffect(() => { notifyState().then((s) => { setSt(s); if (s === 'on') resync().catch(() => {}); }, () => setSt('unsupported')); }, []);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away); window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc); };
  }, [open]);
  const flip = async () => {
    setBusy(true);
    setFailed('');
    try { setSt(st === 'on' ? await turnOff() : await turnOn()); }
    catch (e: any) { setFailed(`Couldn’t change that: ${String(e?.message ?? e).slice(0, 120)}`); setSt(await notifyState().catch(() => 'unsupported' as const)); }
    setBusy(false);
  };
  const canToggle = st === 'on' || st === 'off';
  return (
    <div className={`rail-item settings at-${where}`} ref={box}>
      <button className="rail-icon" title="Settings" aria-label="Settings" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68 1.65 1.65 0 0 0 10 3.17V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
      {open && (
        <div className="settings-menu" role="menu" aria-label="Settings">
          <div className="settings-row" onClick={rowClick}>
            <span>Notifications<small>{failed || (st ? NOTIFY_TIP[st] : '')}</small></span>
            <button role="switch" aria-checked={st === 'on'} aria-label="Notifications" className={`switch${st === 'on' ? ' on' : ''}`}
              disabled={!canToggle || busy} onClick={flip}><span /></button>
          </div>
          <div className="settings-row" onClick={rowClick}>
            <span>Dark mode</span>
            <button role="switch" aria-checked={theme === 'dark'} aria-label="Dark mode" className={`switch${theme === 'dark' ? ' on' : ''}`}
              onClick={() => setTheme(toggleTheme())}><span /></button>
          </div>
          <UsageRow usage={usage} />
          <button className="settings-row settings-link" onClick={() => { setLive(true); setOpen(false); }}>
            <span>Live view<small>All your bots in one room: who's working, asleep or needs you</small></span><span aria-hidden>›</span>
          </button>
          <button className="settings-row settings-link" onClick={() => { setApps(true); setOpen(false); }}>
            <span>Connected apps<small>Gmail, Shopify, Notion and more: connect or fix them here</small></span><span aria-hidden>›</span>
          </button>
          <BubbleRow who="user" label="Your bubbles" theme={theme} />
          <BubbleRow who="bot" label="Bot bubbles" theme={theme} />
          {onSignOut && <button className="settings-row settings-signout" onClick={onSignOut}>Sign out</button>}
          {ver?.commit && <p className="settings-version">Version {ver.commit}{ver.dirty ? ' · test build' : ''}{ver.at ? ` · ${fmtWhen(ver.at)}` : ''}</p>}
        </div>
      )}
      {apps && <ConnectionsSheet onClose={() => setApps(false)} />}
      {live && <LiveView onClose={() => setLive(false)} />}
    </div>
  );
}

function useEscape(onClose: () => void, enabled = true) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && enabled) onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [enabled, onClose]);
}

function AddBot({ onClose, onDone }: { onClose: () => void; onDone: (name: string) => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [shape, setShape] = useState<string | null>(null);
  const [color, setColor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEscape(onClose, !busy);
  const slug = title.trim() ? title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') : 'new';
  const auto = appearance(slug);
  return (
    <div className="modal-back" onClick={() => !busy && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="add-title" onClick={(e) => e.stopPropagation()}
        onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setErr('');
          try { onDone((await api.createBot(title.trim(), description.trim(), { ...(shape ? { shape } : {}), ...(color ? { color } : {}) })).name); }
          catch (x: any) { setErr(x.message); setBusy(false); }
        }}>
        <div className="modal-face"><BotFace name={slug} size={52} mood="look" look={{ shape, color }} /></div>
        <h2 id="add-title">Add a bot</h2>
        <p className="faint">Starts with your default bot&apos;s setup and skills.</p>
        <label>Name<input autoFocus required maxLength={40} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Tour Research" /></label>
        <div className="pick" role="radiogroup" aria-label="Face">
          {FACE_SHAPES.map((sh) => (
            <button key={sh} type="button" role="radio" aria-checked={spriteKind(slug, shape ?? auto.shape) === spriteKind('', sh)} aria-label={SHAPE_LABEL[sh]} title={SHAPE_LABEL[sh]}
              className={`pick-face${spriteKind(slug, shape ?? auto.shape) === spriteKind('', sh) ? ' on' : ''}`} onClick={() => setShape(sh)}>
              <BotFace name={slug} size={22} look={{ shape: sh, color: color ?? auto.color }} />
            </button>
          ))}
        </div>
        <div className="pick" role="radiogroup" aria-label="Colour">
          {FACE_COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c}
              className={`pick-color${color === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} />
          ))}
        </div>
        <div className="roles" role="group" aria-label="Start from a role">
          <span className="faint roles-label">Start from a role</span>
          {ROLES.map((r) => (
            <button key={r.label} type="button" className={`role-chip${description === r.mission ? ' on' : ''}`} aria-pressed={description === r.mission}
              onClick={() => { setDescription(r.mission); if (!title.trim()) setTitle(r.name); }}>{r.label}</button>
          ))}
        </div>
        <label>What it does<textarea rows={3} maxLength={400} value={description} onChange={(e) => setDescription(e.target.value)}
          placeholder="One or two sentences. It becomes the bot's mission." /></label>
        {err && <p className="err">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="ws-primary" disabled={busy || !title.trim()}>{busy ? 'Setting up…' : 'Add bot'}</button>
        </div>
      </form>
    </div>
  );
}

function NewGroup({ bots, onClose, onDone }: { bots: Bot[]; onClose: () => void; onDone: (id: string) => void }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEscape(onClose, !busy);
  const toggle = (n: string) => setPicked((p) => (p.includes(n) ? p.filter((x) => x !== n) : p.length < 6 ? [...p, n] : p));
  return (
    <div className="modal-back" onClick={() => !busy && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="group-title" onClick={(e) => e.stopPropagation()}
        onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setErr('');
          try { onDone((await api.createGroup(name.trim(), picked)).id); } catch (x: any) { setErr(x.message); setBusy(false); }
        }}>
        <h2 id="group-title">New group chat</h2>
        <p className="faint">Pick 2 to 6 bots. Each one answers in the room, and you can read along and jump in. Type @name to ask one bot.</p>
        <label>Name<input autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Launch planning" /></label>
        <div className="pick-bots">
          {bots.map((b) => (
            <button key={b.name} type="button" className={`pick-bot${picked.includes(b.name) ? ' on' : ''}`} aria-pressed={picked.includes(b.name)} onClick={() => toggle(b.name)}>
              <Avatar bot={b} size={22} /> {b.title}
            </button>
          ))}
        </div>
        {err && <p className="err">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="ws-primary" disabled={busy || !name.trim() || picked.length < 2}>{busy ? 'Starting…' : 'Start group chat'}</button>
        </div>
      </form>
    </div>
  );
}

/** A section header in the rail: tap to fold. Folded, it still shows "!" or a dot when a bot inside needs you. */
function RailSection({ section, needs, unread, onToggle }: { section: sec.Section; needs: boolean; unread: boolean; onToggle: () => void }) {
  return (
    <button className="rail-section" title={sec.label(section)} aria-expanded={!section.collapsed} aria-label={`${sec.label(section)} section`} onClick={onToggle}>
      <span className="chev" aria-hidden>{section.collapsed ? '▸' : '▾'}</span>
      <span className="rail-section-name">{sec.label(section)}</span>
      {section.collapsed && (needs ? <span className="needs-badge" aria-label="needs you">!</span> : unread && <span className="rail-unread" aria-label="new messages" />)}
    </button>
  );
}

/** Create, rename, order and delete sections, and put bots in them. The chief of staff and group chats stay where they are. */
function SectionsSheet({ bots, sections, onChange, onClose }: { bots: Bot[]; sections: sec.Sections; onChange: (s: sec.Sections) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  useEscape(onClose);
  const chief = bots.find((b) => b.isDefault);
  const roster = bots.filter((b) => b !== chief).map((b) => b.name);
  const lay = sec.layout(roster, sections);
  const title = (n: string) => bots.find((b) => b.name === n)?.title ?? n;
  const botLine = (n: string, inSection: boolean) => (
    <li key={n} className="sec-bot">
      <Avatar bot={bots.find((b) => b.name === n)!} size={22} /><span className="sec-bot-name">{title(n)}</span>
      {inSection && <>
        <button type="button" className="ghost sec-step" aria-label={`Move ${title(n)} up`} onClick={() => onChange(sec.moveBot(sections, n, -1, roster))}>↑</button>
        <button type="button" className="ghost sec-step" aria-label={`Move ${title(n)} down`} onClick={() => onChange(sec.moveBot(sections, n, 1, roster))}>↓</button>
      </>}
      <select aria-label={`Section for ${title(n)}`} value={lay.sections.find((x) => x.shown.includes(n))?.id ?? ''}
        onChange={(e) => onChange(sec.place(sections, n, e.target.value || null))}>
        <option value="">No section</option>
        {sections.map((x) => <option key={x.id} value={x.id}>{sec.label(x)}</option>)}
      </select>
    </li>
  );
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal sec-sheet" role="dialog" aria-modal="true" aria-labelledby="sec-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="sec-title">Sections</h2>
        <p className="faint">Group your bots under headings you can fold away. {chief ? `${chief.title} stays on top and group` : 'Group'} chats stay where they are. Saved on this device.</p>
        <form className="sec-new" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onChange(sec.add(sections, name, crypto.randomUUID())); setName(''); } }}>
          <input autoFocus maxLength={30} value={name} onChange={(e) => setName(e.target.value)} placeholder="New section, e.g. Clients" aria-label="New section name" />
          <button className="ws-primary" disabled={!name.trim()}>Add</button>
        </form>
        {lay.sections.map((x, i) => (
          <div key={x.id} className="sec-block">
            <div className="sec-head">
              <input value={x.name} maxLength={30} aria-label="Section name" onChange={(e) => onChange(sec.rename(sections, x.id, e.target.value))} />
              <button type="button" className="ghost sec-step" aria-label={`Move ${sec.label(x)} up`} disabled={i === 0} onClick={() => onChange(sec.moveSection(sections, x.id, -1))}>↑</button>
              <button type="button" className="ghost sec-step" aria-label={`Move ${sec.label(x)} down`} disabled={i === sections.length - 1} onClick={() => onChange(sec.moveSection(sections, x.id, 1))}>↓</button>
              <button type="button" className="ghost sec-del" aria-label={`Delete ${sec.label(x)}`} title="Delete the section (its bots move to No section)" onClick={() => onChange(sec.remove(sections, x.id))}>Delete</button>
            </div>
            {x.shown.length ? <ul className="sec-bots">{x.shown.map((n) => botLine(n, true))}</ul> : <p className="faint sec-empty">No bots yet: pick this section next to a bot below.</p>}
          </div>
        ))}
        {lay.ungrouped.length > 0 && (
          <div className="sec-block">
            <div className="sec-head"><span className="sec-rest">No section</span></div>
            <ul className="sec-bots">{lay.ungrouped.map((n) => botLine(n, false))}</ul>
          </div>
        )}
        <div className="modal-actions"><button type="button" className="ws-primary" onClick={onClose}>Done</button></div>
      </div>
    </div>
  );
}

function Avatar({ bot, working, size = 40, look }: { bot: Pick<Bot, 'name' | 'shape' | 'color'>; working?: boolean; size?: number; look?: boolean }) {
  return <span className="avatar" style={{ width: size, height: size }}><BotFace name={bot.name} size={size} mood={working ? 'work' : look ? 'look' : 'idle'} look={bot} /></span>;
}

function RailGroup({ group, bots, on, needs, unread, onClick }: { group: Group; bots: Bot[]; on: boolean; needs: boolean; unread: boolean; onClick: () => void }) {
  const faces = group.members.slice(0, 2).map((m) => bots.find((b) => b.name === m.profile) ?? { name: m.profile, shape: null, color: null });
  return (
    <div className="rail-item">
      <button className={`rail-bot rail-group${on ? ' on' : ''}`} aria-label={group.name} aria-current={on} title={group.name} onClick={onClick}>
        <span className="group-faces">{faces.map((f, i) => <Avatar key={i} bot={f} size={24} />)}</span>
        {needs ? <span className="needs-badge" aria-label="needs you">!</span>
          : unread && <span className="rail-unread" aria-label="new messages" />}
      </button>
    </div>
  );
}

function RailBot({ bot, on, working, needs, unread, onClick }: { bot: Bot; on: boolean; working: boolean; needs: boolean; unread: boolean; onClick: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <div className="rail-item" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button className={`rail-bot${on ? ' on' : ''}`} aria-label={working ? `${bot.title}, working` : bot.title} aria-current={on} onClick={onClick}
        onFocus={() => setHover(true)} onBlur={() => setHover(false)}>
        <Avatar bot={bot} size={38} working={working} look={hover} />
        {needs ? <span className="needs-badge" aria-label="needs you">!</span>
          : unread && <span className="rail-unread" aria-label="new messages" />}
      </button>
      {hover && (
        <div className="rail-tip" role="tooltip">
          <div className="rail-tip-head"><Avatar bot={bot} size={16} /> {bot.title}</div>
          {bot.description && <div className="rail-tip-body">{bot.description}</div>}
        </div>
      )}
    </div>
  );
}

function BotPanel({ bot, onClose, onLook }: { bot: Bot; onClose: () => void; onLook: () => void }) {
  const [picking, setPicking] = useState(false);
  const [tab, setTab] = useState<'activity' | 'library'>('activity');
  const [routines, setRoutines] = useState<Routine[] | null>(null);
  const [files, setFiles] = useState<LibFile[] | null>(null);
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [err, setErr] = useState('');
  const [more, setMore] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const reload = useCallback(() => api.routines(bot.name).then(setRoutines, (e) => setErr(e.message)), [bot.name]);
  // While a Run now is going, check on it every few seconds.
  const runningNow = !!routines?.some((r) => r.run?.state === 'running');
  useEffect(() => { if (!runningNow) return; const t = setInterval(reload, 4000); return () => clearInterval(t); }, [runningNow, reload]);
  useEffect(() => {
    setErr('');
    if (tab === 'activity') reload();
    else {
      api.files(bot.name).then(setFiles, (e) => setErr(e.message));
      api.shelf(bot.name).then(setShelf, (e) => setErr(e.message));
    }
  }, [tab, bot.name, reload]);
  const sent = files?.filter((f) => f.area === 'sent') ?? [];
  const own = files?.filter((f) => f.area === 'bot') ?? [];
  const fileList = (list: LibFile[], cap: number) => (
    <div className="panel-box">
      {list.length === 0 && <p className="faint panel-empty">Nothing here yet.</p>}
      {list.slice(0, cap).map((f) => (
        <a key={f.area + f.path} className="file-row" href={api.fileUrl(bot.name, f)} download title={f.path}>
          <span className="file-icon" aria-hidden>{/\.(png|jpe?g|gif|webp|heic)$/i.test(f.name) ? '▧' : '▤'}</span>
          <span className="file-name">{f.name}</span>
          <span className="file-size">{fmtSize(f.size)}</span>
        </a>
      ))}
      {list.length > cap && !more && <button className="link-btn" onClick={() => setMore(true)}>Show more</button>}
    </div>
  );
  return (
    <aside className="panel" aria-label={`${bot.title} details`}>
      <button className="panel-close" aria-label="Close" onClick={onClose}>✕</button>
      <div className="panel-id">
        <PanelFace bot={bot} onClick={() => setPicking(true)} />
        {picking && <LookPicker bot={bot} onClose={() => setPicking(false)} onSaved={() => { setPicking(false); onLook(); }} />}
        <h2>{bot.title}</h2>
        {bot.description && <p className="panel-desc">{bot.description}</p>}
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'activity'} className={tab === 'activity' ? 'on' : ''} onClick={() => setTab('activity')}>Activity</button>
        <button role="tab" aria-selected={tab === 'library'} className={tab === 'library' ? 'on' : ''} onClick={() => setTab('library')}>Library</button>
      </div>
      {err && <p className="err panel-empty">{err}</p>}
      {tab === 'activity' && (
        <section>
          <div className="panel-h-row">
            <h3 className="panel-h">Routines</h3>
            {editing === null && <button className="link-btn" onClick={() => setEditing('new')}>+ New routine</button>}
          </div>
          {editing === 'new' && <RoutineForm bot={bot} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
          <div className="panel-box">
            {routines === null && !err && <p className="faint panel-empty">Loading…</p>}
            {routines?.length === 0 && editing !== 'new' && <p className="faint panel-empty">No routines yet. Add one, or ask {bot.title} to set one up.</p>}
            {routines?.map((r) => editing === r.id
              ? <RoutineForm key={r.id} bot={bot} routine={r} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />
              : <RoutineRow key={r.id} bot={bot} r={r} onEdit={() => setEditing(r.id)} onChanged={reload} onErr={setErr} />)}
          </div>
        </section>
      )}
      {tab === 'library' && (
        <section>
          <h3 className="panel-h">Briefs</h3>
          <div className="panel-box">
            {shelf === null && !err && <p className="faint panel-empty">Loading…</p>}
            {shelf?.briefs.length === 0 && <p className="faint panel-empty">No briefs yet.</p>}
            {shelf?.briefs.slice(0, more ? 200 : 5).map((b) => (
              <a key={b.id} className="file-row" href={`/briefs/${b.id}`} title={b.summary}>
                <span className="file-icon" aria-hidden>▤</span>
                <span className="file-name">{b.title}</span>
                <span className="file-size">{when(b.created)}</span>
              </a>
            ))}
          </div>
          <h3 className="panel-h">From the chat</h3>
          <div className="panel-box">
            {shelf?.made.length === 0 && <p className="faint panel-empty">No photos or files sent yet.</p>}
            {shelf && shelf.made.some((f) => f.image) && (
              <div className="shelf-pics">
                {shelf.made.filter((f) => f.image).slice(0, more ? 60 : 6).map((f) => (
                  <a key={f.path} href={mediaUrl(bot.name, f.path)} target="_blank" rel="noopener noreferrer" title={f.name}>
                    <img src={mediaUrl(bot.name, f.path)} alt={f.name} loading="lazy" /></a>
                ))}
              </div>
            )}
            {shelf?.made.filter((f) => !f.image).slice(0, more ? 200 : 5).map((f) => (
              <a key={f.path} className="file-row" href={mediaUrl(bot.name, f.path)} download={f.name} title={f.name}>
                <span className="file-icon" aria-hidden>📎</span>
                <span className="file-name">{f.name}</span>
                <span className="file-size">{fmtSize(f.size)}</span>
              </a>
            ))}
          </div>
          <h3 className="panel-h">Sent to {bot.title}</h3>
          {files === null && !err ? <p className="faint panel-empty">Loading…</p> : fileList(sent, more ? 200 : 5)}
          <h3 className="panel-h">{bot.title}&apos;s files</h3>
          {files !== null && fileList(own, more ? 200 : 5)}
        </section>
      )}
    </aside>
  );
}

function RoutineRow({ bot, r, onEdit, onChanged, onErr }: { bot: Bot; r: Routine; onEdit: () => void; onChanged: () => void; onErr: (s: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [runs, setRuns] = useState<RoutineRun[] | null | 'open'>(null);
  const op = async (o: 'pause' | 'resume' | 'remove' | 'run' | 'mute' | 'unmute') => {
    setBusy(true);
    try { await api.routineOp(bot.name, r.id, o); onChanged(); } catch (e: any) { onErr(e.message); }
    setBusy(false); setConfirm(false);
  };
  const history = () => {
    if (runs) { setRuns(null); return; }
    setRuns('open');
    api.routineRuns(bot.name, r.id).then(setRuns, (e) => { onErr(e.message); setRuns(null); });
  };
  const running = r.run?.state === 'running';
  const pins = [r.model && `model ${r.model}`, r.reasoning && `reasoning ${r.reasoning}`].filter(Boolean).join(' · ');
  return (
    <div className="routine">
      <div className="routine-name">{r.name}{!r.enabled && <span className="tag">Paused</span>}{r.muted && <span className="tag">Muted</span>}</div>
      <div className="routine-meta" title={r.schedule}>{humanCron(r.schedule)}{r.enabled && r.nextRun ? ` · next ${fmtWhen(r.nextRun)}` : ''}{r.lastStatus ? ` · last ${r.lastStatus}` : ''}</div>
      {pins && <div className="routine-meta">{pins}</div>}
      {running && <div className="routine-meta shimmer">Running now… results land in the chat</div>}
      {r.run?.state === 'failed' && <div className="routine-meta err">Run now didn&apos;t finish: {r.run.error}</div>}
      {runs && (runs === 'open' ? <p className="faint">Loading runs…</p> : runs.length === 0 ? <p className="faint">No runs yet.</p> : (
        <ol className="routine-runs">{runs.map((x) => (
          <li key={x.id}><span className={x.status === 'completed' ? '' : 'err'}>{x.status}</span> <span className="faint">{fmtWhen(x.at)}{x.source !== 'builtin' ? ` · ${x.source.replace(/_/g, ' ')}` : ''}</span></li>
        ))}</ol>
      ))}
      <div className="routine-acts">
        {confirm ? <>
          <span className="faint">Delete this routine?</span>
          <button className="link-btn danger" disabled={busy} onClick={() => op('remove')}>Delete</button>
          <button className="link-btn" disabled={busy} onClick={() => setConfirm(false)}>Keep</button>
        </> : <>
          <button className="link-btn" disabled={busy || running} onClick={() => op('run')}>{running ? 'Running…' : 'Run now'}</button>
          <button className="link-btn" disabled={busy} onClick={onEdit}>Edit</button>
          <button className="link-btn" disabled={busy} onClick={history} aria-expanded={!!runs}>History</button>
          <button className="link-btn" disabled={busy} onClick={() => op(r.muted ? 'unmute' : 'mute')} title="Muted routines still run and post in the chat, without a notification">{r.muted ? 'Unmute' : 'Mute'}</button>
          <button className="link-btn" disabled={busy} onClick={() => op(r.enabled ? 'pause' : 'resume')}>{r.enabled ? 'Pause' : 'Resume'}</button>
          <button className="link-btn" disabled={busy} onClick={() => setConfirm(true)}>Delete</button>
        </>}
      </div>
    </div>
  );
}

function RoutineForm({ bot, routine, onCancel, onSaved }: { bot: Bot; routine?: Routine; onCancel: () => void; onSaved: () => void }) {
  const [name, setName] = useState(routine?.name ?? '');
  const [prompt, setPrompt] = useState(routine?.prompt ?? '');
  const [when, setWhen] = useState(() => parseSchedule(routine?.schedule ?? '0 9 * * *'));
  const [model, setModel] = useState(routine?.model ?? '');
  const [reasoning, setReasoning] = useState(routine?.reasoning ?? '');
  const [models, setModels] = useState<{ provider: string; models: string[] } | null>(null);
  useEffect(() => { if (routine) api.routineModels(bot.name).then(setModels, () => setModels({ provider: '', models: [] })); }, [routine, bot.name]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const schedule = buildSchedule(when);
  const set = (patch: Partial<typeof when>) => setWhen((w) => ({ ...w, ...patch }));
  return (
    <form className="routine-form" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr('');
      const v: RoutineInput = { name: name.trim(), schedule, prompt: prompt.trim() };
      // Pins are edit-only (a new routine follows the bot). Model changes only if the list loaded.
      if (routine) {
        v.reasoning = reasoning;
        if (models) { v.model = model; v.provider = model ? (model === routine.model && routine.provider ? routine.provider : models.provider) : ''; }
      }
      try { if (routine) await api.editRoutine(bot.name, routine.id, v); else await api.addRoutine(bot.name, v); onSaved(); }
      catch (x: any) { setErr(x.message); setBusy(false); }
    }}>
      <label>Name<input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Morning inbox sweep" autoFocus={!routine} /></label>
      <label>When
        <select value={when.freq} onChange={(e) => set({ freq: e.target.value as Freq, custom: e.target.value === 'custom' ? schedule : when.custom })}>
          <option value="daily">Every day</option>
          <option value="weekdays">Weekdays</option>
          <option value="weekly">Once a week</option>
          <option value="hourly">Every few hours</option>
          <option value="custom">Custom</option>
        </select>
      </label>
      <div className="routine-when">
        {when.freq === 'weekly' && (
          <select aria-label="Day" value={when.day} onChange={(e) => set({ day: +e.target.value })}>
            {DAY_NAMES.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        )}
        {(when.freq === 'daily' || when.freq === 'weekdays' || when.freq === 'weekly') &&
          <input aria-label="Time" type="time" required value={when.time} onChange={(e) => set({ time: e.target.value })} />}
        {when.freq === 'hourly' && (
          <select aria-label="Every" value={when.every} onChange={(e) => set({ every: +e.target.value })}>
            {HOURS.map((n) => <option key={n} value={n}>{n === 1 ? 'Every hour' : `Every ${n} hours`}</option>)}
          </select>
        )}
        {when.freq === 'custom' && <input aria-label="Schedule" required value={when.custom} onChange={(e) => set({ custom: e.target.value })} placeholder="cron, e.g. 30 8 * * 1,3,5" />}
      </div>
      <p className="faint routine-preview">{schedule ? humanCron(schedule) : 'Pick when it runs'} · server time</p>
      <label>What to do<textarea required rows={4} maxLength={8000} value={prompt} onChange={(e) => setPrompt(e.target.value)}
        readOnly={!!routine && !routine.promptFull} placeholder={`What ${bot.title} should do each time, as you'd ask it in chat.`} /></label>
      {routine && !routine.promptFull && <p className="faint">Only a preview of these instructions could be loaded, so they can&apos;t be changed here.</p>}
      {routine && <div className="routine-when">
        <label>Model<select value={model} onChange={(e) => setModel(e.target.value)} disabled={!models}>
          <option value="">{models ? "Bot's model" : 'Loading…'}</option>
          {model && !models?.models.includes(model) && <option value={model}>{model}</option>}
          {models?.models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select></label>
        <label>Reasoning<select value={reasoning} onChange={(e) => setReasoning(e.target.value)}>
          <option value="">Bot&apos;s setting</option>
          {['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((x) => <option key={x} value={x}>{x}</option>)}
        </select></label>
      </div>}
      {!routine && <p className="faint">Results show up in this chat.</p>}
      {err && <p className="err">{err}</p>}
      <div className="modal-actions">
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className="ws-primary" disabled={busy || !name.trim() || !prompt.trim() || !schedule}>{busy ? 'Saving…' : routine ? 'Save' : 'Add routine'}</button>
      </div>
    </form>
  );
}

/** The panel's big face: glancing around on its own, turning to you on hover. */
function PanelFace({ bot, onClick }: { bot: Bot; onClick: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <button type="button" className="panel-face" aria-label={`Change ${bot.title}'s look`} title="Change look"
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onClick={onClick}>
      <Avatar bot={bot} size={64} look={hover} />
    </button>
  );
}

/** Pick one of the three faces and a colour for a bot; saved to Hermes, so Desktop shows it too. */
function LookPicker({ bot, onClose, onSaved }: { bot: Bot; onClose: () => void; onSaved: () => void }) {
  const auto = appearance(bot.name);
  const startKind = spriteKind(bot.name, bot.shape);
  const [shape, setShape] = useState(KIND_SHAPE[startKind]);
  const [color, setColor] = useState(bot.color ?? (FACE_COLORS.includes(auto.color) ? auto.color : FACE_COLORS[0]));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEscape(onClose, !busy);
  return (
    <div className="modal-back" onClick={() => !busy && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="look-title" onClick={(e) => e.stopPropagation()}
        onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setErr('');
          try { await api.setLook(bot.name, { shape, color }); onSaved(); }
          catch (x: any) { setErr(x.message); setBusy(false); }
        }}>
        <div className="modal-face"><BotFace name={bot.name} size={52} mood="look" look={{ shape, color }} /></div>
        <h2 id="look-title">{bot.title}&apos;s look</h2>
        <div className="pick" role="radiogroup" aria-label="Face">
          {FACE_SHAPES.map((sh) => (
            <button key={sh} type="button" role="radio" aria-checked={shape === sh} aria-label={SHAPE_LABEL[sh]} title={SHAPE_LABEL[sh]}
              className={`pick-face${shape === sh ? ' on' : ''}`} onClick={() => setShape(sh)}>
              <BotFace name={bot.name} size={22} look={{ shape: sh, color }} />
            </button>
          ))}
        </div>
        <div className="pick" role="radiogroup" aria-label="Colour">
          {FACE_COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c}
              className={`pick-color${color === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} />
          ))}
        </div>
        {err && <p className="err">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="ws-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}

function fmtSize(n: number) { return n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`; }
function fmtWhen(iso: string) {
  const d = new Date(iso); if (isNaN(+d)) return iso;
  return `${dayLabel(d)} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

type Pending = { clientId: string; at: number; text: string; files: string[]; images: File[]; staged: StagedImage[] | null; state: 'sending' | 'sent' | 'failed'; error?: string };
type Live = { bubbles: string[]; step: string | null; steps: Step[] };

function Chat({ bot, onOut, onBack, onPanel, onWorking, onSeen, picker }: { bot: Bot; onOut: () => void; onBack?: () => void; onPanel: () => void; onWorking: (w: boolean) => void; onSeen: () => void; picker?: React.ReactNode }) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [connection, setConnection] = useState<Connection | null>(null);
  const yes = useSayYes(prompts, (id, r) => api.answer(bot.name, id, r));
  const clearYes = yes.clear;
  const [running, setRunning] = useState(false);
  const [live, setLive] = useState<Live>({ bubbles: [], step: null, steps: [] });
  const [pending, setPending] = useState<Pending[]>([]);
  const [online, setOnline] = useState(true);
  const [err, setErr] = useState('');
  const [stopping, setStopping] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const cmds = useCommands();
  const [notes, setNotes] = useState<Note[]>([]);
  const [info, setInfo] = useState<ChatInfo | null>(null);
  const [models, setModels] = useState<{ choices: ModelChoices; filter: string } | null>(null);
  const [sys, setSys] = useState<NonNullable<CommandResult['confirm']> | null>(null);
  const [restore, setRestore] = useState<{ text: string; n: number } | null>(null);
  const [calling, setCalling] = useState(() => { if (callFor !== bot.name) return false; callFor = null; return true; });
  const loadInfo = useCallback(() => { api.info(bot.name).then(setInfo, () => {}); }, [bot.name]);
  useEffect(() => { setNotes([]); setInfo(null); loadInfo(); }, [loadInfo]);
  const note = (n: Omit<Note, 'id'>, id: string = crypto.randomUUID()) => {
    stick.current = true;
    setNotes((ns) => [...ns.filter((x) => x.id !== id), { ...n, id }]);
    return id;
  };

  const refresh = useCallback(async () => {
    try {
      const h = await api.history(bot.name);
      setMessages(h.messages); setPrompts(h.prompts); setConnection(h.connection ?? null); setRunning(h.running); setErr('');
      if (!h.running) setLive({ bubbles: [], step: null, steps: [] });
      // A pending send is done once its text shows up as a stored user turn.
      // Only turns stored after the send count, so resending an old line ("ok") doesn't vanish early.
      setPending((p) => p.filter((x) => x.state === 'failed' || !h.messages.some((m) => m.role === 'user' && m.text.trim() === x.text.trim() && (!m.ts || m.ts >= x.at - 5000))));
    } catch (e: any) { if (e instanceof SignedOut) onOut(); else setErr(e.message); }
  }, [bot.name, onOut]);

  useEffect(() => onWorking(running), [running, onWorking]);
  // Leaving the chat: its badge would otherwise stick (nothing else watches it), hiding the unread dot.
  const onWorkingRef = useRef(onWorking); onWorkingRef.current = onWorking;
  useEffect(() => () => onWorkingRef.current(false), []);
  // Looking at a chat marks its replies seen (on open, and when a reply lands while it is on screen).
  const onSeenRef = useRef(onSeen); onSeenRef.current = onSeen;
  const markSeen = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    api.seen(bot.name).then(() => onSeenRef.current(), () => {});
  }, [bot.name]);
  useEffect(() => {
    markSeen();
    document.addEventListener('visibilitychange', markSeen);
    return () => document.removeEventListener('visibilitychange', markSeen);
  }, [markSeen]);

  useEffect(() => stream(bot.name, (e: BotEvent) => {
    switch (e.type) {
      case 'working': setRunning(true); break;
      case 'delta': setRunning(true); setLive((l) => {
        const b = l.bubbles.length ? [...l.bubbles] : [''];
        b[b.length - 1] += e.text; return { ...l, bubbles: b };
      }); break;
      case 'tool': case 'tool.done': case 'thought': case 'agent': setRunning(true); setLive((l) => ({ ...l, steps: applyLive(l.steps, e) })); break;
      case 'step': setRunning(true); setLive((l) => ({ ...l,
        step: e.label, bubbles: l.bubbles.length && l.bubbles[l.bubbles.length - 1].trim() ? [...l.bubbles, ''] : l.bubbles,
      })); break;
      // Read again shortly after: the first read can land before Hermes has stored the reply.
      // The turn the chat answer let through is over: its "Approved/Rejected via chat" copy has done its job.
      case 'complete': refresh(); setTimeout(refresh, 1500); markSeen(); loadInfo(); clearYes(); break;
      case 'aside': note({ title: e.title, text: e.text }); break;
      case 'prompt': setPrompts((p) => [...p.filter((x) => x.id !== e.prompt.id), e.prompt]); markSeen(); break;
      case 'prompt.settled': setPrompts((p) => p.filter((x) => x.id !== e.id)); break;
      // Every frame carries the full snapshot; an older frame (same op, seq not higher) moves nothing.
      case 'connection': setConnection((c) => c && c.opId === e.connection.opId && c.seq >= e.connection.seq && !e.connection.settled ? c : e.connection);
        if (!e.connection.settled) markSeen(); break;
      case 'history.changed': refresh(); break;
    }
  }, refresh, setOnline), [bot.name, refresh, markSeen, loadInfo, clearYes]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  const [quote, setQuote] = useState<{ text: string; n: number } | null>(null);

  const react = async (rowId: number, emoji: string | null) => {
    try {
      const r = await api.react(bot.name, rowId, emoji);
      setMessages((ms) => ms && ms.map((m) => (m.rowId === r.rowId ? { ...m, reactions: r.reactions } : m)));
    } catch (e: any) { if (e instanceof SignedOut) onOut(); else setErr(e.message); }
  };

  // Images upload only now, right before the prompt: a queued image can't be taken back in canonical mode.
  // The staged paths ride on the send; Retry reuses them (no re-upload), so the bot never gets duplicates.
  const send = async (text: string, clientId: string = crypto.randomUUID(), files: string[] = [], images: File[] = [], staged: StagedImage[] | null = null) => {
    stick.current = true;
    yes.clear();
    setNotes([]); // command notes are replies to you, not part of the conversation; a new message moves on from them
    const upd = (patch: Partial<Pending>) => setPending((p) => p.map((x) => (x.clientId === clientId ? { ...x, ...patch } : x)));
    setPending((p) => [...p.filter((x) => x.clientId !== clientId), { clientId, at: Date.now(), text, files, images, staged, state: 'sending' }]);
    try {
      if (!staged) {
        const up: StagedImage[] = [];
        for (const img of images) {
          const a = await api.attach(bot.name, img.name, img.type || 'image/png', await readBase64(img));
          up.push({ path: a.path, mime: a.mime || img.type || 'image/png' });
        }
        staged = up; upd({ staged: up });
      }
      await api.send(bot.name, text, clientId, staged);
      setRunning(true);
      upd({ state: 'sent' });
    } catch (e: any) {
      if (e instanceof SignedOut) return onOut();
      // The server forgot the staged images (it restarted): Retry uploads them again.
      upd({ state: 'failed', error: e.message, ...(/upload expired/.test(e.message) ? { staged: null } : {}) });
    }
  };

  const stop = async () => {
    setStopping(true);
    try {
      const r = await api.stop(bot.name);
      if (!r.stopped) setErr('Stop was sent but the bot is still working. Try again.');
      await refresh();
    } catch (e: any) { setErr(e.message); }
    setStopping(false);
  };

  // A slash command: answered by Hermes (or bot.space), shown as a note here, never sent to the bot as text.
  const runCommand = async (cmd: Cmd, arg: string) => {
    const title = `/${cmd.name}${arg ? ` ${arg.length > 60 ? `${arg.slice(0, 60)}…` : arg}` : ''}`;
    const id = note({ title, text: '…' });
    try {
      const r = await api.command(bot.name, cmd.name, arg);
      if (cmd.name === 'new') setNotes([]);
      if (r.models) { setNotes((ns) => ns.filter((x) => x.id !== id)); setModels({ choices: r.models, filter: arg }); }
      else if (r.confirm) { setNotes((ns) => ns.filter((x) => x.id !== id)); setSys(r.confirm); }
      else if (r.text) note({ title, text: r.text }, id);
      else setNotes((ns) => ns.filter((x) => x.id !== id));
      if (r.restore) setRestore({ text: r.restore, n: Date.now() });
      if (r.sent) setRunning(true);
      if (r.refresh || r.sent) await refresh();
    } catch (e: any) {
      if (e instanceof SignedOut) return onOut();
      note({ title, text: e.message, tone: 'err' }, id);
    }
    loadInfo();
  };

  const liveBubbles = live.bubbles.map((b) => b.trim()).filter(Boolean);
  const failedAt = failedAnchors(pending.filter((p) => p.state === 'failed'), messages ?? []);
  const pendingBubble = (p: Pending) => (
    <div key={p.clientId} className={`msg user ${p.state}`}>
      {p.files.length > 0 && <div className="sent-files">{p.files.map((f) => <span key={f} className="chip">{f}</span>)}</div>}
      <div className="bubble">{p.text}</div>
      {p.state === 'sending' && <div className="meta">Sending…</div>}
      {p.state === 'failed' && <div className="meta err">Not sent: {p.error}. <button className="link" onClick={() => send(p.text, p.clientId, p.files, p.images, p.staged)}>Retry</button></div>}
    </div>
  );
  return (
    <main className="chat">
      <header className="chat-head">
        {onBack && <BackButton onClick={onBack} />}
        <button className="pill" onClick={onPanel}><Avatar bot={bot} size={22} /> {bot.title}</button>
        {picker}
        {!online && <span className="offline">Reconnecting…</span>}
        <button className="icon-btn call-btn" onClick={() => setCalling(true)} aria-label={`Call ${bot.title}`} title="Call">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z" /></svg>
        </button>
      </header>
      {calling && <CallSheet bot={bot} face={<Avatar bot={bot} size={96} />} onClose={() => { setCalling(false); refresh(); }} onOut={onOut} />}
      <div className="scroll" ref={scroller} onScroll={(e) => {
        const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}>
        <div className="column">
          {messages === null && !err && <p className="faint center">Loading…</p>}
          {messages?.length === 0 && pending.length === 0 && <p className="faint empty-hint">Say hi to {bot.title}.</p>}
          {failedAt.get('')?.map(pendingBubble)}
          {messages && withDays(messages).map((m) => m.day
            ? <div key={`d${m.key}`} className="day">{m.day}</div>
            : [<Bubble key={m.msg!.id} bot={bot.name} m={m.msg!} onReact={react}
                onReply={(t) => setQuote({ text: t, n: Date.now() })} />, ...(failedAt.get(m.msg!.id)?.map(pendingBubble) ?? [])])}
          {pending.filter((p) => p.state !== 'failed').map(pendingBubble)}
          {notes.map((n) => <NoteCard key={n.id} note={n} bot={bot.name} onClose={() => setNotes((ns) => ns.filter((x) => x.id !== n.id))} />)}
          {running && liveBubbles.map((b, i) => <Bubble key={`live${i}`} bot={bot.name} m={{ id: `live${i}`, rowId: null, role: 'assistant', text: b, ts: null, reactions: [] }} />)}
          {yes.card}
          {prompts.map((p) => <PromptCard key={p.id} p={p} bot={bot.name} onDone={refresh} onErr={setErr} />)}
          {connection && <ConnectionCard c={connection} bot={bot.name} onErr={setErr} />}
          {running && (
            <StepsRow live steps={live.steps} head={<><Avatar bot={bot} size={22} working /><span className="shimmer">{live.step ?? 'Thinking'}</span>
              {live.steps.length > 0 && <span className="faint steps-count">{live.steps.filter((x) => x.kind === 'tool').length}</span>}</>} />
          )}
        </div>
      </div>
      {err && <div className="banner">{err} <button onClick={() => { setErr(''); refresh(); }}>Retry</button></div>}
      <Composer bot={bot.name} quote={quote} running={running} onStop={stop}
        onSend={async (t, files, images) => {
          let r: 'done' | 'send' | 'many';
          try { r = await yes.intercept(t, files.length + images.length); }
          catch (e: any) { if (e instanceof SignedOut) return onOut(); setErr(e.message); setRestore({ text: t, n: Date.now() }); refresh(); return; }
          if (r === 'done') { stick.current = true; refresh(); return; }
          send(t, undefined, files, images);
          if (r === 'many') note(MANY_HINT);
        }}
        stopping={stopping} placeholder={`Message ${bot.title}, or / for commands`} onErr={setErr}
        commands={cmds} onCommand={runCommand} restore={restore} />
      <InfoLine info={info} />
      {models && <ModelSheet bot={bot.name} title={bot.title} choices={models.choices} filter={models.filter} onClose={() => setModels(null)}
        onDone={(text) => { setModels(null); note({ title: '/model', text }); loadInfo(); }} />}
      {sys && <SystemSheet op={sys.op} busy={sys.busy} onClose={() => setSys(null)}
        onDone={(title, text, ok) => { setSys(null); note({ title, text, tone: ok ? undefined : 'err' }); loadInfo(); refresh(); }} />}
    </main>
  );
}

type GroupPending = { clientId: string; at: number; text: string; state: 'sending' | 'sent' | 'failed'; error?: string };

function GroupChat({ group, bots, onOut, onBack }: { group: Group; bots: Bot[]; onOut: () => void; onBack?: () => void }) {
  const [events, setEvents] = useState<RoomEvent[] | null>(null);
  const [status, setStatus] = useState<RoomStatus>({ working: false, blocked: false, active: [], actions: [] });
  const [pending, setPending] = useState<GroupPending[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const member = (id: string) => group.members.find((m) => m.id === id);
  const botFor = (id: string) => {
    const m = member(id);
    return bots.find((b) => b.name === m?.profile) ?? { name: m?.profile || id, title: m?.name || id, shape: null, color: null };
  };

  const poll = useCallback(async () => {
    try {
      const r = await api.groupLog(group.id, seq.current);
      seq.current = r.seq;
      setEvents((old) => {
        const have = new Set((old ?? []).map((e) => e.seq));
        return [...(old ?? []), ...r.events.filter((e) => !have.has(e.seq))];
      });
      setStatus(r.status); setErr('');
      // A sent message is in the log by the time the next poll after the send returns.
      setPending((p) => p.filter((x) => x.state !== 'sent'));
      return r.status.working || r.status.active.length > 0;
    } catch (e: any) {
      if (e instanceof SignedOut) onOut(); else setErr(e.message);
      return false;
    }
  }, [group.id, onOut]);

  // No push for rooms in Hermes 0.23.1, so poll while the room is open: quickly while bots work, slowly otherwise.
  useEffect(() => {
    let stop = false, timer: number | undefined;
    const loop = async () => {
      const hot = document.visibilityState === 'visible' ? await poll() : false;
      if (!stop) timer = window.setTimeout(loop, hot ? 1500 : 6000);
    };
    loop();
    return () => { stop = true; clearTimeout(timer); };
  }, [poll]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  const send = async (text: string, clientId: string = crypto.randomUUID()) => {
    stick.current = true;
    setPending((p) => [...p.filter((x) => x.clientId !== clientId), { clientId, at: Date.now(), text, state: 'sending' }]);
    try {
      await api.groupSend(group.id, text, clientId);
      setPending((p) => p.map((x) => (x.clientId === clientId ? { ...x, state: 'sent' } : x)));
      poll();
    }
    catch (e: any) {
      if (e instanceof SignedOut) return onOut();
      setPending((p) => p.map((x) => (x.clientId === clientId ? { ...x, state: 'failed', error: e.message } : x)));
    }
  };
  const op = async (o: 'stop' | 'continue' | 'approve' | 'retry', body: Record<string, unknown> = {}) => {
    setBusy(true);
    try { await api.groupOp(group.id, o, body); await poll(); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };

  const shown = (events ?? []).filter((e) => e.kind !== 'activity');
  const lastAct = [...(events ?? [])].reverse().find((e) => e.kind === 'activity' || e.kind === 'member');
  const paused = lastAct?.kind === 'activity' && lastAct.status === 'bounded' ? lastAct : null;
  const running = status.working || status.active.length > 0;
  let prevSpeaker = '';
  const failedG = failedAnchors(pending.filter((p) => p.state === 'failed'), shown.map((e) => ({ id: String(e.seq), ts: e.ts })));
  const groupPendingBubble = (p: GroupPending) => (
    <div key={p.clientId} className={`msg user ${p.state}`}>
      <div className="bubble">{p.text}</div>
      {p.state === 'sending' && <div className="meta">Sending…</div>}
      {p.state === 'failed' && <div className="meta err">Not sent: {p.error}. <button className="link" onClick={() => send(p.text, p.clientId)}>Retry</button></div>}
    </div>
  );
  const eventView = (e: RoomEvent, i: number) => {
            const prev = shown[i - 1];
            const day = !prev || dayLabel(new Date(prev.ts)) !== dayLabel(new Date(e.ts))
              ? <div key={`d${e.seq}`} className="day">{dayLabel(new Date(e.ts))} {new Date(e.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</div> : null;
            if (e.kind === 'notice') { prevSpeaker = ''; return [day, <div key={e.seq} className="notice">{e.member ? `${botFor(e.member).title} ${e.text}` : e.text}</div>]; }
            if (e.kind === 'user') { prevSpeaker = 'you'; return [day, <div key={e.seq} className="msg user"><div className="bubble-wrap"><div className="bubble">{e.text}</div></div></div>]; }
            if (e.kind !== 'member') return day;
            const b = botFor(e.member), head = prevSpeaker !== e.member || !!day;
            prevSpeaker = e.member;
            return [day, (
              <div key={e.seq} className="msg assistant group-msg">
                {head && <div className="speaker"><Avatar bot={b} size={16} /> {b.title}</div>}
                <div className="bubble-wrap"><div className="bubble"><Reply text={e.text} bot={b.name} ts={e.ts} /></div></div>
              </div>
            )];
  };
  return (
    <main className="chat">
      <header className="chat-head">
        {onBack && <BackButton onClick={onBack} />}
        <span className="pill static">
          <span className="group-faces">{group.members.slice(0, 3).map((m) => <Avatar key={m.id} bot={botFor(m.id)} size={18} />)}</span> {group.name}
        </span>
      </header>
      <div className="scroll" ref={scroller} onScroll={(e) => {
        const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}>
        <div className="column">
          {events === null && !err && <p className="faint center">Loading…</p>}
          {events !== null && shown.length <= 1 && pending.length === 0 && (
            <p className="faint empty-hint">{group.members.map((m) => m.name).join(', ')} are here. Say something to everyone, or start with @{group.members[0]?.handle} to ask one bot.</p>
          )}
          {failedG.get('')?.map(groupPendingBubble)}
          {shown.map((e, i) => [eventView(e, i), ...(failedG.get(String(e.seq))?.map(groupPendingBubble) ?? [])])}
          {pending.filter((p) => p.state !== 'failed').map(groupPendingBubble)}
          {status.actions.map((a) => a.kind === 'approval' && a.requestId && a.generation !== null ? (
            <div key={a.taskId} className="card">
              <p className="card-q"><strong>{botFor(a.member).title}:</strong> {a.text}</p>
              {a.detail && <pre className="card-detail">{a.detail}</pre>}
              {(['once', 'deny'] as const).map((c, i) => (
                <button key={c} className="choice" disabled={busy}
                  onClick={() => op('approve', { member: a.member, taskId: a.taskId, generation: a.generation, requestId: a.requestId, choice: c })}>
                  <span className="letter">{LETTERS[i]}</span>{CHOICE_WORDS[c]}
                </button>
              ))}
            </div>
          ) : (
            <div key={a.taskId} className="card">
              <p className="card-q">{botFor(a.member).title}&apos;s turn stalled and may or may not have finished.</p>
              <button className="choice" disabled={busy || a.generation === null} onClick={() => op('retry', { member: a.member, taskId: a.taskId, generation: a.generation })}>
                <span className="letter">A</span>Try again
              </button>
            </div>
          ))}
          {paused && !running && (
            <div className="card">
              <p className="card-q">The bots paused after their round limit.</p>
              <button className="choice" disabled={busy} onClick={() => op('continue', { discussion: paused.discussion })}><span className="letter">A</span>Let them keep going</button>
            </div>
          )}
          {status.error && <div className="notice">{status.error}</div>}
          {status.active.map((a) => (
            <div key={a.member} className="step"><Avatar bot={botFor(a.member)} size={22} working />
              <span className="shimmer">{botFor(a.member).title}: {a.status === 'queued' ? 'waiting its turn' : a.step ?? 'Thinking'}</span></div>
          ))}
        </div>
      </div>
      {err && <div className="banner">{err} <button onClick={() => { setErr(''); poll(); }}>Retry</button></div>}
      <Composer quote={null} onSend={(t) => send(t)} running={running} onStop={() => op('stop')} stopping={busy}
        placeholder={`Message ${group.name} · @name for one bot`} onErr={setErr} />
    </main>
  );
}

function withDays(msgs: ChatMessage[]) {
  const out: { key: string; day?: string; msg?: ChatMessage }[] = [];
  let last = '';
  for (const m of msgs) {
    if (m.ts) {
      const d = new Date(m.ts);
      const label = dayLabel(d);
      if (label !== last) { out.push({ key: m.id, day: `${label} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` }); last = label; }
    }
    out.push({ key: m.id, msg: m });
  }
  return out;
}
function dayLabel(d: Date) {
  const today = new Date(); const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

const EMOJI = ['👍', '❤️', '😂', '🎉', '🤔', '👎'];

function Bubble({ bot, m, onReact, onReply }: { bot: string; m: ChatMessage; onReact?: (rowId: number, emoji: string | null) => void; onReply?: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [picker, setPicker] = useState(false);
  const [copied, setCopied] = useState(false);
  if (m.role === 'steps') return <StepsRow steps={m.steps ?? []} />;
  if (m.role === 'notice') return m.detail
    ? <details className="notice notice-more"><summary>{m.text}</summary><div className="notice-detail">{m.detail}</div></details>
    : <div className="notice">{m.text}</div>;
  const mine = m.reactions.find((r) => r.author === 'user')?.emoji ?? null;
  const tools = m.rowId !== null && !!onReact;
  const copy = async () => {
    try { await navigator.clipboard.writeText(m.text); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* no clipboard */ }
  };
  return (
    <div className={`msg ${m.role}${open ? ' open' : ''}`} onMouseLeave={() => { setPicker(false); setOpen(false); }}>
      {m.from && <div className="from-bot">From {m.from}</div>}
      <div className="bubble-wrap">
        <div className="bubble" onClick={() => tools && setOpen((o) => !o)}>
          {m.role === 'assistant'
            ? <Reply text={m.text} bot={bot} ts={m.ts} />
            : <>{m.images && m.images.length > 0 && <div className="sent-images">{m.images.map((p) => (
                <a key={p} className="chat-img" href={mediaUrl(bot, p)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
                  <img src={mediaUrl(bot, p)} alt="" loading="lazy" /></a>))}</div>}
              {m.text}</>}
        </div>
        {tools && (
          <div className="msg-tools" role="toolbar" aria-label="Message actions">
            {picker
              ? EMOJI.map((e) => (
                <button key={e} className={`tool emoji${mine === e ? ' on' : ''}`} aria-label={`React ${e}`}
                  onClick={() => { onReact!(m.rowId!, mine === e ? null : e); setPicker(false); setOpen(false); }}>{e}</button>
              ))
              : <>
                <button className="tool" aria-label="React" title="React" onClick={() => setPicker(true)}>☺</button>
                <button className="tool" aria-label="Reply" title="Reply" onClick={() => { onReply?.(m.text); setOpen(false); }}>↩</button>
                <button className="tool" aria-label="Copy" title={copied ? 'Copied' : 'Copy'} onClick={copy}>{copied ? '✓' : '⧉'}</button>
              </>}
          </div>
        )}
      </div>
      {m.reactions.length > 0 && (
        <div className="reactions">
          {m.reactions.map((r) => (
            <button key={r.author + r.emoji} className={`reaction${r.author === 'user' ? ' mine' : ''}`}
              title={r.author === 'user' ? 'You (tap to remove)' : 'Bot'} disabled={r.author !== 'user' || !tools}
              onClick={() => onReact?.(m.rowId!, null)}>{r.emoji}</button>
          ))}
        </div>
      )}
    </div>
  );
}

const CONN_STATE: Record<string, string> = {
  pending: 'Waiting for you', initiated: 'Waiting for you to sign in', connected: 'Connected', skipped: 'Not now',
  failed: 'Didn\u2019t connect', expired: 'Link expired', not_connected: 'Not connected',
};
const appName = appWord;

/** A `manage_connections` card. Connect is the vendor's own sign-in link; Hermes notices the account land by itself. */
function ConnectionCard({ c, bot, onErr }: { c: Connection; bot: string; onErr: (s: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (c.settled) return; const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t); }, [c.settled]);
  const open = !c.settled && (!c.deadlineAt || now < c.deadlineAt);
  const act = async (verb: 'skip' | 'continue' | 'retry', target?: string) => {
    setBusy(true);
    try { await api.connection(bot, c.opId, verb, target); } catch (e: any) { onErr(e.message); }
    setBusy(false);
  };
  const live = (s: string) => s === 'pending' || s === 'initiated';
  return (
    <div className="card conn-card">
      <p className="card-q">{c.targets.length > 1 ? 'Connect these apps?' : `Connect ${appName(c.targets[0].name)}?`}</p>
      {c.targets.map((t) => (
        <div key={t.name + (t.alias ?? '')} className="conn-row">
          <div className="conn-head">
            <span className="conn-name">{appName(t.name)}{t.alias && <span className="faint"> · {t.alias}</span>}</span>
            <span className={`conn-state ${t.state}`}>{CONN_STATE[t.state] ?? t.state}</span>
          </div>
          {t.instructions && <p className="faint conn-note">{t.instructions}</p>}
          {t.detail && !live(t.state) && t.state !== 'connected' && <p className="faint conn-note">{t.detail}</p>}
          {open && t.kind !== 'connector' && live(t.state) && <p className="faint conn-note">Open Hermes Desktop to finish this one.</p>}
          {open && t.kind === 'connector' && live(t.state) && (
            <div className="conn-actions">
              {t.connectUrl
                ? <a className="conn-go" href={t.connectUrl} target="_blank" rel="noopener noreferrer">Connect</a>
                : <span className="faint">Getting a sign-in link…</span>}
              <button className="choice conn-skip" disabled={busy} onClick={() => act('skip', t.name)}>Not now</button>
            </div>
          )}
          {open && t.kind === 'connector' && (t.state === 'expired' || t.state === 'failed') && (
            <div className="conn-actions"><button className="choice" disabled={busy} onClick={() => act('retry', t.name)}>Try again</button></div>
          )}
        </div>
      ))}
      {open && c.deadlineAt > 0 && <p className="faint conn-note">Open until {new Date(c.deadlineAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Sending a message ends it.</p>}
    </div>
  );
}

/** "Main chat ▾": switch between a bot's Bot Chat and its topic threads, or start one. */
function ThreadPicker({ bot, current, onPick }: { bot: Bot; current: Thread | null; onPick: (t: Thread | null) => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Thread[] | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) api.threads(bot.name).then(setList, (e) => setErr(e.message)); }, [open, bot.name]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); setNaming(false); } };
    document.addEventListener('pointerdown', away); return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const make = async () => {
    setErr('');
    try { const t = await api.createThread(bot.name, name); setOpen(false); setNaming(false); setName(''); onPick(t); }
    catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="thread-pick" ref={box}>
      <button className="pill thread-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{current ? `# ${current.name}` : 'Main chat'} <span aria-hidden>▾</span></button>
      {open && (
        <div className="settings-menu thread-menu" role="menu">
          <button role="menuitem" className={`thread-item${current ? '' : ' on'}`} onClick={() => { setOpen(false); onPick(null); }}>Main chat</button>
          {list === null && !err && <p className="faint thread-note">Loading…</p>}
          {list?.map((t) => (
            <button key={t.id} role="menuitem" className={`thread-item${current?.id === t.id ? ' on' : ''}`} onClick={() => { setOpen(false); onPick(t); }}># {t.name}</button>
          ))}
          {naming ? (
            <form className="thread-new" onSubmit={(e) => { e.preventDefault(); make(); }}>
              <input autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Finances" aria-label="Thread name" />
              <button className="ws-primary" disabled={!name.trim()}>Start</button>
            </form>
          ) : <button role="menuitem" className="thread-item add" onClick={() => setNaming(true)}>+ New thread</button>}
          {err && <p className="err thread-note">{err}</p>}
          <p className="faint thread-note">Threads share {bot.title}&apos;s memory. Other bots and routines always use the main chat.</p>
        </div>
      )}
    </div>
  );
}

/** One topic thread: same bot, its own conversation. Polled (no live stream); no commands or attachments. */
function ThreadChat({ bot, thread, onBack, onPanel, picker, onLost }: { bot: Bot; thread: Thread; onBack?: () => void; onPanel: () => void; picker: React.ReactNode; onLost: () => void }) {
  const [data, setData] = useState<{ running: boolean; messages: ChatMessage[]; prompts: Prompt[] } | null>(null);
  const [err, setErr] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const lost = useRef(onLost); lost.current = onLost;
  const load = useCallback(() => api.thread(bot.name, thread.id).then((d) => { setData(d); setErr(''); return d; }, (e) => {
    // Gone (hidden elsewhere, or Hermes compressed it into a new id): back to the main chat.
    if (/no such thread/.test(e.message)) lost.current(); else setErr(e.message);
    return null;
  }), [bot.name, thread.id]);
  useEffect(() => { load(); }, [load]);
  const busy = !!data?.running || sending !== null;
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, busy ? 1500 : 6000); return () => clearInterval(t); }, [busy, load]);
  const count = data?.messages.length ?? 0;
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [count, sending]);
  const yes = useSayYes(data?.prompts ?? [], (id, r) => api.threadAnswer(bot.name, thread.id, id, r));
  const [hint, setHint] = useState(false);
  // Once the turn the chat answer let through ends, drop its "Approved/Rejected via chat" copy.
  const wasRunning = useRef(false);
  const clearYes = yes.clear;
  useEffect(() => {
    if (data?.running) wasRunning.current = true;
    else if (wasRunning.current) { wasRunning.current = false; clearYes(); }
  }, [data?.running, clearYes]);
  const send = async (text: string) => {
    if (!text.trim()) return;
    setHint(false); setErr('');
    let r: 'done' | 'send' | 'many';
    try { r = await yes.intercept(text, 0); } catch (e: any) { setErr(e.message); load(); return; }
    if (r === 'done') { load(); return; }
    yes.clear(); setHint(r === 'many');
    setSending(text);
    try { await api.threadSend(bot.name, thread.id, text, crypto.randomUUID()); await load(); }
    catch (e: any) { setErr(e.message); }
    setSending(null);
  };
  return (
    <main className="chat">
      <header className="chat-head">
        {onBack && <BackButton onClick={onBack} />}
        <button className="pill" onClick={onPanel}><Avatar bot={bot} size={22} /> {bot.title}</button>
        {picker}
        {confirmArchive
          ? <span className="thread-archive">Hide this thread? <button className="link" onClick={async () => {
              try { await api.archiveThread(bot.name, thread.id); onLost(); } catch (e: any) { setErr(e.message); setConfirmArchive(false); }
            }}>Hide</button> <button className="link" onClick={() => setConfirmArchive(false)}>Keep</button></span>
          : <button className="link thread-archive" onClick={() => setConfirmArchive(true)}>Hide thread</button>}
      </header>
      <div className="scroll" ref={scroller}>
        <div className="column">
          {data === null && !err && <p className="faint center">Loading…</p>}
          {data?.messages.length === 0 && !sending && <p className="faint empty-hint">A fresh thread with {bot.title} about “{thread.name}”. Same memory as the main chat.</p>}
          {data && withDays(data.messages).map((m) => m.day
            ? <div key={`d${m.key}`} className="day">{m.day}</div>
            : <Bubble key={m.msg!.id} bot={bot.name} m={m.msg!} />)}
          {sending && <div className="msg user"><div className="bubble-wrap"><div className="bubble">{sending}</div></div><div className="meta">Sending…</div></div>}
          {yes.card}
          {hint && <p className="faint conn-note">{MANY_HINT.title}: tap the card you want to answer.</p>}
          {data?.prompts.map((p) => <PromptCard key={p.id} p={p} bot={bot.name} onDone={load} onErr={setErr}
            answer={(id, r) => api.threadAnswer(bot.name, thread.id, id, r)} />)}
          {data?.running && <div className="step"><Avatar bot={bot} size={22} working /><span className="shimmer">Thinking</span></div>}
          {err && <div className="banner">{err}</div>}
        </div>
      </div>
      <Composer quote={null} onSend={(t) => send(t)} running={!!data?.running} stopping={stopping} onErr={setErr}
        onStop={async () => { setStopping(true); try { await api.threadStop(bot.name, thread.id); await load(); } catch (e: any) { setErr(e.message); } setStopping(false); }}
        placeholder={`Message ${bot.title} in # ${thread.name}`} />
    </main>
  );
}

const ACCOUNT_STATE: Record<string, string> = { active: 'Connected', pending: 'Waiting for sign-in', failed: 'Failed', expired: 'Expired', revoked: 'Revoked', inactive: 'Off' };

/**
 * Connected apps (scan #2): every hosted app account in Hermes, with Reconnect for broken ones, and a
 * searchable list to connect a new app any time. Connect opens the app's own sign-in; Hermes notices it land.
 */
function ConnectionsSheet({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<{ catalog: CatalogApp[]; accounts: AppAccount[] } | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [watching, setWatching] = useState(0); // until when to re-read after a Connect
  useEscape(onClose);
  const load = useCallback(() => api.connections().then((d) => { setData(d); setErr(''); }, (e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!watching) return;
    const t = setInterval(() => { if (Date.now() > watching) setWatching(0); else load(); }, 4000);
    return () => clearInterval(t);
  }, [watching, load]);
  const connect = async (slug: string, name: string, connectionId?: string) => {
    // Open the tab now, inside the tap, so the browser doesn't block it; point it at the sign-in once we have it.
    const tab = window.open('about:blank', '_blank');
    setBusy(slug + (connectionId ?? '')); setNote(''); setErr('');
    try {
      const r = await api.connectApp(slug, connectionId);
      if (r.url && tab) { tab.opener = null; tab.location.href = r.url; setNote(`Finish signing in to ${name} in the new tab. This list updates when it's done.`); }
      else { tab?.close(); setNote(r.url ? `Open this to sign in: ${r.url}` : r.detail || `${name}: ${r.state ?? 'started'}. Check back in a moment.`); }
      setWatching(Date.now() + 5 * 60_000);
    } catch (e: any) { tab?.close(); setErr(e.message); }
    setBusy(null);
  };
  const names = new Map(data?.catalog.map((c) => [c.slug, c]) ?? []);
  const needle = q.trim().toLowerCase();
  const list = (data?.catalog ?? []).filter((c) => !needle || `${c.name} ${c.category} ${c.description}`.toLowerCase().includes(needle));
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal apps-sheet" role="dialog" aria-modal="true" aria-labelledby="apps-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="apps-title">Connected apps</h2>
        <p className="faint">Apps connected through Hermes, for your bots to use.</p>
        {err && <p className="err">{err}</p>}
        {note && <p className="apps-note">{note}</p>}
        {!data && !err && <p className="faint">Loading…</p>}
        {data && (
          <>
            <section className="apps-section">
              <h3>Connected</h3>
              {data.accounts.length === 0 && <p className="faint">Nothing connected yet.</p>}
              {data.accounts.map((a) => {
                const app = names.get(a.connector);
                const broken = ['failed', 'expired', 'revoked'].includes(a.status);
                return (
                  <div key={a.id} className="apps-row">
                    <AppLogo app={app} slug={a.connector} />
                    <span className="apps-main">
                      <span className="apps-name">{app?.name ?? appWord(a.connector)}{(a.alias || a.label) && <span className="faint"> · {a.alias || a.label}</span>}</span>
                      <span className={`apps-state ${a.status}`}>{ACCOUNT_STATE[a.status] ?? a.status}{a.reason && broken ? `: ${a.reason}` : ''}</span>
                    </span>
                    {broken && <button className="choice apps-btn" disabled={!!busy} onClick={() => connect(a.connector, app?.name ?? a.connector, a.id)}>Reconnect</button>}
                  </div>
                );
              })}
            </section>
            <section className="apps-section">
              <h3>Add an app</h3>
              <input className="apps-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${data.catalog.length} apps`} aria-label="Search apps" />
              <div className="apps-list">
                {list.map((c) => (
                  <div key={c.slug} className="apps-row">
                    <AppLogo app={c} slug={c.slug} />
                    <span className="apps-main"><span className="apps-name">{c.name}</span><span className="apps-desc">{c.description}</span></span>
                    <button className="choice apps-btn" disabled={!!busy} onClick={() => connect(c.slug, c.name)}>{busy === c.slug ? '…' : 'Connect'}</button>
                  </div>
                ))}
                {list.length === 0 && <p className="faint">No app matches “{q}”.</p>}
              </div>
            </section>
          </>
        )}
        <div className="modal-actions"><button type="button" className="ghost" onClick={onClose}>Done</button></div>
      </div>
    </div>
  );
}

function AppLogo({ app, slug }: { app?: CatalogApp; slug: string }) {
  const [bad, setBad] = useState(false);
  return app?.logo && !bad
    ? <img className="apps-logo" src={app.logo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} />
    : <span className="apps-logo letter" aria-hidden>{(app?.name ?? slug).slice(0, 1).toUpperCase()}</span>;
}

/** Plan limits from Hermes's /usage (account-wide): one bar per limit. */
function UsageRow({ usage }: { usage: Usage | null | 'failed' }) {
  if (usage === 'failed') return <div className="settings-row usage-row"><span>Usage<small>Couldn’t read usage right now.</small></span></div>;
  if (!usage) return <div className="settings-row usage-row"><span>Usage<small>Checking…</small></span></div>;
  if (!usage.limits.length && !usage.other.length) return null;
  return (
    <div className="settings-row usage-row">
      <span className="usage-main">Usage{usage.provider && <small>{usage.provider}</small>}
        {usage.limits.map((l) => (
          <span key={l.name} className="usage-limit">
            <span className="usage-line"><span>{l.name}</span><span>{l.usedPct}% used</span></span>
            <span className="usage-bar" role="progressbar" aria-label={`${l.name} limit used`} aria-valuenow={l.usedPct} aria-valuemin={0} aria-valuemax={100}>
              <span className={l.usedPct >= 85 ? 'high' : ''} style={{ width: `${l.usedPct}%` }} /></span>
            {l.resets && <small>Resets {l.resets}</small>}
          </span>
        ))}
        {usage.other.map((o) => <small key={o}>{o}</small>)}
      </span>
    </div>
  );
}

/** A clock that redraws every *ms*. */
function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

/** Every approval, question and connect card waiting on you; a row opens that bot's chat, where the card is. */
function NeedsList({ waiting, bots, onOpen }: { waiting: Waiting[]; bots: Bot[]; onOpen: (key: string) => void }) {
  const now = useNow(waiting.reduce((t, w) => Math.min(t, tickFor(w.deadlineAt, Date.now())), 15_000));
  return (
    <ul className="needs-list">
      {waiting.map((w) => {
        const bot = bots.find((b) => b.name === w.bot);
        const left = timeLeft(w.deadlineAt, now);
        return (
          <li key={w.bot + w.id}>
            <button className="needs-row" onClick={() => onOpen(w.group ? `g:${w.group.id}` : w.bot)}>
              {bot && <Avatar bot={bot} size={28} />}
              <span className="needs-main">
                <span className="needs-who">{bot?.title ?? w.bot}{w.group && <span className="needs-left"> in {w.group.name}</span>}{left && <span className={`needs-left${w.deadlineAt! - now < 60_000 ? ' soon' : ''}`}> · {left}</span>}</span>
                <span className="needs-what">{needLine(w.kind, w.text)}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NeedsButton({ waiting, bots, onOpen }: { waiting: Waiting[]; bots: Bot[]; onOpen: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away); return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  useEffect(() => { if (!waiting.length) setOpen(false); }, [waiting.length]);
  if (!waiting.length) return null;
  return (
    <div className="rail-item needs-item" ref={box}>
      <button className="rail-icon needs-icon" title="Needs you" aria-label={`Needs you: ${waiting.length}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {waiting.length}
      </button>
      {open && (
        <div className="settings-menu needs-menu" role="dialog" aria-label="Needs you">
          <p className="needs-title">Needs you</p>
          <NeedsList waiting={waiting} bots={bots} onOpen={(k) => { setOpen(false); onOpen(k); }} />
        </div>
      )}
    </div>
  );
}

const LETTERS = 'ABCDEFGHIJ';
const CHOICE_WORDS: Record<string, string> = { once: 'Approve once', session: 'Approve for this chat', always: 'Always approve', deny: 'Reject' };

/**
 * "yes" / "no" typed in the composer answers the one open approval card (approve once / reject) instead of reaching the bot.
 * Only on an explicit submit; 0 or 2+ open cards, or any longer text, go to the bot as usual (see say-yes.ts).
 * The card itself goes away when Hermes settles it, so `answered` keeps an "Approved/Rejected via chat" copy on screen.
 */
function useSayYes(prompts: Prompt[], answer: (id: string, reply: string) => Promise<unknown>) {
  const [answered, setAnswered] = useState<{ p: Prompt; choice: 'once' | 'deny' } | null>(null);
  const inFlight = useRef(false);
  /** 'done' = handled here; 'send' / 'many' = send it as a message (many: also say which card to tap). */
  const intercept = async (text: string, attachments: number): Promise<'done' | 'send' | 'many'> => {
    const r = sayYes(text, attachments, prompts, Date.now());
    if (r.do === 'send') return r.many ? 'many' : 'send';
    if (inFlight.current) return 'done'; // a double Enter while the first answer is on its way
    inFlight.current = true;
    try {
      await answer(r.id, r.choice);
      const p = prompts.find((x) => x.id === r.id);
      setAnswered(p ? { p, choice: r.choice } : null);
    } finally { inFlight.current = false; }
    return 'done';
  };
  const card = answered && (
    <div className="card">
      <p className="card-q">{answered.p.text}</p>
      {answered.choice === 'deny'
        ? <p className="card-done no">✗ Rejected via chat</p>
        : <p className="card-done">✓ Approved via chat</p>}
    </div>
  );
  const clear = useCallback(() => setAnswered(null), []);
  return { intercept, card, clear };
}
const MANY_HINT = { title: 'Multiple approvals pending', text: 'Tap the card you want to answer. Your reply went to the bot as a message.' };

function PromptCard({ p, bot, onDone, onErr, answer }: { p: Prompt; bot: string; onDone: () => void; onErr: (s: string) => void; answer?: (id: string, reply: string) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const now = useNow(tickFor(p.deadlineAt, Date.now()));
  const left = timeLeft(p.deadlineAt, now);
  const reply = async (r: string) => {
    setBusy(true);
    try { await (answer ? answer(p.id, r) : api.answer(bot, p.id, r)); onDone(); } catch (e: any) { onErr(e.message); }
    setBusy(false);
  };
  return (
    <div className="card">
      <p className="card-q">{p.text}</p>
      {p.detail && <pre className="card-detail">{p.detail}</pre>}
      {p.choices.map((c, i) => (
        <button key={c} className="choice" disabled={busy} onClick={() => reply(c)}>
          <span className="letter">{LETTERS[i]}</span>{p.kind === 'approval' ? CHOICE_WORDS[c] ?? c : c}
        </button>
      ))}
      {p.kind === 'clarify' && (
        <form className="card-answer" onSubmit={(e) => { e.preventDefault(); if (text.trim()) reply(text.trim()); }}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Or type an answer" disabled={busy} />
          <button disabled={busy || !text.trim()}>Send</button>
        </form>
      )}
      {left && <p className={`faint conn-note${left === 'Expired' || p.deadlineAt! - now < 60_000 ? ' soon' : ''}`}>
        {p.kind === 'approval' ? (left === 'Expired' ? 'Expired: the bot took that as a no.' : `${left}. No answer counts as no.`)
          : (left === 'Expired' ? 'This question expired.' : `${left}.`)}</p>}
    </div>
  );
}

type Upload = { id: string; name: string; kind: 'image' | 'file'; state: 'uploading' | 'ready' | 'failed'; file?: File; preview?: string; att?: Attached; error?: string };
const MAX_UPLOAD = 25 * 1024 * 1024;

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function Composer({ bot, quote, onSend, running, onStop, stopping, placeholder, onErr, commands = [], onCommand, restore }:
  { bot?: string; quote: { text: string; n: number } | null; onSend: (t: string, files: string[], images: File[]) => void; running: boolean;
    onStop: () => void; stopping: boolean; placeholder: string; onErr: (s: string) => void;
    commands?: Cmd[]; onCommand?: (c: Cmd, arg: string) => void; restore?: { text: string; n: number } | null }) {
  // The textarea owns its text (uncontrolled). As a controlled input, React sometimes wrote an older copy back
  // while you typed fast on a busy page and a letter vanished (measured 2026-11-25: 62 keys in, the "d" wiped
  // by the next update). `text` mirrors it for the menu, Send button and resizing; setText writes both.
  const [text, setShown] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  const setText = (v: string | ((t: string) => string)) => {
    const el = ta.current;
    const next = typeof v === 'function' ? v(el?.value ?? '') : v;
    if (el && el.value !== next) el.value = next;
    setShown(next);
  };
  const [active, setActive] = useState(0);
  const menu = onCommand ? menuFor(text, commands) : [];
  useEffect(() => { setActive(0); }, [text]);
  useEffect(() => { if (restore) { setText(restore.text); ta.current?.focus(); } }, [restore]);
  const pick = (c: Cmd) => {
    if (c.args) { setText(`/${c.name} `); ta.current?.focus(); return; }
    onCommand?.(c, ''); setText('');
  };
  const [uploads, setUploads] = useState<Upload[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = ta.current; if (!el) return;
    el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    // A scrollbar only once the text outgrows the cap; otherwise its track showed as a line beside Send on phones.
    el.style.overflowY = el.scrollHeight > 200 ? 'auto' : 'hidden';
  }, [text]);
  useEffect(() => {
    if (!quote) return;
    const q = quote.text.trim().split('\n').slice(0, 4).map((l) => `> ${l}`).join('\n');
    setText((t) => `${q}\n\n${t}`);
    ta.current?.focus();
  }, [quote]);

  const add = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) {
      const id = crypto.randomUUID();
      if (f.size > MAX_UPLOAD) { onErr(`${f.name} is over 25 MB.`); continue; }
      if (!bot) { onErr('Attach files in a bot’s own chat.'); return; }
      if (f.type.startsWith('image/')) {
        setUploads((u) => [...u, { id, name: f.name || 'image.png', kind: 'image', state: 'ready', file: f, preview: URL.createObjectURL(f) }]);
        continue;
      }
      setUploads((u) => [...u, { id, name: f.name, kind: 'file', state: 'uploading' }]);
      try {
        if (!bot) throw new Error('files go to one bot at a time');
        const att = await api.attach(bot, f.name, f.type || 'application/octet-stream', await readBase64(f));
        setUploads((u) => u.map((x) => (x.id === id ? { ...x, state: 'ready', att } : x)));
      } catch (e: any) {
        setUploads((u) => u.map((x) => (x.id === id ? { ...x, state: 'failed', error: e.message } : x)));
      }
    }
  };
  const remove = (u: Upload) => {
    if (u.preview) URL.revokeObjectURL(u.preview);
    setUploads((list) => list.filter((x) => x.id !== u.id));
  };
  const ready = uploads.filter((u) => u.state === 'ready');
  const busy = uploads.some((u) => u.state === 'uploading');
  const canSend = !busy && (!!text.trim() || ready.length > 0);
  const submit = () => {
    const hit = onCommand ? matchCommand(text, commands) : null;
    if (hit?.cmd.needsArg && !hit.arg) { setText(`/${hit.cmd.name} `); return; }
    if (hit) { onCommand!(hit.cmd, hit.arg); setText(''); return; }
    if (!canSend) return;
    const refs = ready.filter((u) => u.kind === 'file').map((u) => u.att!.ref).filter(Boolean);
    const images = ready.filter((u) => u.kind === 'image').map((u) => u.file!);
    const body = [text.trim(), ...refs].filter(Boolean).join('\n\n') || (images.length === 1 ? 'Sent an image.' : 'Sent some images.');
    onSend(body, ready.map((u) => u.name), images);
    ready.forEach((u) => u.preview && URL.revokeObjectURL(u.preview));
    setText(''); setUploads([]);
  };
  const touch = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }}>
      <CommandMenu items={menu} active={Math.min(active, menu.length - 1)} onPick={pick} />
      {uploads.length > 0 && (
        <div className="uploads">
          {uploads.map((u) => (
            <span key={u.id} className={`chip ${u.state}`} title={u.error}>
              {u.state === 'uploading' && <span className="spin" aria-hidden />}
              {u.preview && <img className="chip-thumb" src={u.preview} alt="" />}{u.name}{u.state === 'failed' && ' · failed'}
              <button type="button" aria-label={`Remove ${u.name}`} onClick={() => remove(u)}>✕</button>
            </span>
          ))}
        </div>
      )}
      <div className="composer-row">
        {bot && <button type="button" className="round plus" aria-label="Attach files" onClick={() => picker.current?.click()}>+</button>}
        <input ref={picker} type="file" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
        <textarea ref={ta} rows={1} defaultValue="" placeholder={placeholder} enterKeyHint={touch ? 'enter' : 'send'}
          onChange={(e) => setShown(e.target.value)}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); add(e.clipboardData.files); } }}
          onKeyDown={(e) => {
            if (menu.length) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : menu.length - 1)) % menu.length); return; }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !matchCommand(text, commands))) {
                e.preventDefault(); pick(menu[Math.min(active, menu.length - 1)]); return;
              }
              if (e.key === 'Escape') { e.preventDefault(); setText(''); return; }
            }
            if (e.key === 'Enter' && !e.shiftKey && !touch && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }} />
        {running && !canSend
          ? <button type="button" className="round stop" aria-label="Stop" onClick={onStop} disabled={stopping}>■</button>
          : <button className="round send" aria-label="Send" disabled={!canSend}>↑</button>}
      </div>
    </form>
  );
}
