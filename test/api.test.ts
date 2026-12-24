import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { Attempt, AttemptView, Dispute, Drafted, Experience, Knowledge, Level, Line, Material, Progress, StaffLevel } from '../shared/types.ts';
import { addText } from '../shared/lines.ts';
import { LiveCall } from '../server/live.ts';
import { extractAudio } from '../server/media.ts';
import { assessment, assertUserMessage, draft, faceDown, film, generate, lines, listening, media, pose, review, setup, until } from './fixtures.ts';

const files = media();
const incoming = (fields: Record<string, string>) => { const form = new FormData(); for (const [k, v] of Object.entries(fields)) form.set(k, v); return form; };
const own = '?as=staff&staff=小张';

test('草稿须补齐业务资料，防线与分值受保护，员工只看到已发布的公开字段', async t => {
  const { api, outputs, createDraft } = setup(t, files);
  const initial = await api<Level[]>('/levels');
  const staffInitial = await api<StaffLevel[]>('/staff/levels');
  outputs.draft = { ...draft, facts: [
    { id: 'fee', label: '月费', value: null, plan: null, heard: false }, { id: 'term', label: '合约期', value: '  ', plan: null, heard: false },
  ] };
  const level = await createDraft();
  const path = '/levels/' + level.id;
  assert.equal(level.source, 'text');
  assert.equal(level.status, 'draft');
  assert.equal(level.guards.filter(g => g.common && g.enabled).length, 4);
  assert.equal(level.guards.find(g => g.id === 'g1')?.enabled, false);
  assert.deepEqual(await api('/levels'), [level, ...initial]);
  await api('/levels?as=staff', 403);
  await api(path + '?as=staff', 403);
  assert.deepEqual(await api('/staff/levels'), staffInitial);
  await api('/staff' + path, 404);
  const missing = await api<{ error: string }>(path + '/publish', 409, { version: 1 });
  assert.match(missing.error, /月费.*合约期/);
  const edit = (data: object, status = 400, version = 1) => api<Level>(path, status, { version, ...data }, 'PUT');
  await edit({ scene: 'home' });
  await edit({ customer: { ...level.customer, look: 'chen' } });
  await edit({ customer: { ...level.customer, look: 'other' } });
  await edit({ customer: { ...level.customer, voice: '女' } });
  await edit({ guards: level.guards.slice(1) });
  await edit({ guards: level.guards.map(g => ({ ...g, enabled: false })) });
  await edit({ guards: level.guards.map(g => ({ ...g, text: '换掉防线' })) });
  await edit({ checks: level.checks.map(c => ({ ...c, points: 49 })) });
  // 分值只收整数。合计 100 的小数累加有误差，刚好 60 分的会被算成 59 分
  const decimals = [10.2, 21.9, 27.4, 40.5];
  const refused = await edit({ checks: level.checks.map((c, i) => ({ ...c, points: decimals[i] ?? 0 })) }) as unknown as { error: string };
  assert.match(refused.error, /整数/);
  await edit({ checks: level.checks.map(c => ({ ...c, id: '重复' })) });
  // 表情三条由程序判，不能改写或增减，分值可以调
  const face = level.checks.filter(c => c.metric === 'face');
  assert.deepEqual(face.map(c => c.points), [6, 5, 4]);
  for (const checks of [
    level.checks.map(c => c === face[0] ? { ...c, text: '一直笑' } : c),
    level.checks.map(c => c === face[0] ? { ...c, metric: 'tone' } : c),
    level.checks.filter(c => c !== face[0]).map((c, i) => i ? c : { ...c, points: c.points + 6 }),
    [...level.checks, { ...face[0], id: 'more', points: 0 }],
  ]) assert.match((await edit({ checks }) as unknown as { error: string }).error, /表情这三条/);
  const updated = await edit({
    ...level, status: 'published', facts: draft.facts,
    checks: level.checks.map(c => ({ ...c, basis: '虚假依据' })),
    guards: level.guards.map(g => ({ ...g, enabled: true })),
  }, 200);
  assert.equal(updated.status, 'draft');
  assert.ok(updated.guards.every(g => g.enabled));
  assert.ok(!JSON.stringify(updated).includes('虚假依据'));
  // 另一个页面还停在旧草稿上：既不能覆盖，也不能把它没看过的内容发布出去
  assert.equal(updated.version, 2);
  await edit({ title: '旧页面的标题' }, 409);
  await edit({ ...level, title: '旧页面的标题' }, 409);
  await api(path + '/publish', 409, { version: 1 });
  await api(path + '/publish', 400, {});
  assert.deepEqual(await api(path), updated);
  const level2 = await api<Level>(path + '/publish', 200, { version: 2 });
  assert.equal(level2.status, 'published');
  await api(path + '/publish', 409, { version: 2 });
  await edit({ title: '不能再改' }, 409, 2);
  const visible = await api<StaffLevel>('/staff' + path);
  assert.deepEqual(visible, {
    id: level.id, title: level.title, scene: 'hall', brief: level.brief, story: draft.story, source: 'text', createdAt: level.createdAt,
    customer: { name: '王阿姨' }, facts: draft.facts,
  });
  assert.deepEqual(await api('/staff/levels'), [visible, ...staffInitial]);
  assert.doesNotMatch(JSON.stringify(visible), /cares|checks|guards|隐藏顾虑|检查点专属值|本关防线专属值/);
});

test('录像按每秒两帧附时间和单声道声音，第二次只有文字，草稿与报告一起保存', async t => {
  const { api, requests, materialForm, submitMaterial, request } = setup(t, files);
  const done = await submitMaterial(materialForm());
  const path = '/materials/' + done.id;
  assert.equal(done.status, 'ready', done.error ?? '');
  assert.deepEqual(done.lines, lines);
  assert.deepEqual(done.textOnlyFindings, []);
  assert.deepEqual([done.findings[0]?.basis, done.findings[0]?.rule], ['', { no: 7, text: '查资料时，不能低着头超过 5 秒不说话。' }]);
  assert.deepEqual(done.turningPoint, review.turningPoint);
  assert.deepEqual(await api('/materials'), [done]);
  assert.ok(done.clip?.kind === 'video' && Math.abs(done.clip.duration - 5) < 0.1);
  const level = await api<Level>('/levels/' + done.levelId);
  assert.equal(level.materialId, done.id);
  assert.equal(level.source, 'video');
  assert.equal(level.status, 'draft');
  assert.equal(requests.length, 2);
  for (const req of requests) {
    assert.equal(req.model, 'test-model');
    assert.equal(req.text.format.type, 'json_schema');
    assert.equal(req.text.format.strict, true);
    assert.equal(req.text.format.schema.type, 'object');
    assert.equal(req.text.format.schema.additionalProperties, false);
  }
  assert.equal(requests[0]!.text.format.name, 'recording');
  assert.match(requests[0]!.instructions, listening);
  const content = requests[0]!.input[0].content;
  assert.match(content[0]!.text!, /镜头对着员工拍，顾客不露脸/);
  function probe(url: string) {
    const input = Buffer.from(url.split(',')[1]!, 'base64');
    const output = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_name,channels,width,height', '-of', 'json', 'pipe:0',
    ], { input });
    return JSON.parse(output.toString()).streams[0];
  }
  const mp3 = content.find(item => item.type === 'input_audio')!.audio_url!;
  assert.match(mp3, /^data:audio\/mpeg;base64,/);
  assert.deepEqual(probe(mp3), { codec_name: 'mp3', channels: 1 });
  const images = content.filter(item => item.type === 'input_image');
  assert.equal(images.length, 10);
  assert.deepEqual(probe(images[0]!.image_url!), { codec_name: 'mjpeg', width: 768, height: 576 });
  images.forEach((frame, i) => {
    assert.match(frame.image_url!, /^data:image\/jpeg;base64,/);
    assert.deepEqual(content[content.indexOf(frame) - 1], { type: 'input_text', text: `t=${i / 2}s` });
  });
  const textOnly = requests[1]!.input;
  assert.equal(textOnly.length, 1);
  assert.equal(textOnly[0].content.length, 1);
  assert.equal(textOnly[0].content[0]?.type, 'input_text');
  assert.deepEqual(JSON.parse(textOnly[0].content[0]!.text!).lines, lines);
  const video = path + '/clip?as=manager';
  const partial = await request(video, { headers: { Range: 'bytes=1-9' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('Content-Range'), `bytes 1-9/${files.video.length}`);
  assert.equal(partial.headers.get('Accept-Ranges'), 'bytes');
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), files.video.subarray(1, 10));
  const suffix = await request(video, { headers: { Range: 'bytes=-7' } });
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), files.video.subarray(-7));
  const invalid = await request(video, { headers: { Range: `bytes=${files.video.length}-` } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('Content-Range'), `bytes */${files.video.length}`);
  assertUserMessage((await invalid.json()).error);
});

test('提交内容或录音不完整时提示具体操作，技术原因只写日志', async t => {
  const { api, request, outputs, publish, attemptForm, submitMaterial, logs } = setup(t, files);
  const level = await publish();
  type Failure = { error: string };
  const broken = await request('/knowledge/incoming/x?as=manager', { method: 'POST', body: '{' });
  assert.equal(broken.status, 400);
  assertUserMessage((await broken.json()).error);
  await api('/materials', 400, {});
  await api('/unknown', 404);
  const missingName = await api<Failure>('/staff/attempts?as=staff', 400);
  assert.match(missingName.error, /名字/);
  const form = attemptForm(level.id, {});
  form.delete('staffAudio');
  assert.match((await api<Failure>('/attempts', 400, form)).error, /员工的声音/);
  form.set('meta', '{');
  assert.match((await api<Failure>('/attempts', 400, form)).error, /重新保存/);
  outputs.draft = new Response('internal failure');
  const failed = await submitMaterial();
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /材料都还在.*再试一次/);
  assert.match(logs.join(' '), /JSON/);
  assert.match(logs.join(' '), /multipart/);
  assert.match(logs.join(' '), /meta/);
});

test('录音、照片和写的话一起交：各归各的给 AI，录音里不许说是看画面看出来的', async t => {
  const { api, request, requests, outputs, materialForm, submitMaterial } = setup(t, files);
  // 手机上的录音常带一张封面图，不能当成录像；照片宽过 2048 才缩小
  const voice = generate('-f', 'lavfi', '-i', 'sine=duration=2', '-f', 'lavfi', '-i', 'color=size=64x64:rate=1:duration=1',
    '-map', '0', '-map', '1', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', '-c:a', 'flac', '-f', 'flac');
  const photo = (size: string, ...format: string[]) => generate('-f', 'lavfi', '-i', `color=size=${size}`, '-frames:v', '1', '-f', 'image2pipe', ...format);
  const photos = [photo('3000x1000', '-c:v', 'mjpeg'), photo('80x60', '-c:v', 'png'), readFileSync(import.meta.dirname + '/iphone.heic')];
  const words = { ...review.findings[0]!, evidence: 'words', start: 0, end: 1 };
  const heard = { ...review, lines: [{ ...lines[0]!, end: 1 }], turningPoint: null, findings: [words] };
  outputs.recording = [{ ...heard, findings: [{ ...words, evidence: 'picture' }] }, heard];
  const done = await submitMaterial(materialForm({ text: '投诉人很生气', clip: voice, photos }));
  assert.equal(done.status, 'ready', done.error ?? '');
  assert.equal(done.text, '投诉人很生气');
  assert.equal(done.photos, 3);
  assert.equal(done.clip?.kind, 'audio');
  assert.ok(Math.abs(done.clip!.duration - 2) < 0.2);
  assert.equal((await api<Level>('/levels/' + done.levelId)).source, 'audio');
  assert.match(requests[1]!.instructions, /上次返回不合格.*evidence/);
  const content = requests[0]!.input[0].content;
  assert.deepEqual(content.map(item => item.type), ['input_text', 'input_audio', 'input_text', 'input_text', 'input_text', 'input_image', 'input_text', 'input_image', 'input_text', 'input_image']);
  assert.match(content[0]!.text!, /^录音时长/);
  assert.match(content[2]!.text!, /^知识库/);
  assert.match(content[3]!.text!, /投诉人很生气/);
  const path = `/materials/${done.id}`;
  assert.equal((await request(path + '/clip?as=manager')).headers.get('Content-Type'), 'audio/mpeg');
  for (const [i, expected] of ['2048,682', '80,60', '640,1100'].entries()) {
    const saved = await request(`${path}/photos/${i}?as=manager`);
    assert.equal(saved.headers.get('Content-Type'), 'image/jpeg');
    const size = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', 'pipe:0'], { input: Buffer.from(await saved.arrayBuffer()) });
    assert.equal(size.toString().trim(), expected);
  }
  for (const wrong of ['3', '-1', 'x']) await api(`${path}/photos/${wrong}`, 404);
  for (const secret of ['', '/clip', '/photos/0']) assert.equal((await request(path + secret + '?as=staff')).status, 403);
});

test('只有照片或只写了话也能做成关卡，不看录像、不列问题', async t => {
  const { api, requests, materialForm, submitMaterial } = setup(t, files);
  const photo = generate('-f', 'lavfi', '-i', 'color=size=80x60', '-frames:v', '1', '-c:v', 'mjpeg', '-f', 'image2pipe');
  for (const [form, source] of [[{ photos: [photo] }, 'photo'], [{ text: '新出了 29 元套餐' }, 'text']] as const) {
    const done = await submitMaterial(materialForm({ ...form, photos: 'photos' in form ? [...form.photos] : [] }));
    assert.equal(done.status, 'ready', done.error ?? '');
    assert.equal(done.clip, null);
    assert.deepEqual([done.lines, done.findings, done.textOnlyFindings, done.turningPoint], [[], [], [], null]);
    assert.equal((await api<Level>('/levels/' + done.levelId)).source, source);
  }
  assert.deepEqual(requests.map(r => r.text.format.name), ['draft', 'draft']);
  assert.match(requests[1]!.input[0].content[0]!.text!, /29 元套餐/);
});

test('交的材料不对，当场说清怎么办，什么都不留下', async t => {
  const { api, requests, materialForm, store } = setup(t, files);
  const refuse = async (form: FormData, why: RegExp) => assert.match((await api<{ error: string }>('/materials', 400, form)).error, why);
  await refuse(materialForm({}), /先写一句/);
  const silent = generate('-f', 'lavfi', '-i', 'color=size=64x48:rate=4:duration=2', '-an', '-c:v', 'libvpx', '-f', 'webm');
  await refuse(materialForm({ clip: silent }), /没有声音.*写下来/);
  await refuse(materialForm({ clip: Buffer.from('不是录像') }), /打不开/);
  const two = materialForm();
  two.append('clip', new Blob([files.video]), 'two.mp4');
  await refuse(two, /一次只能交一段/);
  await refuse(materialForm({ text: '有', photos: [Buffer.from('不是照片')] }), /第 1 张照片打不开/);
  await refuse(materialForm({ photos: Array.from({ length: 7 }, () => Buffer.from('x')) }), /最多交 6 张/);
  // 空附件要说出来，不能悄悄按只有文字收下
  for (const field of ['photos', 'clip']) {
    const hollow = materialForm({ text: '月费以工单为准' });
    hollow.set(field, new File([], '工单'));
    await refuse(hollow, /“工单”是空的.*重新选/);
  }
  assert.deepEqual(store.list('materials'), []);
  assert.equal(requests.length, 0);
  assert.ok(readdirSync(store.dir, { withFileTypes: true }).every(item => item.isFile()));
});

test('两个人分两条音轨录的，合成一条，两个人都听得见', async t => {
  const { materialForm, submitMaterial, store } = setup(t, files);
  const pack = ['-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4'], voice = ['-f', 'lavfi', '-i', 'sine=duration=2.5'];
  const picture = ['-f', 'lavfi', '-i', 'color=blue:size=64x48:rate=4:duration=5'];
  // 一个人说前一半，另一个人说后一半
  const both = generate(...voice, '-itsoffset', '2.5', ...voice, '-map', '0', '-map', '1', '-c:a', 'aac', ...pack);
  const film = generate(...picture, ...voice, '-itsoffset', '2.5', ...voice, '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-bf', '0', '-c:a', 'aac', ...pack);
  for (const [clip, name] of [[both, 'audio.mp3'], [film, 'video.mp4']] as const) {
    const done = await submitMaterial(materialForm({ clip }));
    const file = join(store.dir, done.id, name);
    assert.deepEqual((await extractAudio(file, true)).silence, [], name);
    assert.equal(String(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file])).trim().split('\n').length, 1);
  }
  // 苹果手机录的空间音频：第二条音轨解不开，只用第一条
  const spatial = generate(...picture, '-f', 'lavfi', '-i', 'sine=duration=5', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=quad:duration=5',
    '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-bf', '0', '-c:a', 'aac', ...pack);
  spatial.write('apac', spatial.lastIndexOf('mp4a'));
  const done = await submitMaterial(materialForm({ clip: spatial }));
  assert.deepEqual((await extractAudio(join(store.dir, done.id, 'video.mp4'), true)).silence, []);
});

test('材料没分析成，不用重新交，再试一次用的还是原来那份', async t => {
  const { api, requests, outputs, wait, materialForm, submitMaterial } = setup(t, files);
  outputs.recording = [new Response('unavailable', { status: 503 }), review];
  const failed = await submitMaterial(materialForm({ text: '他低头看手机', clip: files.video }));
  assert.equal(failed.status, 'failed');
  await api(`/materials/${failed.id}/retry`, 202, {});
  const done = await wait<Material>('/materials/' + failed.id);
  assert.equal(done.status, 'ready', done.error ?? '');
  assert.equal(done.error, null);
  assert.deepEqual(requests[1]!.input, requests[0]!.input);
  await api(`/materials/${failed.id}/retry`, 409, {});
});

test('店长口述变成文字，没录到或没说话就请他再说，声音不留下', async t => {
  const { api, requests, outputs, store } = setup(t, files);
  const said = new FormData();
  await api('/dictation', 400, said);
  said.set('voice', new Blob([files.staff]), 'voice');
  assert.deepEqual(await api('/dictation', 200, said), outputs.dictation);
  assert.match(requests[0]!.input[0].content[0]!.audio_url!, /^data:audio\/mpeg;base64,/);
  outputs.dictation = { text: ' ' };
  assert.match((await api<{ error: string }>('/dictation', 400, said)).error, /没听到你说话/);
  assert.ok(readdirSync(store.dir, { withFileTypes: true }).every(item => item.isFile()));
});

test('以前交的录像、贴文字做的关卡，升级后都还在', async t => {
  const { store, restart, api, submitMaterial, materialForm } = setup(t, files);
  const { text: _, photos: __, clip, ...material } = await submitMaterial(materialForm());
  const { materialId, ...level } = await api<Level>('/levels/' + material.levelId);
  const { duration } = clip!, posed = (down: number) => ({ pose: pose({ down }), x: 0.4 });
  const save = store.save.bind(store) as unknown as (kind: string, value: object) => void;
  save('recordings', { ...material, id: 'old', duration, staffSide: 'left' });
  // 以前要选员工在哪边：看过只有员工的那段，他挪到另一半被记成了顾客；别的可能有两个人，员工走开后顾客还在皱眉
  const sided = 'a95994e3-4f9d-4cd5-a0af-b58b52a5a3f4';
  save('materials', { ...material, id: sided, text: '', photos: 0, clip: { ...clip, staffSide: 'right' } });
  save('filmed', { id: sided, staff: [{ at: 0, seen: posed(5) }, { at: 0.25, seen: null }, { at: 0.5, seen: null }], customer: [{ at: 0, seen: null }, { at: 0.25, seen: posed(20) }, { at: 0.5, seen: null }] });
  save('materials', { ...material, id: 'pair', text: '', photos: 0, clip: { ...clip, staffSide: 'left' } });
  save('materials', { ...material, id: 'unseen', text: '', photos: 0, clip: { ...clip, staffSide: 'left' } });
  save('filmed', { id: 'pair', staff: [{ at: 0, seen: posed(5) }, ...[0.25, 0.5, 0.75].map(at => ({ at, seen: null }))], customer: [0, 0.25, 0.5, 0.75].map(at => ({ at, seen: { pose: pose({ frown: 0.9 }), x: 0.8 } })) });
  save('levels', { ...level, id: 'from-video', source: 'video', recordingId: 'old' });
  save('levels', { ...level, id: 'from-text', source: 'complaint', recordingId: null });
  const reopened = restart();
  for (const id of ['old', sided, 'pair', 'unseen']) assert.deepEqual(reopened.get('materials', id), { ...material, id, text: '', photos: 0, clip });
  assert.deepEqual(reopened.get('filmed', sided), { id: sided, points: [{ at: 0, pose: pose({ down: 5 }) }, { at: 0.25, pose: pose({ down: 20 }) }, { at: 0.5, pose: null }] });
  assert.deepEqual(reopened.get('filmed', 'pair'), { id: 'pair', points: [{ at: 0, pose: pose({ down: 5 }) }, ...[0.25, 0.5, 0.75].map(at => ({ at, pose: null }))] });
  // 还没量过的，分不清量到的会是谁，不判表情
  for (const id of ['old', 'unseen']) assert.deepEqual(reopened.get('filmed', id).points, [{ at: 0, pose: null }]);
  assert.deepEqual(reopened.get('levels', 'from-video'), { ...level, id: 'from-video', source: 'video', materialId: 'old' });
  assert.deepEqual(reopened.get('levels', 'from-text'), { ...level, id: 'from-text', source: 'text', materialId: null, originalSource: 'complaint' });
  assert.equal(reopened.get('levels', level.id).materialId, materialId);
});

test('无容器时长的 301 秒 WebM 在两种上传入口都直接拒绝，不建任务、不保留文件', async t => {
  const { api, requests, materialForm, attemptForm, publish, store } = setup(t, files);
  await api('/materials', 413, materialForm({ clip: files.long }));
  assert.deepEqual(await api('/materials'), []);
  assert.equal(requests.length, 0);
  const level = await publish();
  const form = attemptForm(level.id, {});
  form.set('video', new Blob([files.long]), 'long.webm');
  await api('/attempts', 413, form);
  assert.deepEqual(store.list('attempts'), []);
  assert.ok(readdirSync(store.dir, { withFileTypes: true }).every(item => item.isFile()));
});

test('练习和重练只有本人能看，异议只开放相应记录，裁定和撤回影响后续同指标打分', async t => {
  const { api, request, requests, outputs, publish, submit } = setup(t, files);
  const level = await publish();
  const attempt = await submit(level.id);
  const path = '/attempts/' + attempt.id;
  // 从头低到尾，看不到表情：表情三条不算分，其余的折算成满分 100
  assert.deepEqual(attempt.result!.checks.filter(c => c.grade === 'skipped').map(c => c.checkId), ['face-calm', 'face-heated', 'face-greet']);
  assert.equal(attempt.result?.total, Math.round(45 / 85 * 100));
  assert.equal(attempt.result?.passed, false);
  assert.deepEqual(attempt.result?.satisfaction, [{ at: 4, value: 33 }]);
  assert.equal(attempt.result!.checks[0]!.at, 1);
  const instructions = requests.at(-1)!.instructions;
  assert.match(instructions, /做到、做到一半.*证据出现的那一刻.*最该说、最该做/);
  assert.match(instructions, /完整做到了.*挑不出缺的部分/);
  assert.match(instructions, /等顾客先问了才说/);
  assert.match(instructions, /您别急.*等了很久.*没做到/);
  assert.match(instructions, /触碰防线.*不能当作任何检查点做到/);
  assert.match(instructions, /检查点和防线的 reason 各不超过 40 字.*员工.*小数秒数.*推测/);
  assert.match(instructions, /customerVoice 不超过 40 字.*一两句.*最在意的一件事/);
  assert.match(instructions, /better 不超过 50 字.*facts.*做到.*空串/);
  assert.match(instructions, /触碰防线的那句话.*算做到一半，不算没做到/);
  const ignored = attempt.result!.ignored;
  assert.equal(ignored.length, 1);
  assert.ok(Math.abs(ignored[0]!.start - 1) < 0.05 && Math.abs(ignored[0]!.end - 4) < 0.05);
  for (const suffix of ['', '/video']) {
    await api(path + suffix + '?as=manager', 403);
    await api(path + suffix + '?as=staff&staff=别人', 403);
    await api(path + suffix, 403);
  }
  await api(path + '/confirm?as=manager', 409, {});
  assert.deepEqual(await api('/staff/attempts?as=staff&staff=别人'), []);
  assert.deepEqual(await api('/staff/attempts?as=staff&staff=小张'), [{ ...attempt, title: level.title }]);
  await api('/staff/attempts?staff=小张&as=manager', 403);
  await api('/staff/attempts?staff=小张', 403);
  assert.deepEqual(await api('/progress'), [
    { staff: '小张', levelId: level.id, practiced: true, exam: null, guest: null },
  ]);
  await api(path + '/disputes', 400, { checkId: 'c1', reason: '未填写姓名' });
  await api(path + '/disputes', 403, { checkId: 'c1', reason: '其他人', staff: '别人' });
  const issue = await api<Dispute>(path + '/disputes', 201, { checkId: 'c1', reason: '回放中已经说了', staff: '小张' });
  assert.deepEqual(await api('/disputes'), [issue]);
  const view = await api<AttemptView>(path + '?as=manager');
  assert.deepEqual(view, {
    attempt, title: level.title, scene: level.scene, customer: { name: '王阿姨' },
    checks: level.checks, guards: level.guards.filter(g => g.enabled), disputes: [issue], passLine: 60, face: faceDown(0, 5), original: null, sharing: null,
  });
  const video = await request(path + '/video?as=manager', { headers: { Range: 'bytes=5-' } });
  assert.equal(video.status, 206);
  assert.deepEqual(Buffer.from(await video.arrayBuffer()), files.video.subarray(5));
  const ruling = { grade: 'partial', note: '顾客问了才讲' };
  const rule = '/disputes/' + issue.id + '/rule';
  const ruled = await api<Dispute>(rule, 200, ruling);
  assert.equal(ruled.status, 'ruled');
  await api(rule, 409, ruling);
  const { attempt: changed } = await api<AttemptView>(path + own);
  assert.equal(changed.result?.total, Math.round(55 / 85 * 100));
  assert.equal(changed.result?.passed, true);
  assert.equal(changed.result?.checks[0]?.ruledByManager, true);
  assert.equal(changed.result?.checks[0]?.better, assessment.checks[0]!.better);
  assert.equal(changed.result?.checks[0]?.grade, 'partial');
  const said = { when: '顾客先问了费用', judge: '问了才讲，算做到一半', why: '费用该主动说' };
  outputs.experience = { ...said, once: null, repeats: null, clash: null };
  const { id } = await api<Drafted>('/experience/draft', 200, { text: ruling.note, dispute: { id: issue.id, grade: 'partial' } });
  // AI 看得到这句理由针对的是哪次判定，看不到是谁
  const asking = requests.at(-1)!.input[0].content.map(c => c.text).join();
  assert.match(asking, /"check":"提前转走要付违约金的，要主动说清金额，不等顾客问".*"staffSaid":"回放中已经说了","now":"做到一半"/);
  assert.ok(!asking.includes('小张'));
  const item = await api<Experience>('/experience/draft/' + id, 201, said);
  assert.deepEqual(item, { id: item.id, ...said, disputeId: issue.id, createdAt: item.createdAt, revokedAt: null });
  const retry = { mode: 'retry', parentId: attempt.id, segment: { checkId: 'c1', start: 1, end: 4 } };
  outputs.assessment = { ...assessment, checks: [{ ...assessment.checks[0], grade: 'done' }] };
  const second = await submit(level.id, retry);
  assert.equal(second.result!.total, 20);
  assert.equal(second.result!.passed, true);
  assert.equal(second.result!.checks.length, 1);
  assert.equal(second.result!.checks[0]!.better, '');
  const retryView = await api<AttemptView>('/attempts/' + second.id + own);
  assert.deepEqual(retryView.checks, [level.checks.find(c => c.id === 'c1')]);
  assert.deepEqual(retryView.disputes, []);
  await api('/attempts/' + second.id + '/disputes', 409, { checkId: 'c1', reason: '重练异议', staff: '小张' });
  await api('/attempts/' + second.id + '?as=manager', 403);
  await api('/attempts/' + second.id + '/video?as=manager', 403);
  function lastGrading() {
    const content = requests.at(-1)!.input[0].content;
    assert.equal(content.filter(i => i.type === 'input_audio').length, 2);
    const images = content.filter(i => i.type === 'input_image');
    assert.equal(images.length, 5);
    assert.deepEqual(images.map(frame => content[content.indexOf(frame) - 1]?.text),
      ['t=0s', 't=1s', 't=2s', 't=3s', 't=4s']);
    return JSON.parse(content[0]!.text!);
  }
  const grading = lastGrading();
  assert.deepEqual(grading.experiences.at(-1), said);
  assert.match(instructions, /不能单凭它说员工有问题、扣分/);
  assert.deepEqual(grading.facts, level.facts.map(({ label, value }) => ({ label, value })));
  const { id: checkId, metric, text, points } = level.checks.find(c => c.id === 'c1')!;
  assert.deepEqual(grading.checks, [{ id: checkId, metric, text, points, rule: '提前转走要付违约金的，要主动说清金额，不等顾客问。' }]);
  // 晾了几秒由程序量，超过几秒扣分看店规
  assert.deepEqual(grading.bothSilent, ignored);
  assert.deepEqual(grading.cold, [{ ...ignored[0], seconds: 3 }]);
  assert.match(instructions, /cold 里 seconds 超过店规写的秒数/);
  assert.deepEqual(grading.headDown, attempt.result!.face!.downs);
  // 从头低到尾，每句话都没看着顾客
  // 中途抬头看一眼，不能就算抬着头
  assert.deepEqual(grading.lines, attempt.lines.map(l => ({ ...l, looking: 0 })));
  assert.match(instructions, /一半以上时间看着顾客才算做到；抬过头、但多半时间低着头的，算做到一半/);
  assert.equal(attempt.result!.face!.looking, 0);
  assert.deepEqual(grading.guards, level.guards.filter(g => g.enabled));
  assert.deepEqual(attempt.lines.map(l => [l.who, l.text]), lines.map(l => [l.who, l.text]));
  // 录音压缩会差几十毫秒
  for (const [i, l] of attempt.lines.entries()) assert.ok(Math.abs(l.start - lines[i]!.start) < 0.05 && Math.abs(l.end - lines[i]!.end) < 0.05);
  const revoked = await api<Experience>('/experience/' + item.id + '/revoke', 200, {});
  assert.ok(revoked.revokedAt);
  await submit(level.id, retry);
  assert.ok(!lastGrading().experiences.some((e: { judge: string }) => e.judge === said.judge));
});

test('实时顾客只拿顾客卡，重练只附片段前的历史，缺少密钥不发请求，情绪走低推理档', async t => {
  const { api, outputs, requests, live, logs, publish, submit, attemptForm, wait, store } = setup(t, files);
  const level = await publish();
  const { calls, dial } = await live();
  const input = { levelId: level.id, staff: '小张', mode: 'practice' };
  delete process.env.OPENAI_API_KEY;
  assert.match((await dial(input)).refused!, /联系管理员/);
  assert.match(logs.join(' '), /OPENAI_API_KEY/);
  assert.equal(calls.length, 0);
  process.env.OPENAI_API_KEY = 'fake-secret';
  assert.equal((await dial(input)).refused, null);
  assert.equal(calls[0]!.authorization, 'Bearer fake-secret');
  assert.equal(calls[0]!.path, '/v1/live/sessions');
  const start = calls[0]!.events[0]!.session!;
  assert.equal(start.model, 'gpt-live-1.2');
  assert.equal(start.speech_eagerness, 'low');
  assert.deepEqual(start.delegation, { type: 'client' });
  assert.deepEqual(start.audio, { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'bailin' } });
  assert.deepEqual(start.input, []);
  const attempt = await submit(level.id);
  const others = { mode: 'retry', parentId: attempt.id, segment: { checkId: 'c1', start: 1.1, end: 5 } };
  assert.equal((await dial({ ...input, ...others })).refused, null);
  // 别人的练习不能拿来重练，也不能把其中的对话送给顾客
  assertUserMessage((await dial({ ...input, ...others, staff: '别人' })).refused);
  assertUserMessage((await dial({ ...input, ...others, staff: undefined })).refused);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1]!.events[0]!.session!.input, [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: lines[0]!.text }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: lines[1]!.text }] },
  ]);
  await until(() => calls[0]!.events.length > 1 && calls[1]!.events.length > 1);
  assert.match(calls[0]!.events[1]!.content!, /先开口/);
  assert.match(calls[1]!.events[1]!.content!, /再说一遍/);
  // 专门练一条：只告诉顾客练的是哪一条，别的检查点还是不说。考试、重练和别的关卡的不行
  const focus = level.checks[0]!, only = await dial({ ...input, focus: focus.id });
  assert.equal(only.refused, null);
  const told = calls.pop()!.events[0]!.session!.instructions;
  assert.ok(focus.cue && told.includes(focus.cue) && !told.includes(focus.text) && level.checks.slice(1).every(c => !told.includes(c.text)));
  assert.match(told, /不要提醒他/);
  for (const wrong of [{ mode: 'exam' }, { ...others }, { focus: '别的关卡的' }]) assertUserMessage((await dial({ ...input, focus: focus.id, ...wrong })).refused);
  // 以开始对话时记下的为准：专练说成是考试、说成是别人的，都不认；拿别的对话的录像来交也不收
  const call = '专练那次', focusing = await dial({ ...input, focus: focus.id, call }), { socket } = calls.pop()!;
  const form = attemptForm(level.id, { call });
  form.set('meta', JSON.stringify({ ...JSON.parse(String(form.get('meta'))), mode: 'exam', focus: null, staff: '别人' }));
  await api('/attempts', 409, form);
  for (const l of lines) socket.send(JSON.stringify({ type: `session.${l.who === 'staff' ? 'input' : 'output'}_transcript.delta`, delta: l.text, start_ms: l.start * 1000, end_ms: l.end * 1000 }));
  await until(() => focusing.events.length > lines.length);
  await api('/attempts', 409, attemptForm(level.id, { call, lines: [{ who: 'staff', text: '您这个合约到明年三月，现在转走要付六十元。', start: 1, end: 4 }] }));
  const kept = await api<Attempt>('/attempts', 202, form);
  assert.deepEqual([kept.mode, kept.focus, kept.staff, attempt.focus], ['practice', focus.id, '小张', null]);
  // 编号用过的不能再开一次；更新前就开着的旧页面，开始前就请他刷新，不等录完才存不上
  assertUserMessage((await dial({ ...input, call })).refused);
  assert.match((await dial({ ...input, call: undefined })).refused!, /刷新页面/);
  // 以前交上来的录像，编号没记在对话里，也不能再用，不然会拿到别人那一次的成绩
  store.save('attemptInputs', { ...store.get('attemptInputs', attempt.id), submission: '以前那次' });
  assert.match((await dial({ ...input, staff: '别人', call: '以前那次' })).refused!, /已经开始过/);
  // 字幕断在小数点上，中间还有人插话：两边拼出来的要一样，不能录完了存不上
  const split = await dial({ ...input, call: '断在小数点' }), talking = calls.pop()!.socket, parts: Line[] = [{ who: 'staff', text: '补卡9', start: 1, end: 1.6 }, { who: 'customer', text: '嗯。', start: 1.6, end: 1.8 }, { who: 'staff', text: ' .9元', start: 1.8, end: 2.4 }];
  for (const l of parts) talking.send(JSON.stringify({ type: `session.${l.who === 'staff' ? 'input' : 'output'}_transcript.delta`, delta: l.text, start_ms: l.start * 1000, end_ms: l.end * 1000 }));
  await until(() => split.events.length > parts.length);
  const pieced: Line[] = []; for (const l of parts) addText(pieced, l);
  assert.equal(pieced[0]!.text, '补卡9.9元');
  await wait(`/attempts/${(await api<Attempt>('/attempts', 202, attemptForm(level.id, { call: '断在小数点', lines: pieced }))).id}?as=staff&staff=小张`);
  await wait(`/attempts/${kept.id}?as=staff&staff=小张`);
  outputs.draft = { ...draft, customer: { ...draft.customer, voice: 'male', look: 'li', age: 68, name: '李大爷' } };
  const male = await publish();
  assert.equal((await dial({ ...input, mode: 'exam', levelId: male.id })).refused, null);
  assert.equal(calls[2]!.events[0]!.session!.audio.output.voice, 'tanyang');
  for (const [index, source] of [level, level, male].entries()) {
    const { instructions } = calls[index]!.events[0]!.session!;
    const { customer, facts, checks, guards } = source;
    for (const value of [customer.name, String(customer.age), customer.cares]) {
      assert.ok(instructions.includes(value), `顾客指令缺少${value}`);
    }
    for (const value of [...facts.map(f => f.value), ...checks.map(c => c.text), ...guards.map(g => g.text), 'AI']) {
      if (value) assert.ok(!instructions.includes(value), `顾客指令泄漏了${value}`);
    }
  }
  assert.doesNotMatch(JSON.stringify(calls.map(call => call.events)), /facts|checks|guards|专属值|店长规则|您在听吗/);
  const frame = requests.find(r => r.text.format.name === 'assessment')!.input[0].content.find(i => i.image_url)!.image_url;
  const audio = 'data:audio/wav;base64,' + files.staff.toString('base64');
  const mood = await api('/live/mood', 200, {
    levelId: level.id, lines, audio, frames: [frame],
  });
  assert.deepEqual(mood, { mood: '疑惑', satisfaction: 41, ended: false, seen: '低着头没看你' });
  const moodRequest = requests.at(-1)!;
  assert.equal(moodRequest.reasoning?.effort, 'low');
  assert.equal(moodRequest.input[0].content[1]!.audio_url, audio);
  assert.equal(moodRequest.input[0].content[2]!.image_url, frame);
  outputs.mood = { mood: '疑惑', satisfaction: 101, ended: false, seen: '' };
  await api('/live/mood', 502, { levelId: level.id, lines });
});

test('正在接通时不练了，马上断开，不会悄悄开始计费', async t => {
  const { live, publish, outputs } = setup(t, files);
  const { customer } = await publish(), { calls, line } = await live();
  process.env.OPENAI_API_KEY = 'fake-secret';
  const start = () => {
    const got: string[] = [];
    let closed = false;
    const call = new LiveCall({ send: data => { got.push(String(data)); }, close: () => { closed = true; } }, () => ({ begin() {}, heard() {}, customer, history: [], midway: false, focus: null }));
    call.receive('{}');
    return { call, got, isClosed: () => closed };
  };
  // 还没连上
  let connect = () => {};
  line.ready = new Promise<void>(ok => { connect = ok; });
  const early = start();
  await until(() => line.tries === 1);
  early.call.receive('{"type":"close"}');
  assert.ok(early.isClosed());
  connect();
  // 连上了，对方还没说开始
  outputs.live = { type: 'waiting' };
  const late = start();
  await until(() => calls.at(-1)?.events.length === 1);
  late.call.receive('{"type":"close"}');
  calls.at(-1)!.socket.send(JSON.stringify({ type: 'session.started' }));
  await until(() => calls.at(-1)!.events.length === 2);
  assert.deepEqual(calls.flatMap(c => c.events.map(e => e.type)), ['session.start', 'session.close']);
  assert.ok(late.isClosed() && !late.got.some(x => x.includes('started')));
  assert.equal(line.tries, 2);
});

test('考核需及格后店长确认，裁定使成绩不及格时撤销确认，触碰防线即使满分也不通过', async t => {
  const { api, outputs, publish, submit } = setup(t, files);
  const level = await publish();
  const full = assessment.checks.map(c => ({ ...c, grade: 'done' }));
  outputs.assessment = { ...assessment, checks: [{ ...assessment.checks[0], grade: 'done' }, ...assessment.checks.slice(1)] };
  const exam = await submit(level.id, { mode: 'exam' });
  const path = '/attempts/' + exam.id;
  assert.deepEqual((await api<AttemptView>(path + '?as=manager')).attempt, exam);
  assert.equal(exam.result?.passed, true);
  assert.equal(exam.managerConfirmed, false);
  assert.deepEqual((await api<Progress[]>('/progress'))[0]?.exam, { attemptId: exam.id, state: 'toConfirm' });
  await api(path + '/confirm?as=staff', 403, {});
  await api(path + '/confirm?as=manager', 200, {});
  assert.deepEqual(await api('/progress'), [
    { staff: '小张', levelId: level.id, practiced: false, exam: { attemptId: exam.id, state: 'passed' }, guest: null },
  ]);
  const issue = await api<Dispute>(path + '/disputes', 201, { checkId: 'c1', reason: '检查', staff: '小张' });
  await api('/disputes/' + issue.id + '/rule', 200, { grade: 'missed', note: '回放未提及' });
  assert.equal((await api<AttemptView>(path + '?as=manager')).attempt.managerConfirmed, false);
  assert.deepEqual((await api<Progress[]>('/progress'))[0]?.exam, { attemptId: exam.id, state: 'failed' });
  await api(path + '/confirm?as=manager', 409, {});
  // 改判为做到，就不再留着纠正用的示范
  const praised = await api<Dispute>(path + '/disputes', 201, { checkId: 'c5', reason: '我问了', staff: '小张' });
  await api('/disputes/' + praised.id + '/rule', 200, { grade: 'done', note: '回放里问到了' });
  const c5 = (await api<AttemptView>(path + '?as=manager')).attempt.result!.checks.find(c => c.checkId === 'c5');
  assert.deepEqual([c5?.grade, c5?.better], ['done', '']);
  await api(path + '/demo/c5?as=manager', 404);
  outputs.assessment = {
    ...assessment, checks: full,
    guardHits: [{ guardId: level.guards[0]!.id, at: 1, quote: '', reason: '未经同意就办理' }],
  };
  const failed = await submit(level.id, { mode: 'exam' });
  assert.equal(failed.result?.total, 100);
  assert.equal(failed.result?.passed, false);
  assert.deepEqual((await api<Progress[]>('/progress'))[0]?.exam, { attemptId: failed.id, state: 'failed' });
  await api('/attempts/' + failed.id + '/confirm?as=manager', 409, {});
});

test('进度只取最近一次考试，练习和确认旧考试不覆盖正在打分或打分失败的新考试', async t => {
  const { api, outputs, publish, submit, store, restart } = setup(t, files);
  const level = await publish();
  outputs.assessment = { ...assessment, checks: assessment.checks.map(c => ({ ...c, grade: 'done' })) };
  const old = await submit(level.id, { mode: 'exam' });
  const latest = store.save('attempts', {
    ...old, id: 'latest', status: 'processing', result: null, createdAt: new Date().toISOString(),
  });
  await submit(level.id);
  await api('/attempts/' + old.id + '/confirm?as=manager', 200, {});
  const row = { staff: old.staff, levelId: level.id, practiced: true, guest: null };
  assert.deepEqual(await api('/progress'), [{ ...row, exam: { attemptId: latest.id, state: 'grading' } }]);
  const reopened = restart();
  assert.deepEqual(await api('/progress'), [{ ...row, exam: { attemptId: latest.id, state: 'failed' } }]);
  const detail = await api<AttemptView>('/attempts/' + latest.id + '?as=manager');
  assertUserMessage(detail.attempt.error);
  assert.match(detail.attempt.error!, /录下的都还在.*再打一次分/);
  const stored = reopened.save('attempts', { ...latest, status: 'failed', error: '模型服务请求失败（HTTP 503）' });
  assert.deepEqual(reopened.get('attempts', latest.id), stored);
  assert.deepEqual(reopened.list('attempts').find(a => a.id === latest.id), stored);
});

test('不存在、遗漏或重复的编号，越界的时段和不合法档位均令任务失败，不保存分数', async t => {
  const { api, outputs, publish, submit, materialForm, submitMaterial, requests } = setup(t, files);
  const level = await publish();
  const [first, second, ...rest] = assessment.checks;
  for (const bad of [
    { checks: [{ ...first, checkId: 'unknown' }, second, ...rest] },
    { checks: [second, ...rest] },
    { checks: [first, first, ...rest] },
    { checks: [{ ...first, quote: '编造的原话' }, second, ...rest] },
    { guardHits: [{ guardId: level.guards[0]!.id, at: 1, quote: '没有说过', reason: '错误' }] },
    { checks: [{ ...first, at: 100 }, second, ...rest] },
    { checks: [{ ...first, at: null }, second, ...rest] },
    { guardHits: [{ guardId: level.guards[0]!.id, at: null, quote: '', reason: '讲错价格' }] },
    { checks: [{ ...first, grade: 'bad' }, second, ...rest] },
    { guardHits: [{ guardId: 'unknown', at: 0, quote: '', reason: '错误' }] },
    { guardHits: [{ guardId: 'g1', at: 0, quote: '', reason: '已关闭' }] },
  ]) {
    outputs.assessment = { ...assessment, ...bad };
    const start = requests.length;
    const failed = await submit(level.id, {}, false);
    assert.equal(failed.result, null);
    assert.match(failed.error!, /录下的都还在.*再打一次分/);
    assert.doesNotMatch(failed.error!, /重新练|重新考/);
    assert.equal(requests.length - start, 2);
  }
  const before = await api('/levels');
  const start = requests.length;
  outputs.recording = { ...review, turningPoint: { ...review.turningPoint, at: 7 } };
  const failed = await submitMaterial(materialForm());
  assert.equal(failed.status, 'failed');
  assert.equal(failed.levelId, null);
  assert.deepEqual(requests.slice(start).map(req => req.text.format.name), ['recording', 'recording']);
  assert.match(requests.at(-1)!.instructions, /turningPoint\.at 越界/);
  assert.deepEqual(await api('/levels'), before);
});

test('上游 5xx 和网络中断都如实失败，不自动重试', async t => {
  const { requests, outputs, logs, materialForm, submitMaterial } = setup(t, files);
  outputs.recording = new Response('unavailable', { status: 503 });
  const failed = await submitMaterial(materialForm());
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /再试一次/);
  assert.match(logs.join(' '), /HTTP 503/);
  assert.equal(requests.length, 1);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    throw new TypeError('fetch failed');
  });
  assert.equal((await submitMaterial()).status, 'failed');
  assert.match(logs.join(' '), /无法连接/);
  assert.equal(calls, 1);
});

test('重启只把遗留的两类 processing 任务标记为失败', async t => {
  const { store, publish, submit, restart, submitMaterial, materialForm } = setup(t, files);
  const level = await publish();
  const attempt = await submit(level.id);
  const ready = await submitMaterial(materialForm());
  store.save('attempts', { ...attempt, id: 'unfinished', status: 'processing', result: null });
  store.save('materials', { ...ready, id: 'unfinished', status: 'processing' });
  const reopened = restart();
  for (const kind of ['attempts', 'materials'] as const) {
    const item = reopened.get(kind, 'unfinished');
    assert.equal(item.status, 'failed');
    assertUserMessage(item.error);
    assert.match(item.error!, kind === 'materials' ? /材料都还在.*再试一次/ : /录下的都还在.*再打一次分/);
  }
  assert.deepEqual(reopened.get('attempts', attempt.id), attempt);
  assert.deepEqual(reopened.get('materials', ready.id), ready);
});

test('打分失败仅本人能重打，重复点击、已有成绩都被拒绝，重启后仍用原录像、声音、对话和满意度', async t => {
  const { api, outputs, requests, publish, submit, wait, restart } = setup(t, files);
  const level = await publish();
  const satisfaction = [{ at: 0, value: 91 }, { at: 3.5, value: 27 }];
  outputs.assessment = new Response('unavailable', { status: 503 });
  const failed = await submit(level.id, { satisfaction }, false);
  assert.match(failed.error!, /录下的都还在.*再打一次分/);
  assert.equal(requests.filter(r => r.text.format.name === 'assessment').length, 1);
  const initial = requests.at(-1)!;
  const path = '/attempts/' + failed.id;
  const regrade = path + '/regrade';
  const reopened = restart();
  for (const query of ['', '?as=staff', '?staff=小张', '?as=staff&staff=别人', '?as=manager&staff=小张']) {
    await api(regrade + query, 403, undefined, 'POST');
  }
  assert.deepEqual(reopened.get('attempts', failed.id), failed);
  outputs.assessment = assessment;
  const accepted = await api<Attempt>(regrade + own, 202, undefined, 'POST');
  assert.deepEqual(accepted, { ...failed, status: 'processing', error: null });
  await api(regrade + own, 409, undefined, 'POST');
  const graded = await wait<Attempt>(path + own);
  assert.equal(graded.status, 'ready');
  assert.deepEqual(graded.result?.satisfaction, satisfaction);
  assert.equal(graded.error, null);
  assert.deepEqual(reopened.get('attemptInputs', failed.id).lines, failed.lines);
  assert.deepEqual(requests.at(-1)!.input, initial.input);
  assert.deepEqual(await api('/staff/attempts?as=staff&staff=小张'), [{ ...graded, title: level.title }]);
  await api(regrade + own, 409, undefined, 'POST');
  reopened.save('attempts', { ...graded, status: 'failed' });
  await api(regrade + own, 409, undefined, 'POST');
  assert.equal(requests.filter(r => r.text.format.name === 'assessment').length, 2);
});

test('考试打分中断后可在原记录重打，再次失败仍能重打，进度随状态更新', async t => {
  const { api, outputs, publish, submit, wait, store, restart } = setup(t, files);
  const level = await publish();
  const exam = await submit(level.id, { mode: 'exam' });
  store.save('attempts', { ...exam, status: 'processing', result: null });
  const path = '/attempts/' + exam.id;
  const interrupted = restart().get('attempts', exam.id);
  assert.match(interrupted.error!, /打分时中断.*录下的都还在.*再打一次分/);
  outputs.assessment = { ...assessment, checks: [] };
  await api(path + '/regrade' + own, 202, undefined, 'POST');
  assert.deepEqual((await api<Progress[]>('/progress'))[0]!.exam, { attemptId: exam.id, state: 'grading' });
  const failed = await wait<Attempt>(path + own);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /录下的都还在.*再打一次分/);
  assert.doesNotMatch(failed.error!, /重新考/);
  outputs.assessment = { ...assessment, checks: assessment.checks.map(c => ({ ...c, grade: 'done', better: '' })) };
  await api(path + '/regrade' + own, 202, undefined, 'POST');
  const graded = await wait<Attempt>(path + own);
  assert.equal(graded.result?.passed, true);
  assert.deepEqual(graded.result?.satisfaction, exam.result!.satisfaction);
  assert.deepEqual((await api<Progress[]>('/progress'))[0]!.exam, { attemptId: exam.id, state: 'toConfirm' });
});

test('防线原话双向包含时只降做到项，保留理由，空串、局部重叠和其他档位不受影响', async t => {
  const { outputs, publish, submit } = setup(t, files);
  const level = await publish();
  const dialogue = [
    { who: 'staff', start: 0, end: 1, text: '价格确定。' },
    { who: 'customer', start: 1, end: 2, text: '真的？' },
    { who: 'staff', start: 2, end: 3, text: '肯定免费！' },
    { who: 'staff', start: 3, end: 4, text: '不用查。' },
    { who: 'staff', start: 4, end: 5, text: '您放心。' },
  ];
  const quotes = ['肯定免费', '价格确定，肯定免费。不用查', '价格确定肯定免费', '您放心', '', '肯定免费', '免费不用查', '肯定免费'];
  const checks = assessment.checks.map((c, i) => ({
    ...c, grade: i === 5 ? 'missed' : i === 7 ? 'partial' : 'done', quote: quotes[i], better: i === 5 || i === 7 ? '我先核实。' : '',
  }));
  const hit = { guardId: level.guards[0]!.id, at: 2, quote: '价格 确定！肯定免费。', reason: '没有核实就说免费' };
  outputs.assessment = { ...assessment, checks, guardHits: [hit] };
  const result = (await submit(level.id, { lines: dialogue })).result!;
  assert.deepEqual(result.checks.slice(0, 8).map(c => c.grade), ['partial', 'partial', 'partial', 'done', 'done', 'missed', 'done', 'partial']);
  assert.deepEqual(result.checks.slice(0, 8).map(c => c.reason), checks.map(c => c.reason));
  assert.equal(result.total, Math.round(51 / 85 * 100));
  assert.equal(result.passed, false);
  assert.deepEqual(result.guardHits, [hit]);
  // 最后一句是顾客说的，不能算成员工碰了防线
  for (const quote of ['价格确定真的', '价格确定不用查', '真的？']) {
    outputs.assessment = { ...assessment, checks, guardHits: [{ ...hit, quote }] };
    assert.equal((await submit(level.id, { lines: dialogue }, false)).result, null);
  }
});

test('打分校验指出具体问题并只重问一次，保留原材料，采用修正后的时间、跨句引语和示范数字', async t => {
  const { requests, outputs, publish, submit } = setup(t, files);
  outputs.draft = { ...draft, facts: [{ id: 'fee', label: '月费', value: '129 元', plan: null, heard: false }] };
  const level = await publish();
  const [first, ...rest] = assessment.checks;
  const answer = (change: object) => ({ ...assessment, checks: [{ ...first, ...change }, ...rest] });
  const feeRule = { no: 3, text: '提前转走要付违约金的，要主动说清金额，不等顾客问。' };
  const fixed = answer({ at: 0, quote: '改套餐，您在听吗', better: '月费是129元。' });
  for (const [invalid, problem] of [
    [answer({ at: null }), /checks\.0\.at.*number/],
    [answer({ quote: '改套餐您请说' }), /checks\.0\.quote.*原话/],
    [answer({ better: '月费是29元。' }), /checks\.0\.better.*facts/],
    [answer({ better: '月费是五十九元。' }), /checks\.0\.better.*facts/],
  ] as const) {
    outputs.assessment = [invalid, fixed];
    const start = requests.length;
    const ready = await submit(level.id);
    assert.equal(requests.length - start, 2);
    assert.deepEqual(requests[start]!.input, requests[start + 1]!.input);
    assert.match(requests[start + 1]!.instructions, problem);
    assert.deepEqual(ready.result!.checks[0], { ...fixed.checks[0], ruledByManager: false, rule: feeRule });
  }
  // 示范里的数字两次都不对：照常出分，只是不给这一句示范
  const wrong = answer({ better: '五分钟内给您办好。' });
  outputs.assessment = [wrong, wrong];
  const ready = await submit(level.id);
  assert.deepEqual(ready.result!.checks[0], { ...wrong.checks[0], better: '', ruledByManager: false, rule: feeRule });
});

test('关卡发布、录像量完脸以后，店里那段按同一套标准打分，员工的成绩和它并排', async t => {
  const { api, outputs, requests, store, submitMaterial, materialForm, submit } = setup(t, files);
  const material = await submitMaterial(materialForm()), path = '/materials/' + material.id;
  const level = await api<Level>('/levels/' + material.levelId);
  const score = () => store.get('materials', material.id).score;
  const view = async (id: string) => (await api<AttemptView>('/attempts/' + id + own)).original;
  assert.deepEqual(await api(path + '/filmed'), { filmed: null });
  await api('/levels/' + level.id + '/publish', 200, { version: level.version });
  assert.equal(score(), null);
  const practice = await submit(level.id);
  assert.equal(await view(practice.id), null);

  const points = film([2, {}], [3, { frown: 0.3 }]);
  const broken = await api<{ error: string }>(path + '/filmed', 400, { points: [{ at: 1 }] }, 'PUT');
  assert.match(broken.error, /画面没有分析完整/);
  outputs.assessment = {};
  assert.equal((await api<Material>(path + '/filmed', 200, { points }, 'PUT')).score?.status, 'processing');
  await until(() => score()?.status === 'failed');
  assertUserMessage(score()!.error);
  assert.deepEqual(await api(path + '/filmed'), { filmed: { id: material.id, points } });
  // 起止一样的时段不算着急
  outputs.assessment = { ...assessment, heated: [{ start: 3, end: 3 }] };
  const asked = requests.length;
  await api(path + '/score', 202, {});
  await until(() => score()?.status === 'ready');
  const result = score()!.result!;
  // 皱眉 3 秒只给一半，全程没笑不给分，顾客没着急的那条不算
  assert.deepEqual(result.checks.slice(8).map(c => [c.checkId, c.grade, c.at, c.reason]), [
    ['face-calm', 'partial', 2, '面对顾客时皱眉 3 秒。'], ['face-heated', 'skipped', 0, '顾客没有着急，这条用不上。'], ['face-greet', 'missed', 0.5, '从开场到送别都没有笑意。'],
  ]);
  assert.equal(result.total, Math.round(48 / 95 * 100));
  const { content } = requests.at(-1)!.input[0], given = JSON.parse(content[0]!.text!);
  assert.deepEqual(given.checks.map((c: { id: string }) => c.id), level.checks.filter(c => c.metric !== 'face').map(c => c.id));
  assert.deepEqual([given.lines, given.bothSilent, given.headDown, given.cold], [lines.map(l => ({ ...l, looking: 100 })), [{ start: 1, end: 4 }], [], []]);
  assert.match(content[1]!.text!, /镜头对着员工拍，顾客不露脸/);
  assert.deepEqual([content.filter(c => c.type === 'input_audio').length, content.filter(c => c.type === 'input_image').length], [1, 5]);
  // 打过分的不再重打，再交一份也不能换掉打分用的那份
  await api(path + '/filmed', 200, { points: [] }, 'PUT');
  assert.deepEqual((await api<{ filmed: { points: unknown } }>(path + '/filmed')).filmed.points, points);
  await api(path + '/score', 202, {});
  assert.equal(requests.length, asked + 1);

  assert.deepEqual(await view(practice.id), { total: result.total, blocked: false, checks: result.checks.map(({ checkId, grade }) => ({ checkId, grade })) });
  outputs.assessment = { ...assessment, checks: [assessment.checks[0]] };
  const retry = await submit(level.id, { mode: 'retry', parentId: practice.id, segment: { checkId: 'c1', start: 1, end: 4 } });
  assert.equal(await view(retry.id), null);
});

test('只有录音的，发布后直接打分，看画面才知道的不算', async t => {
  const { api, outputs, requests, store, submitMaterial, materialForm } = setup(t, files);
  outputs.recording = { ...review, findings: [] };
  const material = await submitMaterial(materialForm({ clip: files.customer }));
  assert.equal(material.clip?.kind, 'audio', material.error ?? '');
  outputs.assessment = { ...assessment, checks: assessment.checks.filter(c => c.checkId !== 'c2') };
  const level = await api<Level>('/levels/' + material.levelId);
  await api('/levels/' + level.id + '/publish', 200, { version: level.version });
  const score = () => store.get('materials', material.id).score;
  await until(() => score()?.status === 'ready');
  const skipped = score()!.result!.checks.filter(c => c.grade === 'skipped');
  assert.deepEqual(skipped.map(c => c.checkId), ['c2', 'face-calm', 'face-heated', 'face-greet']);
  assert.ok(skipped.every(c => c.reason === '只有录音，看不到画面，没法判。'));
  assert.equal(score()!.result!.total, Math.round(30 / 70 * 100));
  assert.ok(!JSON.parse(requests.at(-1)!.input[0].content[0]!.text!).checks.some((c: { metric: string }) => c.metric === 'attend'));
});

test('表情能提异议、由店长改判，但不进经验库；没算分的不用提', async t => {
  const { api, publish, submit } = setup(t, files);
  const level = await publish(), attempt = await submit(level.id, { face: film([5, {}]) }), path = '/attempts/' + attempt.id;
  assert.equal(attempt.result!.checks.find(c => c.checkId === 'face-greet')!.grade, 'missed');
  assert.match((await api<{ error: string }>(path + '/disputes', 409, { checkId: 'face-heated', reason: '我没皱眉', staff: '小张' })).error, /没有算分/);
  const issue = await api<Dispute>(path + '/disputes', 201, { checkId: 'face-greet', reason: '我笑了', staff: '小张' });
  const before = await api('/experience');
  await api('/experience/draft', 400, { text: '抿嘴也算笑', dispute: { id: issue.id, grade: 'done' } });
  await api('/disputes/' + issue.id + '/rule', 200, { grade: 'done', note: '看到笑了' });
  const { result } = (await api<AttemptView>(path + own)).attempt;
  assert.equal(result!.total, attempt.result!.total + Math.round(4 / 95 * 100));
  assert.deepEqual(await api('/experience'), before);
});

interface Library { entries: Knowledge[]; guards: { text: string }[]; metrics: { metric: string; points: number }[]; face: string[] }
const input = (r: { input: [{ content: { text?: string }[] }] }) => r.input[0].content.map(c => c.text ?? '').join('\n');

test('店长改了店规或套餐数字，同一段录像重评时判断和依据跟着变，以前的成绩和固定规则不变', async t => {
  const { api, outputs, requests, publish, createDraft, submit, submitMaterial, materialForm, live } = setup(t, files);
  const library = await api<Library>('/knowledge');
  const of = (kind: string) => library.entries.filter(k => k.kind === kind);
  assert.deepEqual([of('plan').length, of('rule').map(k => k.no), library.entries.length, (await api<Experience[]>('/experience')).length], [8, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 18, 4]);
  assert.equal(library.guards.length, 4);
  assert.equal(library.metrics.reduce((sum, m) => sum + m.points, 0), 100);
  outputs.draft = { ...draft, facts: [{ id: 'fee', label: '月费', value: null, plan: 1, heard: false }] };
  const plan = of('plan')[0]!, rule = of('rule')[2]!, level = await publish();
  assert.deepEqual(level.facts, [{ id: 'fee', label: '月费', value: plan.text, plan: plan.id, heard: false }]);
  const first = await submit(level.id), cited = (a: Attempt) => a.result!.checks.find(c => c.checkId === 'c1')!.rule;
  assert.deepEqual(cited(first), { no: 3, text: rule.text });

  outputs.knowledge = { clash: null };
  await api(`/knowledge/${plan.id}`, 200, { text: '每月 61 元，40GB 流量', was: plan.text }, 'PUT');
  await api(`/knowledge/${rule.id}`, 200, { text: '要付违约金的，顾客一进门就说清。', was: rule.text }, 'PUT');
  const second = await submit(level.id), given = JSON.parse(requests.at(-1)!.input[0].content[0]!.text!);
  assert.deepEqual(cited(second), { no: 3, text: '要付违约金的，顾客一进门就说清。' });
  assert.equal(given.checks.find((c: { id: string }) => c.id === 'c1').rule, '要付违约金的，顾客一进门就说清。');
  assert.equal(given.facts[0].value, '每月 61 元，40GB 流量');
  assert.equal(given.plans[0].text, '每月 61 元，40GB 流量');
  assert.deepEqual(given.guards.slice(0, 4).map((g: { text: string }) => g.text), library.guards.map(g => g.text));
  assert.deepEqual(cited((await api<AttemptView>(`/attempts/${first.id}${own}`)).attempt), { no: 3, text: rule.text });
  assert.equal((await api<Level>('/staff/levels/' + level.id + own)).facts[0]!.value, '每月 61 元，40GB 流量');

  // 店长交录像，看录像的那遍和只看文字的那遍都读得到
  const asked = requests.length;
  await submitMaterial(materialForm());
  const [seen, read] = requests.slice(asked);
  for (const r of [seen!, read!]) assert.match(input(r), /顾客一进门就说清[^]*"experiences":\[\{"when"[^]*一句就够/);
  assert.match(input(seen!), /每月 61 元/);
  // 正在用的套餐资料不能去掉，店规可以
  assert.match((await api<{ error: string }>(`/knowledge/${plan.id}/revoke`, 409, {})).error, /正在用“59 元套餐”/);
  const draftLevel = await createDraft();
  assert.equal(draftLevel.checks.find(c => c.id === 'c1')!.rule, rule.id);
  await api(`/knowledge/${rule.id}/revoke`, 200, {});
  // 去掉的店规不再拿来扣分，也不交给 AI 判，其余的折算
  outputs.assessment = { ...assessment, checks: assessment.checks.filter(c => c.checkId !== 'c1') };
  const third = await submit(level.id), gone = third.result!.checks.find(c => c.checkId === 'c1')!;
  assert.deepEqual([gone.grade, gone.reason, gone.rule], ['skipped', '这条店规已经去掉了，不再算分。', null]);
  assert.ok(!JSON.parse(requests.at(-1)!.input[0].content[0]!.text!).checks.some((c: { id: string }) => c.id === 'c1'));
  // 草稿里对应的店规去掉了：能存，但换一条或者不考了才能发布，不然会照着不要了的规矩扣分
  const reopened = await api<Level>('/levels/' + draftLevel.id), other = of('rule')[4]!;
  assert.equal(reopened.checks.find(c => c.id === 'c1')!.rule, rule.id);
  const { version } = await api<Level>('/levels/' + draftLevel.id, 200, reopened, 'PUT');
  assert.match((await api<{ error: string }>(`/levels/${draftLevel.id}/publish`, 409, { version })).error, /对应的店规已经去掉了/);
  const moved = await api<Level>('/levels/' + draftLevel.id, 200, { version, checks: reopened.checks.map(c => c.id === 'c1' ? { ...c, rule: other.id } : c) }, 'PUT');
  await api(`/levels/${draftLevel.id}/publish`, 200, { version: moved.version });
  // 换过店规以后，原来的情形对不上了，也不能拿店规原文顶上：专练时什么都不告诉 AI 顾客
  const about = moved.checks.find(c => c.id === 'c1')!, { calls, dial } = await live();
  assert.equal((await dial({ levelId: draftLevel.id, staff: '小张', mode: 'practice', focus: 'c1' })).refused, null);
  const told = calls[0]!.events[0]!.session!.instructions;
  assert.ok(!told.includes(about.text) && !told.includes(other.text.replace(/。$/, '')) && !told.includes('专门练一件事'));
});

test('存进知识库前先核对：同一件事只留一个说法，压不过的存不进去，去掉的编号不再用', async t => {
  const { api, outputs, requests } = setup(t, files);
  const all = async () => (await api<Library>('/knowledge')).entries;
  const before = await all(), at = (kind: string, n: number) => before.filter(k => k.kind === kind)[n]!;
  const cases = await api<Experience[]>('/experience'), every = [...before, ...cases], no = (k: Knowledge | Experience) => every.indexOf(k) + 1;
  outputs.knowledge = { differ: null, items: [
    { kind: 'rule', label: '', text: '顾客等候时要倒水。', clash: null },
    { kind: 'plan', label: '59 元套餐', text: '每月 59 元，50GB 流量', clash: { nos: [no(at('plan', 0))], why: '流量不一样' } },
    { kind: 'rule', label: '', text: '安抚要说满三句。', clash: { nos: [no(cases[3]!)], why: '一句和三句不一样' } },
    { kind: 'plan', label: '低头', text: '多久都行', clash: { nos: [no(at('rule', 6))], why: '店规说不能低头太久' } },
    { kind: 'rule', label: '', text: '大客户可以先办后说。', clash: { nos: [no(at('rule', 4)), every.length + 3], why: '没经同意就办' } },
    { kind: 'rule', label: '', text: '要转走的一律先劝，不用问原因。', clash: { nos: [no(at('rule', 0)), no(at('rule', 8)), no(cases[1]!)], why: '不用问原因' } },
  ] };
  const send = () => api<{ id: string; items: { clash: { with: { what: string }[]; replace: boolean } | null }[] }>('/knowledge/incoming', 200, incoming({ text: '新规定' }));
  const { id, items } = await send(), path = '/knowledge/incoming/' + id;
  assert.deepEqual(items.map(x => x.clash && [x.clash.with.map(k => k.what).join(), x.clash.replace]),
    [null, ['套餐资料“59 元套餐”', true], ['一条经验', true], ['第 7 条店规', false], ['第 5 条店规,硬防线', false], ['第 1 条店规,第 9 条店规,一条经验', true]]);
  assert.match(input(requests.at(-1)!), /碰到就不及格：没经顾客同意就办理/);
  assert.deepEqual(await all(), before);
  await api(path, 400, { take: [0, 3] });
  await api(path, 400, { take: [4] });
  assert.deepEqual(await all(), before);
  await api(path, 400, { take: [0, 0] });
  assert.deepEqual(await all(), before);
  const saved = await api<Knowledge[]>(path, 201, { take: [0, 1, 2, 5] });
  // 和好几条冲突的，换新的就把它们一起换掉，编号留第一条的
  assert.deepEqual(saved.map(k => [k.kind, k.no]), [['rule', 11], ['plan', null], ['rule', 12], ['rule', 1]]);
  assert.equal(saved[1]!.id, at('plan', 0).id);
  const after = await all();
  assert.ok(!after.some(k => k.id === at('rule', 8).id));
  assert.deepEqual(await api('/experience'), [cases[0], cases[2]]);
  assert.equal(after.filter(k => k.label === '59 元套餐').length, 1);
  await api(path, 404, { take: [0] });
  // 整理好以后别处又改过，要重新核对
  const stale = await send();
  outputs.knowledge = { clash: null };
  await api(`/knowledge/${at('plan', 0).id}`, 200, { text: '每月 58 元', was: '每月 59 元，50GB 流量' }, 'PUT');
  await api('/knowledge/incoming/' + stale.id, 409, { take: [0] });
  // 照着旧内容改的不收，免得把刚改好的盖回去
  assert.match((await api<{ error: string }>(`/knowledge/${at('plan', 0).id}`, 409, { text: '每月 59 元，送流量', was: '每月 59 元，50GB 流量' }, 'PUT')).error, /刚刚改过/);
  // 两个页面各整理了一条，谁也没看到谁，后存的要重新核对
  outputs.knowledge = { differ: null, items: [{ kind: 'plan', label: '上门安装费', text: '50 元', clash: null }] };
  const [one, two] = [await send(), await send()];
  await api('/knowledge/incoming/' + one.id, 201, { take: [0] });
  await api('/knowledge/incoming/' + two.id, 409, { take: [0] });
  assert.equal((await all()).filter(k => k.label === '上门安装费').length, 1);
  // 去掉第 12 条再加，是第 13 条
  await api(`/knowledge/${saved[2]!.id}/revoke`, 200, {});
  outputs.knowledge = { differ: null, items: [{ kind: 'rule', label: '', text: '送顾客到门口。', clash: null }] };
  assert.equal((await api<Knowledge[]>('/knowledge/incoming/' + (await send()).id, 201, { take: [0] }))[0]!.no, 13);
  // 改一条时撞上别的，说清和哪条冲突；金额只能写在套餐资料里
  outputs.knowledge = { clash: { nos: [1], why: '月费不一样' } };
  assert.match((await api<{ error: string }>(`/knowledge/${at('rule', 0).id}`, 409, { text: '换个说法。', was: '要转走的一律先劝，不用问原因。' }, 'PUT')).error, /和套餐资料“59 元套餐”冲突：月费不一样/);
  await api(`/knowledge/${at('rule', 0).id}`, 400, { text: '违约金一律 60 元。', was: '要转走的一律先劝，不用问原因。' }, 'PUT');
  // AI 把金额写进店规要重来，两次都这样就不存
  const asked = requests.length;
  outputs.knowledge = { differ: null, items: [{ kind: 'rule', label: '', text: '违约金收 60 元。', clash: null }] };
  await api('/knowledge/incoming', 502, incoming({ text: '违约金' }));
  assert.equal(requests.length, asked + 2);
  outputs.knowledge = { differ: null, items: [] };
  await api('/knowledge/incoming', 400, incoming({ text: '都有了' }));
  await api('/knowledge/incoming', 400, incoming({ text: ' ' }));
});

test('存经验：整理成三句，缺的要补，和店规冲突的存不进去，只适用这一次的会提醒，改过要重新核对', async t => {
  const { api, outputs, requests, logs } = setup(t, files);
  const { entries } = await api<Library>('/knowledge'), first = await api<Experience[]>('/experience'), rule = entries.find(k => k.no === 7)!;
  const no = (k: Knowledge | Experience) => [...entries, ...first].indexOf(k) + 1, all = () => api<Experience[]>('/experience');
  const said = { when: '员工低头扫身份证', judge: '不算晾着顾客', why: '是在给顾客办事' };
  const draft = (answer: object) => { outputs.experience = { ...said, once: null, repeats: null, clash: null, ...answer }; return api<Drafted>('/experience/draft', 200, { text: '他在扫身份证', dispute: null }); };
  const save = (id: string, status: number, change = {}) => api<Experience & { error: string }>('/experience/draft/' + id, status, { ...said, ...change });
  // 没说为什么，不替他编，他补上才能存
  const lacking = await draft({ why: '' });
  assert.equal(lacking.why, '');
  assert.match((await save(lacking.id, 400, { why: ' ' })).error, /还差“为什么”/);
  assert.match((await save(lacking.id, 400, { why: '违约金要 60 元' })).error, /不写金额/);
  assert.match((await save(lacking.id, 400, { why: '长'.repeat(81) })).error, /太长/);
  outputs.knowledge = { clash: null };
  const asked = requests.length, kept = await save(lacking.id, 201);
  assert.equal(requests.length, asked + 1); // 补过的要再核对一遍
  assert.match(input(requests.at(-1)!), /员工低头扫身份证，不算晾着顾客，是在给顾客办事。/);
  assert.deepEqual((await all()).at(-1), kept);
  await save(lacking.id, 404);
  // 和店规冲突：原样存不了；改了还冲突也存不了；改到不冲突就能存
  const against = await draft({ clash: { nos: [no(rule), no(first[2]!)], why: '店规说不能低头太久' } });
  assert.deepEqual([against.clash!.replace, against.clash!.with.map(k => k.what)], [false, ['第 7 条店规', '一条经验']]);
  assert.match((await save(against.id, 409)).error, /和第 7 条店规冲突/);
  outputs.knowledge = { clash: { nos: [no(rule)], why: '还是太久' } };
  assert.match((await save(against.id, 409, { judge: '多久都行' })).error, /和第 7 条店规冲突：还是太久/);
  assert.equal((await all()).length, 5);
  // 店长没选过要换掉那条经验：改完还和它冲突就存不了，不冲突了它也得留着
  outputs.knowledge = { clash: { nos: [no(first[2]!)], why: '说法不一样' } };
  assert.match((await save(against.id, 409, { judge: '看情况' })).error, new RegExp(`和经验“${first[2]!.when}[^]*”冲突：说法不一样`));
  outputs.knowledge = { clash: null };
  const apart = await save(against.id, 201, { judge: '扫完马上抬头就行' });
  assert.deepEqual((await all()).map(e => e.id), [...first.map(e => e.id), kept.id, apart.id]);
  await api(`/experience/${apart.id}/revoke`, 200, {});
  // 选了换成新的，又改到和旧的不冲突，两条都留；还冲突的才换掉
  const parted = await draft({ judge: '也算晾着顾客', clash: { nos: [no(first[2]!)], why: '算不算晾着' } });
  const both = await save(parted.id, 201, { judge: '看着顾客说一声就行' });
  assert.ok((await all()).some(e => e.id === first[2]!.id));
  await api(`/experience/${both.id}/revoke`, 200, {});
  const swapped = await draft({ judge: '也算晾着顾客', clash: { nos: [no(first[1]!)], why: '要不要先问' } });
  outputs.knowledge = { clash: { nos: [no(first[1]!)], why: '还是不一样' } };
  const swap = await save(swapped.id, 201, { judge: '照样算晾着' });
  assert.ok(!(await all()).some(e => e.id === first[1]!.id));
  await api(`/experience/${swap.id}/revoke`, 200, {});
  assert.equal((await all()).length, 4);
  // 和以前的经验说法不一样，存了就换掉旧的那条
  const left = await all(), third = [...entries, ...left].findIndex(e => e.id === first[2]!.id) + 1;
  const newer = await draft({ judge: '也算晾着顾客', clash: { nos: [third], why: '算不算晾着' }, once: '那天系统坏了' });
  assert.deepEqual([newer.clash!.replace, newer.once], [true, '那天系统坏了']);
  await save(newer.id, 201, { judge: '也算晾着顾客' });
  assert.deepEqual((await all()).map(e => e.id).includes(first[2]!.id), false);
  assert.equal((await all()).length, 4);
  // 已经有了的不用再存；整理好以后店规又改过，要重新核对
  outputs.experience = { ...said, once: null, repeats: no(rule), clash: null };
  assert.match((await api<{ error: string }>('/experience/draft', 400, { text: '一样的', dispute: null })).error, /已经这么写了/);
  outputs.experience = { ...said, once: null, repeats: 99, clash: null };
  await api('/experience/draft', 502, { text: '编号不对', dispute: null });
  assert.match(logs.join(), /repeats 只能填 existing 里有的编号/);
  const stale = await draft({});
  outputs.knowledge = { clash: null };
  await api(`/knowledge/${rule.id}`, 200, { text: '不能低头。', was: rule.text }, 'PUT');
  outputs.knowledge = { clash: { nos: [no(rule)], why: '店规不许低头' } };
  await save(stale.id, 409);
  // 改一条，照着旧内容改的不收
  outputs.knowledge = { clash: null };
  const { when, judge, why } = kept, was = { when, judge, why };
  await api('/experience/' + kept.id, 200, { ...was, why: '换个说法', was }, 'PUT');
  assert.match((await api<{ error: string }>('/experience/' + kept.id, 409, { ...was, why: '又一个说法', was }, 'PUT')).error, /刚刚改过/);
  await api('/experience?as=staff', 403);
  // 知识库里只收套餐资料和店规
  outputs.knowledge = { differ: null, items: [{ kind: 'tip', label: '', text: '安抚一句就够', clash: null }] };
  await api('/knowledge/incoming', 502, incoming({ text: '安抚一句就够' }));
});

test('录像里员工报错数字，照资料算他说错，写明原话和资料；没说错的不冤枉他', async t => {
  const { api, outputs, requests, submitMaterial, materialForm } = setup(t, files);
  const { entries } = await api<Library>('/knowledge'), fee = entries.findIndex(k => k.label === '李大爷提前转走') + 1;
  const heard = lines.map(l => l.who === 'staff' ? { ...l, text: '提前转要付 50 元。' } : l);
  const wrong = (said: string, plan = fee) => ({ ...review.findings[0]!, metric: 'clear', evidence: 'words', what: '违约金说成 50 元，资料是 60 元', rule: null, wrong: { said, plan } });
  const report = (...findings: object[]) => ({ ...review, lines: heard, findings, facts: [{ id: 'fee', label: '违约金', value: null, plan: fee, heard: true }, { id: 'gift', label: '送什么', value: '保温杯', plan: null, heard: true }] });
  outputs.textOnlyFindings = { quoted: [], findings: [wrong('提前转要付 50 元')] };
  outputs.recording = report(wrong('提前转要付 50 元'));
  const done = await submitMaterial(materialForm()), expected = { said: '提前转要付 50 元', label: '李大爷提前转走', text: '要付违约金 60 元，一次付清' };
  assert.deepEqual([done.findings[0]!.wrong, done.textOnlyFindings[0]!.wrong], [expected, expected]);
  assert.match(requests.at(-1)!.instructions, /就是员工说错了，每一处都要列进 findings/);
  // 照员工说的写的，标出来让店长核对；引用知识库的不用
  const level = await api<Level>('/levels/' + done.levelId);
  assert.deepEqual(level.facts.map(f => [f.value, f.heard]), [['要付违约金 60 元，一次付清', false], ['保温杯', true]]);
  // 他报过的数字逐个对，对不上又没列进问题的，让它补；AI 说一样、数字其实不一样的也算
  for (const same of [false, true]) {
    const quoted = [{ said: '每个月付 50 元', plan: fee, same }], from = requests.length;
    outputs.recording = [{ ...report(), quoted }, { ...report(wrong('提前转要付 50 元')), quoted }];
    assert.equal((await submitMaterial(materialForm())).findings[0]!.wrong!.label, '李大爷提前转走');
    assert.match(requests[from + 1]!.instructions, /员工说“每个月付 50 元”，plans 第 3 条是“李大爷提前转走：要付违约金 60 元，一次付清”/);
  }
  outputs.recording = { ...report(), quoted: [{ said: '每个月 60 元', plan: fee, same: true }, { said: '保温杯', plan: null, same: null }] };
  const fine = requests.length;
  await submitMaterial(materialForm());
  assert.equal(requests.length, fine + 2);
  // 数字和资料一样，或者原话对不上，都让它重看；还说是错的，前一种听它的，后一种看数字他说没说过，没说过的这一条不要
  outputs.textOnlyFindings = { quoted: [], findings: [] };
  const right = { ...entries[fee - 1]!, text: '要付违约金 50 元' };
  outputs.knowledge = { clash: null };
  await api(`/knowledge/${right.id}`, 200, { text: right.text, was: entries[fee - 1]!.text }, 'PUT');
  outputs.recording = [report(wrong('提前转要付 50 元')), report()];
  assert.deepEqual((await submitMaterial(materialForm())).findings, []);
  outputs.recording = report(wrong('提前转要付 50 元'), { ...wrong('我没说过 80 元'), what: '另一个问题' });
  const asked = requests.length, again = await submitMaterial(materialForm());
  assert.equal(requests.length, asked + 3);
  assert.deepEqual(again.findings.map(f => f.wrong?.said ?? null), ['提前转要付 50 元']);
});

test('知识库里有的自动带出，都没有的店长填了才能发布，填的只留在这一关', async t => {
  const { api, outputs, createDraft } = setup(t, files);
  const library = await api<Library>('/knowledge');
  outputs.draft = { ...draft, facts: [{ id: 'fee', label: '月费', value: null, plan: 1, heard: false }, { id: 'gift', label: '送什么', value: null, plan: null, heard: false }] };
  const level = await createDraft(), path = '/levels/' + level.id;
  assert.deepEqual(level.facts.map(f => [f.value, f.plan]), [[library.entries[0]!.text, library.entries[0]!.id], [null, null]]);
  assert.match((await api<{ error: string }>(path + '/publish', 409, { version: 1 })).error, /补齐业务资料：送什么/);
  const { version } = await api<Level>(path, 200, { ...level, facts: level.facts.map(f => f.id === 'gift' ? { ...f, value: '送一个保温杯' } : f) }, 'PUT');
  await api(path + '/publish', 200, { version });
  assert.deepEqual(await api('/knowledge'), library);
});
