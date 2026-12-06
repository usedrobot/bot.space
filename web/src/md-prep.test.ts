import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasMath, hasMermaid, prepMath } from './md-prep.ts';

test('money stays money', () => {
  for (const s of ['between $5 and $10', 'costs $5, total $10.', '$100-$200 range', 'paid $1,200 of $3,000', 'just $5']) {
    assert.equal(prepMath(s), s, s);
  }
});

test('single-dollar math becomes inline $$', () => {
  assert.equal(prepMath('area is $\\pi r^2$ here'), 'area is $$\\pi r^2$$ here');
  assert.equal(prepMath('$x$'), '$$x$$');
});

test('escaped and double dollars are left alone', () => {
  assert.equal(prepMath('a \\$5 fee and \\$x\\$'), 'a \\$5 fee and \\$x\\$');
  assert.equal(prepMath('$$E=mc^2$$'), '$$E=mc^2$$');
});

test('backslash delimiters', () => {
  assert.equal(prepMath('so \\(a+b\\) holds'), 'so $$a+b$$ holds');
  assert.equal(prepMath('see\n\\[\nx^2\n\\]\nok'), 'see\n\n$$\nx^2\n$$\n\nok');
});

test('code is never touched', () => {
  const fenced = 'x\n```sh\necho $HOME $x$\n```\nand `$y$` but $z$';
  assert.equal(prepMath(fenced), 'x\n```sh\necho $HOME $x$\n```\nand `$y$` but $$z$$');
  const open = '```\n$a$ still streaming';
  assert.equal(prepMath(open), open);
});

test('detectors', () => {
  assert.ok(hasMath(prepMath('$x$')));
  assert.ok(!hasMath('$5 and $10'));
  assert.ok(hasMermaid('hi\n```mermaid\ngraph TD\n```'));
  assert.ok(!hasMermaid('mermaid is a word'));
});
