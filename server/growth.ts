import { tally } from '../shared/score.ts';
import { ABILITIES, ABILITY_OF, type Ability, type Attempt, type Check, type CheckResult, type Grade, type Growth, type Level, type Saying, type Topic } from '../shared/types.ts';

/** 完整练够几次才画图，也是“最近几次”的几次。少了说不准。 */
const ENOUGH = 3;
interface Judged { check: Check; result: CheckResult & { grade: Grade } }
interface Take { attempt: Attempt; level: Level; judged: Judged[] }

/** 这几次合起来，做到满分的百分之几。 */
function rate(takes: Take[]) {
  const sums = takes.map(({ judged }) => tally(judged.map(j => j.check), judged.map(j => j.result)));
  return Math.round(sums.reduce((n, s) => n + s.got, 0) * 100 / sums.reduce((n, s) => n + s.full, 0));
}

/** 打过分的练习和考试，从早到晚。重练只练没做好的那一小段，算进来分数会虚高，所以不算；没法判的也不算。 */
export const takesOf = (attempts: Attempt[], levels: Level[]) => attempts.filter(a => a.mode !== 'retry' && a.result).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((attempt): Take => {
  const level = levels.find(l => l.id === attempt.levelId)!;
  return { attempt, level, judged: level.checks.filter(c => c.points > 0).flatMap(check => {
    const result = attempt.result!.checks.find(r => r.checkId === check.id);
    return result && result.grade !== 'skipped' ? [{ check, result: result as Judged['result'] }] : [];
  }) };
});
/** 是不是同一件事：同一条店规在不同案例里写法不一样，按店规认；没有店规的、店规已经去掉的，按写的字认。 */
export const sameThing = (rules: Map<string, string>) => (c: Check) => c.rule !== null && rules.has(c.rule) ? c.rule : c.text;

/** 还算不算分。对应的店规去掉了就不算，也就不用再练、再教。 */
export const inForce = (rules: Map<string, string>) => (c: Check) => c.rule === null || rules.has(c.rule);

/** 把一次次的打分攒成能力图。rules 是现在还有效的店规，编号对应内容；kept 是能给全店听的好说法，called 给出那一次叫什么。 */
export function growth(attempts: Attempt[], levels: Level[], rules: Map<string, string>, kept: Saying[] = [], called = (_: Attempt, level: Level) => level.title): Growth {
  const takes = takesOf(attempts, levels);
  const count = takes.length;
  const waiting = attempts.some(a => a.status === 'processing' && a.mode !== 'retry');
  if (count < ENOUGH) return { count, enough: ENOUGH, waiting, abilities: [], topics: [] };
  /** 只留下判到了这几条的那几次。 */
  const only = (keep: (c: Check) => boolean) => takes.map(t => ({ ...t, judged: t.judged.filter(j => keep(j.check)) })).filter(t => t.judged.length);

  const abilities = (Object.keys(ABILITIES) as Ability[]).flatMap(ability => {
    const own = only(c => ABILITY_OF[c.metric] === ability), recent = own.slice(-ENOUGH);
    if (!own.length) return [];
    const all = recent.flatMap(t => t.judged), slips = recent.toReversed().flatMap(({ attempt, level, judged }) => judged.filter(j => j.result.grade !== 'done')
      .map(({ check, result }) => ({ attemptId: attempt.id, title: called(attempt, level), createdAt: attempt.createdAt, text: check.text, grade: result.grade, quote: result.quote, reason: result.reason })));
    return [{ ability, first: rate(own.slice(0, 1)), recent: rate(recent), takes: recent.length, judged: all.length, done: all.length - slips.length, slips }];
  });

  const about = sameThing(rules), counts = inForce(rules);
  const spot = (level: Level, check: Check) => ({ levelId: level.id, checkId: check.id, title: level.title });
  const lastAt = (id: string) => takes.findLast(t => t.level.id === id)?.attempt.createdAt ?? '';
  const topics = [...new Set(takes.flatMap(t => t.judged.filter(j => counts(j.check)).map(j => about(j.check))))].flatMap(kind => {
    const met = only(c => counts(c) && about(c) === kind), lost = met.filter(t => t.judged.some(j => j.result.grade !== 'done')), failed = lost.at(-1);
    if (!failed) return [];
    const { check } = failed.judged.find(j => j.result.grade !== 'done')!, since = met.slice(met.indexOf(failed) + 1);
    const spots = levels.filter(l => l.status === 'published').flatMap(l => l.checks.filter(c => c.points > 0 && counts(c) && about(c) === kind).map(c => spot(l, c)));
    const home = since.some(t => t.level === failed.level), away = since.some(t => t.level !== failed.level);
    // 还要去验证的另一关，先挑最久没练的
    const [to = null] = away ? [] : spots.filter(s => s.levelId !== failed.level.id).sort((a, b) => lastAt(a.levelId).localeCompare(lastAt(b.levelId)));
    // 光在原来那一关做到，可能只是记住了怎么答；光在别的关做到，原来那种情形还是没补上。两样都有才算学会
    const next = home && to ? { stage: 'again' as const, to } : { stage: !home ? 'todo' as const : away ? 'learned' as const : 'only' as const, to };
    const topic: Topic = { text: rules.get(about(check))?.replace(/。$/, '') ?? check.text, met: met.length, lost: lost.length, from: spot(failed.level, check), spots, saying: null, ...next };
    // 同事在接下来要练的那一关说的最合适，没有就听别的关的
    const here = topic.stage === 'again' ? topic.to.levelId : topic.from.levelId, same = kept.filter(s => s.staff !== failed.attempt.staff && spots.some(x => x.levelId === s.levelId && x.checkId === s.checkId));
    const said = same.find(s => s.levelId === here) ?? same[0];
    if (said) topic.saying = { id: said.id, staff: said.staff, title: said.title, text: said.text };
    return [{ topic, at: met.at(-1)!.attempt.createdAt, points: check.points }];
  }).sort((a, b) => b.topic.lost - a.topic.lost || b.at.localeCompare(a.at) || b.points - a.points).map(x => x.topic);
  return { count, enough: ENOUGH, waiting, abilities, topics };
}
