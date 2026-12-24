import { useEffect, useRef, useState } from 'react';

/** 一根代表这么多毫秒。 */
const STEP = 60;
/** 顾客的声音，从右往左走；他说完了，换成“轮到您说话了”。loud 说这一刻有多响，0 到 1。 */
export function Voice({ loud, yours, tense }: { loud: () => number; yours: () => boolean; tense: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [turn, setTurn] = useState(false);
  const latest = useRef({ loud, yours, tense });
  latest.current = { loud, yours, tense };
  useEffect(() => {
    const el = canvas.current!, g = el.getContext('2d')!, past: number[] = Array(400).fill(0);
    const timer = setInterval(() => {
      setTurn(latest.current.yours());
      const w = el.width = el.clientWidth * devicePixelRatio, h = el.height = el.clientHeight * devicePixelRatio;
      const wide = 4 * devicePixelRatio, gap = 4 * devicePixelRatio, fit = Math.ceil(w / (wide + gap));
      past.push(latest.current.loud());
      past.splice(0, past.length - fit);
      g.fillStyle = latest.current.tense ? '#ff5a68' : '#f0f0ee';
      past.forEach((v, i) => {
        const tall = Math.max(wide, v * h), x = w - (past.length - i) * (wide + gap);
        g.globalAlpha = v > 0.02 ? 1 : 0.35;
        g.beginPath(); g.roundRect(x, (h - tall) / 2, wide, tall, wide / 2); g.fill();
      });
    }, STEP);
    return () => clearInterval(timer);
  }, []);
  return <div className={turn ? 'wave yours' : 'wave'}><canvas ref={canvas} aria-hidden="true" /><p role="status">{turn && '轮到您说话了'}</p></div>;
}
