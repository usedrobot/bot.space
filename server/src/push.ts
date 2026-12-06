// Phone/desktop notifications (Web Push). Off until the user turns them on in the app on each device.
// Payloads are encrypted end to end (RFC 8291): the push service (Google's or Apple's) relays them but cannot read them.
// Keys and subscriptions live in ~/.config/bot.space on the server, 0600.
import webpush from 'web-push';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

type Sub = webpush.PushSubscription;

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}
function writeJson(file: string, v: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 });
  renameSync(tmp, file);
}

export class Push {
  readonly publicKey: string;
  private subs: Sub[];
  constructor(private keyFile: string, private subsFile: string, subject: string) {
    let keys = readJson<{ publicKey: string; privateKey: string } | null>(keyFile, null);
    if (!keys?.publicKey) { keys = webpush.generateVAPIDKeys(); writeJson(keyFile, keys); }
    webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
    this.publicKey = keys.publicKey;
    this.subs = readJson<Sub[]>(subsFile, []);
  }
  add(sub: Sub) {
    this.subs = [...this.subs.filter((s) => s.endpoint !== sub.endpoint), sub];
    writeJson(this.subsFile, this.subs);
  }
  remove(endpoint: string) {
    this.subs = this.subs.filter((s) => s.endpoint !== endpoint);
    writeJson(this.subsFile, this.subs);
  }
  get count() { return this.subs.length; }
  /** Send to every device; forget devices the push service says are gone. */
  async send(msg: { title: string; body: string; bot?: string; tag?: string; url?: string; actions?: { action: string; title: string }[] }, log: (m: string, e?: unknown) => void) {
    const gone: string[] = [];
    await Promise.all(this.subs.map(async (s) => {
      try { await webpush.sendNotification(s, JSON.stringify(msg), { TTL: 3600, urgency: 'high' }); }
      catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) gone.push(s.endpoint); else log('push failed', e?.statusCode ?? e?.message); }
    }));
    if (gone.length) { this.subs = this.subs.filter((s) => !gone.includes(s.endpoint)); writeJson(this.subsFile, this.subs); }
  }
}
