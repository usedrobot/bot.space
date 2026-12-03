// /restart and /update: Hermes CLI commands that affect every bot and Telegram. Fixed argv only, no
// browser input reaches the command line; one job at a time; output kept (capped) for the result card.
import { execFile } from 'node:child_process';
import { cliTail } from './commands.js';

export type SystemOp = 'restart' | 'restart-interrupt' | 'update';
export type Job = { op: SystemOp; state: 'running' | 'done' | 'failed'; started: number; finished: number | null; output: string };

/** The exact argv per operation. `hermes gateway restart` without -y refuses (no TTY) while work is live; -y interrupts it. */
export const ARGV: Record<SystemOp, string[]> = {
  restart: ['gateway', 'restart'],
  'restart-interrupt': ['gateway', 'restart', '-y'],
  update: ['update', '--yes'],
};
const TIMEOUT: Record<SystemOp, number> = { restart: 5 * 60_000, 'restart-interrupt': 5 * 60_000, update: 20 * 60_000 };

export class System {
  job: Job | null = null;
  constructor(private bin: string, private onDone: (job: Job) => void = () => {}) {}

  start(op: SystemOp): Job {
    if (this.job?.state === 'running') throw Object.assign(new Error(`a ${this.job.op} is already running`), { code: 409 });
    const job: Job = { op, state: 'running', started: Date.now(), finished: null, output: '' };
    this.job = job;
    execFile(this.bin, ARGV[op], { timeout: TIMEOUT[op], maxBuffer: 4 << 20, env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:/opt/homebrew/bin:${process.env.PATH ?? '/usr/bin:/bin'}` } },
      (err, stdout, stderr) => {
        job.output = cliTail(`${stdout ?? ''}\n${stderr ?? ''}`, 20);
        job.state = err ? 'failed' : 'done';
        job.finished = Date.now();
        this.onDone(job);
      });
    return job;
  }

  /** Read-only: is an update available? (`hermes update --check`) */
  check(): Promise<string> {
    return new Promise((resolve) => {
      execFile(this.bin, ['update', '--check'], { timeout: 90_000, maxBuffer: 1 << 20 },
        (_err, stdout, stderr) => resolve(cliTail(`${stdout ?? ''}\n${stderr ?? ''}`, 8) || 'No answer from hermes update --check.'));
    });
  }
}
