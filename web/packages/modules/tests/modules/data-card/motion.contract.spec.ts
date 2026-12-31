/** @fileoverview 储能等数据卡在减少动态时用静态颜色继续表达告警。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const cell = readFileSync(
  join(process.cwd(), 'packages/modules/src/modules/data-card/Cell.vue'),
  'utf8',
)

/** 数据卡告警动效与减少动态契约测试。 */
describe('数据卡告警动效', () => {
  /** 验证动效仅在允许动态偏好下生效且静态告警色始终保留。 */
  it('闪烁和呼吸只在允许动态时播放，告警色始终生效', () => {
    const [base, motion] = cell.split(
      '@media (prefers-reduced-motion: no-preference)',
    )
    expect(base).toMatch(/\.dc-cell--alarm\s*\{\s*border-color:/)
    expect(base).not.toMatch(/animation:\s*dc-cell-/)
    expect(motion).toMatch(/\.dc-cell--alarm\s*\{\s*animation:\s*dc-cell-alarm/)
    expect(motion).toMatch(/\.dc-cell--blink\s*\{\s*animation:\s*dc-cell-blink/)
  })
})
