// Live voice calls (Gemini Live). The browser talks to Google directly with a single-use token this server
// mints from the Gemini key on the Hermes machine; the key never leaves the server. The whole call setup
// (instructions, voice, tools) is locked into the token, so a page can't change what the voice model is told.
// The voice model does no work itself: ask_bot hands each request to the bot's own chat, and the reply comes back.
//
// Measured 2026-12-06 (bot-space-ops/scripts/gemini_live_probe.py): a locked token ignores setup fields the
// client sends, and a uses:1 token can't be reused to resume, so each connection gets a fresh token with the
// resumption handle minted into it.
import { readFileSync } from 'node:fs';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const LIVE_MODEL = 'gemini-4-live';
export const LIVE_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const TOKEN_URL = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';
const VOICE = 'Kore';

/** The Gemini key from the Hermes .env (read at each mint, so a new key works without a restart). Never logged. */
export function readKey(envFile: string): string | null {
  try {
    const m = /^(?:export\s+)?(?:GEMINI|GOOGLE)_API_KEY=["']?([^"'\s]+)/m.exec(readFileSync(envFile, 'utf8'));
    return m ? m[1] : null;
  } catch { return null; }
}

/** What the voice model is told and can do on a call with this bot. */
export function callSetup(title: string, description: string, handle?: string) {
  const about = description ? ` (${description.slice(0, 300)})` : '';
  const text = [
    `You are on a live voice call with the user, speaking as ${title}, their assistant${about}. You are the voice of the call;`,
    `the real work happens in ${title}'s own chat, where it has its tools, files and memory.`,
    `For anything about the user's work, projects, files, schedule, tasks, messages or any request to do something, call ask_bot`,
    `with the request, keeping the user's own words. Say in a few words that you're on it, and keep talking naturally while it runs.`,
    `When the result arrives, give the gist in a sentence or two unless the user asks you to read it out. Files and long details stay in the chat.`,
    `Never invent results, numbers, dates or status: if you don't know, ask the bot. Small talk and quick general questions you can answer yourself.`,
    `You cannot approve anything. If the bot needs an approval or a decision, tell the user to answer it in the app.`,
    `Keep replies short and conversational, as on a phone call. Speak the user's language.`,
    `When the user says goodbye or asks to hang up, say a short goodbye and call end_call.`,
  ].join(' ');
  return {
    model: `models/${LIVE_MODEL}`,
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } } },
    systemInstruction: { parts: [{ text }] },
    tools: [{ functionDeclarations: [
      { name: 'ask_bot', description: `Hand a request or question to ${title}, which does the work in its chat and answers. Use for anything about the user's work.`,
        behavior: 'NON_BLOCKING', parameters: { type: 'OBJECT', properties: { request: { type: 'STRING', description: "The request, in the user's own words." } }, required: ['request'] } },
      { name: 'end_call', description: 'Hang up, after saying goodbye.', parameters: { type: 'OBJECT', properties: {} } },
    ] }],
    inputAudioTranscription: {}, outputAudioTranscription: {},
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: handle ? { handle } : {},
  };
}

/** Mints one single-use token for one connection. A handle resumes an earlier connection of the same call. */
export class Tokens {
  private recent: number[] = [];
  constructor(private envFile: string, private fetchImpl: typeof fetch = fetch) {}
  available() { return !!readKey(this.envFile); }
  async mint(title: string, description: string, handle?: string) {
    const now = Date.now();
    this.recent = this.recent.filter((t) => now - t < 60_000);
    if (this.recent.length >= 12) throw Object.assign(new Error('Too many call connections in a minute. Wait a moment.'), { code: 429 });
    const key = readKey(this.envFile);
    if (!key) throw Object.assign(new Error('No Gemini key on the server (GEMINI_API_KEY in ~/.hermes/.env).'), { code: 503 });
    this.recent.push(now);
    const expireTime = new Date(now + 30 * 60_000).toISOString();
    const r = await this.fetchImpl(TOKEN_URL, {
      method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ uses: 1, expireTime, bidiGenerateContentSetup: callSetup(title, description, handle) }),
    });
    if (!r.ok) {
      const why = r.status === 400 || r.status === 401 || r.status === 403 ? 'Google refused the Gemini key. It may need replacing.' : `Google answered ${r.status}.`;
      throw Object.assign(new Error(why), { code: 502 });
    }
    const name = ((await r.json()) as any)?.name;
    if (typeof name !== 'string' || !name) throw Object.assign(new Error('Google sent no token.'), { code: 502 });
    return { token: name, model: `models/${LIVE_MODEL}`, url: LIVE_WS, expiresAt: now + 30 * 60_000 };
  }
}

// ── handing requests to the bot ───────────────────────────────────────────────

type Msg = { role: string; text: string; from?: string };
export type AskState = { state: 'running' | 'done'; result: string | null };

/** The bot's answer to the turn we sent: the assistant rows after our own row, once the turn has ended. */
export function replyAfter(messages: Msg[], sent: string): { found: boolean; reply: string } {
  let at = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user' && messages[i].text.trim() === sent.trim()) { at = i; break; }
  if (at < 0) return { found: false, reply: '' };
  const reply = messages.slice(at + 1).filter((m) => m.role === 'assistant' && !m.from).map((m) => m.text).join('\n\n');
  return { found: true, reply };
}

/** A reply as the voice model should get it: no file lines or code, capped. */
export function forVoice(reply: string): string {
  const t = reply
    .replace(/```[\s\S]*?```/g, '[code, see the chat]')
    .split('\n').filter((l) => !/^\s*MEDIA:/.test(l)).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
  return t.length > 4000 ? `${t.slice(0, 4000)}… (the rest is in the chat)` : t;
}

/** The text that goes into the bot's chat for a spoken request. */
export function voiceTurn(request: string, heard: string): string {
  const r = request.trim().slice(0, 2000);
  const h = heard.trim().slice(-1000);
  return h && h.toLowerCase() !== r.toLowerCase() ? `(voice) ${r}\n\n(What the user said: "${h}")` : `(voice) ${r}`;
}

export type BotLink = {
  busy: (bot: string) => boolean;
  waitingText: (bot: string) => string | null;
  send: (bot: string, text: string, clientId: string) => Promise<unknown>;
  history: (bot: string) => Promise<{ running: boolean; messages: Msg[]; prompts: { text: string }[] }>;
};

/** One spoken request at a time per bot; each is a polled job so a long turn never holds an HTTP request open. */
export class Asks {
  private jobs = new Map<string, AskState & { bot: string; at: number }>();
  private active = new Map<string, string>();
  constructor(private link: BotLink, private pollMs = 2500, private maxMs = 15 * 60_000) {}

  get(bot: string, id: string): AskState | null {
    const j = this.jobs.get(id);
    return j && j.bot === bot ? { state: j.state, result: j.result } : null;
  }

  /** Starts a request; refusals (busy, waiting on the user) come back at once as a finished result. */
  start(bot: string, request: string, heard: string): { id: string } & AskState {
    for (const [id, j] of this.jobs) if (Date.now() - j.at > 3600_000) this.jobs.delete(id);
    const id = randomUUID();
    const done = (result: string) => { this.jobs.set(id, { bot, at: Date.now(), state: 'done', result }); return { id, state: 'done' as const, result }; };
    if (!request.trim()) return done('Nothing was asked.');
    if (this.active.has(bot)) return done('The bot is still on the previous request. Wait for that answer first.');
    const waiting = this.link.waitingText(bot);
    if (waiting) return done(`The bot is waiting for the user to answer in the app first: ${waiting}`);
    if (this.link.busy(bot)) return done('The bot is busy with something else right now. Try again in a moment.');
    this.jobs.set(id, { bot, at: Date.now(), state: 'running', result: null });
    this.active.set(bot, id);
    void this.run(bot, id, voiceTurn(request, heard)).catch((e) => this.finish(bot, id, `The request didn't go through: ${String(e?.message ?? e)}`));
    return { id, state: 'running', result: null };
  }

  private finish(bot: string, id: string, result: string) {
    const j = this.jobs.get(id);
    if (j) { j.state = 'done'; j.result = result; }
    if (this.active.get(bot) === id) this.active.delete(bot);
  }

  private async run(bot: string, id: string, text: string) {
    await this.link.send(bot, text, randomUUID());
    const start = Date.now();
    let quiet = 0;
    while (Date.now() - start < this.maxMs) {
      await new Promise((r) => setTimeout(r, this.pollMs).unref());
      const h = await this.link.history(bot);
      if (h.prompts.length) return this.finish(bot, id, `The bot needs the user to answer in the app: ${h.prompts[0].text}`);
      const { found, reply } = replyAfter(h.messages, text);
      if (h.running || !found) { quiet = 0; continue; }
      // Ended: read once more (the first read can land before the reply is stored).
      if (reply || ++quiet >= 2) return this.finish(bot, id, reply ? forVoice(reply) : 'The bot finished without a reply.');
    }
    this.finish(bot, id, 'The bot is still working on it. The answer will be in the chat.');
  }
}

// ── scheduled calls ───────────────────────────────────────────────────────────

export type Scheduled = { id: string; bot: string; at: number; note: string };

/** One-off scheduled calls. Each fires once (removed before its notification goes out), including ones missed while down. */
export class Schedule {
  private list: Scheduled[] = [];
  constructor(private file: string) {
    try { const d = JSON.parse(readFileSync(file, 'utf8')); if (Array.isArray(d)) this.list = d; } catch { /* first run */ }
  }
  all(): Scheduled[] { return [...this.list].sort((a, b) => a.at - b.at); }
  add(bot: string, at: number, note: string): Scheduled {
    const s = { id: randomUUID(), bot, at, note: note.trim().slice(0, 200) };
    this.list.push(s); this.save();
    return s;
  }
  remove(id: string) { const n = this.list.length; this.list = this.list.filter((s) => s.id !== id); if (this.list.length !== n) this.save(); }
  /** Takes every call that is due (now or overdue), persisting before returning so none fires twice. */
  due(now = Date.now()): Scheduled[] {
    const due = this.list.filter((s) => s.at <= now);
    if (due.length) { this.list = this.list.filter((s) => s.at > now); this.save(); }
    return due;
  }
  private save() {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.list), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
