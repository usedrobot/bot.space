import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listFiles, resolveFile } from './library.js';

test('library stays inside its folders', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bs-lib-'));
  mkdirSync(join(home, 'workspace', 'sub'), { recursive: true });
  mkdirSync(join(home, 'attachments'));
  writeFileSync(join(home, 'workspace', 'sub', 'brief.md'), '# hi');
  writeFileSync(join(home, 'attachments', 'pic.png'), 'x');
  writeFileSync(join(home, 'workspace', '.secret'), 'no');
  writeFileSync(join(home, 'auth.json'), 'SECRET');
  symlinkSync(join(home, 'auth.json'), join(home, 'workspace', 'link.json'));

  const files = await listFiles(home);
  assert.deepEqual(files.map((f) => `${f.area}:${f.path}`).sort(), ['bot:sub/brief.md', 'sent:pic.png'].sort());
  assert.ok(await resolveFile(home, 'bot', 'sub/brief.md'));
  assert.equal(await resolveFile(home, 'bot', '../auth.json'), null);
  assert.equal(await resolveFile(home, 'bot', 'sub/../../auth.json'), null);
  assert.equal(await resolveFile(home, 'bot', '.secret'), null);
  assert.equal(await resolveFile(home, 'bot', 'link.json'), null, 'symlink pointing outside is refused');
  assert.equal(await resolveFile(home, 'bot', 'sub'), null, 'directories are refused');
});
