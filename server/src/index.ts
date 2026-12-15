// bot.space server: runs on the Hermes machine on loopback, behind Tailscale Serve.
// The browser talks only to this narrow API; the Hermes credential never leaves the server.
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { loadConfig } from './config.js';
import { LoginLimiter, Sessions, sameEmail, verifyPassword } from './auth.js';
import { Hermes, type BotEvent } from './hermes.js';
import { getBrief, listBriefs, saveBrief } from './briefs.js';
import { Seen } from './seen.js';
import { Push } from './push.js';
import { answersRoutine, cli, isJobId, Mutes, parseRuns, RunNowJobs } from './routines.js';
import { Asks, Schedule, Tokens } from './voice.js';
import { AREAS, listFiles, open, resolveFile, type Area } from './library.js';
import { basename } from 'node:path';
import { COMMANDS, findCommand } from './commands.js';
import { parseUsage } from './usage.js';
import { MonthlyUsage, monthlyLines } from './monthly.js';
import { safeName } from './media.js';
import { System, type SystemOp } from './system.js';
import { readIncidents } from './live.js';
import { installSkills } from './skills.js';

const cfg = loadConfig();
if (!cfg.email || !cfg.passwordHash) {
  console.error('No sign-in set. Run `npm run set-password -w server` on this machine first.');
  process.exit(1);
}

const COOKIE = 'bs_session';
const sessions = new Sessions(cfg.sessionTtlMs, cfg.sessionsFile);
const limiter = new LoginLimiter();
const hermes = new Hermes(cfg);
const seen = new Seen(cfg.seenFile);
const mutes = new Mutes(join(dirname(cfg.seenFile), 'muted-routines.json'));
const runNow = new RunNowJobs(cfg.hermesBin);
const tokens = new Tokens(join(homedir(), '.hermes', '.env'));
const asks = new Asks({
  busy: (bot) => hermes.working().includes(bot),
  waitingText: (bot) => hermes.waiting().find((w) => w.bot === bot)?.text ?? null,
  send: (bot, text, clientId) => hermes.send(bot, text, clientId),
  history: (bot) => hermes.history(bot),
});
const schedule = new Schedule(join(dirname(cfg.seenFile), 'calls.json'));
// VAPID subject is generic on purpose: it goes to the push service, which needn't learn the tailnet name.
const push = new Push(cfg.pushKeyFile, cfg.pushSubsFile, 'https://bot.space.invalid');
const system = new System(cfg.hermesBin, (job) => {
  app.log.info({ op: job.op, state: job.state }, 'system job finished');
  // The gateway is back (or not): reattach every Bot Chat now rather than at the next sweep.
  void hermes.reattachAll();
});
const app = Fastify({ logger: { level: 'info', redact: ['req.headers.cookie', 'req.headers.authorization'] }, trustProxy: '127.0.0.1' });

await app.register(cookie);
await app.register(websocket, { options: { maxPayload: 256 * 1024 } });

app.addHook('onSend', async (_req, reply, payload) => {
  reply.header('Cache-Control', 'no-store');
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; connect-src 'self' wss://generativelanguage.googleapis.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  return payload;
});

/** Mutations and the socket must come from our own page. Same-origin check against Host, or the configured public origin. */
function originOk(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  if (cfg.publicOrigin && origin === cfg.publicOrigin) return true;
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  return origin === `https://${host}` || origin === `http://${host}`;
}

function signedIn(req: FastifyRequest) { return sessions.valid(req.cookies[COOKIE]); }

async function guard(req: FastifyRequest, reply: FastifyReply) {
  if (!signedIn(req)) return reply.code(401).send({ error: 'signed out' });
  if (req.method !== 'GET' && !originOk(req)) return reply.code(403).send({ error: 'bad origin' });
}

const BOT = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SHAPES = ['circle', 'squircle', 'pill', 'triangle', 'hexagon', 'cloud', 'drop'];
const ROOM = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CLIENT_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
function roomParam(req: FastifyRequest, reply: FastifyReply): string | null {
  const id = (req.params as { id?: string }).id ?? '';
  if (!ROOM.test(id)) { reply.code(404).send({ error: 'unknown group chat' }); return null; }
  return id;
}
/** Routine fields as the edit form sends them. */
const REASONING = new Set(['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
function routineBody(body: any): { name: string; schedule: string; prompt: string; model?: string; provider?: string; reasoning?: string } | string {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const schedule = typeof body?.schedule === 'string' ? body.schedule.trim() : '';
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
  if (!name || name.length > 80) return 'name: 1 to 80 characters';
  if (!schedule || schedule.length > 100 || /[\n\r]/.test(schedule)) return 'pick when it runs';
  if (!prompt || prompt.length > 8000) return 'say what it should do (up to 8000 characters)';
  const pins: { model?: string; provider?: string; reasoning?: string } = {};
  for (const k of ['model', 'provider'] as const) {
    if (body?.[k] === undefined) continue;
    if (typeof body[k] !== 'string' || !/^[\w./:@+-]{0,120}$/.test(body[k])) return `${k}: not a model name`;
    pins[k] = body[k];
  }
  if (body?.reasoning !== undefined) {
    if (typeof body.reasoning !== 'string' || !REASONING.has(body.reasoning)) return 'reasoning: pick a level';
    pins.reasoning = body.reasoning;
  }
  return { name, schedule, prompt, ...pins };
}
function botParam(req: FastifyRequest, reply: FastifyReply): string | null {
  const bot = (req.params as { bot?: string }).bot ?? '';
  if (!BOT.test(bot)) { reply.code(404).send({ error: 'unknown bot' }); return null; }
  return bot;
}

/** Hermes refusal codes in words the user can act on. */
const HERMES_WORDS: Record<string, string> = {
  session_busy: 'The bot is working right now. Stop it first, or try again when it finishes.',
  revision_conflict: 'The chat changed while that was happening. Try again.',
  stale_generation: 'The turn moved on while that was happening. Try again.',
  nothing_to_compress: 'Nothing to compress yet.',
  runtime_coordination_required: 'Hermes could not reset this chat (no runtime policy).',
  // Measured on Hermes v0.23.1: model.options lists anthropic/gemini as authenticated, but switch_model says
  // "Anthropic is not connected: no API key or login was found" for that profile.
  model_resolution_failed: "Hermes couldn't switch this bot to that model. Usually its provider isn't connected for this bot (no API key or login on the server); models from the bot's current provider work.",
  permission_denied: 'Hermes refused that for this chat.',
};
function hermesWords(m: string) { return HERMES_WORDS[m] ?? m; }

function fail(reply: FastifyReply, e: any) {
  if (e?.message === 'admission_conflict') return reply.code(409).send({ error: 'That message id was already used for different text.' });
  const code = typeof e?.code === 'number' && e.code >= 400 && e.code < 600 ? e.code : 502;
  app.log.warn({ err: e?.message }, 'hermes call failed');
  return reply.code(code).send({ error: code === 502 ? 'Hermes did not answer' : e.message });
}

// ---- sign-in ----
app.post('/api/login', async (req, reply) => {
  if (!originOk(req)) return reply.code(403).send({ error: 'bad origin' });
  const key = req.ip;
  if (limiter.blocked(key)) return reply.code(429).send({ error: 'Too many tries. Wait 15 minutes.' });
  const { email = '', password = '' } = (req.body ?? {}) as { email?: string; password?: string };
  const shaped = typeof email === 'string' && typeof password === 'string' && password.length <= 1024;
  const emailOk = shaped && sameEmail(email, cfg.email);
  const pwOk = shaped && verifyPassword(password, cfg.passwordHash);
  if (!emailOk || !pwOk) {
    limiter.fail(key);
    // Which part failed, never the values: lets the user tell a wrong email from a wrong password.
    req.log.warn({ shaped, emailOk, pwOk }, 'login refused');
    return reply.code(401).send({ error: 'Wrong email or password.' });
  }
  limiter.clear(key);
  reply.setCookie(COOKIE, sessions.create(), {
    httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: Math.floor(cfg.sessionTtlMs / 1000),
  });
  return { ok: true };
});

app.post('/api/logout', async (req, reply) => {
  if (!originOk(req)) return reply.code(403).send({ error: 'bad origin' });
  sessions.revoke(req.cookies[COOKIE]);
  reply.clearCookie(COOKIE, { path: '/' });
  return { ok: true };
});

app.get('/api/me', async (req) => ({ signedIn: signedIn(req) }));
// What's live: the commit deploy.sh stamped (compare with GitHub). Absent in dev.
// Plan limits for Settings: Hermes's read-only /usage, run on the default bot's chat (the limits are account-wide).
// Providers with no plan limits (Gemini) get this month's totals across all bots instead.
const monthly = new MonthlyUsage(cfg.hermesHome, join(dirname(cfg.seenFile), 'usage-month.json'));
const readMonthly = () => { try { return monthly.read(); } catch (e) { app.log.warn({ err: e }, 'monthly usage'); return null; } };
setInterval(readMonthly, 3600_000).unref(); // keeps the month-start baseline within an hour of the 1st
readMonthly();
app.get('/api/usage', { preHandler: guard }, async (_req, reply) => {
  try {
    const r: any = await hermes.command('default', 'usage', '');
    const u = parseUsage(typeof r?.text === 'string' ? r.text : '');
    if (u.limits.length || u.other.length) return u;
    const m = readMonthly();
    return m ? { limits: [], ...monthlyLines(m) } : u;
  } catch (e) { return fail(reply, e); }
});

app.get('/api/version', { preHandler: guard }, async () => {
  try { return JSON.parse(await readFile(join(import.meta.dirname, '..', '..', 'version.json'), 'utf8')); }
  catch { return { commit: null }; }
});

// ---- bots ----
app.get('/api/bots', { preHandler: guard }, async (_req, reply) => {
  try {
    const bots = (await hermes.bots()).map(({ lastReply, ...b }) => ({ ...b, unread: !!lastReply && lastReply > seen.get(`bot:${b.name}`) }));
    return { bots };
  } catch (e) { return fail(reply, e); }
});

app.post('/api/bots/:bot/seen', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  seen.mark(`bot:${bot}`);
  return { ok: true };
});

app.post('/api/bots', { preHandler: guard }, async (req, reply) => {
  const { title, description, shape, color } = (req.body ?? {}) as { title?: unknown; description?: unknown; shape?: unknown; color?: unknown };
  if (shape !== undefined && !(typeof shape === 'string' && SHAPES.includes(shape))) return reply.code(400).send({ error: 'unknown shape' });
  if (color !== undefined && !(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))) return reply.code(400).send({ error: 'colour must be #rrggbb' });
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 40) return reply.code(400).send({ error: 'name: 1 to 40 characters' });
  if (description !== undefined && (typeof description !== 'string' || description.length > 400)) return reply.code(400).send({ error: 'description: up to 400 characters' });
  try {
    const name = await hermes.createBot(title.trim(), ((description as string) ?? '').trim(), { shape: shape as string | undefined, color: color as string | undefined });
    req.log.info({ bot: name }, 'bot created');
    await syncSkills();
    return { name };
  } catch (e: any) {
    // Hermes refusals (e.g. a reserved name) are worth showing; transport failures stay generic.
    if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 5000) return reply.code(400).send({ error: e.message });
    return fail(reply, e);
  }
});

// A bot's look: tap its face in the bot panel.
app.put('/api/bots/:bot/look', { preHandler: guard }, async (req, reply) => {
  const { bot } = req.params as { bot: string };
  const { shape, color } = (req.body ?? {}) as { shape?: unknown; color?: unknown };
  if (shape === undefined && color === undefined) return reply.code(400).send({ error: 'pick a face or a colour' });
  if (shape !== undefined && !(typeof shape === 'string' && SHAPES.includes(shape))) return reply.code(400).send({ error: 'unknown shape' });
  if (color !== undefined && !(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))) return reply.code(400).send({ error: 'colour must be #rrggbb' });
  try {
    await hermes.setLook(bot, { shape: shape as string | undefined, color: color as string | undefined });
    req.log.info({ bot }, 'bot look changed');
    return { ok: true };
  } catch (e: any) {
    if (typeof e?.code === 'number' && e.code >= 400 && e.code < 5000) return reply.code(e.code < 500 ? e.code : 400).send({ error: e.message });
    return fail(reply, e);
  }
});

// ---- briefs ----
app.post('/api/briefs', { preHandler: guard, bodyLimit: 1024 * 1024 }, async (req, reply) => {
  const { bot, title, summary, body, written } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof bot !== 'string' || !BOT.test(bot) || typeof title !== 'string' || typeof summary !== 'string' || typeof body !== 'string') {
    return reply.code(400).send({ error: 'bad brief' });
  }
  try {
    await hermes.assertBot(bot);
    return { id: await saveBrief(cfg.briefsDir, { bot, title, summary, body, written: typeof written === 'number' ? written : undefined }) };
  } catch (e: any) {
    if (/^brief /.test(e?.message ?? '')) return reply.code(400).send({ error: e.message });
    return fail(reply, e);
  }
});

// One shelf per bot: its saved briefs plus every photo or file it sent in chat (MEDIA lines), newest first.
app.get('/api/bots/:bot/shelf', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try {
    const [briefs, made] = await Promise.all([listBriefs(cfg.briefsDir, bot), hermes.made(bot)]);
    return { briefs, made };
  } catch (e) { return fail(reply, e); }
});

app.get('/api/briefs/:id', { preHandler: guard }, async (req, reply) => {
  const brief = await getBrief(cfg.briefsDir, (req.params as { id: string }).id);
  if (!brief) return reply.code(404).send({ error: 'no such brief' });
  const bot = (await hermes.bots().catch(() => [])).find((b) => b.name === brief.bot);
  return { ...brief, botTitle: bot?.title ?? brief.bot };
});

app.get('/api/bots/:bot/history', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try { return await hermes.history(bot); } catch (e) { return fail(reply, e); }
});

app.get('/api/bots/:bot/avatar', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try {
    const a = await hermes.avatar(bot);
    if (!a) return reply.code(404).send({ error: 'no avatar' });
    return reply.type(a.mime).send(a.data);
  } catch (e) { return fail(reply, e); }
});

app.post('/api/bots/:bot/send', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { text, clientId, images } = (req.body ?? {}) as { text?: unknown; clientId?: unknown; images?: unknown };
  if (typeof text !== 'string' || !text.trim() || text.length > 32_000) return reply.code(400).send({ error: 'empty or too long' });
  if (typeof clientId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(clientId)) return reply.code(400).send({ error: 'bad clientId' });
  const imgs = images ?? [];
  if (!Array.isArray(imgs) || imgs.length > 20 || !imgs.every((i) => i && typeof i.path === 'string' && typeof i.mime === 'string' && i.mime.startsWith('image/')))
    return reply.code(400).send({ error: 'bad images' });
  try { return await hermes.send(bot, text, clientId, imgs.map((i) => ({ path: i.path, mime: i.mime }))); } catch (e) { return fail(reply, e); }
});

// ---- slash commands ----
app.get('/api/commands', { preHandler: guard }, async () => ({
  commands: COMMANDS.map(({ name, aliases, args, desc, group, needsArg }) => ({ name, aliases, args, desc, group, needsArg: !!needsArg })),
}));

app.get('/api/bots/:bot/info', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try { return await hermes.info(bot); } catch (e) { return fail(reply, e); }
});

app.post('/api/bots/:bot/command', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { name, arg = '' } = (req.body ?? {}) as { name?: unknown; arg?: unknown };
  if (typeof name !== 'string' || !findCommand(name)) return reply.code(404).send({ error: 'not a bot.space command' });
  if (typeof arg !== 'string' || arg.length > 8000 || /[\0]/.test(arg)) return reply.code(400).send({ error: 'bad argument' });
  try {
    const r = await hermes.command(bot, findCommand(name)!.name, arg.trim());
    req.log.info({ bot, command: findCommand(name)!.name }, 'command');
    return r;
  } catch (e: any) {
    // Hermes refusals (session_busy, revision_conflict, nothing_to_compress, …) are worth showing as-is.
    if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 6000) return reply.code(400).send({ error: hermesWords(e.message) });
    return fail(reply, e);
  }
});

const MODEL_WORD = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
app.post('/api/bots/:bot/model', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { model, provider, global, confirm } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof model !== 'string' || !MODEL_WORD.test(model) || typeof provider !== 'string' || !MODEL_WORD.test(provider))
    return reply.code(400).send({ error: 'pick a model' });
  if (confirm !== undefined && confirm !== true && !(typeof confirm === 'string' && confirm.length < 512)) return reply.code(400).send({ error: 'bad confirmation' });
  try {
    const r = await hermes.setModel(bot, { model, provider, global: global === true, confirm: confirm as string | boolean | undefined });
    req.log.info({ bot, model, provider, global: global === true }, 'model change');
    return r;
  } catch (e: any) {
    if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 6000) return reply.code(400).send({ error: hermesWords(e.message) });
    return fail(reply, e);
  }
});

// ---- /restart and /update: one job at a time, the browser polls it ----
// Live view: the days-since-last-incident sign (any gateway restart resets it).
app.get('/api/live', { preHandler: guard }, async () => ({ incidents: await readIncidents(cfg.gatewayStarts) }));

app.get('/api/system', { preHandler: guard }, async () => ({ job: system.job }));
app.get('/api/system/update-check', { preHandler: guard }, async () => ({ text: await system.check() }));
app.post('/api/system/:op', { preHandler: guard }, async (req, reply) => {
  const op = (req.params as { op: string }).op as SystemOp;
  if (op !== 'restart' && op !== 'restart-interrupt' && op !== 'update') return reply.code(404).send({ error: 'not found' });
  try {
    const job = system.start(op);
    req.log.info({ op }, 'system job started');
    return { job };
  } catch (e: any) { return reply.code(e?.code === 409 ? 409 : 500).send({ error: e.message }); }
});

app.post('/api/bots/:bot/stop', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try { return await hermes.stop(bot); } catch (e) { return fail(reply, e); }
});

app.post('/api/bots/:bot/answer', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { promptId, reply: text } = (req.body ?? {}) as { promptId?: unknown; reply?: unknown };
  if (typeof promptId !== 'string' || typeof text !== 'string' || text.length > 8000) return reply.code(400).send({ error: 'bad answer' });
  try { await hermes.answer(bot, promptId, text); return { ok: true }; } catch (e) { return fail(reply, e); }
});


app.post('/api/bots/:bot/connection', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { opId, verb, target } = (req.body ?? {}) as { opId?: unknown; verb?: unknown; target?: unknown };
  if (typeof opId !== 'string' || !['skip', 'continue', 'retry'].includes(verb as string)
      || (target !== undefined && typeof target !== 'string')) return reply.code(400).send({ error: 'bad connection answer' });
  try { await hermes.connection(bot, opId, verb as 'skip' | 'continue' | 'retry', target as string | undefined); return { ok: true }; }
  catch (e) { return fail(reply, e); }
});

// ---- topic threads (extra chats per bot; see threads.ts) ----
const THREAD = /^[A-Za-z0-9_-]{1,128}$/;
const threadRoute = (fn: (bot: string, id: string, body: Record<string, unknown>) => Promise<unknown>) =>
  async (req: any, reply: any) => {
    const bot = botParam(req, reply); if (!bot) return;
    const id = String(req.params.id ?? '');
    if (!THREAD.test(id)) return reply.code(400).send({ error: 'bad thread' });
    try { return await fn(bot, id, (req.body ?? {}) as Record<string, unknown>); }
    catch (e: any) {
      if (typeof e?.code === 'number' && e.code >= 400 && e.code < 600 && !(e.code >= 4000)) return reply.code(e.code).send({ error: e.message });
      if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 6000) return reply.code(400).send({ error: hermesWords(e.message) });
      return fail(reply, e);
    }
  };
app.get('/api/bots/:bot/threads', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try { return { threads: await hermes.threads(bot) }; } catch (e) { return fail(reply, e); }
});
app.post('/api/bots/:bot/threads', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { name } = (req.body ?? {}) as { name?: unknown };
  if (typeof name !== 'string') return reply.code(400).send({ error: 'bad name' });
  try { return await hermes.createThread(bot, name); }
  catch (e: any) { if (e?.code === 400) return reply.code(400).send({ error: e.message }); return fail(reply, e); }
});
app.get('/api/bots/:bot/threads/:id', { preHandler: guard }, threadRoute((bot, id) => hermes.threadHistory(bot, id)));
app.post('/api/bots/:bot/threads/:id/send', { preHandler: guard }, threadRoute((bot, id, b) => {
  if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > 32_000 || typeof b.clientId !== 'string' || !/^[\w-]{8,64}$/.test(b.clientId))
    throw Object.assign(new Error('bad message'), { code: 400 });
  return hermes.threadSend(bot, id, b.text, b.clientId);
}));
app.post('/api/bots/:bot/threads/:id/stop', { preHandler: guard }, threadRoute((bot, id) => hermes.threadStop(bot, id)));
app.post('/api/bots/:bot/threads/:id/answer', { preHandler: guard }, threadRoute((bot, id, b) => {
  if (typeof b.promptId !== 'string' || typeof b.text !== 'string' || b.text.length > 8000) throw Object.assign(new Error('bad answer'), { code: 400 });
  return hermes.threadAnswer(bot, id, b.promptId, b.text);
}));
app.post('/api/bots/:bot/threads/:id/archive', { preHandler: guard }, threadRoute((bot, id) => hermes.archiveThread(bot, id)));

// ---- Connections page ----
app.get('/api/connections', { preHandler: guard }, async (_req, reply) => {
  try { return await hermes.connections(); } catch (e) { return fail(reply, e); }
});
app.post('/api/connections/connect', { preHandler: guard }, async (req, reply) => {
  const { slug, connectionId } = (req.body ?? {}) as { slug?: unknown; connectionId?: unknown };
  if (typeof slug !== 'string' || slug.length > 80 || (connectionId !== undefined && (typeof connectionId !== 'string' || connectionId.length > 200)))
    return reply.code(400).send({ error: 'bad request' });
  try { return await hermes.connectApp(slug, connectionId as string | undefined); }
  catch (e: any) {
    if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 5000) return reply.code(400).send({ error: hermesWords(e.message) });
    return fail(reply, e);
  }
});

app.post('/api/bots/:bot/react', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { rowId, emoji } = (req.body ?? {}) as { rowId?: unknown; emoji?: unknown };
  if (typeof rowId !== 'number' || !Number.isInteger(rowId) || (emoji !== null && (typeof emoji !== 'string' || emoji.length > 16))) {
    return reply.code(400).send({ error: 'bad reaction' });
  }
  try { return await hermes.react(bot, rowId, emoji as string | null); } catch (e) { return fail(reply, e); }
});

// Uploads arrive base64 in JSON (25 MB file → ~34 MB body).
app.post('/api/bots/:bot/attach', { preHandler: guard, bodyLimit: 36 * 1024 * 1024 }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { name, mime, data } = (req.body ?? {}) as { name?: unknown; mime?: unknown; data?: unknown };
  if (typeof name !== 'string' || !name || name.length > 200 || typeof mime !== 'string' || mime.length > 100
    || typeof data !== 'string' || !data || !/^[A-Za-z0-9+/=]+$/.test(data.slice(0, 1000))) {
    return reply.code(400).send({ error: 'bad upload' });
  }
  if (data.length > 34 * 1024 * 1024) return reply.code(413).send({ error: 'Files up to 25 MB.' });
  try { return await hermes.attach(bot, basename(name), mime, data); } catch (e) { return fail(reply, e); }
});


app.get('/api/bots/:bot/routines', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try {
    const routines = (await hermes.routines(bot)).map((r) => ({ ...r, muted: mutes.has(bot, r.id), run: runNow.get(bot, r.id) }));
    return { routines };
  } catch (e) { return fail(reply, e); }
});

// Models a routine can be pinned to: the bot's own provider only (others may list but not be connected for it).
app.get('/api/bots/:bot/routine-models', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try {
    const c = await hermes.models(bot);
    const p = c.providers.find((x) => x.current) ?? c.providers.find((x) => x.slug === c.provider);
    return { model: c.model, provider: p?.slug ?? c.provider, models: p?.models ?? [] };
  } catch (e) { return fail(reply, e); }
});

app.get('/api/bots/:bot/routines/:rid/runs', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { rid } = req.params as { rid: string };
  if (!isJobId(rid)) return reply.code(404).send({ error: 'no such routine' });
  try { return { runs: parseRuns(await cli(cfg.hermesBin, ['-p', bot, 'cron', 'runs', rid, '--limit', '20'], 60_000)) }; } catch (e) { return fail(reply, e); }
});

app.post('/api/bots/:bot/routines', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const v = routineBody(req.body); if (typeof v === 'string') return reply.code(400).send({ error: v });
  try { const r = await hermes.addRoutine(bot, v); req.log.info({ bot, routine: r.id }, 'routine created'); return r; } catch (e) { return fail(reply, e); }
});

app.put('/api/bots/:bot/routines/:rid', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const rid = (req.params as { rid: string }).rid;
  const v = routineBody(req.body); if (typeof v === 'string') return reply.code(400).send({ error: v });
  try {
    const cur = (await hermes.routines(bot)).find((r) => r.id === rid);
    if (v.model && v.model !== cur?.model) {
      // A new pin: only a model of the bot's own provider (what the picker offers).
      const c = await hermes.models(bot);
      const p = c.providers.find((x) => x.current) ?? c.providers.find((x) => x.slug === c.provider);
      if (!p || p.slug !== v.provider || !p.models.includes(v.model)) return reply.code(400).send({ error: "Pick one of this bot's own models." });
    }
    await hermes.editRoutine(bot, rid, v); req.log.info({ bot, routine: rid }, 'routine edited'); return { ok: true };
  } catch (e) { return fail(reply, e); }
});

app.post('/api/bots/:bot/routines/:rid/:op', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { rid, op } = req.params as { rid: string; op: string };
  try {
    if (op === 'pause' || op === 'resume') await hermes.pauseRoutine(bot, rid, op === 'pause');
    else if (op === 'remove') await hermes.removeRoutine(bot, rid);
    else if (op === 'run') { await hermes.routines(bot).then((rs) => { if (!rs.some((r) => r.id === rid)) throw Object.assign(new Error('no such routine'), { code: 404 }); }); runNow.start(bot, rid); }
    else if (op === 'mute' || op === 'unmute') { if (!isJobId(rid)) return reply.code(404).send({ error: 'no such routine' }); mutes.set(bot, rid, op === 'mute'); }
    else return reply.code(404).send({ error: 'not found' });
    req.log.info({ bot, routine: rid, op }, 'routine changed');
    return { ok: true };
  } catch (e) { return fail(reply, e); }
});

// ---- voice calls ----
// Mint one single-use Gemini Live token for one connection of a call (a handle resumes the same call).
app.post('/api/bots/:bot/call/token', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const handle = (req.body as any)?.handle;
  if (handle !== undefined && (typeof handle !== 'string' || !/^[\w-]{1,200}$/.test(handle))) return reply.code(400).send({ error: 'bad handle' });
  try {
    const b = (await hermes.bots()).find((x) => x.name === bot);
    if (!b) return reply.code(404).send({ error: 'unknown bot' });
    const t = await tokens.mint(b.title, b.description, handle);
    req.log.info({ bot, resume: !!handle }, 'call token');
    return t;
  } catch (e) { return fail(reply, e); }
});

// A spoken request, handed to the bot's chat. Polled: GET …/ask/:id until done.
app.post('/api/bots/:bot/call/ask', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const b = req.body as any;
  const request = typeof b?.request === 'string' ? b.request : '';
  const heard = typeof b?.heard === 'string' ? b.heard : '';
  if (request.length > 4000 || heard.length > 4000) return reply.code(400).send({ error: 'too long' });
  try { await hermes.assertBot(bot); } catch (e) { return fail(reply, e); }
  const r = asks.start(bot, request, heard);
  req.log.info({ bot, state: r.state }, 'call ask');
  return r;
});
app.get('/api/bots/:bot/call/ask/:id', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const r = asks.get(bot, (req.params as { id: string }).id);
  return r ?? reply.code(404).send({ error: 'no such request' });
});

// What the phone saw during a call (audio state, devices, counts), for fixing calls that go silent.
// Audio itself runs phone ↔ Google, so this is the only record of it. Keeps the last 20 calls.
const callLogs = join(dirname(cfg.seenFile), 'call-logs');
app.post('/api/bots/:bot/call/log', { preHandler: guard, bodyLimit: 128 * 1024 }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try {
    await mkdir(callLogs, { recursive: true });
    await writeFile(join(callLogs, `${Date.now()}-${bot}.json`), JSON.stringify(req.body, null, 1));
    const old = (await readdir(callLogs)).filter((f) => f.endsWith('.json')).sort().slice(0, -20);
    for (const f of old) await rm(join(callLogs, f), { force: true });
    req.log.info({ bot }, 'call log');
    return { ok: true };
  } catch (e) { return fail(reply, e); }
});

// Scheduled calls: at the time, a notification with a Start call button.
app.get('/api/calls', { preHandler: guard }, async () => ({ calls: schedule.all(), devices: push.count, voice: tokens.available() }));
app.post('/api/calls', { preHandler: guard }, async (req, reply) => {
  const b = req.body as any;
  const bot = typeof b?.bot === 'string' && BOT.test(b.bot) ? b.bot : '';
  const at = Number(b?.at);
  if (!bot || !Number.isFinite(at) || at < Date.now() - 60_000 || at > Date.now() + 366 * 86400_000) return reply.code(400).send({ error: 'pick a time in the future' });
  try { await hermes.assertBot(bot); } catch (e) { return fail(reply, e); }
  const s = schedule.add(bot, at, typeof b?.note === 'string' ? b.note : '');
  req.log.info({ bot, at }, 'call scheduled');
  return s;
});
app.delete('/api/calls/:id', { preHandler: guard }, async (req) => { schedule.remove((req.params as { id: string }).id); return { ok: true }; });

async function ringDue() {
  for (const c of schedule.due()) {
    const title = (await hermes.bots().catch(() => [])).find((b) => b.name === c.bot)?.title ?? c.bot;
    const late = Date.now() - c.at > 10 * 60_000;
    await push.send({
      title: `${late ? 'Missed call' : 'Call'} with ${title}`,
      body: c.note || (late ? `Scheduled for ${new Date(c.at).toLocaleString()}` : 'Tap to start the call'),
      bot: c.bot, tag: `call:${c.id}`, url: `/?bot=${encodeURIComponent(c.bot)}&call=1`, actions: [{ action: 'call', title: 'Start call' }],
    }, (m, e) => app.log.warn({ err: e }, m));
    app.log.info({ bot: c.bot, late }, 'scheduled call rang');
  }
}
setInterval(() => { void ringDue(); }, 20_000).unref();
setTimeout(() => { void ringDue(); }, 5_000).unref();

// ---- notifications ----
app.get('/api/push', { preHandler: guard }, async () => ({ key: push.publicKey }));

app.post('/api/push/subscribe', { preHandler: guard }, async (req, reply) => {
  const sub = (req.body as { subscription?: any })?.subscription;
  const ok = sub && typeof sub.endpoint === 'string' && /^https:\/\//.test(sub.endpoint) && sub.endpoint.length < 2048
    && typeof sub.keys?.p256dh === 'string' && typeof sub.keys?.auth === 'string';
  if (!ok) return reply.code(400).send({ error: 'bad subscription' });
  push.add({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
  req.log.info({ devices: push.count }, 'push device added');
  return { ok: true };
});

app.post('/api/push/unsubscribe', { preHandler: guard }, async (req) => {
  const endpoint = (req.body as { endpoint?: unknown })?.endpoint;
  if (typeof endpoint === 'string') push.remove(endpoint);
  return { ok: true };
});

// A reply or question the user hasn't looked at within a few seconds becomes a notification. An open,
// visible chat marks itself seen as the reply lands, so nothing buzzes while you're watching.
// One buzz per unseen stretch: further replies before the user looks stay quiet; a question always buzzes.
const owed = new Map<string, { why: 'reply' | 'ask'; at: number }>();
/** Is the newest reply a muted routine's result (or the bot answering one)? Questions always buzz. */
async function mutedReply(bot: string): Promise<boolean> {
  try {
    const name = answersRoutine((await hermes.history(bot)).messages);
    if (!name) return false;
    return (await hermes.routines(bot)).some((r) => r.name === name && mutes.has(bot, r.id));
  } catch { return false; }
}
const buzzed = new Map<string, number>();
hermes.on('attention', (bot: string, why: 'reply' | 'ask') => {
  if (!push.count) return;
  const o = owed.get(bot);
  if (o) { if (why === 'ask') o.why = 'ask'; return; }
  owed.set(bot, { why, at: Date.now() });
  setTimeout(async () => {
    const { why, at } = owed.get(bot)!;
    owed.delete(bot);
    const lastSeen = seen.get(`bot:${bot}`);
    if (lastSeen >= at) return;
    if (why === 'reply' && (buzzed.get(bot) ?? 0) > lastSeen) return;
    if (why === 'reply' && await mutedReply(bot)) return;
    buzzed.set(bot, Date.now());
    const title = (await hermes.bots().catch(() => [])).find((b) => b.name === bot)?.title ?? bot;
    await push.send({ title, body: why === 'ask' ? 'Needs your answer' : 'Replied', bot, tag: `bot:${bot}` },
      (m, e) => app.log.warn({ err: e }, m));
  }, 6000).unref();
});

// ---- group chats ----
app.get('/api/groups', { preHandler: guard }, async (_req, reply) => {
  try {
    const groups = (await hermes.groups()).map((g) => ({ ...g, unread: g.updatedAt > seen.get(`group:${g.id}`) }));
    return { groups };
  } catch (e) { return fail(reply, e); }
});

app.post('/api/groups', { preHandler: guard }, async (req, reply) => {
  const { name, bots } = (req.body ?? {}) as { name?: unknown; bots?: unknown };
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) return reply.code(400).send({ error: 'name: 1 to 60 characters' });
  if (!Array.isArray(bots) || bots.length < 2 || bots.length > 6 || !bots.every((b) => typeof b === 'string' && BOT.test(b)) || new Set(bots).size !== bots.length)
    return reply.code(400).send({ error: 'pick 2 to 6 bots' });
  try {
    const g = await hermes.createGroup(name.trim(), bots as string[]);
    req.log.info({ group: g.id }, 'group chat created');
    return g;
  } catch (e: any) {
    if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 5000) return reply.code(400).send({ error: e.message });
    return fail(reply, e);
  }
});

app.get('/api/groups/:id', { preHandler: guard }, async (req, reply) => {
  const id = roomParam(req, reply); if (!id) return;
  const since = Math.max(0, Number((req.query as { since?: string }).since ?? 0) || 0);
  try {
    const r = await hermes.groupLog(id, since);
    seen.mark(`group:${id}`, r.group.updatedAt);
    return r;
  } catch (e: any) {
    if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 5000) return reply.code(404).send({ error: e.message });
    return fail(reply, e);
  }
});

app.post('/api/groups/:id/send', { preHandler: guard }, async (req, reply) => {
  const id = roomParam(req, reply); if (!id) return;
  const { text, clientId } = (req.body ?? {}) as { text?: unknown; clientId?: unknown };
  if (typeof text !== 'string' || !text.trim() || text.length > 32_000) return reply.code(400).send({ error: 'empty message' });
  if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) return reply.code(400).send({ error: 'bad client id' });
  try { await hermes.groupSend(id, text.trim(), clientId); return { ok: true }; } catch (e: any) {
    if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 5000) return reply.code(400).send({ error: e.message });
    return fail(reply, e);
  }
});

app.post('/api/groups/:id/:op', { preHandler: guard }, async (req, reply) => {
  const id = roomParam(req, reply); if (!id) return;
  const op = (req.params as { op: string }).op;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof b[k] === 'string' && ROOM.test(b[k] as string) ? (b[k] as string) : null);
  try {
    if (op === 'stop') return await hermes.groupStop(id);
    if (op === 'continue' && str('discussion')) return await hermes.groupContinue(id, str('discussion')!);
    if ((op === 'approve' || op === 'retry') && str('member') && str('taskId') && typeof b.generation === 'number') {
      const a = { memberId: str('member')!, taskId: str('taskId')!, generation: b.generation as number };
      if (op === 'retry') return await hermes.groupRetry(id, a);
      if (str('requestId') && (b.choice === 'once' || b.choice === 'deny')) {
        const r = await hermes.groupApprove(id, { ...a, requestId: str('requestId')!, choice: b.choice });
        setTimeout(() => void hermes.sweepRooms().catch(() => {}), 1000);
        return r;
      }
    }
    return reply.code(400).send({ error: 'bad request' });
  } catch (e: any) {
    if (typeof e?.code === 'number' && e.code >= 4000 && e.code < 5000) return reply.code(400).send({ error: e.message });
    return fail(reply, e);
  }
});

app.get('/api/bots/:bot/files', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  try { return { files: await listFiles(await hermes.home(bot)) }; } catch (e) { return fail(reply, e); }
});

app.get('/api/bots/:bot/files/:area/*', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const { area, '*': rel } = req.params as { area: string; '*': string };
  if (!(area in AREAS)) return reply.code(404).send({ error: 'not found' });
  try {
    const f = await resolveFile(await hermes.home(bot), area as Area, rel);
    if (!f) return reply.code(404).send({ error: 'not found' });
    const name = basename(f.full).replace(/[^\w.\- ]/g, '_');
    return reply.header('Content-Disposition', `attachment; filename="${name}"`).header('Content-Length', f.size)
      .type('application/octet-stream').send(open(f.full));
  } catch (e) { return fail(reply, e); }
});

// A file the bot's chat named: images show inline, anything else downloads.
app.get('/api/bots/:bot/media', { preHandler: guard }, async (req, reply) => {
  const bot = botParam(req, reply); if (!bot) return;
  const p = (req.query as { p?: unknown }).p;
  if (typeof p !== 'string' || !p || p.length > 4096) return reply.code(400).send({ error: 'bad path' });
  try {
    const f = await hermes.media(bot, p);
    if (!f) return reply.code(404).send({ error: 'not found' });
    reply.header('Content-Length', f.size).header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'private, max-age=3600');
    if (f.type) return reply.type(f.type).header('Content-Disposition', `inline; filename="${safeName(f.full)}"`).send(open(f.full));
    return reply.type('application/octet-stream').header('Content-Disposition', `attachment; filename="${safeName(f.full)}"`).send(open(f.full));
  } catch (e) { return fail(reply, e); }
});

// ---- live stream: one socket per open chat, server → browser only ----
app.get('/api/bots/:bot/stream', { websocket: true }, async (socket, req) => {
  const bot = (req.params as { bot?: string }).bot ?? '';
  if (!signedIn(req) || !originOk(req) || !BOT.test(bot)) { socket.close(4401, 'unauthorised'); return; }
  let off: (() => void) | null = null;
  try {
    off = await hermes.subscribe(bot, (e: BotEvent) => { if (socket.readyState === 1) socket.send(JSON.stringify(e)); });
    socket.send(JSON.stringify({ type: 'hello' }));
  } catch (e: any) {
    socket.close(4404, String(e?.message ?? 'unavailable').slice(0, 100));
    return;
  }
  const ping = setInterval(() => { if (socket.readyState === 1) socket.ping(); }, 25_000);
  socket.on('close', () => { clearInterval(ping); off?.(); });
});

// ---- which bots are working: one socket per open app, server → browser only ----
app.get('/api/activity', { websocket: true }, async (socket, req) => {
  if (!signedIn(req) || !originOk(req)) { socket.close(4401, 'unauthorised'); return; }
  const send = () => { if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'working', bots: hermes.working() })); };
  const sendWaiting = () => { if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'waiting', items: hermes.waiting() })); };
  const sendVisit = (v: unknown) => { if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'visit', visit: v })); };
  hermes.on('working', send);
  hermes.on('waiting', sendWaiting);
  hermes.on('visit', sendVisit);
  send(); sendWaiting();
  const ping = setInterval(() => { if (socket.readyState === 1) socket.ping(); }, 25_000);
  socket.on('close', () => { clearInterval(ping); hermes.off('working', send); hermes.off('waiting', sendWaiting); hermes.off('visit', sendVisit); });
});

// ---- the app itself ----
if (existsSync(cfg.webDist)) {
  await app.register(fastifyStatic, { root: cfg.webDist, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    return reply.sendFile('index.html');
  });
}

/** Keep bot.space's own skills on every bot, so each one knows the app it's used in (see server/src/skills.ts). */
async function syncSkills() {
  try {
    const written = await installSkills(cfg.hermesHome);
    if (written.length) app.log.info({ files: written }, 'bot.space skills installed');
  } catch (e) { app.log.warn({ err: e instanceof Error ? e.message : e }, 'bot.space skills not installed'); }
}

await app.listen({ host: cfg.host, port: cfg.port });
await syncSkills();
hermes.keepAttached((msg, err) => app.log.warn({ err: err instanceof Error ? err.message : err }, msg));
app.log.info(`bot.space on http://${cfg.host}:${cfg.port} (web: ${existsSync(join(cfg.webDist, 'index.html')) ? 'yes' : 'no'})`);
