import assert from 'node:assert/strict';
import test from 'node:test';
import { growth } from '../server/growth.ts';
import type { Attempt, Check, Growth, Level, Metric, Verdict } from '../shared/types.ts';
import { media, setup } from './fixtures.ts';

const files = media();
/** 每一项写成：哪一项、几分、对应的店规。 */
const level = (id: string, ...checks: [Metric, number, string?][]) => ({ id, title: `案例${id}`, status: 'published', checks: checks.map(([metric, points, rule = null], i): Check => ({ id: `c${i}`, metric, points, text: `${id}的第 ${i} 条`, basis: '', rule })) }) as Level;
const A = level('甲', ['solve', 20, '限时'], ['face', 10], ['tone', 10], ['hear', 20]), B = level('乙', ['hear', 5], ['solve', 10, '限时'], ['attend', 15]);
const LEVELS = [A, B], RULES = new Map([['限时', '要说清谁来办、什么时候办好。']]);
let n = 0;
const take = (l: Level, day: number, grades: Verdict[], mode: Attempt['mode'] = 'practice') => ({ id: `第${++n}次`, levelId: l.id, staff: '小张', mode, createdAt: `2026-12-${String(day).padStart(2, '0')}T01:00:00.000Z`,
  result: { checks: grades.map((grade, i) => ({ checkId: `c${i}`, grade, at: 0, quote: '', reason: `${l.id}${i}${grade}`, better: '', ruledByManager: false, rule: l.checks[i]!.rule ? { no: 6, text: '要说清什么时候办好。' } : null })) } }) as Attempt;
const of = (...attempts: Attempt[]) => growth(attempts, LEVELS, RULES);
const scores = (g: Growth) => Object.fromEntries(g.abilities.map(a => [a.ability, [a.first, a.recent]]));

test('练够 3 次才画能力图，重练、没打完分的不算', () => {
  const two = [take(A, 1, ['done', 'done', 'done', 'done']), take(A, 2, ['done', 'done', 'done', 'done'])];
  const retry = take(A, 3, ['done'], 'retry'), waiting = { ...take(A, 4, []), status: 'processing' as const, result: null };
  assert.deepEqual(of(...two, retry, waiting), { count: 2, enough: 3, waiting: true, abilities: [], topics: [] });
  assert.equal(of(...two, take(B, 5, ['done', 'done', 'done'])).abilities.length, 4);
});

test('第一次和最近 3 次比，表情和语气合成亲和力；没法判的不算；先后看日期，不看存进去的顺序', () => {
  const g = of(take(B, 9, ['partial', 'done', 'skipped']), take(A, 1, ['missed', 'missed', 'partial', 'missed']), take(A, 3, ['done', 'done', 'done', 'done']), take(A, 2, ['partial', 'done', 'missed', 'done']));
  // 倾听：最近 3 次满分 20+20+5，得 20+20+2.5；专注一次都没判到，不画
  assert.deepEqual(scores(g), { warm: [25, 58], hear: [0, 94], solve: [0, 80] });
  const hear = g.abilities.find(a => a.ability === 'hear')!;
  assert.deepEqual([hear.takes, hear.judged, hear.done, hear.slips.map(s => [s.title, s.text, s.grade, s.reason])], [3, 3, 2, [['案例乙', '乙的第 0 条', 'partial', '乙0partial']]]);
  // 练了三次，专注只判到一次，不能说成最近 3 次
  const once = of(take(A, 1, ['done', 'done', 'done', 'done']), take(A, 2, ['done', 'done', 'done', 'done']), take(B, 3, ['done', 'done', 'done']));
  assert.deepEqual(once.abilities.map(a => [a.ability, a.takes]), [['warm', 2], ['hear', 3], ['solve', 3], ['attend', 1]]);
  // 点开看依据，最近的排前面
  assert.deepEqual(g.abilities.find(a => a.ability === 'warm')!.slips.map(s => s.createdAt.slice(8, 10)), ['02', '01', '01']);
});

test('换了案例又漏的，按店规认出是同一件事，排在最前面；店规去掉了就不再安排练', () => {
  const again = [take(A, 1, ['missed', 'done', 'done', 'missed']), take(A, 2, ['done', 'done', 'done', 'missed']), take(B, 3, ['done', 'partial', 'missed'])];
  const jia = { levelId: '甲', checkId: 'c0', title: '案例甲' }, yi = { levelId: '乙', checkId: 'c1', title: '案例乙' };
  // 店规写的是现在的内容，不是当时判的那句
  assert.deepEqual(of(...again).topics[0], { text: '要说清谁来办、什么时候办好', met: 3, lost: 2, stage: 'todo', from: yi, to: jia, spots: [jia, yi], saying: null });
  assert.ok(growth(again, LEVELS, new Map()).topics.every(t => t.text !== '甲的第 0 条' && t.text !== '乙的第 1 条'));
  assert.deepEqual(growth(again, LEVELS, new Map()).topics[0], { text: '甲的第 3 条', met: 2, lost: 2, stage: 'todo', from: { levelId: '甲', checkId: 'c3', title: '案例甲' }, to: null, spots: [{ levelId: '甲', checkId: 'c3', title: '案例甲' }], saying: null });
  assert.deepEqual(of(...[1, 2, 3].map(d => take(B, d, ['done', 'done', 'done']))).topics, []);
});

test('换了案例也做到才算学会；没有别的案例的，只说这一关做到了；学会以后又漏，重新来', () => {
  const start = [take(A, 1, ['done', 'done', 'done', 'missed']), take(B, 2, ['done', 'missed', 'missed']), take(B, 3, ['done', 'done', 'done'])];
  const stages = (...more: Attempt[]) => Object.fromEntries(of(...start, ...more).topics.map(t => [t.text, t.stage]));
  assert.deepEqual(stages(), { '要说清谁来办、什么时候办好': 'again', '乙的第 2 条': 'only', '甲的第 3 条': 'todo' });
  assert.equal(stages(take(A, 4, ['done', 'done', 'done', 'done']))['要说清谁来办、什么时候办好'], 'learned');
  // 在第三关补上的也认得出是这一条，不能只认 from 和 to
  const C = { ...B, id: '丙', title: '案例丙' }, third = growth([...start, take(C, 4, ['done', 'done', 'done'])], [A, B, C], RULES).topics.find(t => t.text === '要说清谁来办、什么时候办好')!;
  assert.deepEqual([third.stage, third.to, third.spots.map(s => s.levelId)], ['learned', null, ['甲', '乙', '丙']]);
  // 漏了以后只在别的关做到，原来那一关还没补，不算学会；补上了就算，不用再换一关
  const only = (...more: Attempt[]) => { const t = growth([take(A, 1, ['done', 'done', 'done', 'done']), take(A, 2, ['missed', 'done', 'done', 'done']), take(B, 3, ['done', 'done', 'done']), ...more], LEVELS, RULES).topics[0]!; return [t.stage, t.from.title, t.to]; };
  assert.deepEqual([only(), only(take(A, 4, ['done', 'done', 'done', 'done']))], [['todo', '案例甲', null], ['learned', '案例甲', null]]);
  // 没判到的不算做到
  assert.equal(stages(take(A, 4, ['skipped', 'done', 'done', 'done']))['要说清谁来办、什么时候办好'], 'again');
  assert.equal(stages(take(A, 4, ['done', 'done', 'done', 'done']), take(A, 5, ['partial', 'done', 'done', 'done']))['要说清谁来办、什么时候办好'], 'todo');
  // 还没发布的关卡练不了，不能拿来验证
  assert.equal(growth(start, [{ ...A, status: 'draft' }, B], RULES).topics.find(t => t.from.levelId === '乙' && t.from.checkId === 'c1')!.stage, 'only');
});

test('员工看自己全部的，店长只看考试得出的', async t => {
  const { api, publish, submit } = setup(t, files);
  const { id } = await publish();
  for (const mode of ['practice', 'exam', 'practice'] as const) await submit(id, { mode });
  const mine = await api<Growth>('/staff/growth?as=staff&staff=小张'), exams = await api<Growth>('/progress/小张/growth?as=manager');
  assert.deepEqual([mine.count, exams], [3, { count: 1, enough: 3, waiting: false, abilities: [], topics: [] }]);
  assert.deepEqual(mine.abilities.map(a => [a.ability, a.first, a.recent]).filter(([k]) => k === 'clear' || k === 'attend'), [['clear', 0, 0], ['attend', 100, 100]]);
  await api('/staff/growth?staff=小张&as=manager', 403);
  await api('/progress/小张/growth?as=staff&staff=小张', 403);
});
