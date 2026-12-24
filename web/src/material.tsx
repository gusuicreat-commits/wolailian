import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { get, send, upload, url } from './api.ts';
import { MAX_SECONDS, record } from './live.ts';
import { Desk, useClock } from './desk.tsx';
import { EVIDENCE, METRICS, type Finding, type Level, type Material } from '../../shared/types.ts';
import type { FacePoint } from '../../shared/face.ts';
import { isDocument, isPhoto } from '../../shared/files.ts';
import { GuardHits, Scores } from './score.tsx';
import { Action, Basis, clock, deviceError, Fields, Link, message, moment, origin, SOURCE, useGo, useLoad, useTitle, Wait } from './ui.tsx';

export const sourceOf = (m: Material) => SOURCE[m.clip?.kind ?? (m.photos ? 'photo' : 'text')];

const isVideo = (f: File) => !isPhoto(f) && !f.type.startsWith('audio/');

export function NewLevel({ close }: { close: (() => void) | null }) {
  const go = useGo();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [voice, setVoice] = useState<Voice>('idle');
  const make = async () => {
    if (voice === 'failed') throw new Error('刚才说的那段还没变成文字。先再试一次，不要了就点“不要这段”');
    if (voice !== 'idle') throw new Error('你说的还没变成文字，等它写好再交');
    const form = new FormData();
    form.set('text', text);
    for (const f of files) form.append(isPhoto(f) ? 'photos' : 'clip', f);
    const m = await upload<Material>('/materials', form);
    go(`/manager/material/${m.id}`);
  };
  return <section className="new"><h2>新建关卡</h2>
    <Fields dirty={Boolean(text.trim()) || files.length > 0 || voice !== 'idle'} run={make} button="做成关卡" busyText="正在交给 AI" beside={close && <button type="button" className="quiet" onClick={close}>取消</button>}>
      <div className="field"><label htmlFor="story">发生了什么？</label>
        <textarea id="story" rows={4} autoFocus value={text} onChange={e => setText(e.target.value)} placeholder="比如：大爷来转号码，员工一直低头查电脑，也没说要交违约金，大爷生气走了。投诉内容、新套餐说明也可以贴在这里。" /></div>
      <div className="row"><Dictate tell={setVoice} add={said => setText(now => now.trim() ? `${now.trimEnd()}\n${said}` : said)} />
        <label className="button pick"><input type="file" multiple accept="video/*,audio/*,image/*" onChange={e => { setFiles([...files, ...e.target.files ?? []]); e.target.value = ''; }} />添加录像、录音或照片</label></div>
      {files.length > 0 && <ul className="files">{files.map((f, i) => <Attached key={`${f.name} ${f.lastModified} ${i}`} file={f} remove={() => setFiles(files.filter(x => x !== f))} />)}</ul>}
      <p className="basis">录像只拍员工，不拍顾客的脸。交之前，先删掉或遮住顾客的姓名、电话和身份证号。</p>
    </Fields></section>;
}

/** 选好还没交的一个文件。 */
export function Attached({ file, remove }: { file: File; remove: () => void }) {
  const [src, setSrc] = useState('');
  const [shown, setShown] = useState(true);
  useEffect(() => { const u = URL.createObjectURL(file); setSrc(u); return () => URL.revokeObjectURL(u); }, [file]);
  // 有的格式浏览器放不出来，AI 那边照样能读，只写名字就行
  const hide = () => setShown(false);
  return <li>{src && shown && !isDocument(file) && (isPhoto(file) ? <img src={src} alt="" onError={hide} /> : isVideo(file) ? <video src={src} controls muted onError={hide} /> : <audio src={src} controls onError={hide} />)}
    <div><span>{file.name}</span><button type="button" className="quiet" onClick={remove}>去掉</button></div></li>;
}

type Voice = 'idle' | 'opening' | 'talking' | 'writing' | 'failed';
/** 对着麦克风说，变成文字接在输入框里，由他自己看过、改过再交。 */
function Dictate({ add, tell }: { add: (text: string) => void; tell: (state: Voice) => void }) {
  const [state, setState] = useState<Voice>('idle');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const mic = useRef<MediaStream | null>(null);
  const stop = useRef<(() => Promise<Blob>) | null>(null);
  const said = useRef<Blob | null>(null);
  const release = () => { mic.current?.getTracks().forEach(t => t.stop()); mic.current = null; };
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; release(); }; }, []);
  useEffect(() => tell(state), [state]);

  const write = async () => {
    setState('writing'); setError('');
    const form = new FormData();
    form.set('voice', said.current!, 'voice');
    try { add((await upload<{ text: string }>('/dictation', form)).text); setState('idle'); }
    catch (e) { setError(message(e)); setState('failed'); }
  };
  const finish = async () => {
    const end = stop.current;
    if (!end) return;
    stop.current = null;
    said.current = await end();
    release();
    await write();
  };
  const begin = async () => {
    setState('opening'); setError(''); setSeconds(0);
    try {
      mic.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!here.current) { release(); return; }
      stop.current = record(mic.current);
      setState('talking');
    } catch (e) { release(); setError(deviceError(e)); setState('idle'); }
  };
  useEffect(() => {
    if (state !== 'talking') return;
    const from = performance.now();
    const timer = setInterval(() => {
      const now = (performance.now() - from) / 1000;
      setSeconds(now);
      if (now >= MAX_SECONDS) void finish();
    }, 250);
    return () => clearInterval(timer);
  }, [state]);

  return <>
    {state === 'talking' ? <button type="button" className="talking" onClick={() => void finish()}>说完了 {clock(seconds)}</button>
      : state === 'writing' ? <button type="button" disabled>正在变成文字</button>
      : <button type="button" disabled={state === 'opening'} onClick={() => void begin()}>{state === 'failed' ? '重新说' : '直接说'}</button>}
    {state === 'failed' && <><button type="button" onClick={() => void write()}>用刚才那段再试</button><button type="button" className="quiet" onClick={() => { said.current = null; setError(''); setState('idle'); }}>不要这段</button></>}
    {error && <em className="alert" role="alert">{error}</em>}
  </>;
}

/** 找到的问题。播到哪一条，哪一条亮着并给出更好的说法。 */
function Findings({ list, media, seek }: { list: Finding[]; media: RefObject<HTMLMediaElement | null>; seek: (at: number) => void }) {
  const now = useClock(media);
  /** 点开的是哪一条，点的时候正播到哪一条。 */
  const [picked, setPicked] = useState<{ i: number; from: number } | null>(null);
  const at = list.findLastIndex(f => f.start <= now + 0.1), last = list[at];
  // 点开的一直开着，播到下一条才换过去；录像放不出来，点开的也看得到
  const held = picked && (at === picked.from || !!last && Math.abs(list[picked.i]!.start - last.start) < 0.5);
  if (picked && !held) setPicked(null);
  // 播到的，这一条说完、至少 6 秒才收
  const on = held ? picked.i : last && now < Math.max(last.start + 6, last.end) ? at : -1;
  return <ul className="steps">{list.map((f, i) => <li key={i} className={i === on ? 'on' : ''}><button type="button" onClick={() => { setPicked({ i, from: at }); seek(f.start); }}><time>{moment(f.start)}</time><b>{f.what}</b></button>
    {i === on && <div>{f.wrong && <p>员工说的是“{f.wrong.said}”</p>}<p>可以这样说：“{f.better}”</p><p className="basis">{METRICS[f.metric]}{EVIDENCE[f.evidence] && `，${EVIDENCE[f.evidence]}`}</p><Basis rule={f.rule} basis={f.basis} wrong={f.wrong} /></div>}</li>)}</ul>;
}

const Given = ({ m }: { m: Material }) => <>{m.text && <p className="story">{m.text}</p>}
  {m.photos > 0 && <div className="photos">{Array.from({ length: m.photos }, (_, i) => url(`/materials/${m.id}/photos/${i}`)).map((src, i) => <a key={src} href={src} target="_blank"><img src={src} alt={`第 ${i + 1} 张照片`} /></a>)}</div>}</>;

export function MaterialPage({ id }: { id: string }) {
  useTitle('交过的材料');
  const { data: m, error, reload } = useLoad(() => get<Material>(`/materials/${id}`), id, x => x.status === 'processing' || x.score?.status === 'processing');
  if (!m) return <Wait error={error} to="/manager" />;
  const kind = m.clip?.kind;
  if (m.status === 'ready' && m.clip) return <ClipDesk m={m} clip={m.clip} reload={reload} />;
  const media = { src: url(`/materials/${id}/clip`), controls: true, preload: 'metadata' } as const;
  return <main className="page">
    <h1>{m.status === 'processing' ? kind === 'video' ? 'AI 正在看这段录像' : kind === 'audio' ? 'AI 正在听这段录音' : 'AI 正在做关卡' : m.status === 'failed' ? '这次没分析成' : '关卡做好了'}</h1>
    {m.status === 'failed' && <><p className="lead">{m.error}</p><div className="row"><Action className="main" busyText="正在交给 AI" run={async () => { await send('POST', `/materials/${id}/retry`); reload(); }}>再试一次</Action><Link to="/manager" className="button">重新交材料</Link></div></>}
    {m.status === 'processing' && <p className="lead">{kind ? '一分钟的内容大约要两分钟，好了会自动显示。' : '大约一分钟，好了会自动显示。'}</p>}
    {m.levelId && <p><Link to={`/manager/level/${m.levelId}`} className="button main">去核对关卡</Link></p>}
    <figure>{kind === 'video' ? <video {...media} /> : kind === 'audio' && <audio {...media} />}<Given m={m} /></figure>
  </main>;
}

function ClipDesk({ m, clip, reload }: { m: Material; clip: NonNullable<Material['clip']>; reload: () => void }) {
  const media = useRef<HTMLMediaElement | null>(null);
  const level = useLoad(() => get<Level>(`/levels/${m.levelId}`), `${m.levelId}`);
  const old = useLoad(async () => clip.kind === 'video' ? get<{ filmed: { points: FacePoint[] } | null }>(`/materials/${m.id}/filmed`) : { filmed: null }, m.id);
  /** 录像没看完，表情没量全。 */
  const [broken, setBroken] = useState(false);
  const [error, setError] = useState('');
  const hand = async (points: FacePoint[]) => { await send('PUT', `/materials/${m.id}/filmed`, { points }); reload(); };
  const list = useMemo(() => m.findings.toSorted((a, b) => a.start - b.start), [m]);
  const marks = useMemo(() => list.map(f => ({ at: f.start, text: f.what })), [list]);
  const seek = (at: number) => { const v = media.current; if (v) { v.currentTime = at; void v.play(); v.closest('.film')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } };
  const hidden = m.findings.filter(f => f.evidence !== 'words').length, video = clip.kind === 'video';
  const turn = m.turningPoint;
  const s = m.score, r = s?.result, open = level.data?.status === 'published';
  if (!level.data || !old.data) return <Wait error={level.error || old.error} to="/manager" />;
  const { checks, guards, title, story } = level.data;
  return <Desk title={<div className="score">{r && !r.guardHits.length && <div className={r.passed ? 'num' : 'num bad'}>{r.total}</div>}<div>
      <p className="basis">{[title, ...origin(level.data)].join(' · ')}</p>
      <h1>{r?.guardHits.length ? '碰到了硬防线，直接不及格' : list.length ? `找到 ${list.length} 个可以做得更好的地方` : '没有发现问题'}</h1>
      {r && <p className="lead">顾客心里想：“{r.customerVoice}”</p>}{r && r.guardHits.length > 0 && <p>其他检查点合计 {r.total} 分。</p>}</div></div>} numbers={[]}
    saved={s || old.data.filmed?.points.length ? old.data.filmed?.points ?? null : null} tell={(points, cut) => { if (cut) setBroken(true); else hand(points).catch((e: unknown) => setError(message(e))); }}
    head={<Link to={`/manager/level/${m.levelId}`} className={open ? 'button' : 'button main'}>{open ? '看关卡' : '去核对关卡'}</Link>}
    src={url(`/materials/${m.id}/clip`)} kind={clip.kind} duration={clip.duration} lines={m.lines} names={NAMES} marks={marks} media={media}
    below={(list.length > 0 || m.textOnlyFindings.length > 0) && <section className="card"><h2>{hidden > 0 ? `有 ${hidden} 个问题藏在${video ? '语气和画面' : '语气'}里，只看文字稿发现不了` : `这段${sourceOf(m)}的问题，光看文字稿也能发现`}</h2>
      <div className="split even"><Found title={video ? '看画面、听声音' : '听声音'} list={list} /><Found title="只看文字稿" list={m.textOnlyFindings} /></div></section>}>
    {story && <section className="card"><h2>失败经过</h2><p>{story}</p></section>}
    {turn && <section className="card"><h2>顾客的态度从 {moment(turn.at)} 变了</h2><p>{turn.before}</p><p>{turn.change}</p><button type="button" onClick={() => seek(turn.at)}>{video ? '看这一刻' : '听这一刻'}</button></section>}
    {list.length > 0 && <section className="card"><h2>可以做得更好的地方</h2><Findings list={list} media={media} seek={seek} /></section>}
    {r && <><GuardHits result={r} guards={guards} name="员工" seek={seek} /><Scores checks={checks} results={r.checks} lines={m.lines} customer="顾客" seek={seek} /></>}
    {s?.status === 'processing' && <section className="card"><h2>正在按这一关的标准打分</h2></section>}
    {s?.status === 'failed' && <section className="card"><p>{s.error}</p><Action run={async () => { await send('POST', `/materials/${m.id}/score`); reload(); }}>再打一次分</Action></section>}
    {!s && open && (!video || old.data.filmed) && <section className="card"><p>这段{video ? '录像' : '录音'}还没按这一关的标准打分。</p><Action className="main" run={async () => { await send('POST', `/materials/${m.id}/score`); reload(); }}>打分</Action></section>}
    {!s && open && (broken || error) && <section className="card"><p>{error ? `表情没存上，还没打分。${error}` : '录像没看完，还没打分。可以刷新页面重看，也可以不算表情先打分。'}</p><Action run={() => hand([])}>不算表情，先打分</Action></section>}
    {(m.text || m.photos > 0) && <section className="card"><h2>一起交的材料</h2><Given m={m} /></section>}
  </Desk>;
}
const Found = ({ title, list }: { title: string; list: Finding[] }) => <div><h3>{title}，找到 {list.length} 个</h3><ul className="plain">{list.map((f, i) => <li key={i}>{f.what}{EVIDENCE[f.evidence] && <span className="tag">{EVIDENCE[f.evidence]}</span>}</li>)}</ul></div>;
const NAMES = { staff: '员工', customer: '顾客' };
