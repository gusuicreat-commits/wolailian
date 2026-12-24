import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { Cited, Finding, Grade, Level, StaffLevel, Verdict } from '../../shared/types.ts';

export const GRADE: Record<Grade, string> = { done: '做到了', partial: '做到一半', missed: '没做到' };
export const verdict = (grade: Verdict) => grade === 'skipped' ? '不算分' : GRADE[grade];
export const clock = (s: number) => (s < 60 ? '' : `${Math.floor(s / 60)} 分 `) + `${Math.floor(s % 60)} 秒`;
/** 录像里的某一刻，写成 1:05，和播放器上的一样。 */
export const moment = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const day = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const SOURCE: Record<Level['source'], string> = { video: '录像', audio: '录音', photo: '照片', text: '文字' };
/** 案例哪天收录、发生在哪里、从哪里来。 */
export const origin = (l: Pick<StaffLevel, 'createdAt' | 'scene' | 'source'>) => [
  `${new Date(l.createdAt).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })}收录`, l.scene === 'hall' ? '营业厅' : '上门', `来自${SOURCE[l.source]}`];
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 有内容没保存时，离开这一页之前要问的话。点链接、前进后退、关页面都走这里。 */
const unsaved = new Map<object, string>();
export function mayLeave() {
  const [question] = unsaved.values();
  return !question || confirm(question);
}
export function useUnsaved(question: string) {
  useEffect(() => {
    if (!question) return;
    const key = {};
    unsaved.set(key, question);
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => { unsaved.delete(key); removeEventListener('beforeunload', warn); };
  }, [question]);
}
function go(path: string) {
  // 还是这个地址就只重画，不多占一步后退
  if (path === location.pathname + location.search) history.replaceState(null, '', path); else history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
  scrollTo(0, 0);
}
/** 程序自己跳转，不问；使用者点的链接用 Link。等结果时人已经去了别的页面，就不再把他拉走。 */
export function useGo() {
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  return useCallback((path: string) => { if (here.current) go(path); }, []);
}
export function Link({ to, children, className, current = false }: { to: string; children: ReactNode; className?: string; current?: boolean }) {
  const click = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    // 点的就是眼前这一页，写的内容不会丢，不用问
    if (to === location.pathname + location.search || mayLeave()) go(to);
  };
  return <a href={to} onClick={click} className={className} aria-current={current ? 'page' : undefined}>{children}</a>;
}
/** 重练某一条的地址。 */
export const retryPath = (levelId: string, attemptId: string, checkId: string) => `/level/${levelId}?${new URLSearchParams({ retry: attemptId, check: checkId })}`;
/** 从头练一关的地址，focus 是专门练哪一条。 */
export const levelPath = (levelId: string, focus: string | null = null) => `/level/${levelId}${focus ? `?focus=${encodeURIComponent(focus)}` : ''}`;
/** 考试的地址，guest 是换个顾客考。 */
export const examPath = (levelId: string, guest = false) => `/level/${levelId}?mode=exam${guest ? '&guest=1' : ''}`;
/** 两边同时开着时，标签页上也分得清。 */
export function useTitle(title: string, site = location.pathname.startsWith('/manager') ? '沃来练店长' : '沃来练') {
  useEffect(() => { document.title = `${title} · ${site}`; }, [title, site]);
}
export const deviceError = (e: unknown) => e instanceof DOMException && e.name === 'NotAllowedError' ? '浏览器没有允许使用摄像头或麦克风，请点网址左边的图标，允许后再试'
  : e instanceof DOMException && e.name === 'NotFoundError' ? '没有找到摄像头或麦克风，请接好后再试' : message(e);
/** 读数据；busy 返回 true 时每 2 秒再读一次。 */
export function useLoad<T>(load: () => Promise<T>, key: string, busy?: (v: T) => boolean) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    let timer = 0;
    let again = false;
    const run = () => load().then(v => {
      if (!live) return;
      setData(v); setError('');
      again = busy?.(v) ?? false;
      if (again) timer = window.setTimeout(run, 2000);
    }, e => {
      if (!live) return;
      setError(message(e));
      // 等结果时偶尔断一次网，过会儿接着问
      if (again) timer = window.setTimeout(run, 5000);
    });
    void run();
    return () => { live = false; clearTimeout(timer); };
    // load 和 busy 每次渲染都是新函数，只按 key 重新读
  }, [key, round]);
  return { data, error, reload: useCallback(() => setRound(n => n + 1), []) };
}
/** 按钮点下去到有结果之间不能再点，出错就地说明。 */
export function Action({ run, children, className, busyText = '请稍等', disabled = false }: { run: () => Promise<unknown>; children: ReactNode; className?: string; busyText?: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const click = async () => {
    setBusy(true); setError('');
    try { await run(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };
  return <span className="action"><button type="button" className={className} disabled={busy || disabled} onClick={() => void click()}>{busy ? busyText : children}</button>{error && <em role="alert">{error}</em>}</span>;
}
/** 一张要提交的表单。提交途中整张锁住，交上去的一定是眼前这一份，等结果时也不会白写。dirty 是写了还没交，这时离开会先问。plain 是不推荐点这个按钮。 */
export function Fields({ dirty, run, button, busyText, beside, plain = false, children }: { dirty: boolean; run: () => Promise<unknown>; button: string; busyText?: string; beside?: ReactNode; plain?: boolean; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  useUnsaved(dirty ? '写的内容还没交，现在离开就没了。确定离开吗？' : '');
  const submit = async () => { setBusy(true); try { await run(); } finally { setBusy(false); } };
  return <fieldset className="fields" disabled={busy}>{children}<div className="row"><Action className={plain ? '' : 'main'} run={submit} busyText={busyText}>{button}</Action>{beside}</div></fieldset>;
}
/** 凭什么这么判。店规和套餐资料写的是判的时候的原文，以后改了也不变。 */
export const Basis = ({ rule, basis, wrong = null }: { rule: Cited | null; basis: string; wrong?: Finding['wrong'] }) =>
  <p className="basis">{wrong ? `依据：套餐资料“${wrong.label}”，${wrong.text}` : rule ? `依据：店规第 ${rule.no} 条，“${rule.text}”` : basis ? `依据：${basis}` : '没有对应的店规'}</p>;
/** 一格是一样东西，on 是标红的那几格。 */
export const Cells = ({ total, on }: { total: number; on: number }) => <span className="cells">{Array.from({ length: total }, (_, i) => <i key={i} className={i < on ? 'on' : ''} />)}</span>;
export function Wait({ error, text = '正在加载', to, back = '返回' }: { error?: string; text?: string; to?: string; back?: string }) {
  return <div className="wait"><p role={error ? 'alert' : 'status'}>{error || text}</p>{error && to && <Link to={to} className="button">{back}</Link>}</div>;
}
