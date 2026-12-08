import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUNDLED_SKILLS, installSkills } from './skills.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'skills-'));
  const home = join(root, 'hermes');
  mkdirSync(join(home, 'profiles', 'helper'), { recursive: true });
  writeFileSync(join(home, 'profiles', 'helper', 'config.yaml'), 'x: 1\n');
  mkdirSync(join(home, 'profiles', 'not-a-profile'), { recursive: true }); // no config.yaml
  const src = join(root, 'src');
  mkdirSync(join(src, 'demo', 'refs'), { recursive: true });
  writeFileSync(join(src, 'demo', 'SKILL.md'), 'v1');
  writeFileSync(join(src, 'demo', 'refs', 'a.md'), 'ref');
  return { home, src };
}

test('installs every bundled skill into the default home and each profile', async () => {
  const { home, src } = fixture();
  const written = await installSkills(home, src);
  assert.equal(written.length, 4);
  for (const h of [home, join(home, 'profiles', 'helper')]) {
    assert.equal(readFileSync(join(h, 'skills', 'demo', 'SKILL.md'), 'utf8'), 'v1');
    assert.equal(readFileSync(join(h, 'skills', 'demo', 'refs', 'a.md'), 'utf8'), 'ref');
  }
  assert.ok(!existsSync(join(home, 'profiles', 'not-a-profile', 'skills')));
});

test('a second run writes nothing; a changed skill is rewritten', async () => {
  const { home, src } = fixture();
  await installSkills(home, src);
  assert.deepEqual(await installSkills(home, src), []);
  writeFileSync(join(src, 'demo', 'SKILL.md'), 'v2');
  assert.equal((await installSkills(home, src)).length, 2);
  assert.equal(readFileSync(join(home, 'profiles', 'helper', 'skills', 'demo', 'SKILL.md'), 'utf8'), 'v2');
});

test('no Hermes home: does nothing', async () => {
  assert.deepEqual(await installSkills(join(tmpdir(), 'no-such-hermes-home'), fixture().src), []);
});

test('the bundled skills folder is found from the built server', () => {
  assert.ok(existsSync(join(BUNDLED_SKILLS, 'bot-space', 'SKILL.md')));
  assert.ok(existsSync(join(BUNDLED_SKILLS, 'bot-space-brief', 'SKILL.md')));
});
