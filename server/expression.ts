// 表情这三条由程序按画面里量到的判，不交给 AI：同样的脸，每次得分都一样，扣在哪几秒也说得清。
import { lasts, type FaceReading } from '../shared/face.ts';
import type { Check, CheckResult, Line, Verdict } from '../shared/types.ts';
import { intersect, merge, remaining, seconds, type Interval } from './intervals.ts';

/** 皱眉、撇嘴、冲着着急的顾客笑，至少持续这么多秒才算。 */
const LASTS = 2;
/** 只有一次，又不到这么多秒，算做到一半。 */
const BRIEF = 5;
/** 开口后、结束前这么多秒，算开场和送别。 */
const GREETING = 10;
/** 没抓到什么时，正脸至少看得到这么多秒才算做到；时段短的，看得到一半就行。 */
const VISIBLE = 10;

/** 每一关都有这三条，内容不能改，店长只能调分值。 */
export const faceChecks: Omit<Check, 'basis'>[] = [
  { id: 'face-calm', metric: 'face', text: '面对顾客时不皱眉、不撇嘴', points: 6, rule: null },
  { id: 'face-heated', metric: 'face', text: '顾客着急时稳得住，不皱眉也不笑', points: 5, rule: null },
  { id: 'face-greet', metric: 'face', text: '开场或送别时带着笑意', points: 4, rule: null },
];

/** heated 是顾客着急、发火的时段。同一次皱眉只在一条里扣：顾客着急时的归着急那条，其余的归平时那条。撇嘴一直归平时那条。 */
export function gradeFace(check: Check, face: FaceReading | null, heated: Interval[], lines: Line[], duration: number): CheckResult {
  const result = (grade: Verdict, at: number, reason: string, better = ''): CheckResult =>
    ({ checkId: check.id, grade, at, quote: '', reason, better, ruledByManager: false, rule: null });
  if (!face) return result('skipped', 0, '脸没拍清，没法判。');
  const hidden = (during: Interval[]) => seconds(intersect(face.faced, during)) < Math.min(seconds(during) / 2, VISIBLE);

  if (check.id === 'face-greet') {
    const first = lines.find(l => l.who === 'staff'), hello = first?.start ?? 0;
    const greeting = merge([...first ? [{ start: hello, end: Math.min(duration, hello + GREETING) }] : [], { start: Math.max(0, duration - GREETING), end: duration }]);
    const smiles = intersect(face.smiles, greeting), shown = smiles.find(s => intersect([s], face.beamed).length);
    if (shown) return result('done', shown.start, '开场或送别时笑了。');
    if (smiles[0]) return result('partial', smiles[0].start, '开场或送别时笑了，但低着头。', '抬起头，看着顾客笑。');
    if (hidden(greeting)) return result('skipped', hello, '开场和送别时大多没看着顾客，没法判。');
    const tip = '开口问好时带一点笑，送别时再笑一次。';
    return intersect(face.smiles, [{ start: hello, end: duration }]).length ? result('partial', hello, '中途笑过，开场和送别时没有。', tip) : result('missed', hello, '从开场到送别都没有笑意。', tip);
  }

  const upset = merge(heated), angry = check.id === 'face-heated';
  const calm = remaining(upset, duration), [during, rest] = angry ? [upset, calm] : [calm, upset], when = angry ? '顾客着急时' : '面对顾客时';
  const long = (spans: Interval[]) => spans.filter(s => lasts(s, LASTS));
  /** 一次皱眉跨在顾客着急前后的，两边各算各的；哪边都不够长，就整个算在占得多的那边，不能两边都漏掉。 */
  const ours = (span: Interval): Interval[] => {
    const here = intersect([span], during), there = intersect([span], rest);
    if (long(here).length || long(there).length) return long(here);
    return seconds(here) > seconds(there) || angry && seconds(here) === seconds(there) ? [span] : [];
  };
  const caught = ([['皱眉', face.frowns.flatMap(ours)], angry ? ['在笑', long(intersect(face.smiles, during))] : ['撇嘴', long(face.droops)]] as [string, Interval[]][])
    .filter(([, spans]) => spans.length);
  if (!during.length && !caught.length) return result('skipped', 0, angry ? '顾客没有着急，这条用不上。' : '顾客从头到尾都在着急，表情看下一条。');
  const all = merge(caught.flatMap(([, spans]) => spans));
  if (!all.length) return hidden(during) ? result('skipped', during[0]?.start ?? 0, angry ? '顾客着急时大多没看着顾客，没法判。' : '几乎没看着顾客，没法判。') : result('done', during[0]?.start ?? 0, `${when}神情平稳。`);
  const said = caught.map(([what, spans]) => `${what}${spans.length > 1 ? ` ${spans.length} 次，共` : ''} ${Math.round(seconds(spans))} 秒`).join('，');
  return result(all.length === 1 && !lasts(all[0]!, BRIEF) ? 'partial' : 'missed', all[0]!.start, `${when}${said}。`,
    angry ? '先收住表情，看着顾客，等对方说完再开口。' : '眉头松开，看着顾客，听到要紧处点点头。');
}
