import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { facingAt, facings, smiling, type Facing, type Pose } from '../../shared/face.ts';
import type { AttemptView } from '../../shared/types.ts';
import { watch } from './face.ts';

export const FACING: Record<Facing, string> = { look: '看着顾客', down: '低头', aside: '看别处' };
export const percent = (share: number) => `${Math.round(share * 100)}%`;

/** 摄像头画面或录像，脸上叠着正在量的线。judge 每看清一帧就说一次这算看着顾客还是低头。 */
export function FaceVideo({ video, judge, label, className = '', ...rest }: {
  video: RefObject<HTMLVideoElement | null>; judge: (pose: Pose | null) => Facing; label: string; className?: string;
} & Omit<React.VideoHTMLAttributes<HTMLVideoElement>, 'className'>) {
  const lines = useRef<HTMLCanvasElement>(null);
  const latest = useRef(judge);
  latest.current = judge;
  useEffect(() => watch(video.current!, lines.current!, pose => latest.current(pose)), [video]);
  return <div className={`film ${className}`}><video ref={video} {...rest} /><canvas ref={lines} aria-hidden="true" />{label && <p>{label}</p>}</div>;
}

/** 录像回放，左上角写着这一刻是看着顾客还是低头，用的是录的时候量下来的，和打分一样。 */
export function Replay({ src, view, video }: { src: string; view: AttemptView; video: RefObject<HTMLVideoElement | null> }) {
  const [label, setLabel] = useState('');
  const usual = view.attempt.result?.face?.usual;
  const states = useMemo(() => usual ? facings(view.face, usual) : view.face.map(() => null), [view.face, usual]);
  const judge = (pose: Pose | null) => {
    const state = facingAt(view.face, states, video.current!.currentTime);
    setLabel(state ? FACING[state] + (pose && smiling(pose) ? '，在笑' : '') : '');
    return state ?? 'look';
  };
  return <FaceVideo video={video} judge={judge} label={label} src={src} controls preload="auto" />;
}
