// 同事说得好的话：听原声、交出去、收回来。
import { useState } from 'react';
import { send } from './api.ts';
import type { AttemptView, Shown } from '../../shared/types.ts';
import { type Role, staffName } from './login.tsx';
import { Action } from './ui.tsx';

/** 示范、原声和录像不能同时响，也不能叠着响。 */
const audio = new Audio();
export async function play(path: string, what: string) {
  document.querySelectorAll('video').forEach(x => x.pause());
  audio.src = '/api' + path;
  await audio.play().catch((e: Error) => { throw new Error(e.name === 'NotAllowedError' ? `${what}准备好了，再点一次就能听` : `${what}没准备好，请稍后再试`); });
}
export const whoAsks = (as: Role) => `as=${as}&staff=${encodeURIComponent(staffName())}`;

export function Heard({ s }: { s: Shown }) {
  return <blockquote className="saying"><p>“{s.text}”</p><footer><span>{s.staff}在“{s.title}”里这样说</span>
    <Action run={() => play(`/staff/sayings/${s.id}/voice?${whoAsks('staff')}`, '原声')} busyText="正在准备">听原声</Action></footer></blockquote>;
}

/** 说好了的一条。交出去的是哪一句，先给本人看、给他听，同意才交给店长。 */
export function Give({ v, checkId, reload }: { v: AttemptView; checkId: string; reload: () => void }) {
  const [asking, setAsking] = useState(false), given = v.sharing?.given, can = v.sharing?.can;
  const to = `/attempts/${v.attempt.id}/sayings/${encodeURIComponent(checkId)}`, act = (path: string, data = {}) => send('POST', `${path}?${whoAsks('staff')}`, data).then(reload);
  if (given?.checkId === checkId) return <div className="row given"><span>{given.status === 'kept' ? '全店都能听到你这句' : given.status === 'offered' ? '已经交给店长，等他确认' : '店长这次没用这句'}</span>{given.status !== 'declined' && <Action className="quiet" run={() => act(`${to}/withdraw`)}>收回</Action>}</div>;
  if (can?.checkId !== checkId) return null;
  return asking ? <div className="stack given"><blockquote className="saying"><p>“{can.text}”</p><footer><Action run={() => play(`${to}/voice?${whoAsks('staff')}`, '原声')} busyText="正在准备">听原声</Action></footer></blockquote>
    <p>店长确认后，全店同事能看到你的名字和这句话，听到这段原声。录像和分数不会给同事看。</p><div className="row"><Action className="main" run={() => act(to, { text: can.text })} busyText="正在交">同意，交给店长</Action><button type="button" className="quiet" onClick={() => setAsking(false)}>取消</button></div></div>
    : <div className="row given"><span>碰到这一条的同事，一半以上漏过，你说好了</span><button type="button" onClick={() => setAsking(true)}>给同事当示范</button></div>;
}
