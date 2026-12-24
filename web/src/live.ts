import { send, url } from './api.ts';
import { addText } from '../../shared/lines.ts';
import { FACE_RATE, rounded, usualPose, type FacePoint, type Facing, type Pose } from '../../shared/face.ts';
import type { Line, LiveEvent, MoodPoint, MoodReading, Segment } from '../../shared/types.ts';

// 服务端只收 5 分钟以内的录像，留 5 秒给收尾
export const MAX_SECONDS = 295;
/** 和服务端 live.ts 里的一样，两头的声音都不用再转。 */
const RATE = 24000;
/** 顾客的声音攒了这么多秒还没放，就算落后了。 */
const BEHIND = 0.4;
const QUIET = 100;
/** 顾客的声音放完、又静了这么多秒，才算轮到员工。短了，他两句话中间换口气也会被当成说完了。 */
const DONE = 1.2;
/** 接通后对方不说话也一直有声音过来，实测最多顿 1.1 秒。这么多秒都没有，就是断线了。 */
const SILENT_SECONDS = 8;
/** 员工的声音攒够 0.1 秒发一次。 */
const SEND = RATE / 10;
const KEEP_SECONDS = 12;
/** 员工低下头、转开脸超过这么多毫秒，顾客才当回事。 */
const TURNED = 1500;
/** 麦克风的声音大到这个程度，就算员工开过口。安静的房间约 0.01，正常说话在 0.1 以上。 */
const VOICE = 0.05;

export interface Start { levelId: string; mode: 'practice' | 'exam' | 'retry'; staff: string; parentId: string | null; segment: Segment | null; focus: string | null; guest: string | null }
export interface Snapshot { seconds: number; lines: Line[]; reading: MoodReading | null }
/** 录完的一次对话。是谁、哪一关都在开始时由服务端记在 call 名下，保存时只报 call，重复保存也认得出是同一次。 */
export interface Recorded { call: string; video: Blob; staffAudio: Blob; customerAudio: Blob; lines: Line[]; moods: MoodPoint[]; satisfaction: { at: number; value: number }[]; face: FacePoint[]; duration: number; /** 员工开过口。断线时文字可能还没回来，所以也听声音。 */ spoke: boolean }

const TAP = `registerProcessor('tap',class extends AudioWorkletProcessor{process(i){const c=i[0][0];if(c)this.port.postMessage(c.slice());return true}})`;

function wav(chunks: Float32Array[]): string {
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const v = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  let at = 44;
  for (const c of chunks) for (const x of c) { v.setInt16(at, Math.max(-1, Math.min(1, x)) * 32767, true); at += 2; }
  let bin = '';
  const bytes = new Uint8Array(v.buffer);
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `data:audio/wav;base64,${btoa(bin)}`;
}

export function record(stream: MediaStream, options?: MediaRecorderOptions) {
  const parts: Blob[] = [];
  const r = new MediaRecorder(stream, options);
  r.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
  const stopped = new Promise<Blob>(ok => { r.onstop = () => ok(new Blob(parts, { type: r.mimeType })); });
  r.start(1000);
  return () => { if (r.state !== 'inactive') r.stop(); return stopped; };
}

/** 一次对话：接通 AI 顾客，同时录下员工画面和两路声音。 */
export class Conversation {
  private ws = new WebSocket(new URL(url('/live/session'), location.href.replace(/^http/, 'ws')));
  private ctx = new AudioContext({ sampleRate: RATE });
  private out = this.ctx.createGain();
  private meter = this.ctx.createAnalyser();
  private playAt = 0;
  /** 顾客最后那点说话声放到什么时候，按 ctx 的钟。0 是还没开过口。 */
  private voicedUntil = 0;
  private heardAt = 0;
  private unsent: number[] = [];
  private stops: (() => Promise<Blob>)[] = [];
  private t0 = 0;
  /** 会话开始到录像开始差了几秒。字幕按会话计时，回放按录像计时，要减掉这一段。 */
  private sessionStart = 0;
  private lines: Line[] = [];
  private moods: MoodPoint[] = [{ at: 0, mood: '认真听' }];
  private satisfaction: { at: number; value: number }[] = [];
  private reading: MoodReading | null = null;
  private pcm: Float32Array[] = [];
  private loud = false;
  private frames: string[] = [];
  private face: FacePoint[] = [];
  private pose: { at: number; now: Pose | null } | null = null;
  /** 员工正看着哪里、从什么时候起，和上一次问心情时看着哪里。 */
  private facing: Facing | null = 'look';
  private turnedAt = 0;
  private felt: Facing | null = 'look';
  private timer = 0;
  private faceTimer = 0;
  private asking = false;
  private changed = false;
  private closing = false;
  private closed: () => void = () => {};
  /** 断线时做什么：接通前算没接通，接通后交给页面留住录像。 */
  private lost: () => void = () => {};
  private call = crypto.randomUUID();

  private camera: MediaStream;
  private start: Start;
  private onChange: (s: Snapshot) => void;
  private onEnd: () => void;
  private onDrop: () => void;

  constructor(camera: MediaStream, start: Start, on: { change: (s: Snapshot) => void; end: () => void; drop: () => void }) {
    this.camera = camera; this.start = start; this.onChange = on.change; this.onEnd = on.end; this.onDrop = on.drop;
    this.ws.binaryType = 'arraybuffer';
  }

  private get seconds() { return this.t0 ? (performance.now() - this.t0) / 1000 : 0; }

  async connect(preview: HTMLVideoElement) {
    await this.ctx.resume();
    await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' })));
    this.out.connect(this.ctx.destination);
    this.out.connect(this.meter);
    const started = new Promise<void>((ok, bad) => {
      const late = setTimeout(() => bad(new Error('等太久没接通，请再试一次')), 20000);
      this.lost = () => { clearTimeout(late); bad(new Error('没接通，请再试一次')); };
      this.ws.onmessage = m => {
        if (typeof m.data !== 'string') { this.play(m.data as ArrayBuffer); return; }
        const e = JSON.parse(m.data) as LiveEvent;
        if (e.type === 'started') { clearTimeout(late); this.sessionStart = performance.now() - e.age * 1000; ok(); }
        else if (e.type === 'text') this.hear(e.who, e.text, e.start, e.end);
        else if (e.type === 'closed') this.closed();
        else { clearTimeout(late); bad(new Error(e.error)); }
      };
    });
    this.ws.onclose = () => { this.closed(); if (!this.closing) this.lost(); };
    const { levelId, staff, mode, parentId, segment, focus, guest } = this.start;
    const hello = JSON.stringify({ call: this.call, levelId, staff, mode, parentId, segment, focus, guest });
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(hello); else this.ws.onopen = () => this.ws.send(hello);
    await started;
    if (this.closing) return; // 等着接通时已经不练了
    this.capture(preview);
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('没接通，请再试一次');
    this.lost = this.onDrop;
  }

  /** 顾客的声音一小段一小段地来，首尾相接排着放。网络顿一下，攒着的会一起到，就跳过没说话的几段，追回实时。 */
  private play(sound: ArrayBuffer) {
    const pcm = new Int16Array(sound);
    this.heardAt = performance.now();
    if (!pcm.length || this.ctx.state === 'closed') return;
    const silent = pcm.every(x => Math.abs(x) < QUIET);
    if (silent && this.playAt - this.ctx.currentTime > BEHIND) return;
    const buffer = this.ctx.createBuffer(1, pcm.length, RATE);
    buffer.copyToChannel(Float32Array.from(pcm, x => x / 32768), 0);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.out);
    if (this.playAt < this.ctx.currentTime) this.playAt = this.ctx.currentTime + 0.15;
    source.start(this.playAt);
    this.playAt += buffer.duration;
    if (!silent) this.voicedUntil = this.playAt;
  }

  private sendSound() { if (this.unsent.length && this.ws.readyState === WebSocket.OPEN) this.ws.send(Int16Array.from(this.unsent.splice(0))); }

  private capture(preview: HTMLVideoElement) {
    const mic = this.ctx.createMediaStreamSource(new MediaStream(this.camera.getAudioTracks()));
    const both = this.ctx.createMediaStreamDestination();
    mic.connect(both);
    this.out.connect(both);
    const customer = this.ctx.createMediaStreamDestination();
    this.out.connect(customer);
    const tap = new AudioWorkletNode(this.ctx, 'tap');
    tap.port.onmessage = e => {
      if (this.closing) return;
      const sound = e.data as Float32Array;
      for (const x of sound) this.unsent.push(Math.max(-1, Math.min(1, x)) * 32767);
      if (this.unsent.length >= SEND) this.sendSound();
      this.loud ||= sound.some(x => Math.abs(x) > VOICE);
      this.pcm.push(sound);
      if (this.pcm.length > (KEEP_SECONDS * RATE) / 128) this.pcm.shift();
    };
    mic.connect(tap);
    this.t0 = this.heardAt = performance.now();
    this.stops = [
      record(new MediaStream([...this.camera.getVideoTracks(), ...both.stream.getAudioTracks()]), { videoBitsPerSecond: 900_000 }),
      record(new MediaStream(this.camera.getAudioTracks())),
      record(customer.stream),
    ];
    this.faceTimer = window.setInterval(() => {
      // 页面切到后台，画面就停了，那段时间不算数
      if (!this.pose || performance.now() - this.pose.at > 1000) return;
      const { now } = this.pose;
      this.face.push({ at: Math.round(this.seconds * 100) / 100, pose: now && rounded(now) });
    }, 1000 / FACE_RATE);
    const canvas = document.createElement('canvas');
    this.timer = window.setInterval(() => {
      if (preview.videoWidth) {
        canvas.width = 512; canvas.height = Math.round((512 * preview.videoHeight) / preview.videoWidth);
        canvas.getContext('2d')?.drawImage(preview, 0, 0, canvas.width, canvas.height);
        this.frames = [...this.frames.slice(-3), canvas.toDataURL('image/jpeg', 0.7)];
      }
      // 员工低下头、又抬起来，就算没人说话，顾客也看得见
      if (this.facing !== this.felt && performance.now() - this.turnedAt > TURNED) this.changed = true;
      void this.feel();
      this.emit();
      if (this.seconds >= MAX_SECONDS) this.onEnd();
      else if (performance.now() - this.heardAt > SILENT_SECONDS * 1000 && !this.closing) this.lost();
    }, 1000);
  }

  /** 顾客这会儿的声音有多响，0 到 1。 */
  get loudness() {
    const heard = new Float32Array(this.meter.fftSize);
    this.meter.getFloatTimeDomainData(heard);
    return Math.min(1, Math.sqrt(heard.reduce((sum, x) => sum + x * x, 0) / heard.length) * 4);
  }
  /** 顾客说完了，轮到员工。他再开口之前都算。 */
  get yours() { return this.voicedUntil > 0 && this.ctx.currentTime > this.voicedUntil + DONE; }
  /** 每看清一帧就交过来，这里按固定的间隔记。 */
  see(pose: Pose | null, facing: Facing | null) {
    const now = performance.now();
    this.pose = { at: now, now: pose };
    if (facing !== this.facing) { this.facing = facing; this.turnedAt = now; }
  }
  /** 这个人平时的姿势，刚开始几秒还不知道。 */
  get usual() { return usualPose(this.face); }

  private hear(who: Line['who'], text: string, from: number, to: number) {
    const lag = this.t0 ? (this.t0 - this.sessionStart) / 1000 : 0;
    const start = Math.max(0, from - lag), end = Math.max(0, to - lag);
    addText(this.lines, { who, text, start, end });
    this.changed = true;
    this.emit();
  }

  /** 问一次“顾客现在什么心情”，写到页面上，也告诉声音那边。上一次没回来就不问。 */
  private async feel() {
    if (this.asking || !this.changed || this.closing) return;
    this.asking = true; this.changed = false; this.felt = this.facing;
    const at = this.seconds;
    try {
      const r = await send<MoodReading>('POST', '/live/mood', { levelId: this.start.levelId, guest: this.start.guest, lines: this.lines.slice(-10), audio: wav(this.pcm), frames: this.frames });
      if (this.closing) return;
      if (r.mood !== this.moods.at(-1)?.mood) {
        this.moods.push({ at, mood: r.mood });
      }
      // 对话模型看不见画面，员工低头、看别处都靠这里告诉它
      if (r.mood !== this.reading?.mood || r.seen !== this.reading.seen) this.tell({ type: 'mood', mood: r.mood, seen: r.seen });
      this.satisfaction.push({ at, value: r.satisfaction });
      this.reading = r;
      this.emit();
      if (r.ended) setTimeout(() => { if (!this.closing) this.onEnd(); }, 4000);
    } catch (e) {
      console.error('这一次没读到顾客心情', e);
    } finally { this.asking = false; }
  }

  private tell(command: object) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(command)); }
  private emit() { this.onChange({ seconds: this.seconds, lines: [...this.lines], reading: this.reading }); }

  async finish(): Promise<Recorded> {
    this.closing = true;
    const duration = this.seconds;
    clearInterval(this.timer); clearInterval(this.faceTimer);
    const [video, staffAudio, customerAudio] = await Promise.all(this.stops.map(stop => stop()));
    if (!video || !staffAudio || !customerAudio) throw new Error('对话还没开始，没有录到内容');
    await this.hangUp();
    return { call: this.call, video, staffAudio, customerAudio, lines: this.lines, moods: this.moods, satisfaction: this.satisfaction, face: this.face, duration,
      spoke: this.loud || this.lines.some(l => l.who === 'staff') };
  }
  /** 先请对方正常收尾再断开，不然这次的用量记不全。 */
  async hangUp() {
    this.closing = true;
    clearInterval(this.timer); clearInterval(this.faceTimer);
    this.out.disconnect();
    if (this.ws.readyState === WebSocket.OPEN) {
      const done = new Promise<void>(ok => { this.closed = ok; setTimeout(ok, 5000); });
      this.sendSound();
      this.tell({ type: 'close' });
      await done;
    }
    this.ws.close();
    if (this.ctx.state !== 'closed') await this.ctx.close();
  }
}
