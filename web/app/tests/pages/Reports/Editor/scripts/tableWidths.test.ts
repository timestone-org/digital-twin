/** @fileoverview 表格列宽权重与拥挤度计算的排版规则测试。 */
import { describe, expect, it } from 'vitest'
import {
  computeColumnWeights,
  isNarrowTableLayout,
  normalizeRatios,
  tableDensityClass,
  visualWidth,
} from '@/pages/Reports/Editor/scripts/tableWidths'

/** 表格列宽权重与布局档位测试集。 */
describe('表格列宽权重', () => {
  /** 验证中文视觉宽度计算与长备注列权重分配。 */
  it('中文视觉宽度按全角 2 计算，长备注列分配更高比例', () => {
    expect(visualWidth('电量')).toBe(4)
    expect(visualWidth('1.1')).toBeCloseTo(1.95, 2)
    const weights = computeColumnWeights(
      ['序号', '月度能耗 (kWh)', '异常原因与处理建议'],
      [
        ['1', '12345.67', '一号冷水机组回水温度偏高，建议检查阀门开度与过滤网'],
        ['2', '18900.20', '二号冷却塔变频器告警，已自动切换备用风机运行'],
      ],
    )
    expect(weights).toHaveLength(3)
    const sum = weights.reduce((acc, item) => acc + item, 0)
    expect(sum).toBeCloseTo(1, 5)
    expect(weights[2]).toBeGreaterThan(weights[1] ?? 0)
    expect(weights[1]).toBeGreaterThan(weights[0] ?? 0)
  })

  /** 验证归一化比例的边界输入与上下限约束。 */
  it('归一化比例施加最小/最大列宽保护并处理边界输入', () => {
    expect(normalizeRatios([])).toEqual([])
    expect(normalizeRatios([5])).toEqual([1])
    const ratios = normalizeRatios([0.001, 1000, 1])
    expect(ratios[0]).toBeGreaterThan(0.04)
    expect(ratios[1]).toBeLessThan(0.85)
  })

  /** 验证不同列数与纸张方向对应的紧凑档位与拥挤判定。 */
  it('按列数与纸张方向给出紧凑档位与拥挤提示', () => {
    expect(tableDensityClass(5)).toBe('')
    expect(tableDensityClass(7)).toBe('is-compact')
    expect(tableDensityClass(10)).toBe('is-ultra-compact')
    expect(isNarrowTableLayout(6, 'portrait', 'A4')).toBe(false)
    expect(isNarrowTableLayout(7, 'portrait', 'A4')).toBe(true)
    expect(isNarrowTableLayout(8, 'landscape', 'A4')).toBe(false)
    expect(isNarrowTableLayout(11, 'landscape', 'A4')).toBe(true)
  })
})
