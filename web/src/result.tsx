import { useMemo, useRef } from 'react';
import { get, send } from './api.ts';
import type { AttemptView, CheckResult } from '../../shared/types.ts';
import { SHARE } from '../../shared/score.ts';
import { Action, clock, examPath, levelPath, Link, moment, retryPath, useLoad, useTitle, verdict, Wait } from './ui.tsx';
import type { Role } from './login.tsx';
import { Focused } from './growth.tsx';
import { GuardHits, Scores, Versus } from './score.tsx';
import { whoAsks } from './saying.tsx';
import { percent, Replay } from './film.tsx';
import { Desk } from './desk.tsx';
import { lookingShare } from '../../shared/face.ts';

const times = (spans: unknown[]) => spans.length ? `${spans.length} 次` : '没有';
const film = (id: string, as: Role) => `/api/attempts/${id}/video?${whoAsks(as)}`;
const loadView = (id: string, as: Role) => () => get<AttemptView>(`/attempts/${id}?${whoAsks(as)}`);

export function Result({ id, as }: { id: string; as: Role }) {
  const view = useLoad(loadView(id, as), id, v => v.attempt.status === 'processing');
  const video = useRef<HTMLVideoElement>(null);
  useTitle(view.data ? `${view.data.title}的成绩` : '成绩');
  const v = view.data;
  const seek = (at: number) => {
    const el = video.current;
    if (!el) return;
    el.currentTime = Math.max(0, at - 1);
    void el.play();
    el.closest('.film')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const read = useMemo(() => view.data && { face: view.data.attempt.result?.face ?? null, points: view.data.face }, [view.data]);
  const marks = useMemo(() => view.data?.attempt.result?.checks.filter(c => c.grade !== 'done' && c.grade !== 'skipped').map(c => ({ at: c.at, text: c.reason })) ?? [], [view.data]);
  const back = as === 'staff' ? '/records' : '/manager/progress';
  if (!v) return <Wait error={view.error} to={back} />;
  const { attempt: a } = v;
  const again = a.mode === 'exam' ? examPath(a.levelId, a.guest !== null) : levelPath(a.levelId, a.focus), anew = a.guest ? '再换个顾客考' : '重新考试';
  if (a.status === 'processing') return <Wait text={`AI 正在看这次录像，看完会自动显示分数。录像长 ${clock(a.duration)}。`} />;
  if (a.status === 'failed' || !a.result) return <main className="page"><h1>这次打分失败了</h1><p className="lead">{a.error}</p>
    {as === 'staff' && <div className="row"><Action className="main" run={() => send('POST', `/attempts/${a.id}/regrade?${whoAsks(as)}`).then(view.reload)}>再打一次分</Action><Link to={again} className="button">{a.mode === 'exam' ? anew : '重新练一次'}</Link></div>}</main>;
  const r = a.result;
  const retry = a.mode === 'retry';
  // 丢分最多的那一条，最值得先重练
  const worst = r.checks.flatMap(x => { const c = v.checks.find(k => k.id === x.checkId)!; return x.grade === 'done' || x.grade === 'skipped' ? [] : [{ x, c, lost: c.points * (1 - SHARE[x.grade]) }]; })
    .sort((p, q) => q.lost - p.lost)[0];
  const face = r.face;
  return <Desk src={film(a.id, as)} kind="video" duration={a.duration} lines={a.lines} names={{ staff: as === 'staff' ? '你' : a.staff, customer: v.customer.name }} marks={marks} media={video} read={read!}
    numbers={face ? [['看着顾客', percent(face.looking)], ['笑', times(face.smiles)], ['皱眉', times(face.frowns)]] : []}
    before={retry && a.parentId ? { old: <Before v={v} as={as} />, now: `这一次：${brief(v, r.checks[0]!, face?.looking)}` } : null}
    title={<div className="score">{!retry && !r.guardHits.length && <div className={r.passed ? 'num' : 'num bad'}>{r.total}</div>}<div>
        <h1>{retry ? `这一段${verdict(r.checks[0]!.grade)}` : r.guardHits.length ? '碰到了硬防线，直接不及格' : r.passed ? '这次过了' : `这次没过，${v.passLine} 分及格`}</h1>
        <p className="lead">{v.customer.name}心里想：“{r.customerVoice}”</p>
        {!retry && r.guardHits.length > 0 && <p>其他检查点合计 {r.total} 分。</p>}
        {as === 'staff' && a.focus && <Focused v={v} />}
        {as === 'staff' && a.mode === 'practice' && !a.focus && worst && <div className="row"><Link className="button main" to={retryPath(a.levelId, a.id, worst.c.id)}>重练丢分最多的一段</Link><span>{worst.c.text}，在 {moment(worst.x.at)}</span></div>}
        {as === 'staff' && retry && !r.passed && <Link className="button main" to={retryPath(a.levelId, a.parentId!, a.segment!.checkId)}>再练这一段</Link>}
        {a.mode === 'exam' && <p>{a.managerConfirmed ? (as === 'staff' ? '店长已经确认通过。' : '你已经确认通过。') : r.passed ? (as === 'staff' ? '店长确认后才算通过。' : '你确认后才算通过。') : ''}</p>}
        {as === 'manager' && a.mode === 'exam' && r.passed && !a.managerConfirmed && <Action className="main" run={() => send('POST', `/attempts/${a.id}/confirm`).then(view.reload)}>确认通过</Action>}
      </div></div>}>
    {v.original && <Versus checks={v.checks} was={v.original} now={r} />}
    <GuardHits result={r} guards={v.guards} name={as === 'staff' ? '你' : a.staff} seek={seek} />
    {r.ignored.length > 0 && <section className="card"><h2>低着头又没说话</h2><div className="row">{r.ignored.map(i => <button type="button" key={i.start} onClick={() => seek(i.start)}>回放 {moment(i.start)}，{Math.round(i.end - i.start)} 秒</button>)}</div></section>}
    <Scores checks={v.checks} results={r.checks} lines={a.lines} customer={v.customer.name} seek={seek} mine={{ v, as, reload: view.reload }} />
    <section className="card"><details><summary>看完整对话</summary><ol className="lines">{a.lines.map((l, i) => <li key={i} className={l.who}><button type="button" onClick={() => seek(l.start)}>{moment(l.start)}</button><p><b>{l.who === 'staff' ? a.staff : v.customer.name}</b>{l.text}</p></li>)}</ol></details></section>
    {as === 'staff' && <div className="row"><Link to={again} className="button">{a.mode === 'exam' ? anew : '从头再练一次'}</Link></div>}
  </Desk>;
}

/** 重练前后各一句：表情说看到了什么，其余的说看着顾客的时间占多少。 */
const brief = (v: AttemptView, c: CheckResult, looking?: number | null) => verdict(c.grade)
  + (v.checks.find(x => x.id === c.checkId)?.metric === 'face' ? `，${c.reason.replace(/。$/, '')}` : typeof looking === 'number' ? `，看着顾客 ${percent(looking)}` : '');
/** 重练时，上一次的这一段放在旁边对照着看。 */
function Before({ v, as }: { v: AttemptView; as: Role }) {
  const { attempt: a } = v;
  const before = useRef<HTMLVideoElement>(null);
  const parent = useLoad(loadView(a.parentId!, as), a.parentId!);
  const old = parent.data?.attempt.result, segment = a.segment!;
  const was = old?.checks.find(c => c.checkId === segment.checkId);
  const then = old?.face && lookingShare(parent.data!.face, old.face.usual, segment.start, segment.end);
  return <figure><figcaption>上一次：{was ? brief(v, was, then) : parent.error || '正在打开'}</figcaption>
    {parent.data && <Replay src={`${film(a.parentId!, as)}#t=${Math.max(0, segment.start - 4)},${segment.end}`} view={parent.data} video={before} />}</figure>;
}
