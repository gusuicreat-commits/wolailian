import assert from 'node:assert/strict';
import test from 'node:test';
import { longestQuiet, measureSound, pauses, toneAt, usualTone } from '../shared/signal.ts';
import type { Line } from '../shared/types.ts';

const line = (who: Line['who'], start: number, end: number): Line => ({ who, start, end, text: '' });
test('最长的沉默：叠着说话不算停', () => {
  assert.deepEqual(longestQuiet([line('customer', 0, 5), line('staff', 1, 2), line('customer', 6, 7), line('staff', 13, 14)]), { start: 7, end: 13 });
  assert.equal(longestQuiet([line('staff', 0, 3)]), null);
  assert.deepEqual(pauses([line('staff', 4, 5), line('customer', 0, 2), line('staff', 1, 3)]), [{ start: 3, end: 4 }]);
});
test('声音变高变大，量得出来；没声音时不出结果', () => {
  const rate = 8000, tone = (hz: number, loud: number, s: number) => Array.from({ length: rate * s }, (_, i) => loud * (Math.sin((2 * Math.PI * hz * i) / rate) + 0.5 * Math.sin((4 * Math.PI * hz * i) / rate)));
  const sound = measureSound(Float32Array.from([...tone(150, 0.1, 4), ...tone(200, 0.2, 2), ...tone(150, 0, 2)]), rate);
  const usual = usualTone(sound, [line('staff', 0, 6)], 'staff')!;
  assert.ok(Math.abs(usual.pitch - 150) < 5, String(usual.pitch));
  const says = [line('staff', 0, 6)], now = toneAt(sound, 5.5, says, { staff: usual })!;
  assert.ok(Math.abs(now.pitch - 1 / 3) < 0.05, String(now.pitch));
  assert.ok(Math.abs(now.level - 6) < 1, String(now.level));
  assert.equal(toneAt(sound, 7.5, says, { staff: usual }), null);
  // 刚接过话、两个人一起说，都不判断
  const both = [line('customer', 0, 4), line('staff', 4, 6)], base = { staff: usual, customer: usual };
  assert.equal(toneAt(sound, 4.1, both, base), null);
  assert.equal(toneAt(sound, 4.6, both, base)!.who, 'staff');
  assert.equal(toneAt(sound, 4.6, [line('customer', 0, 5), line('staff', 4, 6)], base), null);
});
test('最高、最低的嗓音也量得准，不会高低颠倒', () => {
  const rate = 8000;
  for (const hz of [70, 110, 220, 330, 400]) {
    const { pitch } = measureSound(Float32Array.from({ length: rate }, (_, i) => 0.1 * Math.sin((2 * Math.PI * hz * i) / rate)), rate);
    assert.ok(Math.abs(pitch[5]! - hz) < hz * 0.04, `${hz} 量成了 ${pitch[5]}`);
  }
});
test('两个人叠着说的，不算进本人平时的语气', () => {
  const sound = { level: Array(120).fill(-20) as number[], pitch: Array.from({ length: 120 }, (_, i) => i < 40 ? 240 : 150) };
  assert.equal(usualTone(sound, [line('staff', 0, 6), line('customer', 0, 4)], 'staff')!.pitch, 150);
});
test('文字稿漏了话，有声音的那段不算沉默', () => {
  const level = Array.from({ length: 200 }, (_, i) => i < 40 || i >= 160 || (i >= 60 && i < 100) ? -20 : -60), lines = [line('staff', 0, 2), line('customer', 8, 10)];
  assert.deepEqual(longestQuiet(lines), { start: 2, end: 8 });
  assert.deepEqual(longestQuiet(lines, { level, pitch: [] }), { start: 5, end: 8 });
  // 录得很小声时，底噪不能当成说话
  assert.deepEqual(longestQuiet(lines, { level: level.map(v => v === -20 ? -38 : -48), pitch: [] }), { start: 5, end: 8 });
});
