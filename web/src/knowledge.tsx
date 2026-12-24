// 店长的知识库：AI 判对错的依据。
import { useEffect, useRef, useState } from 'react';
import { get, send, upload } from './api.ts';
import { KNOWLEDGE, type Clash, type Guard, type Incoming, type Knowledge, type KnowledgeKind, type Metric } from '../../shared/types.ts';
import { isDocument, isPhoto } from '../../shared/files.ts';
import { Attached } from './material.tsx';
import { Action, Fields } from './ui.tsx';

export interface Library { entries: Knowledge[]; guards: Guard[]; metrics: { metric: Metric; points: number }[]; face: string[] }
export interface Sorted { id: string; items: Incoming[] }
export const loadLibrary = () => get<Library>('/knowledge');

/** AI 整理好的内容，店长看过、选好才存。和现有的说法不一样时，只能留一个。 */
export function Pick({ sorted, done }: { sorted: Sorted; done: (saved: boolean) => void }) {
  // 没冲突的先替他勾上；有冲突的要他自己选，不替他拿主意
  const [take, setTake] = useState<(boolean | null)[]>(() => sorted.items.map(x => x.clash ? x.clash.replace ? null : false : true));
  const set = (i: number, on: boolean) => setTake(take.map((x, j) => j === i ? on : x));
  const save = async () => {
    if (take.includes(null)) throw new Error('还有说法不一样的没选，选好留哪一个再存');
    await send('POST', `/knowledge/incoming/${sorted.id}`, { take: take.flatMap((on, i) => on ? [i] : []) });
    done(true);
  };
  const any = take.some(on => on !== false);
  return <Fields dirty run={any ? save : async () => done(false)} button={any ? '存入知识库' : '都不存'} beside={any && <button type="button" className="quiet" onClick={() => done(false)}>都不存</button>}>
    <ul className="findings sorted">{sorted.items.map((x, i) => <li key={i}>
      <Entry kind={x.kind} label={x.label} text={x.text} />
      {!x.clash ? <label className="tick"><input type="checkbox" checked={take[i] === true} onChange={e => set(i, e.target.checked)} />存入</label> : <>
        <Clashing clash={x.clash} />
        {x.clash.replace ? <Which id={`${sorted.id}-${i}`} take={take[i]!} set={on => set(i, on)} /> : <p>以现在的为准，这一条不能存。</p>}</>}
    </li>)}</ul></Fields>;
}
export const Clashing = ({ clash }: { clash: Clash }) => <><p className="alert">和现有的说法不一样：{clash.why}</p>{clash.with.map(k => <p key={k.text}>{k.what}写的是：{k.text}</p>)}</>;
export const Which = ({ id, take, set }: { id: string; take: boolean | null; set: (on: boolean) => void }) => <div className="choice" role="radiogroup" aria-label="留哪一个">{([[true, '换成新的'], [false, '留原来的']] as const).map(([on, t]) =>
  <label key={t} className={take === on ? 'on' : ''}><input type="radio" name={id} checked={take === on} onChange={() => set(on)} />{t}</label>)}</div>;
const Entry = ({ kind, label, text }: { kind: KnowledgeKind; label: string; text: string }) => <p><b>{KNOWLEDGE[kind]}</b>　{label && `${label}：`}{text}</p>;

/** 三样以上写在一条里的是套餐，画大一点；其余的一小格一条。 */
const isBig = (x: Knowledge) => x.text.split('，').length > 2;
export function KnowledgeShelf({ entries, reload }: { entries: Knowledge[]; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [refused, setRefused] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [sorted, setSorted] = useState<Sorted | null>(null);
  const sort = async () => {
    const form = new FormData();
    form.set('text', text);
    for (const f of files) form.append('files', f);
    setSorted(await upload<Sorted>('/knowledge/incoming', form));
  };
  const close = () => { setAdding(false); setText(''); setFiles([]); setRefused(''); };
  const done = (saved: boolean) => { setSorted(null); setRefused(''); if (saved) { close(); reload(); } };
  const pick = (picked: File[]) => {
    const wrong = picked.filter(f => !isPhoto(f) && !isDocument(f));
    setRefused(wrong.length ? `${wrong.map(f => `“${f.name}”`).join('、')}不能加，这里只收 Word、PDF 和照片。` : '');
    setFiles(now => [...now, ...picked.filter(f => !wrong.includes(f))]);
  };
  // 正在整理、正在核对的时候不收，免得拖进来的没整理就被清掉
  const over = useDropped(picked => { if (!sorted && !input.current?.matches(':disabled')) { setAdding(true); pick(picked); } });
  const plans = entries.filter(x => x.kind === 'plan'), row = (x: Knowledge) => <Row key={x.id} x={x} reload={reload} />;
  return <section className="shelf"><header><h2>知识库</h2>{!adding && <button type="button" onClick={() => setAdding(true)}>加规定或文件</button>}</header>
    <p>公司和店里定好的。说错了、没做到，就扣分。</p>
    {(adding || over) && <div className={over && !sorted ? 'new over' : 'new'}><h3>{sorted ? `AI 整理出 ${sorted.items.length} 条，看过再存` : '加规定或文件'}</h3>
      {sorted ? <Pick sorted={sorted} done={done} /> : <Fields dirty={Boolean(text.trim()) || files.length > 0} run={sort} button="让 AI 整理" busyText="AI 正在整理"
        beside={<><label className="button pick"><input ref={input} type="file" multiple accept=".pdf,.doc,.docx,image/*" onChange={e => { pick([...e.target.files ?? []]); e.target.value = ''; }} />添加 Word、PDF 或照片</label><button type="button" className="quiet" onClick={close}>取消</button></>}>
        <div className="field"><label htmlFor="k-text">店规或套餐说明，整篇贴进来，或者把文件拖进来</label><textarea id="k-text" rows={3} autoFocus value={text} onChange={e => setText(e.target.value)} /></div>
        {files.length > 0 && <ul className="files">{files.map((f, i) => <Attached key={`${f.name} ${f.lastModified} ${i}`} file={f} remove={() => setFiles(files.filter(x => x !== f))} />)}</ul>}
        {refused && <p className="alert" role="alert">{refused}</p>}
      </Fields>}</div>}
    <h3>{KNOWLEDGE.plan}</h3><ul className="plans">{[...plans.filter(isBig), ...plans.filter(x => !isBig(x))].map(row)}</ul>
    <h3>{KNOWLEDGE.rule}</h3><ol className="rules">{entries.filter(x => x.kind === 'rule').map(row)}</ol></section>;
}
/** 文件拖到页面哪里松手都算，拖着的时候返回 true。不拦下来，浏览器会离开这一页去打开那个文件。 */
function useDropped(take: (files: File[]) => void) {
  const [over, setOver] = useState(false), latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    const stop = new AbortController(), on = (type: 'dragover' | 'dragleave' | 'drop', act: (e: DragEvent) => void) => addEventListener(type, e => { if (e.dataTransfer?.types.includes('Files')) act(e); }, stop);
    on('dragover', e => { e.preventDefault(); setOver(true); });
    on('dragleave', e => { if (!e.relatedTarget) setOver(false); });
    on('drop', e => { e.preventDefault(); setOver(false); latest.current([...e.dataTransfer!.files]); });
    return () => stop.abort();
  }, []);
  return over;
}

function Row({ x, reload }: { x: Knowledge; reload: () => void }) {
  /** 点“改”时看到的那句，null 是没在改。改的途中这一条被换掉，存的时候才认得出来。 */
  const [was, setWas] = useState<string | null>(null);
  const [text, setText] = useState('');
  const name = x.kind === 'plan' ? x.label : `第 ${x.no} 条`;
  const save = async () => { await send('PUT', `/knowledge/${x.id}`, { text, was }); setWas(null); reload(); };
  const drop = async () => { if (!confirm(`去掉“${x.label || x.text}”？以后打分不再看它。`)) return; await send('POST', `/knowledge/${x.id}/revoke`); reload(); };
  if (was !== null) return <li className="editing"><Fields dirty={text !== was} run={save} button="保存" busyText="正在核对有没有冲突" beside={<button type="button" className="quiet" onClick={() => setWas(null)}>取消</button>}>
    <div className="field"><label htmlFor={x.id}>{name}</label><textarea id={x.id} rows={2} value={text} onChange={e => setText(e.target.value)} /></div></Fields></li>;
  return <li className={x.kind === 'plan' && isBig(x) ? 'big' : ''}>{x.kind === 'plan' ? <b>{x.label}</b> : <i>{x.no}</i>}<p>{x.kind === 'plan' ? x.text.split(/(?<=，)/).map((part, i) => <span key={i}>{part}</span>) : x.text}</p>
    <div className="tools"><button type="button" className="quiet" aria-label={`改${name}`} onClick={() => { setText(x.text); setWas(x.text); }}>改</button><Action className="quiet" run={drop}>去掉</Action></div></li>;
}
