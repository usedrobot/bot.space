import { test } from 'node:test';
import assert from 'node:assert/strict';
import { argsPreview, parseDiff, stepLabel } from './steps.js';
import { toMessages } from './hermes.js';

const DIFF = '--- a//x/notes.md\n+++ b//x/notes.md\n@@ -1,2 +1,2 @@\n keep\n-old line\n+new line\n+another\n';

test('argsPreview picks the telling argument', () => {
  assert.equal(argsPreview({ path: '/a/b.md', offset: 3 }), '/a/b.md');
  assert.equal(argsPreview({ command: 'ls  -la\n  /tmp' }), 'ls -la /tmp');
  assert.equal(argsPreview({ calls: [{ name: 'mcp__x', arguments: { id: 'abc' } }] }), 'abc');
  assert.equal(argsPreview({ urls: ['https://a', 'https://b'] }), 'https://a, https://b');
  assert.equal(argsPreview(null), '');
  assert.ok(argsPreview({ query: 'q'.repeat(500) }).length <= 100);
});

test('parseDiff counts lines and names the file', () => {
  assert.deepEqual({ ...parseDiff(DIFF)!, text: '' }, { file: 'notes.md', add: 2, del: 1, text: '', cut: false });
  assert.equal(parseDiff('no hunks'), null);
});

test('tool rows fold into one steps row before the reply, without tool output', () => {
  const rows = [
    { role: 'user', content: 'fix the notes', timestamp: 1, row_id: 1 },
    { role: 'assistant', content: '', reasoning: '**Checking the file**', timestamp: 2, row_id: 2,
      tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{"path":"/x/notes.md"}' } },
                   { id: 'c2', function: { name: 'patch', arguments: '{"path":"/x/notes.md"}' } }] },
    { role: 'tool', tool_call_id: 'c1', tool_name: 'read_file', content: 'SECRET FILE BODY', timestamp: 3, row_id: 3 },
    { role: 'tool', tool_call_id: 'c2', tool_name: 'patch', content: JSON.stringify({ success: true, diff: DIFF }), timestamp: 4, row_id: 4 },
    { role: 'assistant', content: 'Done.', timestamp: 5, row_id: 5 },
  ];
  const out = toMessages(rows);
  assert.deepEqual(out.map((m) => m.role), ['user', 'steps', 'assistant']);
  const s = out[1].steps!;
  assert.deepEqual(s.map((x) => x.kind), ['thought', 'tool', 'tool']);
  assert.deepEqual(s[0], { kind: 'thought', text: 'Checking the file' });
  assert.equal((s[1] as any).context, '/x/notes.md');
  assert.equal((s[2] as any).diff.add, 2);
  assert.equal(out[1].ts, 2000);
  assert.ok(!JSON.stringify(out).includes('SECRET FILE BODY'));
});

test('thinking alone makes no steps row', () => {
  const out = toMessages([{ role: 'assistant', content: 'hi', reasoning: 'Greeting', timestamp: 1, row_id: 1 }]);
  assert.deepEqual(out.map((m) => m.role), ['assistant']);
});

test('MCP tools read as server: tool', () => {
  assert.equal(stepLabel('mcp__work_space__whoami'), 'work space: whoami');
  assert.equal(stepLabel('read_file'), 'Reading files');
});
