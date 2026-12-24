import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..'), pages = execFileSync('git', ['ls-files', '-z', 'web'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

test('除了登录页那张光点组成的脸，页面里不放图片和视频', () => {
  assert.deepEqual(pages.filter(f => /\.(webp|png|jpe?g|gif|avif|svg|mp4|webm|mov)$/i.test(f)), ['web/src/portrait.webp'], '不用 AI 画的人和配图。顾客只用名字、声音条和说的话表示，见 docs/方案.md');
});

test('页面和自带的内容里不写“示例”“模拟”', () => {
  const shown = [...pages.filter(f => /\.(tsx?|html)$/.test(f)), 'server/examples.ts'];
  const found = shown.filter(f => /示例|模拟|演示用/.test(readFileSync(join(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')));
  assert.deepEqual(found, [], '页面上直接写内容，不用这些字样');
});

test('介绍、说明和注释里只写做成了什么', () => {
  const files = execFileSync('git', ['ls-files', '-z', '*.md', '*.ts', '*.tsx', '*.command'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && f !== 'test/pages.test.ts');
  const found = files.filter(f => /暂定|还没定|未完善|待完善|待办(?!理)|TODO|FIXME/.test(readFileSync(join(root, f), 'utf8')));
  assert.deepEqual(found, [], '这个仓库会给外面的人看，没定的事和待办记在别处');
});
