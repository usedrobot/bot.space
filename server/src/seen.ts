// When the user last looked at each chat (ms), so the rail can mark bots with unseen replies.
// One user, so one small file on the server; shared by every device they sign in on.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class Seen {
  private map: Record<string, number> = {};
  constructor(private file: string) {
    try { this.map = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
  }
  get(key: string) { return this.map[key] ?? 0; }
  mark(key: string, at = Date.now()) {
    if (at <= this.get(key)) return;
    this.map[key] = at;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.map), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
