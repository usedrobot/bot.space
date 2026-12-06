// Audio plumbing for live calls: mic samples → 16 kHz PCM16 (base64) for Gemini Live, and its 24 kHz PCM16 back.

/** Averages `input` (at `fromRate`) down to `toRate`, keeping the fractional position between blocks. */
export class Resampler {
  private pos = 0;
  private acc = 0;
  private n = 0;
  private fromRate: number;
  private toRate: number;
  constructor(fromRate: number, toRate = 16000) { this.fromRate = fromRate; this.toRate = toRate; }
  push(input: Float32Array): Float32Array {
    if (this.fromRate === this.toRate) return input;
    const step = this.fromRate / this.toRate;
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
      this.acc += input[i]; this.n++;
      this.pos += 1;
      if (this.pos >= step) { out.push(this.acc / this.n); this.acc = 0; this.n = 0; this.pos -= step; }
    }
    return Float32Array.from(out);
  }
}

/** Float samples (-1..1) → little-endian PCM16 bytes. */
export function toPcm16(f: Float32Array): Uint8Array {
  const out = new Uint8Array(f.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    v.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}

/** Little-endian PCM16 bytes → float samples. */
export function fromPcm16(b: Uint8Array): Float32Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = new Float32Array(Math.floor(b.byteLength / 2));
  for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true) / 0x8000;
  return out;
}

export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Rate from a mime like "audio/pcm;rate=24000" (24 kHz when absent, as the docs give for output). */
export const pcmRate = (mime: string | undefined) => Number(/rate=(\d+)/.exec(mime ?? '')?.[1]) || 24000;
