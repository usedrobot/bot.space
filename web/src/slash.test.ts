import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCommand, menuFor } from './slash.ts';

const c = (name: string, aliases: string[] = [], args = '') => ({ name, aliases, args, desc: '', group: 'g', needsArg: args.startsWith('<') });
const CMDS = [c('new', ['reset']), c('compress', ['compact'], '[focus]'), c('steer', ['s'], '<text>'), c('status')];

test('typed commands match by name or alias; paths and prose do not', () => {
  assert.equal(matchCommand('/new', CMDS)?.cmd.name, 'new');
  assert.equal(matchCommand('/compact', CMDS)?.cmd.name, 'compress');
  assert.equal(matchCommand('/s tests first', CMDS)?.arg, 'tests first');
  assert.equal(matchCommand('/etc/hosts looks off', CMDS), null);
  assert.equal(matchCommand('try /new', CMDS), null);
  assert.equal(matchCommand('/unknown', CMDS), null);
});

test('menu filters while a bare /word is typed, and closes after a space', () => {
  assert.equal(menuFor('/', CMDS).length, 4);
  assert.deepEqual(menuFor('/st', CMDS).map((x) => x.name), ['steer', 'status']);
  assert.deepEqual(menuFor('/comp', CMDS).map((x) => x.name), ['compress']);
  assert.deepEqual(menuFor('/s ', CMDS), []);
  assert.deepEqual(menuFor('hi', CMDS), []);
});

test('bubble text flips to stay readable', async () => {
  const { textOn } = await import('./bubbles.ts');
  assert.equal(textOn('#ffffff'), '#09090b');
  assert.equal(textOn('#000000'), '#ffffff');
  assert.equal(textOn('#ffd400'), '#09090b'); // yellow: dark text
  assert.equal(textOn('#1d4ed8'), '#ffffff'); // blue: white text
});
