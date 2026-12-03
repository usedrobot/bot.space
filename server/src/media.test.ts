import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mediaPaths, servable, splitUserImages } from './media.js';
import { toMessages } from './hermes.js';

test('an image turn shows the caption and carries the image paths', () => {
  const stored = 'Here they are again\n\n[Image attached at: /h/.hermes/cache/a/upload_1.png]\n[Image attached at: /h/.hermes/cache/b/upload_2.jpg]\n[screenshot]\n[screenshot]';
  assert.deepEqual(splitUserImages(stored), { text: 'Here they are again', images: ['/h/.hermes/cache/a/upload_1.png', '/h/.hermes/cache/b/upload_2.jpg'] });
  const [m] = toMessages([{ id: 7, role: 'user', content: stored }]);
  assert.equal(m.text, 'Here they are again');
  assert.equal(m.images?.length, 2);
});

test('a plain turn is untouched, [screenshot] and all', () => {
  assert.deepEqual(splitUserImages('take a [screenshot] please'), { text: 'take a [screenshot] please', images: [] });
});

test('MEDIA lines name the files a bot sent', () => {
  assert.deepEqual(mediaPaths('Here:\n\nMEDIA:/home/x/proj/desktop.png\nmore\n  MEDIA: /tmp/a b.pdf'), ['/home/x/proj/desktop.png', '/tmp/a b.pdf']);
});

test('servable: real files yes; dotfiles, keys and relative paths no', async () => {
  const d = await mkdtemp(join(tmpdir(), 'media-'));
  await writeFile(join(d, 'shot.png'), 'x');
  await writeFile(join(d, '.env'), 'x');
  await writeFile(join(d, 'id.pem'), 'x');
  await mkdir(join(d, '.ssh')); await writeFile(join(d, '.ssh', 'pic.png'), 'x');
  await mkdir(join(d, '.hermes', 'cache', 'img'), { recursive: true }); await writeFile(join(d, '.hermes', 'cache', 'img', 'u.jpg'), 'x');
  assert.equal((await servable(join(d, 'shot.png')))?.type, 'image/png');
  assert.equal((await servable(join(d, '.hermes', 'cache', 'img', 'u.jpg')))?.type, 'image/jpeg');
  assert.equal(await servable(join(d, '.env')), null);
  assert.equal(await servable(join(d, 'id.pem')), null);
  assert.equal(await servable(join(d, '.ssh', 'pic.png')), null);
  assert.equal(await servable('shot.png'), null);
  assert.equal(await servable(d), null);
});

test('a [SILENT] reply is not shown', () => {
  assert.equal(toMessages([{ id: 1, role: 'assistant', content: '[SILENT]' }, { id: 2, role: 'assistant', content: 'hi' }]).length, 1);
});

test('a routine report shows on the bot side under its name', async () => {
  const { toMessages } = await import('./hermes.js');
  const [m] = toMessages([{ role: 'user', id: 7, content: '[Cronjob "bot.space feature scan" output — scheduled job, not the user. Review it.]\n\n**Since:** x' }]);
  assert.equal(m.role, 'assistant');
  assert.equal(m.text, '**Routine: bot.space feature scan**\n\n**Since:** x');
});

test('background results and bot-to-bot messages are not shown as the user', () => {
  const [d, b, c] = toMessages([
    { role: 'user', row_id: 1, display_kind: 'async_delegation_complete', content: '[ASYNC DELEGATION BATCH COMPLETE — deleg_1]\nresults',
      display_metadata: { display_text: 'Subagent Task Completed: Run the tests' } },
    { role: 'user', row_id: 2, display_kind: 'internal_notification', content: 'Message from 🤖 Chief (@hermes): [no reply needed] Hi there' },
    { role: 'user', row_id: 3, content: '[ASYNC DELEGATION COMPLETE — deleg_2]\nold row, no kind' },
  ]);
  assert.equal(d.role, 'notice'); assert.equal(d.text, 'Background task done: Run the tests'); assert.match(d.detail!, /results/);
  assert.equal(b.role, 'assistant'); assert.equal(b.from, 'Chief'); assert.equal(b.text, '[no reply needed] Hi there');
  assert.equal(c.role, 'notice'); assert.equal(c.text, 'A background task finished.');
});
