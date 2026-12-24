import { useRef, useState, type FormEvent } from 'react';
import { Portrait } from './portrait.tsx';
import { useGo, useTitle } from './ui.tsx';

export type Role = 'staff' | 'manager';
/** 登录后先到哪一页。 */
export const HOME: Record<Role, string> = { staff: '/practice', manager: '/manager' };
/** 一个地址归哪边。登录界面哪边都不归。 */
export const sideOf = (path: string): Role | null => path === '/' ? null : /^\/manager(\/|$)/.test(path) ? 'manager' : 'staff';

/** 现在是谁在用。每个标签页各记各的：同一台电脑可以一页当员工、一页当店长。 */
export const role = () => sessionStorage.getItem('role') as Role | null;
export const staffName = () => sessionStorage.getItem('staff') ?? '';
export function logout() { sessionStorage.removeItem('role'); sessionStorage.removeItem('staff'); }

const ROLES = { staff: '员工', manager: '店长' } as const satisfies Record<Role, string>;

/** 打开沃来练先到这里。没登录就打开别的地址的，也先到这里，进去后还是原来那一页。两种身份共用一张表和一个按钮。 */
export function Login() {
  const go = useGo();
  useTitle('登录', '沃来练');
  const [as, setAs] = useState<Role>(sideOf(location.pathname) ?? 'staff');
  const [typed, setTyped] = useState('');
  const [empty, setEmpty] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const enter = (e: FormEvent) => {
    e.preventDefault();
    const name = as === 'staff' ? typed.trim() : '';
    if (as === 'staff' && !name) { setEmpty(true); field.current?.focus(); return; }
    logout();
    sessionStorage.setItem('role', as);
    if (name) sessionStorage.setItem('staff', name);
    go(sideOf(location.pathname) === as ? location.pathname + location.search : HOME[as]);
  };
  return <main className="login"><Portrait /><form onSubmit={enter}>
    <header><h1>沃来练</h1><p>每一次表情，每一句语气，<br />AI 都看得见，听得出。</p></header>
    <div className="choice" role="radiogroup" aria-label="身份">{(Object.keys(ROLES) as Role[]).map(r => <label key={r} className={r === as ? 'on' : ''}><input type="radio" name="role" checked={r === as} onChange={() => { setAs(r); setEmpty(false); }} />{ROLES[r]}</label>)}</div>
    {as === 'staff' && <div className="field"><label htmlFor="staff">姓名</label><input id="staff" ref={field} value={typed} onChange={e => { setTyped(e.target.value); setEmpty(false); }} maxLength={20} autoComplete="name" aria-invalid={empty} />
      {empty && <p className="alert" role="alert">请填写姓名</p>}</div>}
    <button className="main">登录</button>
  </form></main>;
}
