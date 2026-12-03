import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cliTail, compressText, helpText, parseCommand, rewindTarget, turnText, undoCount } from './commands.js';

test('known commands and aliases parse; paths and unknown words do not', () => {
  assert.equal(parseCommand('/new')?.cmd.name, 'new');
  assert.equal(parseCommand('/reset')?.cmd.name, 'new');
  assert.equal(parseCommand('/compact')?.cmd.name, 'compress');
  assert.deepEqual(parseCommand('  /steer  look at the tests first ')?.arg, 'look at the tests first');
  assert.equal(parseCommand('/Model')?.cmd.name, 'model');
  assert.equal(parseCommand('/usr/local/bin is weird'), null);
  assert.equal(parseCommand('/nope'), null);
  assert.equal(parseCommand('hello /new'), null);
  assert.equal(parseCommand('/'), null);
});

test('rewind targets skip notifications, archived rows and non-user rows', () => {
  const msgs = [
    { role: 'user', row_id: 1 }, { role: 'assistant', row_id: 2 },
    { role: 'user', row_id: 3, display_kind: 'internal_notification' },
    { role: 'user', row_id: 4, display_kind: 'steer' }, { role: 'assistant', row_id: 5 },
    { role: 'user', row_id: 6, archived: true }, { role: 'user', row_id: 7 },
  ];
  assert.equal(rewindTarget(msgs, 1), 7);
  assert.equal(rewindTarget(msgs, 2), 4);
  assert.equal(rewindTarget(msgs, 3), 1);
  assert.equal(rewindTarget(msgs, 4), null);
  assert.equal(rewindTarget([], 1), null);
});

test('undo counts, retry text, compress and CLI text', () => {
  assert.equal(undoCount(''), 1);
  assert.equal(undoCount('3'), 3);
  assert.equal(undoCount('0'), null);
  assert.equal(undoCount('two'), null);
  assert.equal(turnText('hi'), 'hi');
  assert.equal(turnText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'a\nb');
  assert.equal(turnText([{ type: 'image_url' }]), null);
  assert.equal(compressText({ summary: { headline: 'Compressed 40 → 8', token_line: '12k → 3k' } }), 'Compressed 40 → 8\n12k → 3k');
  assert.equal(compressText({ status: 'noop' }), 'Nothing to compress yet.');
  assert.equal(cliTail('  1Password: applied 1 secret\nRestarting gateway\n\nDone\n'), 'Restarting gateway\nDone');
  assert.match(helpText(), /`\/compress \[focus\]`.*also \/compact/);
});

test('a /steer row shows just what was said', async () => {
  const { toMessages } = await import('./hermes.js');
  const [m] = toMessages([{ role: 'user', row_id: 9, display_kind: 'steer',
    content: '[OUT-OF-BAND USER MESSAGE — a direct message from the user]\nlook at the tests first\n[/OUT-OF-BAND USER MESSAGE]' }]);
  assert.equal(m.text, '↪ Steer: look at the tests first');
});

test('a compression summary becomes one notice', async () => {
  const { toMessages } = await import('./hermes.js');
  const out = toMessages([
    { role: 'assistant', row_id: 1, content: '[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted ...' },
    { role: 'user', row_id: 2, content: 'old summary\n--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---\nhi' },
    { role: 'user', row_id: 3, content: 'a normal message' },
  ]);
  assert.deepEqual(out.map((m) => m.role), ['notice', 'notice', 'user']);
});

test('text Hermes would run as a command is caught; paths and prose are not', async () => {
  const { hermesCommandWord } = await import('./commands.js');
  assert.equal(hermesCommandWord('/whoami'), 'whoami');
  assert.equal(hermesCommandWord('  /New please'), 'new');
  assert.equal(hermesCommandWord('/zzqx hello'), 'zzqx');
  assert.equal(hermesCommandWord('/usr/local/bin is odd'), null);
  assert.equal(hermesCommandWord('see /new'), null);
  assert.equal(hermesCommandWord('hello'), null);
});
