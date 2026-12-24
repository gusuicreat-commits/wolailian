// 从画面里量出来的头和表情。浏览器边录边量，服务端据此打分，成绩页照着画。

/** 头朝哪边，按度算。down 越大头越低，side 是左右转。eyes 是眼睛往下看了多少，0 到 1。 */
export interface Posture { down: number; side: number; eyes: number }
/** 脸上几处动作的幅度，0 到 1。 */
export interface Moves { frown: number; droop: number; smile: number }
export interface Pose extends Posture, Moves {}
/** pose 为 null 表示这一刻画面里没有脸。 */
export interface FacePoint { at: number; pose: Pose | null }
export interface Span { start: number; end: number }
/** usual 是这个人平时的姿势，looking 是看着顾客的时间占几成，faced 是正对着顾客、表情量得准的时段，beamed 是 smiles 里抬着头的那些时候。 */
export interface FaceReading { usual: Posture; looking: number; faced: Span[]; downs: Span[]; smiles: Span[]; beamed: Span[]; frowns: Span[]; droops: Span[] }

/** 每秒记几次。 */
export const FACE_RATE = 4;
/** 比平时低了这么多度就算低头，偏得超过这么多度算看别处。 */
const DOWN = 15, ASIDE = 25;
/** 眼睛从平看到完全朝下，约合这么多度。 */
const EYES = 40;
/** 往下看了多少度，头低的加上眼睛朝下的：头只低一点、眼睛看着桌面，顾客看到的也是低着头。 */
const low = (p: Posture) => p.down + p.eyes * EYES;
/** 左右偏在这么多度以内，算大致朝着镜头；上下差在这么多度以内，算同一堆。 */
const FRONT = 20, PILE = 8;
/** 看见脸的时间不到 2 秒，或者大半时间没在量（页面切到了后台），都量不准，就当没量到。 */
const ENOUGH = 2, COVERED = 0.5;
/** 实际每秒量了几次：长录像会少到 2 次，再少就是漏量了。 */
function rateOf(points: FacePoint[]): number {
  const gaps = points.slice(1).map((p, i) => p.at - points[i]!.at).sort((a, b) => a - b);
  return within(1 / (gaps[gaps.length >> 1] ?? 1), 2, FACE_RATE);
}
/** 低头、笑、皱眉和撇嘴至少持续这么多秒才记；中间断开不到半秒算同一次。 */
const LASTS = { down: 1, smile: 0.5, cross: 2 }, GAP = 0.5;

const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** 相差多少，按存下来的精度算，免得小数的零头让一样的脸判得不一样。 */
const apart = (a: number, b: number, by: number) => Math.round((a - b) * by) / by;
/** 够不够 seconds 秒。 */
export const lasts = ({ start, end }: Span, seconds: number) => apart(end, start, 100) >= seconds;
/** 存下来用的：角度留一位小数，幅度留两位。 */
export const rounded = (pose: Pose): Pose =>
  Object.fromEntries(Object.entries(pose).map(([k, v]) => { const by = k === 'down' || k === 'side' ? 10 : 100; return [k, Math.round(v * by) / by]; })) as unknown as Pose;

/**
 * 摄像头架得高一点低一点，正对着顾客时量出来的角度都不一样，所以拿每个人自己抬着头时的样子比。
 * 角度会聚成几堆，抬头一堆、低头一堆，取最靠上、够 2 秒的那一堆，不管低头的时间占多少。
 * 转开脸时量出来的上下角度不准，只看大致朝着镜头的时刻。
 */
function headUp(points: FacePoint[]): Posture | null {
  const poses = points.flatMap(p => p.pose ?? []);
  const enough = Math.floor(ENOUGH * rateOf(points));
  if (poses.length < enough) return null;
  const front = poses.filter(p => Math.abs(p.side) <= FRONT);
  const all = (front.length < enough ? poses : front).sort((a, b) => low(a) - low(b));
  /** 从第 i 个起，PILE 度以内有几个。 */
  let to = 0;
  const near = all.map(p => { while (to < all.length && low(all[to]!) - low(p) <= PILE) to++; return to; }).map((end, i) => end - i);
  // 往下 PILE 度以内没有更密的，才是一堆的中间，不是边上零星几个
  const top = near.findIndex((n, i) => n >= enough && near.slice(i, i + n).every(other => other <= n));
  const pile = top < 0 ? all : all.slice(top, top + near[top]!);
  const middle = (k: keyof Posture) => pile.map(p => p[k]).sort((a, b) => a - b)[pile.length >> 1]!;
  return { down: middle('down'), side: middle('side'), eyes: middle('eyes') };
}
/** 平看时眼睛最多朝下这么多，再多就是整段都没抬过眼。 */
const OPEN = 0.25;
/** 平时最多低这么多度：眼睛是平看的，说明镜头架得高；整段都没抬过眼的，不能把低头当成平时的样子。 */
const HIGH = 20, LOWEST = 10;
/** 这个人平时的姿势，限在合理范围里，免得从头低到尾的人反而被当成一直抬着头。 */
export function usualPose(points: FacePoint[]): Posture {
  const up = headUp(points);
  return up ? { down: within(up.down, -5, up.eyes > OPEN ? LOWEST : HIGH), side: within(up.side, -20, 20), eyes: Math.min(up.eyes, OPEN) } : { down: 5, side: 0, eyes: 0.1 };
}
export type Facing = 'look' | 'down' | 'aside';
/** 比平时往下看了多少度。 */
export const lowerBy = (pose: Posture, usual: Posture) => apart(low(pose), low(usual), 10);
const lowered = (pose: Posture, usual: Posture) => lowerBy(pose, usual) >= DOWN;
const turned = (pose: Posture, usual: Posture) => Math.abs(apart(pose.side, usual.side, 10)) > ASIDE;
const facing = (pose: Posture, usual: Posture): Facing => lowered(pose, usual) ? 'down' : turned(pose, usual) ? 'aside' : 'look';

export type Move = keyof Moves;
export const MOVES: Record<Move, string> = { frown: '皱眉', droop: '撇嘴', smile: '在笑' };
/** 比本人放松时多出这么多才算。 */
const MORE: Moves = { frown: 0.1, droop: 0.2, smile: 0.35 };
export const smiling = (pose: Pose) => apart(pose.smile, 0, 100) >= MORE.smile;
/** 眼睛朝下时眉毛跟着往下压，量出来像皱眉，不作数。 */
const upright = (pose: Posture, usual: Posture) => lowerBy(pose, usual) < 12;
/** 正对着顾客，表情量得准。放松时的样子和算分的表情，都只看这样的时刻。 */
const faced = (pose: Posture, usual: Posture) => facing(pose, usual) === 'look' && upright(pose, usual);
/** 笑看嘴角，低着头也量得准，顾客也看得见；转开脸的不算。 */
const readable = (pose: Posture, usual: Posture, k: Move) => k === 'smile' ? !turned(pose, usual) : upright(pose, usual);
/** 这个人放松时的脸：天生皱着眉、嘴角朝下的，不能算在他头上。笑不这么比，不然从头笑到尾的人反而成了没笑。 */
export function calmMoves(points: FacePoint[], usual: Posture): Moves {
  const all = points.flatMap(p => p.pose && faced(p.pose, usual) ? [p.pose] : []);
  const low = (k: Move) => all.map(p => p[k]).sort((a, b) => a - b)[Math.floor((all.length - 1) * 0.1)] ?? 0;
  return { frown: low('frown'), droop: low('droop'), smile: 0 };
}
/** 比本人放松时多出来多少，1 是刚好算。 */
const over = (pose: Pose, calm: Moves, k: Move) => apart(pose[k], calm[k], 100) / MORE[k];
/** 这一刻最明显的一个表情，没有就是 null。 */
export function moveOf(pose: Pose, usual: Posture, calm: Moves): Move | null {
  const [most] = (Object.keys(MOVES) as Move[]).filter(k => readable(pose, usual, k)).map(k => [k, over(pose, calm, k)] as const).sort((a, b) => b[1] - a[1]);
  return most && most[1] >= 1 ? most[0] : null;
}

function spans(points: FacePoint[], on: (p: FacePoint) => boolean, least: number, duration: number): Span[] {
  const found: Span[] = [];
  points.forEach((p, i) => {
    if (!on(p)) return;
    const end = Math.min(points[i + 1]?.at ?? duration, p.at + GAP, duration);
    const last = found.at(-1);
    if (last && p.at - last.end < GAP) last.end = end; else found.push({ start: p.at, end });
  });
  return found.filter(s => lasts(s, least));
}

/** 头低得太深、转得太偏，画面里就找不到脸了：这样消失的，在重新看见脸之前都还算低头、看别处。null 是人不在画面里。 */
export const nextFacing = (last: Facing | null, pose: Posture | null, usual: Posture): Facing | null =>
  pose ? facing(pose, usual) : last === 'look' ? null : last;
export function facings(points: FacePoint[], usual: Posture): (Facing | null)[] {
  let last: Facing | null = null;
  return points.map(p => last = nextFacing(last, p.pose, usual));
}
/** 录像播到 now 时算什么。那一刻没量过，是 null。 */
export function facingAt(points: FacePoint[], states: (Facing | null)[], now: number): Facing | null {
  const i = points.findLastIndex(p => p.at <= now);
  return i >= 0 && now - points[i]!.at <= 1 ? states[i]! : null;
}

/** 从 from 到 to，看着顾客的时间占几成。这一段没量够就是 null，不能当成没看。 */
export function lookingShare(points: FacePoint[], usual: Posture, from: number, to: number): number | null {
  const states = facings(points, usual).filter((_, i) => points[i]!.at >= from && points[i]!.at <= to);
  if (!states.length || states.length < (to - from) * rateOf(points) * COVERED) return null;
  return states.filter(s => s === 'look').length / states.length;
}

/** 说一句话的工夫里，看着顾客的时间占几成。只算看得见他的时候，看见的不到一半就是 null。 */
export function lookingDuring(points: FacePoint[], states: (Facing | null)[], from: number, to: number): number | null {
  const time = (on: (state: Facing) => boolean) => points.reduce((sum, p, i) => {
    const state = states[i], end = Math.min(points[i + 1]?.at ?? Infinity, p.at + GAP);
    return state && on(state) ? sum + Math.max(0, Math.min(to, end) - Math.max(from, p.at)) : sum;
  }, 0);
  const seen = time(() => true);
  return seen > 0 && seen >= (to - from) * COVERED ? time(state => state === 'look') / seen : null;
}

/** 隔了 1 秒以上没量的时段，比如页面切到了后台，那时抬没抬头说不上来。 */
export const unmeasured = (points: FacePoint[], duration: number): Span[] =>
  [0, ...points.map(p => p.at)].map((start, i) => ({ start, end: points[i]?.at ?? duration })).filter(s => s.end - s.start > 1);

export function readFace(points: FacePoint[], duration: number): FaceReading | null {
  if (!headUp(points)) return null;
  const usual = usualPose(points);
  const looking = lookingShare(points, usual, 0, duration);
  if (looking === null) return null;
  const states = facings(points, usual), calm = calmMoves(points, usual);
  const at = new Map(points.map((p, i) => [p, states[i]]));
  // 看着别处时，不是做给顾客看的，量得也不准
  const doing = (p: FacePoint, k: Move) => p.pose !== null && !turned(p.pose, usual) && readable(p.pose, usual, k) && over(p.pose, calm, k) >= 1;
  const moved = (k: Move, least: number) => spans(points, p => doing(p, k), least, duration);
  return {
    usual, looking, faced: spans(points, p => p.pose !== null && faced(p.pose, usual), 0, duration),
    downs: spans(points, p => at.get(p) === 'down', LASTS.down, duration),
    smiles: moved('smile', LASTS.smile), beamed: spans(points, p => doing(p, 'smile') && at.get(p) === 'look', 0, duration), frowns: moved('frown', LASTS.cross), droops: moved('droop', LASTS.cross),
  };
}
