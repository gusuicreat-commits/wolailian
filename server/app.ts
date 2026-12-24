import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { upgradeWebSocket } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { addText } from '../shared/lines.ts';
import { METRICS, type Attempt, type Line, type Material, type Metric, type Taken } from '../shared/types.ts';
import { attemptView, dispute, focused, guestFor, history, progress, recordingTimes, rule, sameTalk, visibleAttempt } from './attempts.ts';
import { ApiError, errorMessage, inputError } from './errors.ts';
import { draft, keepDraft, reword } from './experience.ts';
import { faceChecks } from './expression.ts';
import { growth } from './growth.ts';
import { calledIn, guestAt, nextGuest, withGuest } from './guests.ts';
import { dictate, mood, processAttempt, processMaterial, scoreClip } from './jobs.ts';
import { drop, filled, keep, linked, revoke, rewrite, shelf, sort } from './knowledge.ts';
import { publish, staffLevel, updateLevel } from './levels.ts';
import { clipResponse, demoResponse, photoResponse, saveAttempt, saveMaterial, voiceResponse } from './media.ts';
import { LiveCall } from './live.ts';
import { commonGuards, metricPoints } from './rules.ts';
import * as schemas from './schemas.ts';
import type { Store } from './store.ts';
import { offer, preview, rulesNow, settle, training, voiceOf } from './training.ts';

async function body(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new ApiError(400, '没能读到你提交的内容，请重新提交。', '请求体不是有效的 JSON');
  }
}

async function multipart(c: Context) {
  try {
    return await c.req.formData();
  } catch {
    throw new ApiError(400, '没能收到完整的内容，请再交一次。', '无法解析 multipart 表单');
  }
}

const manager: MiddlewareHandler = async (c, next) => {
  if (c.req.query('as') !== 'manager') throw new ApiError(403, '这一步需要店长操作，请联系店长。');
  await next();
};

export function createApp(store: Store, dist = 'dist') {
  const root = new Hono();

  root.onError((error, c) => {
    if (error instanceof z.ZodError) {
      return c.json({ error: inputError(error, c.req.path) }, 400);
    }
    return c.json({ error: errorMessage(error) }, error instanceof ApiError ? error.status : 500);
  });
  root.notFound(c => c.json({ error: '找不到这个页面，请重新打开沃来练。' }, 404));
  const app = root.basePath('/api');
  // 员工能用的只有这三组，其余接口一律只给店长。新加的接口忘了设权限，也只会进不去，不会泄露。
  app.use('*', (c, next) => /^\/api\/(staff|live|attempts)(\/|$)/.test(c.req.path) ? next() : manager(c, next));

  function published(id: string) {
    const level = store.get('levels', id);
    if (level.status !== 'published') throw new ApiError(404, '这关还没发布，请回到关卡列表选择其他关卡。');
    return level;
  }

  app.post('/materials', async c => {
    const form = await multipart(c);
    const id = randomUUID();
    const saved = await saveMaterial(join(store.dir, id), form);
    const material: Material = {
      id, status: 'processing', error: null, createdAt: new Date().toISOString(), ...saved,
      lines: [], findings: [], turningPoint: null, textOnlyFindings: [], levelId: null, score: null,
    };
    store.save('materials', material);
    void processMaterial(store, material);
    return c.json(material, 202);
  });
  app.get('/materials', c => c.json(store.list('materials')));
  app.get('/materials/:id', c => c.json(store.get('materials', c.req.param('id'))));
  app.post('/materials/:id/retry', c => {
    const material = store.transaction(() => {
      const current = store.get('materials', c.req.param('id'));
      if (current.status !== 'failed') throw new ApiError(409, '这份材料不用再试，请刷新页面看最新的结果。');
      return store.save('materials', { ...current, status: 'processing', error: null });
    });
    void processMaterial(store, material);
    return c.json(material, 202);
  });
  app.get('/materials/:id/filmed', c => {
    const { id } = store.get('materials', c.req.param('id'));
    return c.json({ filmed: store.find('filmed', id) });
  });
  app.put('/materials/:id/filmed', async c => {
    const { points } = schemas.filmed.parse(await body(c)), id = c.req.param('id');
    store.transaction(() => {
      // 正在打分、已经打过分的，成绩是照原来那份算的，不能再换
      if (!store.get('materials', id).score) store.save('filmed', { id, points });
    });
    return c.json(scoreClip(store, id));
  });
  app.post('/materials/:id/score', c => c.json(scoreClip(store, c.req.param('id'), true), 202));
  app.get('/materials/:id/clip', c =>
    clipResponse(join(store.dir, store.get('materials', c.req.param('id')).id), c.req.header('Range')));
  app.get('/materials/:id/photos/:index', c => {
    const material = store.get('materials', c.req.param('id'));
    const index = Number(c.req.param('index'));
    if (!Number.isInteger(index) || index < 0 || index >= material.photos) throw new ApiError(404, '找不到这张照片，请返回列表重新打开。');
    return photoResponse(join(store.dir, material.id), index);
  });
  app.post('/dictation', async c => c.json(await dictate(await multipart(c))));

  app.get('/levels', c => c.json(store.list('levels').map(l => filled(store, l))));
  app.get('/levels/:id', c => c.json(filled(store, store.get('levels', c.req.param('id')))));
  app.put('/levels/:id', async c => {
    const edits = schemas.editLevel.parse(await body(c));
    const level = store.get('levels', c.req.param('id'));
    return c.json(filled(store, store.save('levels', updateLevel(level, edits, shelf(store)))));
  });
  app.post('/levels/:id/publish', async c => {
    const { version } = schemas.versioned.parse(await body(c));
    const level = store.save('levels', publish(linked(store, store.get('levels', c.req.param('id'))), version, shelf(store)));
    if (level.materialId) scoreClip(store, level.materialId);
    return c.json(filled(store, level));
  });
  app.get('/staff/levels', c => c.json(store.list('levels')
    .filter(l => l.status === 'published')
    .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
    .map(l => staffLevel(filled(store, l)))));
  app.get('/staff/levels/:id', c => c.json(staffLevel(filled(store, published(c.req.param('id'))))));

  /** 换个顾客考：给他接着该碰到的那位。 */
  app.get('/staff/levels/:id/guest', async c => {
    const level = published(c.req.param('id')), { staff } = z.object({ staff: schemas.nonempty }).parse({ staff: c.req.query('staff') });
    const guest = await nextGuest(store, level, staff);
    return c.json({ ...staffLevel(withGuest(filled(store, level), guest)), guest: guest.id });
  });

  app.get('/live/session', async (c, next) => {
    // 网页连接不受跨站限制，别的网站的页面也能连过来花钱，只认自己的页面
    const origin = c.req.header('origin');
    if (origin && new URL(origin).host !== c.req.header('host')) throw new ApiError(403, '请从沃来练的页面开始对话。');
    await next();
  }, upgradeWebSocket(() => {
    let call: LiveCall;
    return {
      onOpen: (_, ws) => {
        call = new LiveCall(ws, request => {
          const input = schemas.liveSession.parse(request);
          const level = published(input.levelId), before = history(store, level, input), focus = focused(level, input), guest = guestFor(store, level, input);
          // 以前交上来的录像也占着编号，那时还不记对话
          const fresh = () => { if (store.find('calls', input.call) || store.submitted(input.call)) throw new ApiError(409, '这次对话已经开始过了，请刷新页面再开始。'); };
          fresh();
          const record = { id: input.call, levelId: level.id, staff: input.staff, mode: input.mode, parentId: input.parentId ?? null, segment: input.segment ?? null, focus: focus?.id ?? null, guest: guest?.id ?? null, createdAt: new Date().toISOString(), said: { staff: '', customer: '' } }, talk: Line[] = [];
          return { begin: () => { fresh(); store.save('calls', record); },
            // 和浏览器用同一套拼法，不然断在小数点上的 9.9 元，两边会拼成不一样的数
            heard: line => { addText(talk, line); record.said[line.who] = talk.filter(l => l.who === line.who).map(l => l.text).join(' '); store.save('calls', record); },
            customer: withGuest(level, guest).customer, history: before, midway: !!input.segment?.start, focus: focus?.text || null };
        });
      },
      onMessage: event => call.receive(event.data as string | ArrayBuffer),
      onClose: () => call.leave(),
    };
  }));
  app.post('/live/mood', bodyLimit({
    maxSize: 4 * 1024 * 1024, onError: c => c.json({ error: '暂时看不出顾客的心情，请继续对话。' }, 413),
  }), async c => {
    const input = schemas.moodInput.parse(await body(c));
    const level = published(input.levelId);
    return c.json(await mood(withGuest(level, guestAt(store, level.id, input.guest)).customer, input));
  });

  app.post('/attempts', async c => {
    const form = await multipart(c);
    let data: unknown;
    try {
      data = JSON.parse(String(form.get('meta')));
    } catch {
      throw new ApiError(400, '没能读到这次对话的记录，请重新保存。', 'meta 不是有效的 JSON');
    }
    const meta = schemas.attemptMeta.parse(data);
    // 练还是考、专门练哪一条，AI 顾客开口前就定了，交上来不能改口
    const { said, ...call } = store.get('calls', meta.call), level = published(call.levelId), id = randomUUID();
    if (!sameTalk(meta.lines, said)) throw new ApiError(409, '这段录像不是这次对话的，请重新开始对话。');
    const { file, duration } = await saveAttempt(join(store.dir, id), form);
    const { lines, moods, satisfaction, face } = recordingTimes(meta, duration);
    const attempt: Attempt = {
      ...call, id, status: 'processing', error: null, createdAt: new Date().toISOString(),
      duration, lines, moods, result: null, managerConfirmed: false,
    };
    // 上次其实存上了，只是浏览器没收到回话：还用那一条，不多记一次考试
    const earlier = store.transaction(() => {
      const kept = store.submitted(call.id);
      if (kept) return kept;
      store.save('attempts', attempt);
      store.save('attemptInputs', { id, submission: call.id, video: basename(file), lines: meta.lines, satisfaction, face }); // 字幕原样留着，对准录音以后才限在录像里
    });
    if (earlier) {
      await rm(join(store.dir, id), { recursive: true, force: true });
      return c.json(earlier, 202);
    }
    void processAttempt(store, attempt, level);
    return c.json(attempt, 202);
  });
  app.post('/attempts/:id/regrade', c => {
    const { attempt, level } = store.transaction(() => {
      const current = store.get('attempts', c.req.param('id'));
      if (c.req.query('as') !== 'staff' || c.req.query('staff')?.trim() !== current.staff) {
        throw new ApiError(403, '只能给自己的录像再打一次分，请核对姓名和记录。');
      }
      if (current.status !== 'failed' || current.result !== null) {
        throw new ApiError(409, '这次不用再打分，请刷新页面看最新的成绩。');
      }
      const level = store.get('levels', current.levelId);
      const attempt = store.save('attempts', { ...current, status: 'processing', error: null });
      return { attempt, level };
    });
    void processAttempt(store, attempt, level);
    return c.json(attempt, 202);
  });

  function accessible(c: Context, id: string) {
    return visibleAttempt(store, id, c.req.query('as'), c.req.query('staff'));
  }
  app.get('/attempts/:id', c => c.json(attemptView(store, accessible(c, c.req.param('id')), c.req.query('as') === 'staff')));
  app.get('/attempts/:id/video', c => {
    const attempt = accessible(c, c.req.param('id'));
    return clipResponse(join(store.dir, attempt.id), c.req.header('Range'));
  });
  app.get('/attempts/:id/demo/:checkId', c => {
    const attempt = accessible(c, c.req.param('id'));
    return demoResponse(store.dir, attempt, c.req.param('checkId'), c.req.header('Range'));
  });
  function own(c: Context) {
    if (c.req.query('as') !== 'staff') throw new ApiError(403, '只有本人能查看全部记录，请到员工进度页查看考试。');
    const { staff } = z.object({ staff: schemas.nonempty }).parse({ staff: c.req.query('staff') });
    return store.list('attempts').filter(attempt => attempt.staff === staff);
  }
  const grown = (attempts: Attempt[]) => growth(attempts, store.list('levels'), rulesNow(store), store.list('sayings').filter(s => s.status === 'kept'), calledIn(store));
  app.get('/staff/attempts', c => c.json(own(c).map((a): Taken => ({ ...a, title: calledIn(store)(a, store.get('levels', a.levelId)) }))));
  app.get('/staff/growth', c => c.json(grown(own(c))));
  app.get('/progress', c => c.json(progress(store.list('attempts'))));
  // 平时练得怎么样只有员工自己看，给店长的只算考试
  app.get('/progress/:staff/growth', c => c.json(grown(store.list('attempts').filter(a => a.staff === c.req.param('staff') && a.mode === 'exam'))));
  app.post('/attempts/:id/confirm', manager, c => {
    const attempt = store.get('attempts', c.req.param('id'));
    if (attempt.mode !== 'exam' || !attempt.result?.passed) throw new ApiError(409, '只有考试及格后才能确认通过，请先查看考试结果。');
    return c.json(store.save('attempts', { ...attempt, managerConfirmed: true }));
  });

  app.post('/attempts/:id/disputes', async c => {
    const { checkId, reason, staff } = z.object({
      checkId: schemas.nonempty, reason: schemas.nonempty, staff: schemas.nonempty,
    }).parse(await body(c));
    const attempt = store.get('attempts', c.req.param('id'));
    if (c.req.query('as') === 'manager' || staff !== attempt.staff) {
      throw new ApiError(403, '只能对自己的成绩提出异议，请核对姓名和记录。');
    }
    return c.json(dispute(store, attempt, checkId, reason), 201);
  });
  app.get('/disputes', c => c.json(store.list('disputes')));
  app.post('/disputes/:id/rule', async c => {
    const { grade, note } = z.object({ grade: schemas.grade, note: schemas.nonempty }).parse(await body(c));
    return c.json(rule(store, c.req.param('id'), grade, note));
  });
  /** 自己的一次练习或考试，才能把里面的话交出去、收回来。 */
  function mine(c: Context) {
    const attempt = store.get('attempts', c.req.param('id')!);
    if (c.req.query('as') !== 'staff' || c.req.query('staff')?.trim() !== attempt.staff) throw new ApiError(403, '只能交自己说的话，请核对姓名和记录。');
    return attempt;
  }
  app.get('/attempts/:id/sayings/:checkId/voice', async c => {
    const { voice } = await preview(store, mine(c), c.req.param('checkId'));
    return c.body(new Uint8Array(voice), 200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, no-store' });
  });
  app.post('/attempts/:id/sayings/:checkId', async c => {
    const attempt = mine(c), { text } = z.object({ text: schemas.nonempty }).parse(await body(c));
    await offer(store, attempt, c.req.param('checkId'), text);
    return c.json({ ok: true }, 201);
  });
  app.post('/attempts/:id/sayings/:checkId/withdraw', async c => {
    const { id } = mine(c), given = store.list('sayings').find(s => s.attemptId === id && s.checkId === c.req.param('checkId') && (s.status === 'offered' || s.status === 'kept'));
    if (!given) throw new ApiError(409, '这句话已经不在给别人听了，请刷新页面看看。');
    await settle(store, given.id, 'withdrawn');
    return c.json({ ok: true });
  });
  app.get('/staff/sayings/:id/voice', c => {
    const saying = store.get('sayings', c.req.param('id'));
    if (saying.status !== 'kept') throw new ApiError(403, '这句话现在不能听，请刷新页面看看。');
    return voiceResponse(voiceOf(store, saying), c.req.header('Range'));
  });
  app.get('/training', c => c.json(training(store)));
  app.get('/sayings/:id/voice', c => {
    const saying = store.get('sayings', c.req.param('id'));
    if (saying.status !== 'kept' && saying.status !== 'offered') throw new ApiError(409, '这句话已经收回了，请刷新页面看看。');
    return voiceResponse(voiceOf(store, saying), c.req.header('Range'));
  });
  app.post('/sayings/:id/keep', async c => { await settle(store, c.req.param('id'), 'kept'); return c.json({ ok: true }); });
  app.post('/sayings/:id/decline', async c => { await settle(store, c.req.param('id'), 'declined'); return c.json({ ok: true }); });
  app.get('/knowledge', c => c.json({
    entries: [...shelf(store).plans, ...shelf(store).rules], guards: commonGuards, face: faceChecks.map(f => f.text),
    metrics: (Object.keys(METRICS) as Metric[]).map(metric => ({ metric, points: metric === 'face' ? faceChecks.reduce((sum, f) => sum + f.points, 0) : metricPoints[metric] })),
  }));
  app.post('/knowledge/incoming', async c => c.json(await sort(store, await multipart(c))));
  app.post('/knowledge/incoming/:id', async c => c.json(keep(store, c.req.param('id'), schemas.keeping.parse(await body(c)).take), 201));
  app.put('/knowledge/:id', async c => c.json(await rewrite(store, c.req.param('id'), z.object({ text: schemas.nonempty, was: z.string() }).parse(await body(c)))));
  app.post('/knowledge/:id/revoke', c => c.json(store.transaction(() => revoke(store, c.req.param('id')))));

  app.get('/experience', c => c.json(shelf(store).experiences));
  app.post('/experience/draft', async c => c.json(await draft(store, schemas.reason.parse(await body(c)))));
  app.post('/experience/draft/:id', async c => c.json(await keepDraft(store, c.req.param('id'), schemas.said.parse(await body(c))), 201));
  app.put('/experience/:id', async c => c.json(await reword(store, c.req.param('id'), schemas.reworded.parse(await body(c)))));
  app.post('/experience/:id/revoke', c => c.json(store.transaction(() => drop(store, 'experience', c.req.param('id')))));

  root.all('/api/*', c => c.notFound());
  if (existsSync(dist)) {
    // 网页每次都来问有没有新版，不然更新后浏览器还会用自己存的旧页面。别的文件改了内容就换名字，可以放心存着
    const onFound = (path: string, c: Context) => { if (path.endsWith('.html')) c.header('Cache-Control', 'no-cache'); };
    root.get('*', serveStatic({ root: dist, onFound }), serveStatic({ root: dist, path: 'index.html', onFound }));
  }
  return root;
}
