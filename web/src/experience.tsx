// 店长的经验库：AI 拿不准时照着判的三句话。
import { useState } from 'react';
import { send } from './api.ts';
import { EXPERIENCE, type Drafted, type Experience, type Said } from '../../shared/types.ts';
import { Clashing, Which } from './knowledge.tsx';
import { Action, Fields } from './ui.tsx';

const PARTS = Object.keys(EXPERIENCE) as (keyof Said)[];
const equal = (a: Said, b: Said) => PARTS.every(k => a[k] === b[k]);
const only = ({ when, judge, why }: Said): Said => ({ when, judge, why });

/** 三句话各一格，还空着的标红。 */
const Three = ({ id, said, set }: { id: string; said: Said; set: (said: Said) => void }) => PARTS.map(k => <div key={k} className={said[k].trim() ? 'field' : 'field need'}>
  <label htmlFor={`${id}-${k}`}>{EXPERIENCE[k]}</label><textarea id={`${id}-${k}`} rows={1} value={said[k]} onChange={e => set({ ...said, [k]: e.target.value })} /></div>);

/** AI 整理好的三句，店长看过、补全、确认才存。 */
export function Confirm({ drafted, done }: { drafted: Drafted; done: (saved: boolean) => void }) {
  const { clash, once } = drafted;
  const [said, setSaid] = useState(() => only(drafted));
  /** 和以前的经验说法不一样时，留哪一个由他选。 */
  const [take, setTake] = useState<boolean | null>(clash?.replace ? null : true);
  const lacking = PARTS.filter(k => !drafted[k]).map(k => `“${EXPERIENCE[k]}”`);
  const blocked = Boolean(clash && !clash.replace && equal(said, drafted));
  const save = async () => {
    if (take === null) throw new Error('先选好留哪一个再存');
    await send('POST', `/experience/draft/${drafted.id}`, said);
    done(true);
  };
  // 不该存的，把“不存”放在最显眼的地方
  const against = blocked || take === false || Boolean(once), no = <button type="button" className={against ? 'main' : 'quiet'} onClick={() => done(false)}>不存</button>;
  const rest = <>
    {once && <p className="alert">这条只适用于这一次：{once}。建议不存。</p>}
    {clash && <Clashing clash={clash} />}
    {clash && !clash.replace && <p>以现在的为准，这样写不能存。改到不冲突了才能存。</p>}
    {clash?.replace && <Which id={drafted.id} take={take} set={setTake} />}
    {lacking.length > 0 && <p className="alert">你写的里面没说{lacking.join('、')}，补上再存。</p>}
    <Three id={drafted.id} said={said} set={setSaid} /></>;
  return blocked || take === false ? <>{rest}<div className="row">{no}</div></>
    : <Fields dirty run={save} button={once ? '还是存入' : '存入经验库'} busyText="正在存" plain={Boolean(once)} beside={no}>{rest}</Fields>;
}

export function ExperienceShelf({ all, reload }: { all: Experience[]; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [drafted, setDrafted] = useState<Drafted | null>(null);
  const close = () => { setAdding(false); setText(''); };
  const done = (saved: boolean) => { setDrafted(null); if (saved) { close(); reload(); } };
  return <section className="shelf"><header><h2>经验库</h2>{!adding && <button type="button" onClick={() => setAdding(true)}>加一条经验</button>}</header>
    <p>店长自己攒下的。AI 拿不准时照着判，不会单凭它扣分。</p>
    {adding && <div className="new"><h3>{drafted ? 'AI 整理成了三句，看过再存' : '加一条经验'}</h3>
      {drafted ? <Confirm drafted={drafted} done={done} /> : <Fields dirty={Boolean(text.trim())} run={async () => setDrafted(await send<Drafted>('POST', '/experience/draft', { text, dispute: null }))} button="让 AI 整理" busyText="AI 正在整理" beside={<button type="button" className="quiet" onClick={close}>取消</button>}>
        <div className="field"><label htmlFor="e-text">碰到什么情况，你怎么判，为什么？</label><textarea id="e-text" rows={3} autoFocus value={text} onChange={e => setText(e.target.value)} /></div></Fields>}</div>}
    {!all.length ? <p className="empty">还没有经验。</p> : <ul className="lessons">{all.map(x => <Row key={x.id} x={x} reload={reload} />)}</ul>}</section>;
}

function Row({ x, reload }: { x: Experience; reload: () => void }) {
  /** 点“改”时看到的那三句，null 是没在改。改的途中这一条被换掉，存的时候才认得出来。 */
  const [was, setWas] = useState<Said | null>(null);
  const [said, setSaid] = useState(() => only(x));
  const save = async () => { await send('PUT', `/experience/${x.id}`, { ...said, was }); setWas(null); reload(); };
  const drop = async () => { if (!confirm(`去掉“${x.judge}”？以后打分不再看它。`)) return; await send('POST', `/experience/${x.id}/revoke`); reload(); };
  if (was) return <li><Fields dirty={!equal(said, was)} run={save} button="保存" busyText="正在核对有没有冲突" beside={<button type="button" className="quiet" onClick={() => setWas(null)}>取消</button>}><Three id={x.id} said={said} set={setSaid} /></Fields></li>;
  return <li>{x.when && <p>{x.when}</p>}<b>{x.judge}</b>
    <footer><p>{x.why && `因为${x.why}`}</p><div className="tools"><button type="button" className="quiet" aria-label={`改“${x.judge}”`} onClick={() => { setSaid(only(x)); setWas(only(x)); }}>改</button><Action className="quiet" run={drop}>去掉</Action></div></footer></li>;
}
