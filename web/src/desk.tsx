import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { calmMoves, facingAt, facings, lookingShare, lowerBy, moveOf, MOVES, readFace, rounded, usualPose, type FacePoint, type FaceReading, type Facing, type Move, type Moves, type Posture } from '../../shared/face.ts';
import { longestQuiet, measureSound, SOUND_RATE, toneAt, unblinked, usualTone, type Sound } from '../../shared/signal.ts';
import type { Line } from '../../shared/types.ts';
import { bytes } from './api.ts';
import { draw, openReader, readFrame } from './face.ts';
import { moment } from './ui.tsx';

type Who = Line['who'];
const COLOR: Record<Who, string> = { staff: '#4fd3f0', customer: '#ffa24d' };
const HOT = '#ffd84a', GRID = '#34383d', SUB = '#a9aeb4', INK = '#f0f0ee', DARK = '#121416';
/** 每种表情看脸上哪几处。 */
const SPOTS: Record<Move | 'down', number[]> = { frown: [107, 336, 66, 296], droop: [61, 291], smile: [61, 291], down: [10, 1, 152] };

interface Reading { points: FacePoint[]; done: boolean; /** 没看完就断了 */ broken: boolean; sound: Sound | null; mute: boolean }
const NOTHING: Reading = { points: [], done: false, broken: false, sound: null, mute: false };
async function hear(src: string, stop: AbortSignal) {
  const file = await bytes(src, stop);
  const heard = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(file);
  stop.throwIfAborted();
  // 两个人可能各录在一个声道里，合起来再量
  const all = Array.from({ length: heard.numberOfChannels }, (_, i) => heard.getChannelData(i));
  return measureSound(all[0]!.map((_, i) => all.reduce((s, c) => s + c[i]!, 0) / all.length), heard.sampleRate);
}
/** 等录像走到这一步。打不开、二十秒没动静，都当失败，不一直等。 */
const reach = (film: HTMLVideoElement, event: 'loadedmetadata' | 'seeked') => new Promise<void>((ok, bad) => {
  if (film.error) { bad(new Error('录像打不开')); return; }
  const done = new AbortController(), { signal } = done;
  const timer = setTimeout(() => { done.abort(); bad(new Error('录像一直没打开')); }, 20_000);
  const end = (go: () => void) => () => { clearTimeout(timer); done.abort(); go(); };
  film.addEventListener(event, end(ok), { signal });
  film.addEventListener('error', end(() => bad(new Error('录像打不开'))), { signal });
});
/** 录像还没打开时跳到第 0 秒，浏览器不会回应，所以先等它打开。 */
async function seekTo(film: HTMLVideoElement, at: number) {
  if (!film.readyState) await reach(film, 'loadedmetadata');
  const there = reach(film, 'seeked');
  film.currentTime = at;
  await there;
}

/** 打开页面时在本机把录像从头看一遍、声音听一遍，边看边出结果。saved 是上次已经看完存下来的，有就不再看。 */
function useReading(src: string, video: boolean, duration: number, saved: FacePoint[] | null, tell?: (points: FacePoint[], broken: boolean) => void): Reading {
  const [reading, setReading] = useState(NOTHING);
  const latest = useRef(tell);
  latest.current = tell;
  useEffect(() => {
    let live = true;
    const film = document.createElement('video'), stop = new AbortController(), points: FacePoint[] = [];
    setReading(saved ? { ...NOTHING, points: saved, done: true } : NOTHING);
    const put = (part: Partial<Reading>) => { if (live) setReading(r => ({ ...r, ...part })); };
    hear(src, stop.signal).then(sound => put({ sound }), (e: unknown) => { if (!live) return; console.error('声音没读出来', e); put({ mute: true }); });
    void (async () => {
      if (!video || saved) return;
      film.muted = true; film.preload = 'auto'; film.src = src;
      const reader = await openReader();
      // 长录像每秒少看几次，最少两次，免得等太久
      const each = 1 / Math.max(2, Math.min(4, 480 / duration));
      for (let at = 0, n = 1; at < duration && live; at += each, n++) {
        await seekTo(film, at);
        const face = readFrame(reader, film);
        points.push({ at, pose: face && rounded(face.pose) });
        if (n % 20 === 0) put({ points: [...points] });
      }
      const steady = unblinked(points);
      put({ points: steady, done: true });
      if (live) latest.current?.(steady, false);
    })().catch((e: unknown) => { if (!live) return; console.error('录像没看成', e); put({ points: [...points], done: true, broken: true }); latest.current?.(points, true); });
    return () => { live = false; stop.abort(); film.removeAttribute('src'); film.load(); };
  }, [src, video, duration, saved]);
  return reading;
}

/** 播到第几秒了。 */
export function useClock(media: RefObject<HTMLMediaElement | null>) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    let frame = 0;
    const step = () => { const at = media.current?.currentTime ?? 0; setNow(n => Math.abs(n - at) > 0.04 ? at : n); frame = requestAnimationFrame(step); };
    step();
    return () => cancelAnimationFrame(frame);
  }, [media]);
  return now;
}

type Names = Record<Who, string>;
/** 员工的脸。track 和 states 是每一刻的样子、看着顾客还是低头。 */
interface Staff { track: FacePoint[]; states: (Facing | null)[]; usual: Posture; calm: Moves; name: string }

/** 录像，标出员工的脸。 */
export function Stage({ src, video, staff }: { src: string; video: RefObject<HTMLVideoElement | null>; staff: Staff }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(staff);
  latest.current = staff;
  const redraw = useRef(() => {});
  useEffect(() => {
    const film = video.current!, c = canvas.current!, stop = new AbortController();
    let reader: Awaited<ReturnType<typeof openReader>> | null = null, last = 0;
    const look = () => {
      if (!reader || !film.videoWidth || film.readyState < 2) return;
      last = performance.now();
      const face = readFrame(reader, film), g = c.getContext('2d')!, { track, states, usual, calm, name } = latest.current;
      c.width = film.videoWidth; c.height = film.videoHeight;
      if (!face) return;
      const down = facingAt(track, states, film.currentTime) === 'down', move = moveOf(face.pose, usual, calm);
      const { left, top } = draw(c, face.points, COLOR.staff, [...down ? SPOTS.down : [], ...move ? SPOTS[move] : []], HOT);
      const text = [name, down && '低头', move && MOVES[move]].filter(Boolean).join(' '), size = Math.max(13, c.width / 46);
      g.font = `600 ${size}px "PingFang SC","Microsoft YaHei",sans-serif`;
      const wide = g.measureText(text).width + size, x = Math.min(left, c.width - wide), y = Math.max(0, top - size * 1.8);
      g.fillStyle = down || move ? HOT : COLOR.staff; g.fillRect(x, y, wide, size * 1.5); g.fillStyle = DARK; g.fillText(text, x + size / 2, y + size * 1.1);
    };
    redraw.current = look;
    const step = () => { if (stop.signal.aborted) return; film.requestVideoFrameCallback(step); if (performance.now() - last >= 60) look(); };
    for (const moved of ['loadeddata', 'seeked']) film.addEventListener(moved, look, { signal: stop.signal });
    openReader().then(r => { if (stop.signal.aborted) return; reader = r; look(); step(); }, (e: unknown) => console.error('看脸的模型没打开', e));
    return () => stop.abort();
  }, [video, src]);
  // 量完整段才知道本人平时什么样，停着的画面要重标一次
  useEffect(() => redraw.current(), [staff]);
  return <div className="film"><video ref={video} src={src} preload="auto" playsInline onClick={e => void (e.currentTarget.paused ? e.currentTarget.play() : e.currentTarget.pause())} /><canvas ref={canvas} aria-hidden="true" /></div>;
}

export interface Mark { at: number; text: string }
/** 员工脸上的一段表情。bad 是要扣分的。 */
interface Look { start: number; end: number; text: string; bad: boolean }
const looksOf = (face: FaceReading): Look[] => [
  ...face.frowns.map(s => ({ ...s, text: '皱眉', bad: true })), ...face.droops.map(s => ({ ...s, text: '撇嘴', bad: true })), ...face.smiles.map(s => ({ ...s, text: '笑', bad: false }))];
interface Shown { lines: Line[]; duration: number; marks: Mark[]; sound: Sound | null; staff: Staff; downs: { start: number; end: number }[]; looks: Look[] | null; quiet: { start: number; end: number } | null; staffSeen: boolean }

/** 问题、声音、抬头低头、表情，都对着同一条时间。 */
function Timeline({ media, now, shown, quietText }: { media: RefObject<HTMLMediaElement | null>; now: number; shown: Shown; quietText: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [wide, setWide] = useState(0);
  const { duration, marks, lines, sound, staff, downs, looks, quiet, staffSeen } = shown;
  const LEFT = 84, RIGHT = 14, height = 104 + (staffSeen ? 62 : 0) + (looks ? 40 : 0);
  useEffect(() => { const o = new ResizeObserver(([e]) => setWide(e!.contentRect.width)); o.observe(canvas.current!); return () => o.disconnect(); }, []);
  useEffect(() => {
    const c = canvas.current!, dense = devicePixelRatio, g = c.getContext('2d')!;
    c.width = wide * dense; c.height = height * dense; g.scale(dense, dense);
    const x = (at: number) => LEFT + (at / duration) * (wide - LEFT - RIGHT);
    const band = (s: { start: number; end: number }, y: number, h: number) => { g.fillStyle = '#ffd84a26'; g.fillRect(x(s.start), y, x(s.end) - x(s.start), h); };
    g.font = '14px "PingFang SC","Microsoft YaHei",sans-serif'; g.fillStyle = SUB; g.fillText('问题', 14, 23); g.fillText('声音', 14, 74);
    if (quiet) {
      band(quiet, 34, height - 42);
      const middle = x((quiet.start + quiet.end) / 2), room = x(quiet.end) - x(quiet.start);
      if (g.measureText(quietText).width < room) { g.fillStyle = HOT; g.textAlign = 'center'; g.fillText(quietText, middle, 74); g.textAlign = 'left'; }
    }
    for (const m of marks) { g.fillStyle = now >= m.at - 0.1 && now < m.at + 4 ? HOT : INK; g.beginPath(); g.arc(x(m.at), 18, 5, 0, 7); g.fill(); }
    // 文字稿没写到、但确实有声音的地方画成灰的
    if (sound) { g.fillStyle = SUB; g.globalAlpha = 0.5; sound.level.forEach((v, i) => { const s = i / SOUND_RATE, h = Math.min(34, (v + 50) * 0.9); if (h > 2 && !lines.some(l => s >= l.start && s <= l.end)) g.fillRect(x(s), 69 - h / 2, 1, h); }); }
    for (const l of lines) for (let i = Math.floor(l.start * SOUND_RATE); i < l.end * SOUND_RATE; i++) {
      const at = i / SOUND_RATE, h = sound ? Math.max(2, Math.min(34, ((sound.level[i] ?? -60) + 50) * 0.9)) : 6;
      g.fillStyle = COLOR[l.who]; g.globalAlpha = at <= now ? 1 : 0.45; g.fillRect(x(at), 69 - h / 2, Math.max(1, (x(1) - x(0)) / SOUND_RATE - 0.5), h);
    }
    g.globalAlpha = 1;
    const curve = (name: string, y: number, h: number, color: string, values: { at: number; v: number | null }[]) => {
      g.fillStyle = SUB; g.fillText(name, 14, y + h / 2 + 5);
      g.fillStyle = GRID; g.fillRect(LEFT, y + h, wide - LEFT - RIGHT, 1);
      g.strokeStyle = color; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
      let broken = true;
      for (const { at, v } of values) { if (v !== null) { const py = y + h * (1 - Math.min(1, Math.max(0, v))); if (broken) g.moveTo(x(at), py); else g.lineTo(x(at), py); } broken = v === null; }
      g.stroke();
    };
    let y = 104;
    if (staffSeen) { for (const d of downs) band(d, y, 44); curve(`${staff.name}抬头`, y, 44, COLOR.staff, staff.track.map(p => ({ at: p.at, v: p.pose && 0.85 - lowerBy(p.pose, staff.usual) / 50 }))); y += 62; }
    if (looks) {
      g.fillStyle = SUB; g.fillText(`${staff.name}表情`, 14, y + 17); g.fillStyle = GRID; g.fillRect(LEFT, y + 11, wide - LEFT - RIGHT, 1);
      for (const s of looks) {
        const from = x(s.start), room = Math.max(4, x(s.end) - from);
        g.fillStyle = s.bad ? HOT : COLOR.staff; g.beginPath(); g.roundRect(from, y, room, 23, 4); g.fill();
        if (g.measureText(s.text).width + 8 < room) { g.fillStyle = DARK; g.fillText(s.text, from + 5, y + 17); }
      }
    }
    g.fillStyle = '#fff'; g.fillRect(x(now) - 1, 6, 2, height - 12);
  }, [wide, now, shown, height, quietText]);
  const jump = (at: number) => { if (media.current) media.current.currentTime = Math.min(duration - 0.1, Math.max(0, at)); };
  const key = (e: KeyboardEvent) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); jump(now + by); } };
  return <canvas ref={canvas} className="timeline" style={{ height }} role="slider" tabIndex={0} aria-label="播放位置" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(now)} aria-valuetext={moment(now)}
    onKeyDown={key} onClick={e => { const box = e.currentTarget.getBoundingClientRect(); jump(((e.clientX - box.left - LEFT) / (wide - LEFT - RIGHT)) * duration); }} />;
}

function Voice({ sound, lines, now, names }: { sound: Sound; lines: Line[]; now: number; names: Names }) {
  const usual = useMemo(() => ({ staff: usualTone(sound, lines, 'staff'), customer: usualTone(sound, lines, 'customer') }), [sound, lines]);
  const who = lines.findLast(l => now >= l.start && now <= l.end + 0.2)?.who;
  const tone = toneAt(sound, now, lines, usual);
  const part = (name: string, by: number | undefined, enough: number, up: string, low: string) => <div>{name}<b>{by === undefined ? '—' : Math.abs(by) < enough ? '差不多' : by > 0 ? up : low}</b>
    <i><u style={{ width: `${by === undefined ? 0 : Math.min(100, Math.max(4, 50 + (by / enough) * 14))}%`, background: who && COLOR[who] }} /></i></div>;
  return <section className="card"><h2>{who ? `${names[who]}的语气，和本人整段比` : '语气'}</h2><div className="voice">{part('音高', tone?.pitch, 0.12, '偏高', '偏低')}{part('音量', tone?.level, 3, '偏大', '偏小')}</div></section>;
}

/**
 * 分析台：左边是录像和时间轴，右边是语气和 children。
 * read 是练习时已经量好、用来打分的结果，saved 是店里的录像上次量好存下来的，有就照它写，不另算一套。
 */
export function Desk({ title, numbers, head, src, kind, duration, lines, names, marks, media, read, saved = null, tell, before, below, children }: {
  title: ReactNode; numbers: [string, ReactNode][]; head?: ReactNode; src: string; kind: 'video' | 'audio'; duration: number; lines: Line[]; names: Names;
  marks: Mark[]; media: RefObject<HTMLMediaElement | null>; read?: { face: FaceReading | null; points: FacePoint[] }; saved?: FacePoint[] | null; /** 店里的录像从头量完了 */ tell?: (points: FacePoint[], broken: boolean) => void; /** 重练时并排放上一次的那一段，now 是这一次的说明。 */ before?: { old: ReactNode; now: string } | null; /** 两栏下面通栏的一块 */ below?: ReactNode; children: ReactNode;
}) {
  const reading = useReading(src, kind === 'video', duration, saved, tell);
  const now = useClock(media);
  const [playing, setPlaying] = useState(false);
  const staff = useMemo<Staff>(() => {
    // 打过分的用当时量的
    const track = read ? read.points : reading.points, usual = read?.face ? read.face.usual : usualPose(track);
    return { track, states: facings(track, usual), usual, calm: calmMoves(track, usual), name: names.staff };
  }, [reading.points, read?.face, read?.points, names.staff]);
  const shown = useMemo<Shown>(() => {
    const { track, states, usual } = staff;
    // 店里的录像现量，至少低头 1 秒才算
    const downs = read ? read.face?.downs ?? [] : track.flatMap((p, i) => states[i] === 'down' ? [{ start: p.at, end: track[i + 1]?.at ?? (reading.done && !reading.broken ? duration : p.at) }] : [])
      .reduce<{ start: number; end: number }[]>((all, d) => { const last = all.at(-1); if (last && d.start - last.end < 0.01) last.end = d.end; else all.push({ ...d }); return all; }, []).filter(d => d.end - d.start >= 1);
    const seen = track.filter(p => p.pose).length;
    const rest = longestQuiet(lines, reading.sound), face = read ? read.face : reading.done ? readFace(track, duration) : null;
    return { lines, duration, marks, sound: reading.sound, staff, downs, looks: face && looksOf(face), quiet: rest && Math.round(rest.end - rest.start) >= 2 ? rest : null,
      staffSeen: read ? read.face !== null : reading.done ? lookingShare(track, usual, 0, duration) !== null && seen >= 8 && seen >= track.length * 0.1 : seen > 0 };
  }, [staff, reading, lines, duration, marks, read]);
  const low = Math.round(shown.downs.reduce((s, d) => s + d.end - d.start, 0)), stopped = shown.quiet ? Math.round(shown.quiet.end - shown.quiet.start) : 0;
  const waiting = kind === 'video' && !read && !reading.done;
  const all: [string, ReactNode][] = [...(kind === 'video' && (waiting || shown.staffSeen) ? [[`${names.staff}低头`, waiting ? '正在量' : low ? `${low} 秒` : '没有'] as [string, ReactNode]] : []), ...(stopped ? [['最长沉默', `${stopped} 秒`] as [string, ReactNode]] : []), ...numbers];
  const line = lines.findLast(l => now >= l.start && now <= l.end + 0.2);
  const silent = shown.quiet && now > shown.quiet.start && now < shown.quiet.end;
  const listen = { onPlay: () => setPlaying(true), onPause: () => setPlaying(false) };
  const stage = <Stage src={src} video={media as RefObject<HTMLVideoElement | null>} staff={staff} />;
  return <main className="desk">
    <header><div>{title}</div><dl>{all.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>{head}</header>
    <div className={`cols ${kind}`}><div className="left" onPlayCapture={e => { if (e.target === media.current) listen.onPlay(); }} onPauseCapture={e => { if (e.target === media.current) listen.onPause(); }}>
      {kind === 'video' ? before ? <div className="compare">{before.old}<figure><figcaption>{before.now}</figcaption>{stage}</figure></div> : stage : <audio ref={media as RefObject<HTMLAudioElement | null>} src={src} preload="auto" />}
      <div className="now"><button type="button" onClick={() => { const m = media.current; if (m) void (m.paused ? m.play() : m.pause()); }} aria-label={playing ? '暂停' : '播放'}>{playing ? '❚❚' : '▶'}</button><time>{moment(now)} / {moment(duration)}</time>
        <p>{line ? `${names[line.who]}：${line.text}` : silent ? `没人说话，已经 ${Math.floor(now - shown.quiet!.start)} 秒` : ''}</p></div>
      <Timeline media={media} now={now} shown={shown} quietText={`沉默 ${stopped} 秒`} />
      {read && !read.face && kind === 'video' && <p className="empty">这次没看清脸，所以没记下低头和表情。坐在画面中间、镜头和眼睛差不多高、脸上有光，下次就有了。</p>}
      {reading.broken && <p className="empty">{reading.points.length ? `录像看到 ${moment(reading.points.at(-1)!.at)} 就断了，画面上的分析只到这里。` : '这段画面没分析成，刷新页面可以再试一次。'}</p>}
      {reading.mute && <p className="empty">这段声音的高低没读出来，不影响上面的分析。</p>}
    </div>
    <div className="right">{reading.sound && <Voice sound={reading.sound} lines={lines} now={now} names={names} />}{children}</div></div>{below}
  </main>;
}
