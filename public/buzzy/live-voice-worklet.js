// Live voice's microphone (live-voice.js openMic): 40 ms frames, collected off the page's thread.
class LiveMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(Math.round(sampleRate * 0.04));
    this.at = 0;
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.frame[this.at++] = input[i];
      if (this.at === this.frame.length) {
        this.port.postMessage(this.frame.slice());
        this.at = 0;
      }
    }
    return true;
  }
}
registerProcessor("bz-live-mic", LiveMic);
