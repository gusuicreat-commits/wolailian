export type Interval = { start: number; end: number };

/** 先合并连续或重叠的区间，避免同一段低头被切成几段后漏算。 */
export function merge(spans: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const span of spans.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}

/** 两组都占着的时段。每组自己不能重叠，拿不准就先 merge。 */
export function intersect(a: Interval[], b: Interval[]): Interval[] {
  const result: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i]!;
    const right = b[j]!;
    const start = Math.max(left.start, right.start);
    const end = Math.min(left.end, right.end);
    if (start < end) result.push({ start, end });
    if (left.end <= right.end) i++;
    else j++;
  }
  return result;
}

/** 从头到尾，去掉这几段剩下的。 */
export function remaining(spans: Interval[], duration: number): Interval[] {
  const left: Interval[] = [];
  let at = 0;
  for (const { start, end } of [...merge(spans), { start: duration, end: duration }]) {
    if (start > at) left.push({ start: at, end: start });
    at = Math.max(at, end);
  }
  return left;
}

export const seconds = (spans: Interval[]) => spans.reduce((sum, s) => sum + s.end - s.start, 0);
