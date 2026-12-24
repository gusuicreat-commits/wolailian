import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { LOOKS, METRICS, type Check, type Fact, type Finding, type Judged, type Level, type Metric, type StaffLevel } from '../shared/types.ts';
import { ApiError } from './errors.ts';
import { faceChecks } from './expression.ts';
import { cite, numbered, type Shelf } from './knowledge.ts';
import { basis, commonGuards, metricPoints } from './rules.ts';
import type { draft, editLevel } from './schemas.ts';

function validate(level: Level, status: 400 | 502): Level {
  function invalid(message: string): never {
    if (status === 502) throw new ApiError(502, '这次没能生成关卡草稿，请稍后重新提交材料。', message);
    throw new ApiError(400, message);
  }
  if (LOOKS[level.customer.look!].scene !== level.scene) {
    invalid('顾客形象与场景不符，请重新选择形象。');
  }
  for (const key of ['facts', 'checks', 'guards'] as const) {
    const items = level[key];
    if (new Set(items.map(item => item.id)).size !== items.length) {
      if (status === 502) invalid(`${key} 中出现重复 id，请确保每项 id 唯一，防线避开通用防线的编号`);
      invalid('关卡里有重复的项目，请重新打开草稿后再试。');
    }
  }
  if (level.checks.reduce((sum, check) => sum + check.points, 0) !== 100) {
    invalid('各项分值加起来不是 100 分，请调整分值。');
  }
  return level;
}

const withBasis = (check: Omit<Check, 'basis'>): Check => ({ ...check, basis: basis[check.metric] });
/** 引用套餐资料的，数字只留在知识库里，这里不存第二份。 */
const once = (fact: Fact): Fact => fact.plan ? { ...fact, value: null, heard: false } : fact;

/** 店规比 AI 自己写的那条重一倍。 */
const RULE_WEIGHT = 2;
/** 哪几项除了店规，还要写一条这件事特有的。 */
const OWN: Metric[] = ['solve', 'hear'];
/**
 * 检查点怎么定：一条店规只出一条，写法照店规原文，归哪一项照以前的关卡，分值按固定办法分。
 * AI 只挑用得上哪几条、补店规管不到的，不然同一段录像每次出的检查点都不一样，分数就跟着变。
 */
export function steadyChecks({ checks, applies }: Pick<z.infer<typeof draft>, 'checks' | 'applies'>, rules: Shelf['rules'], filed: Map<string, Judged>): Omit<Check, 'basis'>[] {
  const redo = (why: string): never => { throw new ApiError(502, '这次没能生成关卡草稿，请稍后重新提交材料。', why); };
  const same = (a: number[], b: number[]) => a.length === b.length && new Set(a).size === a.length && a.every(n => b.includes(n));
  if (!same(applies.map(a => a.no), rules.map(r => r.no!))) redo('applies 要把 rules 里每一条都写到，各写一次');
  if (!same(checks.flatMap(c => c.rule ?? []), applies.filter(a => a.applies).map(a => a.no))) redo('applies 为 true 的店规，每条在 checks 里恰好出一条，为 false 的不出');
  const all = checks.map((c, i) => {
    const rule = numbered(rules, c.rule, `checks.${i}.rule`);
    return rule ? { ...c, rule: rule.id, cue: c.text, text: rule.text.replace(/。$/, ''), metric: filed.get(rule.id) ?? c.metric } : { ...c, rule: null };
  });
  const kept = all.filter(c => c.rule || OWN.includes(c.metric) || !all.some(o => o.rule && o.metric === c.metric));
  return (Object.keys(metricPoints) as Judged[]).flatMap(metric => {
    // 按店规编号排，除不尽的零头才总给同一条
    const order = (c: { rule: string | null }) => rules.find(r => r.id === c.rule)?.no ?? Infinity;
    const mine = kept.filter(c => c.metric === metric).sort((a, b) => order(a) === order(b) ? 0 : order(a) - order(b)), own = mine.filter(c => !c.rule).length;
    if (own > 1) redo(`${metric} 里 rule 为 null 的检查点最多一条`);
    if (!own && (OWN.includes(metric) || !mine.length)) redo(`${metric} 还要写一条 rule 为 null 的检查点`);
    let points: number[];
    // 店规太多、分不到 1 分的，编号靠后的不列，免得有不算分的检查点
    while ((points = share(mine.map(c => c.rule ? RULE_WEIGHT : 1), metricPoints[metric])).includes(0)) mine.splice(mine.findLastIndex(c => c.rule), 1);
    return mine.map((c, i) => ({ ...c, points: points[i]! }));
  });
}
/** 每条店规在以前的关卡里归哪一项，以最早的为准。 */
export const filedUnder = (levels: Level[]) => new Map(levels.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
  .flatMap(l => l.checks.flatMap(c => c.rule && c.metric !== 'face' ? [[c.rule, c.metric] as const] : [])));

export function createLevel(
  input: Omit<z.infer<typeof draft>, 'checks' | 'applies'>, checks: Omit<Check, 'basis'>[], scene: Level['scene'], source: Level['source'], materialId: string | null, { plans }: Shelf,
): Level {
  return validate({
    id: randomUUID(), title: input.title, scene, brief: input.brief, story: input.story, status: 'draft', source, materialId,
    customer: input.customer,
    facts: input.facts.map((f, i) => once({ ...f, heard: f.heard && f.value !== null && ['video', 'audio'].includes(source), plan: numbered(plans, f.plan, `facts.${i}.plan`)?.id ?? null })),
    checks: [...checks, ...faceChecks].map(withBasis),
    guards: [...commonGuards, ...input.guards.map(g => ({ ...g, common: false, enabled: false, basis: '' }))],
    createdAt: new Date().toISOString(), publishedAt: null, version: 1,
  }, 502);
}

function current(level: Level, version: number) {
  if (level.version !== version) throw new ApiError(409, '这份草稿在别的页面改过了。请刷新页面，看过最新内容再改。');
}

export function updateLevel(level: Level, edits: z.infer<typeof editLevel>, { plans, rules }: Shelf): Level {
  if (level.status !== 'draft') throw new ApiError(409, '这关已经发布，只能修改还没发布的草稿。');
  current(level, edits.version);
  const guards = edits.guards ?? level.guards;
  if (guards.filter(g => g.common).length !== commonGuards.length ||
      !commonGuards.every(rule => guards.some(g =>
        g.id === rule.id && g.text === rule.text && g.common && g.enabled))) {
    throw new ApiError(400, '请保留并开启全部通用防线，只调整本关防线。');
  }
  const checks = edits.checks ?? level.checks;
  if (checks.filter(c => c.metric === 'face').length !== faceChecks.length ||
      !faceChecks.every(rule => checks.some(c => c.id === rule.id && c.text === rule.text && c.metric === 'face'))) {
    throw new ApiError(400, '表情这三条每一关都一样，不能改写或增减，只能调分值。');
  }
  // 店长换过店规的，原来给 AI 顾客的情形就对不上了。留成空的，专练时什么都不告诉它；不能去掉，不然会拿店规原文顶上
  const cueOf = (c: Check) => { const old = level.checks.find(o => o.id === c.id); return old?.cue === undefined || old.rule === c.rule ? old?.cue : ''; };
  const facts = edits.facts ?? level.facts;
  // 原来对应的店规去掉了的，先让他存着，发布时再拦
  const known = (c: Check) => !c.rule || rules.some(r => r.id === c.rule) || level.checks.some(o => o.id === c.id && o.rule === c.rule);
  if (facts.some(f => f.plan && !plans.some(p => p.id === f.plan)) || !checks.every(known)) {
    throw new ApiError(409, '知识库刚刚改过，请刷新页面，重新选店规和套餐资料。');
  }
  return validate({
    ...level, ...edits, version: level.version + 1,
    facts: facts.map(once), checks: checks.map(({ cue: _, ...c }) => { const cue = cueOf(c); return withBasis(cue === undefined ? c : { ...c, cue }); }),
    guards: guards.map(g => commonGuards.find(rule => rule.id === g.id) ?? { ...g, basis: '' }),
  }, 400);
}

export function publish(level: Level, version: number, { rules }: Shelf): Level {
  if (level.status !== 'draft') throw new ApiError(409, '这关已经发布，不用再发布一次。');
  current(level, version);
  const missing = level.facts.filter(f => !f.plan && !f.value?.trim()).map(f => f.label);
  if (missing.length) throw new ApiError(409, `请先补齐业务资料：${missing.join('、')}`);
  // 写的还是那条不要了的规矩，发布出去会照着扣分。换一条还是不考了，由店长定
  const gone = level.checks.filter(c => c.rule && !rules.some(r => r.id === c.rule)).map(c => `“${c.text}”`);
  if (gone.length) throw new ApiError(409, `${gone.join('、')}对应的店规已经去掉了，请换一条，或者去掉这个检查点。`);
  return { ...level, status: 'published', publishedAt: new Date().toISOString() };
}

export function staffLevel(level: Level): StaffLevel {
  const { id, title, scene, brief, story, source, createdAt, facts, customer: { name } } = level;
  return { id, title, scene, brief, story, source, createdAt, customer: { name }, facts };
}

export function findingBasis({ rule, wrong, ...finding }: Omit<Finding, 'basis' | 'rule' | 'wrong'> & { rule: number | null; wrong: { said: string; plan: number } | null }, { plans, rules }: Shelf, i: number): Finding {
  const plan = wrong && numbered(plans, wrong.plan, `findings.${i}.wrong.plan`);
  return { ...finding, basis: basis[finding.metric], rule: cite(numbered(rules, rule, `findings.${i}.rule`)), wrong: plan ? { said: wrong!.said, label: plan.label, text: plan.text } : null };
}

/** 以前的关卡没有对应店规，也没有引用套餐资料。 */
export const withoutBooks = (level: Level): Level => ({
  ...level, facts: level.facts.map(f => ({ ...f, plan: f.plan ?? null, heard: f.heard ?? false })), checks: level.checks.map(c => withBasis({ ...c, rule: c.rule ?? null })),
  guards: level.guards.map(g => ({ ...g, basis: commonGuards.find(rule => rule.id === g.id)?.basis ?? '' })),
});

/** 把 total 分按比例分成整数，零头给最该进位的。 */
function share(weights: number[], total: number): number[] {
  const all = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map(w => all && w * total / all), parts = exact.map(Math.floor);
  const order = exact.map((v, i) => ({ i, left: v - parts[i]! })).sort((a, b) => b.left - a.left || a.i - b.i);
  for (const { i } of order.slice(0, total - parts.reduce((a, b) => a + b, 0))) parts[i]!++;
  return parts;
}
/** 加上表情之前，各项一共多少分。 */
const before: Record<Judged, number> = { solve: 30, clear: 25, hear: 20, attend: 10, tone: 15 };
/** 以前的关卡没有表情这一项：原来的检查点按新旧分值换算，空出来的 15 分给表情。 */
export function addFace(level: Level): Level {
  const metrics = (Object.keys(METRICS) as Metric[]).filter(m => m !== 'face');
  const of = (m: Judged) => level.checks.filter(c => c.metric === m);
  const face = faceChecks.reduce((sum, c) => sum + c.points, 0);
  const totals = share(metrics.map(m => of(m).reduce((sum, c) => sum + c.points, 0) * metricPoints[m] / before[m]), 100 - face);
  const points = new Map(metrics.flatMap((m, k) => { const parts = share(of(m).map(c => c.points), totals[k]!); return of(m).map((c, i) => [c.id, parts[i]!]); }));
  // 店长以前自己加的检查点，编号要是和表情的撞了，换一个
  const taken = new Set(faceChecks.map(c => c.id)), checks = level.checks.map(c => ({ ...c, id: taken.has(c.id) ? randomUUID() : c.id, points: points.get(c.id)! }));
  return { ...level, version: (level.version ?? 0) + 1, checks: [...checks, ...faceChecks.map(withBasis)] };
}
