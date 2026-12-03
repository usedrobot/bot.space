import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getBrief, saveBrief } from './briefs.js';

test('same bot + content saves once, different bot gets its own id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'briefs-'));
  try {
    const b = { bot: 'default', title: 'Test plan', summary: 'One line.', body: '## Part\nText' };
    const a = await saveBrief(dir, b);
    assert.equal(await saveBrief(dir, { ...b, title: ' Test plan ' }), a);
    assert.notEqual(await saveBrief(dir, { ...b, bot: 'research' }), a);
    const got = await getBrief(dir, a);
    assert.equal(got?.title, 'Test plan');
    assert.equal(got?.body, '## Part\nText');
  } finally { await rm(dir, { recursive: true }); }
});

test('bad ids and oversize briefs are refused', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'briefs-'));
  try {
    assert.equal(await getBrief(dir, '../../etc/passwd'), null);
    assert.equal(await getBrief(dir, 'abc'), null);
    await assert.rejects(saveBrief(dir, { bot: 'default', title: '', summary: '', body: 'x' }));
    await assert.rejects(saveBrief(dir, { bot: 'default', title: 't', summary: '', body: 'x'.repeat(400_001) }));
  } finally { await rm(dir, { recursive: true }); }
});

test('lists one bot\'s briefs, newest first, without bodies', async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { saveBrief, listBriefs } = await import('./briefs.js');
  const dir = await mkdtemp(join(tmpdir(), 'briefs-'));
  await saveBrief(dir, { bot: 'a', title: 'Old', summary: 's', body: 'x', written: 1000 });
  await saveBrief(dir, { bot: 'a', title: 'New', summary: 's', body: 'y', written: 2000 });
  await saveBrief(dir, { bot: 'b', title: 'Other', summary: 's', body: 'z', written: 3000 });
  const list = await listBriefs(dir, 'a');
  assert.deepEqual(list.map((b) => b.title), ['New', 'Old']);
  assert.equal('body' in list[0], false);
});
