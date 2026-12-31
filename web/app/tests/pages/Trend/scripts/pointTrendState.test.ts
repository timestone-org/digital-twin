/** @fileoverview 点位趋势查询条件变更后的过期状态判定测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useRacedFetch } from '@/composables/useRacedFetch'
import { defaultTrendRange } from '@/features/trend/trendRange'
import * as data from '@/pages/Trend/scripts/pointTrendData'
import {
  createPointState,
  pointDirty,
  runPointQuery,
  type PointQueryChoice,
} from '@/pages/Trend/scripts/pointTrendState'

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 构造测试用点位查询条件。
 * @param over 需要覆盖的查询条件字段
 */
function choice(over: Partial<PointQueryChoice> = {}): PointQueryChoice {
  return {
    range: defaultTrendRange(),
    aggregate: 'avg',
    interval: 'auto',
    ...over,
  }
}

/**
 * 执行一次模拟查询并返回更新后的点位趋势状态。
 * @param first 初始查询条件
 */
async function queried(first: PointQueryChoice) {
  vi.spyOn(data, 'readPointReadings').mockResolvedValue({
    readings: [{ key: 'k1', points: [] }],
    bucket: { value: '15m', ms: 900_000, label: '15 分钟' },
    isTruncated: false,
  })
  const state = createPointState()
  state.chosen.value = [
    { key: 'k1', label: '车间温度', unit: '℃', isDrawable: true, holdMs: 0 },
  ]
  await runPointQuery(state, useRacedFetch(), first)
  return state
}

/** 验证查询条件变化后趋势图的过期提示判定。 */
describe('查询条件变了也算过期', () => {
  /** 验证刚完成查询且条件未变化时不提示过期。 */
  it('刚查完不提示', async () => {
    const state = await queried(choice())
    expect(pointDirty(state, ['k1'], choice())).toBe(false)
  })

  /** 验证切换聚合方式后提示过期且重查后恢复。 */
  it('⚠ 换了折算档位就提示，再查一次就消掉', async () => {
    const state = await queried(choice())
    const next = choice({ aggregate: 'max' })
    expect(pointDirty(state, ['k1'], next)).toBe(true)
    await runPointQuery(state, useRacedFetch(), next)
    expect(pointDirty(state, ['k1'], next)).toBe(false)
  })

  /** 验证修改时间范围或聚合间隔时提示过期。 */
  it('换了时间范围或取点间隔也提示', async () => {
    const state = await queried(choice())
    const range = { ...defaultTrendRange(), preset: 'custom' }
    expect(pointDirty(state, ['k1'], choice({ range }))).toBe(true)
    expect(pointDirty(state, ['k1'], choice({ interval: '1h' }))).toBe(true)
  })

  /** 验证尚未执行查询时不提示过期。 */
  it('没查过时不提示', () => {
    expect(pointDirty(createPointState(), ['k1'], choice())).toBe(false)
  })
})
