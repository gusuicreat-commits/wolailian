import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { KNOWLEDGE, METRICS, type Attempt, type AttemptResult, type Dispute, type Experience, type Finding, type Guest, type Knowledge, type Level, type Line, type Material, type Metric, type Saying } from '../shared/types.ts';
import type { FacePoint, Pose, Posture } from '../shared/face.ts';
import { ApiError } from './errors.ts';
import { basis } from './rules.ts';
import { exampleKnowledge, exampleLevels, experiences, stories } from './examples.ts';
import { shelf } from './knowledge.ts';
import { addFace, withoutBooks } from './levels.ts';

interface Records {
  materials: Material;
  /** 店里那段录像里员工的脸，从头到尾，编号和材料一样。 */
  filmed: { id: string; points: FacePoint[] };
  levels: Level;
  guests: Guest;
  attempts: Attempt;
  /** 浏览器交上来的原样，打分时只读不改。 */
  /** 每一次对话开始时记下是谁、哪一关、练还是考，录像交上来以这里为准。said 是两个人各说了什么。 */
  calls: Pick<Attempt, 'id' | 'levelId' | 'staff' | 'mode' | 'parentId' | 'segment' | 'focus' | 'guest' | 'createdAt'> & { said: Record<Line['who'], string> };
  attemptInputs: { id: string; submission: string; video: string; lines: Line[]; satisfaction: AttemptResult['satisfaction']; face: FacePoint[] };
  disputes: Dispute;
  sayings: Saying;
  knowledge: Knowledge;
  experience: Experience;
}

const SQLITE_BUSY = 5;
/** 以前自带的关卡，资料名称里都写着“示例”，升级时靠它认出来。 */
const isExample = (l: Level) => !l.materialId && l.facts.length > 0 && l.facts.every(f => f.label.includes('示例'));

/** 上线以来唯一一段店里的录像。 */
const STAFF_ONLY = 'a95994e3-4f9d-4cd5-a0af-b58b52a5a3f4';

export class Store {
  readonly dir: string;
  private readonly db: DatabaseSync;

  constructor(dir = process.env.DATA_DIR || 'data') {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(join(dir, 'wolailian.sqlite'));
    // 整个运行期间独占这份数据。再开一个服务会在改动任何记录之前就停下；进程一退出，锁自动松开。
    try {
      this.db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
    } catch (error) {
      this.db.close();
      if ((error as { errcode?: number }).errcode === SQLITE_BUSY) throw new ApiError(409, '沃来练已经开着了，用已经打开的那个就行。');
      throw error;
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS records (
        kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      );
      -- 以前店长只能交录像，或者贴投诉、套餐的文字
      UPDATE records SET kind = 'materials', body = json_set(json_remove(body, '$.duration', '$.staffSide'),
        '$.text', '', '$.photos', 0, '$.clip', json_object('kind', 'video',
          'duration', json_extract(body, '$.duration'), 'staffSide', json_extract(body, '$.staffSide')))
      WHERE kind = 'recordings';
      -- 当时贴的原文没有存，是投诉还是套餐只剩 source 里记着，换成“文字”前先留下来
      UPDATE records SET body = json_set(body, '$.originalSource', json_extract(body, '$.source'))
      WHERE kind = 'levels' AND json_extract(body, '$.source') IN ('complaint', 'package');
      UPDATE records SET body = json_set(json_remove(body, '$.recordingId'), '$.materialId', json_extract(body, '$.recordingId'),
        '$.source', iif(json_extract(body, '$.source') = 'video', 'video', 'text'))
      WHERE kind = 'levels' AND json_type(body, '$.recordingId') IS NOT NULL;
      UPDATE records
      SET body = json_set(body, '$.status', 'failed', '$.error',
        CASE WHEN kind = 'materials' THEN '分析时中断了。材料都还在，点下面再试一次就行。'
             ELSE '打分时中断了。录下的都还在，点下面再打一次分就行。' END)
      WHERE kind IN ('materials', 'attempts') AND json_extract(body, '$.status') = 'processing';
      UPDATE records SET body = json_set(body, '$.score', json('null')) WHERE kind = 'materials' AND json_type(body, '$.score') IS NULL;
      UPDATE records SET body = json_set(body, '$.score.status', 'failed', '$.score.error', '打分时中断了，点下面再打一次分就行。')
      WHERE kind = 'materials' AND json_extract(body, '$.score.status') = 'processing';
      -- 表情计分之前打的分，没量过表情
      UPDATE records SET body = json_set(body, '$.result.face.faced', json('[]'), '$.result.face.frowns', json('[]'), '$.result.face.droops', json('[]'))
      WHERE kind = 'attempts' AND json_type(body, '$.result.face') = 'object' AND json_type(body, '$.result.face.faced') IS NULL;
      -- 会看脸之前录的，补成没量到
      UPDATE records SET body = json_set(body, '$.face', json('[]'))
      WHERE kind = 'attemptInputs' AND json_type(body, '$.face') IS NULL;
      -- 对话的录像最晚当天就交了，没交的是不要了
      DELETE FROM records WHERE kind = 'calls' AND julianday(json_extract(body, '$.createdAt')) < julianday('now') - 1;
      -- 以前不能专门练一条
      UPDATE records SET body = json_set(body, '$.focus', json('null')) WHERE kind = 'attempts' AND json_type(body, '$.focus') IS NULL;
      -- 以前不能换个顾客考
      UPDATE records SET body = json_set(body, '$.guest', json('null')) WHERE kind IN ('attempts', 'calls') AND json_type(body, '$.guest') IS NULL;
      -- 以前字幕只存在成绩里
      UPDATE records SET body = json_set(body, '$.lines',
        (SELECT json_extract(a.body, '$.lines') FROM records a WHERE a.kind = 'attempts' AND a.id = records.id))
      WHERE kind = 'attemptInputs' AND json_type(body, '$.lines') IS NULL;
    `);
    this.transaction(() => {
      // 有人练过的关卡不动检查点，不然以前的成绩对不上
      const tried = new Set(this.list('attempts').map(a => a.levelId));
      this.splitExperience();
      this.fillIn();
      this.oneFace();
      this.addEyes();
      this.noSide();
      // 以前没写失败经过。自带的示例补上，店长自己做的留空
      for (const l of this.list('levels')) if (l.story === undefined) this.save('levels', { ...l, story: isExample(l) ? stories[l.title] ?? null : null });
      if (!this.list('knowledge').some(k => k.kind === 'rule')) this.addBooks(tried);
      for (const level of this.list('levels')) if (!tried.has(level.id) && !level.checks.some(c => c.metric === 'face')) this.save('levels', addFace(level));
    });
  }

  /** 以前经验和套餐资料、店规存在一起，每条只有一句，挪到经验库。更早的都是打分时参考的说法，原来是哪一项、哪一类写在前面，意思才不会变。 */
  private splitExperience() {
    type Old = Pick<Experience, 'id' | 'disputeId' | 'createdAt' | 'revokedAt'> & { kind: string; metric?: Metric; text: string };
    for (const { id, kind, metric, text, disputeId, createdAt, revokedAt } of (this.list('knowledge') as unknown as Old[]).filter(k => !(k.kind in KNOWLEDGE)).toReversed()) {
      const { was: _, ...said } = experiences.find(e => e.was === text) ?? { was: '', when: '', judge: metric ? `${METRICS[metric]}，${kind}：${text}` : text, why: '' };
      this.save('experience', { id, ...said, disputeId, createdAt, revokedAt });
      this.db.prepare(`DELETE FROM records WHERE kind = 'knowledge' AND id = ?`).run(id);
    }
  }
  /** 以前没记资料是不是照员工说的写的，也没有核对过员工报的数字。 */
  private fillIn() {
    for (const l of this.list('levels')) if (l.facts.some(f => f.heard === undefined)) this.save('levels', { ...l, facts: l.facts.map(f => ({ ...f, heard: f.heard ?? false })) });
    for (const m of this.list('materials')) if ([...m.findings, ...m.textOnlyFindings].some(f => f.wrong === undefined)) {
      const none = (list: Finding[]) => list.map(f => ({ ...f, wrong: f.wrong ?? null }));
      this.save('materials', { ...m, findings: none(m.findings), textOnlyFindings: none(m.textOnlyFindings) });
    }
  }
  /** 以前按左右分员工和顾客两张脸，只留员工的。STAFF_ONLY 那段从头看过，只有员工，他挪到另一半时被记成了顾客，并回来。 */
  private oneFace() {
    type Seen = { at: number; seen: { pose: Pose } | null }[];
    for (const f of this.list('filmed') as unknown as { id: string; staff?: Seen; customer: Seen }[]) if (f.staff) {
      this.save('filmed', { id: f.id, points: f.staff.map(({ at, seen }, i) => ({ at, pose: (seen ?? (f.id === STAFF_ONLY ? f.customer[i]?.seen : null))?.pose ?? null })) });
    }
  }
  /** 以前要选员工在画面哪一边，那时的录像里可能有两个人。还没量过的，分不清量到的是谁，当没拍到脸，不判表情。 */
  private noSide() {
    for (const m of this.list('materials')) if (m.clip && 'staffSide' in m.clip) {
      const { kind, duration } = m.clip;
      this.save('materials', { ...m, clip: { kind, duration } });
      if (!this.find('filmed', m.id)) this.save('filmed', { id: m.id, points: [{ at: 0, pose: null }] });
    }
  }
  /** 以前只量头，没量眼睛。打过分的，分不变，眼睛都按平看算；还没打出分的录像去掉量过的，下次打开重新量、重新打。 */
  private addEyes() {
    const old = (pose?: Posture | null) => !!pose && pose.eyes === undefined;
    const open = <P extends Posture | null>(pose: P): P => old(pose) ? { ...pose, eyes: 0 } as P : pose;
    const graded = <R extends AttemptResult | null | undefined>(result: R): R => result?.face ? { ...result, face: { ...result.face, usual: open(result.face.usual), beamed: result.face.beamed ?? [] } } : result;
    for (const a of this.list('attempts')) if (old(a.result?.face?.usual)) this.save('attempts', { ...a, result: graded(a.result) });
    for (const i of this.list('attemptInputs')) if (i.face.some(p => old(p.pose))) this.save('attemptInputs', { ...i, face: i.face.map(p => ({ ...p, pose: open(p.pose) })) });
    for (const f of this.list('filmed')) if (f.points.some(p => old(p.pose))) {
      const material = this.find('materials', f.id);
      if (material?.score?.status !== 'ready') {
        this.db.prepare(`DELETE FROM records WHERE kind = 'filmed' AND id = ?`).run(f.id);
        if (material?.score) this.save('materials', { ...material, score: null });
        continue;
      }
      this.save('filmed', { ...f, points: f.points.map(p => ({ ...p, pose: open(p.pose) })) });
      this.save('materials', { ...material, score: { ...material.score, result: graded(material.score.result) } });
    }
  }

  /** 第一次打开，或者从没有店规的版本升级：放进自带的知识库，关卡、成绩补上店规那一栏。 */
  private addBooks(tried: Set<string>) {
    const levels = this.list('levels'), empty = !this.db.prepare('SELECT 1 FROM records LIMIT 1').get();
    exampleKnowledge(this);
    const examples = exampleLevels(shelf(this));
    if (empty) for (const level of examples) this.save('levels', level);
    for (const level of levels) {
      // 店长自己做的，名字一样也不能盖掉
      const now = !tried.has(level.id) && isExample(level) && level.status === 'published' && examples.find(e => e.title === level.title);
      this.save('levels', now ? { ...now, id: level.id, createdAt: level.createdAt, publishedAt: level.publishedAt, version: (level.version ?? 0) + 1 } : withoutBooks(level));
    }
    const none = (result: AttemptResult): AttemptResult => ({ ...result, checks: result.checks.map(c => ({ ...c, rule: null })) });
    for (const a of this.list('attempts')) if (a.result) this.save('attempts', { ...a, result: none(a.result) });
    for (const m of this.list('materials')) {
      const old = (list: Finding[]) => list.map(f => ({ ...f, basis: basis[f.metric], rule: null }));
      this.save('materials', { ...m, findings: old(m.findings), textOnlyFindings: old(m.textOnlyFindings), score: m.score?.result ? { ...m.score, result: none(m.score.result) } : m.score });
    }
  }

  find<K extends keyof Records>(kind: K, id: string): Records[K] | null {
    const row = this.db.prepare('SELECT body FROM records WHERE kind = ? AND id = ?').get(kind, id);
    return row ? JSON.parse(String(row.body)) : null;
  }

  get<K extends keyof Records>(kind: K, id: string): Records[K] {
    const found = this.find(kind, id);
    if (!found) throw new ApiError(404, '找不到这条记录，请返回列表重新选择。');
    return found;
  }

  list<K extends keyof Records>(kind: K): Records[K][] {
    return this.db.prepare('SELECT body FROM records WHERE kind = ? ORDER BY rowid DESC')
      .all(kind).map(row => JSON.parse(String(row.body)));
  }

  /** 这次对话交过的录像。 */
  submitted(call: string): Attempt | null {
    const row = this.db.prepare(`SELECT a.body FROM records i JOIN records a ON a.kind = 'attempts' AND a.id = i.id
      WHERE i.kind = 'attemptInputs' AND json_extract(i.body, '$.submission') = ?`).get(call);
    return row ? JSON.parse(String(row.body)) : null;
  }

  save<K extends keyof Records>(kind: K, value: Records[K]): Records[K] {
    this.db.prepare(`INSERT INTO records (kind, id, body) VALUES (?, ?, ?)
      ON CONFLICT(kind, id) DO UPDATE SET body = excluded.body`)
      .run(kind, value.id, JSON.stringify(value));
    return value;
  }

  transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
