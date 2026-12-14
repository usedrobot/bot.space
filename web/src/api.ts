export type Bot = { name: string; title: string; description: string; isDefault: boolean; hasAvatar: boolean; lastActive: number | null;
  shape: string | null; color: string | null; unread: boolean;
  last: { role: 'user' | 'assistant'; text: string; ts: number } | null; working: boolean };
export type Reaction = { emoji: string; author: string };
export type Diff = { file: string; add: number; del: number; text: string; cut: boolean };
export type Step =
  | { kind: 'tool'; name: string; label: string; context: string; diff?: Diff; secs?: number; done?: boolean; id?: string }
  | { kind: 'thought'; text: string }
  | { kind: 'agent'; goal: string; status: string; id?: string };
export type ChatMessage = { id: string; rowId: number | null; role: 'user' | 'assistant' | 'notice' | 'steps'; text: string; ts: number | null; reactions: Reaction[]; images?: string[];
  /** notice: the full text behind the one-line summary (tap to open). */ detail?: string;
  /** A message another bot sent this one (Bot Mode): that bot's name, shown on the bot side. */ from?: string;
  /** steps: the tool calls, thinking and edits of one stretch of a turn. */ steps?: Step[] };
export type Attached = { kind: 'image' | 'file'; name: string; path: string; mime?: string; ref: string };
export type StagedImage = { path: string; mime: string };
export type Routine = { id: string; name: string; schedule: string; enabled: boolean; nextRun: string | null; lastRun: string | null; lastStatus: string | null;
  prompt: string; promptFull: boolean; deliver: string | null;
  /** Pins ('' = follows the bot), whether its results buzz, and a Run now in progress. */
  model: string; provider: string; reasoning: string; muted: boolean;
  run: { state: 'running' | 'done' | 'failed'; started: number; finished: number | null; error: string | null } | null };
export type RoutineInput = { name: string; schedule: string; prompt: string; model?: string; provider?: string; reasoning?: string };
export type RoutineRun = { id: string; status: string; source: string; at: string };
export type GroupMember = { id: string; profile: string; handle: string; name: string };
export type Group = { id: string; name: string; updatedAt: number; members: GroupMember[]; unread?: boolean };
export type RoomEvent =
  | { seq: number; id: string; ts: number; kind: 'user'; text: string }
  | { seq: number; id: string; ts: number; kind: 'member'; member: string; text: string }
  | { seq: number; id: string; ts: number; kind: 'notice'; member: string; text: string }
  | { seq: number; id: string; ts: number; kind: 'activity'; status: string; discussion: string; thread: string };
export type RoomAction = { kind: string; member: string; taskId: string; generation: number | null; requestId: string | null; text: string; detail: string };
export type RoomStatus = { working: boolean; blocked: boolean; error?: string | null; active: { member: string; status: string; step: string | null }[]; actions: RoomAction[] };
export type GroupLog = { group: Group; seq: number; latest: number; events: RoomEvent[]; status: RoomStatus };
export type LibFile = { area: 'sent' | 'bot'; path: string; name: string; size: number; mtime: number };
export type SavedBrief = { id: string; bot: string; botTitle: string; title: string; summary: string; body: string; created: number };
export type Prompt = { id: string; kind: 'approval' | 'clarify'; text: string; detail: string; choices: string[]; multi: boolean; deadlineAt: number | null };
/** One thing a bot is waiting on you for, across every bot (server-tracked). */
export type Thread = { id: string; name: string; lastActive: number | null };
export type Shelf = { briefs: { id: string; title: string; summary: string; created: number }[];
  made: { path: string; name: string; ts: number | null; image: boolean; size: number }[] };
export type CatalogApp = { slug: string; name: string; description: string; category: string; logo: string | null };
export type AppAccount = { id: string; connector: string; status: string; reason: string | null; label: string; alias: string | null; active: boolean };
export type Usage = { provider: string | null; limits: { name: string; usedPct: number; resets: string | null }[]; other: string[] };
export type Waiting = { bot: string; id: string; kind: 'approval' | 'clarify' | 'connect'; text: string; since: number; deadlineAt: number | null;
  group?: { id: string; name: string } };
export type ConnTarget = { name: string; kind: string; action: string; state: string; alias: string | null;
  connectUrl: string | null; detail: string; instructions: string };
export type Connection = { opId: string; seq: number; deadlineAt: number; settled: boolean; targets: ConnTarget[] };
export type History = { running: boolean; messages: ChatMessage[]; prompts: Prompt[]; connection: Connection | null };
export type BotEvent =
  | { type: 'hello' }
  | { type: 'delta'; text: string }
  | { type: 'step'; label: string }
  | { type: 'tool'; id: string; name: string; label: string; context: string }
  | { type: 'tool.done'; id: string; secs: number | null }
  | { type: 'thought'; text: string }
  | { type: 'agent'; id: string; goal: string; status: string }
  | { type: 'working'; running: boolean }
  | { type: 'complete' }
  | { type: 'prompt'; prompt: Prompt }
  | { type: 'connection'; connection: Connection }
  | { type: 'prompt.settled'; id: string }
  | { type: 'history.changed' }
  | { type: 'aside'; title: string; text: string };

export type Cmd = { name: string; aliases: string[]; args: string; desc: string; group: string; needsArg: boolean };
export type ModelChoices = { model: string; provider: string; providers: { slug: string; name: string; current: boolean; models: string[] }[] };
export type CommandResult = { text?: string; refresh?: boolean; sent?: boolean; restore?: string; models?: ModelChoices;
  confirm?: { op: 'restart' | 'update'; busy: string[]; detail: string } };
export type Context = { used: number; max: number; pct: number; estimated: boolean };
export type ChatInfo = { model: string; provider: string; yolo: boolean; reasoning: string; fast: boolean; updateBehind: number | null; context: Context | null };
export type SystemOp = 'restart' | 'restart-interrupt' | 'update';
export type Job = { op: SystemOp; state: 'running' | 'done' | 'failed'; started: number; finished: number | null; output: string };

export class SignedOut extends Error {}

async function req<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const r = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  if (r.status === 401) throw new SignedOut();
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
  return body as T;
}

export type CallToken = { token: string; model: string; url: string; expiresAt: number };
export type AskState = { id?: string; state: 'running' | 'done'; result: string | null };
export type ScheduledCall = { id: string; bot: string; at: number; note: string };

export const api = {
  callToken: (bot: string, handle?: string) => req<CallToken>(`/api/bots/${bot}/call/token`, { method: 'POST', json: handle ? { handle } : {} }),
  callAsk: (bot: string, request: string, heard: string) => req<AskState & { id: string }>(`/api/bots/${bot}/call/ask`, { method: 'POST', json: { request, heard } }),
  callLog: (bot: string, log: unknown) => fetch(`/api/bots/${bot}/call/log`, { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(log) }).catch(() => undefined),
  callAskState: (bot: string, id: string) => req<AskState>(`/api/bots/${bot}/call/ask/${encodeURIComponent(id)}`),
  calls: () => req<{ calls: ScheduledCall[]; devices: number; voice: boolean }>('/api/calls'),
  scheduleCall: (bot: string, at: number, note: string) => req<ScheduledCall>('/api/calls', { method: 'POST', json: { bot, at, note } }),
  cancelCall: (id: string) => req(`/api/calls/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  me: () => req<{ signedIn: boolean }>('/api/me'),
  login: (email: string, password: string) => req('/api/login', { method: 'POST', json: { email, password } }),
  logout: () => req('/api/logout', { method: 'POST', json: {} }),
  bots: () => req<{ bots: Bot[] }>('/api/bots').then((r) => r.bots),
  live: () => req<{ incidents: { lastStart: number | null; days: number | null; bestDays: number | null } }>('/api/live'),
  history: (bot: string) => req<History>(`/api/bots/${bot}/history`),
  send: (bot: string, text: string, clientId: string, images: StagedImage[] = []) => req(`/api/bots/${bot}/send`, { method: 'POST', json: { text, clientId, images } }),
  stop: (bot: string) => req<{ stopped: boolean; wasRunning: boolean }>(`/api/bots/${bot}/stop`, { method: 'POST', json: {} }),
  answer: (bot: string, promptId: string, reply: string) => req(`/api/bots/${bot}/answer`, { method: 'POST', json: { promptId, reply } }),
  usage: () => req('/api/usage') as Promise<Usage>,
  connections: () => req('/api/connections') as Promise<{ catalog: CatalogApp[]; accounts: AppAccount[] }>,
  connectApp: (slug: string, connectionId?: string) => req('/api/connections/connect', { method: 'POST', json: { slug, connectionId } }) as Promise<{ url: string | null; state: string | null; detail: string | null }>,
  version: () => req('/api/version') as Promise<{ commit: string | null; dirty?: boolean; at?: string }>,
  connection: (bot: string, opId: string, verb: 'skip' | 'continue' | 'retry', target?: string) =>
    req(`/api/bots/${bot}/connection`, { method: 'POST', json: { opId, verb, target } }),
  react: (bot: string, rowId: number, emoji: string | null) =>
    req<{ rowId: number; reactions: Reaction[] }>(`/api/bots/${bot}/react`, { method: 'POST', json: { rowId, emoji } }),
  attach: (bot: string, name: string, mime: string, data: string) =>
    req<Attached>(`/api/bots/${bot}/attach`, { method: 'POST', json: { name, mime, data } }),
  routines: (bot: string) => req<{ routines: Routine[] }>(`/api/bots/${bot}/routines`).then((r) => r.routines),
  threads: (bot: string) => req<{ threads: Thread[] }>(`/api/bots/${bot}/threads`).then((r) => r.threads),
  createThread: (bot: string, name: string) => req<Thread>(`/api/bots/${bot}/threads`, { method: 'POST', json: { name } }),
  thread: (bot: string, id: string) => req<{ running: boolean; messages: ChatMessage[]; prompts: Prompt[] }>(`/api/bots/${bot}/threads/${encodeURIComponent(id)}`),
  threadSend: (bot: string, id: string, text: string, clientId: string) => req(`/api/bots/${bot}/threads/${encodeURIComponent(id)}/send`, { method: 'POST', json: { text, clientId } }),
  threadStop: (bot: string, id: string) => req(`/api/bots/${bot}/threads/${encodeURIComponent(id)}/stop`, { method: 'POST', json: {} }),
  threadAnswer: (bot: string, id: string, promptId: string, text: string) => req(`/api/bots/${bot}/threads/${encodeURIComponent(id)}/answer`, { method: 'POST', json: { promptId, text } }),
  archiveThread: (bot: string, id: string) => req(`/api/bots/${bot}/threads/${encodeURIComponent(id)}/archive`, { method: 'POST', json: {} }),
  shelf: (bot: string) => req<Shelf>(`/api/bots/${bot}/shelf`),
  files: (bot: string) => req<{ files: LibFile[] }>(`/api/bots/${bot}/files`).then((r) => r.files),
  createBot: (title: string, description: string, look: { shape?: string; color?: string } = {}) =>
    req<{ name: string }>('/api/bots', { method: 'POST', json: { title, description, ...look } }),
  setLook: (bot: string, look: { shape: string; color: string }) =>
    req<{ ok: true }>(`/api/bots/${encodeURIComponent(bot)}/look`, { method: 'PUT', json: look }),
  pushKey: () => req<{ key: string }>('/api/push'),
  pushSubscribe: (subscription: unknown) => req('/api/push/subscribe', { method: 'POST', json: { subscription } }),
  pushUnsubscribe: (endpoint: string) => req('/api/push/unsubscribe', { method: 'POST', json: { endpoint } }),
  seen: (bot: string) => req(`/api/bots/${bot}/seen`, { method: 'POST', json: {} }),
  addRoutine: (bot: string, r: RoutineInput) => req<{ id: string }>(`/api/bots/${bot}/routines`, { method: 'POST', json: r }),
  editRoutine: (bot: string, id: string, r: RoutineInput) => req(`/api/bots/${bot}/routines/${encodeURIComponent(id)}`, { method: 'PUT', json: r }),
  routineRuns: (bot: string, id: string) => req<{ runs: RoutineRun[] }>(`/api/bots/${bot}/routines/${encodeURIComponent(id)}/runs`).then((r) => r.runs),
  routineModels: (bot: string) => req<{ model: string; provider: string; models: string[] }>(`/api/bots/${bot}/routine-models`),
  routineOp: (bot: string, id: string, op: 'pause' | 'resume' | 'remove' | 'run' | 'mute' | 'unmute') => req(`/api/bots/${bot}/routines/${encodeURIComponent(id)}/${op}`, { method: 'POST', json: {} }),
  groups: () => req<{ groups: Group[] }>('/api/groups').then((r) => r.groups),
  createGroup: (name: string, bots: string[]) => req<Group>('/api/groups', { method: 'POST', json: { name, bots } }),
  groupLog: (id: string, since: number) => req<GroupLog>(`/api/groups/${encodeURIComponent(id)}?since=${since}`),
  groupSend: (id: string, text: string, clientId: string) => req(`/api/groups/${encodeURIComponent(id)}/send`, { method: 'POST', json: { text, clientId } }),
  groupOp: (id: string, op: 'stop' | 'continue' | 'approve' | 'retry', body: Record<string, unknown> = {}) =>
    req(`/api/groups/${encodeURIComponent(id)}/${op}`, { method: 'POST', json: body }),
  saveBrief: (bot: string, b: { title: string; summary: string; body: string; written?: number }) =>
    req<{ id: string }>('/api/briefs', { method: 'POST', json: { bot, ...b } }).then((r) => r.id),
  brief: (id: string) => req<SavedBrief>(`/api/briefs/${encodeURIComponent(id)}`),
  commands: () => req<{ commands: Cmd[] }>('/api/commands').then((r) => r.commands),
  info: (bot: string) => req<ChatInfo>(`/api/bots/${bot}/info`),
  command: (bot: string, name: string, arg: string) => req<CommandResult>(`/api/bots/${bot}/command`, { method: 'POST', json: { name, arg } }),
  setModel: (bot: string, v: { model: string; provider: string; global: boolean; confirm?: string | boolean }) =>
    req<{ text: string } | { confirm: string | true; message: string }>(`/api/bots/${bot}/model`, { method: 'POST', json: v }),
  system: () => req<{ job: Job | null }>('/api/system').then((r) => r.job),
  updateCheck: () => req<{ text: string }>('/api/system/update-check').then((r) => r.text),
  systemStart: (op: SystemOp) => req<{ job: Job }>(`/api/system/${op}`, { method: 'POST', json: {} }).then((r) => r.job),
  fileUrl: (bot: string, f: LibFile) => `/api/bots/${bot}/files/${f.area}/${f.path.split('/').map(encodeURIComponent).join('/')}`,
};

/** Live events for one chat. Reconnects with backoff; *onOpen* fires on every (re)connect so the caller refetches history. */
export function stream(bot: string, onEvent: (e: BotEvent) => void, onOpen: () => void, onState: (up: boolean) => void) {
  let ws: WebSocket | null = null;
  let stopped = false;
  let delay = 500;
  let timer: number | undefined;
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/api/bots/${bot}/stream`);
    ws.onmessage = (m) => {
      const e = JSON.parse(m.data) as BotEvent;
      if (e.type === 'hello') { delay = 500; onState(true); onOpen(); return; }
      onEvent(e);
    };
    ws.onclose = () => {
      onState(false);
      if (stopped) return;
      timer = window.setTimeout(open, delay);
      delay = Math.min(delay * 2, 10_000);
    };
  };
  open();
  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    if (ws?.readyState === WebSocket.CLOSED) { clearTimeout(timer); delay = 500; open(); }
    else if (ws?.readyState === WebSocket.OPEN) onOpen(); // a phone back from sleep may have missed events
  };
  document.addEventListener('visibilitychange', wake);
  return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); ws?.close(); };
}

/** Which bots are mid-turn, for every avatar's working ring. The server sends the full list on connect and on each change. */
export type Visit = { from: string; to: string; at: number };
export function activity(onBusy: (bots: string[]) => void, onWaiting: (items: Waiting[]) => void = () => {}, onVisit: (v: Visit) => void = () => {}) {
  let ws: WebSocket | null = null;
  let stopped = false;
  let delay = 1000;
  let timer: number | undefined;
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/api/activity`);
    ws.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === 'working') { delay = 1000; onBusy(e.bots); }
      if (e.type === 'waiting') onWaiting(e.items);
      if (e.type === 'visit' && e.visit) onVisit(e.visit);
    };
    ws.onclose = () => {
      if (stopped) return;
      timer = window.setTimeout(open, delay);
      delay = Math.min(delay * 2, 15_000);
    };
  };
  open();
  const wake = () => { if (document.visibilityState === 'visible' && ws?.readyState === WebSocket.CLOSED) { clearTimeout(timer); delay = 1000; open(); } };
  document.addEventListener('visibilitychange', wake);
  return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); ws?.close(); };
}
