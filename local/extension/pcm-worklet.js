// Each input sample spans 16,000 ticks. Each output sample spans sampleRate
// ticks. Carry fractional samples across render quanta to avoid timing drift
// at 44.1 kHz and other rates that are not multiples of 16 kHz.
class KikuPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new DataView(new ArrayBuffer(3200));
    this.offset = 0;
    this.ticks = 0;
    this.sum = 0;
  }

  process([channels]) {
    if (!channels.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0;
      for (let c = 0; c < channels.length; c++) value += channels[c][i];
      value /= channels.length;

      let remaining = 16000;
      while (remaining > 0) {
        const weight = Math.min(remaining, sampleRate - this.ticks);
        this.sum += value * weight;
        remaining -= weight;
        this.ticks += weight;
        if (this.ticks === sampleRate) {
          const sample = Math.round(32768 * this.sum / sampleRate);
          this.frame.setInt16(this.offset, Math.min(32767, Math.max(-32768, sample)), true);
          this.ticks = this.sum = 0;
          this.offset += 2;
          if (this.offset === this.frame.byteLength) {
            const { buffer } = this.frame;
            this.port.postMessage(buffer, [buffer]);
            this.frame = new DataView(new ArrayBuffer(3200));
            this.offset = 0;
          }
        }
      }
    }
    return true;
  }
}

registerProcessor('kiku-pcm', KikuPCM);
