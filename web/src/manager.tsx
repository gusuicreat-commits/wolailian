import { useRef, useState } from 'react';
import { get, send } from './api.ts';
import { LOOKS, METRICS, type AttemptView, type Dispute, type Drafted, type Grade, type Growth, type Knowledge, type Level, type Look, type Material, type Metric, type Progress } from '../../shared/types.ts';
import { Confirm } from './experience.tsx';
import { GrowthChart, missed } from './growth.tsx';
import { loadLibrary } from './knowledge.tsx';
import { NewLevel, sourceOf } from './material.tsx';
import { Action, Cells, day, Fields, GRADE, Link, origin, SOURCE, useLoad, useTitle, useUnsaved, verdict, Wait } from './ui.tsx';

export function ManagerHome() {
  useTitle('关卡');
  const given = useLoad(() => get<Material[]>('/materials'), 'given', all => all.some(m => m.status === 'processing'));
  // 每看完一份材料会多一个关卡，跟着重新读
  const levels = useLoad(() => get<Level[]>('/levels'), String(given.data?.filter(m => m.status === 'ready').length));
  const progress = useLoad(() => get<Progress[]>('/progress'), 'p');
  const [adding, setAdding] = useState(false);
  if (!given.data || !levels.data || !progress.data) return <main className="page"><Wait error={given.error || levels.error || progress.error} /></main>;
  const level = (id: string | null) => levels.data?.find(l => l.id === id), empty = !given.data.length && !levels.data.length;
  // 考试也是对着他练，算进去
  const people = (l: Level) => progress.data!.filter(p => p.levelId === l.id).length;
  // 拿最近一次从录像或录音做成、已经发布的关卡讲：当时怎么没接好，现在怎么练
  const told = given.data.find(m => m.status === 'ready' && m.clip && m.findings.length > 0 && level(m.levelId)?.status === 'published'), made = level(told?.levelId ?? null);
  return <main className="page">
    <section><header className="top"><h1>{told ? '店里没接好的一次，做成全店都能练的关卡' : '关卡'}</h1>{!adding && !empty && <button type="button" className="main" onClick={() => setAdding(true)}>新建关卡</button>}</header>
      {(adding || empty) && <NewLevel close={empty ? null : () => setAdding(false)} />}
      {told?.clip && made && <div className="duel"><div><h2>没接好的一次</h2><h3>AI 从{sourceOf(told)}里找到 {told.findings.length} 个问题</h3>
        <dl><dt>{sourceOf(told)}</dt><dd className="reel">{told.findings.map((f, i) => <i key={i} style={{ left: `${f.start / told.clip!.duration * 100}%`, width: `${(f.end - f.start) / told.clip!.duration * 100}%` }} />)}</dd></dl>
        {made.story && <p><small>当时的经过</small>{made.story}</p>}<strong>{told.score?.result ? `${told.score.result.total} 分` : `${told.findings.length} 个问题`}</strong><Link to={`/manager/material/${told.id}`} className="button">看{sourceOf(told)}和问题</Link></div>
      <div className="lesson"><h2>反复练的关卡</h2><h3>AI 扮成{made.customer.name}，照 {made.checks.length} 个评分点打分</h3>
        <dl><dt>评分</dt><dd><Cells total={made.checks.length} on={0} /></dd></dl>
        <p><small>{made.customer.name}的来意</small>{made.customer.why}</p><strong>{people(made) ? `${people(made)} 人练过` : '还没人练'}</strong><Link to={`/manager/level/${made.id}`} className="button">看这一关</Link></div></div>}</section>
    <div className="shelves"><section className="shelf"><h2>全部关卡</h2>{!levels.data.length ? <p className="empty">还没有关卡。</p> :
      <ul className="rows stock">{levels.data.map(l => <li key={l.id}><Link to={`/manager/level/${l.id}`}><b>{l.title}</b><strong>{l.status === 'draft' ? '草稿，还没发布' : people(l) ? `${people(l)} 人练过` : '还没人练'}</strong><span className="keep">{origin(l).join('，')}</span></Link></li>)}</ul>}</section>
    <section className="shelf"><h2>交过的材料</h2>{!given.data.length ? <p className="empty">还没有交过材料。</p> :
      <ul className="rows stock">{given.data.map(m => <li key={m.id}><Link to={`/manager/material/${m.id}`}><b>{level(m.levelId)?.title ?? (m.text || '还没做成关卡')}</b>
        <strong>{m.status === 'processing' ? 'AI 正在看' : m.status === 'failed' ? '没分析成' : m.clip ? `${m.findings.length} 个问题${m.score?.result ? `，${m.score.result.guardHits.length ? '不及格' : `${m.score.result.total} 分`}` : ''}` : '已做成关卡'}</strong><span className="keep">{sourceOf(m)}，{day(m.createdAt)}</span></Link></li>)}</ul>}</section></div>
  </main>;
}

export function LevelEditor({ id }: { id: string }) {
  const loaded = useLoad(() => get<Level>(`/levels/${id}`), id), library = useLoad(loadLibrary, 'k');
  if (!loaded.data || !library.data) return <Wait error={loaded.error || library.error} to="/manager" />;
  return <Editor key={loaded.data.status} first={loaded.data} books={library.data.entries} reload={loaded.reload} />;
}
function Editor({ first, books, reload }: { first: Level; books: Knowledge[]; reload: () => void }) {
  const [l, setL] = useState(first);
  const [saved, setSaved] = useState(true);
  useTitle(l.title);
  const published = l.status === 'published';
  const [working, setWorking] = useState<'' | 'save' | 'publish'>('');
  const change = (patch: Partial<Level>) => { setL({ ...l, ...patch }); setSaved(false); };
  const customer = (patch: Partial<Level['customer']>) => change({ customer: { ...l.customer, ...patch } });
  const total = l.checks.reduce((s, c) => s + c.points, 0);
  const missing = l.facts.filter(f => !f.value?.trim()).length;
  const plans = books.filter(k => k.kind === 'plan' && !l.facts.some(f => f.plan === k.id)), rules = books.filter(k => k.kind === 'rule');
  const gone = (c: Level['checks'][number]) => c.rule !== null && !rules.some(k => k.id === c.rule), stale = l.checks.filter(gone).length;
  useUnsaved(saved ? '' : '改动还没保存，确定离开吗？');
  const newest = useRef(l);
  newest.current = l;
  const save = async () => {
    const next = await send<Level>('PUT', `/levels/${l.id}`, l);
    // 保存途中又打了字，就留住新打的，等下一次保存
    const same = newest.current === l;
    setL(same ? next : { ...newest.current, version: next.version });
    setSaved(same);
    return next;
  };
  const doing = (what: typeof working, job: () => Promise<unknown>) => async () => { setWorking(what); try { await job(); } finally { setWorking(''); } };
  // 点了发布就锁住整张表，发布出去的一定是眼前这一份
  const publish = async () => {
    if (!confirm('发布后全店都能练，内容不能再改。确定发布吗？')) return;
    const { version } = saved ? l : await save();
    await send('POST', `/levels/${l.id}/publish`, { version });
    reload();
  };
  const field = (key: string, label: string, value: string, set: (v: string) => void, long = false, empty = '') => <div className="field"><label htmlFor={key}>{label}</label>
    {long ? <textarea id={key} rows={2} value={value} placeholder={empty} onChange={e => set(e.target.value)} /> : <input id={key} value={value} onChange={e => set(e.target.value)} />}</div>;
  const id = () => crypto.randomUUID();
  return <main className={published ? 'page editor fixed' : 'page editor'}>
    <header className="publish"><div><h1>{l.title || '还没起名的关卡'}</h1><p>{published ? [...origin(l), '已发布给全店，不能再改'].join(' · ') : missing ? `还有 ${missing} 项资料要你填，填完才能发布` : stale ? `有 ${stale} 个检查点对应的店规已经去掉了，换一条，或者去掉检查点，才能发布` : total !== 100 ? `现在一共 ${total} 分，调到 100 分才能发布` : '核对没问题就可以发布'}</p></div>
      {!published && <div className="row"><Action run={doing('save', save)} disabled={saved || working === 'publish'} busyText="正在保存">{saved ? '已保存' : '保存草稿'}</Action><Action className="main" disabled={missing > 0 || stale > 0 || total !== 100 || working === 'save'} run={doing('publish', publish)}>发布给全店</Action></div>}
      {published && (l.source === 'video' || l.source === 'audio') && <Link className="button main" to={`/manager/material/${l.materialId}`}>看这段{SOURCE[l.source]}得几分</Link>}</header>
    <fieldset disabled={published || working === 'publish'}>
    <div className="split even">
      <section><h2>员工看到的</h2>
        {!published && field('title', '关卡名', l.title, title => change({ title }))}
        {field('brief', '场景简介', l.brief, brief => change({ brief }), true)}
        {(!published || l.story) && field('story', '失败经过', l.story ?? '', story => change({ story }), true, '没有可以空着')}
        <h3>业务资料</h3>{l.materialId && <p><Link to={`/manager/material/${l.materialId}`}>看原来的材料</Link></p>}
        {l.facts.map((f, i) => { const set = (p: Partial<typeof f>) => change({ facts: l.facts.map((x, j) => j === i ? { ...x, ...p } : x) });
          return <div className={f.value?.trim() ? 'pair' : 'pair need'} key={f.id}><input aria-label="资料名称" value={f.label} onChange={e => set({ label: e.target.value })} /><textarea aria-label={f.label} rows={1} value={f.value ?? ''} disabled={f.plan !== null} placeholder="知识库和材料里都没有，请你填" onChange={e => set({ value: e.target.value, heard: false })} />
            {!published && <button type="button" className="quiet" onClick={() => change({ facts: l.facts.filter(x => x.id !== f.id) })}>去掉</button>}
            {f.plan && <small>来自<Link to="/manager/standard">知识库</Link>的“{books.find(k => k.id === f.plan)?.label}”</small>}
            {f.heard && !published && <small>{SOURCE[l.source]}里员工说的，请核对</small>}</div>; })}
        {!published && <div className="row"><button type="button" onClick={() => change({ facts: [...l.facts, { id: id(), label: '', value: null, plan: null, heard: false }] })}>加一项资料</button>
          {plans.length > 0 && <select className="from" aria-label="从知识库选一项" value="" onChange={e => { const k = plans.find(x => x.id === e.target.value); if (k) change({ facts: [...l.facts, { id: id(), label: k.label, value: k.text, plan: k.id, heard: false }] }); }}>
            <option value="">从知识库选一项</option>{plans.map(k => <option key={k.id} value={k.id}>{k.label}：{k.text}</option>)}</select>}</div>}
      </section>
      <section><h2>顾客设定</h2><p>AI 演顾客时，只知道下面这些。</p>
        {published ? field('look', '形象', LOOKS[l.customer.look!]?.label ?? l.customer.look, () => {}) : <div className="choice" role="radiogroup" aria-label="形象">{(Object.entries(LOOKS) as [Look, (typeof LOOKS)[Look]][]).map(([k, v]) => <label key={k} className={k === l.customer.look ? 'on' : ''}><input type="radio" name="look" checked={k === l.customer.look} onChange={() => change({ scene: v.scene, customer: { ...l.customer, look: k, age: v.age, voice: v.voice } })} />{v.label}</label>)}</div>}
        {field('c-name', '称呼', l.customer.name, name => customer({ name }))}
        {field('c-who', '他是谁', l.customer.who, who => customer({ who }), true)}
        {field('c-why', '为什么来', l.customer.why, why => customer({ why }), true)}
        {field('c-cares', '真正在意什么，员工看不到', l.customer.cares, cares => customer({ cares }), true)}
      </section>
    </div>
    <section><h2>怎么打分，合计 {total} 分</h2>
      {(Object.keys(METRICS) as Metric[]).map(m => <div className="group" key={m}><div><h3>{METRICS[m]}</h3>{[...new Set(l.checks.filter(c => c.metric === m).map(c => c.basis).filter(Boolean))].map(b => <p className="basis" key={b}>依据：{b}</p>)}</div><div>
        {l.checks.filter(c => c.metric === m).map(c => { const set = (p: Partial<typeof c>) => change({ checks: l.checks.map(x => x.id === c.id ? { ...x, ...p } : x) });
          return <div className={gone(c) && !published ? 'pair score-row need' : 'pair score-row'} key={c.id}><input aria-label="检查点" value={c.text} disabled={m === 'face'} onChange={e => set({ text: e.target.value })} /><input aria-label={`${c.text}的分值`} type="number" min={0} max={100} value={c.points} onChange={e => set({ points: Number(e.target.value) })} /><span>分</span>
            {!published && <button type="button" className="quiet" style={{ visibility: m === 'face' ? 'hidden' : undefined }} onClick={() => change({ checks: l.checks.filter(x => x.id !== c.id) })}>去掉</button>}
            {m !== 'face' && <select className="rule" aria-label={`${c.text}对应的店规`} value={c.rule ?? ''} onChange={e => set({ rule: e.target.value || null })}><option value="">没有对应的店规</option>{gone(c) && <option value={c.rule!}>{published ? '对应的店规已经去掉了，不再算分' : '对应的店规已经去掉了，请换一条'}</option>}{rules.map(k => <option key={k.id} value={k.id}>店规第 {k.no} 条：{k.text}</option>)}</select>}</div>; })}
        {!published && m !== 'face' && <button type="button" className="quiet" onClick={() => change({ checks: [...l.checks, { id: id(), metric: m, text: '', points: 0, basis: '', rule: null }] })}>加一个检查点</button>}</div></div>)}
    </section>
    <section><h2>硬防线，碰到一条就不及格</h2><ul className="guards">{l.guards.map(g => <li key={g.id}><label><input type="checkbox" checked={g.enabled} disabled={g.common} onChange={e => change({ guards: l.guards.map(x => x.id === g.id ? { ...x, enabled: e.target.checked } : x) })} /><span><b>{g.text}</b><small>{g.common ? '每一关都有，不能关掉' : 'AI 建议的，要不要由你定'}</small></span></label></li>)}</ul></section>
    </fieldset>
  </main>;
}

const EXAM = { grading: '考试正在打分', failed: '考试没过', toConfirm: '考过了，等你确认', passed: '考试通过' } as const;
const GUEST = { grading: '换个顾客考，正在打分', failed: '换个顾客，考试没过', toConfirm: '换个顾客考过了，等你确认', passed: '换个顾客，考试通过' } as const;
export function ProgressPage() {
  useTitle('员工和异议');
  const p = useLoad(() => get<Progress[]>('/progress'), 'p');
  const levels = useLoad(() => get<Level[]>('/levels'), 'l');
  const d = useLoad(() => get<Dispute[]>('/disputes'), 'd');
  const open = d.data?.filter(x => x.status === 'open') ?? [];
  const published = levels.data?.filter(l => l.status === 'published') ?? [];
  const staff = [...new Set(p.data?.map(x => x.staff))], waiting = p.data?.flatMap(x => [x.exam, x.guest]).filter(e => e?.state === 'toConfirm').length ?? 0;
  return <main className="page">
    <section><h1>{open.length ? `有 ${open.length} 条异议等你定` : '没有等你处理的异议'}</h1>{!d.data ? <Wait error={d.error} /> : open.map(x => <Rule key={x.id} d={x} reload={() => { d.reload(); p.reload(); }} />)}</section>
    <section><h2>练习情况</h2>{waiting > 0 && <p>有 {waiting} 场考过了，等你确认。</p>}
      {!p.data ? <Wait error={p.error} /> : !staff.length ? <p className="empty">还没有人练。</p> : <div className="scroll"><table className="board"><thead><tr><th>员工</th>{published.map(l => <th key={l.id}>{l.title}</th>)}</tr></thead>
        <tbody>{staff.map(s => <tr key={s}><th><Link to={`/manager/progress/${encodeURIComponent(s)}`}>{s}</Link></th>{published.map(l => { const x = p.data?.find(y => y.staff === s && y.levelId === l.id);
          return <td key={l.id}>{x?.exam ? <Link className={x.exam.state} to={`/manager/attempt/${x.exam.attemptId}`}>{EXAM[x.exam.state]}</Link> : x?.practiced ? <span>练过</span> : !x?.guest && '还没练'}{x?.guest && <Link className={x.guest.state} to={`/manager/attempt/${x.guest.attemptId}`}>{GUEST[x.guest.state]}</Link>}</td>; })}</tr>)}</tbody></table></div>}</section>
  </main>;
}
/** 店长看一个员工。 */
export function StaffPage({ staff }: { staff: string }) {
  useTitle(staff);
  const { data: g, error } = useLoad(() => get<Growth>(`/progress/${encodeURIComponent(staff)}/growth`), staff), first = g?.topics.find(t => t.stage === 'todo');
  return <main className="page"><section><h1>{staff}的能力</h1><p>只算考试。平时练习的成绩只有员工自己能看到。</p>
    {!g ? <Wait error={error} /> : <><GrowthChart g={g} name={staff} />{first && <div className="today"><div><h2>最该补的：{first.text}</h2><p>{missed(first)}，最近一次是“{first.from.title}”。</p></div></div>}</>}</section></main>;
}
function Rule({ d, reload }: { d: Dispute; reload: () => void }) {
  const view = useLoad(() => get<AttemptView>(`/attempts/${d.attemptId}`), d.attemptId);
  const check = view.data?.checks.find(c => c.id === d.checkId);
  const judged = view.data?.attempt.result?.checks.find(c => c.checkId === d.checkId);
  const [grade, setGrade] = useState<Grade | null>(null);
  const [note, setNote] = useState('');
  const [keep, setKeep] = useState(false);
  const [drafted, setDrafted] = useState<Drafted | null>(null);
  const rule = async () => {
    if (!grade) throw new Error('先选一个判定');
    if (!note.trim()) throw new Error('先写一句理由');
    // 先整理再判：没整理成就还停在这张表上，不会判完了才说存不进去
    const experience = keep ? await send<Drafted>('POST', '/experience/draft', { text: note, dispute: { id: d.id, grade } }) : null;
    await send('POST', `/disputes/${d.id}/rule`, { grade, note });
    if (experience) setDrafted(experience); else reload();
  };
  if (!view.data || !check || !judged) return <Wait error={view.error} />;
  return <article className="duel"><div><h2>AI 判“{verdict(judged.grade)}”</h2><h3>{check.text}</h3><p><small>AI 的理由</small>{judged.reason}</p><p><small>{view.data.attempt.staff}不同意</small>“{d.reason}”</p>
    <Link to={`/manager/attempt/${d.attemptId}`} className="button">看这次录像</Link></div>
    {drafted ? <div className="lesson"><h2>判好了</h2><h3>存进经验库前，看一眼 AI 整理的</h3><Confirm drafted={drafted} done={reload} /></div> : <div className="lesson"><h2>你来定</h2><Fields dirty={Boolean(note.trim())} button="确认" run={rule}>
      <div className="choice" role="radiogroup" aria-label="你的判定">{(Object.keys(GRADE) as Grade[]).map(g => <label key={g} className={g === grade ? 'on' : ''}><input type="radio" name={d.id} checked={g === grade} onChange={() => setGrade(g)} />{GRADE[g]}</label>)}</div>
      <div className="field"><label htmlFor={`note-${d.id}`}>理由，{view.data.attempt.staff}会看到</label><textarea id={`note-${d.id}`} rows={3} value={note} onChange={e => setNote(e.target.value)} /></div>
      {check.metric !== 'face' && <label className="tick"><input type="checkbox" checked={keep} onChange={e => setKeep(e.target.checked)} />把这句理由存进经验库，以后碰到同样的情况照着判</label>}
    </Fields></div>}</article>;
}
