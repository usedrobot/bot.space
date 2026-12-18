import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, label, layout, moveBot, moveSection, parse, place, remove, rename, toggle } from './sections.ts';

const roster = ['a', 'b', 'c', 'd'];

test('no sections: the flat list is unchanged', () => {
  assert.deepEqual(layout(roster, []), { sections: [], ungrouped: roster });
});

test('create two sections, move bots in, reorder, collapse', () => {
  let s = add(add([], ' Clients ', 's1'), 'Core', 's2');
  s = place(place(place(s, 'c', 's1'), 'a', 's1'), 'b', 's2');
  let l = layout(roster, s);
  assert.deepEqual(l.sections.map((x) => [x.name, x.shown]), [['Clients', ['c', 'a']], ['Core', ['b']]]);
  assert.deepEqual(l.ungrouped, ['d']);
  s = moveSection(s, 's2', -1);
  s = moveBot(s, 'a', -1, roster);
  s = toggle(s, 's1');
  l = layout(roster, s);
  assert.deepEqual(l.sections.map((x) => [x.name, x.shown, x.collapsed]), [['Core', ['b'], false], ['Clients', ['a', 'c'], true]]);
  assert.equal(moveSection(s, 's2', -1), s); // already first
});

test('moving a bot takes it out of its old section', () => {
  let s = add(add([], 'X', 'x'), 'Y', 'y');
  s = place(place(s, 'a', 'x'), 'a', 'y');
  assert.deepEqual(s.map((x) => x.bots), [[], ['a']]);
  assert.deepEqual(place(s, 'a', null).map((x) => x.bots), [[], []]);
});

test('deleting a section returns its bots to ungrouped, never drops a bot', () => {
  const s = remove(place(add([], 'X', 'x'), 'b', 'x'), 'x');
  assert.deepEqual(layout(roster, s).ungrouped, roster);
});

test('a bot missing from the roster is skipped but stays stored', () => {
  const s = place(place(add([], 'X', 'x'), 'gone', 'x'), 'a', 'x');
  const l = layout(roster, s);
  assert.deepEqual(l.sections[0].shown, ['a']);
  assert.deepEqual(s[0].bots, ['gone', 'a']);
  assert.deepEqual(layout([...roster, 'gone'], s).sections[0].shown, ['gone', 'a']);
  // Reordering steps over the missing bot and keeps it.
  assert.deepEqual(moveBot(place(s, 'b', 'x'), 'b', -1, roster)[0].bots, ['b', 'a', 'gone']);
});

test('rename, and stored junk reads as no sections', () => {
  assert.equal(label(rename(add([], 'X', 'x'), 'x', ' New ')[0]), 'New');
  assert.equal(label(rename(add([], 'X', 'x'), 'x', '  ')[0]), 'Untitled');
  assert.deepEqual(parse(null), []);
  assert.deepEqual(parse('not json'), []);
  assert.deepEqual(parse('{"a":1}'), []);
  assert.deepEqual(parse('[{"id":"x","name":"X","bots":["a",3]}]'), [{ id: 'x', name: 'X', collapsed: false, bots: ['a'] }]);
});
