import assert from 'node:assert/strict';
import test from 'node:test';
import { ignored, mistaken, score, sharedSilence } from '../server/scoring.ts';
import { AMOUNT, numbers } from '../shared/numbers.ts';
import { faceChecks, gradeFace } from '../server/expression.ts';
import { readFace } from '../shared/face.ts';
import type { Check, Finding, Line, Verdict } from '../shared/types.ts';
import { film } from './fixtures.ts';

const checks: Check[] = [59, 1, 40].map((points, i) => ({
  id: String(i), metric: 'clear', text: '说明费用', points, basis: '', rule: null,
}));
const grades = (...values: Verdict[]) => values.map((grade, i) => ({
  checkId: String(i), grade, at: 0, quote: '', reason: '证据', better: '',
}));

test('按检查点编号换算三档，总和只舍入一次，60 分及格，防线一票否决', () => {
  assert.deepEqual(score(checks, grades('done', 'missed', 'missed'), []), { total: 59, passed: false });
  assert.deepEqual(score(checks, grades('done', 'partial', 'missed').reverse(), []), { total: 60, passed: true });
  assert.deepEqual(score(checks, grades('partial', 'partial', 'done'), []), { total: 70, passed: true });
  assert.deepEqual(score(checks, grades('done', 'done', 'done'), [
    { guardId: 'common-1', at: 2, quote: '', reason: '讲错价格' },
  ]), { total: 100, passed: false });
  // 没法判的不算分，其余的折算成满分 100
  assert.deepEqual(score(checks, grades('done', 'done', 'skipped'), []), { total: 100, passed: true });
  assert.deepEqual(score(checks, grades('partial', 'missed', 'skipped'), []), { total: 49, passed: false });
  assert.deepEqual(score(checks, grades('skipped', 'skipped', 'skipped'), []), { total: 0, passed: false });
});

test('先取低头与两路静音交集，再按连续时长筛选，恰好 3 秒也算', () => {
  const head = [{ start: 8, end: 13 }, { start: 1, end: 3 }, { start: 2, end: 7 }];
  const staff = [{ start: 0, end: 5 }, { start: 6, end: 14 }];
  const customer = [{ start: 2, end: 10.9 }, { start: 11, end: 13 }];
  assert.deepEqual(ignored(head, sharedSilence(staff, customer, 14)), [{ start: 2, end: 5 }]);
  assert.deepEqual(ignored(head, sharedSilence([], customer, 14)), []);
  assert.deepEqual(ignored(head, sharedSilence(staff, [], 14)), []);
  assert.deepEqual(head[1], { start: 1, end: 3 });
});

test('中文数字和阿拉伯数字按同一个数核对，日常说法不当成数字', () => {
  for (const [said, expected] of [
    ['里面有三十个G流量，两百个兆', ['30', '200']], ['每月只收五十九元', ['59']], ['五十九块九一个月', ['59.9', '1']], ['59块9', ['59.9']], ['三十块一个月', ['1', '30']],
    ['合约还有七个月，违约金两百元', ['200', '7']], ['两万三千元', ['23000']], ['九点九元', ['9.9']], ['打八折，十分钟办好', ['10', '8']],
    ['二〇二六年十二月', ['12', '2026']], ['百分之五', ['5']], ['十块', ['10']],
    ['您稍等一下，我们一起看', []], ['我一块儿帮您办', []], ['万一月底没到账', []], ['统一月底结算，十分抱歉', []], ['第一年', []],
  ] as [string, string[]][]) assert.deepEqual(numbers(said).sort(), [...expected].sort(), said);
  assert.deepEqual(numbers('两年合约，剩七个月', true), ['2', '7']);
});

test('员工报错的数字逐个核对：同一份套餐错了两处，只列一处的要补；小数点不能丢', () => {
  const plan = { label: '59 元套餐', text: '每月 59 元，40GB 流量，200 分钟通话' }, fee = { label: '补卡', text: '补一张卡 9.9 元' };
  const lines: Line[] = ['五十九元的有三十个G流量，', '通话一百分钟。', '补卡 9.9 元。'].map((text, i) => ({ who: 'staff', start: i, end: i + 1, text }));
  const wrong = (words: string, of = plan) => ({ what: words, wrong: { said: words, ...of } }) as Finding;
  const quoted = [{ said: '三十个G流量', plan: 1, same: false }, { said: '通话一百分钟', plan: 1, same: false }];
  const check = (findings: Finding[], last = false, spoken = quoted) => mistaken(findings, spoken, [plan, fee], lines, last);
  assert.throws(() => check([wrong('三十个G流量')]), (e: Error) => /通话一百分钟/.test(String(e.cause)));
  const two = [wrong('三十个G流量'), wrong('通话一百分钟')], one = [wrong('五十九元的有三十个G流量，通话一百分钟')];
  assert.deepEqual([check(two), check(one)], [two, one]);
  // 两个数写在一条里，漏了一个也算漏
  const together = [{ said: '三十个G流量，通话一百分钟', plan: 1, same: false }];
  assert.throws(() => check([wrong('三十个G流量')], false, together));
  // AI 自己也说错了，补问后还不列，不能当成没问题交出去
  assert.throws(() => check([], true), (e: Error) => /三十个G/.test(String(e.cause)));
  assert.deepEqual(check([], true, [{ ...quoted[0]!, same: true }]), []);
});

test('员工没说过的数，不能算他说错：159 元抄成 59 元，9.9 元抄成 9 元、99 元', () => {
  const plan = { label: '融合套餐', text: '每月 159 元' }, fee = { label: '补卡', text: '补一张卡 9.9 元' };
  const lines: Line[] = ['月费 159 元。', '补卡 9.9 元。'].map((text, i) => ({ who: 'staff', start: i, end: i + 1, text }));
  const wrong = (words: string, of = plan) => ({ what: words, wrong: { said: words, ...of } }) as Finding;
  for (const [said, of, no] of [['59元', plan, 1], ['9元', fee, 2], ['99元', fee, 2]] as const) {
    const quoted = [{ said, plan: no, same: false }], check = (findings: Finding[], last: boolean, spoken = quoted) => mistaken(findings, spoken, [plan, fee], lines, last);
    // 第一次让它重看，还是照样说的，这一条不要
    for (const spoken of [[], quoted]) assert.throws(() => check([wrong(said, of)], false, spoken), (e: Error) => /数字抄完整/.test(String(e.cause)));
    for (const spoken of [[], quoted]) assert.deepEqual(check([wrong(said, of)], true, spoken), []);
    assert.deepEqual(check([], true), []);
  }
  // 数是他说过的，只是原话抄得不一样，去掉原话
  assert.deepEqual(mistaken([wrong('月费是一百五十九元', fee)], [], [plan, fee], lines, true).map(f => f.wrong), [null]);
});

test('店规和经验里的金额、流量、通话时长，中文写的也认得出，日常说法不冤枉', () => {
  for (const words of ['违约金60元', '五十九元', '三十个G流量', '两百块钱', '一百五十块', '40GB', '200个兆', '九点九元', '一百分钟通话', '五毛钱']) assert.ok(AMOUNT.test(words), words);
  for (const words of ['几百块的违约金', '好几千元', '我一块儿帮您办', '分两块讲清楚', '万一没到账', '等了三分钟', '安抚三句', '低头超过 5 秒', '统一办理', '第二天', '一角落']) assert.ok(!AMOUNT.test(words), words);
});

const said = (who: Line['who'], start: number, end: number): Line => ({ who, start, end, text: '' });
/** 三条表情各判成什么、扣在第几秒、怎么说。 */
const judge = (parts: Parameters<typeof film>, heated: { start: number; end: number }[] = [], lines = [said('customer', 0, 4), said('staff', 5, 8)]) => {
  const points = film(...parts), duration = points.length / 4;
  return faceChecks.map(c => gradeFace({ ...c, basis: '' }, readFace(points, duration), heated, lines, duration)).map(r => [r.grade, r.at, r.reason] as const);
};

test('照案例剧本演一遍：皱眉 11 秒没做到，送别时笑了做到；顾客着急时的皱眉归另一条，不扣两次', () => {
  const played: Parameters<typeof film> = [[14, {}], [14, { down: 30 }], [6, {}], [11, { frown: 0.3 }], [9, {}], [8, { down: 30 }], [4, {}], [2, { smile: 0.6 }], [2, { down: 30 }]];
  assert.deepEqual(judge(played), [['missed', 34, '面对顾客时皱眉 11 秒。'], ['skipped', 0, '顾客没有着急，这条用不上。'], ['done', 66, '开场或送别时笑了。']]);
  assert.deepEqual(judge(played, [{ start: 34, end: 38 }]).slice(0, 2), [['missed', 38, '面对顾客时皱眉 7 秒。'], ['partial', 34, '顾客着急时皱眉 4 秒。']]);
});

test('表情只在看得到脸、面对顾客时判：短短一次给一半，两次不给分，顾客着急时还笑也扣', () => {
  assert.deepEqual(judge([[20, {}], [3, { frown: 0.3 }], [17, {}]]), [['partial', 20, '面对顾客时皱眉 3 秒。'], ['skipped', 0, '顾客没有着急，这条用不上。'], ['missed', 5, '从开场到送别都没有笑意。']]);
  assert.deepEqual(judge([[10, {}], [3, { frown: 0.3 }], [5, { smile: 0.6 }], [3, { droop: 0.4 }], [19, {}]], [{ start: 13, end: 18 }]), [
    ['missed', 10, '面对顾客时皱眉 3 秒，撇嘴 3 秒。'], ['missed', 13, '顾客着急时在笑 5 秒。'], ['done', 13, '开场或送别时笑了。']]);
  assert.deepEqual(judge([[20, {}], [2, { smile: 0.6 }], [18, {}]], [{ start: 24, end: 30 }]).slice(1), [['done', 24, '顾客着急时神情平稳。'], ['partial', 5, '中途笑过，开场和送别时没有。']]);
  assert.match(judge([[3, {}], [37, { down: 30 }]], [{ start: 10, end: 20 }])[1]![2], /顾客着急时大多没看着顾客/);
  // 多数时候低着头，但看着顾客的时间够长，照样能判
  assert.deepEqual(judge([[12, {}], [28, { down: 30 }]])[0], ['done', 0, '面对顾客时神情平稳。']);
  assert.deepEqual(judge([[8, {}], [32, { down: 30 }]])[0], ['skipped', 0, '几乎没看着顾客，没法判。']);
  assert.deepEqual(judge([[40, {}]], [{ start: 0, end: 40 }])[0], ['skipped', 0, '顾客从头到尾都在着急，表情看下一条。']);
  // 低着头笑，算做到一半；笑到一半抬起头来的，算做到。看别处时的笑，员工开口以前的笑，都不算
  assert.deepEqual(judge([[6, {}], [3, { down: 30, smile: 0.6 }], [31, {}]])[2], ['partial', 6, '开场或送别时笑了，但低着头。']);
  assert.equal(judge([[6, {}], [3, { down: 30, smile: 0.6 }], [1, { smile: 0.6 }], [30, {}]])[2]![0], 'done');
  assert.equal(judge([[6, {}], [3, { side: 40, smile: 0.6 }], [31, {}]])[2]![0], 'missed');
  assert.equal(judge([[6, {}], [1.5, { down: 30, smile: 0.6 }], [0.25, { smile: 0.6 }], [1.5, { down: 30, smile: 0.6 }], [30.75, {}]])[2]![0], 'done');
  // 低头不到 1 秒不算一次低头，可那时的笑还是低着头笑的；低着头又转开脸的，不算笑
  assert.equal(judge([[6, {}], [0.75, { down: 30, smile: 0.6 }], [33.25, {}]])[2]![0], 'partial');
  assert.equal(judge([[6, {}], [3, { down: 30, side: 40, smile: 0.6 }], [31, {}]])[2]![0], 'missed');
  assert.equal(judge([[1, {}], [2, { smile: 0.6 }], [37, {}]], [], [said('customer', 0, 15), said('staff', 15, 20)])[2]![0], 'missed');
  // 撇嘴一直归第一条，顾客着急时也一样
  assert.deepEqual(judge([[20, {}], [5, { droop: 0.4 }], [15, {}]], [{ start: 20, end: 25 }]).slice(0, 2), [['missed', 20, '面对顾客时撇嘴 5 秒。'], ['done', 20, '顾客着急时神情平稳。']]);
  assert.equal(judge([[20, {}], [5, { droop: 0.4 }], [15, {}]], [{ start: 0, end: 40 }])[0]![0], 'missed');
  // 一次皱眉跨在顾客着急前后，不能两边都漏掉，也不能两边都扣
  const across = judge([[10, {}], [3, { frown: 0.3 }], [27, {}]], [{ start: 11.5, end: 30 }]);
  assert.deepEqual(across.slice(0, 2).map(r => r[0]), ['done', 'partial']);
  for (const row of judge([[40, null]])) assert.deepEqual(row, ['skipped', 0, '脸没拍清，没法判。']);
});
