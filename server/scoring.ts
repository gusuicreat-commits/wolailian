import type { AttemptResult, Check, Fact, Finding, Grade, Guard, CheckResult, Cited, GuardHit, Line } from '../shared/types.ts';
import type { FaceReading } from '../shared/face.ts';
import { joined, quotes, spoken } from '../shared/lines.ts';
import { numbers } from '../shared/numbers.ts';
import { tally } from '../shared/score.ts';
import { ApiError } from './errors.ts';
import { gradeFace } from './expression.ts';
import { intersect, merge, type Interval } from './intervals.ts';

/** 低着头又没说话，满 3 秒提醒。超过几秒扣分由店规定，店规没写的按 COLD_SECONDS。 */
export const REMIND_SECONDS = 3, COLD_SECONDS = 5;
export const PASS_LINE = 60;

export interface Assessment {
  checks: (Omit<CheckResult, 'ruledByManager' | 'grade' | 'rule'> & { grade: Grade })[];
  guardHits: GuardHit[];
  customerVoice: string;
  /** 顾客着急、发火的时段。 */
  heated: Interval[];
}

export function validTime(at: number, duration: number): boolean {
  return Number.isFinite(at) && at >= 0 && at <= duration;
}

export function validInterval(span: Interval, duration: number): boolean {
  return validTime(span.start, duration) && validTime(span.end, duration) && span.start <= span.end;
}

export function modelTime(at: number, duration: number, path = 'at'): number {
  if (!validTime(at, duration + 1)) {
    throw new ApiError(502, '标注的时间超出了录像，请重新核对录像。', `${path} 越界，请填 0 到 ${duration} 秒之间的时间`);
  }
  return Math.min(at, duration);
}

export function modelInterval<T extends Interval>(span: T, duration: number, path = '时段'): T {
  if (span.start > span.end) throw new ApiError(502, '标注的时间前后颠倒，请重新核对录像。', `${path} 的 start 不能晚于 end`);
  return { ...span, start: modelTime(span.start, duration, path + '.start'), end: modelTime(span.end, duration, path + '.end') };
}

export function sharedSilence(staff: Interval[], customer: Interval[], duration: number): Interval[] {
  return intersect(merge(staff), merge(customer))
    .map(({ start, end }) => ({ start: Math.max(0, start), end: Math.min(duration, end) }))
    .filter(({ start, end }) => end - start >= REMIND_SECONDS);
}

export function ignored(headDown: Interval[], bothSilent: Interval[]): Interval[] {
  return intersect(merge(headDown), bothSilent).filter(({ start, end }) => end - start >= REMIND_SECONDS);
}

function covered(checks: Check[], results: { checkId: string }[]) {
  const ids = new Set(results.map(item => item.checkId));
  if (results.length !== checks.length || ids.size !== checks.length || checks.some(check => !ids.has(check.id))) {
    throw new ApiError(502, '打分项目和关卡对不上，请重新打开成绩页再试。',
      `checks 的检查点编号有误，必须逐一使用材料中全部 ${checks.length} 个 checkId，不重复、不增减`);
  }
}

/** 没法判的不算分，其余的按满分 100 折算。重练只看那一条做没做到。 */
export function score(checks: Check[], results: Pick<CheckResult, 'checkId' | 'grade'>[], guardHits: GuardHit[], retry = false) {
  covered(checks, results);
  const { got, full } = tally(checks, results);
  if (retry) return { total: got, passed: guardHits.length === 0 && results[0]?.grade === 'done' };
  const total = full && Math.round(got * 100 / full);
  return { total, passed: guardHits.length === 0 && total >= PASS_LINE };
}

export interface Quoted { said: string; plan: number | null; same: boolean | null }
/**
 * 说员工报错了数字的，这个数得是他真说过的，也真和资料不一样。重问过，AI 还说是错的就听它的，单位、时间不同这里看不出来；原话对不上、数是他说过的，只去掉原话。
 * quoted 是他报过的每个数字，和资料对不上的都要列进问题里，漏了让它补；AI 自己也说错了、补问后还不列的，这次不算数。
 */
export function mistaken(findings: Finding[], quoted: Quoted[], plans: { label: string; text: string }[], lines: Line[], last: boolean): Finding[] {
  const unclear = (cause: string) => new ApiError(502, '这次没能核对清楚数字，请稍后再试。', cause);
  const words = spoken(lines, 'staff'), spelled = new Set(lines.filter(l => l.who === 'staff').flatMap(l => numbers(l.text, true)));
  for (const { said, plan, same } of quoted) {
    const { label, text } = plans[(plan ?? 0) - 1] ?? {};
    if (!label) continue;
    const told = numbers(said.replace(/[一每]个?月/g, '')), right = numbers(`${label} ${text}`, true), off = told.filter(n => !right.includes(n));
    if (off.some(n => !spelled.has(n))) {
      if (last) continue;
      throw unclear(`quoted 里的“${said}”，员工没说过这个数，要从 lines 里他说的话逐字照抄，数字抄完整`);
    }
    // 同一份资料可能错了几处，列了一处不算都列了
    const listed = findings.flatMap(f => f.wrong?.label === label && f.wrong.text === text ? [numbers(f.wrong.said)] : []);
    if (off.length ? off.every(n => listed.some(l => l.includes(n))) : listed.length) continue;
    if (last ? same === false && off.length : same === false || told.length && off.length === told.length) {
      throw unclear(`员工说“${said}”，plans 第 ${plan} 条是“${label}：${text}”。数字不一样就是他说错了，要列进 findings 并填 wrong；其实一样的，quoted 里照实填`);
    }
  }
  return findings.flatMap((finding, i) => {
    const { wrong } = finding;
    if (!wrong) return [finding];
    const told = numbers(wrong.said), right = numbers(`${wrong.label} ${wrong.text}`, true);
    if (!last && told.length && told.every(n => right.includes(n))) {
      throw unclear(`findings.${i} 的 wrong.said 里，数字和 plans 那一条都一样。没有说错就去掉这一条；真说错了，said 只抄说错的那几个字`);
    }
    if (quotes(words, wrong.said)) return [finding];
    // 他没说过的数，不能算他说错
    if (last) return told.every(n => spelled.has(n)) ? [{ ...finding, wrong: null }] : [];
    throw unclear(`findings.${i}.wrong.said 要从 lines 里员工说的话逐字照抄，数字抄完整`);
  });
}

/** 要打分的一段：员工的一次练习，或者店里的录像、录音。unseen 是只有录音，看不到画面。 */
export interface Taped {
  duration: number; lines: Line[]; bothSilent: Interval[]; face: FaceReading | null; satisfaction: AttemptResult['satisfaction'];
  retry: boolean; unseen: boolean;
}
/** 交给 AI 判的检查点。表情由程序判；只有录音时，看画面才知道的都不判；对应的店规已经去掉的也不判，不能拿不要了的规矩扣分。 */
export const judged = (checks: Check[], { unseen }: Pick<Taped, 'unseen'>, cited: (check: Check) => Cited | null) => checks.filter(c => c.metric !== 'face' && !(unseen && c.metric === 'attend') && !dropped(c, cited));
const dropped = (check: Check, cited: (check: Check) => Cited | null) => check.rule !== null && !cited(check);

/** facts 是这一关的业务资料，示范说法里的数字只能从这里来，免得用到别的顾客的。cited 查检查点对应的店规现在怎么写。 */
export function grade(checks: Check[], guards: Guard[], assessment: Assessment, taped: Taped, facts: Fact[], cited: (check: Check) => Cited | null, last = false): AttemptResult {
  const { duration, lines, face, unseen } = taped;
  const asked = judged(checks, taped, cited);
  covered(asked, assessment.checks);
  const enabled = new Set(guards.filter(g => g.enabled).map(g => g.id));
  const factNumbers = new Set(facts.flatMap(f => numbers(`${f.label} ${f.value ?? ''}`, true)));
  // 各自按原顺序拼接，允许中间有对方插话，但不能跳过本人的话或串到对方的话。
  const staff = spoken(lines, 'staff'), customer = spoken(lines, 'customer');
  // 防线是员工碰的，原话只能出自员工；检查点可以引用任一方。
  function evidence<T extends { at: number; quote: string }>(item: T, path: string, said = [staff, customer]) {
    if (item.quote && !said.some(words => quotes(words, item.quote))) {
      throw new ApiError(502, '打分用的原话和对话记录对不上，请稍后再试。',
        `${path}.quote 在同一人连续原话里找不到，请按 lines 逐字引用或留空`);
    }
    return { ...item, at: modelTime(item.at, duration, path + '.at') };
  }
  const guardHits = assessment.guardHits.map((hit, i) => {
    if (!enabled.has(hit.guardId)) {
      throw new ApiError(502, '这次打分用的防线和关卡对不上，请稍后再试。', `guardHits.${i}.guardId 不存在或未启用`);
    }
    return evidence(hit, `guardHits.${i}`, [staff]);
  });
  const results = assessment.checks.map((item, i): CheckResult => {
    const result: CheckResult = { ...evidence(item, `checks.${i}`), ruledByManager: false, rule: cited(asked.find(c => c.id === item.checkId)!) };
    if (result.grade === 'done' && guardHits.some(({ quote }) => quotes(joined([quote]), item.quote) || quotes(joined([item.quote]), quote))) {
      result.grade = 'partial';
    }
    if (result.grade === 'done') result.better = '';
    if (numbers(result.better).some(n => !factNumbers.has(n))) {
      // 重问过还对不上，就不给这一句示范，不为它耽误整次成绩
      if (last) return { ...result, better: '' };
      throw new ApiError(502, '示范说法与业务资料对不上，请稍后再试。', `checks.${i}.better 只能使用 facts 中已有的数字`);
    }
    return result;
  });
  const heated = assessment.heated.map((span, i) => modelInterval(span, duration, `heated.${i}`)).filter(s => s.end > s.start);
  results.push(...checks.filter(check => !asked.includes(check)).map((check): CheckResult => unseen || dropped(check, cited)
    ? { checkId: check.id, grade: 'skipped', at: 0, quote: '', reason: dropped(check, cited) ? '这条店规已经去掉了，不再算分。' : '只有录音，看不到画面，没法判。', better: '', ruledByManager: false, rule: null }
    : gradeFace(check, face, heated, lines, duration)));
  return {
    ...score(checks, results, guardHits, taped.retry),
    checks: results, guardHits, customerVoice: assessment.customerVoice,
    satisfaction: taped.satisfaction, face, ignored: ignored(face?.downs ?? [], taped.bothSilent),
  };
}

/** 最多差这么多秒还认为是同一句。实测字幕和声音差 2 秒以内，网络停顿一次会再多出停顿的时间。 */
const DRIFT = 3;
/** 沿用上一句的差值、不去对开口，按差了这么多秒算。差得比这还多，更可能是一口气说下来，中间没有单独的开口。 */
const STAY = 1;

/** 给一个人的每句话找开口的时刻。所有话放在一起，挑总共差得最少的一种，免得一句对错了，后面跟着全错。 */
function openings(lines: Line[], voiced: Interval[]): number[] {
  /** 从哪一段说话声起，开口晚于 at。 */
  const after = (at: number) => {
    let low = 0, high = voiced.length;
    while (low < high) { const middle = (low + high) >> 1; if (voiced[middle]!.start > at) high = middle; else low = middle + 1; }
    return low;
  };
  /** 离最近的说话声差多少秒，落在说话声里就是 0。 */
  const outside = (at: number) => {
    const next = after(at);
    return Math.min(DRIFT, Math.max(0, at - (voiced[next - 1]?.end ?? -Infinity)), (voiced[next]?.start ?? Infinity) - at);
  };
  interface Path { off: number; shift: number; start: number; before: Path | null }
  // 录音一开头就有声音，听不出是不是刚开口，所以第 0 秒不算开口的时刻。
  // 键是字幕要挪多少个 0.1 秒：挪得差不多的走法，往后也差不多，只留差得最少的，不然长对话要算很久，别人的对话也跟着停
  let paths = new Map<number, Path>([[0, { off: 0, shift: 0, start: 0, before: null }]]);
  for (const line of lines) {
    const next: typeof paths = new Map();
    for (const path of paths.values()) {
      const expected = line.start + path.shift;
      const go = (start: number, shift: number, cost: number) => {
        const off = path.off + cost + outside(line.end + shift), key = Math.round(shift * 10);
        if (off < (next.get(key)?.off ?? Infinity)) next.set(key, { off, shift, start, before: path });
      };
      go(Math.max(path.start, expected), path.shift, STAY + outside(expected));
      for (let i = after(Math.max(path.start, expected - DRIFT)); i < voiced.length && voiced[i]!.start <= expected + DRIFT; i++) {
        const { start } = voiced[i]!;
        go(start, start - line.start, Math.abs(start - expected));
      }
    }
    paths = next;
  }
  const starts: number[] = [];
  for (let path: Path | null = [...paths.values()].reduce((best, path) => path.off < best.off ? path : best); path?.before; path = path.before) starts.unshift(path.start);
  return starts;
}

/**
 * 把字幕对到录音里真正开口的那一刻。对话服务按它自己的钟给字幕计时，网络一停顿就往前跳，浏览器换算不准；
 * 录音是和录像一起录的，以它为准。找不到对应的开口（一口气说下来、中间被插了话），就沿用上一句的差值。
 */
export function alignLines(lines: Line[], silence: Record<Line['who'], Interval[]>, duration: number): Line[] {
  const clamp = (value: number) => Math.min(duration, Math.max(0, value));
  const aligned = (Object.keys(silence) as Line['who'][]).flatMap(who => {
    const voiced: Interval[] = [];
    let at = 0;
    for (const quiet of [...silence[who], { start: duration, end: duration }]) {
      if (quiet.start > at) voiced.push({ start: at, end: quiet.start });
      at = quiet.end;
    }
    const own = lines.map((line, order) => ({ line, order })).filter(({ line }) => line.who === who);
    const starts = openings(own.map(({ line }) => line), voiced).map(clamp);
    return own.map(({ line, order }, i) => {
      const start = starts[i]!;
      const expected = start + line.end - line.start;
      // 开口已经对准，收尾只差一点，差多了就是同一口气里的下一句
      const [end = expected] = voiced.map(v => v.end).filter(t => t > start && Math.abs(t - expected) <= 1)
        .sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected));
      return { order, line: { ...line, start, end: clamp(Math.max(start, Math.min(end, starts[i + 1] ?? duration))) } };
    });
  });
  // 同时开口的，照字幕原来的先后
  return aligned.sort((a, b) => a.line.start - b.line.start || a.order - b.order).map(({ line }) => line);
}
