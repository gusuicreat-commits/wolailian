import type { ClientErrorStatusCode, ServerErrorStatusCode } from 'hono/utils/http-status';
import type { ZodError } from 'zod';

export class ApiError extends Error {
  readonly status: ClientErrorStatusCode | ServerErrorStatusCode;

  // message 可以给营业员或店长看，cause 只供服务端排查。
  constructor(status: ApiError['status'], message: string, detail?: string) {
    super(message, { cause: detail });
    this.status = status;
  }
}

export function errorMessage(error: unknown, during?: 'grading' | 'review'): string {
  const grading = during === 'grading';
  const fallback = grading ? '这次没能打出分数。录下的都还在，点下面再打一次分就行。'
    : during ? '这次没能分析完。材料都还在，点下面再试一次就行。' : undefined;
  if (error instanceof ApiError) {
    if (error.cause) console.error(error.cause);
    // 例如画面读不出来，再试一次也没用，要保留具体提示。
    return error.status < 500 && !grading ? error.message : fallback ?? error.message;
  }
  console.error(error);
  return fallback ?? '这次操作没有完成，请稍后再试。';
}

// 只用已知的表单项给出操作提示，不把校验器的路径、原始输入或英文报错发给用户。
const inputHints: Record<string, string> = {
  staff: '请先退出，重新登录填上你的名字。',
  version: '请刷新页面，看过最新内容再改。',
  title: '请填上关卡名。',
  brief: '请用一句话介绍这关的场景。',
  story: '请检查失败经过，没有可以空着。',
  customer: '请检查顾客卡，选好形象并填全顾客信息。',
  scene: '请选择营业厅或上门场景。',
  facts: '请检查业务资料，每一项都要填上名称。',
  checks: '请检查每个检查点的内容和分值，分值要填 0 到 100 的整数。',
  guards: '防线信息不完整，请重新打开草稿再试。',
  call: '沃来练更新过了，请刷新页面再开始。',
  levelId: '找不到这关，请回到关卡列表重新选择。',
  segment: '找不到要重练的片段，请回到成绩页重新选择。',
  parentId: '找不到上次的记录，请回到成绩页重新选择。',
  checkId: '请回到成绩页，选出你有异议的那一项。',
  reason: '请写明你对打分有什么异议。',
  grade: '请选择这项做到了、做到一半还是没做到。',
  note: '请写明这样判定的理由。',
  text: '请先填上要提交的内容。',
  take: '请至少选一条要存的内容。',
};

export function inputError(error: ZodError, path: string): string {
  const issue = error.issues[0]!;
  console.error('输入校验失败', issue.path.join('.'), issue.code);
  if (path.endsWith('/filmed')) return '画面没有分析完整，请刷新页面再试一次。';
  const key = String(issue.path[0] ?? '');
  if (Object.hasOwn(inputHints, key)) return inputHints[key]!;
  if (path === '/api/attempts') return '这次对话没有保存完整，请重新保存。';
  if (path === '/api/live/mood') return '暂时看不出顾客的心情，请继续对话。';
  return '提交的内容不完整，请检查后再试。';
}
