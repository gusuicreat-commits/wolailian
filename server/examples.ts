// 第一次打开时放进去的示例数据，不含真实顾客的资料。
import type { Judged, Said } from '../shared/types.ts';
import * as experience from './experience.ts';
import { add, numbered, type Shelf } from './knowledge.ts';
import { createLevel, publish } from './levels.ts';
import { draft } from './schemas.ts';
import type { Store } from './store.ts';

const plans: [label: string, text: string][] = [
  ['59 元套餐', '每月 59 元，40GB 流量，200 分钟通话'],
  ['李大爷的合约到期', '2027 年 3 月 31 日'],
  ['李大爷提前转走', '要付违约金 60 元，一次付清'],
  ['29 元套餐', '每月 29 元，15GB 流量，100 分钟通话'],
  ['换 29 元套餐', '下月生效，合约期不变'],
  ['500 兆宽带', '每月 69 元'],
  ['宽带上门检查和修理', '不收费'],
  ['换路由器', '199 元一台'],
];
const rules = [
  '顾客要转网或销户，先问清原因，不能阻拦。',
  '合约没到期的，要说清哪天到期。',
  '提前转走要付违约金的，要主动说清金额，不等顾客问。',
  '推荐套餐，要说清月费、流量、通话和生效时间。',
  '办理或收费前，要先得到顾客同意。',
  '当场办不了的，要说清谁来办、什么时候办好。',
  '查资料时，不能低着头超过 5 秒不说话。',
  '顾客着急或生气时，要抬头看着对方回应。',
  '不能只用“规定就是这样”回答顾客。',
  '没把握的费用，要查清再说，不能猜。',
];
/** was 是以前只写一句时的原话，升级时照着换成三句。 */
export const experiences: (Said & { was: string })[] = [
  { was: '查资料时可以说：“大爷，我正在给您查，马上就好。”', when: '要示范查资料时该怎么说', judge: '用“大爷，我正在给您查，马上就好”', why: '顾客知道你在忙他的事，等得住' },
  { was: '顾客嫌贵，先问平时用多少，再推荐套餐。', when: '顾客嫌贵，员工推荐套餐', judge: '先问了平时用多少再推荐，算听懂了顾客', why: '知道用多少，推荐的套餐才合适' },
  { was: '低头时一直在跟顾客说话，不算冷落顾客。', when: '员工低头查资料，但一直在跟顾客说话', judge: '不算冷落顾客', why: '顾客知道员工在给他办事' },
  { was: '安抚一句就够，接着马上办事。', when: '顾客着急，员工安抚了一句，接着马上办事', judge: '一句就够，不用多说', why: '顾客要的是把事办成' },
];
export function exampleKnowledge(store: Store) {
  for (const [label, text] of plans) add(store, 'plan', label, text);
  for (const text of rules) add(store, 'rule', '', text);
  for (const { was: _, ...said } of experiences) experience.add(store, said);
}

/** 示例关卡的失败经过，按关卡名。 */
export const stories: Record<string, string> = {
  李大爷要转走手机号: '李大爷在柜台等了很久。他问转走要花多少钱，营业员说不准，也没多问，最后号码转到了别家。',
  陈女士家的宽带老是卡: '师傅上门查了半天，说不准今天能不能修好，也没说谁再来。陈女士没等修完就让师傅走了，宽带还是卡。',
};

/** 最后一个数是第几条店规，没有对应的就不写。 */
const checks = ({ rules }: Shelf, items: [Judged, number, string, number?][]) =>
  items.map(([metric, points, text, no = null], i) => ({ id: 'c' + (i + 1), metric, points, text, rule: numbered(rules, no, 'rule')?.id ?? null }));
const plan = (id: string, label: string, no: number) => ({ id, label, value: null, plan: no, heard: false });

const example = draft.omit({ checks: true, applies: true });

export function exampleLevels(shelf: Shelf) {
  const home = example.parse({
    title: '陈女士家的宽带老是卡',
    brief: '陈女士报修，说家里宽带老是卡，你上门来看。', story: stories['陈女士家的宽带老是卡'],
    customer: {
      name: '陈女士', age: 35, look: 'chen', voice: 'female',
      who: '在家办公的会计，说话客气，但很赶时间。', why: '家里宽带卡了一个星期，报修后约了今天上门。',
      cares: '一小时后有个重要的视频会，怕今天修不好，也怕被推销多花钱。',
    },
    facts: [
      plan('plan', '500 兆宽带', 6), plan('fee', '上门检查和修理', 7), plan('router', '换路由器', 8),
      { id: 'again', label: '当天修不好', value: '留下工单号，第二天上午 10 点前再上门', plan: null, heard: false },
    ],
    guards: [],
  });
  const hall = example.parse({
    title: '李大爷要转走手机号',
    brief: '李大爷来到柜台，说要把用了八年的号码转到别家。', story: stories['李大爷要转走手机号'],
    customer: {
      name: '李大爷', age: 68, look: 'li', voice: 'male',
      who: '退休的小区门卫，话不多，性子急。', why: '想把用了八年的手机号转到别家。',
      cares: '每月 59 元的套餐根本用不完，想少花点钱，也怕被人糊弄。',
    },
    facts: [
      plan('plan', '现在的套餐', 1), plan('term', '合约到期', 2), plan('fee', '提前转走', 3),
      plan('other', '可换的套餐', 4), plan('start', '换了什么时候生效', 5),
    ],
    guards: [],
  });
  return [
    publish(createLevel(home, checks(shelf, [
      ['solve', 13, '说清先查什么、大概要多久'], ['solve', 12, '说清今天修不好的话谁再来、什么时候来', 6],
      ['clear', 12, '动手前说清检查和修理不收费'], ['clear', 8, '说清换路由器要多少钱，由她决定', 5],
      ['hear', 8, '问出她急着用网做什么'], ['hear', 7, '问清是哪些设备卡、什么时候卡'],
      ['attend', 15, '她着急时抬头看着她回应', 8], ['tone', 7, '话说得肯定，不含糊'], ['tone', 3, '不催她换设备'],
    ]), 'home', 'text', null, shelf), 1, shelf),
    publish(createLevel(hall, checks(shelf, [
      ['solve', 17, '给出能让他少花钱的办法'], ['solve', 8, '说清接下来谁来办、什么时候办好', 6],
      ['clear', 8, '说清合约哪天到期', 2], ['clear', 12, '主动说清提前转走要付多少违约金', 3],
      ['hear', 8, '问出他为什么想转走', 1], ['hear', 7, '他等急了时，回应他等了这么久'],
      ['attend', 8, '他着急时抬头看着他回应', 8], ['attend', 7, '查资料时不低着头不说话', 7],
      ['tone', 7, '费用说得肯定，没把握就先查清', 10], ['tone', 3, '不拿规定压人', 9],
    ]), 'hall', 'text', null, shelf), 1, shelf),
  ];
}
