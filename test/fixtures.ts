import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { WebSocketServer, type WebSocket as Socket } from 'ws';
import { createApp } from '../server/app.ts';
import { Store } from '../server/store.ts';
import type { Assessment } from '../server/scoring.ts';
import type { FacePoint, Pose } from '../shared/face.ts';
import type { Attempt, AttemptView, Level, Line, LiveEvent, Material } from '../shared/types.ts';

export function assertUserMessage(message: string | null) {
  assert.ok(message);
  assert.match(message, /[\u4e00-\u9fff]/);
  // 文件的后缀，和店长认得的 Word、PDF 可以写
  assert.doesNotMatch(message.replace(/\.\w+”|Word|PDF/g, ''), /模型|字段|接口|请求体|参数|字节|音轨|密钥|[a-z]/i);
}

/** 看录像找问题和打分，对低头不理人都得用这一句标准。 */
export const listening = /低头但在说话、或对方在说话时低头听着、记着，都不算晾着顾客/;

export const lines: Line[] = [
  { who: 'customer', start: 0, end: 0.5, text: '我要改套餐。' },
  { who: 'staff', start: 0.5, end: 1, text: '您请说。' },
  { who: 'customer', start: 4, end: 5, text: '您在听吗？' },
];
export const draft = {
  title: '王阿姨要换套餐', brief: '王阿姨来营业厅换套餐。', story: '王阿姨问换套餐多少钱，营业员低头没回应，没办成就走了。' as string | null, scene: 'hall',
  customer: { name: '王阿姨', age: 55, who: '老用户', why: '想换套餐', cares: '隐藏顾虑', look: 'wang', voice: 'female' },
  facts: [{ id: 'fee', label: '月费', value: '业务资料专属值' as string | null, plan: null as number | null, heard: false }],
  checks: [
    { id: 'c1', metric: 'clear', text: '说清违约金', rule: 3 },
    { id: 'c2', metric: 'attend', text: '检查点专属值', rule: null },
    { id: 'c3', metric: 'solve', text: '提出解决办法', rule: null },
    { id: 'c4', metric: 'solve', text: '说清办理人', rule: 6 },
    { id: 'c5', metric: 'hear', text: '确认问题', rule: null },
    { id: 'c6', metric: 'hear', text: '问清原因', rule: 1 },
    { id: 'c7', metric: 'tone', text: '费用说得肯定', rule: 10 },
    { id: 'c8', metric: 'tone', text: '不拿规定压人', rule: 9 },
  ],
  guards: [{ id: 'g1', text: '本关防线专属值' }],
};
const finding = { start: 1, end: 4, metric: 'attend', evidence: 'picture', what: '低头没有回应', better: '请稍等，我正在核对。', rule: 7, wrong: null };
export const review = {
  ...draft, lines, quoted: [], findings: [finding], turningPoint: { at: 4, before: '等候', change: '开始不耐烦' },
};
export const assessment: Assessment = {
  checks: [
    { checkId: 'c1', grade: 'missed', at: 1, quote: '', reason: '遗漏费用', better: '我帮您核对一下月费。' },
    { checkId: 'c2', grade: 'done', at: 0.5, quote: '您请说。', reason: '有回应', better: '' },
    ...draft.checks.slice(2).map((c): Assessment['checks'][number] => {
      const done = ['c3', 'c4', 'c7'].includes(c.id);
      return { checkId: c.id, grade: done ? 'done' : 'missed', at: 1, quote: '', reason: c.text, better: done ? '' : '我帮您查一下。' };
    }),
  ],
  guardHits: [], customerVoice: '我还想了解月费。', heated: [],
};

/** 换来的两位。 */
export const visitors = [
  { name: '吴女士', age: 30, who: '幼儿园老师，说话快，爱打岔。', voice: 'female' },
  { name: '孙先生', age: 42, who: '开货车的，话少，问一句答一句。', voice: 'male' },
];

export function generate(...args: string[]): Buffer<ArrayBuffer> {
  return Buffer.from(execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', ...args, 'pipe:1']));
}

export function media() {
  const video = generate('-f', 'lavfi', '-i', 'color=blue:size=320x240:rate=4:duration=5',
    '-f', 'lavfi', '-i', 'sine=duration=5', '-ac', '2', '-c:v', 'libx264', '-bf', '0', '-c:a', 'aac',
    '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4');
  const long = generate('-f', 'lavfi', '-i', 'color=size=32x32:rate=1:duration=301',
    '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=301', '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm');
  // 和 lines 里谁在什么时候说话一致
  const staff = generate('-f', 'lavfi', '-i', 'sine=sample_rate=16000:duration=5',
    '-af', "volume=0:enable='not(between(t,0.5,1))'", '-f', 'wav');
  const customer = generate('-f', 'lavfi', '-i', 'sine=sample_rate=16000:duration=5',
    '-af', "volume=0:enable='between(t,0.5,4)'", '-f', 'wav');
  const webm = generate('-f', 'lavfi', '-i', 'color=size=64x48:rate=4:duration=2',
    '-f', 'lavfi', '-i', 'sine=duration=2', '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm');
  return { video, long, staff, customer, webm };
}

export interface ModelRequest {
  model: string;
  instructions: string;
  input: [{ content: { type: string; text?: string; audio_url?: string; image_url?: string }[] }];
  text: { format: { name: string; type: string; strict: boolean; schema: { type: string; additionalProperties: boolean } } };
  reasoning?: { effort: string };
}

interface LiveCommand {
  type: string; audio?: string; content?: string;
  session?: { model: string; instructions: string; input: unknown[]; speech_eagerness: string;
    delegation: unknown; audio: { format: unknown; output: { voice: string } } };
}

/** 抬着头、没有表情的样子，再加上要改的几处。 */
export const pose = (change: Partial<Pose> = {}): Pose => ({ down: 0, side: 0, eyes: 0, frown: 0, droop: 0, smile: 0, ...change });
/** 每秒 4 次，每段几秒、什么样子；null 是画面里没有脸。 */
export const film = (...parts: [number, Partial<Pose> | null][]): FacePoint[] =>
  parts.flatMap(([seconds, change]) => Array.from({ length: seconds * 4 }, () => change && pose(change))).map((pose, i) => ({ at: i / 4, pose }));
/** 平时抬着头，from 到 to 之间低头，每秒 4 次。 */
export const faceDown = (from: number, to: number, duration = 5): FacePoint[] => Array.from({ length: duration * 4 }, (_, i) => ({
  at: i / 4, pose: pose({ down: i / 4 >= from && i / 4 < to ? 40 : 5 }),
}));

export async function until(done: () => unknown) {
  for (let i = 0; i < 200 && !done(); i++) await delay(10);
  assert.ok(done(), '等了 2 秒还没等到');
}

export function setup(t: TestContext, files: ReturnType<typeof media>) {
  const dir = mkdtempSync(join(import.meta.dirname, '.data-'));
  let store = new Store(dir);
  let app = createApp(store);
  const env = {
    MODEL_BASE_URL: 'http://model.test/v1', MODEL_NAME: 'test-model',
    LIVE_BASE_URL: 'http://live.test/v1', OPENAI_API_KEY: 'fake-secret', SPEECH_MODEL: '',
  };
  const saved = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    store.close();
    // 报错提前返回时，抽画面的进程可能还在往里写，删不掉就等一下再删
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  function restart() {
    store.close();
    store = new Store(dir);
    app = createApp(store);
    return store;
  }

  const requests: ModelRequest[] = [];
  const logs: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => logs.push(args.join(' ')));
  const speeches: unknown[] = [];
  const outputs: Record<string, unknown> = {
    recording: review, draft, dictation: { text: '李大爷要转走号码。' }, textOnlyFindings: { quoted: [], findings: [] }, assessment,
    guests: { guests: visitors },
    mood: { mood: '疑惑', satisfaction: 41, ended: false, seen: '低着头没看你' },
  };
  const fake = new Hono();
  fake.post('/v1/responses', async c => {
    assert.equal(c.req.header('authorization'), undefined);
    const payload = await c.req.json<ModelRequest>();
    requests.push(payload);
    const configured = outputs[payload.text.format.name] as any;
    let answer = Array.isArray(configured) ? configured.shift() : configured;
    if (answer instanceof Response) return answer.clone();
    // 哪几条店规用得上，测试没另外写的，就照检查点里用到的填
    if (answer?.checks && ['draft', 'recording'].includes(payload.text.format.name)) {
      const books = payload.input[0].content.find(c => c.text?.startsWith('知识库：'))!.text!, used = answer.checks.map((c: { rule: number | null }) => c.rule);
      answer = { applies: JSON.parse(books.slice(4)).rules.map(({ no }: { no: number }) => ({ no, applies: used.includes(no) })), ...answer };
    }
    return c.json({ status: 'completed', output: [
      { type: 'reasoning' },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] },
    ] });
  });
  fake.post('/v1/audio/speech', async c => {
    assert.equal(c.req.header('authorization'), undefined);
    speeches.push(await c.req.json());
    if (outputs.speech instanceof Response) return outputs.speech;
    return new Response(files.staff, { headers: { 'Content-Type': 'audio/wav' } });
  });
  // 整个请求经过 JSON 序列化和 Hono 路由，不发出任何外部请求。只有实时对话的测试会在本机监听端口。
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    if (![env.MODEL_BASE_URL + '/responses', env.MODEL_BASE_URL + '/audio/speech'].includes(url)) {
      throw new Error('unexpected endpoint ' + url);
    }
    return fake.fetch(new Request(url, init));
  });

  /** 真的开起服务，另开一个假的 OpenAI，浏览器这边用 dial 连进来。line.drops 是接下来几次还没连上就断，line.ready 好了才接通。 */
  async function live() {
    const line = { drops: 0, tries: 0, ready: Promise.resolve() };
    const upstream = new WebSocketServer({ port: 0, host: '127.0.0.1', verifyClient: ({ req }: { req: IncomingMessage }, done: (ok: boolean) => void) => {
      line.tries++;
      if (line.drops-- > 0) req.socket.destroy();
      void line.ready.then(() => done(true));
    } });
    await once(upstream, 'listening');
    process.env.LIVE_BASE_URL = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1/`;
    const calls: { authorization?: string; path?: string; events: LiveCommand[]; socket: Socket }[] = [];
    upstream.on('connection', (socket, { headers, url }) => {
      const call = { authorization: headers.authorization, path: url, events: [] as LiveCommand[], socket };
      calls.push(call);
      socket.on('message', raw => {
        const event = JSON.parse(String(raw)) as LiveCommand;
        call.events.push(event);
        if (event.type === 'session.start') socket.send(JSON.stringify(outputs.live ?? { type: 'session.started', session: event.session }));
        if (event.type === 'session.close') socket.send(JSON.stringify({ type: 'session.closed' }));
      });
    });
    const server = serve({ fetch: (...args) => app.fetch(...args), hostname: '127.0.0.1', port: 0, websocket: { server: new WebSocketServer({ noServer: true }) } });
    await once(server, 'listening');
    const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    const sockets: WebSocket[] = [];
    t.after(() => {
      for (const socket of [...sockets, ...upstream.clients]) socket.close();
      upstream.close(); server.close();
    });
    /** 连进来说明要练什么，等到接通或被拒绝为止。 */
    async function dial(hello: object, origin = `http://${address}`) {
      const socket = new WebSocket(`ws://${address}/api/live/session`, { headers: { origin } } as unknown as string[]);
      sockets.push(socket);
      socket.binaryType = 'arraybuffer';
      const events: LiveEvent[] = [];
      const sounds: Buffer[] = [];
      const closed = new Promise<void>(ok => { socket.onclose = () => ok(); });
      socket.onopen = () => socket.send(JSON.stringify({ call: randomUUID(), ...hello }));
      const answered = new Promise<void>(ok => {
        socket.onmessage = ({ data }) => { if (typeof data === 'string') { events.push(JSON.parse(data) as LiveEvent); ok(); } else sounds.push(Buffer.from(data as ArrayBuffer)); };
      });
      await Promise.race([answered, closed]);
      return { socket, events, sounds, closed, refused: events[0]?.type === 'refused' ? events[0].error : null };
    }
    return { calls, dial, line };
  }

  function request(path: string, init?: RequestInit) {
    return app.request('/api' + path, init);
  }

  async function api<T = unknown>(path: string, status = 200, data?: unknown, method?: string): Promise<T> {
    // 和页面一样，店长的接口由这里统一表明身份。权限本身另有守门测试直接请求。
    if (!/^\/(staff|live|attempts)(\/|\?|$)|[?&]as=/.test(path)) path += (path.includes('?') ? '&' : '?') + 'as=manager';
    const response = await request(path, {
      method: method ?? (data === undefined ? 'GET' : 'POST'),
      body: data instanceof FormData ? data : JSON.stringify(data),
      headers: data instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    });
    const result = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(result));
    if (status >= 400) {
      assert.deepEqual(Object.keys(result), ['error']);
      assertUserMessage(result.error);
    }
    return result;
  }

  async function wait<T extends Material | Attempt>(path: string) {
    for (let i = 0; i < 400; i++) {
      const result = await api<Material | AttemptView>(path);
      const job = ('attempt' in result ? result.attempt : result) as T;
      if (job.status === 'failed') assertUserMessage(job.error);
      if (job.status !== 'processing') return job;
      await delay(10);
    }
    throw new Error('后台任务超时 ' + path);
  }

  /** 店长交一份材料，等 AI 看完。不说就只写一句话。 */
  async function submitMaterial(form = materialForm({ text: '套餐介绍' })) {
    const accepted = await api<Material>('/materials', 202, form);
    assert.equal(accepted.status, 'processing');
    return wait<Material>('/materials/' + accepted.id);
  }
  async function createDraft() {
    const { status, error, levelId } = await submitMaterial();
    assert.equal(status, 'ready', error ?? '');
    return api<Level>('/levels/' + levelId);
  }
  async function publish() {
    const level = await createDraft();
    return api<Level>(`/levels/${level.id}/publish`, 200, { version: level.version });
  }
  function materialForm({ text, clip, photos = [] }: { text?: string; clip?: Buffer<ArrayBuffer>; photos?: Buffer<ArrayBuffer>[] } = { clip: files.video }) {
    const form = new FormData();
    if (text) form.set('text', text);
    if (clip) { form.set('clip', new Blob([clip], { type: 'video/mp4' }), 'test.mp4'); }
    for (const photo of photos) form.append('photos', new Blob([photo]), 'photo');
    return form;
  }
  /** 先记下一次对话，再交这次对话的录像。要交别的对话的，写上 call。 */
  function attemptForm(levelId: string, { mode = 'practice', staff = '小张', parentId = null, segment = null, focus = null, guest = null, ...meta }: { mode?: string } & Partial<Pick<Attempt, 'staff' | 'parentId' | 'segment' | 'focus' | 'guest'>> & Record<string, unknown>) {
    const talk = (meta.lines ?? lines) as Line[], said = { staff: '', customer: '' }; for (const l of talk) said[l.who] += l.text;
    const { id: call } = store.save('calls', { id: randomUUID(), levelId, staff, mode: mode as Attempt['mode'], parentId, segment, focus, guest, createdAt: new Date().toISOString(), said });
    const form = new FormData();
    form.set('video', new Blob([files.video], { type: 'video/mp4' }), 'test.mp4');
    form.set('staffAudio', new Blob([files.staff]), 'staff.wav');
    form.set('customerAudio', new Blob([files.customer]), 'customer.wav');
    form.set('meta', JSON.stringify({
      call, duration: 5, lines, moods: [{ at: 4, mood: '疑惑' }], satisfaction: [{ at: 4, value: 33 }], face: faceDown(0, 5), ...meta,
    }));
    return form;
  }
  async function submit(levelId: string, meta = {}, ready = true) {
    const accepted = await api<Attempt>('/attempts', 202, attemptForm(levelId, meta));
    assert.equal(accepted.status, 'processing');
    const result = await wait<Attempt>(`/attempts/${accepted.id}?as=staff&staff=小张`);
    assert.equal(result.status, ready ? 'ready' : 'failed', result.error ?? '');
    return result;
  }
  return { dir, api, request, wait, outputs, requests, live, speeches, logs, publish, createDraft, materialForm, submitMaterial, attemptForm, submit, store, restart };
}
