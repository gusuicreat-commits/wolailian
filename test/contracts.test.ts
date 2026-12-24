import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { createApp } from '../server/app.ts';
import { listenOptions } from '../server/index.ts';
import { LiveCall } from '../server/live.ts';
import { extractFrames } from '../server/media.ts';
import { frames } from '../server/model.ts';
import * as schemas from '../server/schemas.ts';
import { alignLines, modelTime } from '../server/scoring.ts';
import { Store } from '../server/store.ts';
import type { FaceReading, Pose, Posture } from '../shared/face.ts';
import { type Attempt, type AttemptView, type Growth, type Knowledge, type Level, type Line, type Material, type StaffLevel } from '../shared/types.ts';
import { focused } from '../server/attempts.ts';
import { steadyChecks } from '../server/levels.ts';
import { assertUserMessage, assessment, draft, faceDown, lines, listening, media, pose, review, setup, until } from './fixtures.ts';

const files = media();
const own = '?as=staff&staff=小张';

test('空库只初始化两关，分值和资料标签符合约定，重启不重复，员工按发布时间排序', async t => {
  const { api, store, restart, createDraft } = setup(t, files);
  const initial = await api<Level[]>('/levels');
  assert.deepEqual(initial.map(l => [l.title, l.scene, l.customer.look, l.status]), [
    ['李大爷要转走手机号', 'hall', 'li', 'published'],
    ['陈女士家的宽带老是卡', 'home', 'chen', 'published'],
  ]);
  for (const level of initial) {
    assert.ok(level.facts.every(f => f.value?.trim()) && level.story);
    const totals: Record<string, number> = {};
    for (const c of level.checks) totals[c.metric] = (totals[c.metric] ?? 0) + c.points;
    assert.deepEqual(totals, { solve: 25, clear: 20, hear: 15, attend: 15, tone: 10, face: 15 });
    // 示例里除了表情，凡是有对应店规的都写明了
    assert.ok(level.checks.filter(c => c.rule).length >= 3 && level.facts.filter(f => f.plan).length >= 3);
    assert.equal(level.guards.filter(g => g.common && g.enabled).length, 4);
    await api('/levels/' + level.id + '/publish', 409, { version: level.version });
  }
  const stored = store.list('levels');
  assert.deepEqual(restart().list('levels'), stored);
  const a = await createDraft();
  const b = await createDraft();
  await api('/levels/' + b.id + '/publish', 200, { version: b.version });
  await delay(3);
  await api('/levels/' + a.id + '/publish', 200, { version: a.version });
  const visible = await api<StaffLevel[]>('/staff/levels');
  assert.deepEqual(visible.slice(0, 2).map(l => l.id), [a.id, b.id]);
});

test('本机监听配置、静态文件和前端路由回退，不吞掉 API 的 404', async t => {
  const { store } = setup(t, files);
  const original = process.env.PORT;
  t.after(() => {
    if (original === undefined) delete process.env.PORT;
    else process.env.PORT = original;
  });
  delete process.env.PORT;
  assert.deepEqual(listenOptions(), { hostname: '127.0.0.1', port: 8787 });
  process.env.PORT = '12345';
  assert.deepEqual(listenOptions(), { hostname: '127.0.0.1', port: 12345 });
  const dist = join(store.dir, 'dist');
  assert.equal((await createApp(store, dist).request('/staff')).status, 404);
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<html>沃来练</html>');
  writeFileSync(join(dist, 'app.js'), 'export {}');
  const app = createApp(store, dist);
  for (const path of ['/', '/manager/level/42', '/attempt/abc', '/staff', '/apiary']) {
    const response = await app.request(path);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '<html>沃来练</html>');
    // 更新以后，浏览器不能还拿自己存的旧页面
    assert.equal(response.headers.get('Cache-Control'), 'no-cache');
  }
  assert.equal(await (await app.request('/app.js')).text(), 'export {}');
  for (const path of ['/api?as=manager', '/api/nothing?as=manager', '/api/levels/missing?as=manager', '/api/staff/nothing']) {
    const response = await app.request(path);
    assert.equal(response.status, 404);
    assert.ok((await response.json()).error);
  }
  assert.equal((await app.request('/api/staff/levels')).status, 200);
});

test('模型只能选同场景形象，草稿超限、分配不对或含禁用措辞均拒绝保存', async t => {
  const { api, outputs, requests, createDraft, submitMaterial } = setup(t, files);
  outputs.draft = { ...draft, scene: 'home' };
  assert.equal((await submitMaterial()).status, 'failed');
  const home = { ...draft, scene: 'home', customer: { ...draft.customer, name: '陈女士', look: 'chen' } };
  outputs.draft = home;
  const level = await createDraft();
  assert.equal(level.scene, 'home');
  assert.equal(level.customer.look, 'chen');
  assert.match(requests[0]!.instructions, /不超过 16 字/);
  const before = await api('/levels');
  const [first, ...rest] = draft.checks, applies = (nos: number[]) => Array.from({ length: 10 }, (_, i) => ({ no: i + 1, applies: nos.includes(i + 1) }));
  for (const bad of [
    { title: '人'.repeat(17) }, { brief: '字'.repeat(41) }, { brief: '来咨询套餐' }, { brief: '有诉求' },
    { brief: '陈女士来了。她要换套餐。' }, { story: '字'.repeat(81) }, { story: '' }, { story: '营业员一直低头看手机，没办成。' },
    { customer: { ...home.customer, name: '未提供' } },
    { customer: { ...home.customer, who: '未提供' } },
    { customer: { ...home.customer, why: '按画面估计' } },
    ...['who', 'why', 'cares'].map(k => ({ customer: { ...home.customer, [k]: '字'.repeat(61) } })),
    { facts: Array.from({ length: 9 }, (_, i) => ({ id: String(i), label: '月费', value: null, plan: null, heard: false })) },
    { facts: [{ id: 'f', label: '项'.repeat(13), value: null, plan: null, heard: false }] },
    { facts: [{ id: 'f', label: '当前运营商', value: '联通', plan: null, heard: false }] },
    { facts: [{ id: 'f', label: '月费', value: null, plan: 99, heard: false }] }, { checks: [{ ...first, rule: 99 }, ...rest] },
    // 漏写一条店规、说用得上却没出、同一条出两次、少了这件事特有的、同一项里自己写了两条、自己填了分值
    { applies: [] }, { applies: applies([1, 3, 6, 8, 9, 10]) }, { checks: [...draft.checks, { ...first, id: 'c9' }] },
    { checks: draft.checks.filter(c => c.id !== 'c3') }, { checks: draft.checks.filter(c => c.id !== 'c2') },
    { checks: [...draft.checks, { id: 'c9', metric: 'hear', text: '再问一句', rule: null }] }, { checks: [{ ...first, points: 19 }, ...rest] },
    { checks: [{ ...first, text: '字'.repeat(31) }, ...rest] },
    { checks: [...draft.checks, { id: 'c9', metric: 'face', text: '一直笑', rule: null }] },
    { guards: Array.from({ length: 4 }, (_, i) => ({ id: String(i), text: '发错消息' })) },
  ]) {
    outputs.draft = { ...home, ...bad };
    assert.equal((await submitMaterial()).status, 'failed');
  }
  assert.deepEqual(await api('/levels'), before);
  assert.equal(schemas.videoReview.safeParse({ ...review, scene: 'home' }).success, false);
  const schema = z.toJSONSchema(schemas.videoReview).properties as Record<string, Record<string, unknown>>;
  assert.equal(schema?.findings?.maxItems, 6);
  assert.equal(schema?.facts?.maxItems, 8);
  assert.equal(schema?.facts?.minContains, 0);
  assert.equal(schema?.facts?.maxContains, 3);
  assert.equal(schema?.guards?.maxItems, 3);
  assert.equal(schema?.title?.maxLength, 16);
  assert.equal(schema?.brief?.maxLength, 40);
});

test('同一条店规每次出的检查点都一样：照原文、归同一项、分值固定，AI 换说法、换顺序、换归类都不影响', async t => {
  const { outputs, createDraft } = setup(t, files);
  const shown = (l: Level) => l.checks.filter(c => c.rule).map(c => [c.metric, c.text, c.points]).sort();
  // 眼里有人的 15 分由两条店规分，除不尽
  const base = { ...draft, checks: draft.checks.flatMap(c => c.id === 'c2' ? [{ ...c, rule: 7 }, { ...c, id: 'c9', rule: 8 }] : c) };
  outputs.draft = base;
  const one = await createDraft();
  // 第 10 条店规在示例关卡里归语气，这次 AI 说成讲得清；语气已经有店规管着，AI 自己多写的那条不要
  outputs.draft = { ...base, checks: [{ id: 'more', metric: 'tone', text: '别催他', rule: null }, ...base.checks.toReversed().map(c => c.rule ? { ...c, text: '换个说法' + c.id, metric: c.rule === 10 ? 'clear' : c.metric } : c)] };
  const two = await createDraft();
  assert.deepEqual(shown(two), shown(one));
  assert.deepEqual(shown(one), [
    ['attend', '查资料时，不能低着头超过 5 秒不说话', 8], ['attend', '顾客着急或生气时，要抬头看着对方回应', 7],
    ['clear', '提前转走要付违约金的，要主动说清金额，不等顾客问', 20], ['hear', '顾客要转网或销户，先问清原因，不能阻拦', 10],
    ['solve', '当场办不了的，要说清谁来办、什么时候办好', 17], ['tone', '不能只用“规定就是这样”回答顾客', 5], ['tone', '没把握的费用，要查清再说，不能猜', 5],
  ]);
  assert.ok(!two.checks.some(c => c.text === '别催他'));
  // 专练时 AI 顾客只知道要引出什么情形，看不到店规原文
  const input = { call: '一次', levelId: one.id, staff: '小张', mode: 'practice' as const };
  assert.equal(focused(one, { ...input, focus: 'c1' })!.text, '说清违约金');
  // 店规再多，也没有零分的检查点，加起来还是那么多分
  const many = Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, kind: 'rule' as const, no: i + 1, label: '', text: `店规${i + 1}`, createdAt: '', revokedAt: null }));
  const made = steadyChecks({ applies: many.map(r => ({ no: r.no, applies: true })), checks: [...many.map(r => ({ id: r.id, metric: 'tone' as const, text: '情形', rule: r.no })),
    ...(['solve', 'clear', 'hear', 'attend'] as const).map(metric => ({ id: metric, metric, text: '特有', rule: null }))] }, many as unknown as Knowledge[], new Map()).filter(c => c.metric === 'tone');
  assert.deepEqual([made.length, made.every(c => c.points > 0), made.reduce((sum, c) => sum + c.points, 0)], [10, true, 10]);
});

test('问题证据区分话、语气、画面，文字分析只能选 words，超限或证据错误整次失败', async t => {
  const { api, outputs, materialForm, submitMaterial } = setup(t, files);
  const finding = review.findings[0]!;
  const words = { ...finding, evidence: 'words', what: '未解释费用' };
  const voice = { ...finding, evidence: 'voice', what: '语气生硬' };
  const valid = { ...review, findings: [words, voice, finding] };
  const upload = () => submitMaterial(materialForm());
  outputs.recording = valid;
  outputs.textOnlyFindings = { quoted: [], findings: [words] };
  const ready = await upload();
  assert.equal(ready.status, 'ready');
  assert.deepEqual(ready.findings.map(f => f.evidence), ['words', 'voice', 'picture']);
  assert.equal(ready.textOnlyFindings[0]!.evidence, 'words');
  const before = await api('/levels');
  outputs.textOnlyFindings = { quoted: [], findings: [voice] };
  assert.equal((await upload()).status, 'failed');
  outputs.textOnlyFindings = { quoted: [], findings: [words] };
  outputs.recording = { ...review, findings: Array(7).fill(finding) };
  assert.equal((await upload()).status, 'failed');
  assert.deepEqual(await api('/levels'), before);
  for (const bad of [{ what: '字'.repeat(51) }, { better: '字'.repeat(51) }]) {
    assert.equal(schemas.videoReview.safeParse({ ...review, findings: [{ ...finding, ...bad }] }).success, false);
    assert.equal(schemas.textReview.safeParse({ findings: [{ ...words, ...bad }] }).success, false);
  }
  assert.equal(schemas.videoReview.safeParse({ ...review, findings: [finding, { ...finding, start: 2 }] }).success, false);
  assert.equal(schemas.textReview.safeParse({ findings: Array(7).fill(words) }).success, false);
});

test('还没连上就断，自动再连一次；两次都断才请员工重新开始，员工走了就不再连', async t => {
  const { publish, live } = setup(t, files);
  const level = await publish();
  const { dial, calls, line } = await live();
  const hello = { levelId: level.id, staff: '小张', mode: 'practice' };
  line.drops = 1;
  assert.equal((await dial(hello)).refused, null);
  assert.deepEqual([line.tries, calls.length], [2, 1]);
  line.drops = 2;
  assertUserMessage((await dial(hello)).refused);
  assert.deepEqual([line.tries, calls.length], [4, 1]);
  line.drops = 2;
  const call = new LiveCall({ send() {}, close() {} }, () => ({ begin() {}, heard() {}, customer: level.customer, history: [], midway: false, focus: null }));
  call.receive('{}');
  call.leave();
  await delay(200);
  assert.ok(line.tries <= 5 && calls.length === 1);
});

test('Live 失败只在服务端记录脱敏后的官方消息，情绪请求接受 4 MB，拒绝多一字节', async t => {
  const { api, outputs, requests, logs, publish, live } = setup(t, files);
  const level = await publish();
  const { dial } = await live();
  outputs.live = { type: 'error', error: { message: 'invalid session fake-secret sk-REDACTED' } };
  const failure = await dial({ levelId: level.id, staff: '小张', mode: 'exam', parentId: null, segment: null });
  assert.match(logs.join(''), /invalid session/);
  assert.doesNotMatch(logs.join(''), /fake-secret|sk-REDACTED/);
  assertUserMessage(failure.refused);
  const data = { levelId: level.id, lines: [{ ...lines[0]!, text: '' }], audio: 'data:audio/wav;base64,QQ==' };
  const space = 4 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(data));
  data.lines[0]!.text = 'a'.repeat(space);
  outputs.mood = { mood: '起身要走', satisfaction: 5, ended: true, seen: '' };
  assert.deepEqual(await api('/live/mood', 200, data), outputs.mood);
  data.lines[0]!.text += 'a';
  await api('/live/mood', 413, data);
  await api('/live/mood', 400, { levelId: level.id, lines, audio: 'QQ==' });
  assert.equal(requests.filter(r => r.text.format.name === 'mood').length, 1);
  outputs.mood = { mood: '缓和', satisfaction: 90 };
  await api('/live/mood', 502, { levelId: level.id, lines });
  assert.equal(requests.filter(r => r.text.format.name === 'mood').length, 2);
});

test('示范音频先验权限，同一检查点并发和重启后共用 WAV，支持分段与指定模型', async t => {
  const { api, request, publish, submit, speeches, store, restart, outputs } = setup(t, files);
  const level = await publish();
  const attempt = await submit(level.id);
  const demo = '/attempts/' + attempt.id + '/demo/';
  await api(demo + 'c1?as=manager', 403);
  await api(demo + 'c1?as=staff&staff=别人', 403);
  await api(demo + 'missing' + own, 404);
  await api(demo + 'c2' + own, 404);
  assert.equal(speeches.length, 0);
  const [first, second] = await Promise.all([request(demo + 'c1' + own), request(demo + 'c1' + own)]);
  assert.equal(first.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), files.staff);
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), files.staff);
  assert.deepEqual(speeches, [{
    model: 'workbuddy/workbuddy-tts', input: attempt.result!.checks[0]!.better, response_format: 'wav',
  }]);
  assert.equal(readdirSync(join(store.dir, attempt.id)).filter(name => name.endsWith('.wav')).length, 1);
  restart();
  await api(demo + 'c1?as=manager', 403);
  const cached = await request(demo + 'c1' + own, { headers: { Range: 'bytes=0-3' } });
  assert.equal(cached.status, 206);
  assert.equal(await cached.text(), 'RIFF');
  assert.equal(speeches.length, 1);
  process.env.SPEECH_MODEL = 'test-tts';
  outputs.speech = new Response('bad audio');
  await api(demo + 'c5' + own, 502);
  delete outputs.speech;
  const again = await request(demo + 'c5' + own);
  assert.deepEqual(Buffer.from(await again.arrayBuffer()), files.staff);
  assert.equal(speeches.length, 3);
  assert.deepEqual(speeches.at(-1), { model: 'test-tts', input: '我帮您查一下。', response_format: 'wav' });
});

test('长录像最多抽取 300 张，时间标签按真实抽帧间隔计算', async t => {
  const { store } = setup(t, files);
  const file = join(store.dir, 'long.webm');
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=2:duration=240', '-c:v', 'libvpx', file,
  ]);
  const images = await extractFrames(file, 240);
  assert.equal(images.length, 300);
  assert.equal(images[1]?.at, 0.8);
  assert.equal(images.at(-1)?.at, 239.2);
  assert.deepEqual(frames(images).at(-2), { type: 'input_text', text: 't=239.2s' });
});

test('WebM 补齐索引和时长，重练保留父片段，浏览器时间收回本次录像，评分前不泄漏答案', async t => {
  const { api, request, outputs, publish, submit, attemptForm, wait, requests, logs } = setup(t, files);
  const level = await publish();
  const parent = await submit(level.id);
  const segment = { start: 3, end: 5, checkId: 'c1' };
  const meta = {
    mode: 'retry', parentId: parent.id, segment, duration: 2.6,
    lines: [{ ...lines[1]!, start: -0.2, end: 2.6 }],
    moods: [{ at: -0.1, mood: '认真听' }, { at: 2.5, mood: '缓和' }],
    satisfaction: [{ at: -0.1, value: 50 }, { at: 2.6, value: 80 }],
  };
  const form = attemptForm(level.id, meta);
  form.set('video', new Blob([files.webm], { type: 'video/webm' }), 'video.webm');
  outputs.assessment = {
    ...assessment,
    checks: [{ ...assessment.checks[0], at: 2.7, grade: 'partial', quote: '您， 请说！' }],
  };
  const accepted = await api<Attempt>('/attempts', 202, form);
  const path = '/attempts/' + accepted.id;
  const pending = await api<AttemptView>(path + own);
  assert.equal(pending.attempt.status, 'processing');
  assert.deepEqual(pending.checks, []);
  assert.deepEqual(pending.guards, []);
  assert.deepEqual(pending.disputes, []);
  const ready = await wait<Attempt>(path + own);
  assert.equal(ready.status, 'ready', ready.error ?? '');
  const duration = ready.duration;
  assert.ok(duration >= 2 && duration < 2.1);
  assert.deepEqual(ready.segment, segment);
  assert.deepEqual(ready.lines, [{ ...lines[1], start: ready.lines[0]!.start, end: duration }]);
  assert.ok(Math.abs(ready.lines[0]!.start - 0.5) < 0.05);
  assert.deepEqual(ready.moods.map(m => m.at), [0, duration]);
  assert.deepEqual(ready.result!.satisfaction, [{ at: 0, value: 50 }, { at: duration, value: 80 }]);
  assert.equal(ready.result!.checks[0]!.at, duration);
  assert.equal(ready.result!.total, 10);
  assert.equal(ready.result!.passed, false);
  const grading = JSON.parse(requests.at(-1)!.input[0].content[0]!.text!);
  assert.deepEqual(grading.lines, ready.lines.map(l => ({ ...l, looking: 0 })));
  assert.deepEqual(grading.bothSilent, []);
  assert.equal(grading.duration, duration);
  assert.match(requests.at(-1)!.instructions, listening);
  assert.match(requests.at(-1)!.instructions, /情绪激动时全程没抬头/);
  const video = await request(path + '/video' + own);
  assert.equal(video.headers.get('content-type'), 'video/webm');
  function probe(input: Buffer) {
    return JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration:stream=codec_name', '-of', 'json', 'pipe:0',
    ], { input }).toString());
  }
  const before = probe(files.webm);
  const after = probe(Buffer.from(await video.arrayBuffer()));
  assert.equal(before.format.duration, undefined);
  assert.equal(Number(after.format.duration), duration);
  assert.deepEqual(after.streams, before.streams);
  const retry = { mode: 'retry', parentId: parent.id, segment };
  outputs.assessment = {
    ...assessment, checks: [{ ...assessment.checks[0], grade: 'done' }],
    guardHits: [{ guardId: level.guards[0]!.id, at: 5.9, quote: '您请说', reason: '碰到防线' }],
  };
  const hit = await submit(level.id, retry);
  assert.equal(hit.result!.total, 20);
  assert.equal(hit.result!.passed, false);
  assert.equal(hit.result!.guardHits[0]!.at, hit.duration);
  outputs.assessment = assessment;
  const wrong = await submit(level.id, retry, false);
  assert.match(wrong.error!, /录下的都还在.*再打一次分/);
  assert.match(logs.join(' '), /检查点/);
  const failed = await api<AttemptView>('/attempts/' + wrong.id + own);
  assert.deepEqual(failed.checks, []);
  assert.deepEqual(failed.guards, []);
});

test('模型时间越界恰好 1 秒可收回，超过或为负失败，两次报告与文字稿都校正', async t => {
  assert.equal(modelTime(6, 5), 5);
  assert.throws(() => modelTime(6.001, 5), /时间/);
  assert.throws(() => modelTime(-0.1, 5), /时间/);
  const { requests, outputs, materialForm, submitMaterial } = setup(t, files);
  const last = { ...review.findings[0], end: 5.9 };
  outputs.recording = {
    ...review, findings: [last], lines: [{ ...lines[0], end: 5.9 }],
    turningPoint: { ...review.turningPoint, at: 5.9 },
  };
  outputs.textOnlyFindings = { quoted: [], findings: [{ ...last, evidence: 'words' }] };
  const ready = await submitMaterial(materialForm());
  assert.equal(ready.status, 'ready');
  for (const at of [ready.lines[0]?.end, ready.findings[0]?.end, ready.textOnlyFindings[0]?.end, ready.turningPoint?.at]) {
    assert.equal(at, ready.clip!.duration);
  }
  assert.deepEqual(JSON.parse(requests[1]!.input[0].content[0]!.text!).lines, ready.lines);
});

test('评分要求每项都有非负时间，检查点和防线理由、心声、示范按放宽后的上限校验', () => {
  const hit = { guardId: 'g1', at: 0, quote: '', reason: '字'.repeat(60) };
  const check = { ...assessment.checks[0], at: 0, reason: '字'.repeat(60), better: '字'.repeat(70) };
  const valid = { ...assessment, checks: [check], guardHits: [hit], customerVoice: '字'.repeat(60) };
  const accepts = (change: object) => schemas.assessment.safeParse({ ...valid, ...change }).success;
  assert.ok(accepts({}));
  for (const at of [null, undefined, -1]) {
    assert.ok(!accepts({ checks: [{ ...check, at }] }));
    assert.ok(!accepts({ guardHits: [{ ...hit, at }] }));
  }
  for (const reason of ['字'.repeat(61), '员工没有抬头', '静默时段没有回应', '没有证据', 'bothSilent 时没有回应', '低头3.5秒', '你一直低头看手机，没回应他']) {
    assert.ok(!accepts({ checks: [{ ...check, reason }] }));
    assert.ok(!accepts({ guardHits: [{ ...hit, reason }] }));
  }
  assert.ok(!accepts({ customerVoice: '字'.repeat(61) }));
  for (const words of ['他一直在玩手机，都不看我。', '低头看自己的手机。', '一直盯着那部手机。']) assert.ok(!accepts({ customerVoice: words }), words);
  for (const words of ['他看手机号都要看半天。', '帮顾客查看手机套餐。', '一直低着头，手里拿着手机。', '没帮他查手机里的账单。']) assert.ok(accepts({ customerVoice: words }), words);
  assert.ok(accepts({ customerVoice: '这么久了。到底要花多少钱？' }));
  assert.ok(!accepts({ customerVoice: '等好久了。怎么还没好？到底要花多少钱？' }));
  assert.ok(!accepts({ checks: [{ ...check, better: '字'.repeat(71) }] }));
  // 示范说成两句短话很自然，不因此重问
  assert.ok(accepts({ checks: [{ ...check, better: '您好。请稍等。' }] }));
});

test('文字草稿与录像草稿最多留三项待填资料，超限反馈后只保存修正结果', async t => {
  const { requests, outputs, api, createDraft, materialForm, submitMaterial } = setup(t, files);
  const missing = ['月费', '到期日', '违约金', '可换套餐'].map((label, i) => ({ id: String(i), label, value: null, plan: null, heard: false }));
  const good = [...missing.slice(0, 3), ...draft.facts];
  const before = await api<Level[]>('/levels');
  outputs.draft = [{ ...draft, facts: missing }, { ...draft, facts: good }];
  const level = await createDraft();
  assert.deepEqual(level.facts, good);
  assert.equal(requests.length, 2);
  assert.match(requests[0]!.instructions, /答不上来就办不成事.*顾客自述的用量、原因不算资料/);
  assert.match(requests[0]!.instructions, /同一件事合成一项.*都填 null，最多 3 项/);
  assert.match(requests[1]!.instructions, /上次返回不合格.*facts.*最多 3 项/);
  assert.deepEqual(requests[1]!.input, requests[0]!.input);
  outputs.recording = { ...review, facts: missing };
  const failed = await submitMaterial(materialForm());
  assert.equal(failed.status, 'failed');
  assert.equal(failed.levelId, null);
  assert.deepEqual(requests.slice(2).map(r => r.text.format.name), ['recording', 'recording']);
  assert.match(requests[3]!.instructions, /上次返回不合格.*facts.*最多 3 项/);
  assert.deepEqual(await api('/levels'), [level, ...before]);
});

test('草稿编号重复和返回格式错误都只纠正一次，第二次仍无效不写库', async t => {
  const { requests, outputs, api, createDraft, submitMaterial } = setup(t, files);
  const before = await api<Level[]>('/levels');
  const duplicate = { ...draft, checks: draft.checks.map(c => ({ ...c, id: 'same' })) };
  outputs.draft = [duplicate, draft];
  const level = await createDraft();
  assert.equal(requests.length, 2);
  assert.match(requests[1]!.instructions, /checks.*重复 id/);
  assert.deepEqual(level.checks.map(c => c.id).sort(), [...draft.checks.map(c => c.id), 'face-calm', 'face-heated', 'face-greet'].sort());
  outputs.draft = [Response.json({ output_text: '{' }), { ...draft, title: '字'.repeat(17) }, draft];
  assert.equal((await submitMaterial()).status, 'failed');
  assert.equal(requests.length, 4);
  assert.match(requests[3]!.instructions, /上次返回不合格.*JSON/);
  assert.deepEqual(await api('/levels'), [level, ...before]);
});

test('录像分析和文字复核各自纠正一次，文字复核只看通过校验的转写，不重复发录像', async t => {
  const { requests, outputs, materialForm, submitMaterial } = setup(t, files);
  outputs.recording = [{ ...review, lines: [{ ...lines[0], end: 20 }] }, review];
  const words = { ...review.findings[0], evidence: 'words' };
  outputs.textOnlyFindings = [{ quoted: [], findings: [{ ...words, evidence: 'picture' }] }, { quoted: [], findings: [words] }];
  const ready = await submitMaterial(materialForm());
  assert.equal(ready.status, 'ready');
  assert.deepEqual(ready.lines, lines);
  assert.equal(ready.textOnlyFindings[0]!.evidence, 'words');
  assert.deepEqual(requests.map(r => r.text.format.name), ['recording', 'recording', 'textOnlyFindings', 'textOnlyFindings']);
  assert.deepEqual(requests[1]!.input, requests[0]!.input);
  assert.match(requests[1]!.instructions, /lines\.0\.end 越界/);
  const content = requests[2]!.input[0].content;
  assert.deepEqual(content.map(item => item.type), ['input_text']);
  assert.deepEqual(JSON.parse(content[0]!.text!).lines, lines);
  assert.deepEqual(requests[3]!.input, requests[2]!.input);
  assert.match(requests[3]!.instructions, /findings\.0\.evidence.*words/);
});

test('对话途中声音原样来回，员工的样子等他开口了才告诉顾客，顾客的设定不传给浏览器，两边断开都会收尾，别的网站连不进来', async t => {
  const { publish, live } = setup(t, files);
  const level = await publish();
  const { calls, dial } = await live();
  const hello = { levelId: level.id, staff: '小张', mode: 'practice' };
  const call = await dial(hello);
  const [{ events, socket }] = calls as [(typeof calls)[0]];
  call.socket.send(Uint8Array.from([1, 2, 3, 4]));
  call.socket.send(JSON.stringify({ type: 'mood', mood: '认真听', seen: '低着头没看你' }));
  call.socket.send(JSON.stringify({ type: 'mood', mood: '不耐烦', seen: '看着你' }));
  await until(() => events.length >= 3);
  assert.equal(events.find(e => e.type === 'session.input_audio.append')!.audio, 'AQIDBA==');
  // 员工安静的时候、顾客自己说话的时候都不递，递了顾客会当成该开口，去催员工
  const told = () => events.filter(e => e.type === 'session.thinking.append').map(e => e.content!);
  socket.send(JSON.stringify({ type: 'session.output_audio.delta', delta: 'BQYHCA==' }));
  socket.send(JSON.stringify({ type: 'session.output_transcript.delta', delta: '哎', start_ms: 600, end_ms: 800 }));
  await until(() => call.events.length > 1);
  assert.deepEqual([...call.sounds[0]!], [5, 6, 7, 8]);
  assert.deepEqual(call.events[1], { type: 'text', who: 'customer', text: '哎', start: 0.6, end: 0.8 });
  assert.deepEqual(told(), []);
  for (const delta of ['您', '好']) socket.send(JSON.stringify({ type: 'session.input_transcript.delta', delta, start_ms: 900, end_ms: 1000 }));
  await until(() => call.events.length > 3 && told().length);
  assert.equal(told().length, 1);
  assert.match(told()[0]!, /不耐烦.*低着头没看你，后来看着你/);
  for (const secret of [level.customer.cares, level.customer.who, 'fake-secret']) assert.ok(!JSON.stringify(call.events).includes(secret));
  call.socket.send(JSON.stringify({ type: 'close' }));
  await call.closed;
  assert.equal(call.events.at(-1)!.type, 'closed');
  // 关掉页面：替他挂断，不然会一直计费
  const gone = await dial(hello);
  gone.socket.close();
  await until(() => calls[1]!.events.some(e => e.type === 'session.close'));
  // OpenAI 那头断了：浏览器这边也断开，好让页面留住录像
  const dropped = await dial(hello);
  calls[2]!.socket.close();
  await dropped.closed;
  assert.ok(!dropped.events.some(e => e.type === 'closed'));
  await dial(hello, 'https://evil.example');
  assert.equal(calls.length, 3);
  // 发来看不懂的消息：只断这一通，别人还能接着打
  for (const [i, garbage] of ['not-json', 'null', '{"type":"session.output_audio.delta","delta":7}'].entries()) {
    const odd = await dial(hello);
    calls[3 + i]!.socket.send(garbage);
    await odd.closed;
  }
  assert.equal((await dial(hello)).refused, null);
});

test('升级时还开着旧页面的，录像照样收；会看脸之前录的，也能打开成绩、再打一次分', async t => {
  const { publish, submit, outputs, store, restart, api, wait, attemptForm } = setup(t, files);
  const level = await publish();
  const graded = await submit(level.id, { face: undefined });
  assert.equal(graded.result!.face, null);
  // 有一处坏了就拒收，不能悄悄当成没量到
  const { droop: _, ...broken } = pose();
  await api('/attempts', 400, attemptForm(level.id, { face: [...faceDown(0, 5), { at: 4.9, pose: broken }] }));
  await api('/attempts', 400, attemptForm(level.id, { face: [{ at: 0, pose: { ...pose(), eyes: '坏了' } }] }));
  // 旧页面没记眼睛，还多记了抬眉和抿嘴，量到的都留着；再早的只记了抬头低头和笑
  const { eyes: __, ...blind } = pose();
  const last = await submit(level.id, { face: faceDown(1, 3).map(p => { const { eyes, ...rest } = p.pose!; return { ...p, pose: { ...rest, raise: 0.2, press: 0 } }; }) });
  assert.deepEqual([last.result!.face!.downs, store.get('attemptInputs', last.id).face], [[{ start: 1, end: 3 }], faceDown(1, 3)]);
  const older = await submit(level.id, { face: Array.from({ length: 20 }, (_, i) => ({ at: i / 4, pose: { down: 5, side: 0, smile: 0 } })) });
  assert.equal(older.result!.face, null);
  assert.match(older.result!.checks.at(-1)!.reason, /脸没拍清/);
  const { faced, frowns, droops, ...plain } = (await submit(level.id)).result!.face!;
  store.save('attempts', { ...older, result: { ...older.result!, face: plain as FaceReading } });
  const early = await submit(level.id), { eyes: ___, ...usual } = early.result!.face!.usual, inputs = store.get('attemptInputs', early.id);
  outputs.assessment = {};
  const failed = await submit(level.id, {}, false);
  for (const { id } of [graded, failed]) {
    const { face, lines, ...before } = store.get('attemptInputs', id);
    store.save('attemptInputs', before as typeof before & { face: typeof face; lines: typeof lines });
  }
  // 量眼睛之前练的，分不变，眼睛按平看算；还没打分的录像重新量
  store.save('attempts', { ...early, result: { ...early.result!, face: { ...early.result!.face!, usual: usual as Posture } } });
  store.save('attemptInputs', { ...inputs, face: inputs.face.map(p => { const { eyes, ...rest } = p.pose!; return { ...p, pose: rest as Pose }; }) });
  const clips = { scored: { status: 'ready', error: null, result: graded.result }, broken: { status: 'failed', error: '没打成', result: null }, unscored: null } as const;
  for (const [id, score] of Object.entries(clips)) {
    store.save('materials', { id, score, findings: [], textOnlyFindings: [] } as unknown as Material);
    store.save('filmed', { id, points: [{ at: 0, pose: blind as Pose }] });
  }
  const reopened = restart();
  assert.deepEqual([reopened.get('attempts', early.id).result!.total, reopened.get('attempts', early.id).result!.face!.usual.eyes], [early.result!.total, 0]);
  assert.deepEqual(reopened.get('attemptInputs', early.id).face, inputs.face);
  assert.deepEqual(Object.keys(clips).map(id => [reopened.find('filmed', id)?.points[0]!.pose!.eyes, reopened.get('materials', id).score?.status]), [[0, 'ready'], [undefined, undefined], [undefined, undefined]]);
  for (const { id, lines } of [graded, failed]) assert.deepEqual(reopened.get('attemptInputs', id).lines, lines);
  assert.deepEqual(reopened.get('attempts', older.id).result!.face, { ...plain, faced: [], frowns: [], droops: [] });
  outputs.assessment = assessment;
  assert.deepEqual((await api<AttemptView>('/attempts/' + graded.id + own)).face, []);
  await api('/attempts/' + failed.id + '/regrade' + own, 202, undefined, 'POST');
  const again = await wait<Attempt>('/attempts/' + failed.id + own);
  assert.equal(again.status, 'ready', again.error ?? '');
  assert.equal(again.result!.face, null);
  assert.deepEqual(again.result!.ignored, []);
});

test('字幕对到录音里真正开口的时间，网络停顿后越差越多也能对上', () => {
  const quiet = (text: string) => text.split(' ').map(x => { const [start, end] = x.split('-').map(Number); return { start: start!, end: end! }; });
  // 2026-12-23 和 GPT-Live 1.2 真实对话一次录下的数据
  const silence = {
    staff: quiet('0-8.8 13.3-20.8 21.4-21.9 23.8-24.3 31.7-39.2 41.5-42 44.4-44.9 46.3-54.2'),
    customer: quiet('0-1.8 6.6-15.6 20-20.7 22.1-26.6 26.9-34.5 39.6-44.1 44.7-47.1 47.3-49.1 51.1-51.7 52.8-54.2'),
  };
  const heard: [Line['who'], number, number][] = [['customer', 0, 4.9], ['staff', 9.1, 14.1], ['customer', 13.9, 20.1], ['staff', 22.7, 25.5],
    ['staff', 26.5, 33.7], ['customer', 25.3, 25.9], ['customer', 33.5, 38.7], ['staff', 41.3, 43.7], ['staff', 44.3, 46.7]];
  assert.deepEqual(alignLines(heard.map(([who, start, end]) => ({ who, start, end, text: '话' })), silence, 54.2).map(l => [l.who, l.start, l.end]), [
    ['customer', 1.8, 6.6], ['staff', 8.8, 13.3], ['customer', 15.6, 22.1], ['staff', 20.8, 23.8], ['staff', 24.3, 31.7],
    ['customer', 26.6, 26.9], ['customer', 34.5, 39.6], ['staff', 39.2, 41.5], ['staff', 42, 44.4],
  ]);
  // 一口气说完、中间被插了话，后半句没有单独的开口，沿用前半句的差值
  assert.deepEqual(alignLines([{ who: 'staff', start: 3, end: 5, text: '前半句' }, { who: 'staff', start: 6, end: 9, text: '后半句' }],
    { staff: quiet('0-2 8-10'), customer: [] }, 10).map(l => [l.start, l.end]), [[2, 4], [5, 8]]);
  // 两句之间停得太短，录音里连成一段：后一句留在原处，不能挪到顾客追问之后去
  const talk: Line[] = [{ who: 'staff', start: 1.5, end: 2.2, text: '每月一百元' }, { who: 'staff', start: 2.45, end: 2.9, text: '含' },
    { who: 'customer', start: 3, end: 4.2, text: '合约要签多久' }, { who: 'staff', start: 4.6, end: 5.2, text: '一年' }];
  assert.deepEqual(alignLines(talk, { staff: quiet('0-1.5 2.9-4.6 5.2-8'), customer: quiet('0-3 4.2-8') }, 8).map(l => [l.text, l.start]),
    talk.map(l => [l.text, l.start]));
  // 录音一开头不到半秒的一问一答，不能排成先答后问
  const quick: Line[] = [{ who: 'customer', start: 0, end: 0.36, text: '多少？' }, { who: 'staff', start: 0.46, end: 1.2, text: '59元' }];
  assert.deepEqual(alignLines(quick, { staff: quiet('1.2-3'), customer: quiet('0.36-3') }, 3).map(l => [l.text, l.start]), quick.map(l => [l.text, l.start]));
  // 两个人同一刻开口，照原来的先后
  assert.deepEqual(alignLines([{ who: 'customer', start: 2.1, end: 3, text: '先' }, { who: 'staff', start: 2.2, end: 3, text: '后' }], { staff: quiet('0-2 3-5'), customer: quiet('0-2 3-5') }, 5).map(l => l.text), ['先', '后']);
  // 五分钟里说了三百句也要很快算完，算的时候别人的对话停着，停 8 秒就断线了
  const many = Array.from({ length: 300 }, (_, i) => ({ who: 'staff' as const, start: Math.max(0, i + Math.sin(i * 7)), end: i + 1, text: '话' }));
  const from = performance.now();
  alignLines(many, { staff: many.map((_, i) => ({ start: i + 0.4, end: i + 0.95 })), customer: [] }, 300);
  assert.ok(performance.now() - from < 2000, `用了 ${Math.round(performance.now() - from)} 毫秒`);
});

// 新加的接口会自动进到这个测试里。给员工用的，要在 forStaff 里写明；其余的，别的员工和没表明身份的都必须进不去。
test('守门：除了写明给员工用的接口，别的员工和没表明身份的一律进不去', async t => {
  const { api, request, submit, publish, store } = setup(t, files);
  const level = await publish();
  const attempt = await submit(level.id);
  await api(`/attempts/${attempt.id}/disputes`, 201, { checkId: 'c1', reason: '小张的理由', staff: '小张' });
  const forStaff = ['GET /staff/levels', 'GET /staff/levels/:id', 'GET /staff/attempts', 'GET /staff/growth',
    // 换个顾客考时来的是哪位，只给称呼和场景，心里在意什么不给，见 guests.test.ts
    'GET /staff/levels/:id/guest',
    // 店长收下的好说法，全店都能听；没收下的不行，见 training.test.ts
    'GET /staff/sayings/:id/voice',
    'GET /live/session', 'POST /live/mood', 'POST /attempts'];
  const routes = new Set(createApp(store).routes
    .filter(r => ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(r.method) && r.path.startsWith('/api/'))
    .map(r => `${r.method} ${r.path.slice(4)}`));
  assert.ok(routes.size > 20 && forStaff.every(r => routes.has(r)));
  for (const route of routes) {
    if (forStaff.includes(route)) continue;
    const [method, path] = route.split(' ') as [string, string];
    const target = path.replace(':id', attempt.id).replace(':checkId', 'c1');
    for (const query of ['?as=staff&staff=别人', '']) {
      const response = await request(target + query, {
        method, headers: { 'Content-Type': 'application/json' },
        ...(method !== 'GET' && { body: JSON.stringify({ checkId: 'c1', reason: '别人的理由', staff: '别人' }) }),
      });
      assert.equal(response.status, 403, `${route}${query} 应该进不去。只给店长的接口不要放在 /staff、/live、/attempts 下，给员工的要核对是不是本人`);
    }
  }
  assert.deepEqual(await api('/staff/attempts?as=staff&staff=别人'), []);
  assert.equal((await api<Growth>('/staff/growth?as=staff&staff=别人')).count, 0);
});

test('守门：请求、离开提醒各只写在一处，身份不存在各标签页共用的地方', () => {
  const dir = join(import.meta.dirname, '../web/src');
  for (const name of readdirSync(dir).filter(n => /\.tsx?$/.test(n))) {
    const source = readFileSync(join(dir, name), 'utf8');
    if (name !== 'api.ts') assert.doesNotMatch(source, /\bfetch\(/, `${name} 请改用 api.ts 里的 get、send、upload，身份由它带上`);
    assert.doesNotMatch(source, /localStorage/, `${name} 请用 staff.tsx 里的 staffName。localStorage 各标签页共用，两个人同时用会记错人`);
    if (name !== 'ui.tsx') assert.doesNotMatch(source, /beforeunload/, `${name} 请改用 ui.tsx 里的 useUnsaved，它同时管链接、前进后退和关页面`);
  }
});

test('同一份数据只能开一个服务，第二个在改动任何记录之前就停下，正在打的分不受影响', async t => {
  const { dir, store, publish, submit } = setup(t, files);
  const level = await publish();
  const attempt = await submit(level.id);
  store.save('attempts', { ...attempt, status: 'processing', result: null });
  assert.throws(() => new Store(dir), /已经开着了/);
  const second = spawnSync(process.execPath, [join(import.meta.dirname, '../server/index.ts')], {
    env: { ...process.env, DATA_DIR: dir, PORT: '0' }, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(second.status, 1);
  assert.match(second.stderr, /已经开着了/);
  assert.equal(store.get('attempts', attempt.id).status, 'processing');
});

test('同一次对话重复保存只算一次，不多打一次分；没有开始过的对话不收', async t => {
  const { dir, api, publish, wait, attemptForm, requests, store } = setup(t, files);
  const level = await publish();
  const start = requests.length;
  const { id: call } = store.save('calls', { id: '同一次对话', levelId: level.id, staff: '小张', mode: 'exam', parentId: null, segment: null, focus: null, guest: null, createdAt: new Date().toISOString(), said: { staff: lines[1]!.text, customer: lines[0]!.text } }), meta = { call };
  const first = await api<Attempt>('/attempts', 202, attemptForm(level.id, meta));
  const again = await api<Attempt>('/attempts', 202, attemptForm(level.id, meta));
  assert.equal(again.id, first.id);
  await wait(`/attempts/${first.id}?as=staff&staff=小张`);
  assert.equal((await api<Attempt>('/attempts', 202, attemptForm(level.id, meta))).id, first.id);
  assert.equal(store.list('attempts').length, 1);
  assert.equal(requests.length - start, 1);
  assert.deepEqual(readdirSync(dir, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => x.name), [first.id]);
  await api('/attempts', 404, attemptForm(level.id, { call: '没开始过' }));
  await api('/attempts', 400, attemptForm(level.id, { call: undefined }));
});

test('以前的关卡升级后多出表情一项，原来的检查点按新旧分值换算；有人练过的不动', async t => {
  const { store, restart, createDraft, publish, submit } = setup(t, files);
  const byId = (l: Level): Level => ({ ...l, checks: [...l.checks.slice(0, 8).sort((a, b) => a.id.localeCompare(b.id)), ...l.checks.slice(8)] });
  const level = byId(await createDraft()), tried = byId(await publish());
  await submit(tried.id);
  const points = (level: Level) => level.checks.map(c => [c.id, c.points]);
  const old = (level: Level, id: string, ...points: number[]) => store.save('levels', { ...level, id, checks: level.checks.slice(0, 8).map((c, i) => ({ ...c, points: points[i]! })) });
  old(level, 'default', 25, 10, 20, 10, 10, 10, 10, 5);
  old(level, 'custom', 0, 0, 50, 0, 0, 0, 50, 0);
  // 很早的版本里顾客形象是随便写的，也没有版本号，升级时不能把服务卡在门口
  const { version: _, ...unnumbered } = level;
  store.save('levels', { ...unnumbered, id: 'early', customer: { ...level.customer, look: '短发' }, checks: level.checks.slice(0, 8) } as unknown as Level);
  store.save('levels', { ...level, id: 'taken', checks: level.checks.slice(0, 8).map((c, i) => ({ ...c, id: i ? c.id : 'face-calm', points: [25, 10, 20, 10, 10, 10, 10, 5][i]! })) });
  const kept = old(tried, tried.id, 25, 10, 20, 10, 10, 10, 10, 5);
  const after = restart(), face = [['face-calm', 6], ['face-heated', 5], ['face-greet', 4]];
  assert.deepEqual(points(after.get('levels', 'default')), [['c1', 20], ['c2', 15], ['c3', 17], ['c4', 8], ['c5', 8], ['c6', 7], ['c7', 7], ['c8', 3], ...face]);
  assert.deepEqual(points(after.get('levels', 'custom')), [['c1', 0], ['c2', 0], ['c3', 47], ['c4', 0], ['c5', 0], ['c6', 0], ['c7', 38], ['c8', 0], ...face]);
  assert.equal(after.get('levels', 'early').version, 1);
  const renamed = after.get('levels', 'taken');
  assert.equal(new Set(renamed.checks.map(c => c.id)).size, 11);
  // 开着的旧页面不能把换算过的盖回去
  assert.equal(after.get('levels', 'default').version, level.version + 1);
  assert.deepEqual(after.get('levels', tried.id), kept);
  const once = after.list('levels');
  assert.deepEqual(restart().list('levels'), once);
});

/** 以前自带的关卡，资料名称里写着“（示例）”。 */
const marked = (l: Level): Level => ({ ...l, facts: l.facts.map(f => ({ ...f, label: f.label + '（示例）' })) });

test('没写失败经过的版本升级：示例补上，练过的也补，店长自己做的留空，别的都不动', async t => {
  const { store, restart, publish, submit } = setup(t, files);
  const examples = store.list('levels'), own = await publish(), names = examples.map(l => l.title);
  store.save('attempts', { ...await submit(own.id), levelId: examples[0]!.id });
  for (const { story: _, ...l } of store.list('levels')) store.save('levels', (names.includes(l.title) ? marked(l as Level) : l) as Level);
  const after = restart();
  assert.ok(own.story && examples.length === 2 && examples.every(l => l.story));
  for (const l of examples) assert.deepEqual(after.get('levels', l.id), marked(l));
  assert.equal(after.get('levels', own.id).story, null);
});

test('没有店规的版本升级：放进知识库，没人练过的示例换新的，别的关卡、成绩和旧知识都留着', async t => {
  const { store, restart, createDraft, publish, submit, submitMaterial, materialForm } = setup(t, files);
  const [li] = store.list('levels').filter(l => l.title === '李大爷要转走手机号'), draft = await createDraft(), tried = await publish(), attempt = await submit(tried.id);
  const material = await submitMaterial(materialForm());
  // 退回到以前存的样子
  const bare = <T extends object>(item: T, ...keys: string[]) => Object.fromEntries(Object.entries(item).filter(([k]) => !keys.includes(k))) as T;
  const older = (l: Level) => ({ ...bare(l, 'story'), facts: l.facts.map(f => bare(f, 'plan', 'heard')), checks: l.checks.map(c => ({ ...bare(c, 'rule'), basis: '店长规则（待定）' })) });
  for (const l of store.list('levels')) store.save('levels', older(l));
  store.save('levels', { ...older(marked(li!)), checks: older(li!).checks.slice(0, 5) });
  // 店长自己做的，和示例同名也不能盖掉
  const namesake = { ...older(tried), id: 'namesake', title: li!.title };
  store.save('levels', namesake);
  const old = { ...attempt, result: { ...attempt.result!, checks: attempt.result!.checks.map(c => bare(c, 'rule')) } };
  store.save('attempts', old);
  store.save('materials', { ...material, findings: material.findings.map(f => bare(f, 'rule', 'wrong')) });
  for (const { id, text } of [...store.list('knowledge'), { id: 'k', text: '先说月费' }]) {
    store.save('knowledge', { id, kind: '好说法', metric: 'clear', text, disputeId: null, createdAt: '2026-12-22T00:00:00.000Z', revokedAt: null } as unknown as Knowledge);
  }

  // 前一版把经验和店规放在一起，每条只有一句
  store.save('knowledge', { id: 'calm', kind: 'tip', no: null, label: '', text: '安抚一句就够，接着马上办事。', disputeId: null, createdAt: '2026-12-22T00:00:00.000Z', revokedAt: null } as unknown as Knowledge);

  const after = restart(), rules = after.list('knowledge').filter(k => k.kind === 'rule');
  assert.equal(rules.length, 10);
  const kept = { disputeId: null, createdAt: '2026-12-22T00:00:00.000Z', revokedAt: null };
  assert.deepEqual(after.get('experience', 'k'), { id: 'k', when: '', judge: '讲得清，好说法：先说月费', why: '', ...kept });
  assert.deepEqual(after.get('experience', 'calm'), { id: 'calm', when: '顾客着急，员工安抚了一句，接着马上办事', judge: '一句就够，不用多说', why: '顾客要的是把事办成', ...kept });
  assert.ok(after.list('knowledge').every(k => ['plan', 'rule'].includes(k.kind)));
  const fresh = after.get('levels', li!.id);
  // 失败经过只给示例补上，店长自己做的不替他编
  assert.ok(li!.story);
  assert.deepEqual([li!, draft, tried, namesake].map(l => after.get('levels', l.id).story), [li!.story, null, null, null]);
  assert.deepEqual([fresh.version, fresh.checks.length, fresh.publishedAt, fresh.facts.map(f => f.label)], [li!.version + 1, li!.checks.length, li!.publishedAt, li!.facts.map(f => f.label)]);
  assert.ok(fresh.checks.every(c => !c.rule || rules.some(r => r.id === c.rule)) && fresh.checks.some(c => c.rule));
  for (const l of [draft, tried]) {
    const now = after.get('levels', l.id);
    assert.deepEqual([now.version, now.checks.map(c => [c.id, c.rule, c.basis.includes('待定')]), now.facts], [l.version, l.checks.map(c => [c.id, null, false]), l.facts]);
  }
  assert.deepEqual(after.get('levels', 'namesake').checks.map(c => c.text), namesake.checks.map(c => c.text));
  assert.deepEqual(after.get('attempts', attempt.id).result!.checks.map(c => c.rule), attempt.result!.checks.map(() => null));
  const [found] = after.get('materials', material.id).findings;
  assert.deepEqual([found!.rule, found!.wrong], [null, null]);
  const once = [after.list('knowledge'), after.list('experience')], again = restart();
  assert.deepEqual([again.list('knowledge'), again.list('experience')], once);
});
