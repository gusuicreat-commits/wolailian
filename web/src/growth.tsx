import { get } from './api.ts';
import { ABILITIES, STAGE, type AttemptView, type Growth, type Spot, type Topic } from '../../shared/types.ts';
import { staffName } from './login.tsx';
import { Heard } from './saying.tsx';
import { day, GRADE, levelPath, Link, useLoad, Wait } from './ui.tsx';

/** 自己的能力图和要补的几条。 */
export const loadMine = () => get<Growth>(`/staff/growth?as=staff&staff=${encodeURIComponent(staffName())}`);
/** 接下来练哪一条，在哪一关练。都补上了是 undefined。 */
export const upNext = (g: Growth) => g.topics.find(t => t.stage === 'todo' || t.stage === 'again');
export const where = (t: Topic): Spot => t.stage === 'again' ? t.to : t.from;
/** 某一关的某个检查点，是要补的哪一条。 */
export const topicOf = (g: Growth, levelId: string, checkId: string | null) => g.topics.find(t => t.spots.some(s => s.levelId === levelId && s.checkId === checkId));
export const missed = ({ met, lost }: Topic) => lost < met ? `${met} 次里有 ${lost} 次没做全` : met > 1 ? `碰到 ${met} 次，都没做全` : '碰到 1 次，没做全';

/** 今天先练哪一条。先在没做好的那一关做到，再换个案例做到，才算学会。 */
export function Today({ g }: { g: Growth }) {
  const t = upNext(g), left = g.topics.filter(x => x.stage === 'todo' || x.stage === 'again').length, learned = g.topics.filter(x => x.stage === 'learned').length;
  return <>
    {t ? <><h1>今天先练这一条</h1><div className="today">
      <div><h2>{t.text}</h2><p>{missed(t)}，最近一次是“{t.from.title}”。</p>
        <ol><li className={t.stage === 'again' ? 'over' : 'on'}>在“{t.from.title}”里做到</li>{t.to && <li className={t.stage === 'again' ? 'on' : ''}>换成“{t.to.title}”再做到一次，才算学会</li>}</ol>{t.saying && <Heard s={t.saying} />}</div>
      <Link className="button main" to={levelPath(where(t).levelId, where(t).checkId)}>开始专练</Link></div></>
      : <h1>{g.topics.length ? '漏过的都补上了' : '每一条都做到了'}</h1>}
    {g.topics.length > 0 && <details className="topics"><summary>{left ? `还有 ${left} 条要补` : '看每一条'}{learned > 0 && `，已经学会 ${learned} 条`}</summary>
      <ul>{g.topics.map(x => <li key={x.text}><b>{x.text}</b><span className={x.stage}>{STAGE[x.stage]}</span></li>)}</ul></details>}
  </>;
}

/** 专门练完一条，看过没过，接下来练什么。练的是哪一条照当时的写，接下来练什么按现在的情况说。 */
export function Focused({ v: { attempt: a, checks } }: { v: AttemptView }) {
  const { data: g, error } = useLoad(loadMine, a.id), asked = checks.find(c => c.id === a.focus)!;
  // 同一条店规在这一关拆成几个检查点的，几个都做到才算做到，和“要补哪几条”算得一样
  const same = checks.filter(c => c === asked || (asked.rule !== null && c.rule === asked.rule)).flatMap(c => { const x = a.result!.checks.find(r => r.checkId === c.id)!; return c.points > 0 && x.grade !== 'skipped' ? [{ ...x, text: c.text }] : []; });
  const lost = same.filter(x => x.grade !== 'done'), grade = !same.length ? 'skipped' : !lost.length ? 'done' : same.every(x => x.grade === 'missed') ? 'missed' : 'partial';
  const text = same[0]?.rule?.text.replace(/。$/, '') ?? asked.text;
  if (!g || error) return <Wait error={error} />;
  const t = topicOf(g, a.levelId, a.focus), next = upNext(g);
  if (grade !== 'done') return <><p><b>专门练的这一条，{grade === 'skipped' ? '这次没碰上，没法判' : GRADE[grade]}</b>：{text}</p>{same.length > 1 && <p>还差：{lost.map(x => x.text).join('；')}</p>}<Link className="button main" to={levelPath(a.levelId, a.focus)}>再专练一次</Link></>;
  return <><p><b>{t?.stage === 'learned' ? '换了案例也做到了，学会了' : '专门练的这一条，做到了'}</b>：{text}</p>
    {t?.stage === 'only' && <p>现在没有别的案例能再验证，有了新案例会接着安排。</p>}
    {next && <div className="row"><Link className="button main" to={levelPath(where(next).levelId, where(next).checkId)}>{next !== t ? '练下一条' : next.stage === 'again' ? '换个案例再练' : '接着练这一条'}</Link><span>{next !== t ? next.text : next.stage === 'again' ? `换成“${next.to.title}”再做到一次，才算学会` : `在“${next.from.title}”里最近一次还没做到`}</span></div>}</>;
}

/** 一个人的能力图。name 是店长看的那个员工，员工看自己的不用写。 */
export function GrowthChart({ g, name }: { g: Growth; name?: string }) {
  if (g.count < g.enough) return <p className="empty">{name ? `考够 ${g.enough} 次，这里会画出${name}的能力图。现在考了 ${g.count} 次。` : `完整练够 ${g.enough} 次，这里会画出你的能力图，再按你的短处安排练习。现在练了 ${g.count} 次。`}</p>;
  const { abilities } = g, last = (takes = g.enough) => takes < g.enough ? `判到这一项的 ${takes} 次` : `最近 ${g.enough} 次`;
  return <div className="growth">
    <figure>
      {abilities.length > 2 && <Radar abilities={abilities} />}
      <figcaption><span className="was">第一次</span><span className="now-line">{last()}</span></figcaption>
    </figure>
    <div>{abilities.map(a => <details key={a.ability}>
      <summary><b>{ABILITIES[a.ability]}</b><span>{a.first} → <strong>{a.recent}</strong></span><span>{a.slips[0]?.reason ?? `${last(a.takes)}都做到了`}</span></summary>
      <p>{last(a.takes)}判了 {a.judged} 条，做到 {a.done} 条。{a.slips.length > 0 && '没做全的是：'}</p>
      <ul>{a.slips.map(s => <li key={s.attemptId + s.text}><p><b>{s.text}</b>，{GRADE[s.grade]}。{s.quote && `“${s.quote}” `}{s.reason}</p>
        <Link className="quiet" to={`${name ? '/manager' : ''}/attempt/${s.attemptId}`}>{day(s.createdAt)}，{s.title}</Link></li>)}</ul>
    </details>)}</div>
  </div>;
}

const R = 110, CX = 190, CY = 150;
function Radar({ abilities }: { abilities: Growth['abilities'] }) {
  const at = (i: number, share: number) => { const turn = 2 * Math.PI * i / abilities.length; return [CX + Math.sin(turn) * R * share, CY - Math.cos(turn) * R * share] as const; };
  const ring = (share: (a: Growth['abilities'][number]) => number) => abilities.map((a, i) => at(i, share(a)).map(n => n.toFixed(1)).join()).join(' ');
  return <svg className="radar" viewBox="0 0 380 290" role="img" aria-label={abilities.map(a => `${ABILITIES[a.ability]}从 ${a.first} 到 ${a.recent}`).join('，')}>
    {[1, 0.5].map(s => <polygon key={s} points={ring(() => s)} />)}
    {abilities.map((a, i) => { const [x, y] = at(i, 1); return <line key={a.ability} x1={CX} y1={CY} x2={x} y2={y} />; })}
    <polygon className="first" points={ring(a => a.first / 100)} />
    <polygon className="recent" points={ring(a => a.recent / 100)} />
    {abilities.map((a, i) => { const [x, y] = at(i, a.recent / 100), [tx, ty] = at(i, 1.12), side = Math.round((tx - CX) / 10);
      return <g key={a.ability}><circle cx={x} cy={y} r={5} /><text x={tx} y={ty + (ty > CY + 40 ? 14 : ty < CY - 40 ? -2 : 5)} textAnchor={side > 0 ? 'start' : side < 0 ? 'end' : 'middle'}>{ABILITIES[a.ability]}</text></g>; })}
  </svg>;
}
