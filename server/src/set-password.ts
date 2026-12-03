// The owner runs this on the server to set the sign-in. Prompts without echo and writes only
// the email + scrypt hash (and a session secret) into the 0600 env file. Never prints the password.
import { createInterface } from 'node:readline';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hashPassword } from './auth.js';
import { ENV_FILE } from './config.js';

function ask(q: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
      out._writeToOutput = (s: string) => { if (s.includes(q)) out.output.write(q); };
    }
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a); });
  });
}

if (!process.stdin.isTTY) {
  console.error('Run this in a real terminal (e.g. Terminal.app, or ssh -t <host> ...) so the password prompt can hide what you type.');
  process.exit(1);
}
const email = (await ask('Email: ')).trim();
const pw = await ask('Password (min 12 chars): ', true);
const again = await ask('Again: ', true);
if (!email.includes('@')) { console.error('That does not look like an email.'); process.exit(1); }
if (pw.length < 12 || pw !== again) { console.error('Passwords differ or are shorter than 12 characters.'); process.exit(1); }

const keep = existsSync(ENV_FILE)
  ? readFileSync(ENV_FILE, 'utf8').split('\n').filter((l) => l && !/^BOTSPACE_(EMAIL|PASSWORD_HASH)=/.test(l))
  : [];
mkdirSync(dirname(ENV_FILE), { recursive: true, mode: 0o700 });
writeFileSync(ENV_FILE, [...keep, `BOTSPACE_EMAIL=${email}`, `BOTSPACE_PASSWORD_HASH=${hashPassword(pw)}`, ''].join('\n'), { mode: 0o600 });
chmodSync(ENV_FILE, 0o600);
console.log(`Saved sign-in for ${email} to ${ENV_FILE}. Restart bot.space to use it.`);
