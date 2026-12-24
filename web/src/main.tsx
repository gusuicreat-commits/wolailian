import { StrictMode, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { HOME, Login, logout, role, sideOf, staffName, type Role } from './login.tsx';
import { Practice, Records } from './staff.tsx';
import { Room } from './room.tsx';
import { Result } from './result.tsx';
import { LevelEditor, ManagerHome, ProgressPage, StaffPage } from './manager.tsx';
import { MaterialPage } from './material.tsx';
import { StandardPage } from './standard.tsx';
import { TrainingPage } from './training.tsx';
import { Link, mayLeave, useGo } from './ui.tsx';
import './style.css';

const PAGES = {
  staff: { '/practice': '练习', '/records': '我的记录' },
  manager: { '/manager': '关卡', '/manager/progress': '员工和异议', '/manager/training': '培训', '/manager/standard': '打分依据' },
} as const satisfies Record<Role, Record<string, string>>;

/** 员工和店长各有各的一栏，互不出现对方的页面。除了和顾客对话，每一页都在这个框里。 */
function Shell<R extends Role>({ side, on, children }: { side: R; on: keyof (typeof PAGES)[R]; children: ReactNode }) {
  const go = useGo();
  return <div className="shell">
    <aside className={`side ${side}`}><Link to={HOME[side]} className="brand">沃来练</Link>
      <nav aria-label="全部页面">{Object.entries(PAGES[side]).map(([to, text]) => <Link key={to} to={to} current={to === on}>{text}</Link>)}</nav>
      <footer><b>{side === 'manager' ? '店长' : staffName()}</b><button type="button" className="quiet" onClick={() => { if (mayLeave()) { logout(); go('/'); } }}>退出</button></footer>
    </aside>
    <div className="body">{children}</div>
  </div>;
}

function ManagerSide({ page, id }: { page: string; id: string }) {
  if (page === 'material') return <Shell side="manager" on="/manager"><MaterialPage key={id} id={id} /></Shell>;
  if (page === 'level') return <Shell side="manager" on="/manager"><LevelEditor key={id} id={id} /></Shell>;
  if (page === 'attempt') return <Shell side="manager" on="/manager/progress"><Result key={id} id={id} as="manager" /></Shell>;
  if (page === 'progress') return <Shell side="manager" on="/manager/progress">{id ? <StaffPage key={id} staff={decodeURIComponent(id)} /> : <ProgressPage />}</Shell>;
  if (page === 'training') return <Shell side="manager" on="/manager/training"><TrainingPage /></Shell>;
  if (page === 'standard') return <Shell side="manager" on="/manager/standard"><StandardPage /></Shell>;
  return <Shell side="manager" on="/manager"><ManagerHome /></Shell>;
}

function StaffSide({ page, id, full }: { page: string; id: string; full: string }) {
  if (page === 'level' && id) return <Room key={full} levelId={id} />;
  if (page === 'attempt' && id) return <Shell side="staff" on="/records"><Result key={id} id={id} as="staff" /></Shell>;
  if (page === 'records') return <Shell side="staff" on="/records"><Records /></Shell>;
  return <Shell side="staff" on="/practice"><Practice /></Shell>;
}

function App() {
  // 每次跳转都换一个新对象：地址没变也要重画，比如登录后还在原来的地址
  const [{ full }, setPlace] = useState({ full: location.pathname + location.search });
  const shown = useRef(full);
  useEffect(() => {
    const on = (e: PopStateEvent) => {
      // 按浏览器的前进后退时，地址已经变了；不想离开就把地址放回来
      if (e.isTrusted && !mayLeave()) { history.pushState(null, '', shown.current); return; }
      shown.current = location.pathname + location.search;
      setPlace({ full: shown.current });
    };
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);
  const path = full.split('?')[0]!;
  const side = sideOf(path);
  // 员工打开店长的地址，或者反过来，都要重新登录
  if (!side || role() !== side) return <Login />;
  const [, a = '', b = '', c = ''] = path.split('/');
  return side === 'manager' ? <ManagerSide page={b} id={c} /> : <StaffSide page={a} id={b} full={full} />;
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
