/** WAV 录音：AudioContext 取 PCM，停止时编码为 16 位单声道 WAV（无损，不用 MediaRecorder/webm） */
export class WavRecorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private proc: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = 48000;

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    this.ctx = new Ctx() as AudioContext;
    this.sampleRate = this.ctx.sampleRate;
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.proc = this.ctx.createScriptProcessor(4096, 1, 1);
    this.chunks = [];
    this.proc.onaudioprocess = (e) => {
      this.chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    // ScriptProcessor 需接到 destination 才触发回调；经零增益静音输出避免回授
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    src.connect(this.proc);
    this.proc.connect(mute);
    mute.connect(this.ctx.destination);
  }

  /** 停止并返回 WAV 字节；失败时返回空（调用方按出错处理） */
  stop(): ArrayBuffer {
    try { this.proc?.disconnect(); } catch { /* 忽略 */ }
    try { this.stream?.getTracks().forEach((t) => t.stop()); } catch { /* 忽略 */ }
    try { void this.ctx?.close(); } catch { /* 忽略 */ }
    const buf = encodeWav(this.chunks, this.sampleRate);
    this.stream = null;
    this.ctx = null;
    this.proc = null;
    this.chunks = [];
    return buf;
  }

  /** 放弃本次录音：不产出数据 */
  cancel(): void {
    this.chunks = [];
    this.stop();
  }
}

/** PCM Float32 → 16-bit PCM WAV（RIFF 头 44 字节） */
export function encodeWav(chunks: Float32Array[], sampleRate: number): ArrayBuffer {
  const len = chunks.reduce((n, c) => n + c.length, 0);
  const buf = new ArrayBuffer(44 + len * 2);
  const v = new DataView(buf);
  const ws = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF');
  v.setUint32(4, 36 + len * 2, true);
  ws(8, 'WAVE');
  ws(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ws(36, 'data');
  v.setUint32(40, len * 2, true);
  let off = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++, off += 2) {
      const s = Math.max(-1, Math.min(1, c[i]));
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
  }
  return buf;
}
