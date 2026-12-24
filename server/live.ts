import { ZodError } from 'zod';
import type { Customer, Line, LiveEvent, Mood } from '../shared/types.ts';
import { ApiError, errorMessage, inputError } from './errors.ts';
import { persona } from './persona.ts';
import * as schemas from './schemas.ts';

/** 声音一律是单声道 16 位 PCM，浏览器那边用同一个采样率。 */
const RATE = 24000;
const FAILED = '没能接通顾客，请稍后重新开始对话。';

export interface Browser { send(data: string | Uint8Array<ArrayBuffer>): void; close(): void }
interface LiveMessage { type: string; delta?: string; start_ms?: number; end_ms?: number; error?: { message?: string } }
export interface Call { /** 接通了，和听到谁说了什么，都记下来，录像交上来要对得上。 */ begin: () => void; heard: (line: Line) => void; customer: Customer; history: Line[]; midway: boolean; /** 专门练的那一条写的什么。 */ focus: string | null }

/**
 * 一次实时对话。浏览器连到这里，这里再用普通的网页连接去连 OpenAI：
 * WebRTC 要用的 UDP 在开着代理的电脑和不少会场网络里收不到回应，这条路只要能打开网页就通。
 * 密钥和顾客的真实想法只留在这里，浏览器只收到声音和字幕。
 */
export class LiveCall {
  private upstream: WebSocket | null = null;
  private startedAt = 0;
  private started = false;
  private over = false;
  private call: Call | null = null;
  /** 顾客此刻的心情和这会儿看到的，等员工开口了再告诉它。安静的时候递过去，它会当成该说话了，去催员工。 */
  private untold: { mood: Mood; seen: string[] } | null = null;
  private browser: Browser;
  /** 核对是谁、练哪一关，给出要演的顾客。不合规矩就抛错。 */
  private admit: (request: unknown) => Call;

  constructor(browser: Browser, admit: (request: unknown) => Call) { this.browser = browser; this.admit = admit; }

  /** 第一条是要练什么，之后二进制是员工的声音，文字是心情和挂断。 */
  receive(data: string | ArrayBuffer) {
    try {
      if (typeof data !== 'string') {
        if (this.started) this.tell({ type: 'session.input_audio.append', audio: Buffer.from(data).toString('base64') });
      } else if (!this.upstream) this.dial(this.admit(JSON.parse(data)));
      else {
        const said = schemas.liveCommand.parse(JSON.parse(data));
        if (said.type === 'close' && !this.started) { this.leave(); this.browser.close(); }
        else if (said.type === 'close') this.tell({ type: 'session.close' });
        else {
          const seen = this.untold?.seen ?? [];
          this.untold = { mood: said.mood, seen: said.seen && said.seen !== seen.at(-1) ? [...seen, said.seen] : seen };
        }
      }
    } catch (error) { this.refuse(error); }
  }

  /** 浏览器走了：请对方正常收尾，不然会一直计费。 */
  leave() {
    this.over = true;
    if (this.upstream?.readyState !== WebSocket.OPEN) { this.upstream?.close(); return; }
    this.tell({ type: 'session.close' });
    setTimeout(() => this.upstream?.close(), 5000).unref();
  }

  private dial(call: Call, again = true) {
    const { customer, history, focus } = this.call = call;
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) throw new ApiError(503, '实时对话还没开通，请联系管理员。', '未配置 OPENAI_API_KEY');
    const base = (process.env.LIVE_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '').replace(/^http/, 'ws');
    // Node 自带的 WebSocket 可以带请求头，类型里只写了网页标准的那一种
    const up = this.upstream = new WebSocket(base + '/live/sessions', { headers: { Authorization: 'Bearer ' + key } } as unknown as string[]);
    let open = false;
    up.onopen = () => {
      open = true;
      this.startedAt = performance.now();
      this.tell({
        type: 'session.start',
        session: {
          model: 'gpt-live-1.2', instructions: persona(customer, focus), speech_eagerness: 'low',
          audio: { format: { type: 'audio/pcm', rate: RATE }, output: { voice: customer.voice === 'male' ? 'tanyang' : 'bailin' } },
          delegation: { type: 'client' },
          input: history.map(line => ({
            type: 'message', role: line.who === 'staff' ? 'user' : 'assistant',
            content: [{ type: line.who === 'staff' ? 'input_text' : 'output_text', text: line.text }],
          })),
        },
      });
    };
    up.onmessage = message => {
      // 这里抛出去的错会让整个服务停掉，别人的对话和打分也跟着断，所以只断这一通
      try { this.heed(JSON.parse(String(message.data)) as LiveMessage, key); } catch (error) {
        console.error('实时对话服务发来看不懂的消息', error instanceof Error ? error.name : '');
        up.close();
      }
    };
    up.onclose = () => {
      if (this.started) this.browser.close();
      // 还没连上就断的，自动再连一次。浏览器最多等 20 秒，只够再连一次
      else if (!open && again && !this.over) this.dial(call, false);
      else this.refuse(new ApiError(502, FAILED, '实时对话服务没有接通'));
    };
  }

  private heed(event: LiveMessage, key: string) {
    if (event.type === 'session.output_audio.delta') this.browser.send(new Uint8Array(Buffer.from(event.delta ?? '', 'base64')));
    else if (event.type === 'session.input_transcript.delta' || event.type === 'session.output_transcript.delta') {
      const who = event.type.includes('input') ? 'staff' : 'customer', line: Line = { who, text: event.delta ?? '', start: (event.start_ms ?? 0) / 1000, end: (event.end_ms ?? 0) / 1000 };
      this.call!.heard(line);
      if (who === 'staff' && this.untold) {
        this.tell({ type: 'session.thinking.append', event_id: crypto.randomUUID(), delegation_id: null, content: feeling(this.untold.mood, this.untold.seen) });
        this.untold = null;
      }
      this.show({ type: 'text', ...line });
    } else if (event.type === 'session.started' && !this.over) {
      this.call!.begin();
      this.started = true;
      // 字幕从发出 session.start 那一刻算起，浏览器要知道已经过了多久
      this.show({ type: 'started', age: (performance.now() - this.startedAt) / 1000 });
      this.tell({ type: 'session.instructions.append', event_id: crypto.randomUUID(), delegation_id: null, content: this.call!.midway ? '接着刚才的对话，把你最后那句话再说一遍，然后等对方回答。' : '你刚见到对方，先开口说你为什么来，只说一句，说完就停下，等对方回答。' });
    } else if (event.type === 'session.closed') { this.show({ type: 'closed' }); this.upstream?.close(); }
    else if (event.type === 'error') {
      console.error('实时对话服务报错', (event.error?.message ?? '').replaceAll(key, '[已隐藏]').replace(/sk-[\w.*-]+/g, '[已隐藏]'));
      if (!this.started) this.refuse(new ApiError(502, FAILED));
    }
  }

  private tell(event: object) { if (this.upstream?.readyState === WebSocket.OPEN) this.upstream.send(JSON.stringify(event)); }
  private show(event: LiveEvent) { this.browser.send(JSON.stringify(event)); }
  private refuse(error: unknown) {
    if (this.over) return;
    this.over = true;
    this.show({ type: 'refused', error: error instanceof ZodError ? inputError(error, '/api/live/session') : errorMessage(error) });
    this.upstream?.close();
    this.browser.close();
  }
}

/** 对话模型只听得到声音。员工低头、看别处这些，由看画面的那一路告诉它。 */
const feeling = (mood: Mood, seen: string[]) =>
  `你此刻的心情是：${mood}。${seen.length ? `你看到对方：${seen.join('，后来')}。` : ''}对方正在说话，先听他说完。轮到你时，语气要和这个心情一致，不要把心情说出来。`;
