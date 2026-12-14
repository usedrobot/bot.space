// One live voice call with a bot (Gemini Live). The page talks to Google directly with a single-use token from
// our server; everything the voice model is told is locked into that token. Requests go to the bot's own chat
// through ask_bot, and each answer is handed back to be said when nobody is talking (WHEN_IDLE).
import { api } from './api';
import { fromBase64, fromPcm16, pcmRate, Resampler, toBase64, toPcm16 } from './call-audio';

export type CallStatus = 'connecting' | 'live' | 'reconnecting' | 'ended';
export type CallLine = { who: 'you' | 'bot' | 'note'; text: string };
/** How the bot's voice is played: straight from the audio context, or through an <audio> element (a different
 *  route on Android, tried for Android Auto, where the direct route went silent on 2026-12-14). */
export type CallRoute = 'direct' | 'element';
export type CallView = { status: CallStatus; speaking: boolean; muted: boolean; asking: boolean; lines: CallLine[]; error: string | null; started: number; route: CallRoute };
const ROUTE_KEY = 'botspace.callRoute';

const MAX_CALL_MS = 30 * 60_000;
const CHUNK = 1600; // 100 ms of 16 kHz audio

export class LiveCall {
  view: CallView = { status: 'connecting', speaking: false, muted: false, asking: false, lines: [], error: null, started: Date.now(),
    route: localStorage.getItem(ROUTE_KEY) === 'element' ? 'element' : 'direct' };
  private out: AudioNode | null = null;
  private el: HTMLAudioElement | null = null;
  // The call log: audio goes phone ↔ Google, so this is the only record of what the phone did. Sent at the end.
  private diag = { events: [] as [number, string][], chunksIn: 0, secondsIn: 0, interrupted: 0, chunksOut: 0, snap: null as ReturnType<typeof setInterval> | null };
  private note(e: string) { if (this.diag.events.length < 250) this.diag.events.push([Date.now() - this.view.started, e.slice(0, 300)]); }
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private mic: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private resampler: Resampler | null = null;
  private pending: number[] = [];
  private playAt = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private handle: string | null = null;
  private heard = '';
  private cancelled = new Set<string>();
  private ending = false;
  private wake: { release: () => Promise<void> } | null = null;
  private cap: ReturnType<typeof setTimeout> | null = null;
  private live = { you: '', bot: '' };

  constructor(private bot: string, private onChange: (v: CallView) => void) {}

  private set(patch: Partial<CallView>) { this.view = { ...this.view, ...patch }; this.onChange(this.view); }
  private line(who: CallLine['who'], text: string) {
    const t = text.trim(); if (!t) return;
    this.set({ lines: [...this.view.lines, { who, text: t }].slice(-40) });
  }

  /** Must run from a tap: it opens the mic and the audio context. */
  async start() {
    try {
      this.note(`ua ${navigator.userAgent} standalone=${matchMedia('(display-mode: standalone)').matches}`);
      this.ctx = new AudioContext();
      const ctx = this.ctx;
      ctx.onstatechange = () => this.note(`ctx ${ctx.state}`);
      await ctx.resume();
      this.applyRoute(this.view.route);
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      const track = this.mic.getAudioTracks()[0];
      if (track) {
        this.note(`mic "${track.label}" ${JSON.stringify(track.getSettings())}`);
        track.onmute = () => this.note('mic muted by system'); track.onunmute = () => this.note('mic unmuted by system'); track.onended = () => this.note('mic ended');
      }
      this.note(`ctx rate=${ctx.sampleRate} base=${ctx.baseLatency} out=${(ctx as any).outputLatency} sinkId=${'setSinkId' in ctx}`);
      void this.devices('start');
      navigator.mediaDevices.addEventListener('devicechange', this.onDevices);
      document.addEventListener('visibilitychange', this.onVisible);
      this.diag.snap = setInterval(() => this.note(`snap ctx=${ctx.state} t=${ctx.currentTime.toFixed(1)} playAt=${this.playAt.toFixed(1)} queued=${this.sources.size} el=${this.el ? (this.el.paused ? 'paused' : 'playing') : '-'} hidden=${document.hidden}`), 5000);
      await this.ctx.audioWorklet.addModule('/mic-worklet.js');
      const src = this.ctx.createMediaStreamSource(this.mic);
      this.node = new AudioWorkletNode(this.ctx, 'mic-tap');
      this.resampler = new Resampler(this.ctx.sampleRate);
      this.node.port.onmessage = (e) => this.onMic(e.data as Float32Array);
      const sink = this.ctx.createGain(); sink.gain.value = 0;
      src.connect(this.node); this.node.connect(sink); sink.connect(this.ctx.destination);
      try { this.wake = await (navigator as any).wakeLock?.request('screen') ?? null; } catch { /* no wake lock */ }
      this.cap = setTimeout(() => { this.line('note', 'Calls end after 30 minutes.'); void this.end(); }, MAX_CALL_MS);
      await this.connect();
    } catch (e: any) {
      const msg = e?.name === 'NotAllowedError' ? 'The microphone is blocked for this site. Allow it in the browser settings.' : String(e?.message ?? e);
      this.set({ error: msg });
      await this.end();
    }
  }

  private async connect() {
    const t = await api.callToken(this.bot, this.handle ?? undefined);
    if (this.ending) return;
    const ws = new WebSocket(`${t.url}?access_token=${encodeURIComponent(t.token)}`);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ setup: { model: t.model } }));
    ws.onmessage = async (e) => {
      const raw = typeof e.data === 'string' ? e.data : await (e.data as Blob).text();
      let m: any; try { m = JSON.parse(raw); } catch { return; }
      if (ws === this.ws) this.onServer(m);
    };
    ws.onclose = (e) => {
      this.note(`ws close ${e.code} ${e.reason}`);
      if (ws !== this.ws || this.ending) return;
      // Google closes connections after about ten minutes; resume the same call on a fresh token.
      if (this.handle) { this.set({ status: 'reconnecting' }); void this.connect().catch((x) => { this.set({ error: String(x?.message ?? x) }); void this.end(); }); }
      else { this.set({ error: e.reason || 'The call dropped.' }); void this.end(); }
    };
  }

  private onServer(m: any) {
    if (m.setupComplete) { this.note('setupComplete'); this.set({ status: 'live' }); return; }
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) { this.handle = m.sessionResumptionUpdate.newHandle; return; }
    if (m.goAway) { this.ws?.close(); return; } // onclose resumes
    if (m.toolCallCancellation?.ids) { for (const id of m.toolCallCancellation.ids) this.cancelled.add(String(id)); return; }
    if (m.toolCall?.functionCalls) { for (const fc of m.toolCall.functionCalls) void this.onTool(fc); return; }
    const sc = m.serverContent;
    if (!sc) return;
    for (const p of sc.modelTurn?.parts ?? []) if (p.inlineData?.data) this.play(p.inlineData.data, p.inlineData.mimeType);
    if (sc.inputTranscription?.text) { this.live.you += sc.inputTranscription.text; this.heard += sc.inputTranscription.text; }
    if (sc.outputTranscription?.text) this.live.bot += sc.outputTranscription.text;
    if (sc.interrupted) { this.diag.interrupted++; this.flush(); }
    if (sc.turnComplete || sc.interrupted) {
      this.line('you', this.live.you); this.line('bot', this.live.bot);
      this.live = { you: '', bot: '' };
    }
  }

  private async onTool(fc: { id: string; name: string; args?: any }) {
    const asked = this.ws;
    const reply = (result: string) => {
      if (this.cancelled.has(fc.id) || this.ending || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (this.ws === asked) {
        this.ws.send(JSON.stringify({ toolResponse: { functionResponses: [{ id: fc.id, name: fc.name, response: { result, scheduling: 'WHEN_IDLE' } }] } }));
      } else {
        // Reconnected since: that call id belongs to the old connection, so hand the answer over as a turn.
        this.ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: `(The bot's answer to the earlier request arrived: ${result})` }] }], turnComplete: true } }));
      }
    };
    if (fc.name === 'end_call') {
      reply('ok');
      // Let the goodbye finish playing first.
      const wait = Math.min(6000, Math.max(0, (this.playAt - (this.ctx?.currentTime ?? 0)) * 1000) + 400);
      setTimeout(() => void this.end(), wait);
      return;
    }
    if (fc.name !== 'ask_bot') { reply('Unknown tool.'); return; }
    const request = String(fc.args?.request ?? '');
    const heard = this.heard; this.heard = '';
    this.line('note', `Asked: ${request}`);
    this.set({ asking: true });
    let result: string;
    try {
      let s = await api.callAsk(this.bot, request, heard);
      while (s.state === 'running' && !this.ending) {
        await new Promise((r) => setTimeout(r, 2000));
        s = { ...s, ...(await api.callAskState(this.bot, s.id)) };
      }
      result = s.result ?? 'No answer.';
    } catch (e: any) { result = `The request failed: ${String(e?.message ?? e)}`; }
    this.set({ asking: false });
    reply(result);
  }

  private onMic(block: Float32Array) {
    if (this.view.muted || !this.resampler || this.view.status !== 'live') return;
    const s = this.resampler.push(block);
    for (let i = 0; i < s.length; i++) this.pending.push(s[i]);
    while (this.pending.length >= CHUNK) {
      const chunk = Float32Array.from(this.pending.splice(0, CHUNK));
      this.diag.chunksOut++;
      this.ws?.send(JSON.stringify({ realtimeInput: { audio: { data: toBase64(toPcm16(chunk)), mimeType: 'audio/pcm;rate=16000' } } }));
    }
  }

  private play(b64: string, mime?: string) {
    if (!this.ctx) return;
    const f = fromPcm16(fromBase64(b64));
    if (!f.length) return;
    const buf = this.ctx.createBuffer(1, f.length, pcmRate(mime));
    buf.getChannelData(0).set(f);
    const src = this.ctx.createBufferSource();
    src.buffer = buf; src.connect(this.out ?? this.ctx.destination);
    this.diag.chunksIn++; this.diag.secondsIn += buf.duration;
    this.playAt = Math.max(this.playAt, this.ctx.currentTime + 0.05);
    src.start(this.playAt);
    this.playAt += buf.duration;
    this.sources.add(src);
    if (!this.view.speaking) this.set({ speaking: true });
    src.onended = () => { this.sources.delete(src); if (!this.sources.size) this.set({ speaking: false }); };
  }

  /** You talked over the bot: drop what it was about to say. */
  private flush() {
    for (const s of this.sources) { try { s.stop(); } catch { /* done */ } }
    this.sources.clear();
    this.playAt = 0;
    this.set({ speaking: false });
  }

  private onDevices = () => void this.devices('change');
  private onVisible = () => this.note(`visibility ${document.visibilityState}`);
  private async devices(why: string) {
    try {
      const d = await navigator.mediaDevices.enumerateDevices();
      this.note(`devices ${why}: ${d.filter((x) => x.kind !== 'videoinput').map((x) => `${x.kind}:${x.label || '?'}`).join(' | ')}`);
    } catch (e: any) { this.note(`devices failed ${e?.message}`); }
  }

  /** Switch how the bot's voice is played (see CallRoute). Remembered for the next call. */
  setRoute(route: CallRoute) {
    localStorage.setItem(ROUTE_KEY, route);
    this.applyRoute(route);
    this.set({ route });
  }

  private applyRoute(route: CallRoute) {
    if (!this.ctx) return;
    this.note(`route ${route}`);
    if (route === 'element') {
      const dest = this.ctx.createMediaStreamDestination();
      this.el?.pause();
      this.el = new Audio();
      this.el.srcObject = dest.stream;
      this.el.play().then(() => this.note('element playing'), (e) => this.note(`element play failed ${e?.name} ${e?.message}`));
      this.out = dest;
    } else {
      this.el?.pause(); this.el = null;
      this.out = this.ctx.destination;
    }
  }

  setMuted(muted: boolean) {
    this.set({ muted });
    this.pending = [];
    if (muted && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }

  async end() {
    if (this.ending) return;
    this.ending = true;
    if (this.cap) clearTimeout(this.cap);
    if (this.diag.snap) clearInterval(this.diag.snap);
    navigator.mediaDevices?.removeEventListener('devicechange', this.onDevices);
    document.removeEventListener('visibilitychange', this.onVisible);
    this.note(`end error=${this.view.error ?? ''}`);
    const { snap: _snap, ...log } = this.diag;
    void api.callLog(this.bot, { ...log, route: this.view.route, status: this.view.status, ms: Date.now() - this.view.started });
    this.el?.pause(); this.el = null;
    try { this.ws?.close(1000); } catch { /* closed */ }
    this.ws = null;
    this.flush();
    this.mic?.getTracks().forEach((t) => t.stop());
    this.node?.disconnect();
    try { await this.ctx?.close(); } catch { /* closed */ }
    try { await this.wake?.release(); } catch { /* released */ }
    this.line('you', this.live.you); this.line('bot', this.live.bot);
    this.set({ status: 'ended', speaking: false, asking: false });
  }
}
