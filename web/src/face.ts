import { FaceLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import loader from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import binary from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import model from './face_landmarker.task?url';
import type { Facing, Pose } from '../../shared/face.ts';

const COLOR: Record<Facing, string> = { look: '#4fdcff', down: '#ffc83d', aside: '#ffc83d' };
const LINES = [FaceLandmarker.FACE_LANDMARKS_FACE_OVAL, FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
  FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW, FaceLandmarker.FACE_LANDMARKS_LIPS,
  FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS, FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS].flat();
/** 嘴角、眉头、下巴，表情主要看这几处。 */
const MARKS = [61, 291, 107, 336, 152];
const DEGREE = 180 / Math.PI;
/** 找一次脸约 13 毫秒，隔这么多毫秒找一次，不耽误声音。 */
const EVERY = 50;
/** 眨眼不会超过这么多毫秒：眼睛朝下满了这么久，才是在往下看。 */
const BLINK = 300;

const open = (runningMode: 'VIDEO' | 'IMAGE') => FaceLandmarker.createFromOptions({ wasmLoaderPath: loader, wasmBinaryPath: binary }, {
  baseOptions: { modelAssetPath: model, delegate: 'GPU' }, runningMode, numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
});
const once = (make: () => Promise<FaceLandmarker>) => { let ready: Promise<FaceLandmarker> | null = null; return () => ready ??= make().catch((e: unknown) => { ready = null; throw e; }); };
/** 模型和程序都放在本机，不用联网。第一次打开要一两秒，所以进关时就先打开。 */
export const openDetector = once(() => open('VIDEO'));
/** 分析台用：一帧一帧单独看。 */
export const openReader = once(() => open('IMAGE'));

interface Face { points: NormalizedLandmark[]; pose: Pose }
type Found = ReturnType<FaceLandmarker['detect']>;
function faceOf(found: Found): Face | null {
  const points = found.faceLandmarks[0], turn = found.facialTransformationMatrixes[0]?.data, shapes = found.faceBlendshapes[0]?.categories;
  if (!points || !turn || !shapes) return null;
  const shape = (name: string) => shapes.find(s => s.categoryName === name)?.score ?? 0;
  const both = (name: string) => (shape(`${name}Left`) + shape(`${name}Right`)) / 2;
  return { points, pose: {
    down: Math.asin(Math.max(-1, Math.min(1, -turn[9]!))) * DEGREE, side: Math.atan2(turn[8]!, turn[10]!) * DEGREE, eyes: both('eyeLookDown'),
    frown: both('browDown'), droop: both('mouthFrown'), smile: both('mouthSmile') } };
}
export const detect = (finder: FaceLandmarker, video: HTMLVideoElement | HTMLCanvasElement) => faceOf(finder.detectForVideo(video, performance.now()));
export const readFrame = (reader: FaceLandmarker, video: HTMLVideoElement) => faceOf(reader.detect(video));

/** marks 是要点亮的几处。 */
export function draw(canvas: HTMLCanvasElement, points: NormalizedLandmark[], color: string, marks = MARKS, bright = color) {
  const g = canvas.getContext('2d')!, { width, height } = canvas;
  const at = (i: number) => [points[i]!.x * width, points[i]!.y * height] as const;
  const lines = (list: { start: number; end: number }[], alpha: number, thick: number) => {
    g.globalAlpha = alpha; g.lineWidth = (thick * width) / 960; g.beginPath();
    for (const { start, end } of list) { g.moveTo(...at(start)); g.lineTo(...at(end)); }
    g.stroke();
  };
  g.strokeStyle = g.fillStyle = color;
  lines(FaceLandmarker.FACE_LANDMARKS_TESSELATION, 0.28, 1);
  lines(LINES, 0.95, 2);
  g.globalAlpha = 1; g.lineWidth = (2 * width) / 960; g.strokeStyle = bright;
  for (const i of marks) { g.beginPath(); g.arc(...at(i), (5 * width) / 960, 0, 7); g.stroke(); }
  g.strokeStyle = color;
  // 四个角框住脸
  const xs = points.map(p => p.x * width), ys = points.map(p => p.y * height), pad = width / 60, arm = width / 40;
  const [left, right, top, bottom] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
  g.lineWidth = (3 * width) / 960; g.beginPath();
  for (const [x, y, dx, dy] of [[left, top, 1, 1], [right, top, -1, 1], [left, bottom, 1, -1], [right, bottom, -1, -1]] as const) {
    g.moveTo(x + dx * arm, y); g.lineTo(x, y); g.lineTo(x, y + dy * arm);
  }
  g.stroke();
  return { left, top };
}

/** 跟着画面一帧一帧找脸，画在盖住画面的 canvas 上。judge 收到量出来的姿势，说清这算看着顾客还是低头。返回停止的办法。 */
export function watch(video: HTMLVideoElement, canvas: HTMLCanvasElement, judge: (pose: Pose | null) => Facing) {
  let finder: FaceLandmarker | null = null, last = 0, recent: { at: number; eyes: number }[] = [];
  const look = () => {
    if (!finder || !video.videoWidth || video.readyState < 2) return;
    last = performance.now();
    const seen = detect(finder, video);
    recent = seen ? [...recent.filter(r => last - r.at < BLINK), { at: last, eyes: seen.pose.eyes }] : [];
    if (seen) seen.pose.eyes = Math.min(...recent.map(r => r.eyes));
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    const state = judge(seen?.pose ?? null);
    if (seen) draw(canvas, seen.points, COLOR[state]);
  };
  const stop = new AbortController();
  const step = () => {
    if (stop.signal.aborted) return;
    video.requestVideoFrameCallback(step);
    if (performance.now() - last >= EVERY) look();
  };
  // 停着的录像不会有新的一帧，刚打开、跳到别处时单独看一次
  for (const moved of ['loadeddata', 'seeked']) video.addEventListener(moved, look, { signal: stop.signal });
  openDetector().then(opened => { if (stop.signal.aborted) return; finder = opened; look(); step(); }, (e: unknown) => console.error('看脸的模型没打开', e));
  return () => stop.abort();
}
