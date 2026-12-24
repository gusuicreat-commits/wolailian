// 知识库里交 Word 和 PDF。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generate, media, setup } from './fixtures.ts';

const files = media(), temp = mkdtempSync(join(tmpdir(), 'wolailian-test-')), at = (name: string) => join(temp, name);
test.after(() => rmSync(temp, { recursive: true, force: true }));
const script = (code: string, ...args: string[]) => execFileSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('Quartz'); const open = file => $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(file)); function run(a) { ${code} }`, ...args], { encoding: 'utf8' }).trim();
const words = '顾客进厅要有人招呼。';
function word(type: 'doc' | 'docx'): Buffer<ArrayBuffer> {
  writeFileSync(at('a.html'), `<meta charset="utf-8"><p style="font-size:24pt">${words}</p>`);
  execFileSync('textutil', ['-convert', type, at('a.html'), '-output', at('a.' + type)]);
  return readFileSync(at('a.' + type));
}
const given = (...files: [name: string, body: Buffer<ArrayBuffer>][]) => {
  const form = new FormData();
  for (const [name, body] of files) form.append('files', new Blob([body], { type: name.endsWith('.jpg') ? 'image/jpeg' : '' }), name);
  return form;
};

test('知识库收 Word 和 PDF，中文画得出来，读完不留，读不了、对不上的说清楚', async t => {
  const { api, outputs, requests, store } = setup(t, files);
  outputs.knowledge = { differ: null, items: [{ kind: 'rule', label: '', text: '进厅要招呼。', clash: null }] };
  // 别的测试也在用系统的临时文件夹，单独给一个才数得清
  const borrowed = process.env.TMPDIR = mkdtempSync(at('tmp-')), kept = readdirSync(store.dir);
  const send = async (form: FormData) => {
    await api('/knowledge/incoming', 200, form);
    return (requests.at(-1)!.input[0].content as { type: string; text?: string; filename?: string; file_data?: string }[]).slice(1);
  };
  const told = await send(given(['规范.docx', word('docx')], ['旧规范.DOC', word('doc')])), sent = told.filter(c => c.type === 'input_file');
  assert.deepEqual(told.map(c => c.text ?? c.filename), ['第 1 份“规范.docx”', '规范.pdf', '第 2 份“旧规范.DOC”', '旧规范.pdf']);
  const pdfs = sent.map(c => Buffer.from(c.file_data!.replace(/^data:application\/pdf;base64,/, ''), 'base64'));
  for (const pdf of pdfs) {
    writeFileSync(at('b.pdf'), pdf);
    assert.match(script('return open(a[0]).string.js', at('b.pdf')), new RegExp(words));
    // 字能复制不等于看得见：这一页只有中文，画出来得有墨
    execFileSync('sips', ['-s', 'format', 'jpeg', at('b.pdf'), '--out', at('b.jpg')]);
    assert.ok(generate('-i', at('b.jpg'), '-vf', 'format=gray', '-f', 'rawvideo').filter(v => v < 128).length > 1000, '中文没画出来');
  }
  // PDF 原样交。和照片混着交，也照店长排的先后，他说“以第一份为准”才对得上
  const photo = ['资费.jpg', readFileSync(at('b.jpg'))] as [string, Buffer<ArrayBuffer>], paper = ['规范.pdf', pdfs[0]!] as [string, Buffer<ArrayBuffer>];
  for (const order of [[photo, paper], [paper, photo]]) {
    const mixed = given(...order);
    mixed.set('text', '以第一份为准');
    const all = await send(mixed);
    assert.deepEqual(all.map(c => c.text ?? c.type), ['店长写的：\n以第一份为准', ...order.flatMap(([name], i) => [`第 ${i + 1} 份“${name}”`, name.endsWith('.pdf') ? 'input_file' : 'input_image'])]);
    assert.equal(all.find(c => c.type === 'input_file')!.file_data, sent[0]!.file_data);
  }
  assert.deepEqual(readdirSync(borrowed), []);
  assert.deepEqual(readdirSync(store.dir), kept);

  // 读不了的说清是哪一份、怎么办，不拿去问 AI
  writeFileSync(at('b.pdf'), pdfs[0]!);
  script('const pdf = open(a[0]); for (let i = 1; i < 31; i++) pdf.insertPageAtIndex(pdf.pageAtIndex(0).copy, i); pdf.writeToFile(a[1])', at('b.pdf'), at('long.pdf'));
  script("open(a[0]).writeToFileWithOptions(a[1], $({ [$.PDFDocumentUserPasswordOption.js]: 'x', [$.PDFDocumentOwnerPasswordOption.js]: 'x' }))", at('b.pdf'), at('locked.pdf'));
  const asked = requests.length, junk = Buffer.from('不是文件');
  for (const [form, reason] of [
    [given(['资费表.xlsx', junk]), /“资费表.xlsx”不是 Word、PDF 或照片.*另存为 PDF/],
    [given(['规范.pdf', junk]), /“规范.pdf”没能打开/],
    [given(['规范.docx', word('docx').subarray(0, 2000)]), /“规范.docx”没能打开.*另存为 PDF/],
    [given(['规范.pdf', readFileSync(at('locked.pdf'))]), /“规范.pdf”要密码/],
    [given(['报价.jpg', junk]), /“报价.jpg”打不开/],
    [given(...Array.from({ length: 7 }, () => photo)), /最多交 6 张照片/],
    [given(['大.pdf', Buffer.alloc(41 * 1024 * 1024)]), /超过 40 兆/],
    [given(['空的.pdf', Buffer.from('')]), /“空的.pdf”是空的/],
    [given(['长.pdf', readFileSync(at('long.pdf'))], ['规范.docx', junk]), /超过 30 页了.*分几次交/],
  ] as const) {
    const { error } = await api<{ error: string }>('/knowledge/incoming', /30 页|40 兆/.test(reason.source) ? 413 : 400, form);
    assert.match(error, reason);
  }
  // 电脑上没有读 Word 的程序，不能说成是文件坏了
  const { PATH } = process.env;
  process.env.PATH = '/usr/bin:/bin';
  try { assert.match((await api<{ error: string }>('/knowledge/incoming', 400, given(['规范.docx', word('docx')]))).error, /还没装读 Word 的程序.*另存为 PDF/); } finally { process.env.PATH = PATH; }
  assert.equal(requests.length, asked);

  // 新旧两份说法不一样，不替店长选
  outputs.knowledge = { differ: '“旧价目.pdf”写 59 元，“新价目.pdf”写 69 元。', items: [] };
  assert.match((await api<{ error: string }>('/knowledge/incoming', 400, given(['旧价目.pdf', pdfs[0]!], ['新价目.pdf', pdfs[1]!]))).error, /说法不一样：“旧价目.pdf”写 59 元，“新价目.pdf”写 69 元。请去掉不对的那份/);
  // 官方文件长，条数再多也不丢
  const many = Array.from({ length: 120 }, (_, i) => ({ kind: 'rule', label: '', text: `第${i}件事要做到。`, clash: null }));
  outputs.knowledge = { differ: null, items: many };
  assert.equal((await api<{ items: unknown[] }>('/knowledge/incoming', 200, given(['规范.pdf', pdfs[0]!]))).items.length, 120);
});
