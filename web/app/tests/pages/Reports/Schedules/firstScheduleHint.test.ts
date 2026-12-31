/** @fileoverview 新规则的首个应生成报告期按服务器时区与期末延迟推算。 */
import { it, expect } from 'vitest'
import { firstScheduleHint } from '@/pages/Reports/Schedules/scripts/firstScheduleHint'

/** 验证按业务时区扣除延迟后计算首个完整报告期提示。 */
it('按业务时区先扣延迟，再取完整的一期', () => {
  const now = Date.parse('2026-12-31T17:00:00Z')
  const tz = 'Asia/Shanghai'
  expect(firstScheduleHint('month', '0', tz, now)).toContain('2026-12')
  expect(firstScheduleHint('month', '24', tz, now)).toContain('2026-11')
  expect(firstScheduleHint('day', '24', tz, now)).toContain('2026-12-30')
  expect(firstScheduleHint('year', '0', tz, now)).toContain('2026 期')
  expect(firstScheduleHint('quarter', '0', tz, now)).toContain('2026Q4')
  expect(firstScheduleHint('quarter', '24', tz, now)).toContain('2026Q3')
  expect(firstScheduleHint('day', '721', tz, now)).toBe('')
  expect(firstScheduleHint('day', '0', '', now)).toContain('时区')
})
