// 店长看全店该练什么，拿同事说得好的话来教。
import { get, send } from './api.ts';
import type { Shown, Training, Weak } from '../../shared/types.ts';
import { play, whoAsks } from './saying.tsx';
import { Action, Cells, useLoad, useTitle, Wait } from './ui.tsx';

const count = ({ people, missed }: Weak) => `${people} 个人碰到过，${missed === people ? '每个人都' : `${missed} 个人`}漏过`;
const left = ({ people, still }: Weak) => !still ? '现在都做到了' : still === people ? '到现在还没人做到' : `${still} 人还没做到`;
const Hear = ({ s }: { s: Shown }) => <Action run={() => play(`/sayings/${s.id}/voice?${whoAsks('manager')}`, '原声')} busyText="正在准备">听原声</Action>;

/** 先列最要紧的几条，其余收起来。 */
const SHOWN = 6;
export function TrainingPage() {
  useTitle('培训');
  const { data, error, reload } = useLoad(() => get<Training>('/training'), 't');
  if (!data) return <main className="page"><Wait error={error} /></main>;
  const { weak: [first, ...rest], offered, kept } = data, more = rest.slice(SHOWN);
  const settle = (id: string, how: 'keep' | 'decline') => send('POST', `/sayings/${id}/${how}`, {}).then(reload);
  const drop = async (id: string, staff: string) => { if (confirm(`不再给大家听${staff}这句话，确定吗？`)) await settle(id, 'decline'); };
  // 等他确认的先放上来；没有就放正好教第一条的，再没有就放最近收下的
  const said = first && (offered[0] ?? kept.find(s => s.about === first.text) ?? kept[0]), waiting = (s: Shown) => offered.some(x => x.id === s.id);
  const others = [...offered, ...kept].filter(s => s !== said);
  const decide = (s: Shown) => <><Action className="main" run={() => settle(s.id, 'keep')}>给全店听</Action><Hear s={s} /><Action className="quiet" run={() => settle(s.id, 'decline')}>这句不用</Action></>;
  const undo = (s: Shown) => <Action className="quiet" run={() => drop(s.id, s.staff)}>不再给大家听</Action>;
  const list = (all: Weak[]) => <ul className="weak">{all.map(w => <li key={w.text}><b>{w.text}</b><Cells total={w.people} on={w.still} /><span>{w.people} 人碰到，{w.missed} 人漏过，{left(w)}</span></li>)}</ul>;
  return <main className="page">
    <section>{first ? <><h1>下次培训讲什么？</h1><div className={said ? 'duel' : 'duel alone'}>
      <div><h2>没做好的，先讲</h2><h3>{first.text}</h3><dl><dt>员工</dt><dd><Cells total={first.people} on={first.still} /></dd></dl><p>{count(first)}。{first.still === first.people && '先看看是不是要求没讲清楚。'}</p><strong>{left(first)}</strong></div>
      {said && <div className="lesson"><h2>说得好的，拿来教</h2><h3>{said.about}</h3><p><small>{said.staff}在“{said.title}”里这样说</small>“{said.text}”</p><div className="row">{waiting(said) ? decide(said) : <><Hear s={said} />{undo(said)}</>}</div></div>}</div></>
      : <><h1>还看不出该讲什么</h1><p>同一条有 3 个人碰到过，这里就会写有几个人没做好。</p></>}</section>
    <div className="shelves">{rest.length > 0 && <section className="shelf"><h2>接着讲这些</h2><p>平时练习和考试都算，只写人数，不写名字。</p>
      {list(rest.slice(0, SHOWN))}{more.length > 0 && <details><summary>其余 {more.length} 条</summary>{list(more)}</details>}</section>}
    {others.length > 0 && <section className="shelf"><h2>大家说得好的话</h2><p>员工自己愿意交的，你点头了全店才能听到。</p>
      <ul className="lessons">{others.map(s => <li key={s.id}><p>{s.about}</p><b>“{s.text}”</b><footer>{waiting(s) ? <div className="row">{decide(s)}</div> : <><p>{s.staff}</p><div className="row"><div className="tools">{undo(s)}</div><Hear s={s} /></div></>}</footer></li>)}</ul></section>}</div>
  </main>;
}
