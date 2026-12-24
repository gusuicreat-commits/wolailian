import { useEffect, useRef, useState } from 'react';
import { get, upload } from './api.ts';
import { Conversation, MAX_SECONDS, type Recorded, type Snapshot, type Start } from './live.ts';
import type { Attempt, AttemptView, GuestLevel, Mood, StaffLevel } from '../../shared/types.ts';
import { Action, clock, deviceError, message, moment, useGo, useLoad, useTitle, useUnsaved, Wait } from './ui.tsx';
import { HOME, staffName } from './login.tsx';
import { Voice } from './voice.tsx';
import { openDetector } from './face.ts';
import { FACING, FaceVideo } from './film.tsx';
import { loadMine, topicOf } from './growth.tsx';
import { nextFacing, usualPose, type Facing, type Pose } from '../../shared/face.ts';

const WARN_SECONDS = 30;
const TENSE: Mood[] = ['不耐烦', '生气', '起身要走'];
export function Room({ levelId }: { levelId: string }) {
  const go = useGo();
  const query = new URLSearchParams(location.search);
  const parentId = query.get('retry');
  const checkId = query.get('check'), focus = parentId ? null : query.get('focus');
  const mode: Start['mode'] = parentId ? 'retry' : query.get('mode') === 'exam' ? 'exam' : 'practice';
  const staff = staffName(), other = mode === 'exam' && query.has('guest');
  const level = useLoad(() => get<StaffLevel & Partial<GuestLevel>>(`/staff/levels/${levelId}${other ? `/guest?staff=${encodeURIComponent(staff)}` : ''}`), levelId);
  const parent = useLoad(async () => parentId ? get<AttemptView>(`/attempts/${parentId}?as=staff&staff=${encodeURIComponent(staff)}`) : null, parentId ?? '');
  const mine = useLoad(async () => focus ? loadMine() : null, focus ?? '');
  const topic = mine.data ? topicOf(mine.data, levelId, focus) : undefined;
  const [phase, setPhase] = useState<'ready' | 'preview' | 'connecting' | 'talking' | 'saving' | 'unsaved' | 'dropped'>('ready');
  const [snap, setSnap] = useState<Snapshot>({ seconds: 0, lines: [], reading: null });
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  /** 画面里的脸：还不知道、没看到，或者正看着哪里。 */
  const [face, setFace] = useState<Facing | 'lost' | null>(null);
  const [downFor, setDownFor] = useState(0);
  const seen = useRef<Facing | null>(null);
  const downSince = useRef(0);
  const video = useRef<HTMLVideoElement>(null);
  const camera = useRef<MediaStream | null>(null);
  const talk = useRef<Conversation | null>(null);
  const kept = useRef<Recorded | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useTitle(level.data?.title ?? '进关');

  const release = () => { camera.current?.getTracks().forEach(t => t.stop()); camera.current = null; };
  useEffect(() => {
    openDetector().catch(() => {}); // 先打开，免得开始时等；打不开时 watch 会记下原因
    return () => { void talk.current?.hangUp(); release(); };
  }, []);
  // 有人说了新的话才翻到底，不然往回看的时候会被拉下来
  const words = snap.lines.reduce((n, l) => n + l.text.length, 0);
  useEffect(() => { list.current?.scrollTo(0, list.current.scrollHeight); }, [words]);
  const judge = (pose: Pose | null) => {
    const state = nextFacing(seen.current, pose, talk.current?.usual ?? usualPose([]));
    talk.current?.see(pose, state);
    if (state !== 'down') downSince.current = 0; else downSince.current ||= performance.now();
    seen.current = state;
    setFace(state ?? 'lost');
    setDownFor(downSince.current && Math.floor((performance.now() - downSince.current) / 1000));
    // 考试不给提示，框的颜色也不变
    return mode === 'exam' ? 'look' : state ?? 'look';
  };
  useUnsaved(phase === 'talking' ? '对话还没结束，现在离开就不算数了。确定离开吗？' : phase === 'saving' || phase === 'unsaved' || phase === 'dropped' ? '录像还没存上，现在离开就丢了。确定离开吗？' : '');

  const hit = parent.data?.attempt.result?.checks.find(c => c.checkId === checkId);
  const at = hit?.at ?? null;
  const until = Math.min(parent.data?.attempt.duration ?? 0, (at ?? 0) + 25);
  // 从出问题之前顾客刚说完的那句话接上，这句要在这一段结束之前；之前顾客还没开过口，就从头来
  const cue = at === null ? undefined : parent.data?.attempt.lines.findLast(l => l.who === 'customer' && l.end <= at && l.end < until);
  const segment = parent.data && checkId && at !== null ? { checkId, start: cue?.end ?? 0, end: until } : null;

  const save = async () => {
    const r = kept.current;
    if (!r) return;
    const form = new FormData();
    const { video, staffAudio, customerAudio, ...meta } = r;
    form.set('video', video, 'video.webm'); form.set('staffAudio', staffAudio, 'staff.webm'); form.set('customerAudio', customerAudio, 'customer.webm');
    form.set('meta', JSON.stringify(meta));
    try { const a = await upload<Attempt>('/attempts', form); kept.current = null; go(`/attempt/${a.id}`); }
    catch (e) { setPhase('unsaved'); setError(message(e)); }
  };
  const end = async (dropped = false) => {
    const c = talk.current;
    if (!c) return;
    talk.current = null;
    setPhase('saving'); setError('');
    try {
      const r = await c.finish();
      if (!r.spoke) throw new Error(dropped ? '断线了，还没录到你说话。请重新开始。' : '没录到你说话，这次不打分。检查一下麦克风，再来一次。');
      kept.current = r;
    } catch (e) { setPhase('ready'); setError(message(e)); return; } finally { release(); }
    if (dropped) setPhase('dropped'); else await save();
  };
  const open = async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: { width: 960, height: 540, facingMode: 'user' } });
      camera.current = stream;
      if (!video.current) { release(); return; }
      video.current.srcObject = stream;
      setPhase('preview');
    } catch (e) { release(); setError(deviceError(e)); }
  };
  const begin = async () => {
    const stream = camera.current;
    if (!stream || !video.current) return;
    setError(''); setSure(false); setSnap({ seconds: 0, lines: [], reading: null }); setPhase('connecting');
    try {
      const c = new Conversation(stream, { levelId, mode, staff, parentId, segment, focus, guest: level.data?.guest ?? null }, {
        change: setSnap, end: () => void end(), drop: () => void end(true),
      });
      talk.current = c;
      await c.connect(video.current);
      setPhase('talking');
    } catch (e) {
      void talk.current?.hangUp(); talk.current = null; release();
      setPhase('ready'); setError(deviceError(e));
    }
  };

  if (!level.data || (parentId && !parent.data) || (focus && !mine.data)) return <Wait error={level.error || parent.error || mine.error} text={other ? '正在请另一位顾客过来' : undefined} to={HOME.staff} back="返回练习" />;
  if (parentId && !segment) return <Wait error="这一条没有对应的时间点，不能单独重练。" to={`/level/${levelId}`} back="从头练" />;
  if (focus && !topic) return <Wait error="这一条现在不用专门练。" to={HOME.staff} back="看接下来练什么" />;
  const { customer, facts, title, brief } = level.data;
  const said = snap.lines.findLastIndex(l => l.who === 'customer');
  const left = MAX_SECONDS - snap.seconds;
  const live = phase === 'preview' || phase === 'connecting' || phase === 'talking';
  // 考试不给提示，顾客什么心情也不写
  const mood = mode === 'exam' ? null : snap.reading?.mood ?? '认真听';
  const tense = mood !== null && TENSE.includes(mood);
  return <main className={phase === 'talking' ? 'room calling' : 'room'}>
    {phase === 'talking' ? <section className="call">
      <div className="caller"><h2>{customer.name}{mood && <span className={tense ? 'tense' : ''}>{mood}</span>}</h2>
        <Voice loud={() => talk.current?.loudness ?? 0} yours={() => talk.current?.yours ?? false} tense={tense} />
        <ul ref={list}>{snap.lines.length ? snap.lines.map((l, i) => <li key={i} className={i === said ? 'latest' : l.who}>{l.text}</li>) : <li className="latest">{customer.name}来了，先听听怎么说</li>}</ul></div>
      <div className="row"><button type="button" onClick={() => { if (mode === 'exam' && !sure) setSure(true); else void end(); }}>{sure ? '再点一次，交卷' : '结束对话'}</button><span>{left <= WARN_SECONDS ? `还剩 ${Math.ceil(left)} 秒` : clock(snap.seconds)}</span></div>
    </section>
    : <section className="talk">
      {phase === 'saving' ? <p className="say" role="status">正在保存录像，先别关页面</p>
        : phase === 'dropped' ? <><p className="say">断线了，已经录到 {clock(snap.seconds)}</p><p>可以就用这一段打分，也可以重新来一次。重新来的话，这一段就不留了。</p><div className="row"><Action className="main" run={save} busyText="正在保存">用这一段打分</Action><button type="button" onClick={() => { kept.current = null; setPhase('ready'); }}>重新来一次</button></div></>
        : phase === 'unsaved' ? <><p className="say">这次对话还没存上</p><p role="alert">{error}</p><div className="row"><Action run={save} busyText="正在保存">重新保存</Action><button type="button" onClick={() => go(HOME.staff)}>不要了</button></div></>
        : <><h1>{other ? `换个顾客考：${title}` : mode === 'exam' ? `考试：${title}` : mode === 'retry' ? `重练：${title}` : focus ? `专练：${title}` : title}</h1><p className="lead">{mode === 'retry' ? cue ? `从上次的 ${moment(cue.start)} 接着练，${customer.name}会把当时那句话再说一遍。` : `从开头练起，${customer.name}会先开口。` : brief}</p>{topic && <div className="stack"><h3>这次专门练</h3><p className="lead"><b>{topic.text}</b></p></div>}
          {mode !== 'retry' && !topic && level.data.story && <div className="stack"><h3>失败经过</h3><p>{level.data.story}</p></div>}
          <p>{phase === 'ready' ? '最多 5 分钟，谈完就点结束。' : face === 'lost' ? '还没看到你的脸。坐到画面中间，让脸上有光。' : face ? '看清你的脸了，可以开始。' : '看看你的画面，脸要在中间、看得清。'}{mode === 'exam' ? '考试的录像和分数，店长能看到。' : '录像只有你自己能看到。'}</p>
          {error && <p className="alert" role="alert">{error}</p>}
          <div className="row">{phase === 'ready' ? <Action className="main" run={open} busyText="正在打开">打开摄像头</Action> : <button type="button" className="main" disabled={phase === 'connecting'} onClick={() => void begin()}>{phase === 'connecting' ? '正在接通' : '开始对话'}</button>}<button type="button" onClick={() => go(HOME.staff)}>先不练</button></div></>}
    </section>}
    <FaceVideo video={video} judge={judge} className={live ? 'me' : 'me off'} autoPlay muted playsInline
      label={phase !== 'talking' || mode === 'exam' || !face ? '' : face === 'lost' ? '没看到脸' : FACING[face] + (downFor ? ` ${downFor} 秒` : '')} />
    <aside className="info"><h2>业务资料</h2><dl>{facts.map(f => <div key={f.id}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl></aside>
  </main>;
}
