// 对话服务一小段一小段地发字，拼成一句一句的对话。
import { WHOLE } from './numbers.ts';
import type { Line } from './types.ts';

/** 同一个人停了这么多秒，就算另起一句；对方插过话的，自己连着说才接上。字幕每 0.2 秒一格，连着说时隔 0 格或 1 格，隔 2 格就是停过了，界线放在中间。 */
const LINE_GAP = 1.2, NONSTOP = 0.3;

/** 听写出来的是半角标点，还夹着空格，给人看的中文要用全角。 */
const FULL: Record<string, string> = { ',': '，', '?': '？', '!': '！' };
const tidy = (text: string) => text.replace(/[,?!]/g, mark => FULL[mark]!).replace(/\s*([，。？！、])\s*/g, '$1');

/** 标点和空格。小数点不算，不然 9.9 元会和 99 元对上。 */
const MARK = /(?!(?<=\d)\.\d)[\p{P}\s]/u;
/** 去掉标点、连在一起的话。inside 是落在一个数字中间的位置。 */
export interface Spoken { text: string; inside: Set<number> }
export function joined(parts: string[]): Spoken {
  let text = '';
  const inside = new Set<number>();
  for (const piece of parts.flatMap(p => p.split(MARK))) {
    for (const { 0: whole, index } of piece.matchAll(WHOLE)) for (let i = 1; i < whole.length; i++) inside.add(text.length + index + i);
    text += piece;
  }
  return { text, inside };
}
/** 一个人说的话，允许中间有对方插话。 */
export const spoken = (lines: Line[], who: Line['who']) => joined(lines.filter(l => l.who === who).map(l => l.text));
/** quote 是不是他说过的原话。标点不一样不要紧；从 159 元里截出来的 59 元不算。 */
export function quotes({ text, inside }: Spoken, quote: string): boolean {
  const words = joined([quote]).text;
  if (!words) return false;
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) if (!inside.has(at) && !inside.has(at + words.length)) return true;
  return false;
}

/**
 * 两个人同时说话时，字是交替着来的，不能每来一个字就另起一句；一问一答很快时，又不能把前后两次说的并成一句。
 * 员工和顾客的字幕时间对不齐，所以只看这个人自己前后两段隔了多久。
 */
export function addText(lines: Line[], { who, text, start, end }: Line) {
  const last = lines.findLast(l => l.who === who);
  // 对方另起了一句，或者接着原来那句说到了我停下之后，都算插过话
  const other = lines.findLast(l => l.who !== who);
  const pause = last === lines.at(-1) && !(other && last && other.end > last.end) ? LINE_GAP : NONSTOP;
  // 小数断在两段字幕里，有人插话也是同一个数，分开了 9.9 元会听成 99 元。没人会从小数点开始说；点在上一段末尾的，隔久了就当是说完了
  const cut = last && (/\d$/.test(last.text) && /^\s*\.\d/.test(text) || /\d\.$/.test(last.text) && /^\s*\d/.test(text) && start - last.end < LINE_GAP);
  const nonstop = last && start - last.end < pause || cut;
  // 标点会晚到，总跟着上一句。晚到的不算还在说，不然隔了很久的下一句也会并进来
  if (last && (nonstop || !/[^\p{P}\s]/u.test(text))) { last.text = tidy(last.text + (cut ? text.trimStart() : text)); if (nonstop) last.end = Math.max(last.end, end); }
  else if (text.trim()) {
    // 晚到的标点也会和下一句的头几个字一起来，下一句不能拿标点开头
    const late = last ? /^[\s，。？！、,?!]*/.exec(text)![0] : '';
    if (last) last.text = tidy(last.text + late.trim());
    lines.push({ who, text: tidy(text.slice(late.length)).trimStart(), start, end });
  }
}
