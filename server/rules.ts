import type { Guard, Judged, Metric } from '../shared/types.ts';

const commitment = '联通 2026-09-16 五大窗口服务承诺';

/** 联通公开承诺里的依据。空的是没有，要看有没有对应的店规。 */
export const basis: Record<Metric, string> = {
  solve: `${commitment}（营业厅：问题当席解决；10010：解得对）`,
  clear: `${commitment}（10010：讲得清）`,
  hear: `${commitment}（10010：听得懂）`,
  attend: '',
  face: '每一关都一样的表情标准',
  tone: '',
};

function common(id: string, text: string, reference: string): Guard {
  return { id, text, basis: reference, common: true, enabled: true };
}

// 每一关都有，不能关掉。
export const commonGuards = [
  common('common-1', '讲错价格、合约期或违约金', `${commitment}（营业厅：重点条款标识）`),
  common('common-2', '承诺没权限给的东西', ''),
  common('common-3', '没经顾客同意就办理', `${commitment}（营业厅：受理知情同意、签字确认）`),
  common('common-4', '顾客要转网销户时故意阻拦或隐瞒办法', `${commitment}（营业厅：维护业务变更和销户等合法权益）`),
];

// AI 草稿和示例关卡的初始分值，店长可在发布前调整。余下 15 分是表情，每一关都有同样的三条。
export const metricPoints: Record<Judged, number> = { solve: 25, clear: 20, hear: 15, attend: 15, tone: 10 };
