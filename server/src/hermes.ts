// Server-side Hermes client. Holds the only Hermes credential; the browser never sees it.
// Protocol measured against Hermes v0.23.x (session_authority: true).
import { resolveTarget } from './live.js';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import WebSocket from 'ws';
import type { Config } from './config.js';
import { mediaPaths, safeName, servable, splitUserImages } from './media.js';
import { isThread, threadTitle } from './threads.js';
import { argsPreview, stepLabel, StepsCollector, type Step } from './steps.js';
export { stepLabel };
import { compressText, findCommand, helpText, hermesCommandWord, rewindTarget, turnText, undoCount, userTurns } from './commands.js';

const run = promisify(execFile);

/** Methods the server may call. Anything else is refused before it reaches Hermes. */
const ALLOWED = new Set([
  'client.capabilities', 'profiles.list', 'profiles.get_asset', 'session.list', 'session.resume',
  'prompt.submit', 'session.interrupt', 'approval.respond', 'clarify.respond',
  'message.react', 'image.attach_bytes', 'file.attach', 'cron.manage',
  // Add Bot: the same three calls Hermes Desktop's create dialog makes.
  'profiles.create', 'profiles.configure', 'session.create',
  // Group chats (slice 4): Hermes hosted rooms on this gateway. Rename/context/disband/attachments left out on purpose.
  'groups.capabilities', 'groups.list', 'groups.create', 'groups.state', 'groups.log', 'groups.send',
  'groups.stop', 'groups.continue', 'groups.approve', 'groups.retry',
  // Slash commands. slash.exec admits many commands through one method, so the
  // server only ever sends the command words listed in commands.ts, never text from the browser.
  'slash.exec', 'session.info', 'session.context_breakdown', 'session.mutate', 'session.steer', 'prompt.btw', 'model.options', 'config.set',
  // Connector cards (manage_connections). The server builds every answer itself from fixed
  // verbs (skip one target, continue, retry); a browser-built `result` could approve an MCP install or carry env.
  'connection.respond', 'connectors.connect',
  // Connections page (scan #2): read the catalog and accounts; connect/reconnect as the account owner.
  // No remove/rename/policy calls on purpose.
  'connectors.catalog', 'connectors.accounts', 'connectors.list',
]);

export type Frame = { jsonrpc: '2.0'; id?: number | string; method?: string; params?: any; result?: any; error?: any };

class RpcError extends Error {
  constructor(public code: number, message: string, public data?: unknown) { super(message); }
}

class Conn extends EventEmitter {
  private ws!: WebSocket;
  private next = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  ready: Promise<void>;
  closed = false;

  constructor(private url: string, private ticket: string, private origin: string) {
    super();
    this.ready = this.open();
  }

  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url, ['hermes-gateway-v1', `hermes-gateway-ticket.${this.ticket}`],
        { origin: this.origin, maxPayload: 32 * 1024 * 1024 });
      let greeted = false;
      this.ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Frame;
        if (!greeted) {
          greeted = true;
          this.call('client.capabilities', { server_requests: true }).then(() => resolve(), reject);
          return;
        }
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new RpcError(msg.error.code, msg.error.message, msg.error.data));
          else p.resolve(msg.result);
          return;
        }
        if (typeof msg.id === 'string' && msg.method) {
          // bot.space has no UI for raw server requests; approvals/questions come as events.
          this.answer(msg.id, undefined, { code: -32601, message: 'bot.space does not handle this request' });
          return;
        }
        if (msg.method === 'event') this.emit('event', msg.params);
      });
      this.ws.on('close', () => {
        this.closed = true;
        for (const p of this.pending.values()) p.reject(new RpcError(-1, 'hermes socket closed'));
        this.pending.clear();
        this.emit('close');
        if (!greeted) reject(new Error('hermes socket closed before gateway.ready'));
      });
      this.ws.on('error', (e) => { if (!greeted) reject(e); });
    });
  }

  call(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<any> {
    if (!ALLOWED.has(method)) return Promise.reject(new RpcError(-32601, `not allowed: ${method}`));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new RpcError(-2, `${method} timed out`)); }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  answer(id: string, result?: unknown, error?: { code: number; message: string }) {
    this.ws.send(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }));
  }

  close() { this.ws.close(); }
}

export type Bot = { name: string; title: string; description: string; isDefault: boolean; hasAvatar: boolean;
  lastActive: number | null; shape: string | null; color: string | null; lastReply: number | null;
  last: { role: 'user' | 'assistant'; text: string; ts: number } | null; working: boolean };

export type Reaction = { emoji: string; author: string };
export type ChatMessage = { id: string; rowId: number | null; role: 'user' | 'assistant' | 'notice' | 'steps'; text: string; ts: number | null; reactions: Reaction[]; images?: string[];
  /** notice: the full text behind the one-line summary (tap to open). */ detail?: string;
  /** A message another bot sent this one (Bot Mode): that bot's name, shown on the bot side. */ from?: string;
  /** steps: the tool calls, thinking and edits of one stretch of a turn. */ steps?: Step[] };

/** An approval or question the bot is waiting on (Hermes `approval.request` / `clarify.request`). */
export type Prompt = { id: string; kind: 'approval' | 'clarify'; text: string; detail: string; choices: string[];
  multi: boolean; generation: number | null; deadlineAt: number | null };
export type CatalogApp = { slug: string; name: string; description: string; category: string; logo: string | null };
export type AppAccount = { id: string; connector: string; status: string; reason: string | null; label: string; alias: string | null; active: boolean };
/** One thing a bot is waiting on the user for, across every bot: the "Needs you" list. */
export type Waiting = { bot: string; id: string; kind: 'approval' | 'clarify' | 'connect'; text: string; since: number; deadlineAt: number | null;
  /** Set when the ask is inside a group chat (no live events there: read every few seconds, no known deadline). */
  group?: { id: string; name: string } };

/** One app a connector card asks the user to connect (Hermes `ConnectionOperationTarget`, trimmed). */
export type ConnTarget = { name: string; kind: string; action: string; state: string; alias: string | null;
  connectUrl: string | null; detail: string; instructions: string };
/** An open (or just settled) `manage_connections` card. */
export type Connection = { opId: string; seq: number; deadlineAt: number; settled: boolean; targets: ConnTarget[] };

export type BotEvent =
  | { type: 'connection'; connection: Connection }
  | { type: 'delta'; text: string }
  | { type: 'step'; label: string }
  /** A live working step for the folded steps list (alongside `step`, which feeds the one-line label). */
  | { type: 'tool'; id: string; name: string; label: string; context: string }
  | { type: 'tool.done'; id: string; secs: number | null }
  | { type: 'thought'; text: string }
  | { type: 'agent'; id: string; goal: string; status: string }
  | { type: 'working'; running: boolean }
  | { type: 'complete' }
  | { type: 'prompt'; prompt: Prompt }
  | { type: 'prompt.settled'; id: string }
  | { type: 'history.changed' }
  | { type: 'aside'; title: string; text: string };

/** What a slash command answers. The browser shows `text` as a note in the chat (never sent to the bot). */
export type CommandResult = {
  text?: string;
  /** History changed (new, undo, compress): reload the chat. */
  refresh?: boolean;
  /** A prompt went to the bot (retry, queue, steer with nothing running). */
  sent?: boolean;
  /** `/undo`: the text taken back, for the composer. */
  restore?: string;
  models?: ModelChoices;
  confirm?: { op: 'restart' | 'update'; busy: string[]; detail: string };
};
export type ModelChoices = { model: string; provider: string;
  providers: { slug: string; name: string; current: boolean; models: string[] }[] };
/** How full the chat's context window is. `max` 0 = Hermes doesn't know the window, so only an estimate of `used` is shown. */
export type Context = { used: number; max: number; pct: number; estimated: boolean };
export type ChatInfo = { model: string; provider: string; yolo: boolean; reasoning: string; fast: boolean; updateBehind: number | null; context: Context | null };

/** One canonical Bot Chat per profile, attached on demand. */
class BotChat extends EventEmitter {
  runtimeId = '';
  storedId = '';
  constructor(public profile: string, public conn: Conn) { super(); }
}

export class Hermes extends EventEmitter {
  private token = '';
  private conns = new Map<string, Promise<Conn>>();
  private chats = new Map<string, Promise<BotChat>>();
  /** Open browser streams per bot. Held here, not on a BotChat, so they survive a dropped Hermes socket. */
  private subs = new Map<string, Set<(e: BotEvent) => void>>();
  private attached = new Set<string>();
  /** Last thing said in each Bot Chat, for the phone home list's preview line. */
  private last = new Map<string, { role: 'user' | 'assistant'; text: string; ts: number }>();
  private building = new Map<string, string>();
  private noteLast(profile: string, msgs: ChatMessage[]) {
    const m = msgs.filter((x) => (x.role === 'user' || x.role === 'assistant') && x.text.trim()).pop();
    if (m) this.last.set(profile, { role: m.role as 'user' | 'assistant', text: m.text.slice(0, 400), ts: m.ts ?? Date.now() });
  }
  /** The connector card open in each Bot Chat (op id), so a typed message can end it first, as Desktop does. */
  private openConn = new Map<string, string>();
  /** Image paths this server staged per bot (image.attach_bytes); send only forwards these. */
  private staged = new Map<string, Set<string>>();
  /** Files each Bot Chat names (MEDIA lines, your image turns), refreshed with every history read. */
  private named = new Map<string, Set<string>>();
  private profiles: Bot[] = [];
  /** profile name → profile home on disk (from profiles.list `path`); never sent to the browser. */
  homes = new Map<string, string>();
  /** When each bot last finished a reply (ms), for the rail's unread dot. Fed by the always-attached Bot Chats. */
  private lastReply = new Map<string, number>();
  /** Bots mid-turn right now → when we last heard from that turn (ms). Drives the working ring on every bot, open or not. */
  private busy = new Map<string, number>();
  private setBusy(profile: string, on: boolean) {
    const was = this.busy.has(profile);
    if (on) this.busy.set(profile, Date.now()); else this.busy.delete(profile);
    if (was !== on) this.emit('working', profile, on);
  }
  /** Ask Hermes whether the Bot Chat is still running (a turn can hold several messages). */
  private async recheck(profile: string) {
    try {
      const chat = await this.chat(profile);
      const snap = await chat.conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
      this.setBusy(profile, !!snap.running);
      this.syncWaiting(profile, listPrompts(snap.prompts), toConnection(snap.pending_connection, false));
    } catch { /* the next event or sweep corrects it */ }
  }
  working(): string[] { return [...this.busy.keys()]; }

  /** Open approvals, questions and connect cards per bot. Re-read from each snapshot; live events keep it current. */
  private needs = new Map<string, Map<string, Waiting>>();
  /**
   * When an approval or question expires (ms). Hermes sends only `timeout_s`, so the clock starts when the live
   * event reaches us. One first seen in a snapshot (say after a restart) has no known start: no countdown.
   */
  private deadlines = new Map<string, number>();
  waiting(): Waiting[] {
    return [...[...this.needs.values()].flatMap((m) => [...m.values()]), ...[...this.roomNeeds.values()].flat()].sort((a, b) => a.since - b.since);
  }
  /** Group-chat approvals by room id. */
  private roomNeeds = new Map<string, Waiting[]>();
  /** Read every group chat's open approvals (group chats push no events). */
  async sweepRooms() {
    const conn = await this.conn('default');
    const next = new Map<string, Waiting[]>();
    for (const g of await this.groups()) {
      const st = await conn.call('groups.state', { room_id: g.id }).catch(() => null);
      if (!st) { const keep = this.roomNeeds.get(g.id); if (keep) next.set(g.id, keep); continue; }
      const prev = this.roomNeeds.get(g.id) ?? [];
      const items: Waiting[] = toRoomStatus(st.driver_status).actions
        .filter((a) => a.kind === 'approval' && a.requestId)
        .map((a) => ({ bot: g.members.find((m) => m.id === a.member)?.profile || a.member, id: a.requestId!, kind: 'approval' as const, text: a.text, deadlineAt: null,
          since: prev.find((w) => w.id === a.requestId)?.since ?? Date.now(), group: { id: g.id, name: g.name } }));
      if (items.length) next.set(g.id, items);
    }
    const changed = JSON.stringify([...next.entries()]) !== JSON.stringify([...this.roomNeeds.entries()]);
    this.roomNeeds = next;
    if (changed) this.emit('waiting');
  }
  private setWaiting(profile: string, next: Map<string, Waiting>) {
    const before = JSON.stringify([...(this.needs.get(profile) ?? new Map()).values()]);
    if (next.size) this.needs.set(profile, next); else this.needs.delete(profile);
    if (JSON.stringify([...next.values()]) !== before) this.emit('waiting');
  }
  private syncWaiting(profile: string, prompts: Prompt[], conn: Connection | null) {
    const prev = this.needs.get(profile);
    const next = new Map<string, Waiting>();
    for (const p of prompts) {
      next.set(p.id, { bot: profile, id: p.id, kind: p.kind, text: p.text, since: prev?.get(p.id)?.since ?? Date.now(), deadlineAt: this.deadlines.get(p.id) ?? null });
    }
    if (conn && !conn.settled) next.set(conn.opId, waitingConn(profile, conn, prev?.get(conn.opId)?.since));
    for (const id of prev?.keys() ?? []) if (!next.has(id)) this.deadlines.delete(id);
    this.setWaiting(profile, next);
  }
  private withDeadline(p: Prompt): Prompt { return { ...p, deadlineAt: this.deadlines.get(p.id) ?? null }; }

  constructor(private cfg: Config) { super(); this.setMaxListeners(0); } // one 'working' listener per open app

  /** Same-user sign-in: one-use `hermes webapp --no-open` link → Webapp session token. */
  private async signIn(): Promise<string> {
    const { stdout } = await run(this.cfg.hermesBin, ['webapp', '--no-open'], { timeout: 120_000 });
    const m = /#ticket=([A-Za-z0-9_-]{43})/.exec(stdout);
    if (!m) throw new Error('hermes webapp printed no launch link');
    const r = await fetch(`${this.cfg.hermesBase}/webapp/window-session`, {
      method: 'POST', headers: { Origin: this.cfg.hermesBase, 'X-Hermes-Window-Ticket': m[1] },
    });
    if (!r.ok) throw new Error(`webapp sign-in failed: ${r.status}`);
    return ((await r.json()) as { token: string }).token;
  }

  private async socketTicket(profile: string): Promise<string> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.token) this.token = await this.signIn();
      const r = await fetch(`${this.cfg.hermesBase}/api/webapp/socket-ticket?socket=gateway&profile=${encodeURIComponent(profile)}`, {
        method: 'POST', headers: { 'X-Hermes-Session-Token': this.token, Origin: this.cfg.hermesBase },
      });
      if (r.ok) return ((await r.json()) as { ticket: string }).ticket;
      if (r.status === 401 || r.status === 403) { this.token = ''; continue; }
      throw new Error(`socket ticket failed: ${r.status}`);
    }
    throw new Error('socket ticket refused after re-sign-in');
  }

  private conn(profile: string): Promise<Conn> {
    let c = this.conns.get(profile);
    if (!c) {
      c = (async () => {
        const ticket = await this.socketTicket(profile);
        const ws = this.cfg.hermesBase.replace(/^http/, 'ws');
        const conn = new Conn(`${ws}/api/ws?profile=${encodeURIComponent(profile)}&native_dial=browser`, ticket, this.cfg.hermesBase);
        conn.on('close', () => {
          this.conns.delete(profile); this.chats.delete(profile); this.setBusy(profile, false);
          // Reattach soon (keepAttached would take up to a minute); open chats then reload via history.changed.
          // Backs off to 30 s so a gateway restart or update (tens of seconds) is ridden out.
          const retry = (ms: number) => setTimeout(() => {
            if (this.attached.has(profile)) this.chat(profile).catch(() => { if (ms < 30_000) retry(ms * 2); });
          }, ms).unref();
          retry(2000);
        });
        await conn.ready;
        return conn;
      })();
      c.catch(() => this.conns.delete(profile));
      this.conns.set(profile, c);
    }
    return c;
  }

  async bots(): Promise<Bot[]> {
    const conn = await this.conn('default');
    const res = await conn.call('profiles.list');
    for (const p of res.profiles as any[]) if (typeof p.path === 'string') this.homes.set(p.name, p.path);
    this.profiles = (res.profiles as any[])
      .filter((p) => p.ui_meta?.['hermes-bots'] !== undefined || p.ui_meta_revisions?.['hermes-bots'] !== undefined || p.canonical_session)
      // Retired bots carry Desktop's `hidden` flag; their profile and history stay in Hermes.
      .filter((p) => p.ui_meta?.['hermes-bots']?.hidden !== true)
      .map((p) => ({
        name: p.name,
        title: p.ui_meta?.['hermes-bots']?.title || p.display_name || p.name,
        description: p.description || '',
        isDefault: !!p.is_default,
        hasAvatar: !!p.has_avatar,
        lastActive: p.last_session?.last_active ?? null,
        // Desktop's stored look (ui_meta['hermes-bots'].shape/color); null → derived from the name, same as Desktop.
        shape: typeof p.ui_meta?.['hermes-bots']?.shape === 'string' ? p.ui_meta['hermes-bots'].shape : null,
        color: typeof p.ui_meta?.['hermes-bots']?.color === 'string' ? p.ui_meta['hermes-bots'].color : null,
        lastReply: this.lastReply.get(p.name) ?? null,
        last: this.last.get(p.name) ?? null,
        working: this.busy.has(p.name),
      }));
    return this.profiles;
  }

  /**
   * Stay attached to every Bot Chat, like a Desktop window left open. Hermes runs a background
   * result (e.g. another bot's `message_agent` reply) as a real turn only while a viewer is
   * subscribed; with none it files it as a note (gateway/session_completion_notes.py). Re-checks
   * every minute so a dropped socket or a new bot is picked up.
   */
  keepAttached(log: (msg: string, err?: unknown) => void, everyMs = 60_000) {
    const sweep = async () => {
      try {
        for (const b of await this.bots()) await this.chat(b.name).catch((e) => log(`attach ${b.name} failed`, e));
        // A turn we've heard nothing from in 90s gets re-read, so a missed end never leaves a ring spinning.
        for (const [p, at] of this.busy) if (Date.now() - at > 90_000) await this.recheck(p);
        // Something past its deadline: ask Hermes whether it's really gone.
        for (const [p, m] of this.needs) if ([...m.values()].some((w) => w.deadlineAt && w.deadlineAt < Date.now())) await this.recheck(p);
      } catch (e) { log('roster read failed', e); }
    };
    void sweep();
    setInterval(() => this.sweepRooms().catch(() => {}), 15_000).unref();
    return setInterval(sweep, everyMs).unref();
  }

  /**
   * Add Bot, as Hermes Desktop does it (plugins/hermes-bots/create-dialog.tsx): a profile cloned from
   * the default bot's (config, skills, credentials shared), an identity SOUL, its one hidden "Bot Chat", then
   * the Bot Mode marker + title last. Each step is skipped when already done, so a retry finishes a partial create.
   */
  async createBot(title: string, description: string, look: { shape?: string; color?: string } = {}): Promise<string> {
    const name = botSlug(title);
    if (!name) throw new RpcError(400, 'pick a name with letters or numbers');
    const conn = await this.conn('default');
    const find = async () => ((await conn.call('profiles.list')).profiles as any[]).find((p) => p.name === name);
    const existing = await find();
    // A bot is finished once it has its marker; the marker is written last, so a half-made one retries.
    if (existing?.ui_meta?.['hermes-bots']) throw new RpcError(409, `a bot called ${name} already exists`);
    if (!existing) {
      const soul = [`# ${title}`, '', description ? `**Mission:** ${description}` : null, '',
        `You are ${title}, a persistent named agent (profile \`${name}\`) on this machine.`,
        'You keep your own memory, skills, and conversation history across sessions.'].filter((l) => l !== null).join('\n');
      const made = await conn.call('profiles.create', { name, description, clone_from: 'default', share_auth: true, soul });
      // Without its own SOUL the clone would keep the default bot's and think it is that bot.
      if (!made?.soul_written) throw new RpcError(502, `${name} was created but its identity was not written; check the server log`);
    }
    const pconn = await this.conn(name);
    const rows = ((await pconn.call('session.list', { profile: name, title: 'Bot Chat', limit: 200, include_hidden: true })).sessions ?? [])
      .filter((r: any) => r.title === 'Bot Chat' && !r.archived);
    if (!rows.length) {
      // No idempotency_key: this gateway refuses it (invalid_params, measured 2026-11-12); the session.list check above guards duplicates.
      await pconn.call('session.create', { profile: name, source: 'gui', title: 'Bot Chat', hidden: true, follow_profile_config: true });
    }
    const rev = (await find())?.ui_meta_revisions?.['hermes-bots'];
    await conn.call('profiles.configure', { name, ui_meta: { 'hermes-bots': { title, imageKind: 'shape', created: Date.now(), ...(look.shape ? { shape: look.shape, custom: true } : {}), ...(look.color ? { color: look.color, custom: true } : {}) } },
      ...(typeof rev === 'number' ? { ui_meta_expected_revisions: { 'hermes-bots': rev } } : {}) });
    await this.bots();
    await this.chat(name); // stay attached, like every other Bot Chat
    return name;
  }

  /**
   * Change a bot's face and colour. Same place Hermes Desktop keeps them (ui_meta['hermes-bots']), merged into
   * what's there so its title and other fields stay; the revision check refuses a write over someone else's edit.
   */
  async setLook(profile: string, look: { shape?: string; color?: string }): Promise<void> {
    await this.assertBot(profile);
    const conn = await this.conn('default');
    const p = ((await conn.call('profiles.list')).profiles as any[]).find((x) => x.name === profile);
    const meta = p?.ui_meta?.['hermes-bots'];
    if (!meta || typeof meta !== 'object') throw new RpcError(409, `${profile} has no bot settings to change`);
    const rev = p.ui_meta_revisions?.['hermes-bots'];
    await conn.call('profiles.configure', { name: profile, ui_meta: { 'hermes-bots': { ...meta, ...(look.shape ? { shape: look.shape } : {}), ...(look.color ? { color: look.color } : {}), custom: true } },
      ...(typeof rev === 'number' ? { ui_meta_expected_revisions: { 'hermes-bots': rev } } : {}) });
    await this.bots();
  }

  /** Throws unless *profile* is a bot on the live roster. */
  async assertBot(profile: string) {
    if (!this.profiles.some((b) => b.name === profile)) await this.bots();
    if (!this.profiles.some((b) => b.name === profile)) throw new RpcError(404, 'unknown bot');
  }

  private chat(profile: string): Promise<BotChat> {
    let p = this.chats.get(profile);
    if (!p) {
      p = (async () => {
        await this.assertBot(profile);
        const conn = await this.conn(profile);
        const rows = ((await conn.call('session.list', { profile, title: 'Bot Chat', limit: 200, include_hidden: true })).sessions ?? [])
          .filter((r: any) => r.title === 'Bot Chat' && !r.archived);
        if (rows.length !== 1) throw new RpcError(409, `expected one Bot Chat for ${profile}, found ${rows.length}`);
        const chat = new BotChat(profile, conn);
        chat.storedId = rows[0].id;
        const snap = await conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
        chat.runtimeId = snap.session_id;
        const seeded = toMessages(snap.messages ?? []);
        if (!this.last.has(profile)) this.noteLast(profile, seeded);
        const last = seeded.filter((m) => m.role === 'assistant' && m.ts).pop();
        if (last?.ts && !this.lastReply.has(profile)) this.lastReply.set(profile, last.ts);
        this.setBusy(profile, !!snap.running);
        this.syncWaiting(profile, listPrompts(snap.prompts), toConnection(snap.pending_connection, false));
        conn.on('event', (ev: any) => {
          if (ev?.session_id && ev.session_id !== chat.runtimeId && ev.session_id !== chat.storedId) return;
          if (ev?.type === 'message.start') this.building.set(profile, '');
          if (ev?.type === 'message.start' || ev?.type === 'message.delta' || ev?.type === 'tool.start') this.setBusy(profile, true);
          // A bot messaging another bot: the Live view walks it over to that desk. Only who and whom; never the text.
          if (ev?.type === 'tool.start' && (ev.payload?.name ?? ev.payload?.tool_name) === 'message_agent') {
            const to = resolveTarget(ev.payload?.args?.target, this.profiles);
            if (to && to !== profile) this.emit('visit', { from: profile, to, at: Date.now() });
          }
          if (ev?.type === 'message.delta') {
            const t = ev.payload?.text ?? ev.payload?.delta ?? ev.payload?.content;
            if (typeof t === 'string') this.building.set(profile, ((this.building.get(profile) ?? '') + t).slice(0, 400));
          }
          if (ev?.type === 'message.complete') {
            const text = this.building.get(profile)?.trim();
            if (text) this.last.set(profile, { role: 'assistant', text, ts: Date.now() });
            this.building.delete(profile);
            this.lastReply.set(profile, Date.now()); this.emit('attention', profile, 'reply');
            void this.recheck(profile);
          }
          if (ev?.type === 'approval.request' || ev?.type === 'clarify.request') {
            const t = Number(ev.payload?.timeout_s);
            // First sighting starts the clock; a replay of the same prompt (after a reattach) must not restart it.
            const id = String(ev.payload?.prompt_id ?? '');
            if (id && t > 0 && !this.deadlines.has(id)) this.deadlines.set(id, Date.now() + t * 1000);
            this.emit('attention', profile, 'ask');
          }
          if (ev?.type === 'approval.cancelled') void this.recheck(profile);
          if (ev?.type === 'connection.request' || ev?.type === 'connection.update') {
            const c = toConnection(ev.payload, ev.type === 'connection.update');
            if (c && !c.settled) this.openConn.set(profile, c.opId);
            if (c?.settled && this.openConn.get(profile) === c.opId) this.openConn.delete(profile);
            if (c && ev.type === 'connection.request') this.emit('attention', profile, 'ask');
            if (c) {
              const next = new Map(this.needs.get(profile) ?? []);
              for (const [id, w] of next) if (w.kind === 'connect' && id !== c.opId) next.delete(id);
              if (c.settled) next.delete(c.opId); else next.set(c.opId, waitingConn(profile, c, next.get(c.opId)?.since));
              this.setWaiting(profile, next);
            }
          }
          let out = mapEvent(ev);
          if (out?.type === 'prompt') {
            out = { type: 'prompt', prompt: this.withDeadline(out.prompt) };
            const next = new Map(this.needs.get(profile) ?? []);
            const p = out.prompt;
            next.set(p.id, { bot: profile, id: p.id, kind: p.kind, text: p.text, since: next.get(p.id)?.since ?? Date.now(), deadlineAt: p.deadlineAt });
            this.setWaiting(profile, next);
          }
          if (out?.type === 'prompt.settled') {
            const next = new Map(this.needs.get(profile) ?? []);
            if (next.delete(out.id)) this.setWaiting(profile, next);
            this.deadlines.delete(out.id);
          }
          if (out) this.fan(profile, out);
          // tool.start also feeds the folded steps list (the `step` above keeps the one-line label).
          if (ev?.type === 'tool.start' && ev.payload?.tool_id) {
            const p = ev.payload;
            const name = String(p.name ?? p.tool_name ?? 'tool');
            this.fan(profile, { type: 'tool', id: String(p.tool_id), name, label: stepLabel(name),
              context: typeof p.context === 'string' && p.context ? argsPreview(p.context) : argsPreview(p.args ?? p.args_text ?? p.preview) });
          }
        });
        // Back after a drop: anything said meanwhile was missed, so open chats re-read history.
        if (this.attached.has(profile)) this.fan(profile, { type: 'history.changed' });
        this.attached.add(profile);
        return chat;
      })();
      p.catch(() => this.chats.delete(profile));
      this.chats.set(profile, p);
    }
    return p;
  }

  async history(profile: string) {
    const chat = await this.chat(profile);
    const snap = await chat.conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
    chat.runtimeId = snap.session_id;
    const messages = toMessages(snap.messages ?? []);
    this.named.set(profile, new Set(messages.flatMap((m) => (m.role === 'assistant' ? mediaPaths(m.text) : m.images ?? []))));
    this.noteLast(profile, messages);
    this.setBusy(profile, !!snap.running);
    const prompts = listPrompts(snap.prompts).map((p) => this.withDeadline(p));
    const connection = this.noteConn(profile, toConnection(snap.pending_connection, false));
    this.syncWaiting(profile, prompts, connection);
    return { running: !!snap.running, messages, prompts, connection };
  }

  private noteConn(profile: string, c: Connection | null) {
    if (c && !c.settled) this.openConn.set(profile, c.opId); else this.openConn.delete(profile);
    return c;
  }

  /**
   * Answer the open connector card with a fixed verb. Checked against a fresh snapshot: the op must still be
   * the open one and the target one of its rows. Connect itself is the link; Hermes sees the account land.
   */
  async connection(profile: string, opId: string, verb: 'skip' | 'continue' | 'retry', target?: string) {
    const chat = await this.chat(profile);
    const snap = await chat.conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
    const open = this.noteConn(profile, toConnection(snap.pending_connection, false));
    if (!open || open.opId !== opId) throw new RpcError(410, 'that connect request is no longer open');
    const owner = { type: 'session', session_id: snap.session_id };
    if (verb === 'continue') return chat.conn.call('connection.respond', { profile, op_id: opId, owner, result: { settled_by: 'continue' } });
    const row = open.targets.find((t) => t.name === target);
    if (!row) throw new RpcError(400, 'not one of the apps on this card');
    if (verb === 'skip') return chat.conn.call('connection.respond', { profile, op_id: opId, owner, result: { targets: [{ name: row.name, status: 'skipped' }] } });
    if (row.kind !== 'connector') throw new RpcError(400, 'open Hermes Desktop to retry this one');
    return chat.conn.call('connectors.connect', { profile, owner, connectors: [row.name], reconnect: true, ...(row.alias ? { alias: row.alias } : {}) });
  }

  private fan(profile: string, e: BotEvent) {
    for (const fn of this.subs.get(profile) ?? []) fn(e);
  }

  async subscribe(profile: string, fn: (e: BotEvent) => void): Promise<() => void> {
    await this.chat(profile);
    let set = this.subs.get(profile);
    if (!set) this.subs.set(profile, (set = new Set()));
    set.add(fn);
    return () => { set!.delete(fn); };
  }

  /** *clientId* doubles as the Hermes submission_id, so a resend after a dropped phone never runs twice. */
  async send(profile: string, text: string, clientId: string, images: { path: string; mime: string }[] = []) {
    const word = hermesCommandWord(text);
    if (word) throw new RpcError(400, findCommand(word)
      ? `/${word} is a command: pick it from the / menu (reload the page if the menu doesn't show).`
      : `Hermes would treat /${word} as a command, and bot.space doesn't run that one. Say it in words instead.`);
    const chat = await this.chat(profile);
    // An open connector card blocks the turn until its deadline; typing ends it first, as Desktop does.
    const op = this.openConn.get(profile);
    if (op) await this.connection(profile, op, 'continue').catch(() => {});
    this.last.set(profile, { role: 'user', text: text.slice(0, 400), ts: Date.now() });
    // Canonical mode: a staged image rides on the submit itself; nothing is picked up from the session queue.
    const mine = this.staged.get(profile) ?? new Set<string>();
    const attachments = images.filter((i) => mine.has(i.path)).map((i) => ({ path: i.path, mime: i.mime }));
    if (attachments.length !== images.length) throw new RpcError(400, 'an image upload expired: attach it again');
    const r = await chat.conn.call('prompt.submit', { session_id: chat.runtimeId, submission_id: clientId, text, ...(attachments.length ? { attachments } : {}) });
    for (const a of attachments) mine.delete(a.path);
    return r;
  }

  /** Real stop: interrupt with the live execution generation, then read back whether it is still running. */
  async stop(profile: string) {
    const chat = await this.chat(profile);
    const snap = await chat.conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
    if (!snap.running) return { stopped: true, wasRunning: false };
    await chat.conn.call('session.interrupt', { session_id: snap.session_id, execution_generation: snap.execution_generation });
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const after = await chat.conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
      if (!after.running) { this.setBusy(profile, false); return { stopped: true, wasRunning: true }; }
    }
    return { stopped: false, wasRunning: true };
  }

  /** Answer an approval (choice) or a question (answer). The prompt must still be open on the live snapshot. */
  async answer(profile: string, promptId: string, reply: string) {
    const chat = await this.chat(profile);
    const snap = await chat.conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
    const open = listPrompts(snap.prompts).find((p) => p.id === promptId);
    if (!open) throw new RpcError(410, 'that request is no longer open');
    const base = { session_id: snap.session_id, execution_generation: open.generation ?? snap.execution_generation, prompt_id: promptId };
    if (open.kind === 'approval') {
      if (!open.choices.includes(reply)) throw new RpcError(400, 'not one of the offered choices');
      return chat.conn.call('approval.respond', { ...base, choice: reply });
    }
    return chat.conn.call('clarify.respond', { ...base, answer: reply });
  }

  // ---- slash commands (see commands.ts for the list and routes) ----

  /** A fresh snapshot of the Bot Chat: the CAS tuple (revision, execution_generation) every mutation is fenced on. */
  private async snapshot(profile: string) {
    const chat = await this.chat(profile);
    const s = await chat.conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
    chat.runtimeId = s.session_id;
    return { chat, s };
  }

  /** Re-find the one live Bot Chat (after /new mints a fresh one) and re-attach. */
  private async rebind(profile: string) {
    const chat = await this.chat(profile);
    const rows = ((await chat.conn.call('session.list', { profile, title: 'Bot Chat', limit: 200, include_hidden: true })).sessions ?? [])
      .filter((r: any) => r.title === 'Bot Chat' && !r.archived);
    if (rows.length === 1) chat.storedId = rows[0].id;
    const s = await chat.conn.call('session.resume', { session_id: chat.storedId, source: 'desktop', profile });
    chat.runtimeId = s.session_id;
    this.fan(profile, { type: 'history.changed' });
  }

  /** Revision-fenced session.mutate, as Hermes's own clients send it (hermes_cli/gateway_mutations.py). */
  private async mutate(profile: string, operation: string, payload: Record<string, unknown> | ((s: any) => Record<string, unknown> | null), timeoutMs = 30_000) {
    const { chat, s } = await this.snapshot(profile);
    const body = typeof payload === 'function' ? payload(s) : payload;
    if (!body) return { status: 'nothing' } as any;
    return chat.conn.call('session.mutate', {
      session_id: s.session_id, request_id: randomUUID(), expected_revision: s.revision, operation, payload: body,
      ...(operation === 'rename' ? {} : { expected_generation: s.execution_generation }),
    }, timeoutMs);
  }

  /** The chat header's settings line: model, YOLO, reasoning, fast, and whether Hermes is behind. */
  async info(profile: string): Promise<ChatInfo> {
    const { chat, s } = await this.snapshot(profile);
    const [i, c] = await Promise.all([
      chat.conn.call('session.info', { session_id: s.session_id }),
      chat.conn.call('session.context_breakdown', { session_id: s.session_id }).catch(() => null), // the meter is optional
    ]);
    return { model: String(i.model ?? ''), provider: String(i.provider ?? ''), yolo: i.yolo === true,
      reasoning: String(i.reasoning_effort ?? ''), fast: i.fast === true,
      updateBehind: typeof i.update_behind === 'number' ? i.update_behind : null, context: toContext(c) };
  }

  /** Run one command from commands.ts. *name* is always a registry word (checked by the route), never free text. */
  async command(profile: string, name: string, arg: string): Promise<CommandResult> {
    const cmd = findCommand(name);
    if (!cmd) throw new RpcError(404, `/${name} is not a bot.space command`);
    if (cmd.needsArg && !arg) throw new RpcError(400, `Usage: /${cmd.name} ${cmd.args}`);
    // /title shows only: bot.space finds each bot's chat by its "Bot Chat" title, and a rename isn't proven to leave that alone.
    if (cmd.name === 'title' && arg) throw new RpcError(400, "bot.space finds each bot's chat by its title, so /title only shows it here.");
    if (cmd.route === 'slash') return this.slash(profile, cmd.name, arg);
    switch (cmd.name) {
      case 'help': return { text: helpText() };
      case 'new': {
        // Not session.mutate reset: that moves the route to a reset child while Bot Mode senders keep pinning the
        // "Bot Chat" row (tools/bot_live_delivery.py follows compressions only), so every bot-to-bot delivery is
        // refused admission_conflict (gateway/session_bot.py _deliver; measured on Hermes v0.23.1).
        // Archive (session.mutate archive: soft hide, frees the title, Desktop's per-chat Archive) and mint a fresh Bot Chat.
        const { chat, s } = await this.snapshot(profile);
        if (s.running) throw new RpcError(409, 'The bot is working. /stop it first, then /new.');
        await this.mutate(profile, 'archive', { archived: true }); // session.archive isn't served on this gateway
        await chat.conn.call('session.create', { profile, source: 'gui', title: 'Bot Chat', hidden: true, follow_profile_config: true });
        await this.rebind(profile);
        this.last.delete(profile);
        return { text: 'Started a new session. The bot keeps its memory and skills; this conversation starts empty.', refresh: true };
      }
      case 'compress': {
        const r = await this.mutate(profile, 'compress', arg ? { focus: arg } : {}, 660_000);
        if (r.status !== 'noop' && r.status !== 'preview') this.fan(profile, { type: 'history.changed' });
        return { text: compressText(r), refresh: true };
      }
      case 'undo': {
        const n = undoCount(arg);
        if (n === null) throw new RpcError(400, 'Usage: /undo [N], N a whole number');
        const r = await this.mutate(profile, 'rewind', (s) => {
          const row = rewindTarget(s.messages ?? [], n);
          return row === null ? null : { target_message_id: row };
        });
        if (r.status === 'nothing' || !r.rewound_count) return { text: 'Nothing to undo.' };
        this.fan(profile, { type: 'history.changed' });
        const removed = turnText(r.target_message?.content) ?? '';
        return { text: `Took back ${n} turn${n === 1 ? '' : 's'} (${r.rewound_count} message${r.rewound_count === 1 ? '' : 's'}).${removed ? ' Your message is back in the box.' : ''}`,
          refresh: true, restore: removed || undefined };
      }
      case 'retry': {
        const r = await this.mutate(profile, 'rewind', (s) => {
          const turns = userTurns(s.messages ?? []);
          const last = turns[turns.length - 1];
          if (!last) return null;
          if (turnText(last.content) === null) throw new RpcError(400, '/retry only resends text messages; send it again by hand.');
          return { target_message_id: last.row_id };
        });
        const text = turnText(r.target_message?.content);
        if (r.status === 'nothing' || !r.rewound_count || !text?.trim()) return { text: 'No message to retry.' };
        this.fan(profile, { type: 'history.changed' });
        await this.send(profile, text, randomUUID());
        return { sent: true, refresh: true };
      }
      case 'stop': {
        const r = await this.stop(profile);
        return { text: !r.wasRunning ? 'Nothing was running.' : r.stopped ? 'Stopped.' : 'Stop was sent but the bot is still working. Try again.' };
      }
      case 'steer': {
        const { chat, s } = await this.snapshot(profile);
        if (s.running) {
          try {
            const r = await chat.conn.call('session.steer', { session_id: s.session_id, text: arg, execution_generation: s.execution_generation });
            if (r?.status === 'queued') return { text: `Steer queued for the running turn: ${arg.slice(0, 80)}${arg.length > 80 ? '…' : ''}` };
          } catch (e: any) { if (e?.message !== 'stale_generation') throw e; }
        }
        // Nothing running (or the turn ended meanwhile): Hermes runs an idle steer as the next prompt.
        await this.send(profile, arg, randomUUID());
        return { sent: true, text: 'Nothing was running, so that went as a normal message.' };
      }
      case 'queue': {
        const { s } = await this.snapshot(profile);
        await this.send(profile, arg, randomUUID());
        return { sent: true, text: s.running ? 'Queued. It runs when the current turn finishes.' : undefined };
      }
      case 'btw': {
        const { chat, s } = await this.snapshot(profile);
        await chat.conn.call('prompt.btw', { session_id: s.session_id, text: arg });
        return { text: `Asked on the side: “${arg.slice(0, 120)}”. The answer shows up here.` };
      }
      case 'model': return { models: await this.models(profile) };
      case 'restart': case 'update': {
        const busy = (await this.bots()).filter((b) => this.busy.has(b.name)).map((b) => b.title);
        return { confirm: { op: cmd.name, busy, detail: '' } };
      }
    }
    throw new RpcError(500, `/${cmd.name} has no handler`);
  }

  /** Hermes's own handler for this session (reads and per-session settings). Only registry words reach here. */
  private async slash(profile: string, name: string, arg: string): Promise<CommandResult> {
    const { chat, s } = await this.snapshot(profile);
    let r: any;
    try {
      r = await chat.conn.call('slash.exec', { session_id: s.session_id, command: `/${name} ${arg}`.trim() }, 60_000);
    } catch (e: any) {
      if (e?.message === 'unsupported_command') throw new RpcError(400, `Hermes doesn't run /${name} from bot.space.`);
      throw e;
    }
    const text = String(r?.output ?? r?.display ?? r?.notice ?? '').trim();
    return { text: [text || `/${name} done.`, r?.warning ? `⚠️ ${r.warning}` : ''].filter(Boolean).join('\n\n') };
  }

  /** The model picker: authenticated providers and their models, plus what this chat runs now. */
  async models(profile: string): Promise<ModelChoices> {
    const { chat, s } = await this.snapshot(profile);
    const r = await chat.conn.call('model.options', { session_id: s.session_id }, 90_000);
    return {
      model: String(r.model ?? ''), provider: String(r.provider ?? ''),
      providers: ((r.providers ?? []) as any[]).filter((p) => p.authenticated !== false || p.is_current)
        .map((p) => ({ slug: String(p.slug), name: String(p.name ?? p.slug), current: !!p.is_current,
          models: ((p.models ?? []) as any[]).map(String).filter((m) => !(p.unavailable_models ?? []).includes(m)) })),
    };
  }

  /**
   * Switch this chat's model (`session.mutate model`), or make it the bot's default (`config.set model … --global`,
   * which writes the profile's config.yaml and drops the session override, as `/model --global` does).
   * A guarded model answers `confirm` (with the owner's warning); sending again with that token switches anyway.
   */
  async setModel(profile: string, v: { model: string; provider: string; global: boolean; confirm?: string | boolean }):
    Promise<{ text: string } | { confirm: string | true; message: string }> {
    if (v.global) {
      const { chat, s } = await this.snapshot(profile);
      const r = await chat.conn.call('config.set', { key: 'model', value: `${v.model} --provider ${v.provider} --global`,
        session_id: s.session_id, confirm_expensive_model: v.confirm === true }, 60_000);
      if (r?.confirm_required && v.confirm !== true) return { confirm: true, message: String(r.confirm_message || 'This model needs a confirmation.') };
      const warn = r?.warning ? `\n\n⚠️ ${r.warning}` : '';
      if (r?.deferred) return { text: `Saved as this bot's default; it applies from your next message.${warn}` };
      // Read back: a refusal can come inside an OK reply, so only say "default" once the chat shows it.
      const after = await this.info(profile);
      if (after.model !== v.model) return { text: `Hermes took the request, but this chat still runs ${after.model || 'its old model'}. The default may not have changed; check /status.${warn}` };
      return { text: `${v.model} (${v.provider}) is now this bot's default.${warn}` };
    }
    const r = await this.mutate(profile, 'model', { model: v.model, provider: v.provider,
      ...(typeof v.confirm === 'string' ? { confirm: v.confirm } : {}) });
    if (r.status === 'confirmation_required') {
      if (typeof v.confirm === 'string') return { text: `${r.confirm_message ?? ''}\n\nNot switched: the chat changed before the confirmation landed. Pick the model again.`.trim() };
      return { confirm: String(r.confirm), message: String(r.confirm_message || 'This model needs a confirmation.') };
    }
    if (r.status === 'deferred') return { text: `${r.model || v.model} applies from your next message.` };
    return { text: `Switched this chat to ${r.model || v.model}${r.provider || v.provider ? ` (${r.provider || v.provider})` : ''}.` };
  }

  /** After a gateway restart or update: reattach every Bot Chat now instead of waiting for the sweep. */
  async reattachAll() {
    for (const p of this.attached) await this.chat(p).catch(() => {});
  }

  async avatar(profile: string): Promise<{ data: Buffer; mime: string } | null> {
    await this.assertBot(profile);
    const conn = await this.conn('default');
    const res = await conn.call('profiles.get_asset', { name: profile, asset: 'avatar' }).catch(() => null);
    const raw: string | undefined = res?.data;
    if (!raw) return null;
    const m = /^data:(image\/(png|jpeg|webp));base64,(.*)$/.exec(raw);
    return m ? { data: Buffer.from(m[3], 'base64'), mime: m[1] } : { data: Buffer.from(raw, 'base64'), mime: 'image/png' };
  }

  /** Tapback semantics (Hermes): one reaction per author per message; same emoji again clears it. */
  async react(profile: string, rowId: number, emoji: string | null) {
    const chat = await this.chat(profile);
    const r = await chat.conn.call('message.react', { session_id: chat.runtimeId, row_id: rowId, emoji, author: 'user' });
    return { rowId: r.row_id, reactions: (r.reactions ?? []).map((x: any) => ({ emoji: String(x.emoji), author: String(x.author) })) };
  }

  /** A file this bot's chat named (a MEDIA line or your image), checked; null for anything else. */
  async media(profile: string, path: string) {
    if (!this.named.get(profile)?.has(path)) await this.history(profile);
    return this.named.get(profile)?.has(path) ? servable(path) : null;
  }

  /** Images queue for the bot's next turn (upload them right before prompt.submit: in canonical mode image.detach
   *  cannot reach the owner, so a queued image cannot be taken back); send() then lists them as attachments. Other files are staged and come back as an
   *  @file: ref for the prompt text. */
  async attach(profile: string, name: string, mime: string, base64: string) {
    const chat = await this.chat(profile);
    if (mime.startsWith('image/')) {
      const r = await chat.conn.call('image.attach_bytes', { session_id: chat.runtimeId, content_base64: base64, filename: name }, 60_000);
      if (!r.attached) throw new RpcError(400, r.message || 'image not attached');
      const path = r.path as string;
      if (!this.staged.has(profile)) this.staged.set(profile, new Set());
      this.staged.get(profile)!.add(path);
      return { kind: 'image' as const, name, path, mime: (r.mime as string) || mime, ref: '' };
    }
    const r = await chat.conn.call('file.attach', { session_id: chat.runtimeId, data_url: `data:${mime || 'application/octet-stream'};base64,${base64}`, name }, 60_000);
    if (!r.attached) throw new RpcError(400, 'file not attached');
    return { kind: 'file' as const, name: r.name as string, path: r.path as string, ref: r.ref_text as string };
  }


  async routines(profile: string) {
    await this.assertBot(profile);
    const conn = await this.conn(profile);
    const r = cronOk(await conn.call('cron.manage', { action: 'list', include_disabled: true, profile }));
    const full = await this.jobStore(profile);
    return ((r.jobs ?? r.rows ?? []) as any[]).map((j) => {
      const f = full.get(String(j.job_id));
      return {
        id: String(j.job_id), name: j.name || j.prompt_preview || 'Routine', schedule: j.schedule, enabled: j.enabled !== false,
        nextRun: j.next_run_at ?? null, lastRun: j.last_run_at ?? null, lastStatus: j.last_status ?? null,
        prompt: f?.prompt ?? j.prompt_preview ?? '', promptFull: typeof f?.prompt === 'string', deliver: j.deliver ?? null,
        // A pinned model/reasoning; empty = follows the bot.
        model: f?.model ?? '', provider: f?.provider ?? '', reasoning: f?.reasoning ?? '',
      };
    });
  }

  /** Each routine's full prompt and pins (cron.manage list only gives a preview). Read from the bot's own cron store. */
  private async jobStore(profile: string): Promise<Map<string, { prompt?: string; model: string; provider: string; reasoning: string }>> {
    try {
      const d = JSON.parse(await readFile(join(await this.home(profile), 'cron', 'jobs.json'), 'utf8'));
      const jobs: any[] = Array.isArray(d) ? d : Array.isArray(d?.jobs) ? d.jobs : [];
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      return new Map(jobs.filter((j) => j?.id).map((j) => [String(j.id), {
        ...(typeof j.prompt === 'string' ? { prompt: j.prompt } : {}),
        model: str(j.model), provider: str(j.provider), reasoning: str(j.reasoning_effort),
      }]));
    } catch { return new Map(); }
  }

  private async routine(profile: string, id: string) {
    const r = (await this.routines(profile)).find((x) => x.id === id);
    if (!r) throw new RpcError(404, 'no such routine');
    return r;
  }

  /** New routine. Results go to the bot's own Bot Chat (an RPC-made job has no origin chat to deliver to). */
  async addRoutine(profile: string, v: { name: string; schedule: string; prompt: string }) {
    await this.assertBot(profile);
    const conn = await this.conn(profile);
    const r = cronOk(await conn.call('cron.manage', { action: 'add', name: v.name, schedule: v.schedule, prompt: v.prompt, deliver: 'bot-chat', profile }));
    return { id: String(r.job_id ?? r.job?.job_id ?? '') };
  }

  /**
   * Edit in place with Hermes's own CLI (the RPC has no update), so the routine keeps its id, history and delivery.
   * Only changed fields are passed, a prompt is never overwritten unless its full text was loaded, and the result is read back.
   */
  async editRoutine(profile: string, id: string, v: { name: string; schedule: string; prompt: string; model?: string; provider?: string; reasoning?: string }) {
    const cur = await this.routine(profile, id);
    const args: string[] = [];
    // Pins: '' clears one (the routine follows the bot again). Model and provider travel together.
    if (v.model !== undefined && (v.model !== cur.model || (v.provider ?? '') !== cur.provider)) args.push(`--model=${v.model}`, `--provider=${v.model ? v.provider ?? '' : ''}`);
    if (v.reasoning !== undefined && v.reasoning !== cur.reasoning) args.push(`--reasoning-effort=${v.reasoning}`);
    if (v.name !== cur.name) args.push(`--name=${v.name}`);
    if (v.schedule !== cur.schedule) args.push(`--schedule=${v.schedule}`);
    if (v.prompt !== cur.prompt.trim()) {
      if (!cur.promptFull) throw new RpcError(409, "Couldn't load this routine's full instructions, so they can't be edited here. Ask the bot to change them.");
      args.push(`--prompt=${v.prompt}`);
    }
    if (!args.length) return;
    try {
      await run(this.cfg.hermesBin, ['-p', profile, 'cron', 'edit', id, ...args], { timeout: 60_000, maxBuffer: 1 << 20 });
    } catch (e: any) {
      const msg = String(e?.stderr || e?.stdout || '').split('\n').map((l) => l.trim()).filter((l) => l && !/1Password/.test(l)).pop();
      throw new RpcError(400, msg || 'Hermes could not save that routine');
    }
    const after = await this.routine(profile, id);
    if ((args.some((a) => a.startsWith('--name=')) && after.name !== v.name)
      || (args.some((a) => a.startsWith('--schedule=')) && after.schedule === cur.schedule)
      || (args.some((a) => a.startsWith('--prompt=')) && after.prompt.trim() !== v.prompt)
      || (args.some((a) => a.startsWith('--model=')) && after.model !== v.model)
      || (args.some((a) => a.startsWith('--reasoning-effort=')) && after.reasoning !== v.reasoning)) {
      throw new RpcError(400, "Hermes didn't take that change. Check the schedule and try again.");
    }
  }

  async pauseRoutine(profile: string, id: string, paused: boolean) {
    await this.routine(profile, id);
    const conn = await this.conn(profile);
    cronOk(await conn.call('cron.manage', { action: paused ? 'pause' : 'resume', name: id, profile }));
  }

  async removeRoutine(profile: string, id: string) {
    await this.routine(profile, id);
    const conn = await this.conn(profile);
    cronOk(await conn.call('cron.manage', { action: 'remove', name: id, profile }));
  }

  // ---- Connections page: hosted app accounts on this Hermes (account owner, as Desktop's Connectors page) ----

  async connections() {
    const conn = await this.conn('default');
    const [cat, acc] = await Promise.all([
      conn.call('connectors.catalog', { profile: 'default' }),
      conn.call('connectors.accounts', { profile: 'default' }),
    ]);
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const catalog: CatalogApp[] = ((cat?.connectors ?? []) as any[]).map((c) => ({
      slug: str(c.slug), name: str(c.name) || str(c.slug), description: str(c.description), category: str(c.category),
      logo: /^https:\/\//.test(str(c.logo_url)) ? str(c.logo_url) : null,
    })).filter((c) => /^[a-z0-9][a-z0-9_-]*$/.test(c.slug));
    const accounts: AppAccount[] = ((acc?.accounts ?? []) as any[]).filter((a) => !a.disabled).map((a) => ({
      id: str(a.connection_id), connector: str(a.connector), status: str(a.status), reason: a.status_reason ? str(a.status_reason) : null,
      label: str(a.label), alias: a.alias ? str(a.alias) : null, active: !!a.active,
    }));
    return { catalog, accounts };
  }

  // ---- topic threads (see threads.ts): own socket per bot, polled by the browser, never the Bot Chat ----

  private threadConns = new Map<string, Promise<Conn>>();
  private threadConn(profile: string): Promise<Conn> {
    let c = this.threadConns.get(profile);
    if (!c || (c as any).dead) {
      c = (async () => {
        await this.assertBot(profile);
        const ticket = await this.socketTicket(profile);
        const ws = this.cfg.hermesBase.replace(/^http/, 'ws');
        const conn = new Conn(`${ws}/api/ws?profile=${encodeURIComponent(profile)}&native_dial=browser`, ticket, this.cfg.hermesBase);
        conn.on('close', () => { if (this.threadConns.get(profile) === c) this.threadConns.delete(profile); });
        await conn.ready;
        return conn;
      })();
      c.catch(() => this.threadConns.delete(profile));
      this.threadConns.set(profile, c);
    }
    return c;
  }

  async threads(profile: string) {
    const conn = await this.threadConn(profile);
    // Threads are ordinary visible chats: the default list leaves archived ones out (include_hidden would bring
    // archived rows back, unmarked; measured 2026-11-24).
    const rows = ((await conn.call('session.list', { profile, limit: 200 })).sessions ?? []) as any[];
    return rows.filter((r) => isThread(r.title))
      .map((r) => ({ id: String(r.id), name: String(r.title).slice('Thread: '.length), lastActive: typeof r.last_active === 'number' ? r.last_active * 1000 : null }))
      .sort((a, b) => (b.lastActive ?? 0) - (a.lastActive ?? 0));
  }

  async createThread(profile: string, name: string) {
    const conn = await this.threadConn(profile);
    const rows = ((await conn.call('session.list', { profile, limit: 200 })).sessions ?? []) as any[];
    const t = threadTitle(name, rows.map((r) => String(r.title ?? '')));
    if ('error' in t) throw new RpcError(400, t.error);
    await conn.call('session.create', { profile, source: 'gui', title: t.title, follow_profile_config: true });
    const made = (await this.threads(profile)).find((x) => x.name === t.title.slice('Thread: '.length));
    if (!made) throw new RpcError(500, 'the thread was not created');
    return made;
  }

  /** The thread's stored session, checked to be one of this bot's threads (never its Bot Chat). */
  private async threadSnap(profile: string, id: string) {
    if (!(await this.threads(profile)).some((t) => t.id === id)) throw new RpcError(404, 'no such thread');
    const conn = await this.threadConn(profile);
    const s = await conn.call('session.resume', { session_id: id, source: 'desktop', profile });
    return { conn, s };
  }

  async threadHistory(profile: string, id: string) {
    const { s } = await this.threadSnap(profile, id);
    const messages = toMessages(s.messages ?? []);
    const known = this.named.get(profile) ?? new Set<string>();
    for (const m of messages) for (const p of m.role === 'assistant' ? mediaPaths(m.text) : m.images ?? []) known.add(p);
    this.named.set(profile, known); // so a photo sent in a thread serves like one in the Bot Chat
    return { running: !!s.running, messages, prompts: listPrompts(s.prompts) };
  }

  async threadSend(profile: string, id: string, text: string, clientId: string) {
    if (hermesCommandWord(text)) throw new RpcError(400, 'Commands only work in the main chat. Say it in words here.');
    const { conn, s } = await this.threadSnap(profile, id);
    return conn.call('prompt.submit', { session_id: s.session_id, submission_id: clientId, text });
  }

  async threadStop(profile: string, id: string) {
    const { conn, s } = await this.threadSnap(profile, id);
    if (!s.running) return { stopped: true, wasRunning: false };
    await conn.call('session.interrupt', { session_id: s.session_id, execution_generation: s.execution_generation });
    return { stopped: true, wasRunning: true };
  }

  async threadAnswer(profile: string, id: string, promptId: string, reply: string) {
    const { conn, s } = await this.threadSnap(profile, id);
    const open = listPrompts(s.prompts).find((p) => p.id === promptId);
    if (!open) throw new RpcError(410, 'that request is no longer open');
    const base = { session_id: s.session_id, execution_generation: open.generation ?? s.execution_generation, prompt_id: promptId };
    if (open.kind === 'approval') {
      if (!open.choices.includes(reply)) throw new RpcError(400, 'not one of the offered choices');
      return conn.call('approval.respond', { ...base, choice: reply });
    }
    return conn.call('clarify.respond', { ...base, answer: reply });
  }

  /** Soft-hide a thread (archive, as /new does to a Bot Chat); never a reset. */
  async archiveThread(profile: string, id: string) {
    const { conn, s } = await this.threadSnap(profile, id);
    if (s.running) throw new RpcError(409, 'The bot is working in that thread. Stop it first.');
    return conn.call('session.mutate', { session_id: s.session_id, request_id: randomUUID(), expected_revision: s.revision,
      expected_generation: s.execution_generation, operation: 'archive', payload: { archived: true } });
  }

  /** Photos and files this bot sent in chat (its MEDIA lines), newest first; only paths that still serve. */
  async made(profile: string) {
    const { messages } = await this.history(profile);
    const seen = new Set<string>();
    const out: { path: string; name: string; ts: number | null; image: boolean; size: number }[] = [];
    for (const m of [...messages].reverse()) {
      if (m.role !== 'assistant') continue;
      for (const p of mediaPaths(m.text)) {
        if (seen.has(p)) continue;
        seen.add(p);
        const f = await servable(p);
        if (f) out.push({ path: p, name: safeName(f.full), ts: m.ts, image: !!f.type, size: f.size });
      }
    }
    return out.slice(0, 200);
  }

  /** Start (or repair) one app's sign-in as the account owner; returns the vendor's https link when Hermes has one. */
  async connectApp(slug: string, connectionId?: string) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug)) throw new RpcError(400, 'unknown app');
    const conn = await this.conn('default');
    const r = await conn.call('connectors.connect', {
      profile: 'default', owner: { type: 'account' }, connectors: [slug],
      ...(connectionId ? { reconnect: true, connection_id: connectionId } : {}),
    });
    const t = ((r?.targets ?? []) as any[]).find((x) => x?.name === slug) ?? (r?.targets ?? [])[0];
    const url = typeof t?.connect_url === 'string' && /^https:\/\//i.test(t.connect_url) ? t.connect_url : null;
    return { url, state: typeof t?.state === 'string' ? t.state : null, detail: typeof t?.detail === 'string' ? t.detail : null };
  }

  // ---- group chats (Hermes hosted rooms on this gateway; addressed through the default profile's socket) ----

  async groups() {
    const conn = await this.conn('default');
    const r = await conn.call('groups.list', { limit: 100 });
    return ((r.rooms ?? []) as any[]).filter((g) => !g.disbanded_at).map(toGroup);
  }

  async createGroup(name: string, profiles: string[]) {
    const bots = await this.bots();
    const members = profiles.map((p) => {
      const b = bots.find((x) => x.name === p);
      if (!b) throw new RpcError(400, `unknown bot ${p}`);
      return { member_id: p, profile: p, handle: botSlug(b.title) || p, display_name: b.title };
    });
    if (new Set(members.map((m) => m.handle)).size !== members.length) throw new RpcError(400, 'two bots share a name');
    const conn = await this.conn('default');
    const r = await conn.call('groups.create', { room_id: `bs-${randomUUID()}`, name, members });
    return toGroup(r.room);
  }

  /** Room log after *since*, plus live driver state. Paged so a first open gets the whole room. */
  async groupLog(id: string, since: number) {
    const conn = await this.conn('default');
    const events: any[] = [];
    let cursor = since, latest = since;
    for (let i = 0; i < 20; i++) {
      const page = await conn.call('groups.log', { room_id: id, since_seq: cursor, limit: 500 });
      events.push(...(page.events ?? []));
      cursor = page.cursor ?? cursor; latest = page.latest_seq ?? latest;
      if (!page.has_more) break;
    }
    const st = await conn.call('groups.state', { room_id: id });
    return { group: toGroup(st.room), seq: Math.max(cursor, since), latest, events: events.map(toRoomEvent).filter(Boolean), status: toRoomStatus(st.driver_status) };
  }

  /** *clientId* is the event id and the thread id (one discussion per message, as Hermes's tests do), so a resend never posts twice. */
  async groupSend(id: string, text: string, clientId: string) {
    const conn = await this.conn('default');
    return conn.call('groups.send', { room_id: id, event_id: clientId, payload: { text, thread_id: clientId } });
  }

  async groupStop(id: string) { return (await this.conn('default')).call('groups.stop', { room_id: id }); }
  async groupContinue(id: string, discussionEventId: string) {
    return (await this.conn('default')).call('groups.continue', { room_id: id, discussion_event_id: discussionEventId });
  }
  async groupApprove(id: string, a: { memberId: string; taskId: string; generation: number; requestId: string; choice: 'once' | 'deny' }) {
    return (await this.conn('default')).call('groups.approve', {
      room_id: id, member_id: a.memberId, task_id: a.taskId, execution_generation: a.generation, request_id: a.requestId, choice: a.choice });
  }
  async groupRetry(id: string, a: { memberId: string; taskId: string; generation: number }) {
    return (await this.conn('default')).call('groups.retry', { room_id: id, task_id: a.taskId, member_id: a.memberId, execution_generation: a.generation });
  }

  async home(profile: string): Promise<string> {
    await this.assertBot(profile);
    if (!this.homes.has(profile)) await this.bots();
    const h = this.homes.get(profile);
    if (!h) throw new RpcError(404, 'no home for bot');
    return h;
  }

  newClientId() { return randomUUID(); }
}

/** cron.manage reports tool-level failures inside an OK reply; surface them. */
function cronOk(r: any) {
  if (r?.success === false || r?.error) throw new RpcError(400, String(r?.error || 'Hermes refused that routine change'));
  return r;
}

function toGroup(g: any) {
  return {
    id: String(g.room_id), name: String(g.name), updatedAt: (g.updated_at ?? 0) * 1000,
    members: ((g.members ?? []) as any[]).map((m) => ({ id: String(m.member_id), profile: String(m.profile ?? ''), handle: String(m.handle ?? ''), name: String(m.display_name || m.profile || '') })),
  };
}

/** The room events a person reads: messages, plus the few control events that change what they can do. */
function toRoomEvent(e: any) {
  const p = e?.payload ?? {}, ts = (e?.created_at ?? 0) * 1000;
  const base = { seq: e.seq as number, id: String(e.event_id), ts };
  switch (e?.kind) {
    case 'message.user': return { ...base, kind: 'user' as const, text: String(p.text ?? '') };
    case 'message.member': return { ...base, kind: 'member' as const, member: String(p.member_id ?? e.actor?.profile ?? ''), text: String(p.text ?? '') };
    case 'turn.failed': return { ...base, kind: 'notice' as const, member: String(p.member_id ?? ''), text: `couldn't answer${p.error ? `: ${String(p.error).slice(0, 200)}` : '.'}` };
    case 'room.activity': return { ...base, kind: 'activity' as const, status: String(p.status ?? ''), discussion: String(p.discussion_event_id ?? ''), thread: String(p.thread_id ?? '') };
    case 'room.created': return { ...base, kind: 'notice' as const, member: '', text: 'Group chat started.' };
    default: return null;
  }
}

function toRoomStatus(d: any) {
  if (!d) return { working: false, blocked: false, active: [], actions: [] };
  return {
    working: !!d.working, blocked: !!d.blocked, error: d.last_error ?? null,
    active: ((d.member_activity ?? []) as any[]).map((a) => ({ member: String(a.member_id), status: String(a.status), step: a.tool ? stepLabel(String(a.tool)) : null })),
    actions: ((d.pending_actions ?? []) as any[]).map((a) => ({
      kind: String(a.kind ?? 'retry'), member: String(a.member_id ?? ''), taskId: String(a.task_id ?? ''),
      generation: typeof a.execution_generation === 'number' ? a.execution_generation : null, requestId: a.request_id ? String(a.request_id) : null,
      text: a.approval ? String(a.approval.description || 'Approve this action?') : '', detail: a.approval ? String(a.approval.command ?? '') : '',
    })),
  };
}

// Field names follow Hermes's own terminal chat view (hermes_cli/gateway_chat_view.py, v0.23.1).
function mapEvent(ev: any): BotEvent | null {
  const p = ev?.payload ?? {};
  switch (ev?.type) {
    case 'message.delta': {
      const text = p.text ?? p.delta ?? p.content;
      return typeof text === 'string' && text ? { type: 'delta', text } : null;
    }
    case 'message.start': return { type: 'working', running: true };
    case 'message.complete': return { type: 'complete' };
    case 'tool.start': return { type: 'step', label: stepLabel(p.tool_name ?? p.name ?? '') };
    // Edits show from history once the turn ends (inline_diff is terminal-rendered text).
    case 'tool.complete': return p.tool_id ? { type: 'tool.done', id: String(p.tool_id), secs: typeof p.duration_s === 'number' ? p.duration_s : null } : null;
    case 'reasoning.delta': case 'thinking.delta': {
      const text = p.text ?? p.delta ?? p.content;
      return typeof text === 'string' && text ? { type: 'thought', text } : null;
    }
    case 'subagent.start': case 'subagent.complete': return {
      type: 'agent', id: String(p.subagent_id ?? p.delegation_id ?? `${p.goal}:${p.task_index}`), goal: String(p.goal ?? '').slice(0, 300),
      status: ev.type === 'subagent.start' ? 'running' : String(p.status ?? 'done') };
    case 'approval.request': case 'clarify.request': {
      const prompt = toPrompt({ ...p, kind: ev.type.startsWith('approval') ? 'approval' : 'clarify' });
      return prompt ? { type: 'prompt', prompt } : null;
    }
    case 'approval.settled': case 'clarify.settled': return { type: 'prompt.settled', id: String(p.prompt_id) };
    case 'connection.request': case 'connection.update': {
      const connection = toConnection(p, ev.type === 'connection.update');
      return connection ? { type: 'connection', connection } : null;
    }
    case 'btw.complete': return { type: 'aside', title: `btw: ${String(p.question ?? '').slice(0, 120)}`, text: String(p.text ?? '') };
    default: return null;
  }
}

/** `connection.request` / `connection.update` / `pending_connection` → a card. Directory cards (no targets) are left to Desktop. */
export function toConnection(p: any, update: boolean): Connection | null {
  if (!p?.op_id || !Array.isArray(p.targets) || !p.targets.length) return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    opId: String(p.op_id), seq: Number(p.seq) || 0, deadlineAt: Number(p.deadline_at) * 1000 || 0,
    settled: update ? !!p.settled : false,
    targets: p.targets.map((t: any) => ({
      name: str(t.name), kind: str(t.kind), action: str(t.action), state: str(t.state), alias: t.alias ? str(t.alias) : null,
      // Only an https link is ever a button.
      connectUrl: typeof t.connect_url === 'string' && /^https:\/\//i.test(t.connect_url) ? t.connect_url : null,
      detail: str(t.detail), instructions: str(t.instructions),
    })),
  };
}

function toPrompt(p: any): Prompt | null {
  if (!p?.prompt_id) return null;
  const kind = p.kind === 'clarify' || p.kind === 'approval' ? p.kind : ('question' in p ? 'clarify' : 'approval');
  return {
    id: String(p.prompt_id), kind,
    text: String(kind === 'approval' ? (p.description || 'Approve this action?') : (p.question || '')),
    detail: kind === 'approval' ? String(p.command ?? '') : '',
    choices: Array.isArray(p.choices) ? p.choices.map(String) : [],
    multi: !!p.multi_select,
    generation: typeof p.execution_generation === 'number' ? p.execution_generation : null,
    deadlineAt: null,
  };
}

function waitingConn(bot: string, c: Connection, since?: number): Waiting {
  const names = [...new Set(c.targets.map((t) => t.name))];
  return { bot, id: c.opId, kind: 'connect', text: names.join(', '), since: since ?? Date.now(), deadlineAt: c.deadlineAt || null };
}

/** Snapshot `prompts` may be a list or an id-keyed map; normalise. */
function listPrompts(raw: unknown): Prompt[] {
  const rows = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : [];
  return rows.map(toPrompt).filter((x): x is Prompt => !!x);
}


const CRON_OUTPUT = /^\s*\[Cronjob "([^"\]]{1,120})" output[^\]]*\]\s*/;
// Hermes Bot Mode stamps the sender on a bot-to-bot delivery (tools/bot_live_delivery.py).
const BOT_MESSAGE = /^\s*Message from 🤖 ([^\n()]{1,60}?) \(@[\w-]{1,64}\):\s*/u;
const DELEGATION = /^\s*\[ASYNC DELEGATION (BATCH )?COMPLETE/;
const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function toMessages(rows: any[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  // Tool calls and thinking between two visible rows fold into one "N steps" row before the next one.
  const steps = new StepsCollector();
  const flush = () => {
    const s = steps.take();
    if (s) out.push({ id: `steps${out.length}`, rowId: null, role: 'steps', text: '', ts: s.ts, reactions: [], steps: s.steps });
  };
  for (const m of rows) {
    const ts = typeof m.timestamp === 'number' ? m.timestamp * 1000 : null;
    if (m.role === 'tool') { steps.tool(m, ts); continue; }
    const text = typeof m.content === 'string' ? m.content : Array.isArray(m.content)
      ? m.content.filter((x: any) => x?.type === 'text').map((x: any) => x.text).join('\n') : '';
    if (m.role === 'assistant' && m.display_kind !== 'hidden') steps.assistant(m, ts);
    if (!text.trim() || m.display_kind === 'hidden') continue;
    flush();
    const row = typeof m.row_id === 'number' ? m.row_id : typeof m.id === 'number' ? m.id : null;
    const id = String(row ?? m.message_uid ?? out.length);
    const meta = typeof m.display_metadata === 'object' && m.display_metadata ? m.display_metadata : {};
    const reactions = Array.isArray(meta.reactions)
      ? meta.reactions.filter((r: any) => r && typeof r.emoji === 'string').map((r: any) => ({ emoji: r.emoji, author: String(r.author ?? 'user') }))
      : [];
    // A /compress handoff summary (Hermes agent/context_compressor.py SUMMARY_PREFIX / _SUMMARY_END_MARKER) is for the
    // model, not for reading: one short notice where it sits.
    if (/^\s*\[CONTEXT (COMPACTION|SUMMARY)/.test(text) || text.includes('--- END OF CONTEXT SUMMARY')) {
      out.push({ id, rowId: null, role: 'notice', text: 'Earlier messages were compressed into a summary for the bot.', ts, reactions: [] });
      continue;
    }
    // Background results Hermes hands the bot as a user turn (that's how it wakes the bot): not the user talking.
    // One line from Hermes's own display_text; the full result opens on tap.
    const label = typeof meta.display_text === 'string' ? meta.display_text.trim() : '';
    if (m.role === 'user' && (m.display_kind === 'async_delegation_complete' || DELEGATION.test(text))) {
      const what = label.replace(/^Subagent Task Completed:\s*/i, '');
      out.push({ id, rowId: null, role: 'notice', text: what ? `Background task done: ${short(what)}` : 'A background task finished.', detail: text.trim(), ts, reactions: [] });
    } else if (m.role === 'user' && m.display_kind === 'process_complete') {
      out.push({ id, rowId: null, role: 'notice', text: label ? short(label) : 'A background job finished. The bot reads its result on its next turn.', detail: text.trim(), ts, reactions: [] });
    } else if (m.role === 'user' && BOT_MESSAGE.test(text)) {
      const from = BOT_MESSAGE.exec(text)![1].trim();
      out.push({ id, rowId: row, role: 'assistant', from, text: text.replace(BOT_MESSAGE, '').trim(), ts, reactions });
    } else if (m.role === 'user' && m.display_kind === 'steer') {
      // A /steer lands wrapped in Hermes's out-of-band markers; show just what was said.
      const inner = /\[OUT-OF-BAND USER MESSAGE[^\]]*\]\s*([\s\S]*?)\s*\[\/OUT-OF-BAND USER MESSAGE\]/.exec(text)?.[1] ?? text;
      out.push({ id, rowId: row, role: 'user', text: `↪ Steer: ${inner.trim()}`, ts, reactions });
    } else if (m.role === 'user' && CRON_OUTPUT.test(text)) {
      // A routine's report, injected into the Bot Chat as a message (deliver: bot-chat). It isn't the user talking:
      // show it on the bot's side, formatted, under the routine's name.
      const name = CRON_OUTPUT.exec(text)![1];
      out.push({ id, rowId: row, role: 'assistant', text: `**Routine: ${name}**\n\n${text.replace(CRON_OUTPUT, '').trim()}`, ts, reactions });
    } else if (m.role === 'user') {
      // An image turn comes back with Hermes's [Image attached at: …] markers: show the caption and the images.
      const u = splitUserImages(text);
      out.push({ id, rowId: row, role: 'user', text: u.text, ts, reactions, ...(u.images.length ? { images: u.images } : {}) });
    } else if (m.role === 'assistant') {
      // [SILENT] is the bot choosing not to reply (Hermes's other chat apps send nothing for it).
      if (text.trim() === '[SILENT]') continue;
      out.push({ id, rowId: row, role: m.role, text, ts, reactions });
    }
  }
  flush();
  return out;
}

/** Profile name for a new bot: lowercase letters, digits and dashes, as Hermes profile names allow. */
export function botSlug(title: string): string {
  return title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
}

/** session.context_breakdown → the composer's meter. Real figures (provider usage) when Hermes has the window size;
 * otherwise its own estimate of the prompt, with no percentage (measured on Hermes v0.23.2: some models answer max 0). */
export function toContext(c: any): Context | null {
  if (!c || typeof c !== 'object') return null;
  const max = Number(c.context_max) || 0, used = Number(c.context_used) || 0, est = Number(c.estimated_total) || 0;
  if (max > 0 && used > 0) return { used, max, pct: Math.min(100, Math.round((used / max) * 100)), estimated: c.context_estimated === true };
  if (est > 0) return { used: est, max: 0, pct: 0, estimated: true };
  return null;
}
