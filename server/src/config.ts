import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const ENV_FILE = process.env.BOTSPACE_ENV_FILE ?? join(homedir(), '.config', 'bot.space', 'env');

/** KEY=value lines; values taken literally (no shell expansion). */
function loadEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export function loadConfig() {
  const env = { ...loadEnvFile(ENV_FILE), ...process.env };
  return {
    host: '127.0.0.1',
    port: Number(env.BOTSPACE_PORT ?? 8787),
    email: env.BOTSPACE_EMAIL ?? '',
    passwordHash: env.BOTSPACE_PASSWORD_HASH ?? '',
    hermesBase: env.BOTSPACE_HERMES_BASE ?? 'http://127.0.0.1:9120',
    hermesBin: env.BOTSPACE_HERMES_BIN ?? join(homedir(), '.local', 'bin', 'hermes'),
    /** Hermes's home folder: bot.space keeps its own skills (hermes/skills/) installed in it and each profile. */
    hermesHome: env.BOTSPACE_HERMES_HOME ?? join(homedir(), '.hermes'),
    /** Hermes's gateway start ledger (one epoch-seconds line per start): the Live view's incident sign. */
    gatewayStarts: env.BOTSPACE_GATEWAY_STARTS ?? join(homedir(), '.hermes', 'gateway-starts.log'),
    /** The one browser origin allowed to mutate (the Tailscale Serve URL); unset in dev = same-origin only. */
    publicOrigin: env.BOTSPACE_PUBLIC_ORIGIN ?? '',
    webDist: env.BOTSPACE_WEB_DIST ?? join(import.meta.dirname, '..', '..', 'web', 'dist'),
    sessionTtlMs: 30 * 24 * 3600_000,
    briefsDir: env.BOTSPACE_BRIEFS_DIR ?? join(homedir(), '.config', 'bot.space', 'briefs'),
    seenFile: env.BOTSPACE_SEEN_FILE ?? join(homedir(), '.config', 'bot.space', 'seen.json'),
    pushKeyFile: env.BOTSPACE_PUSH_KEY_FILE ?? join(homedir(), '.config', 'bot.space', 'vapid.json'),
    pushSubsFile: env.BOTSPACE_PUSH_SUBS_FILE ?? join(homedir(), '.config', 'bot.space', 'push.json'),
    sessionsFile: env.BOTSPACE_SESSIONS_FILE ?? join(homedir(), '.config', 'bot.space', 'sessions.json'),
  };
}
export type Config = ReturnType<typeof loadConfig>;
