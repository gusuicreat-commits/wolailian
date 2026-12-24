import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { joined } from '../shared/lines.ts';
import type { Attempt, AttemptView, Dispute, Exam, Grade, Level, Line, Progress } from '../shared/types.ts';
import { ApiError } from './errors.ts';
import { guestAt, withGuest } from './guests.ts';
import { staffLevel } from './levels.ts';
import type { attemptMeta, liveSession } from './schemas.ts';
import { PASS_LINE, score, validInterval } from './scoring.ts';
import type { Store } from './store.ts';
import { sharing } from './training.ts';

/** 交上来的录像是不是这次对话的：服务端听到的话，和交上来的字幕，要对得上一半。最后几个字浏览器可能没等到，差四十个字以内不算。 */
export function sameTalk(lines: Line[], said: Record<Line['who'], string>) {
  const heard = { staff: joined([said.staff]).text, customer: joined([said.customer]).text }, given = lines.map(l => ({ who: l.who, text: joined([l.text]).text }));
  const size = (all: { text: string }[]) => all.reduce((n, l) => n + l.text.length, 0);
  return size(given.filter(l => heard[l.who].includes(l.text))) * 2 >= Math.max(size(given), heard.staff.length + heard.customer.length - 40);
}

export function recordingTimes(meta: z.infer<typeof attemptMeta>, duration: number) {
  const clamp = (value: number) => Math.min(duration, Math.max(0, value));
  return {
    lines: meta.lines.map(line => ({
      ...line, start: clamp(line.start), end: clamp(Math.max(line.start, line.end)),
    })),
    moods: meta.moods.map(point => ({ ...point, at: clamp(point.at) })),
    satisfaction: meta.satisfaction.map(point => ({ ...point, at: clamp(point.at) })),
    face: meta.face.filter(point => point.at >= 0 && point.at <= duration),
  };
}

export function attemptChecks(level: Level, attempt: Attempt) {
  return attempt.mode === 'retry' ? level.checks.filter(c => c.id === attempt.segment?.checkId) : level.checks;
}

/** mine 是本人在看。 */
export function attemptView(store: Store, attempt: Attempt, mine: boolean): AttemptView {
  const level = withGuest(store.get('levels', attempt.levelId), guestAt(store, attempt.levelId, attempt.guest));
  const { title, scene, customer } = staffLevel(level);
  const ready = attempt.status === 'ready' && attempt.result !== null;
  // 重练只有一条，和上一次比就行
  const original = ready && attempt.mode !== 'retry' && level.materialId ? store.find('materials', level.materialId)?.score?.result : null;
  return {
    attempt, title, scene, customer, passLine: PASS_LINE,
    checks: ready ? attemptChecks(level, attempt) : [],
    guards: ready ? level.guards.filter(g => g.enabled) : [],
    disputes: store.list('disputes').filter(item => item.attemptId === attempt.id),
    face: ready ? store.get('attemptInputs', attempt.id).face : [],
    original: original ? { total: original.total, blocked: original.guardHits.length > 0, checks: original.checks.map(({ checkId, grade }) => ({ checkId, grade })) } : null,
    sharing: ready && mine ? sharing(store, attempt) : null,
  };
}

/** 换来的那位顾客。只有考试能换，练习和重练都对着原来那位。 */
export function guestFor(store: Store, level: Level, { guest, mode }: z.infer<typeof liveSession>) {
  if (guest && mode !== 'exam') throw new ApiError(400, '只有考试能换顾客，请回到练习页重新选择。');
  return guestAt(store, level.id, guest);
}

/** 专门练的那一条。同一条店规在这一关拆成几个检查点的，几个一起练。只有平时练习能专门练，考试人人一样。text 是告诉 AI 顾客的，没有能告诉它的就是空的。 */
export function focused(level: Level, { focus, mode }: z.infer<typeof liveSession>) {
  if (!focus) return null;
  const check = level.checks.find(c => c.id === focus);
  if (mode !== 'practice' || !check) throw new ApiError(400, '这一条不能在这里专门练，请回到练习页重新选择。');
  return { id: check.id, text: level.checks.filter(c => c === check || (check.rule !== null && c.rule === check.rule)).map(c => c.cue ?? c.text).filter(Boolean).join('；') };
}

export function history(
  store: Store, level: Level, meta: z.infer<typeof liveSession>,
) {
  const { parentId, segment, mode } = meta;
  if (mode !== 'retry') {
    if (parentId || segment) throw new ApiError(400, '只有重练才能选片段，请回到关卡列表重新开始。');
    return [];
  }
  if (!parentId || !segment) throw new ApiError(400, '没有选好重练片段，请回到成绩页重新选择。');
  const parent = store.get('attempts', parentId);
  if (parent.staff !== meta.staff) throw new ApiError(403, '只能重练自己的片段，请核对姓名和记录。');
  if (parent.levelId !== level.id || parent.status !== 'ready' ||
      !level.checks.some(c => c.id === segment.checkId) ||
      !validInterval(segment, parent.duration) || segment.start >= segment.end) {
    throw new ApiError(400, '找不到这段录像，请回到成绩页重新选择。');
  }
  return parent.lines.filter(line => line.end <= segment.start);
}

export function visibleAttempt(store: Store, id: string, role?: string, staff?: string) {
  const attempt = store.get('attempts', id);
  if (role === 'staff' && attempt.staff === staff?.trim()) return attempt;
  if (role === 'manager' && (attempt.mode === 'exam' || store.list('disputes').some(d => d.attemptId === id))) {
    return attempt;
  }
  throw new ApiError(403, '你不能查看这次记录，请核对姓名或返回列表。');
}

function examState(attempt: Attempt): Exam['state'] {
  if (attempt.status === 'processing') return 'grading';
  if (attempt.status === 'failed' || !attempt.result?.passed) return 'failed';
  return attempt.managerConfirmed ? 'passed' : 'toConfirm';
}

// Store.list 按提交顺序倒排，打分或确认旧考试不会改变提交顺序。
export function progress(attempts: Attempt[]): Progress[] {
  const rows = new Map<string, Progress>();
  for (const attempt of attempts) {
    const { staff, levelId, mode, id } = attempt;
    const key = JSON.stringify([staff, levelId]);
    const row: Progress = rows.get(key) ?? { staff, levelId, practiced: false, exam: null, guest: null };
    if (mode !== 'exam') row.practiced = true;
    else row[attempt.guest ? 'guest' : 'exam'] ??= { attemptId: id, state: examState(attempt) };
    rows.set(key, row);
  }
  return [...rows.values()];
}

export function dispute(store: Store, attempt: Attempt, checkId: string, reason: string): Dispute {
  if (attempt.mode === 'retry') throw new ApiError(409, '重练不能提出异议，请回到原来的成绩页提出。');
  if (!attempt.result) throw new ApiError(409, '这次还没有成绩，请先查看打分进度。');
  const judged = attempt.result.checks.find(item => item.checkId === checkId);
  if (!judged) throw new ApiError(400, '成绩里没有这一项，请重新选择。');
  if (judged.grade === 'skipped') throw new ApiError(409, '这一条没有算分，不用提异议。');
  if (store.list('disputes').some(d => d.attemptId === attempt.id && d.checkId === checkId && d.status === 'open')) {
    throw new ApiError(409, '这一项已经提过异议，请等店长处理。');
  }
  return store.save('disputes', {
    id: randomUUID(), attemptId: attempt.id, checkId, reason, status: 'open',
    grade: null, note: '', createdAt: new Date().toISOString(),
  });
}

export function rule(store: Store, id: string, grade: Grade, note: string) {
  return store.transaction(() => {
    const item = store.get('disputes', id);
    if (item.status !== 'open') throw new ApiError(409, '这条异议已经处理过了，请刷新页面查看结果。');
    const attempt = store.get('attempts', item.attemptId);
    const level = store.get('levels', attempt.levelId);
    const result = attempt.result;
    const entry = result?.checks.find(check => check.checkId === item.checkId);
    if (!result || !entry) throw new ApiError(409, '找不到有异议的那一项，请重新打开这次成绩。');
    entry.grade = grade;
    entry.reason = note;
    entry.ruledByManager = true;
    if (grade === 'done') entry.better = '';
    Object.assign(result, score(level.checks, result.checks, result.guardHits));
    if (!result.passed) attempt.managerConfirmed = false;
    store.save('attempts', attempt);
    return store.save('disputes', { ...item, status: 'ruled', grade, note });
  });
}
