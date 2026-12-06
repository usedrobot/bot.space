import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Asks, callSetup, forVoice, readKey, replyAfter, Schedule, Tokens, voiceTurn, type BotLink } from './voice.js';

const dir = () => mkdtempSync(join(tmpdir(), 'bs-voice-'));

test('the Gemini key is read from the .env, quoted or not, either name', () => {
  const d = dir();
  writeFileSync(join(d, 'a'), 'X=1\nexport GOOGLE_API_KEY="abc123"\n');
  writeFileSync(join(d, 'b'), 'GEMINI_API_KEY=xyz\n');
  writeFileSync(join(d, 'c'), 'OPENAI_API_KEY=nope\n');
  assert.equal(readKey(join(d, 'a')), 'abc123');
  assert.equal(readKey(join(d, 'b')), 'xyz');
  assert.equal(readKey(join(d, 'c')), null);
  assert.equal(readKey(join(d, 'missing')), null);
});

test('the call setup locks tools and instructions, and carries a resume handle', () => {
  const s = callSetup('Dev', 'builds things');
  assert.equal(s.model, 'models/gemini-4-live');
  assert.deepEqual(s.tools[0].functionDeclarations.map((f) => f.name), ['ask_bot', 'end_call']);
  assert.match(s.systemInstruction.parts[0].text, /speaking as Dev/);
  assert.match(s.systemInstruction.parts[0].text, /cannot approve/);
  assert.deepEqual(s.sessionResumption, {});
  assert.deepEqual(callSetup('Dev', '', 'h-1').sessionResumption, { handle: 'h-1' });
});

test('minting sends the key in a header, the setup in the body, and never returns the key', async () => {
  const d = dir();
  writeFileSync(join(d, 'env'), 'GEMINI_API_KEY=secret-key\n');
  let seen: any = null;
  const fake = (async (url: string, init: any) => { seen = { url, init }; return new Response(JSON.stringify({ name: 'auth_tokens/t1' }), { status: 200 }); }) as any;
  const t = await new Tokens(join(d, 'env'), fake).mint('Dev', '');
  assert.equal(t.token, 'auth_tokens/t1');
  assert.equal(seen.init.headers['x-goog-api-key'], 'secret-key');
  assert.ok(!seen.url.includes('secret-key'));
  assert.equal(JSON.parse(seen.init.body).bidiGenerateContentSetup.model, 'models/gemini-4-live');
  assert.ok(!JSON.stringify(t).includes('secret-key'));
  const bad = (async () => new Response('{}', { status: 403 })) as any;
  await assert.rejects(new Tokens(join(d, 'env'), bad).mint('Dev', ''), /refused the Gemini key/);
  await assert.rejects(new Tokens(join(d, 'none'), fake).mint('Dev', ''), /No Gemini key/);
});

test('reply is what came after our own row', () => {
  const m = (role: string, text: string, from?: string) => ({ role, text, ...(from ? { from } : {}) });
  const sent = '(voice) when does sync run';
  assert.deepEqual(replyAfter([m('user', 'old'), m('assistant', 'old reply'), m('user', sent), m('steps', ''), m('assistant', 'Midnight.')], sent), { found: true, reply: 'Midnight.' });
  assert.deepEqual(replyAfter([m('user', sent), m('assistant', 'hi from the group', 'Other')], sent), { found: true, reply: '' });
  assert.deepEqual(replyAfter([m('user', 'other')], sent), { found: false, reply: '' });
});

test('voice text drops files and code and is capped', () => {
  assert.equal(forVoice('Done.\nMEDIA:/x/report.pdf\n```js\nx()\n```'), 'Done.\n[code, see the chat]');
  assert.ok(forVoice('a'.repeat(5000)).endsWith('(the rest is in the chat)'));
  assert.equal(voiceTurn('check sync', 'check sync'), '(voice) check sync');
  assert.equal(voiceTurn('check the sync', 'um can you check sync'), '(voice) check the sync\n\n(What the user said: "um can you check sync")');
});

function link(over: Partial<BotLink> & { rows?: any[]; running?: boolean[] } = {}): BotLink & { sent: string[] } {
  const sent: string[] = [];
  let reads = 0;
  return {
    sent,
    busy: () => false, waitingText: () => null,
    send: async (_b: string, text: string) => { sent.push(text); },
    history: async () => {
      const running = over.running?.[Math.min(reads, over.running.length - 1)] ?? false;
      reads++;
      return { running, prompts: [], messages: [{ role: 'user', text: sent[0] ?? '' }, ...(over.rows ?? [])] };
    },
    ...over,
  } as any;
}
const until = async (a: Asks, bot: string, id: string) => {
  for (let i = 0; i < 100; i++) { const s = a.get(bot, id); if (s?.state === 'done') return s; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error('never finished');
};

test('an ask waits for the turn to end, then returns the reply', async () => {
  const l = link({ rows: [{ role: 'assistant', text: 'It runs at midnight.' }], running: [true, true, false] });
  const a = new Asks(l, 1);
  const r = a.start('dev', 'when does sync run', '');
  assert.equal(r.state, 'running');
  assert.deepEqual(await until(a, 'dev', r.id), { state: 'done', result: 'It runs at midnight.' });
  assert.deepEqual(l.sent, ['(voice) when does sync run']);
});

test('busy, waiting or a second ask is refused at once, without sending', async () => {
  const busy = link({ busy: () => true });
  assert.match(new Asks(busy, 1).start('dev', 'x', '').result!, /busy/);
  const waiting = link({ waitingText: () => 'Run rm -rf build?' });
  assert.match(new Asks(waiting, 1).start('dev', 'x', '').result!, /answer in the app first: Run rm/);
  assert.equal(busy.sent.length + waiting.sent.length, 0);
  const l = link({ running: [true] });
  const a = new Asks(l, 5, 50);
  a.start('dev', 'first', '');
  assert.match(a.start('dev', 'second', '').result!, /previous request/);
});

test('a silent finish says so instead of hanging', async () => {
  const a = new Asks(link({ running: [false] }), 1);
  const r = a.start('dev', 'x', '');
  assert.equal((await until(a, 'dev', r.id)).result, 'The bot finished without a reply.');
});

test('scheduled calls persist 0600 and each fires once, overdue ones included', () => {
  const file = join(dir(), 'calls.json');
  const s = new Schedule(file);
  const past = s.add('dev', Date.now() - 3600_000, 'missed one');
  s.add('dev', Date.now() + 3600_000, 'later');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const again = new Schedule(file);
  assert.deepEqual(again.due().map((c) => c.id), [past.id]);
  assert.deepEqual(again.due(), []);
  assert.equal(new Schedule(file).all().length, 1);
});
