export class ApiError extends Error {}

async function read<T>(r: Response): Promise<T> {
  const body: unknown = await r.json().catch(() => null);
  if (!r.ok || body === null) {
    const msg = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : '系统没有正常回应，请稍后再试';
    throw new ApiError(msg);
  }
  return body as T;
}
/** 店长页面发出的请求都表明是店长，不用每处自己写。 */
export const url = (path: string) =>
  `/api${path}${location.pathname.startsWith('/manager') && !path.includes('as=') ? `${path.includes('?') ? '&' : '?'}as=manager` : ''}`;
const call = <T>(path: string, init?: RequestInit) => fetch(url(path), init)
  .catch(() => { throw new ApiError('没连上，请看看网络通不通、沃来练是不是还开着，再试一次'); }).then(read<T>);
export const get = <T>(path: string) => call<T>(path);
export const send = <T>(method: 'POST' | 'PUT', path: string, body?: unknown) =>
  call<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
/** 整个文件，src 是已经拼好的地址，和 video 用的一样。 */
export const bytes = async (src: string, signal: AbortSignal) => {
  const r = await fetch(src, { signal });
  if (!r.ok) throw new ApiError('文件没打开，请刷新页面再试');
  return r.arrayBuffer();
};
export const upload = <T>(path: string, form: FormData) => call<T>(path, { method: 'POST', body: form });
