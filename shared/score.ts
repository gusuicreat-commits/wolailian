// 算分只有这一套，服务端打分、页面上每一项的得分都用它。
import type { Check, CheckResult, Grade } from './types.ts';

export const SHARE: Record<Grade, number> = { done: 1, partial: 0.5, missed: 0 };
/** 这几条得了几分、满分几分。没法判的，得分和满分都不算。 */
export function tally(checks: Check[], results: Pick<CheckResult, 'checkId' | 'grade'>[]) {
  const sum = { got: 0, full: 0 };
  for (const { id, points } of checks) {
    const grade = results.find(r => r.checkId === id)?.grade;
    if (!grade || grade === 'skipped') continue;
    sum.full += points; sum.got += points * SHARE[grade];
  }
  return sum;
}
