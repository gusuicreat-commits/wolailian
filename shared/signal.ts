// 店里的录像：眨眼、语气和停顿。语气只给人看，不参与打分；都和本人在这段录像里的样子比。
import type { Line } from './types.ts';
import type { FacePoint } from './face.ts';

const at = (values: number[], share: number) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * share)]!;
/** 眨一下眼，那一刻量出来也像眼睛朝下。只朝下了一下、前后都没有的，按前后的算。 */
export const unblinked = (points: FacePoint[]): FacePoint[] => points.map((p, i) => {
  const before = points[i - 1]?.pose, after = points[i + 1]?.pose;
  return p.pose && before && after ? { ...p, pose: { ...p.pose, eyes: Math.min(p.pose.eyes, Math.max(before.eyes, after.eyes)) } } : p;
});

/** 每秒量几次声音。 */
export const SOUND_RATE = 20;
/** 音量按分贝；音高按赫兹，听不出音高时是 0。 */
export interface Sound { level: number[]; pitch: number[] }
/** 比这还轻就当没声音。 */
export const SILENT = -45;

export function measureSound(samples: Float32Array, rate: number): Sound {
  const step = Math.round(rate / SOUND_RATE), size = step * 2, short = Math.floor(rate / 400), long = Math.floor(rate / 70);
  const level: number[] = [], pitch: number[] = [];
  for (let from = 0; from + size + long <= samples.length; from += step) {
    let power = 0;
    for (let i = 0; i < size; i++) power += samples[from + i]! ** 2;
    const db = 10 * Math.log10(Math.max(power / size, 1e-8));
    level.push(db);
    if (db < SILENT + 5) { pitch.push(0); continue; }
    // 声音隔多久重复一次：错开一段再和自己比，最像的那一段就是一个周期
    const alike: number[] = [];
    for (let lag = short; lag <= long; lag++) {
      let both = 0, other = 0;
      for (let i = 0; i < size; i += 2) { both += samples[from + i]! * samples[from + i + lag]!; other += samples[from + i + lag]! ** 2; }
      alike.push(both / Math.sqrt((power / 2) * other || 1));
    }
    const top = Math.max(...alike);
    const first = alike.findIndex((v, i) => v > top * 0.88 && v >= (alike[i - 1] ?? -1) && v >= (alike[i + 1] ?? -1));
    pitch.push(top > 0.5 && first >= 0 ? rate / (short + first) : 0);
  }
  return { level, pitch };
}

export interface Tone { level: number; pitch: number }
const heard = (sound: Sound, from: number, to: number): Tone | null => {
  const range = [Math.max(0, Math.floor(from * SOUND_RATE)), Math.ceil(to * SOUND_RATE)] as const;
  const level = sound.level.slice(...range).filter(v => v > SILENT), pitch = sound.pitch.slice(...range).filter(v => v > 0);
  return level.length && pitch.length ? { level: at(level, 0.5), pitch: at(pitch, 0.5) } : null;
};
/** 一个人在整段里说话的中间水平，两个人叠着说的不算进去。 */
export function usualTone(sound: Sound, lines: Line[], who: Line['who']): Tone | null {
  const all: Sound = { level: [], pitch: [] };
  const others = lines.filter(l => l.who !== who);
  for (const l of lines) if (l.who === who) for (let i = Math.floor(l.start * SOUND_RATE); i < Math.min(sound.level.length, l.end * SOUND_RATE); i++) {
    if (others.some(o => i / SOUND_RATE >= o.start && i / SOUND_RATE < o.end)) continue;
    all.level.push(sound.level[i]!); all.pitch.push(sound.pitch[i]!);
  }
  return heard(all, 0, all.level.length / SOUND_RATE);
}
/** 正在说话的这个人，这半秒和本人平时比：音高差几成，音量差几分贝。刚开口、两个人一起说时不判断。 */
export function toneAt(sound: Sound, now: number, lines: Line[], usual: Partial<Record<Line['who'], Tone | null>>): (Tone & { who: Line['who'] }) | null {
  const line = lines.findLast(l => now >= l.start && now <= l.end), base = line && usual[line.who];
  if (!line || !base) return null;
  const from = Math.max(line.start, now - 0.5);
  if (now - from < 0.25 || lines.some(l => l.who !== line.who && l.start < now && l.end > from)) return null;
  const tone = heard(sound, from, now);
  return tone && { who: line.who, pitch: tone.pitch / base.pitch - 1, level: tone.level - base.level };
}

export interface Quiet { start: number; end: number }
/** 两句话之间没人说话的空当。抢话、叠着说的不算。 */
export function pauses(lines: Line[]): Quiet[] {
  const gaps: Quiet[] = [];
  let end: number | null = null;
  for (const l of [...lines].sort((a, b) => a.start - b.start)) {
    if (end !== null && l.start > end) gaps.push({ start: end, end: l.start });
    end = Math.max(end ?? 0, l.end);
  }
  return gaps;
}
/** 最长的一次没人说话。文字稿可能漏字，所以量到了声音就再对一遍：空当里和平时说话差不多响的，不算安静。 */
export function longestQuiet(lines: Line[], sound: Sound | null = null): Quiet | null {
  const gaps = pauses(lines);
  const speech = sound && lines.flatMap(l => sound.level.slice(Math.floor(l.start * SOUND_RATE), Math.ceil(l.end * SOUND_RATE))).filter(v => v > SILENT);
  // 录得很小声时，底噪也不能算说话
  const loud = speech?.length ? Math.max(SILENT, at(speech, 0.5) - 12) : SILENT;
  const quiet = !sound ? gaps : gaps.flatMap(g => {
    // 句子头尾的余音、碰一下桌子都很短，连着响三分之一秒以上才算有人说话
    const parts: Quiet[] = [];
    let from = g.start, run = 0;
    for (let i = Math.ceil(g.start * SOUND_RATE); i <= g.end * SOUND_RATE; i++) {
      if ((sound.level[i] ?? -80) > loud) { run++; continue; }
      if (run >= SOUND_RATE / 3) { parts.push({ start: from, end: (i - run) / SOUND_RATE }); from = i / SOUND_RATE; }
      run = 0;
    }
    return [...parts, { start: from, end: run >= SOUND_RATE / 3 ? g.end - run / SOUND_RATE : g.end }];
  });
  return quiet.reduce<Quiet | null>((best, q) => q.end > q.start && (!best || q.end - q.start > best.end - best.start) ? q : best, null);
}
