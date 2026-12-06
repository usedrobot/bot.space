// bot.space call microphone: hands each block of mic samples (Float32, at the context's own rate) to the page,
// which resamples to 16 kHz PCM16 for Gemini Live. Output stays silent.
class MicTap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('mic-tap', MicTap);
