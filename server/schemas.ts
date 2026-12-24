import { z } from 'zod';
import { AMOUNT } from '../shared/numbers.ts';
import { EVIDENCE, LOOKS, METRICS, MOODS, type Evidence, type Look, type Scene } from '../shared/types.ts';

export const nonempty = z.string().trim().min(1);
export const metric = z.enum(Object.keys(METRICS) as (keyof typeof METRICS)[]);
/** 由 AI 判的几项。表情由程序判。 */
export const judged = metric.exclude(['face']);
export const grade = z.enum(['done', 'partial', 'missed']);
export const scene = z.enum(['hall', 'home']);
export const mode = z.enum(['practice', 'exam', 'retry']);

export const words = nonempty.max(120);
/** 金额、流量、通话时长只存在套餐资料里，店规和经验写了，改一处就会漏另一处。 */
export const withoutAmounts = words.refine(value => !AMOUNT.test(value), '店规和经验里不写金额、流量，这些数字只写在套餐资料里');
const clash = z.strictObject({ nos: z.array(z.int().positive()).min(1).max(8), why: nonempty.max(40) }).nullable();
/** differ 是交来的几份材料之间说法不一样的地方。条数不设上限，官方文件长，限了就会悄悄漏掉后面的。 */
export const sorted = z.strictObject({ differ: nonempty.max(100).nullable(), items: z.array(z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('plan'), label: nonempty.max(20), text: words, clash }),
  z.strictObject({ kind: z.literal('rule'), label: z.literal(''), text: withoutAmounts, clash }),
])) });
export const clashOnly = z.strictObject({ clash });
export const incomingForm = z.object({ text: z.string().trim().max(20000) });
/** 经验的一句话，没写到的是空串。 */
const sentence = z.string().trim().max(80).refine(value => !AMOUNT.test(value), '经验里不写金额、流量，这些数字只写在套餐资料里');
export const drafted = z.strictObject({ when: sentence, judge: sentence, why: sentence, once: nonempty.max(40).nullable(), repeats: z.int().positive().nullable(), clash });
export const whole = z.object({ when: sentence, judge: sentence, why: sentence });
/** 店长交来的三句，缺哪句、哪句不合适由 experience.ts 说清楚。 */
export const said = z.object({ when: z.string().trim(), judge: z.string().trim(), why: z.string().trim() });
export const reworded = said.extend({ was: z.object({ when: z.string(), judge: z.string(), why: z.string() }) });
export const reason = z.object({ text: nonempty.max(2000), dispute: z.object({ id: nonempty, grade }).nullable() });
export const keeping = z.object({ take: z.array(z.int().nonnegative()).min(1).refine(all => new Set(all).size === all.length, '同一条只能存一次') });

const time = z.number().nonnegative();
const interval = z.strictObject({ start: time, end: time });
const line = interval.extend({ who: z.enum(['staff', 'customer']), text: nonempty });
const satisfaction = z.number().min(0).max(100);
const mood = z.enum(MOODS);
const segment = interval.extend({ checkId: nonempty });
/** 开始一次对话：是谁、哪一关、练还是考。call 是这次对话的编号，更新前就开着的旧页面没有。 */
export const liveSession = z.object({ call: nonempty, levelId: nonempty, staff: nonempty, mode, parentId: nonempty.nullish(), segment: segment.nullish(), focus: nonempty.nullish(), guest: nonempty.nullish() });

const pose = z.object({ down: z.number(), side: z.number(), eyes: z.number(), frown: z.number(), droop: z.number(), smile: z.number() });
/** 店里的录像，浏览器从头量一遍以后交上来。 */
export const filmed = z.object({ points: z.array(z.object({ at: time, pose: pose.nullable() })).max(2000) });

// 是谁、哪一关、练还是考，都以开始对话时记下的为准，这里只说是哪一次对话。浏览器的相对时间允许越界，上传后按实际录像长度收回。
export const attemptMeta = z.object({
  call: nonempty,
  duration: time, lines: z.array(line.extend({ start: z.number(), end: z.number() })),
  moods: z.array(z.object({ at: z.number(), mood })),
  satisfaction: z.array(z.object({ at: z.number(), value: satisfaction })),
  // 升级时还开着旧页面的：没记眼睛的，眼睛按平看算；没有这一项，或者没记表情的，当没量到。别的缺了、坏了要拒收，不能悄悄当成没量到
  face: z.union([z.array(z.object({ at: z.number(), pose: z.union([pose, pose.extend({ eyes: z.undefined().optional() }).transform(p => ({ ...p, eyes: 0 }))]).nullable() })).max(2000),
    z.array(z.object({ at: z.number(), pose: z.strictObject({ down: z.number(), side: z.number(), smile: z.number() }).nullable() })).transform(() => [])]).default([]),
});
export const liveCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('mood'), mood, seen: z.string().max(40) }), z.object({ type: z.literal('close') }),
]);
export const moodInput = z.object({
  levelId: nonempty, guest: nonempty.nullish(), lines: z.array(line),
  audio: z.string().regex(/^data:audio\/(?:wav|mpeg|mp3|webm)(?:;codecs=[^;,]+)?;base64,[A-Za-z0-9+/]+={0,2}$/).optional(),
  frames: z.array(z.string().regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/)).optional(),
});
/** 画面里只看得见他低着头，看不见他在看什么。 */
const seenOnly = (value: string) => !/(?<!查)(?:看|玩|刷|盯)(?:着|了)?(?:自己的?|[他她]的?|[那这一]部)?手机(?![号卡费套账短信流业余合里上])/.test(value);
const guessed = '看不出他低着头在看什么，写“低着头”，不写看手机';
export const moodOutput = z.strictObject({ mood, satisfaction, ended: z.boolean(), seen: z.string().max(40).refine(seenOnly, guessed) });

const looks = Object.keys(LOOKS) as Look[];
const customer = z.strictObject({
  name: nonempty, age: z.number().int().nonnegative(), who: nonempty, why: nonempty, cares: nonempty,
  look: z.enum(looks), voice: z.enum(['male', 'female']),
});
const fact = z.strictObject({ id: nonempty, label: nonempty, value: z.string().nullable() });
/** AI 指认资料时填的编号，没有对应的就是 null。 */
const number = z.int().positive().nullable();
const check = z.strictObject({ id: nonempty, metric, text: nonempty, points: z.int().min(0).max(100) });
const guard = z.strictObject({ id: nonempty, text: nonempty });

// 店长编辑时允许自行增减检查点和调整分值，合计、场景和通用防线由 levels.ts 核验。
export const versioned = z.object({ version: z.number().int() });
export const editLevel = z.object({
  title: nonempty, brief: nonempty, story: z.string().trim().nullable().transform(value => value || null), scene, customer, facts: z.array(fact.extend({ plan: nonempty.nullable(), heard: z.boolean() })),
  checks: z.array(check.extend({ basis: z.string(), rule: nonempty.nullable(), cue: z.string().optional() })).min(1),
  guards: z.array(guard.extend({ basis: z.string(), common: z.boolean(), enabled: z.boolean() })),
}).partial().extend(versioned.shape);

const description = nonempty.max(60).refine(value => !/未提供|按画面估计/.test(value), '请描述顾客本人，不写未提供或按画面估计');
const oneSentence = (value: string) => !/[\r\n]|[。！？!?][”’」』]*\s*[^。！？!?\s”’」』]/u.test(value);
const aiCustomer = customer.extend({
  name: nonempty.refine(value => /^\p{Script=Han}{2,}$/u.test(value) && !/未提供|按画面估计/.test(value), '请用虚构的姓加称呼')
    .describe('虚构的姓加称呼，如李大爷、王阿姨、赵先生、陈女士'),
  who: description, why: description, cares: description,
});
// 分值由程序分，AI 不填：让它填，同一段录像每次分得都不一样。
const aiChecks = z.array(check.omit({ points: true }).extend({ metric: judged, text: nonempty.max(30).describe('对应店规的写会碰到的情形，其余的写一件能从录像判断的事'), rule: number })).min(1);

export const draft = z.strictObject({
  title: nonempty.max(16).describe('写清人和事'),
  brief: nonempty.max(40).refine(oneSentence, '只写一句话').refine(value => !/咨询|诉求/.test(value), '不要写咨询或诉求')
    .describe('一句话介绍场景，不用咨询、诉求等公文词'),
  story: nonempty.max(80).refine(seenOnly, guessed).nullable().describe('失败经过，材料里没有这样一件事就填 null'),
  customer: aiCustomer,
  facts: z.array(fact.extend({
    label: nonempty.max(12).refine(label => !/当前运营商|顾客自述|后续谁跟进/.test(label), '只列办理所需的系统资料'),
    plan: number, heard: z.boolean(),
  })).max(8).refine(items => items.filter(f => f.value === null && f.plan === null).length <= 3,
    'value 和 plan 都为 null 的资料最多 3 项，请合并同一件事，不要编造数值').meta({
      description: '只收录必须查询的业务资料，value 和 plan 都为 null 的最多 3 项',
      contains: {
        type: 'object', additionalProperties: false, required: ['id', 'label', 'value', 'plan', 'heard'],
        properties: { id: { type: 'string' }, label: { type: 'string' }, value: { type: 'null' }, plan: { type: 'null' }, heard: { type: 'boolean' } },
      },
      minContains: 0, maxContains: 3,
    }),
  applies: z.array(z.strictObject({ no: z.int().positive(), applies: z.boolean() })).describe('rules 里每一条都写，这一关用不用得上'),
  checks: aiChecks, guards: z.array(guard).max(3).describe('仅列一旦发生就不及格的禁止事项'),
});

/** 换个顾客考时来的两位。要办的事照原来的，不让 AI 写。 */
export const guests = z.strictObject({ guests: z.array(aiCustomer.omit({ look: true, why: true, cares: true }).extend({ age: z.int().min(20).max(75) })).length(2) });

const sameScene = (value: { scene: Scene; customer: { look: Look } }) => LOOKS[value.customer.look].scene === value.scene;
const sceneRule = 'customer.look 必须与 scene 对应';
export const sceneDraft = draft.extend({ scene }).refine(sameScene, sceneRule);

const finding = interval.extend({
  metric, evidence: z.enum(Object.keys(EVIDENCE) as (keyof typeof EVIDENCE)[]),
  what: nonempty.max(50).refine(seenOnly, guessed), better: nonempty.max(50).describe('员工能直接说出口的话'), rule: number,
  wrong: z.strictObject({ said: nonempty.max(80), plan: z.int().positive() }).nullable(),
});
const distinctReasons = (items: { what: string }[]) => new Set(items.map(f => f.what)).size === items.length;
/** 员工报过的数字，一个一条，先逐个和资料对过，再列问题。 */
const quoted = z.array(z.strictObject({ said: nonempty.max(40), plan: number, same: z.boolean().nullable() })).max(20);
export const textReview = z.strictObject({
  quoted,
  findings: z.array(finding.extend({ evidence: z.literal('words') })).max(6).refine(distinctReasons, '同一问题只留一条'),
});
const clipReview = <E extends z.ZodType<Evidence>>(evidence: E) => draft.extend({
  scene, lines: z.array(line), quoted, findings: z.array(finding.extend({ evidence })).max(6).refine(distinctReasons, '同一问题只留一条'),
  turningPoint: z.strictObject({ at: time, before: nonempty.refine(seenOnly, guessed), change: nonempty.refine(seenOnly, guessed) }).nullable(),
}).refine(sameScene, sceneRule);
export const videoReview = clipReview(finding.shape.evidence);
/** 录音里没有画面，问题只能出在话和语气上。 */
export const audioReview = clipReview(z.enum(['words', 'voice']));
export const dictation = z.strictObject({ text: z.string().trim() });

const evidence = z.strictObject({
  at: time.describe('从录像开头算起的秒数；遗漏时填最该说或做的时刻'),
  quote: z.string(),
  reason: nonempty.max(60).refine(value => !/(?:^|[，。！？,；\s])(?:该)?员工|静默时段|证据|bothSilent|\d+\.\d+\s*(?:秒|s\b)/i.test(value),
    '直接对员工说，不写员工做主语、小数秒数、静默时段、证据或 bothSilent').refine(seenOnly, guessed),
});
export const assessment = z.strictObject({
  checks: z.array(evidence.extend({
    checkId: nonempty, grade, better: z.string().trim().max(70),
  })),
  guardHits: z.array(evidence.extend({ guardId: nonempty })),
  heated: z.array(interval).describe('顾客不耐烦、着急或发火的时段，没有就填空数组'),
  customerVoice: nonempty.max(60).refine(value =>
    value.split(/[。！？!?]+[”’」』]*|[\r\n]/u).filter(part => part.trim()).length <= 2, '顾客心声只写一两句').refine(seenOnly, guessed),
});
