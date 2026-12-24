import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { clipOf, sharing, training, weakSpots, voiceOf } from '../server/training.ts';
import type { Attempt, AttemptView, Check, Growth, Level, Line, Metric, Training, Verdict } from '../shared/types.ts';
import { assessment, media, setup } from './fixtures.ts';

const files = media();
const level = (id: string, ...checks: [Metric, string?][]) => ({ id, title: `案例${id}`, status: 'published', checks: checks.map(([metric, rule = null], i): Check => ({ id: `c${i}`, metric, points: 10, text: `${id}的第 ${i} 条`, basis: '', rule })) }) as Level;
const LEVELS = [level('甲', ['solve', '限时'], ['hear']), level('乙', ['solve', '限时'], ['clear', '限时'])], RULES = new Map([['限时', '要说清什么时候办好。']]);
const take = (staff: string, levelId: string, day: number, ...grades: Verdict[]) => ({ id: staff + day, levelId, staff, mode: 'practice', createdAt: `2026-12-0${day}T01:00:00.000Z`, result: { checks: grades.map((grade, i) => ({ checkId: `c${i}`, grade })) } }) as Attempt;

test('全店哪条没做好，按人数算；同一条店规换了案例也算一条；不到 3 个人碰到过的不列', () => {
  const all = [take('小张', '甲', 1, 'missed', 'missed'), take('小张', '乙', 2, 'done', 'done'), take('小李', '乙', 1, 'done', 'partial'), take('小王', '甲', 1, 'done', 'done')];
  assert.deepEqual(weakSpots(all, LEVELS, RULES), [{ key: '限时', text: '要说清什么时候办好', people: 3, missed: 2, still: 1 }]);
  // 一个人练再多次也只算一个人；没判到的不算碰到
  assert.deepEqual(weakSpots([1, 2, 3].map(d => take('小张', '甲', d, 'missed')), LEVELS, RULES), []);
  assert.deepEqual(weakSpots(['小张', '小李', '小王'].map(s => take(s, '甲', 1, 'skipped')), LEVELS, RULES), []);
  // 还没做到的人多的排前面
  assert.deepEqual(weakSpots(['小张', '小李', '小王'].map((s, i) => take(s, '甲', 1, i ? 'done' : 'missed', 'missed')), LEVELS, RULES).map(w => [w.text, w.still]), [['甲的第 1 条', 3], ['要说清什么时候办好', 1]]);
  // 店规去掉了就不再讲
  assert.deepEqual(weakSpots(all, LEVELS, new Map()), []);
});

test('剪原声前后各留一点，但不带进他前后说的别的话；顾客插的话不影响', () => {
  const say = (who: Line['who'], start: number, end: number): Line => ({ who, start, end, text: '话' }), cut = (...lines: Line[]) => clipOf(lines, lines[1]!);
  assert.deepEqual(cut(say('staff', 0, 1), say('staff', 3, 5), say('staff', 8, 9)), { start: 2.8, end: 5.3 });
  assert.deepEqual(cut(say('staff', 0, 2.9), say('staff', 3, 5), say('staff', 5.1, 9)), { start: 2.9, end: 5.1 });
  assert.deepEqual(cut(say('customer', 0, 3), say('staff', 3, 5), say('customer', 5, 9)), { start: 2.8, end: 5.3 });
  assert.equal(cut(say('customer', 0, 0), say('staff', 0.1, 1)).start, 0);
});

test('说得好的话：本人同意才交，店长收下全店才听得到，收回以后谁也听不到；店长只看得到人数', async t => {
  const { api, request, outputs, publish, submit, wait, attemptForm, store } = setup(t, files);
  const { id } = await publish();
  const graded = (c1: 'done' | 'missed') => ({ ...assessment, checks: assessment.checks.map(c => c.checkId === 'c1' ? { ...c, grade: c1, quote: c1 === 'done' ? '您请说。' : '', better: c1 === 'done' ? '' : '我帮您核对一下月费。' } : { ...c, grade: 'done' as const, better: '' }) });
  outputs.assessment = graded('missed');
  const lost: Attempt[] = [];
  for (const staff of ['小李', '小王']) { const { id: a } = await api<Attempt>('/attempts', 202, attemptForm(id, { staff })); lost.push(await wait<Attempt>(`/attempts/${a}?as=staff&staff=${staff}`)); }
  outputs.assessment = graded('done');
  const good = await submit(id), own = '?as=staff&staff=小张', to = `/attempts/${good.id}/sayings/c1`, view = () => api<AttemptView>(`/attempts/${good.id}${own}`).then(v => v.sharing);
  assert.deepEqual(await view(), { can: { checkId: 'c1', text: '您请说。' }, given: null, heard: {} });
  // 没交之前，店长只知道几个人没做好
  const { weak, offered } = await api<Training>('/training');
  assert.deepEqual([weak[0]!.people, weak[0]!.missed, offered], [3, 2, []]);
  assert.doesNotMatch(JSON.stringify(weak), /小张|小李|小王/);
  // 不值得当示范的不收，别人和店长都不能替他交
  const text = '您请说。';
  await api(`/attempts/${good.id}/sayings/c3${own}`, 409, { text });
  for (const other of ['?as=staff&staff=小李', '?as=manager']) { await api(to + other, 403, { text }); assert.equal((await request(`${to}/voice${other}`)).status, 403); }
  // 交之前先听到会交出去的那一段；和他看到的对不上就不交
  assert.equal((await request(`${to}/voice${own}`)).headers.get('content-type'), 'audio/mpeg');
  await api(to + own, 409, { text: '别的话' });
  await api(to + own, 201, { text });
  await api(to + own, 409, { text });
  const [given] = (await api<Training>('/training')).offered, voice = `/staff/sayings/${given!.id}/voice?as=staff&staff=小李`;
  assert.deepEqual([given, (await view())!.can, (await view())!.given], [{ id: given!.id, staff: '小张', title: given!.title, text, about: given!.about }, null, { checkId: 'c1', status: 'offered' }]);
  // 店长没收下之前，同事听不到，也看不到
  const heard = () => api<AttemptView>(`/attempts/${lost[0]!.id}?as=staff&staff=小李`).then(v => v.sharing!.heard);
  assert.deepEqual([(await request(voice)).status, await heard()], [403, {}]);
  assert.equal((await request(`/sayings/${given!.id}/voice?as=manager`)).status, 200);
  await api(`/sayings/${given!.id}/keep`, 200, {});
  await api(`/sayings/${given!.id}/keep`, 409, {});
  const played = await request(voice);
  assert.deepEqual([played.status, played.headers.get('content-type')], [200, 'audio/mpeg']);
  assert.ok((await played.arrayBuffer()).byteLength > 1000);
  assert.equal((await heard()).c1!.text, '您请说。');
  assert.deepEqual((await api<Training>('/training')).kept.map(s => s.id), [given!.id]);
  // 店长看考试时没有这一栏；练习的录像店长还是看不到
  await api(`/attempts/${good.id}?as=manager`, 403);
  // 要练的那一条带上同事怎么说，自己说的不算
  outputs.assessment = graded('missed');
  for (let i = 0; i < 2; i++) { const { id: a } = await api<Attempt>('/attempts', 202, attemptForm(id, { staff: '小李' })); await wait(`/attempts/${a}?as=staff&staff=小李`); await submit(id); }
  const saying = async (staff: string) => (await api<Growth>(`/staff/growth?as=staff&staff=${staff}`)).topics.find(x => x.from.checkId === 'c1')!.saying?.staff;
  assert.deepEqual([await saying('小李'), await saying('小张')], ['小张', undefined]);
  // 对应的店规去掉了，店长那页和同事那边都先不放
  const ruled = store.get('levels', id).checks.find(c => c.id === 'c1')!.rule!, rule = store.get('knowledge', ruled);
  store.save('knowledge', { ...rule, revokedAt: '2026-12-24T00:00:00.000Z' });
  assert.deepEqual([training(store).kept, await heard()], [[], {}]);
  store.save('knowledge', rule);
  // 本人随时能收回，声音一起删掉
  const file = voiceOf(store, store.get('sayings', given!.id));
  assert.ok(existsSync(file));
  await api(`${to}/withdraw?as=staff&staff=小李`, 403, {});
  await api(`${to}/withdraw${own}`, 200, {});
  assert.deepEqual([(await request(voice)).status, existsSync(file), await heard(), (await view())!.can?.checkId], [403, false, {}, 'c1']);
});

test('同样的话说过两回，交出去的是打分引用的那一回；时间对不上就不能交，不把别的话放出去', async t => {
  const { outputs, publish, submit, store } = setup(t, files);
  const { id } = await publish(), bad = { ...assessment, checks: assessment.checks.map(c => ({ ...c, grade: c.checkId === 'c1' ? 'missed' as const : 'done' as const, quote: c.checkId === 'c1' ? '' : c.quote, better: c.checkId === 'c1' ? '您请说。' : '' })) };
  outputs.assessment = bad;
  for (const staff of ['小李', '小王']) store.save('attempts', { ...await submit(id), staff });
  const done = await submit(id), c1 = done.result!.checks.find(c => c.checkId === 'c1')!;
  const at = (time: number) => sharing(store, store.save('attempts', { ...done, result: { ...done.result!, passed: true, checks: done.result!.checks.map(c => c === c1 ? { ...c, grade: 'done' as const, quote: '我来处理', at: time } : c) },
    lines: [{ who: 'staff', text: '您的尾号是1234。我来处理。', start: 1, end: 5 }, { who: 'staff', text: '我来处理，明天办好。', start: 30, end: 34 }] }))!.can?.text;
  assert.deepEqual([at(30), at(2), at(15)], ['我来处理，明天办好。', '您的尾号是1234。我来处理。', undefined]);
  // 打分引用的是顾客的话，员工后面只应了一声“好”，不能拿这声“好”去当示范
  const echoed = sharing(store, store.save('attempts', { ...done, result: { ...done.result!, passed: true, checks: done.result!.checks.map(c => c === c1 ? { ...c, grade: 'done' as const, quote: '我想办好这个业务', at: 3 } : c) },
    lines: [{ who: 'customer', text: '我想办好这个业务', start: 1, end: 3 }, { who: 'staff', text: '好', start: 3.2, end: 3.6 }] }))!.can;
  assert.equal(echoed, null);
});
