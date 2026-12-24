// 全店该练什么，和同事们说得好的话。
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { quotes, spoken } from '../shared/lines.ts';
import type { Attempt, AttemptView, Check, Level, Line, Saying, Shown, Training, Weak } from '../shared/types.ts';
import { ApiError } from './errors.ts';
import { inForce, sameThing, takesOf } from './growth.ts';
import { shelf } from './knowledge.ts';
import { cutVoice } from './media.ts';
import type { Store } from './store.ts';

/** 碰到过的不到几个人就不列，不然等于点了名。 */
const FEWEST = 3;
export const rulesNow = (store: Store) => new Map(shelf(store).rules.map(k => [k.id, k.text]));
const checkOf = (levels: Level[], { levelId, checkId }: Pick<Saying, 'levelId' | 'checkId'>) => levels.find(l => l.id === levelId)!.checks.find(c => c.id === checkId)!;

/** 每一条有几个人碰到过、几个人没做全过、几个人最近一次还没做到。平时练习也算在内，所以只给人数。 */
export function weakSpots(attempts: Attempt[], levels: Level[], rules: Map<string, string>): (Weak & { key: string })[] {
  const about = sameThing(rules), counts = inForce(rules), all = new Map<string, { text: string; people: Set<string>; missed: Set<string>; still: Set<string> }>();
  for (const { attempt: { staff }, judged } of takesOf(attempts, levels)) {
    /** 一次里碰到同一条好几回的，有一回没做全就算没做全。 */
    const once = new Map<string, boolean>();
    for (const { check, result } of judged.filter(j => counts(j.check))) {
      const key = about(check);
      if (!all.has(key)) all.set(key, { text: rules.get(key)?.replace(/。$/, '') ?? check.text, people: new Set(), missed: new Set(), still: new Set() });
      once.set(key, (once.get(key) ?? true) && result.grade === 'done');
    }
    for (const [key, done] of once) {
      const { people, missed, still } = all.get(key)!;
      people.add(staff);
      if (done) still.delete(staff); else { missed.add(staff); still.add(staff); }
    }
  }
  return [...all].flatMap(([key, { text, people, missed, still }]) => people.size < FEWEST || !missed.size ? [] : [{ key, text, people: people.size, missed: missed.size, still: still.size }])
    .sort((a, b) => b.still - a.still || b.missed - a.missed);
}

/** 只拿给别人看的几样，是哪一次练的不说。 */
export const shown = ({ id, staff, title, text }: Saying): Shown => ({ id, staff, title, text });
export function training(store: Store): Training {
  const levels = store.list('levels'), rules = rulesNow(store), about = sameThing(rules), counts = inForce(rules);
  // 店规去掉了，按它说的好说法也先不放
  const sayings = store.list('sayings').filter(s => counts(checkOf(levels, s)));
  const all = (status: Saying['status']) => sayings.filter(s => s.status === status).map(s => { const check = checkOf(levels, s); return { ...shown(s), about: rules.get(about(check))?.replace(/。$/, '') ?? check.text }; });
  return { weak: weakSpots(store.list('attempts'), levels, rules).map(({ key: _, ...w }) => w), offered: all('offered'), kept: all('kept') };
}

/** 打分引用的那句，离它写的时间最多几秒。再远就不是那一句了。 */
const NEAR = 3;
/** 员工做到这一条时说的那句话。同样的话说过几回的，认打分时引用的那一回；对不准的、引用的是顾客的话、靠神态做到的，都没有。 */
function lineFor({ lines, result }: Attempt, check: Check) {
  const judged = result?.checks.find(r => r.checkId === check.id);
  if (judged?.grade !== 'done' || check.metric === 'face' || check.metric === 'attend' || !quotes(spoken(lines, 'staff'), judged.quote)) return null;
  const off = (l: Line) => Math.max(l.start - judged.at, judged.at - l.end, 0);
  const [line] = lines.filter(l => l.who === 'staff' && off(l) <= NEAR && (quotes(spoken([l], 'staff'), judged.quote) || quotes(spoken([{ ...l, text: judged.quote }], 'staff'), l.text))).sort((a, b) => off(a) - off(b));
  return line ?? null;
}
/** 最值得给同事听的一条：碰到过的人里一半以上漏过，这次及格了，也说好了。一次只问一条，交过就不再问，收回了可以再交。 */
function worth(store: Store, attempt: Attempt): { check: Check; line: Line } | null {
  if (attempt.mode === 'retry' || !attempt.result?.passed || store.list('sayings').some(s => s.attemptId === attempt.id && s.status !== 'withdrawn')) return null;
  const levels = store.list('levels'), rules = rulesNow(store), about = sameThing(rules), said = levels.find(l => l.id === attempt.levelId)!.checks.flatMap(check => { const line = lineFor(attempt, check); return line ? [{ check, line }] : []; });
  return weakSpots(store.list('attempts'), levels, rules).filter(w => w.missed * 2 >= w.people).flatMap(w => said.filter(x => about(x.check) === w.key))[0] ?? null;
}

/** 员工看自己的成绩时：哪一条能给同事当示范，交过的怎么样了，没做好的几条同事是怎么说的。 */
export function sharing(store: Store, attempt: Attempt): AttemptView['sharing'] {
  const levels = store.list('levels'), rules = rulesNow(store), about = sameThing(rules), counts = inForce(rules), sayings = store.list('sayings');
  const kept = sayings.filter(s => s.status === 'kept' && s.staff !== attempt.staff && counts(checkOf(levels, s)));
  const heard = levels.find(l => l.id === attempt.levelId)!.checks.flatMap(c => {
    const same = kept.filter(s => about(checkOf(levels, s)) === about(c));
    const best = same.find(s => s.levelId === attempt.levelId) ?? same[0];
    return best && attempt.result?.checks.some(r => r.checkId === c.id && (r.grade === 'partial' || r.grade === 'missed')) ? [[c.id, shown(best)] as const] : [];
  });
  const best = worth(store, attempt), mine = sayings.find(s => s.attemptId === attempt.id && s.status !== 'withdrawn');
  return { can: best && { checkId: best.check.id, text: best.line.text }, given: mine ? { checkId: mine.checkId, status: mine.status } : null, heard: Object.fromEntries(heard) };
}

export const voiceOf = (store: Store, { attemptId, id }: Saying) => join(store.dir, attemptId, `saying-${id}.mp3`);

/** 剪哪一段：前后各留一点，不切掉字头字尾，但不带进他前后说的别的话，那些他没同意给人听。 */
export function clipOf(lines: Line[], line: Line) {
  const others = lines.filter(l => l.who === 'staff' && l !== line);
  return {
    start: Math.max(0, line.start - 0.2, ...others.filter(l => l.start < line.start).map(l => l.end)),
    end: Math.min(line.end + 0.3, ...others.filter(l => l.start > line.start).map(l => l.start)),
  };
}
/** 能交的那一条，和它的原声。 */
export async function preview(store: Store, attempt: Attempt, checkId: string) {
  const best = worth(store, attempt);
  if (best?.check.id !== checkId) throw new ApiError(409, '这一条现在不用交，请刷新页面看看。');
  const { start, end } = clipOf(attempt.lines, best.line);
  return { text: best.line.text, voice: await cutVoice(join(store.dir, attempt.id), start, end) };
}
/** 本人看过、听过，同意了才交。text 是他看到的那句，和要交的对不上就不交。 */
export async function offer(store: Store, attempt: Attempt, checkId: string, text: string): Promise<Saying> {
  const { title } = store.get('levels', attempt.levelId), { voice } = await preview(store, attempt, checkId);
  const saying: Saying = { id: randomUUID(), attemptId: attempt.id, levelId: attempt.levelId, checkId, staff: attempt.staff, title, text, status: 'offered', createdAt: new Date().toISOString() }, file = voiceOf(store, saying);
  await writeFile(file, voice);
  try {
    return store.transaction(() => {
      const now = worth(store, attempt);
      if (now?.check.id !== checkId || now.line.text !== text) throw new ApiError(409, '这一条变过了，请刷新页面看看。');
      return store.save('sayings', saying);
    });
  } catch (error) {
    await rm(file, { force: true });
    throw error;
  }
}

/** 店长收下、不用，或者本人收回。不再给别人听的，剪出来的声音一起删掉。 */
export async function settle(store: Store, id: string, status: 'kept' | 'declined' | 'withdrawn'): Promise<Saying> {
  const saying = store.transaction(() => {
    const now = store.get('sayings', id);
    if (now.status !== 'offered' && (now.status !== 'kept' || status === 'kept')) throw new ApiError(409, '这句话已经处理过了，请刷新页面看看。');
    return store.save('sayings', { ...now, status });
  });
  if (status !== 'kept') await rm(voiceOf(store, saying), { force: true });
  return saying;
}
