import { useEffect, useRef } from 'react';
import { bytes } from './api.ts';
import dots from './portrait.bin?url';
import haze from './portrait.webp';

/** 底图和光点都按这个大小画。 */
const W = 1920, H = 1080;
/** 光点在脸上轻轻晃；要散开的顺着气流往外飘，飘到头淡掉，再从脸上出来；每隔几秒有一阵风从左到右扫过。 */
const PLACE = `#version 300 es
precision highp float;
layout(location=0) in vec2 at; layout(location=1) in vec4 look;
uniform float time; uniform vec2 view; uniform vec3 fit; out vec4 ink; out float soft;
vec2 flow(vec2 p){ float a = -.30 + .95*sin(p.x*.0052 + p.y*.0091) + .55*sin(p.y*.0163 - p.x*.0037 + 1.1) + .3*sin(p.x*.017 + 2.3); return vec2(cos(a*.62), sin(a*.62)); }
void main(){
  vec2 p = at/16.; float seed = look.w, far = look.z*1020., side = p.x < 1290. ? -1. : 1., show = 1.;
  float wind = (p.x - (900. + mod(time, 9.)*230.))/130., gust = exp(-wind*wind);
  if (far > 0.) {
    float age = fract(seed*61.7 + time*min((22. + 34.*fract(seed*17.3))/far, .22)), go = far*age/20.;
    for (int i = 0; i < 20; i++) { vec2 v = flow(p); p += vec2(side*v.x, v.y*(p.y > 780. ? -.8 : 1.))*go; }
    show = sin(3.1416*pow(age, .6));
  }
  // 眼睛附近晃得轻，风扫过也看得出在看人
  float calm = 1. - .85*exp(-pow(min(distance(p, vec2(1228., 355.)), distance(p, vec2(1507., 352.)))/62., 2.)); gust *= calm;
  p += calm*(3.2*vec2(sin(time*.9 + p.y*.013), cos(time*.7 + p.x*.011)) + 2.2*vec2(sin(time*1.7 + seed*40.), cos(time*1.4 + seed*71.)));
  p += gust*flow(p)*(5. + 46.*pow(fract(seed*29.1), 5.));
  float bright = max(look.x, look.y*.85), size = (.62 + .95*pow(fract(seed*43.7), 2.) + (far > 0. ? 1.5*pow(fract(seed*13.9), 6.) : 0.))*fit.z*1.25;
  ink = vec4(look.y > 0. ? vec3(1., .2 + .3*look.x, .27 + .33*look.x) : vec3(.86, .9, 1.), (.12 + .7*pow(bright, 1.1))*show*(1. + .45*gust)*min(1., size*size));
  soft = step(2.5, size); gl_PointSize = max(1., size);
  vec2 q = (p*fit.z + fit.xy)/view*2. - 1.; gl_Position = vec4(q.x, -q.y, 0., 1.);
}`;
const PAINT = `#version 300 es
precision mediump float;
in vec4 ink; in float soft; out vec4 color;
void main(){ float a = ink.a*mix(1., 1. - smoothstep(.3, .5, length(gl_PointCoord - .5)), soft); color = vec4(ink.rgb*a, a); }`;

/** 登录页右边那张由光点组成的脸。底图是雾和烟丝，光点画在上面。 */
export function Portrait() {
  const canvas = useRef<HTMLCanvasElement>(null), back = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const el = canvas.current!, stop = new AbortController(), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    void (async () => {
      const data = await bytes(dots, stop.signal);
      const g = el.getContext('webgl2', { antialias: false })!, program = g.createProgram();
      for (const [kind, text] of [[g.VERTEX_SHADER, PLACE], [g.FRAGMENT_SHADER, PAINT]] as const) { const s = g.createShader(kind)!; g.shaderSource(s, text); g.compileShader(s); g.attachShader(program, s); }
      g.linkProgram(program);
      if (!g.getProgramParameter(program, g.LINK_STATUS)) throw new Error('光点画不出来');
      g.useProgram(program);
      g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, data, g.STATIC_DRAW);
      g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.UNSIGNED_SHORT, false, 8, 0);
      g.enableVertexAttribArray(1); g.vertexAttribPointer(1, 4, g.UNSIGNED_BYTE, true, 8, 4);
      g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE);
      const [time, view, fit] = ['time', 'view', 'fit'].map(n => g.getUniformLocation(program, n));
      const draw = (now: number) => {
        // 和底图一样铺满、一样对齐，光点才落在脸上
        const w = Math.round(el.clientWidth * devicePixelRatio), h = Math.round(el.clientHeight * devicePixelRatio);
        if (el.width !== w || el.height !== h) { el.width = w; el.height = h; g.viewport(0, 0, w, h); }
        const scale = Math.max(w / W, h / H), [x, y] = getComputedStyle(back.current!).objectPosition.split(' ').map(v => parseFloat(v) / 100);
        g.uniform1f(time!, still ? 0 : now / 1000); g.uniform2f(view!, w, h); g.uniform3f(fit!, (w - W * scale) * x!, (h - H * scale) * y!, scale);
        g.clear(g.COLOR_BUFFER_BIT); g.drawArrays(g.POINTS, 0, data.byteLength / 8);
        frame = requestAnimationFrame(draw);
      };
      frame = requestAnimationFrame(draw);
    })().catch(e => { if (!stop.signal.aborted) console.error(e); });
    return () => { stop.abort(); cancelAnimationFrame(frame); };
  }, []);
  return <div className="portrait" aria-hidden="true"><img ref={back} src={haze} alt="" /><canvas ref={canvas} /></div>;
}
