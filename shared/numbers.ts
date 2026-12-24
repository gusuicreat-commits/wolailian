// 话里的数字：中文、阿拉伯数字都认。

// 五十九元和 59 元是同一个数。二〇二六、九点九、两万三千这几种写法都认。
const WORD = '[零〇一二两三四五六七八九十百千万]+(?:点[零〇一二两三四五六七八九]+)?';
const digit = (c: string) => '零一二三四五六七八九'.indexOf(c.replace('〇', '零').replace('两', '二'));
const SCALE: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
function arabic(word: string): string {
  const [whole = '', decimals] = word.split('点');
  let total = 0, section = 0, last = 0;
  for (const c of whole) {
    if (c === '万') { total += (section + last) * 10000; section = last = 0; }
    else if (SCALE[c]) { section += (last || 1) * SCALE[c]; last = 0; }
    else last = digit(c);
  }
  const value = /[十百千万]/.test(whole) ? String(total + section + last) : [...whole].map(digit).join('');
  return decimals ? `${value}.${[...decimals].map(digit).join('')}` : value;
}
const ANY = new RegExp(WORD, 'g');
const WITH_UNIT = new RegExp([
  `(?<![万统唯第零〇一二两三四五六七八九十百千])${WORD}(?=元|块钱|角|毛钱|折|个月|个?小时|分钟|天|年|月(?![初中底末])|号|日|个?(?:兆|[GMgm]))`,
  `(?<![统唯])(?!一块)${WORD}(?=块)`, `(?<=百分之)${WORD}`,
].join('|'), 'g');
const PRICE = new RegExp(`(\\d+|${WORD})块([1-9一二三四五六七八九])(?![\\d十百个年月天])`, 'g');
/** 一段话里的数字。loose 时中文数字一律算；否则只算带单位的，免得把“等一下”“一起”当成数字。 */
export function numbers(value: string, loose = false): string[] {
  const plain = (n: string) => /\d/.test(n) ? n : arabic(n);
  // 五十九块九，就是 59.9 元
  const text = value.normalize('NFKC').replace(PRICE, (_, yuan: string, jiao: string) => `${plain(yuan)}.${plain(jiao)}元`);
  return [...text.match(/\d+(?:\.\d+)?/g) ?? [], ...(text.match(loose ? ANY : WITH_UNIT) ?? []).map(arabic)];
}

/** 去掉标点以后，哪几个字连起来是一个数字。五十九块九也是一个。 */
export const WHOLE = new RegExp(`(?:\\d+|${WORD})块[1-9一二三四五六七八九](?![\\d十百个年月天])|\\d+(?:\\.\\d+)?|${WORD}`, 'g');

/** 金额、流量、通话时长。几百块、一块儿、分两块讲，都不算。 */
export const AMOUNT = new RegExp([
  '\\d+(?:\\.\\d+)?\\s*(?:元|块|角|个?(?:兆|[GM]B?(?![A-Za-z]))|分钟通话)',
  `(?<![几数好上统唯零〇一二两三四五六七八九十百千万])${WORD}(?:元|块钱|毛钱|个?(?:兆|[GM]B?(?![A-Za-z]))|分钟通话)`,
  '(?<![几数好上零〇一二两三四五六七八九十百千万])(?!万一)[零〇一二两三四五六七八九十百千万]*[十百千万][零〇一二两三四五六七八九十百千万]*块(?!儿)',
].join('|'), 'i');
