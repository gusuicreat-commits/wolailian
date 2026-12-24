import { get } from './api.ts';
import type { StaffLevel, Taken } from '../../shared/types.ts';
import { GrowthChart, loadMine, Today } from './growth.tsx';
import { staffName } from './login.tsx';
import { day, examPath, levelPath, origin, verdict, Link, useGo, useLoad, useTitle, Wait } from './ui.tsx';

const MODE = { practice: '练习', exam: '考试', retry: '重练' } as const;

/** 登录后先看到今天该练哪一条和自己的能力图，也可以自己挑案例。 */
export function Practice() {
  const go = useGo();
  useTitle('练习');
  const levels = useLoad(() => get<StaffLevel[]>('/staff/levels'), 'levels'), mine = useLoad(loadMine, staffName(), x => x.waiting), g = mine.data;
  if (!levels.data || (!g && !mine.error)) return <main className="page"><Wait error={levels.error} /></main>;
  const drawn = !!g && g.count >= g.enough;
  return <main className="page">{drawn && <><section><Today g={g} /></section><section><h2>我的能力图</h2><GrowthChart g={g} /></section></>}<section>
    {drawn ? <h2>自己选案例</h2> : <><h1>选择案例</h1>{g ? <GrowthChart g={g} /> : <Wait error={mine.error} />}</>}
    {!levels.data.length ? <p className="empty">店长还没安排练习，晚点再来。</p> :
      <ul className="levels">{levels.data.map(l => <li key={l.id}>
        <div className="origin">{origin(l).map(x => <span key={x}>{x}</span>)}</div>
        <div className="stack"><h3 className="name">{l.title}</h3><p>{l.brief}</p>{l.story && <><h4>失败经过</h4><p>{l.story}</p></>}</div>
        <div className="row"><button type="button" className="main" onClick={() => go(levelPath(l.id))}>开始练</button><button type="button" onClick={() => go(examPath(l.id))}>参加考试</button><button type="button" onClick={() => go(examPath(l.id, true))}>换个顾客考</button></div>
      </li>)}</ul>}
  </section></main>;
}

export function Records() {
  useTitle('我的记录');
  const name = staffName();
  const mine = useLoad(() => get<Taken[]>(`/staff/attempts?as=staff&staff=${encodeURIComponent(name)}`), name, a => a.some(x => x.status === 'processing'));
  if (!mine.data) return <main className="page"><section><h1>我的记录</h1><Wait error={mine.error} /></section></main>;
  if (!mine.data.length) return <main className="page"><section><h1>我的记录</h1><p className="empty">还没练过。练习的录像和分数只有你自己能看到。</p></section></main>;
  return <main className="page"><section><h1>我的记录</h1>
      <ul className="rows">{mine.data.map(a => <li key={a.id}><Link to={`/attempt/${a.id}`}>
        <b>{a.title}</b><span className="keep">{a.focus ? '专练' : a.guest ? '换个顾客考' : MODE[a.mode]}</span><span>{day(a.createdAt)}</span>
        <strong>{a.status === 'processing' ? '正在打分' : a.status === 'failed' ? '打分失败' : a.mode === 'retry' ? verdict(a.result!.checks[0]!.grade) : a.result?.guardHits.length ? '碰到硬防线' : `${a.result?.total} 分`}</strong>
      </Link></li>)}</ul></section>
  </main>;
}
