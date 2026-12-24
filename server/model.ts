import { z } from 'zod';
import { ApiError } from './errors.ts';

export type Content =
  | { type: 'input_text'; text: string }
  | { type: 'input_audio'; audio_url: string }
  | { type: 'input_image'; image_url: string }
  | { type: 'input_file'; filename: string; file_data: string };

export const text = (value: string): Content => ({ type: 'input_text', text: value });
export const audio = (mp3: Buffer): Content => ({
  type: 'input_audio', audio_url: 'data:audio/mpeg;base64,' + mp3.toString('base64'),
});
export const image = (url: string): Content => ({ type: 'input_image', image_url: url });

export const jpeg = (photo: Buffer): Content => image('data:image/jpeg;base64,' + photo.toString('base64'));

export const document = (name: string, pdf: Buffer): Content => ({
  type: 'input_file', filename: name.replace(/\.docx?$/i, '.pdf'), file_data: 'data:application/pdf;base64,' + pdf.toString('base64'),
});

export function frames(jpegs: { at: number; frame: Buffer }[]): Content[] {
  return jpegs.flatMap(({ at, frame }) => [text(`t=${at}s`), jpeg(frame)]);
}

function modelBase() {
  return (process.env.MODEL_BASE_URL || 'http://127.0.0.1:3425/v1').replace(/\/+$/, '');
}

async function request(url: string, payload: unknown, failure: string) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.name : '网络错误';
    throw new ApiError(502, failure, `无法连接模型服务 (${reason})`);
  }
  if (!response.ok) {
    throw new ApiError(502, failure, `模型服务 HTTP ${response.status}`);
  }
  return response;
}

const envelope = z.object({
  status: z.string().optional(),
  output_text: z.string().optional(),
  output: z.array(z.object({
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  })).optional(),
});

type Analysis = 'draft' | 'recording' | 'textOnlyFindings' | 'assessment' | 'knowledge' | 'experience' | 'mood' | 'dictation' | 'guests';

function validationProblem(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.slice(0, 5).map(issue => {
      const message = issue.code === 'unrecognized_keys' ? '请去掉未要求的字段' : issue.message;
      return `${issue.path.join('.') || '输出'} ${message}`;
    }).join('；');
  }
  if (error instanceof SyntaxError) return '请返回完整有效的 JSON';
  if (error instanceof ApiError && error.status === 502 && typeof error.cause === 'string') return error.cause;
  throw error;
}

export async function analyze<T extends z.ZodType, R>(
  name: Analysis, schema: T, instructions: string, content: Content[], validate: (value: z.output<T>, last: boolean) => R,
): Promise<R> {
  const failure = name === 'mood' ? '暂时看不出顾客的心情，请继续对话。'
    : name === 'dictation' ? '没能把你说的变成文字，请再试一次，或者直接打字。'
    : name === 'guests' ? '这会儿没请到别的顾客，请稍后再试。'
    : '这次分析没有完成，请稍后再试。';
  const payload = {
    model: process.env.MODEL_NAME || 'codex/gpt-6.3-astra',
    instructions, input: [{ role: 'user', content }],
    text: { format: { type: 'json_schema', name, strict: true, schema: z.toJSONSchema(schema) } },
    ...((name === 'mood' || name === 'dictation') && { reasoning: { effort: 'low' } }),
  };
  for (let round = 0; ; round++) {
    // 网络、HTTP 和读取中断都直接失败。仅对已收到的内容进行纠错，不重复抽帧或写库。
    const response = await request(modelBase() + '/responses', payload, failure);
    const body = await response.text().catch(() => {
      throw new ApiError(502, failure, `${name} 读取模型响应中断`);
    });
    try {
      const result = envelope.parse(JSON.parse(body));
      if (result.status && result.status !== 'completed') {
        throw new ApiError(502, failure, '上次分析未完成，请给出完整结果');
      }
      const output = result.output_text ?? result.output?.flatMap(item => item.content ?? [])
        .filter(part => part.type === 'output_text').map(part => part.text).join('');
      return validate(schema.parse(JSON.parse(output ?? '')), round === 1);
    } catch (error) {
      const problem = validationProblem(error);
      if (name === 'mood' || round === 1) {
        throw new ApiError(502, failure, `${name} 输出校验失败 ${problem}`);
      }
      payload.instructions = `${instructions}\n上次返回不合格：${problem}。请根据原材料修正并重新给出完整结果。`;
    }
  }
}

export async function speech(input: string) {
  const failure = '暂时听不了示范，请先看文字，稍后再试。';
  const response = await request(modelBase() + '/audio/speech', {
    model: process.env.SPEECH_MODEL || 'workbuddy/workbuddy-tts', input, response_format: 'wav',
  }, failure);
  const wav = Buffer.from(await response.arrayBuffer());
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new ApiError(502, failure, '语音服务没有返回有效的 WAV 音频');
  }
  return wav;
}
