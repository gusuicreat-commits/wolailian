import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ApiError } from './errors.ts';
import { isDocument, isPhoto } from '../shared/files.ts';
import type { Attempt, Material } from '../shared/types.ts';
import { speech } from './model.ts';
import type { Interval } from './intervals.ts';

const run = promisify(execFile);
const maxSeconds = 300;
const maxFrames = 300;
const limits = { maxBuffer: 16 * 1024 * 1024 };
const localInput = ['-protocol_whitelist', 'file,pipe'];
const ffmpeg = ['-hide_banner', '-nostdin', '-nostats', ...localInput];
const types: Record<string, string> = {
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', mp3: 'audio/mpeg',
};
const maxPhotos = 6;
const maxPages = 30;
const maxDocumentSize = 40 * 1024 * 1024;

interface Probe { streams: { codec_type: string; codec_name?: string; duration?: string; disposition: { attached_pic: number } }[]; format: { duration?: string; format_name: string } }

async function probe(file: string) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', ...localInput, '-show_entries', 'format=duration,format_name:stream=duration,codec_type,codec_name:stream_disposition=attached_pic', '-of', 'json', file,
  ]);
  const { streams, format } = JSON.parse(stdout) as Probe;
  // 音乐和录音文件里可能带一张封面图，那不算画面
  const pictures = streams.filter(s => s.codec_type === 'video' && !s.disposition.attached_pic);
  const sounds = streams.filter(s => s.codec_type === 'audio');
  // 苹果手机录空间音频时会多带一条 ffmpeg 解不开的音轨，声音和普通那条一样
  const voices = sounds.flatMap((s, i) => s.codec_name && s.codec_name !== 'apple_apac' ? [i] : []);
  return { pictures, sounds: sounds.length, voices, format };
}

/** 两个人各戴一个麦克风时，一人一条音轨。合成一条，两个人才都听得见；晚开始的那条，前面补上安静。 */
const together = (voices: number[]) => voices.length < 2 ? ['-map', `0:a:${voices[0]}`] : ['-filter_complex',
  voices.map(i => `[0:a:${i}]aresample=async=1:first_pts=0[a${i}];`).join('') + voices.map(i => `[a${i}]`).join('') + `amix=inputs=${voices.length}:normalize=0[all]`, '-map', '[all]'];

function extensionOf(formatName: string, type: string) {
  if (formatName.includes('webm')) return type === types.mkv ? 'mkv' : 'webm';
  if (formatName.includes('mp4')) return type === types.mov ? 'mov' : 'mp4';
  return formatName.split(',')[0]!;
}

function checkLength(duration: number, what: '录像' | '录音') {
  if (!Number.isFinite(duration) || duration <= 0) throw new ApiError(400, `看不出${what}有多长，请换一段能正常播放的${what}。`);
  if (duration > maxSeconds) throw new ApiError(413, `${what}超过了 5 分钟，请把${what}缩短到 5 分钟以内。`);
}

/** 量好时长，改成带后缀的名字留着回放。 */
async function keepVideo(path: string, type: string, remux = true): Promise<number> {
  const { pictures, format } = await probe(path);
  // 流式 WebM 可能没有时长和索引。转封装到可寻址文件，重新探测并保存这份回放。
  if (remux && !Number(format.duration) && format.format_name.includes('webm')) {
    const output = path + '.remux.webm';
    await run('ffmpeg', [...ffmpeg, '-v', 'error', '-i', path, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', output]);
    await rename(output, path);
    return keepVideo(path, type, false);
  }
  const duration = Math.max(Number(format.duration) || 0, ...pictures.map(s => Number(s.duration) || 0));
  checkLength(duration, '录像');
  await rename(path, `${path}.${extensionOf(format.format_name, type)}`);
  return duration;
}

/** 浏览器回放时只放一条音轨，所以录像里的几条也合成一条，画面不动。 */
async function joinVoices(path: string, type: string, voices: number[], formatName: string) {
  const extension = extensionOf(formatName, type), output = path + '.joined';
  await run('ffmpeg', [...ffmpeg, '-v', 'error', '-i', path, '-map', '0:V:0', '-c:v', 'copy', ...together(voices), '-c:a', extension === 'webm' ? 'libopus' : 'aac',
    '-f', ['mp4', 'webm'].includes(extension) ? extension : formatName.split(',')[0]!, output]);
  await rename(output, path);
}

/** 手机和录音笔的格式五花八门，有的浏览器放不了，有的不写时长，一律转成 mp3 再量。 */
async function keepAudio(dir: string, path: string, voices: number[]): Promise<number> {
  const output = join(dir, 'audio.mp3');
  await run('ffmpeg', [...ffmpeg, '-v', 'error', '-i', path, ...together(voices), '-t', String(maxSeconds + 1), '-ac', '1', '-c:a', 'libmp3lame', output]);
  await rm(path);
  const duration = Number((await probe(output)).format.duration);
  checkLength(duration, '录音');
  return duration;
}

const missingFile = {
  video: '没有收到录像，请重新上传。',
  staffAudio: '没有录到员工的声音，请检查麦克风后重新开始。',
  customerAudio: '没有录到顾客的声音，请重新开始对话。',
};

const attached = (form: FormData, field: string) => form.getAll(field).filter((x): x is File => x instanceof File && x.size > 0);
function upload(form: FormData, field: keyof typeof missingFile): File {
  const [file] = attached(form, field);
  if (!file) throw new ApiError(400, missingFile[field]);
  return file;
}

/** 有一样没存好，就整份不留。 */
async function keep<T>(dir: string, broken: string, save: () => Promise<T>): Promise<T> {
  await mkdir(dir);
  try {
    return await save();
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, broken, String(error));
  }
}

/** 员工和 AI 顾客的一次对话：录像，加上两个人各自的声音。 */
export async function saveAttempt(dir: string, form: FormData) {
  const video = upload(form, 'video'), staff = upload(form, 'staffAudio'), customer = upload(form, 'customerAudio');
  return keep(dir, '这段录像打不开，请确认能正常播放后重新上传。', async () => {
    const path = join(dir, 'video');
    await writeFile(path, video.stream());
    if (!(await probe(path)).pictures.length) throw new ApiError(400, '这段录像没有画面，请换一段有画面的录像。');
    const duration = await keepVideo(path, video.type);
    await writeFile(join(dir, 'staffAudio'), staff.stream());
    await writeFile(join(dir, 'customerAudio'), customer.stream());
    return { duration, file: await clipFile(dir) };
  });
}

const photoFile = (dir: string, index: number) => join(dir, `photo-${index}.jpg`);

/** 手机拍的照片格式、方向、大小都不一样，统一转正。 */
async function straighten(dir: string, photo: File, to: string) {
  const path = join(dir, 'photo'), whole = join(dir, 'whole.jpg');
  await writeFile(path, photo.stream());
  // 苹果的照片是一块块拼的，要先拼好才能缩小
  await run('ffmpeg', [...ffmpeg, '-v', 'error', '-i', path, '-frames:v', '1', '-q:v', '2', whole]);
  // 只限宽，长截图上的字才看得清
  await run('ffmpeg', [...ffmpeg, '-v', 'error', '-i', whole, '-vf', "scale='min(2048,iw)':-2", '-q:v', '3', to]);
  await rm(path);
  await rm(whole);
}

/** 店长交上来的材料：写的话、一段录像或录音、几张照片。 */
export async function saveMaterial(dir: string, form: FormData): Promise<Pick<Material, 'text' | 'clip' | 'photos'>> {
  const text = String(form.get('text') ?? '').trim(), clips = attached(form, 'clip'), photos = attached(form, 'photos');
  const empty = [...form.getAll('clip'), ...form.getAll('photos')].find(x => x instanceof File && x.name && !x.size) as File | undefined;
  if (empty) throw new ApiError(400, `“${empty.name}”是空的，请重新选一次。`);
  if (!text && !clips.length && !photos.length) throw new ApiError(400, '先写一句发生了什么，或者添加录像、录音、照片。');
  if (clips.length > 1) throw new ApiError(400, '一次只能交一段录像或录音，请去掉多的。');
  if (photos.length > maxPhotos) throw new ApiError(400, `一次最多交 ${maxPhotos} 张照片，请去掉几张。`);
  if (!clips.length && !photos.length) return { text, clip: null, photos: 0 };
  return keep(dir, '这段录像或录音打不开，请确认能正常播放后再交一次。', async () => {
    let clip: Material['clip'] = null;
    const [file] = clips;
    if (file) {
      const path = join(dir, 'video');
      await writeFile(path, file.stream());
      const { pictures, sounds, voices, format } = await probe(path);
      if (!voices.length) throw new ApiError(400, '这段录像没有声音，听不到两个人说了什么。请换一段有声音的，或者把当时的事写下来。');
      if (pictures.length) {
        if (sounds > 1) await joinVoices(path, file.type, voices, format.format_name);
        clip = { kind: 'video', duration: await keepVideo(path, file.type) };
      } else clip = { kind: 'audio', duration: await keepAudio(dir, path, voices) };
    }
    for (const [i, photo] of photos.entries()) {
      await straighten(dir, photo, photoFile(dir, i)).catch(error => { throw new ApiError(400, `第 ${i + 1} 张照片打不开，请换成截图或重新拍一张。`, String(error)); });
    }
    return { text, clip, photos: photos.length };
  });
}

export const readPhotos = (dir: string, count: number) =>
  Promise.all(Array.from({ length: count }, (_, i) => readFile(photoFile(dir, i))));

export async function extractFrames(file: string, duration: number, fpsLimit = 2) {
  const fps = Math.min(fpsLimit, maxFrames / duration);
  const dir = await mkdtemp(file + '-frames-');
  try {
    await run('ffmpeg', [
      ...ffmpeg, '-v', 'error', '-i', file, '-an', '-t', String(maxSeconds),
      '-vf', `fps=${fps}:start_time=0,scale=768:768:force_original_aspect_ratio=decrease`,
      '-frames:v', String(maxFrames), '-q:v', '4', join(dir, '%04d.jpg'),
    ]);
    const names = (await readdir(dir)).sort();
    if (!names.length) throw new Error('no frames');
    return await Promise.all(names.map(async (name, i) => ({
      at: Number((i / fps).toFixed(6)), frame: await readFile(join(dir, name)),
    })));
  } catch (error) {
    throw new ApiError(400, '没能读到录像里的画面，请检查画面后再试。', String(error));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function extractAudio(input: string, detectSilence = false) {
  try {
    const task = run('ffmpeg', [
      ...ffmpeg, '-i', input, '-vn', '-t', String(maxSeconds),
      // 安静的房间也有 -40dB 左右的底噪，正常说话在 -20dB 以上，门槛放在中间
      ...(detectSilence ? ['-af', 'silencedetect=n=-35dB:d=0.5'] : []),
      '-ac', '1', '-c:a', 'libmp3lame', '-f', 'mp3', 'pipe:1',
    ], { ...limits, encoding: 'buffer' });
    const { stdout, stderr } = await task;
    if (!stdout.length) throw new Error('no audio');
    const silence: Interval[] = [];
    let start: number | undefined;
    for (const match of stderr.toString().matchAll(/silence_(start|end):\s*([-+.\deE]+)/g)) {
      if (match[1] === 'start') start = Number(match[2]);
      else if (start !== undefined) {
        silence.push({ start: Math.max(0, start), end: Number(match[2]) });
        start = undefined;
      }
    }
    return { mp3: stdout, silence };
  } catch (error) {
    throw new ApiError(400, '没能听到里面的声音，请确认能正常播放后再交一次。', String(error));
  }
}

/** 店长对着麦克风说的一段话，变成文字后就不留了。 */
export async function dictated(form: FormData) {
  const [voice] = attached(form, 'voice');
  if (!voice) throw new ApiError(400, '没有录到声音，请检查麦克风后再说一次。');
  return borrowed(async dir => {
    const path = join(dir, 'voice');
    await writeFile(path, voice.stream());
    return (await extractAudio(path)).mp3;
  });
}

/** 用完就删的文件夹。 */
async function borrowed<T>(use: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'wolailian-'));
  try {
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 有几页，打不开是 0，要密码是 -1。 */
const countPages = `ObjC.import('Quartz'); function run([file]) { const pdf = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(file)); return pdf.isNil() ? 0 : pdf.isLocked ? -1 : pdf.pageCount; }`;
// 转 Word 的程序在后台只认自带的几种西文字体，不告诉它系统的字体在哪，中文会是空白
const fonts = '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd"><fontconfig><dir>/System/Library/Fonts</dir><dir>/Library/Fonts</dir><cachedir prefix="xdg">fontconfig</cachedir></fontconfig>';

/** Word 先转成 PDF，表格和插图 AI 才都看得见。返回 PDF 在哪、有几页。 */
async function toPdf(dir: string, file: File): Promise<{ pdf: string; pages: number }> {
  const type = extname(file.name).toLowerCase(), path = join(dir, 'document' + type), pdf = join(dir, 'document.pdf');
  const broken = type === '.pdf' ? `“${file.name}”没能打开，请确认它能正常打开后再交。` : `“${file.name}”没能打开。设了密码的请先去掉，没设的请另存为 PDF 再交。`;
  await rm(pdf, { force: true });
  await writeFile(path, file.stream());
  if (type !== '.pdf') {
    await writeFile(join(dir, 'fonts.conf'), fonts);
    // 他自己可能正开着 LibreOffice，各用各的设置才不会互相挡住
    await run('soffice', [`-env:UserInstallation=${pathToFileURL(join(dir, 'office'))}`, '--headless', '--convert-to', 'pdf', '--outdir', dir, path],
      { env: { ...process.env, FONTCONFIG_FILE: join(dir, 'fonts.conf') } }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') throw new ApiError(400, '这台电脑还没装读 Word 的程序，请另存为 PDF 再交。', String(error));
        throw new ApiError(400, broken, String(error));
      });
  }
  const pages = Number((await run('osascript', ['-l', 'JavaScript', '-e', countPages, pdf])).stdout);
  if (pages < 0) throw new ApiError(400, `“${file.name}”要密码才能打开，请去掉密码再交。`);
  if (!pages) throw new ApiError(400, broken);
  return { pdf, pages };
}

export type Given = { name: string } & ({ pdf: Buffer } | { jpeg: Buffer });
/** 店长交进知识库的 Word、PDF 和照片，照他排的先后，读完就不留了。 */
export async function filesOf(form: FormData): Promise<Given[]> {
  const files = form.getAll('files').filter((x): x is File => x instanceof File && Boolean(x.name));
  // 能先看出来的先说，不等转换到一半
  const empty = files.find(f => !f.size), other = files.find(f => !isPhoto(f) && !isDocument(f)), documents = files.filter(isDocument);
  if (empty) throw new ApiError(400, `“${empty.name}”是空的，请重新选一次。`);
  if (other) throw new ApiError(400, `“${other.name}”不是 Word、PDF 或照片，请另存为 PDF 再交。`);
  if (files.length - documents.length > maxPhotos) throw new ApiError(400, `一次最多交 ${maxPhotos} 张照片，请去掉几张。`);
  if (documents.reduce((all, f) => all + f.size, 0) > maxDocumentSize) throw new ApiError(413, '这些 Word 和 PDF 加起来超过 40 兆了，请压缩一下，或者分几次交。');
  return borrowed(async dir => {
    const given: Given[] = [];
    let total = 0;
    for (const file of files) {
      const { name } = file;
      if (!isDocument(file)) {
        const jpeg = join(dir, 'photo.jpg');
        await straighten(dir, file, jpeg).catch(error => { throw new ApiError(400, `“${name}”打不开，请换成截图或重新拍一张。`, String(error)); });
        given.push({ name, jpeg: await readFile(jpeg) });
        await rm(jpeg);
        continue;
      }
      const { pdf, pages } = await toPdf(dir, file);
      if ((total += pages) > maxPages) throw new ApiError(413, `这些文件超过 ${maxPages} 页了，一次最多 ${maxPages} 页，请分几次交。`);
      given.push({ name, pdf: await readFile(pdf) });
    }
    return given;
  });
}

/** 录像存成 video 加后缀，录音存成 audio.mp3。 */
export async function clipFile(dir: string) {
  const name = (await readdir(dir).catch(() => [])).find(file => /^(video|audio)\.\w+$/.test(file));
  if (!name) throw new ApiError(404, '找不到这一段，请返回列表重新打开。');
  return join(dir, name);
}

export async function clipResponse(dir: string, range?: string) {
  const file = await clipFile(dir);
  return mediaResponse(file, types[extname(file).slice(1)] ?? 'application/octet-stream', range);
}

/** 从员工那路声音里剪出一段。 */
export async function cutVoice(dir: string, start: number, end: number): Promise<Buffer> {
  try {
    const { stdout } = await run('ffmpeg', [...ffmpeg, '-v', 'error', '-ss', String(start), '-i', join(dir, 'staffAudio'), '-t', String(end - start), '-ac', '1', '-c:a', 'libmp3lame', '-f', 'mp3', 'pipe:1'], { ...limits, encoding: 'buffer' });
    return stdout;
  } catch (error) {
    throw new ApiError(409, '这次没有留下你的声音，不能给同事听。', String(error));
  }
}
export const voiceResponse = (file: string, range?: string) => mediaResponse(file, types.mp3!, range);

export const photoResponse = (dir: string, index: number) => mediaResponse(photoFile(dir, index), 'image/jpeg');

const synthesizing = new Map<string, Promise<void>>();

async function cacheDemo(file: string, better: string) {
  try {
    await stat(file);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const wav = await speech(better);
  const tmp = file + '.tmp';
  try {
    await writeFile(tmp, wav);
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function demoResponse(dir: string, attempt: Attempt, checkId: string, range?: string) {
  if (!attempt.result) throw new ApiError(409, '这次还没有成绩，请先查看打分进度。');
  const index = attempt.result.checks.findIndex(c => c.checkId === checkId);
  const check = attempt.result.checks[index];
  if (!check?.better.trim()) throw new ApiError(404, '这一项没有示范说法，请查看打分理由。');
  // 成绩中的检查点顺序固定，不把用户提交的编号拼进路径。并发请求共用一次合成。
  const file = join(dir, attempt.id, `demo-${index}.wav`);
  let task = synthesizing.get(file);
  if (!task) {
    task = cacheDemo(file, check.better).finally(() => synthesizing.delete(file));
    synthesizing.set(file, task);
  }
  await task;
  return mediaResponse(file, 'audio/wav', range);
}

async function mediaResponse(file: string, mime: string, range?: string) {
  const { size } = await stat(file);
  const headers = new Headers({
    'Accept-Ranges': 'bytes', 'Content-Type': mime,
    'Cache-Control': 'private, no-store',
  });
  let start = 0;
  let end = size - 1;
  if (range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]));
    } else {
      start = size;
    }
    if (start > end) {
      return Response.json({ error: '无法从这里播放，请从头播放。' }, {
        status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' },
      });
    }
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  headers.set('Content-Length', String(end - start + 1));
  const stream = Readable.toWeb(createReadStream(file, { start, end }));
  return new Response(stream as ReadableStream<Uint8Array>, { status: range === undefined ? 200 : 206, headers });
}
