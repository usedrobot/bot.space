// The Hermes skills that ship with bot.space (hermes/skills/ in the repo) teach every bot what the app is and
// how to use it. The server keeps them installed: in the default bot's skills/ and in every profile's, written
// only when a file differs, so an existing install picks up new skills and edits on its next start.
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const BUNDLED_SKILLS = join(import.meta.dirname, '..', '..', 'hermes', 'skills');

/** Every Hermes home: the default one plus each profile folder with a config.yaml. */
async function homes(hermesHome: string): Promise<string[]> {
  const out = [hermesHome];
  const dir = join(hermesHome, 'profiles');
  if (!existsSync(dir)) return out;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory() && existsSync(join(dir, e.name, 'config.yaml'))) out.push(join(dir, e.name));
  }
  return out;
}

async function files(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
    const r = join(rel, e.name);
    if (e.isDirectory()) out.push(...(await files(dir, r)));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/** Copy each bundled skill into every Hermes home. Returns the files written (homes-relative), for the log. */
export async function installSkills(hermesHome: string, src = BUNDLED_SKILLS): Promise<string[]> {
  if (!existsSync(hermesHome) || !existsSync(src)) return [];
  const written: string[] = [];
  const skills = (await readdir(src, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  for (const home of await homes(hermesHome)) {
    for (const skill of skills) {
      for (const f of await files(join(src, skill))) {
        const body = await readFile(join(src, skill, f));
        const dest = join(home, 'skills', skill, f);
        if (existsSync(dest) && (await readFile(dest)).equals(body)) continue;
        await mkdir(join(dest, '..'), { recursive: true });
        await writeFile(dest, body);
        written.push(join(home.slice(hermesHome.length) || '.', 'skills', skill, f));
      }
    }
  }
  return written;
}
