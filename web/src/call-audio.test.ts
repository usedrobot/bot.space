import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromBase64, fromPcm16, pcmRate, Resampler, toBase64, toPcm16 } from './call-audio.ts';

test('48 kHz → 16 kHz keeps one sample in three, across block edges', () => {
  const r = new Resampler(48000);
  const a = r.push(new Float32Array(480).fill(0.5));
  const b = r.push(new Float32Array(480).fill(0.5));
  assert.equal(a.length + b.length, 320);
  assert.ok(Math.abs(a[0] - 0.5) < 1e-6);
});

test('44.1 kHz → 16 kHz comes out at the right rate over a second', () => {
  const r = new Resampler(44100);
  let n = 0;
  for (let i = 0; i < 100; i++) n += r.push(new Float32Array(441)).length;
  assert.ok(Math.abs(n - 16000) <= 2, String(n));
});

test('PCM16 round-trips, clipping out-of-range samples', () => {
  const f = Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2]);
  const back = fromPcm16(toPcm16(f));
  for (const [i, want] of [0, 0.5, -0.5, 1, -1, 1, -1].entries()) assert.ok(Math.abs(back[i] - want) < 1e-3, `${i}`);
  const bytes = toPcm16(Float32Array.from([1]));
  assert.deepEqual([...bytes], [0xff, 0x7f]);
});

test('base64 and mime rate', () => {
  const b = Uint8Array.from([0, 1, 254, 255]);
  assert.deepEqual([...fromBase64(toBase64(b))], [...b]);
  assert.equal(pcmRate('audio/pcm;rate=24000'), 24000);
  assert.equal(pcmRate(undefined), 24000);
});
