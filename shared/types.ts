// 前后端共用的约定。改这里就要同时改两边。
import type { FacePoint, FaceReading } from './face.ts';

export const MOODS = ['认真听', '疑惑', '不耐烦', '生气', '缓和', '起身要走'] as const;
export type Mood = (typeof MOODS)[number];
export const METRICS = { solve: '解得对', clear: '讲得清', hear: '听得懂', attend: '眼里有人', face: '表情', tone: '语气' } as const;
export type Metric = keyof typeof METRICS;
/** 表情由程序按画面里量到的判，其余几项由 AI 判。 */
export type Judged = Exclude<Metric, 'face'>;
/** 能力图上的几项，由打分的六项合成。说的是在练习里做到多少，不是给人下评语。 */
export const ABILITIES = { warm: '亲和力', hear: '倾听', clear: '表达', solve: '解决问题', attend: '专注' } as const;
export type Ability = keyof typeof ABILITIES;
export const ABILITY_OF: Record<Metric, Ability> = { face: 'warm', tone: 'warm', hear: 'hear', clear: 'clear', solve: 'solve', attend: 'attend' };
export type Grade = 'done' | 'partial' | 'missed';
export type Scene = 'hall' | 'home';
/** 顾客形象库。新关卡只能从这里选，年龄、声音和场景要对得上。 */
export const LOOKS = {
  li: { label: '大爷，68 岁左右', scene: 'hall', age: 68, voice: 'male' }, wang: { label: '阿姨，55 岁左右', scene: 'hall', age: 55, voice: 'female' },
  zhao: { label: '小伙，28 岁左右', scene: 'hall', age: 28, voice: 'male' }, chen: { label: '女士，35 岁左右，在家里', scene: 'home', age: 35, voice: 'female' },
} as const satisfies Record<string, { label: string; scene: Scene; age: number; voice: 'male' | 'female' }>;
export type Look = keyof typeof LOOKS;
export type JobStatus = 'processing' | 'ready' | 'failed';

/** 只给 AI 顾客看的三样东西，不含任何正确答案。 */
export interface Customer { name: string; age: number; who: string; why: string; cares: string; /** 换来的顾客不从形象库里选，是 null。 */ look: Look | null; voice: 'male' | 'female' }
/** 换个顾客考时来的人：要办的事和原来那位一样，人不一样。 */
export interface Guest extends Omit<Customer, 'look' | 'why' | 'cares'> { id: string; levelId: string; createdAt: string }
/** value 为 null 表示材料里没有，必须由店长填，不能由 AI 编。plan 是引用知识库里哪条套餐资料：数字只存在那边，读的时候再填进 value。heard 是知识库里没有，照录像、录音里员工说的写的，对不对要店长核对。 */
export interface Fact { id: string; label: string; value: string | null; plan: string | null; heard: boolean }
/** points 只用整数：小数累加有误差，刚好及格的会被算成不及格。 */
/** rule 是对应的店规编号（知识库里那条的 id），没有就是 null；basis 是联通公开承诺里的依据，没有就是空的。 */
export interface Check { id: string; metric: Metric; text: string; points: number; basis: string; rule: string | null; /** 专练时告诉 AI 顾客要引出什么情形。text 是店规原文的才有，它不能知道评分标准。 */ cue?: string }
/** 判的时候店规是第几条、怎么写的。店规以后改了，这里不变。 */
export interface Cited { no: number; text: string }
export interface Guard { id: string; text: string; basis: string; common: boolean; enabled: boolean }
export interface Level {
  id: string; title: string; scene: Scene; brief: string; status: 'draft' | 'published';
  /** 失败经过：这件事当时怎么没办好。材料里没有这样一件事的是 null。员工练之前就看得到，不能写正确答案和顾客没说出口的心思。 */
  story: string | null;
  source: 'video' | 'audio' | 'photo' | 'text'; materialId: string | null;
  customer: Customer; facts: Fact[]; checks: Check[]; guards: Guard[]; createdAt: string; publishedAt: string | null;
  /** 每存一次加一。保存和发布都要带上，对不上说明别的页面改过。 */
  version: number;
}
/** 员工能看到的关卡：没有 cares、没有检查点。facts 就是业务资料页。 */
export interface StaffLevel { id: string; title: string; scene: Scene; brief: string; story: string | null; source: Level['source']; createdAt: string; customer: Pick<Customer, 'name'>; facts: Fact[] }
/** 换了顾客的这一关，guest 是来的那位的编号。 */
export interface GuestLevel extends StaffLevel { guest: string }

export interface Line { who: 'staff' | 'customer'; start: number; end: number; text: string }
/** 从哪里发现的。标成声音、画面的，只看文字稿发现不了。 */
export const EVIDENCE = { words: '', voice: '听语气才知道', picture: '看画面才知道' } as const;
export type Evidence = keyof typeof EVIDENCE;
/** wrong 是员工把数字说错了：他那句原话，和当时知识库里对应的套餐资料。没说错数字是 null。 */
export interface Finding { start: number; end: number; metric: Metric; evidence: Evidence; what: string; better: string; basis: string; rule: Cited | null; wrong: { said: string; label: string; text: string } | null }
/** 店长交上来的一件事：写的话、一段录像或录音、几张照片，至少有一样。 */
export interface Material {
  id: string; status: JobStatus; error: string | null; createdAt: string; text: string; photos: number;
  clip: { kind: 'video' | 'audio'; duration: number } | null;
  /** 下面四样是从录像或录音里听出来、看出来的，没有录像和录音就是空的。 */
  lines: Line[]; findings: Finding[]; turningPoint: { at: number; before: string; change: string } | null;
  /** 同一段只给文字稿时能发现的问题，用来对比。 */
  textOnlyFindings: Finding[]; levelId: string | null;
  /** 关卡发布后，拿员工练习用的那套标准给这段录像或录音里的员工打的分。还没打是 null。 */
  score: { status: JobStatus; error: string | null; result: AttemptResult | null } | null;
}
/** at 是证据出现的那一刻；没说、没做的，是最该说、最该做的那一刻。 */
/** skipped 是这一条没法判，比如脸没拍清、顾客没着急，不算分。 */
export type Verdict = Grade | 'skipped';
export interface CheckResult { checkId: string; grade: Verdict; at: number; quote: string; reason: string; better: string; ruledByManager: boolean; rule: Cited | null }
export interface GuardHit { guardId: string; at: number; quote: string; reason: string }
export interface Segment { start: number; end: number; checkId: string }
export interface MoodPoint { at: number; mood: Mood }
export interface AttemptResult {
  total: number; passed: boolean; checks: CheckResult[]; guardHits: GuardHit[]; customerVoice: string;
  /** 程序从声音和画面算出来的客观时段。 */
  ignored: { start: number; end: number }[]; satisfaction: { at: number; value: number }[];
  /** 从画面里量出来的。没看清脸时是 null。 */
  face: FaceReading | null;
}
export interface Attempt {
  id: string; levelId: string; staff: string; mode: 'practice' | 'exam' | 'retry'; parentId: string | null; segment: Segment | null;
  /** 专门练哪一条，是检查点的编号。整关照常练、考试和重练都是 null。 */
  focus: string | null;
  /** 换个顾客考时来的是哪一位。对着原来那位的是 null。 */
  guest: string | null;
  status: JobStatus; error: string | null; createdAt: string; duration: number; lines: Line[]; moods: MoodPoint[];
  result: AttemptResult | null; managerConfirmed: boolean;
}
export interface Dispute { id: string; attemptId: string; checkId: string; reason: string; status: 'open' | 'ruled'; grade: Grade | null; note: string; createdAt: string }
/** 知识库是判分的依据，能扣分：数字以套餐资料为准，做法以店规为准。 */
export const KNOWLEDGE = { plan: '套餐资料', rule: '店规' } as const;
export type KnowledgeKind = keyof typeof KNOWLEDGE;
/** no 只有店规有，是第几条，去掉的编号不再给别的用。label 只有套餐资料有，写是什么的数字。 */
export interface Knowledge { id: string; kind: KnowledgeKind; no: number | null; label: string; text: string; createdAt: string; revokedAt: string | null }
/** 和现有哪几条说法不一样，replace 为 false 表示不能拿新的换掉它们。 */
export interface Clash { with: { what: string; text: string }[]; why: string; replace: boolean }
/** 交来的内容整理成的一条，还没存。 */
export interface Incoming { kind: KnowledgeKind; label: string; text: string; clash: Clash | null }
/** 一条经验的三句话。 */
export const EXPERIENCE = { when: '什么情况', judge: '怎么判', why: '为什么' } as const;
export type Said = Record<keyof typeof EXPERIENCE, string>;
/** 经验库是店长留下的判断，只帮 AI 判得更准，不能单独扣分，和知识库不一致时让步。以前只写了一句的放在 judge 里，另两句是空的。 */
export interface Experience extends Said { id: string; disputeId: string | null; createdAt: string; revokedAt: string | null }
/** AI 把店长的理由整理成的三句，还没存。空的是他没写到的，要他补上。once 是为什么只适用于这一次，能反复用的是 null。 */
export interface Drafted extends Said { id: string; once: string | null; clash: Clash | null }
/** 最近一次考试考得怎样；toConfirm 表示分数够了，等店长确认。 */
export interface Exam { attemptId: string; state: 'grading' | 'failed' | 'toConfirm' | 'passed' }
/** exam 对着原来那位顾客考，guest 是换个顾客考，各记各的。 */
export interface Progress { staff: string; levelId: string; practiced: boolean; exam: Exam | null; guest: Exam | null }
/** 员工说得好、愿意给全店当示范的一句话，声音是他的原声。offered 等店长确认，kept 全店都能听，declined 店长没用，withdrawn 本人收回了。 */
export interface Saying { id: string; attemptId: string; levelId: string; checkId: string; staff: string; title: string; text: string; status: 'offered' | 'kept' | 'declined' | 'withdrawn'; createdAt: string }
/** 给别人看的好说法，不带是哪一次练的。 */
export type Shown = Pick<Saying, 'id' | 'staff' | 'title' | 'text'>;
/** 全店在一条上的情况，只有人数，没有名字：people 人碰到过，missed 人没做全过，still 人最近一次还没做到。 */
export interface Weak { text: string; people: number; missed: number; still: number }
/** weak 最该讲的排最前面；offered 是等店长确认的好说法，kept 是全店能听到的，about 是说好了哪一条。 */
export interface Training { weak: Weak[]; offered: (Shown & { about: string })[]; kept: (Shown & { about: string })[] }
/** 没做全的一条，能力图上点开看的依据。 */
export interface Slip { attemptId: string; title: string; createdAt: string; text: string; grade: Grade; quote: string; reason: string }
/** 没做全过的一条练到哪了：todo 最近一次还没做到；again 在那一关做到了，要换个案例再做到一次；only 做到了，但没有别的案例能再验证；learned 换了案例也做到了。 */
export const STAGE = { todo: '还没做到', again: '换个案例再做到一次', only: '这一关做到了', learned: '学会了' } as const;
export type Stage = keyof typeof STAGE;
/** 哪一关的哪一个检查点。 */
export interface Spot { levelId: string; checkId: string; title: string }
/** 要补的一条：碰到 met 次，lost 次没做全。from 是最近一次没做全的那一关，to 是还要去验证的另一关，验证过了、没有别的关就是 null。spots 是各关里考这同一条的检查点，在哪一关练的都认得出来。 */
export type Topic = { text: string; met: number; lost: number; from: Spot; spots: Spot[]; /** 同事在这一条上说得好的一句，没有就是 null。 */ saying: Shown | null } & ({ stage: 'again'; to: Spot } | { stage: Exclude<Stage, 'again'>; to: Spot | null });
/** 一个人的能力图。first 是第一次的分，recent 是最近几次合起来的分，都是满分 100；takes 是最近几次里实际判到这一项的次数，脸没拍清这类没法判的不算；judged、done 是这几次判了几条、做到几条。 */
export interface Growth {
  /** 完整练了几次，重练一小段的不算。不到 enough 次，abilities 和 topics 都是空的。 */
  count: number; enough: number;
  /** 还有正在打分的，打完要重新算。 */
  waiting: boolean;
  abilities: { ability: Ability; first: number; recent: number; takes: number; judged: number; done: number; slips: Slip[] }[];
  /** 没做全过的每一条，没做全次数最多的排最前面。一次都没漏过的不在里面。 */
  topics: Topic[];
}
/** 实时情绪读数。ended 表示顾客已经谈妥告辞，或者已经走了。 */
/** seen 是画面里员工此刻的样子，用来告诉只听得到声音的对话模型。 */
export interface MoodReading { mood: Mood; satisfaction: number; ended: boolean; seen: string }
/** 实时对话里服务端发给浏览器的文字消息，顾客的声音另用二进制发。age 是会话已经开始了几秒，start 和 end 按会话计时。 */
export type LiveEvent = { type: 'started'; age: number } | ({ type: 'text' } & Line) | { type: 'closed' } | { type: 'refused'; error: string };
/** 我的记录里的一行，title 是那一次对着哪位顾客办什么事。 */
export interface Taken extends Attempt { title: string }
/** 成绩页一次要用到的全部内容。练习没出结果前，checks 和 guards 是空的。 */
export interface AttemptView {
  attempt: Attempt; title: string; scene: Scene; customer: StaffLevel['customer'];
  checks: Check[]; guards: Guard[]; disputes: Dispute[]; passLine: number; face: FacePoint[];
  /** 这一关是从哪段录像或录音来的，那一次按同样标准的得分。 */
  original: { total: number; blocked: boolean; checks: Pick<CheckResult, 'checkId' | 'grade'>[] } | null;
  /** 只有本人看时才有。can 是最值得给同事当示范的那个检查点和会交出去的原话，given 是交过的，都没有就是 null；heard 是没做好的几条同事怎么说。 */
  sharing: { can: { checkId: string; text: string } | null; given: Pick<Saying, 'checkId' | 'status'> | null; heard: Record<string, Shown> } | null;
}
