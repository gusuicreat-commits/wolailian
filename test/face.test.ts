import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { calmMoves, facingAt, facings, lookingDuring, lookingShare, moveOf, readFace, unmeasured, usualPose, type FacePoint, type Pose } from '../shared/face.ts';
import { unblinked } from '../shared/signal.ts';
import { film, pose } from './fixtures.ts';

test('低头按比平时低了多少算，摄像头架高架低都一样', () => {
  for (const camera of [-5, 0, 12]) {
    const read = readFace(film([6, { down: camera }], [4, { down: camera + 22 }], [2, { down: camera }]), 12)!;
    assert.deepEqual(read.downs, [{ start: 6, end: 10 }]);
    assert.equal(read.looking, 8 / 12);
  }
  // 点一下头、低头不到 1 秒不算
  assert.deepEqual(readFace(film([5, {}], [0.75, { down: 30 }], [5, {}]), 10.75)!.downs, []);
  // 从头低到尾，也不会把低头当成平时的样子
  assert.deepEqual(readFace(film([10, { down: 35 }]), 10)!.downs, [{ start: 0, end: 10 }]);
});

test('低头的时间比抬头还长，也照样算低头；转头看别处时仰着，正对着时不算低头', () => {
  const long = readFace(film([4, {}], [8, { down: 22 }]), 12)!;
  assert.deepEqual(long.downs, [{ start: 4, end: 12 }]);
  assert.equal(long.looking, 4 / 12);
  // 低头的时间占多少都一样，不会低着低着就算成抬头
  for (const seconds of [18, 19, 60, 280]) {
    const most = readFace(film([6, {}], [seconds, { down: 22 }]), 6 + seconds)!;
    assert.deepEqual(most.downs, [{ start: 6, end: 6 + seconds }]);
  }
  // 正好低 15 度也算低头
  assert.deepEqual(readFace(film([6, {}], [4, { down: 15 }]), 10)!.downs, [{ start: 6, end: 10 }]);
  // 后面没量到的，要说出来，不能当成一直抬着头
  assert.deepEqual(unmeasured(film([40, {}]), 60), [{ start: 39.75, end: 60 }]);
  assert.deepEqual(unmeasured(film([40, {}]), 40), []);
  // 整段都低着一点：眼睛平看的，是镜头架得高；眼睛朝下的，是一直低着头
  assert.equal(readFace(film([20, { down: 22 }]), 20)!.looking, 1);
  assert.deepEqual(readFace(film([20, { down: 14, eyes: 0.6 }]), 20)!.downs, [{ start: 0, end: 20 }]);
  // 角度散得聚不成堆，也得有个平时的样子
  assert.ok(Number.isFinite(usualPose(film(...[0, 12, 24, 36, 48, 60, 72, 84].map(down => [1, { down }] as [number, Partial<Pose>])).filter((_, i) => i % 4 === 0)).down));
  // 2026-12-23 一次真人练习的样子：先仰着头看旁边，后来正对屏幕，摄像头架得高
  const turned = readFace(film([6, { down: -6, side: -31 }], [7, { down: 10, side: -7 }]), 13)!;
  assert.deepEqual(turned.downs, []);
  assert.equal(turned.usual.down, 10);
});

test('头低得找不到脸，在重新看见之前都算低头；抬着头走出画面不算', () => {
  assert.deepEqual(readFace(film([5, {}], [1, { down: 25 }], [4, null], [2, {}]), 12)!.downs, [{ start: 5, end: 10 }]);
  // 长录像每秒只看 2 次，抬头的时间一样长，认得一样准
  const sparse = film([3, {}], [237, { down: 30 }]).filter((_, i) => i % 2 === 0);
  assert.deepEqual(readFace(sparse, 240)!.downs, [{ start: 3, end: 240 }]);
  const left = readFace(film([5, {}], [4, null], [3, {}]), 12)!;
  assert.deepEqual(left.downs, []);
  assert.equal(left.looking, 8 / 12);
});

test('看别处不算看着顾客，也不算低头；笑单独记', () => {
  const read = readFace(film([6, {}], [2, { side: 47 }], [2, { smile: 0.6 }]), 10)!;
  assert.equal(read.looking, 0.8);
  assert.deepEqual(read.downs, []);
  assert.deepEqual(read.smiles, [{ start: 8, end: 10 }]);
  // 转得太偏找不到脸，也还是看别处
  assert.equal(readFace(film([6, {}], [1, { side: 40 }], [2, null], [1, {}]), 10)!.looking, 0.7);
});

test('几乎没看清脸就当没量到，不冤枉人', () => {
  assert.equal(readFace([], 10), null);
  assert.equal(readFace(film([1, { down: 40 }], [9, null]), 10), null);
  // 一分钟的录像只量到开头 5 秒
  assert.equal(readFace(film([5, {}]), 60), null);
});

test('重练时只看对应的那一段', () => {
  const points = film([4, {}], [4, { down: 30 }], [4, {}]);
  assert.equal(lookingShare(points, usualPose(points), 4, 7.9), 0);
  // 这一段没量到，不能说成一眼没看
  assert.equal(lookingShare(points, usualPose(points), 20, 30), null);
  const early = film([40, {}]);
  assert.ok(readFace(early, 60));
  assert.equal(lookingShare(early, usualPose(early), 38, 55), null);
});

test('表情和本人放松时比：天生皱着眉的不算，低着头时不判', () => {
  const born = film([10, { frown: 0.3 }]), usual = usualPose(born);
  assert.equal(moveOf(born[0]!.pose!, usual, calmMoves(born, usual)), null);
  assert.deepEqual(readFace(born, 10)!.frowns, []);
  const turned = film([4, {}], [6, { frown: 0.2 }], [4, { down: 25, frown: 0.6 }]), base = usualPose(turned), calm = calmMoves(turned, base);
  assert.deepEqual([0, 20, 50].map(i => moveOf(turned[i]!.pose!, base, calm)), [null, 'frown', null]);
  // 边点头边笑、低着头笑都算笑，转开脸的不算；低着头时眉头量不准，不算皱眉
  const nod = readFace(film([6, {}], [2, { down: 13, smile: 0.9, frown: 0.6 }], [2, {}], [2, { down: 16, smile: 0.9, frown: 0.6 }], [1, {}], [2, { side: 40, smile: 0.9 }], [1, {}]), 16)!;
  assert.deepEqual([nod.smiles, nod.frowns], [[{ start: 6, end: 8 }, { start: 10, end: 12 }], []]);
  // 看着别处时量的不能拿来当他放松的样子
  assert.deepEqual(readFace(film([5, { side: 40 }], [35, { frown: 0.2 }]), 40)!.frowns, []);
  // 多出来一样多，判得也一样，不受小数零头影响
  for (const born of [0, 0.01, 0.02, 0.05, 0.07]) {
    assert.deepEqual(readFace(film([6, { frown: born }], [5, { frown: Math.round((born + 0.1) * 100) / 100 }]), 11)!.frowns, [{ start: 6, end: 11 }], String(born));
  }
});

test('皱眉、撇嘴持续 2 秒才记，断一下算同一次；低着头、看别处的不算', () => {
  const read = readFace(film([6, {}], [1.75, { frown: 0.3 }], [4, {}], [2, { frown: 0.3 }], [0.25, {}], [1, { frown: 0.3 }], [3, {}], [2, { droop: 0.3 }], [2, {}],
    [3, { down: 30, frown: 0.5 }], [2, {}], [3, { side: 40, frown: 0.5 }], [2, {}]), 32)!;
  assert.deepEqual(read.frowns, [{ start: 11.75, end: 15 }]);
  assert.deepEqual(read.droops, [{ start: 18, end: 20 }]);
  assert.deepEqual(read.faced, [{ start: 0, end: 22 }, { start: 25, end: 27 }, { start: 30, end: 32 }]);
});

// 2026-12-23 用两条真人录像量的，每秒 4 次：低头度数、左右转、眼睛朝下、皱眉、撇嘴、笑。near 和 far 是同一条录像的两种裁法。时间都是对着画面一段一段核过的。
const measured: Record<string, ([number, number, number, number, number, number] | null)[]> = JSON.parse(readFileSync(join(import.meta.dirname, 'measured.json'), 'utf8'));
const seen = (name: string, from = 0, to = Infinity): FacePoint[] => measured[name]!.map((row, i) => ({ at: i / 4, row })).filter(p => p.at >= from && p.at < to).map(({ at, row }) => {
  if (!row) return { at: at - from, pose: null };
  const [down, side, eyes, frown, droop, smile] = row;
  return { at: at - from, pose: pose({ down, side, eyes, frown, droop, smile }) };
});
const readSeen = (points: FacePoint[]) => readFace(unblinked(points), points.length / 4)!;

test('真人录像：头只低一点、眼睛朝下，也算低头；真抬头的那几次一次不漏，换个裁法结果一样', () => {
  for (const name of ['near', 'far']) {
    const points = unblinked(seen(name)), read = readFace(points, points.length / 4)!, states = facings(points, read.usual);
    const at = (from: number, to: number) => new Set(states.filter((_, i) => points[i]!.at >= from && points[i]!.at <= to));
    for (const [from, to] of [[2, 14.5], [19, 31.5], [33.5, 36.5], [39.5, 44], [47.5, 48.5], [50.5, 55.5], [57.5, 64]] as const) assert.deepEqual(at(from, to), new Set(['down']), `${name} ${from}`);
    for (const [from, to] of [[32, 33], [37, 38.5], [49.5, 50], [56, 57]] as const) assert.deepEqual(at(from, to), new Set(['look']), `${name} ${from}`);
    assert.equal(Math.round(read.looking * 100), 9, name);
    // 低着头时眉头不作数，道别时低头笑了，算笑
    assert.deepEqual([read.frowns, read.droops, read.smiles[0]!.start], [[], [], 58.25], name);
  }
  // 整段都没抬过头的，不管从哪截到哪，也不会把低头当成平时的样子
  for (const [from, to] of [[4, 14], [17, 31]] as const) assert.equal(readSeen(seen('near', from, to)).looking, 0, String(from));
  // 另一个人一边写一边说，抬头低头来回换
  const writing = readSeen(seen('writing', 20, 46));
  assert.deepEqual(writing.downs.map(s => [Math.round(s.start + 20), Math.round(s.end + 20)]), [[25, 30], [33, 38], [42, 44], [45, 46]]);
});

test('每句话里看着顾客占几成按时间算，相邻的话不串；没看见脸的不能说成没看顾客', () => {
  const points = film([5, {}], [1, {}], [1, { down: 30 }], [3, null], [1, {}], [3, null], [2, {}]), states = facings(points, usualPose(points)), during = (from: number, to: number) => lookingDuring(points, states, from, to);
  assert.deepEqual([during(5, 7), during(5, 6), during(6, 7), during(5.1, 6.4)?.toFixed(2)], [0.5, 1, 0, '0.69']);
  // 低头低到看不见脸，还是低头；抬着头走出画面，那几秒不知道
  assert.deepEqual([during(7, 10), during(11, 14), during(10, 14)], [0, null, null]);
});

test('眨眼不算低头；录像播到哪，就说那一刻量到的，没量到的不说', () => {
  const blink = film([3, {}], [0.25, { eyes: 0.8 }], [3, {}], [2, { eyes: 0.6 }], [2, {}]), points = unblinked(blink);
  const read = readFace(points, points.length / 4)!, states = facings(points, read.usual);
  assert.deepEqual(read.downs, [{ start: 6.25, end: 8.25 }]);
  assert.deepEqual([3.1, 7, 9, 10.2, 11.5].map(now => facingAt(points, states, now)), ['look', 'down', 'look', 'look', null]);
  assert.equal(facingAt([], [], 3), null);
});
