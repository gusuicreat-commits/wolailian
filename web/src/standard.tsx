// 店长看 AI 凭什么打分：知识库管对错，经验库管分寸。
import { get } from './api.ts';
import { METRICS, type Experience } from '../../shared/types.ts';
import { ExperienceShelf } from './experience.tsx';
import { KnowledgeShelf, loadLibrary } from './knowledge.tsx';
import { useLoad, useTitle, Wait } from './ui.tsx';

/** 同一个员工练“李大爷要转走手机号”的两次成绩：都低头查资料，一次没说话，一次边查边说。 */
const SILENT = { seconds: 12, points: 7 };

export function StandardPage() {
  useTitle('打分依据');
  const k = useLoad(loadLibrary, 'k'), e = useLoad(() => get<Experience[]>('/experience'), 'e');
  // 存一条规定可能顺带换掉一条经验，两边一起重新读
  const reload = () => { k.reload(); e.reload(); };
  if (!k.data || !e.data) return <main className="page"><Wait error={k.error || e.error} /></main>;
  // 对照的两边都照库里现在的写。店长去掉了，或者改得这两次成绩不再说得通，就不放对照
  const rule = k.data.entries.find(x => x.kind === 'rule' && Number(/低着头超过 ?(\d+) ?秒/.exec(x.text)?.[1]) < SILENT.seconds), lesson = e.data.find(x => /低头/.test(x.when) && /不算/.test(x.judge));
  return <main className="page">
    {rule && lesson ? <section><h1>同样是低头查资料，为什么一个扣分，一个不扣？</h1>
      <div className="duel"><div><h2>知识库管对错</h2><h3>低头查了 {SILENT.seconds} 秒，一句话没说</h3><dl><dt>低头</dt><dd className="down" /><dt>说话</dt><dd className="mute">没有声音</dd></dl>
        <p><small>店规第 {rule.no} 条</small>{rule.text}</p><strong>扣 {SILENT.points} 分</strong></div>
      <div className="lesson"><h2>经验库管分寸</h2><h3>低着头查，但一直在跟顾客说话</h3><dl><dt>低头</dt><dd className="down" /><dt>说话</dt><dd className="speech">{Array.from({ length: 64 }, (_, i) => <i key={i} style={{ height: `${24 + (i * 47) % 76}%` }} />)}</dd></dl>
        <p><small>店长的经验</small>{lesson.judge}{lesson.why && `，因为${lesson.why}`}</p><strong>不扣分</strong></div></div></section>
      : <h1>打分依据</h1>}
    <div className="shelves"><KnowledgeShelf entries={k.data.entries} reload={reload} />
      <ExperienceShelf all={lesson ? [lesson, ...e.data.filter(x => x !== lesson)] : e.data} reload={reload} /></div>
    <section><h2>每一关都一样的标准</h2><p>上面的内容改不了它。</p>
      <dl className="fixed-rules"><div><dt>六项指标</dt>{k.data.metrics.map(m => <dd key={m.metric}>{METRICS[m.metric]}<span>{m.points} 分</span></dd>)}</div>
        <div><dt>表情，由程序按画面判</dt>{k.data.face.map(x => <dd key={x}>{x}</dd>)}</div>
        <div><dt>硬防线，碰到一条就不及格</dt>{k.data.guards.map(g => <dd key={g.id}>{g.text}</dd>)}</div></dl></section>
  </main>;
}
