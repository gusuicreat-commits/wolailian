// 每一项得几分、扣在哪。员工的成绩和店里那段录像都用它。
import { useState } from 'react';
import { METRICS, type AttemptResult, type AttemptView, type Check, type CheckResult, type Guard, type Line, type Metric } from '../../shared/types.ts';
import { quotes, spoken } from '../../shared/lines.ts';
import { tally } from '../../shared/score.ts';
import { send } from './api.ts';
import { type Role, staffName } from './login.tsx';
import { Give, Heard, play, whoAsks } from './saying.tsx';
import { Action, Basis, Fields, GRADE, Link, moment, retryPath, verdict } from './ui.tsx';

const endless = (quote: string) => quote.replace(/[。，；、]$/, '');
const METRIC = Object.keys(METRICS) as Metric[];
type Seek = (at: number) => void;

export function GuardHits({ result, guards, name, seek }: { result: AttemptResult; guards: Guard[]; name: string; seek: Seek }) {
  return result.guardHits.map(h => { const g = guards.find(x => x.id === h.guardId);
    return <section className="card guard" key={h.guardId}><h2>{g?.text}</h2><p>{h.quote && <>{name}说的是“{endless(h.quote)}”。</>}{h.reason}</p>
      {g?.basis && <p>依据：{g.basis}</p>}<button type="button" onClick={() => seek(h.at)}>回放 {moment(h.at)}</button></section>; });
}

interface Shown { checks: Check[]; results: CheckResult[]; lines: Line[]; customer: string; seek: Seek; /** 员工自己的成绩才能重练、听示范、提异议 */ mine?: { v: AttemptView; as: Role; reload: () => void } }
export function Scores(shown: Shown) {
  const { checks, results } = shown, off = results.filter(r => r.grade === 'skipped').length;
  return <section className="card">{off > 0 && off < results.length && <p>有 {off} 条没法判，没算分，其余的折算成满分 100。</p>}
    {METRIC.filter(m => checks.some(c => c.metric === m && results.some(r => r.checkId === c.id))).map(m => <MetricBlock key={m} metric={m} {...shown} />)}</section>;
}

const Bar = ({ got, full }: { got: number; full: number }) => <div className="bar"><i style={{ width: `${full && (got / full) * 100}%` }} className={got < full / 2 ? 'bad' : ''} /></div>;
function MetricBlock({ metric, checks, results, ...rest }: Shown & { metric: Metric }) {
  const own = checks.filter(c => c.metric === metric), pairs = own.flatMap(c => { const r = results.find(x => x.checkId === c.id); return r ? [{ c, r }] : []; });
  const { got, full } = tally(own, results);
  return <section className="metric"><header><h2>{METRICS[metric]}</h2><Bar got={got} full={full} /><strong>{full ? `${got}/${full}` : '不算分'}</strong></header>
    {pairs.map(({ c, r }) => <CheckRow key={c.id} c={c} r={r} {...rest} />)}
  </section>;
}

function CheckRow({ c, r, lines, customer, seek, mine }: { c: Check; r: CheckResult } & Omit<Shown, 'checks' | 'results'>) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const a = mine?.v.attempt, own = mine?.as === 'staff';
  const dispute = mine?.v.disputes.find(d => d.checkId === c.id), was = mine?.v.original?.checks.find(x => x.checkId === c.id)?.grade;
  const before = was && was !== r.grade && <p className="basis">店里那次：{verdict(was)}</p>;
  // 引用的是顾客的话就写明，免得看成员工说的
  const byCustomer = !quotes(spoken(lines, 'staff'), r.quote) && quotes(spoken(lines, 'customer'), r.quote);
  const demo = () => play(`/attempts/${a!.id}/demo/${encodeURIComponent(c.id)}?${whoAsks(mine!.as)}`, '示范');
  const colleague = mine?.v.sharing?.heard[c.id];
  const object = async () => {
    if (!reason.trim()) throw new Error('先写一句理由');
    await send('POST', `/attempts/${a!.id}/disputes`, { checkId: c.id, reason, staff: staffName() });
    mine!.reload();
  };
  if (r.grade === 'skipped') return <article className="check done"><h3>{c.text}<span>{verdict(r.grade)}</span></h3><p>{r.reason}</p>{before}</article>;
  if (r.grade === 'done' && !r.ruledByManager) return <article className="check done"><h3>{c.text}<span><button type="button" className="quiet" onClick={() => seek(r.at)}>回放 {moment(r.at)}</button>{GRADE.done}</span></h3>{before}{mine && <Give v={mine.v} checkId={c.id} reload={mine.reload} />}</article>;
  const lost = r.grade !== 'done';
  return <article className={`check ${r.grade}`}>
    <h3>{c.text}<span>{GRADE[r.grade]}</span></h3>
    {(r.quote || !r.ruledByManager) && <p>{r.quote && <>{byCustomer && `${customer}说：`}“{r.quote}” </>}{!r.ruledByManager && r.reason}</p>}
    {lost && r.better && <p className="better">{c.metric === 'face' ? `可以这样做：${r.better}` : `可以这样说：“${r.better}”`}</p>}
    {lost && colleague && <Heard s={colleague} />}
    {lost && <Basis rule={r.rule} basis={c.basis} />}
    {before}
    {mine && <Give v={mine.v} checkId={c.id} reload={mine.reload} />}
    {dispute?.status === 'ruled' && <p>店长看过回放，定为{GRADE[r.grade]}：{dispute.note}</p>}
    {dispute?.status === 'open' && <p>{own ? '你的异议已经交给店长，等店长看回放。' : `${a!.staff}对这一条有异议：“${endless(dispute.reason)}”。看完回放，到“员工和异议”里判。`}</p>}
    <div className="row">
      <button type="button" onClick={() => seek(r.at)}>回放 {moment(r.at)}</button>
      {mine && lost && r.better && c.metric !== 'face' && <Action run={demo} busyText="正在准备">听示范</Action>}
      {a && own && a.mode === 'practice' && lost && <Link className="button" to={retryPath(a.levelId, a.id, c.id)}>重练这一段</Link>}
      {a && own && a.mode !== 'retry' && lost && !dispute && !asking && <button type="button" className="quiet" onClick={() => setAsking(true)}>我有异议</button>}
    </div>
    {asking && !dispute && <div className="stack"><Fields dirty={Boolean(reason.trim())} run={object} button="交给店长" beside={<button type="button" className="quiet" onClick={() => setAsking(false)}>取消</button>}>
      <label htmlFor={`why-${c.id}`}>哪里判得不对？提交后，店长能看到这次录像。</label><textarea id={`why-${c.id}`} value={reason} onChange={e => setReason(e.target.value)} /></Fields></div>}
  </article>;
}

/** 做成这一关的那段录像，和这次练的，每一项并排。 */
export function Versus({ checks, was, now }: { checks: Check[]; was: NonNullable<AttemptView['original']>; now: AttemptResult }) {
  const cell = (m: Metric, results: Pick<CheckResult, 'checkId' | 'grade'>[]) => { const sum = tally(checks.filter(c => c.metric === m), results);
    return <td>{sum.full ? <><Bar {...sum} />{sum.got}/{sum.full}</> : '不算分'}</td>; };
  const total = (blocked: boolean, points: number) => <strong>{blocked ? '不及格' : `${points} 分`}</strong>;
  return <section className="card"><h2>和店里那次比</h2><table className="versus"><thead><tr><th /><th>店里那次{total(was.blocked, was.total)}</th><th>这次{total(now.guardHits.length > 0, now.total)}</th></tr></thead>
    <tbody>{METRIC.filter(m => checks.some(c => c.metric === m)).map(m => <tr key={m}><th>{METRICS[m]}</th>{cell(m, was.checks)}{cell(m, now.checks)}</tr>)}</tbody></table></section>;
}
