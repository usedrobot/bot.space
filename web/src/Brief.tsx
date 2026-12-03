// Briefs: the card a ```brief block shows as in chat, and the reading page it opens
// (quiet top bar with Download PDF /
// Copy link / theme, reading column, title + one-line summary, "On this page" from ## headings).
import { Children, isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, SignedOut, type SavedBrief } from './api';
import { firstImage, headings, mediaLinks, slug, splitBriefs, type Brief } from './brief-format';
import { BotFace } from './BotFace';
import { currentTheme, toggleTheme } from './theme';

const text = (n: ReactNode): string =>
  Children.toArray(n).map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : isValidElement(c) ? text((c.props as any).children) : '')).join('');

/** Markdown as bot.space renders it: GFM, links open in a new tab, optional ## anchors for a brief page. */
export function Md({ children, anchors }: { children: string; anchors?: boolean }) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={{
      a: ({ node, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} />,
      // A photo a bot sent (MEDIA line): shown inline, tap opens it full size.
      img: ({ node, src, alt }) => <a className="chat-img" href={src} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
        <img src={src} alt={alt ?? ''} loading="lazy" /></a>,
      ...(anchors ? { h2: ({ node, children: c, ...p }) => <h2 {...p} id={slug(text(c))}>{c}</h2> } : {}),
    }}>{children}</Markdown>
  );
}

/** A bot reply: Markdown, with any ```brief block shown as a card. */
export function Reply({ text: t, bot, ts }: { text: string; bot: string; ts?: number | null }) {
  const segs = useMemo(() => splitBriefs(mediaLinks(t, bot)), [t, bot]);
  return <>{segs.map((s, i) => (s.kind === 'md' ? <Md key={i}>{s.text}</Md> : <BriefCard key={i} bot={bot} brief={s.brief} ts={ts ?? null} />))}</>;
}

function BriefCard({ bot, brief, ts }: { bot: string; brief: Brief | null; ts: number | null }) {
  const [id, setId] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!brief) return;
    let live = true;
    api.saveBrief(bot, { ...brief, written: ts ? (ts < 1e12 ? ts * 1000 : ts) : undefined }).then((v) => live && setId(v), (e) => live && setErr(e.message));
    return () => { live = false; };
  }, [bot, brief?.title, brief?.summary, brief?.body]); // eslint-disable-line react-hooks/exhaustive-deps
  const inner = (
    <>
      {brief ? <BriefThumb brief={brief} /> : <span className="brief-card-icon" aria-hidden><span className="spin" /></span>}
      <span className="brief-card-text">
        <span className="brief-card-title">{brief ? brief.title : 'Writing a brief…'}</span>
        <span className="brief-card-sub">{err || (brief ? brief.summary.replace(/[`*_]/g, '') || 'Brief' : 'It opens as its own page when done')}</span>
      </span>
      {id && <span className="brief-card-go" aria-hidden>↗</span>}
    </>
  );
  return id
    ? <a className="brief-card" href={`/briefs/${id}`} onClick={(e) => e.stopPropagation()}>{inner}</a>
    : <div className="brief-card">{inner}</div>;
}

/** A small preview of the page: its first picture, or a miniature page with the title and section headings. */
function BriefThumb({ brief }: { brief: Brief }) {
  const img = useMemo(() => firstImage(brief.body), [brief.body]);
  const parts = useMemo(() => headings(brief.body).slice(0, 4), [brief.body]);
  const [broken, setBroken] = useState(false);
  if (img && !broken) return <span className="brief-thumb pic" aria-hidden><img src={img} alt="" loading="lazy" onError={() => setBroken(true)} /></span>;
  return (
    <span className="brief-thumb" aria-hidden>
      <span className="brief-thumb-title">{brief.title}</span>
      {parts.length ? parts.map((h) => <span key={h} className="brief-thumb-h">{h}</span>)
        : <><span className="brief-thumb-line" /><span className="brief-thumb-line" /><span className="brief-thumb-line short" /></>}
    </span>
  );
}

export function BriefPage({ id, onSignedOut }: { id: string; onSignedOut: () => void }) {
  const [b, setB] = useState<SavedBrief | null>(null);
  const [state, setState] = useState<'loading' | 'missing' | 'ok'>('loading');
  const [copied, setCopied] = useState(false);
  const [theme, setTheme] = useState(currentTheme());
  useEffect(() => {
    api.brief(id).then((r) => { setB(r); setState('ok'); }, (e) => (e instanceof SignedOut ? onSignedOut() : setState('missing')));
  }, [id, onSignedOut]);
  useEffect(() => { document.title = b ? `${b.title} · bot.space` : 'bot.space'; }, [b]);
  const toc = useMemo(() => (b ? headings(b.body) : []), [b]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(location.href); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* blocked */ }
  };
  return (
    <div className="brief-page">
      <header className="brief-bar">
        <a href="/" className="ws-logo brief-logo" aria-label="bot.space home">bot<span className="ws-logo__dot">.</span>space</a>
        <span className="brief-bar-title">{b?.title ?? 'Brief'}</span>
        {b && <>
          <button type="button" className="brief-btn" onClick={() => window.print()}><span aria-hidden>⤓</span><span className="wide">Download PDF</span></button>
          <button type="button" className="brief-btn" onClick={copy}><span aria-hidden>{copied ? '✓' : '⧉'}</span><span className="wide">{copied ? 'Copied' : 'Copy link'}</span></button>
        </>}
        <button type="button" className="brief-btn" aria-label={theme === 'dark' ? 'Light mode' : 'Dark mode'} onClick={() => setTheme(toggleTheme())}>
          {theme === 'dark' ? '☀' : '☾'}
        </button>
      </header>
      <main className="brief-main">
        {state === 'loading' && <p className="faint">Loading…</p>}
        {state === 'missing' && <p className="muted">This brief doesn&apos;t exist, or the link is incomplete.</p>}
        {b && (
          <article className="brief-article">
            <h1 className="brief-title">{b.title}</h1>
            {b.summary && <div className="brief-summary"><Md>{b.summary}</Md></div>}
            <p className="brief-meta"><BotFace name={b.bot} size={16} /> {b.botTitle} · {new Date(b.created).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}</p>
            {toc.length > 1 && (
              <nav className="brief-toc" aria-label="On this page">
                <span className="faint">On this page</span>
                {toc.map((t) => <a key={t} href={`#${slug(t)}`}>{t}</a>)}
              </nav>
            )}
            <div className="brief-body md"><Md anchors>{b.body}</Md></div>
          </article>
        )}
      </main>
      {b && <BriefAsk b={b} />}
    </div>
  );
}

/** Grok's reader keeps the chat box floating over the page: ask the bot that wrote it, then carry on in its chat. */
function BriefAsk({ b }: { b: SavedBrief }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <form className="brief-ask" onSubmit={async (e) => {
      e.preventDefault();
      if (!text.trim()) return;
      setBusy(true); setErr('');
      try {
        await api.send(b.bot, `About your brief "${b.title}":\n\n${text.trim()}`, crypto.randomUUID());
        try { localStorage.setItem('bs.lastBot', b.bot); } catch { /* private mode */ }
        location.href = '/';
      } catch (x: any) { setErr(x.message); setBusy(false); }
    }}>
      {err && <p className="err">{err}</p>}
      <div className="composer-row">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Ask ${b.botTitle} about this`} disabled={busy} aria-label={`Ask ${b.botTitle} about this brief`} />
        <button className="round send" aria-label="Send" disabled={busy || !text.trim()}>↑</button>
      </div>
    </form>
  );
}
