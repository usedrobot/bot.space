// Markdown as bot.space renders it: GFM, plus highlighted code, math and Mermaid.
// The heavy parts (highlight.js, KaTeX, Mermaid) load only when a message needs them.
import { Children, isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { PluggableList } from 'unified';
import { slug } from './brief-format';
import { hasMath, prepMath } from './md-prep';
import { currentTheme } from './theme';

const text = (n: ReactNode): string =>
  Children.toArray(n).map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : isValidElement(c) ? text((c.props as any).children) : '')).join('');

// ── lazy modules, loaded once per page ────────────────────────────────────────
type MathKit = { remark: PluggableList; rehype: PluggableList };
let mathKit: MathKit | null = null;
let mathLoad: Promise<MathKit> | null = null;
function loadMath(): Promise<MathKit> {
  mathLoad ??= Promise.all([import('remark-math'), import('rehype-katex'), import('katex/dist/katex.min.css')]).then(([rm, rk]) =>
    (mathKit = { remark: [[rm.default, { singleDollarTextMath: false }]], rehype: [[rk.default, { throwOnError: false, strict: false }]] }));
  return mathLoad;
}

type Hljs = typeof import('highlight.js').default;
let hljs: Hljs | null = null;
let hljsLoad: Promise<Hljs> | null = null;
const loadHljs = () => (hljsLoad ??= import('highlight.js/lib/common').then((m) => (hljs = m.default)));

/** Re-render once a lazy module lands. */
function useLoaded<T>(need: boolean, have: () => T | null, load: () => Promise<unknown>): T | null {
  const [, bump] = useState(0);
  useEffect(() => {
    if (need && !have()) { let live = true; load().then(() => live && bump((n) => n + 1), () => {}); return () => { live = false; }; }
  }, [need]);
  return need ? have() : null;
}

// ── code blocks ───────────────────────────────────────────────────────────────
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const h = useLoaded(!!lang, () => hljs, loadHljs);
  const html = useMemo(() => {
    if (!h || !lang || !h.getLanguage(lang) || code.length > 100_000) return null;
    try { return h.highlight(code, { language: lang, ignoreIllegals: true }).value; } catch { return null; }
  }, [h, lang, code]);
  // highlight.js escapes the source it returns, so its HTML is safe to insert.
  return <pre className="code">{html != null
    ? <code className={`hljs language-${lang}`} dangerouslySetInnerHTML={{ __html: html }} />
    : <code className={lang ? `language-${lang}` : undefined}>{code}</code>}</pre>;
}

let mermaidLoad: Promise<typeof import('mermaid').default> | null = null;
let mermaidSeq = 0;
const loadMermaid = () => (mermaidLoad ??= import('mermaid').then((m) => {
  m.default.initialize({ startOnLoad: false, securityLevel: 'strict', theme: currentTheme() === 'dark' ? 'dark' : 'default' });
  return m.default;
}));

/** A ```mermaid block drawn as a diagram. While a reply streams the block is half-written and
 *  won't parse; it shows as code until it does (tries again 400 ms after the last change). */
function MermaidBlock({ code }: { code: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      try {
        const m = await loadMermaid();
        if (!(await m.parse(code, { suppressErrors: true }))) { if (live) setSvg(null); return; }
        const { svg: out } = await m.render(`mmd-${++mermaidSeq}`, code);
        if (live) setSvg(out);
      } catch { if (live) setSvg(null); }
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [code]);
  // Mermaid's strict mode sanitizes its own SVG (DOMPurify), so it is safe to insert.
  if (svg) return <div className="mermaid-diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
  return <CodeBlock lang="" code={code} />;
}

function Pre({ children }: { children?: ReactNode }) {
  const kid = Children.toArray(children)[0];
  if (!isValidElement(kid)) return <pre>{children}</pre>;
  const props = kid.props as { className?: string; children?: ReactNode };
  const lang = /language-([\w+#-]+)/.exec(props.className ?? '')?.[1]?.toLowerCase() ?? '';
  const code = text(props.children).replace(/\n$/, '');
  return lang === 'mermaid' ? <MermaidBlock code={code} /> : <CodeBlock lang={lang} code={code} />;
}

// ── the renderer ──────────────────────────────────────────────────────────────
const BASE: Components = {
  a: ({ node, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} />,
  // A photo a bot sent (MEDIA line): shown inline, tap opens it full size.
  img: ({ node, src, alt }) => <a className="chat-img" href={src} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
    <img src={src} alt={alt ?? ''} loading="lazy" /></a>,
  pre: ({ node, children }) => <Pre>{children}</Pre>,
};
const ANCHORS: Components = { ...BASE, h2: ({ node, children: c, ...p }) => <h2 {...p} id={slug(text(c))}>{c}</h2> };

/** Markdown as bot.space renders it: GFM, links open in a new tab, optional ## anchors for a brief page. */
export function Md({ children, anchors }: { children: string; anchors?: boolean }) {
  const src = useMemo(() => prepMath(children), [children]);
  const math = useLoaded(hasMath(src), () => mathKit, loadMath);
  return (
    <Markdown remarkPlugins={[remarkGfm, ...(math?.remark ?? [])]} rehypePlugins={math?.rehype ?? []}
      components={anchors ? ANCHORS : BASE}>{src}</Markdown>
  );
}
