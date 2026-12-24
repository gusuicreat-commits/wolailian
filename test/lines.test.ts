import assert from 'node:assert/strict';
import test from 'node:test';
import { addText, joined, quotes } from '../shared/lines.ts';
import type { Line } from '../shared/types.ts';
import { sameTalk } from '../server/attempts.ts';

const talk = (...parts: [Line['who'], string, number, number][]) => {
  const lines: Line[] = [];
  for (const [who, text, start, end] of parts) addText(lines, { who, text, start, end });
  return lines.map(l => `${l.who}：${l.text}`);
};

test('两个人同时说话，字交替着来，也各是完整的一句', () => {
  assert.deepEqual(talk(['customer', '我这手机号', 1, 1.8], ['staff', '大爷', 1.2, 1.6], ['customer', '用了', 1.8, 2.2], ['staff', '您好 ,', 1.6, 2],
    ['customer', '八年', 2.2, 2.6], ['staff', '请坐', 2.1, 2.5], ['customer', '。', 2.6, 2.6]),
  ['customer：我这手机号用了八年。', 'staff：大爷您好，请坐']);
});

test('一问一答再快，前后两次说的也不并成一句', () => {
  assert.deepEqual(talk(['staff', '每月一百元', 1, 2], ['customer', '含宽带吗?', 2.1, 2.6], ['staff', '含宽带', 2.8, 3.5]),
    ['staff：每月一百元', 'customer：含宽带吗？', 'staff：含宽带']);
  const quick = ['staff：月费五十九。', 'customer：多久？', 'staff：两年。'];
  assert.deepEqual(talk(['staff', '月费五十九。', 1, 2], ['customer', '多久？', 2.01, 2.31], ['staff', '两年。', 2.37, 3.1]), quick);
  // 对方是接着原来那句问完的，也一样
  assert.deepEqual(talk(['customer', '我想问', 1, 2], ['staff', '您说', 1.6, 2], ['customer', '要多久？', 2, 2.8], ['staff', '两年。', 3, 3.6]),
    ['customer：我想问要多久？', 'staff：您说', 'staff：两年。']);
  // 字幕每 0.2 秒一格，中间只空出两格，也是停下来听对方问完了
  assert.deepEqual(talk(['staff', '月费五十九。', 1, 2], ['customer', '多久？', 2, 2.4], ['staff', '两年。', 2.4, 3]), quick);
});

test('中间没人插话，停一下还算同一句，停久了另起一句；标点晚到也跟着上一句', () => {
  assert.deepEqual(talk(['customer', '我想', 0, 0.5], ['customer', '转走', 1.5, 2], ['customer', '.', 4, 4], ['customer', '听见没', 6, 7]),
    ['customer：我想转走.', 'customer：听见没']);
  // 标点等到下一句开口才来，也不能把隔了很久的两句并成一句
  assert.deepEqual(talk(['staff', '我查一下', 7, 9.4], ['customer', '先跟我说一声', 9.6, 12.6], ['staff', '。', 15, 15.2], ['staff', '您合约还没到期', 15.2, 16.6]),
    ['staff：我查一下。', 'customer：先跟我说一声', 'staff：您合约还没到期']);
  // 标点和下一句的头几个字一起来，也归上一句
  assert.deepEqual(talk(['staff', '每月40个G流量', 1, 3], ['customer', '嗯。', 3.1, 3.4], ['staff', '、200分钟通话', 3.6, 5]),
    ['staff：每月40个G流量、', 'customer：嗯。', 'staff：200分钟通话']);
  assert.deepEqual(talk(['staff', '多少钱', 1, 3], ['customer', '嗯。', 3.1, 3.4], ['staff', '？ ！您说', 3.6, 5]), ['staff：多少钱？！', 'customer：嗯。', 'staff：您说']);
  // 金额断在两段里，不能听错，也不能多出一句空的
  const nod = ['customer', '嗯。', 3.1, 3.4] as const;
  assert.deepEqual(talk(['staff', '补卡9', 1, 3], [...nod], ['staff', '.9元', 3.8, 5]), ['staff：补卡9.9元', 'customer：嗯。']);
  assert.deepEqual(talk(['staff', '补卡9', 1, 3], [...nod], ['staff', '.9', 3.8, 4], ['customer', '啊', 4.1, 4.3], ['staff', '5元', 4.1, 5]), ['staff：补卡9.95元', 'customer：嗯。', 'customer：啊']);
  for (const [a, b] of [['补卡9', ' .9元'], ['补卡9.', '9元'], ['补卡9.', ' 9元']] as const) assert.deepEqual(talk(['staff', a, 1, 3], [...nod], ['staff', b, 3.8, 5]), ['staff：补卡9.9元', 'customer：嗯。']);
  assert.deepEqual(talk(['staff', '补卡9', 1, 3], [...nod], ['staff', '.', 3.8, 3.9], ['staff', '9元', 3.9, 5]), ['staff：补卡9.9元', 'customer：嗯。']);
  // 隔久了，点就是句号
  assert.deepEqual(talk(['staff', '尾号是9.', 1, 3], ['customer', '对，什么时候能好？', 3.1, 6], ['staff', '3天', 7, 8]), ['staff：尾号是9.', 'customer：对，什么时候能好？', 'staff：3天']);
  assert.deepEqual(talk(['staff', '补卡9.9', 1, 3], ['customer', '多少？', 3.1, 3.5], ['staff', '9.9元', 3.9, 5]), ['staff：补卡9.9', 'customer：多少？', 'staff：9.9元']);
  assert.deepEqual(talk(['staff', '每月59元.', 1, 3], [...nod], ['staff', '29元的也有', 3.8, 5]), ['staff：每月59元.', 'customer：嗯。', 'staff：29元的也有']);
  assert.deepEqual(talk(['staff', ' ', 0, 1]), []);
});

test('找原话：标点不一样不要紧，数字不能只截一半', () => {
  const said = joined(['您好， 月费 159 元，', '补卡 9.9 元，一共 1,000 元.', '合约剩五十九', '十分钟办好，五十九块九。万一不行再说']);
  for (const quote of ['月费159元', '159元。', '补卡9.9元，一共', '1000元', '您好月费', '十分钟', '合约剩五十九', '五十九块九', '元，补卡', '不行再说']) assert.ok(quotes(said, quote), quote);
  for (const quote of ['59元', '月费15', '9元', '99元', '补卡9', '九块九', '五十九块', '剩五十', '', '。', '没说过']) assert.ok(!quotes(said, quote), quote);
});

test('交上来的字幕是不是这次对话的：断在哪、标点不一样都认得，别的对话的、空着的不认', () => {
  const said = { customer: '我这个 套餐,一个月要159.9元太贵了?我都用不完，你帮我看看能不能换个便宜点的，别到时候又多扣我钱', staff: '您稍等，我先查一下您现在的合约和每个月用了多少流量。' };
  const all: Line[] = [{ who: 'customer', text: '我这个套餐，一个月要159.9元太贵了？', start: 0, end: 3 }, { who: 'staff', text: '您稍等，我先查一下您现在的合约和每个月用了多少流量。', start: 3, end: 6 }, { who: 'customer', text: '我都用不完，你帮我看看能不能换个便宜点的，别到时候又多扣我钱', start: 6, end: 9 }];
  assert.ok(sameTalk(all, said));
  // 断线时最后几个字没等到
  assert.ok(sameTalk(all.slice(0, 2), said));
  assert.ok(sameTalk([], { staff: '您好', customer: '你好，我来改个套餐' }));
  for (const other of [[], [{ who: 'staff' as const, text: '宽带我先测进户的网速，今天修不好明天上午十点前再上门。', start: 0, end: 4 }], [...all, ...all].map(l => ({ ...l, who: l.who === 'staff' ? 'customer' as const : 'staff' as const }))]) assert.ok(!sameTalk(other, said));
});
