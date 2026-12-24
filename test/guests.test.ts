import assert from 'node:assert/strict';
import test from 'node:test';
import { renamed, withGuest } from '../server/guests.ts';
import { persona } from '../server/persona.ts';
import type { Attempt, AttemptView, Guest, GuestLevel, Level, Progress, StaffLevel, Taken } from '../shared/types.ts';
import { assertUserMessage, assessment, draft, media, setup, visitors } from './fixtures.ts';

const files = media(), staff = '小张', who = '?staff=' + staff;
const [woman, man] = visitors as [typeof visitors[0], typeof visitors[0]];

test('换个顾客考：每关只请一回，先来声音不一样的，轮着来；只给员工看得到的', async t => {
  const { api, publish, requests, submit, createDraft } = setup(t, files);
  const level = await publish(), path = `/staff/levels/${level.id}/guest`, asked = () => requests.filter(r => r.text.format.name === 'guests');
  const [first, same] = await Promise.all([api<GuestLevel>(path + who), api<GuestLevel>(path + who)]);
  const { guest, ...shown } = first!, plain = await api<StaffLevel>('/staff/levels/' + level.id);
  assert.equal(same!.guest, guest);
  assert.deepEqual(shown, { ...plain, title: '孙先生要换套餐', brief: '孙先生来营业厅换套餐。', story: null, customer: { name: '孙先生' } });
  for (const secret of [man.who, draft.customer.cares, draft.customer.why]) assert.ok(!JSON.stringify(first).includes(secret));
  await submit(level.id, { mode: 'exam' });
  assert.equal((await api<GuestLevel>(path + who)).guest, guest); // 对着原来那位考的不算
  await submit(level.id, { mode: 'exam', guest });
  assert.equal((await api<GuestLevel>(path + who)).customer.name, '吴女士');
  assert.equal((await api<GuestLevel>(path + '?staff=小李')).guest, guest);
  assert.equal(asked().length, 1);
  await api(path, 400);
  await api(`/staff/levels/${(await createDraft()).id}/guest${who}`, 404);
});

test('来的人不合适就重来：要一男一女、年龄差得开、称呼不重、不带数字；两回都不对就请员工稍后再试', async t => {
  const { api, publish, requests, outputs } = setup(t, files);
  const level = await publish(), path = `/staff/levels/${level.id}/guest${who}`;
  const [a, b] = [woman, man];
  for (const [bad, why] of [
    ...['每月用 99 元', '平时每月用三十多G流量', '开了二十 年货车', '跑车好几年了', '嫌套餐贵', '一天通话半小时'].map(x => [[a, { ...b, who: '开货车的，' + x }], /孙先生的 who 不要写“/] as const), [[a, { ...b, voice: 'female' }], /一男一女/], [[a, { ...b, age: 50 }], /相差 10 岁/],
    [[a, { ...b, name: '王阿姨' }], /王阿姨这个称呼有人用了/], [[a, { ...b, name: a.name }], /称呼不能一样/],
  ] as const) {
    outputs.guests = { guests: bad };
    assert.match((await api<{ error: string }>(path, 502)).error, /没请到别的顾客/);
    assert.match(requests.at(-1)!.instructions, why);
  }
  outputs.guests = [{ guests: [a, a] }, { guests: visitors }];
  assert.equal((await api<GuestLevel>(path)).customer.name, '孙先生');
  // 别的关来过的人，不在这一关换个身份又来
  outputs.guests = { guests: visitors };
  await api(`/staff/levels/${(await publish()).id}/guest${who}`, 502);
  assert.match(requests.at(-1)!.instructions, /吴女士这个称呼有人用了/);
});

test('两关同时头一次请人，也不会来同一位', async t => {
  const { api, publish, outputs, store } = setup(t, files), levels = [await publish(), await publish()];
  outputs.guests = [{ guests: visitors }, { guests: visitors }, { guests: visitors.map(v => ({ ...v, name: '另一位' + v.name })) }];
  await Promise.all(levels.map(l => api<GuestLevel>(`/staff/levels/${l.id}/guest${who}`)));
  assert.equal(new Set(store.list('guests').map(g => g.name)).size, 4);
});

test('只有考试能换顾客，也只能换这一关的；AI 顾客演的、看心情的、打分的、成绩页写的，都是换来的这位', async t => {
  const { api, publish, requests, submit, live, store } = setup(t, files);
  const level = await publish(), other = await publish(), { guest } = await api<GuestLevel>(`/staff/levels/${level.id}/guest${who}`), { dial, calls } = await live();
  const hello = { levelId: level.id, staff, mode: 'exam', guest };
  assert.equal((await dial({ ...hello, call: '换人那次' })).refused, null);
  const { instructions, audio } = calls[0]!.events[0]!.session!;
  assert.match(instructions, /^你扮演孙先生，42岁，男声，说话像42岁的普通人。/);
  assert.ok([man.who, draft.customer.why, draft.customer.cares].every(x => instructions.includes(x)) && !instructions.includes('王阿姨') && !instructions.includes('55') && level.checks.every(c => !instructions.includes(c.text)));
  assert.equal(audio.output.voice, 'tanyang');
  assert.equal(store.get('calls', '换人那次').guest, guest);
  for (const wrong of [{ mode: 'practice' }, { levelId: other.id }, { guest: '没有这位' }]) assertUserMessage((await dial({ ...hello, ...wrong })).refused);

  await api('/live/mood', 200, { levelId: level.id, guest, lines: [] });
  assert.match(requests.at(-1)!.input[0].content[0]!.text!, /孙先生/);
  await api('/live/mood', 400, { levelId: other.id, guest, lines: [] });

  // 资料库里写着原来那位名字的，打分时要认得是说这一位
  store.save('knowledge', { id: 'hers', kind: 'plan', no: null, label: '王阿姨的合约到期', text: '2027 年 3 月 31 日', createdAt: new Date().toISOString(), revokedAt: null });
  const exam = await submit(level.id, { mode: 'exam', guest }), sent = requests.findLast(r => r.text.format.name === 'assessment')!.input[0].content[0]!.text!;
  assert.ok(sent.includes('孙先生的合约到期') && !sent.includes('王阿姨'));
  const view = await api<AttemptView>(`/attempts/${exam.id}?as=staff&staff=${staff}`);
  assert.deepEqual([view.title, view.customer, view.attempt.guest], ['孙先生要换套餐', { name: '孙先生' }, guest]);
  assert.equal((await api<Taken[]>(`/staff/attempts?as=staff&staff=${staff}`))[0]!.title, '孙先生要换套餐');
  await submit(level.id, { mode: 'exam' });
  assert.ok(requests.findLast(r => r.text.format.name === 'assessment')!.input[0].content[0]!.text!.includes('王阿姨的合约到期'));
});

test('换个顾客考单独记，不盖掉原来那场考试，两场都要店长确认', async t => {
  const { api, publish, submit, outputs, store, restart } = setup(t, files);
  const level = await publish(), { guest } = await api<GuestLevel>(`/staff/levels/${level.id}/guest${who}`), row = async () => (await api<Progress[]>('/progress'))[0]!;
  outputs.assessment = { ...assessment, checks: assessment.checks.map(c => ({ ...c, grade: 'done' })) };
  const exam = await submit(level.id, { mode: 'exam' });
  await api(`/attempts/${exam.id}/confirm?as=manager`, 200, {});
  outputs.assessment = assessment;
  const swapped = await submit(level.id, { mode: 'exam', guest });
  assert.deepEqual(await row(), { staff, levelId: level.id, practiced: false, exam: { attemptId: exam.id, state: 'passed' }, guest: { attemptId: swapped.id, state: 'failed' } });
  outputs.assessment = { ...assessment, checks: assessment.checks.map(c => ({ ...c, grade: 'done' })) };
  const passed = await submit(level.id, { mode: 'exam', guest });
  assert.equal((await row()).guest!.state, 'toConfirm');
  await api(`/attempts/${passed.id}/confirm?as=manager`, 200, {});
  assert.deepEqual([(await row()).exam!.state, (await row()).guest!.state], ['passed', 'passed']);
  // 以前的考试没有这一项，升级后都算对着原来那位
  const { guest: _, ...older } = exam;
  store.save('attempts', older as Attempt);
  assert.equal(restart().get('attempts', exam.id).guest, null);
});

test('没换顾客的，关卡和 AI 顾客的说明一个字不变；换了性别，他和她跟着换，“其他”“他们”不动', async t => {
  const level = await setup(t, files).publish(), guest: Guest = { ...man, voice: 'male', id: 'g', levelId: level.id, createdAt: '' };
  assert.equal(withGuest(level, null), level);
  assert.match(persona(level.customer), /^你扮演王阿姨，55岁，阿姨，55 岁左右，女声，说话像55岁的普通人。/);
  assert.equal(renamed(level, null)('问出王阿姨她为什么换'), '问出王阿姨她为什么换');
  const told = (l: Level, g: Guest, brief: string) => withGuest({ ...l, brief }, g).brief;
  assert.equal(told(level, guest, '问出王阿姨她为什么换，她们都问'), '问出孙先生他为什么换，她们都问');
  const li: Level = { ...level, customer: { ...level.customer, name: '李大爷', voice: 'male' } };
  const madam: Guest = { ...guest, name: '吴女士', voice: 'female' };
  assert.equal(told(li, madam, '李大爷等急了，回应他等了这么久，不推给其他人，他们也急'), '吴女士等急了，回应她等了这么久，不推给其他人，他们也急');
  // 要办的事、数字和顾客没说出口的心思，都照店长审过的字来，简介里不会多说
  const said: Level = { ...level, brief: '王阿姨来换套餐。', customer: { ...level.customer, who: '退休在家，在家都连无线网，每月只用 3GB。爱唠叨', why: '每月 59 元，40GB，想换一换', cares: '怕换了影响她的副卡' }, facts: [{ id: 'f', label: '王阿姨的套餐', value: '王阿姨每月 59 元，女儿是机主，要她本人到场', plan: null, heard: false }], guards: [{ ...level.guards[0]!, text: '没经王阿姨同意就替她办理' }] }, now = withGuest(said, guest);
  assert.deepEqual([now.brief, now.customer.why, now.customer.cares, now.facts[0]!.label, now.facts[0]!.value], ['孙先生来换套餐。', '每月 59 元，40GB，想换一换', '怕换了影响他的副卡', '孙先生的套餐', '孙先生每月 59 元，女儿是机主，要她本人到场']);
  assert.equal(now.customer.who, '开货车的，话少，问一句答一句。在家都连无线网。每月只用 3GB。');
  assert.equal(now.guards[0]!.text, '没经孙先生同意就替他办理');
  assert.deepEqual(withGuest(level, guest).checks.map(c => [c.id, c.points, c.rule]), level.checks.map(c => [c.id, c.points, c.rule]));
});
