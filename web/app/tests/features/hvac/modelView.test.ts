/** @fileoverview 暖通模型视图格式化、行映射、排序与组合分组的单元测试。 */
import { describe, expect, it } from 'vitest'

import {
  formatCoverage,
  formatMinutes,
  formatR2,
  formatSet,
  isCovered,
  isModelBusy,
  r2Class,
  signedError,
  sortModelRows,
  toModelRows,
  toSetRows,
} from '@/features/hvac/modelView'
import { metrics, model, prediction } from '@/testing/modelFixtures'

/** 验证模型指标与组合键的格式化行为。 */
describe('格式化', () => {
  /** 验证分钟数格式化保留一位小数且非法或空值显示占位符。 */
  it('分钟数：一位小数；null/undefined/NaN 一律占位符', () => {
    expect(formatMinutes(4.25)).toBe('4.3 分钟')
    expect(formatMinutes(null)).toBe('—')
    expect(formatMinutes(undefined)).toBe('—')
    expect(formatMinutes(Number.NaN)).toBe('—')
  })

  /** 验证覆盖率按整数百分比格式化。 */
  it('覆盖率取整成百分比', () => {
    expect(formatCoverage(0.824)).toBe('82%')
  })

  /** 验证组合键按机组序号升序拼接。 */
  it('组合键按 serial 升序拼接', () => {
    expect(formatSet(['K12', 'K11'])).toBe('K11+K12')
  })

  /** 验证 R² 空值显示占位符且负数原样保留。 */
  it('⚠ R² 的 null 是「—」不是 0.00，负数照实显示不夹到 0', () => {
    expect(formatR2(null)).toBe('—')
    expect(formatR2(0)).toBe('0.00')
    expect(formatR2(-0.14)).toBe('-0.14')
    expect(formatR2(0.6449)).toBe('0.64')
  })

  /** 验证 R² 不同区间对应的语义着色类名。 */
  it('R² 的着色：缺席淡化、负数危险、弱相关警示', () => {
    expect(r2Class(null)).toBe('text-text-disabled')
    expect(r2Class(-0.14)).toBe('text-state-danger')
    expect(r2Class(0.2)).toBe('text-state-warning')
    expect(r2Class(0.3)).toBe('text-text-primary')
  })

  /** 验证有符号误差方向与区间覆盖判定。 */
  it('⚠ 误差是有符号的：预测偏短是负数，方向本身是行动信息', () => {
    expect(signedError(prediction({ actual_minutes: 60, p50: 30 }))).toBe(-30)
    expect(isCovered(prediction({ actual_minutes: 60 }))).toBe(false)
    expect(isCovered(prediction())).toBe(true)
  })
})

/** 验证模型数据到列表展示行的映射规则。 */
describe('行映射', () => {
  /** 验证行提示按失败原因、数据更新、特征口径更新排序。 */
  it('提示的优先级：失败原因 > 数据已更新 > 特征口径已更新', () => {
    const failed = toModelRows([
      model({
        status: 'failed',
        error: '炸了',
        is_batch_stale: true,
        is_feature_stale: true,
      }),
    ])
    expect(failed[0]?.notice).toBe('炸了')
    const stale = toModelRows([
      model({ is_batch_stale: true, is_feature_stale: true }),
    ])
    expect(stale[0]?.notice).toBe('数据已更新，可重训')
    const feature = toModelRows([model({ is_feature_stale: true })])
    expect(feature[0]?.notice).toBe('特征口径已更新，建议重训')
    expect(toModelRows([model()])[0]?.notice).toBeNull()
  })

  /** 验证 MAE 与覆盖率优先取热行统计并兼容无热行的老评估。 */
  it('⚠ 列表行的 MAE 与覆盖率取热行统计；老评估退回整体值', () => {
    const rows = toModelRows([model()])
    expect(rows[0]?.mae).toBe('4.2 分钟')
    expect(rows[0]?.coverage).toBe('82%')
    const base = metrics()
    const legacy = toModelRows([
      model({
        metrics: {
          ...base,
          overall: {
            ...base.overall,
            hot: null,
            zero_count: null,
            zero_hit_rate: null,
            hot_hit_rate: null,
          },
        },
      }),
    ])
    expect(legacy[0]?.mae).toBe('2.1 分钟')
    expect(legacy[0]?.coverage).toBe('93%')
  })

  /** 验证未训练模型的样本、指标与时间占位展示。 */
  it('没训过的模型：样本与指标都是占位符，覆盖率那行整个不渲染', () => {
    const rows = toModelRows([
      model({ metrics: null, sample_count: null, trained_at: null }),
    ])
    expect(rows[0]?.mse).toBe('—')
    expect(rows[0]?.sortValues.mse).toBeNull()
    expect(rows[0]?.sample).toBe('—')
    expect(rows[0]?.mae).toBe('—')
    expect(rows[0]?.r2).toBe('—')
    expect(rows[0]?.coverage).toBeNull()
    expect(rows[0]?.trained).toBe('未训练')
    expect(rows[0]?.sortValues.training).toBeNull()
  })

  /** 验证样本非零与零拆分文案及低覆盖率警示阈值。 */
  it('样本副行拆热与零；覆盖率低于 0.7 才标警示', () => {
    const rows = toModelRows([model()])
    expect(rows[0]?.sampleSplit).toBe('非零 80 · 零 40')
    expect(rows[0]?.isCoverageLow).toBe(false)
    const base = metrics()
    const hot = base.overall.hot
    if (!hot) throw new Error('夹具里应有热行')
    const thin = toModelRows([
      model({
        metrics: {
          ...base,
          overall: { ...base.overall, hot: { ...hot, coverage: 0.5 } },
        },
      }),
    ])
    expect(thin[0]?.isCoverageLow).toBe(true)
  })

  /** 验证服务组合摘要截断显示并保留完整标题文本。 */
  it('组合摘要只显示前两个，多出来的写 +n，标题给全部', () => {
    const rows = toModelRows([
      model({ serving_sets: [['K11'], ['K11', 'K12'], ['K13']] }),
    ])
    expect(rows[0]?.sets).toBe('K11 · K11+K12 +1')
    expect(rows[0]?.setsTitle).toBe('K11\nK11+K12\nK13')
  })

  /** 验证模型忙碌状态仅包含 queued 与 training。 */
  it('queued 与 training 算忙，终态不算', () => {
    expect(isModelBusy(model({ status: 'queued' }))).toBe(true)
    expect(isModelBusy(model({ status: 'training' }))).toBe(true)
    expect(isModelBusy(model())).toBe(false)
    expect(isModelBusy(model({ status: 'failed', error: 'x' }))).toBe(false)
  })
})

/** 验证模型列表排序规则与空值位置。 */
describe('列表排序', () => {
  const rows = toModelRows([
    model({
      id: 'a',
      sample_count: 10,
      created_at: '2026-01-01T00:00:00.000Z',
    }),
    model({
      id: 'b',
      sample_count: null,
      metrics: null,
      created_at: '2026-03-01T00:00:00.000Z',
    }),
    model({
      id: 'c',
      sample_count: 30,
      created_at: '2026-02-01T00:00:00.000Z',
    }),
  ])

  /** 验证默认排序按创建时间倒序排列。 */
  it('默认序是最新建的在最上', () => {
    expect(sortModelRows(rows, null).map((row) => row.id)).toEqual([
      'b',
      'c',
      'a',
    ])
  })

  /** 验证升降序排列时 null 值均排在末尾。 */
  it('⚠ null 恒排末尾，与升降序无关——否则老评估会顶掉想看的行', () => {
    const asc = sortModelRows(rows, { key: 'sample', desc: false })
    expect(asc.map((row) => row.id)).toEqual(['a', 'c', 'b'])
    const desc = sortModelRows(rows, { key: 'sample', desc: true })
    expect(desc.map((row) => row.id)).toEqual(['c', 'a', 'b'])
  })

  /** 验证按 R² 排序时缺失值排在末尾。 */
  it('按 R² 排同样把算不出的排在最后', () => {
    expect(
      sortModelRows(rows, { key: 'r2', desc: true }).map((row) => row.id),
    ).toEqual(['a', 'c', 'b'])
  })

  /** 验证按整体 R² 与 MSE 数值排序且真实零误差排在最前。 */
  it('整体 R² 降序与 MSE 升序各自按原值排列，真实零误差排在最前', () => {
    const base = metrics()
    const entries = toModelRows([
      model({ id: 'base' }),
      model({ id: 'missing', metrics: null }),
      model({
        id: 'zero',
        metrics: { ...base, overall: { ...base.overall, r2: null, rmse: 0 } },
      }),
      model({
        id: 'best-fit',
        metrics: { ...base, overall: { ...base.overall, r2: 0.814, rmse: 2 } },
      }),
    ])
    expect(entries[0]?.mse).toBe('16.81 分钟²')
    expect(entries[2]?.mse).toBe('0.00 分钟²')
    expect(entries[2]?.r2).toBe('—')
    expect(sortModelRows(entries, { key: 'r2', desc: true })[0]?.id).toBe(
      'best-fit',
    )
    expect(
      sortModelRows(entries, { key: 'mse', desc: false }).map((row) => row.id),
    ).toEqual(['zero', 'best-fit', 'base', 'missing'])
  })

  /** 验证未知排序键回退到默认排序。 */
  it('不认识的排序键退回默认序，不炸也不乱排', () => {
    expect(
      sortModelRows(rows, { key: 'nonsense', desc: true }).map((row) => row.id),
    ).toEqual(['b', 'c', 'a'])
  })
})

/** 验证按服务组合分组的统计展示行映射。 */
describe('按组合分组', () => {
  /** 验证无样本组合显示无样本状态及占位指标。 */
  it('⚠ 没样本的组合是「无样本」，不显示成零误差', () => {
    const rows = toSetRows(metrics().by_set)
    const empty = rows.find((row) => row.set === 'K11+K12')
    expect(empty?.hasSamples).toBe(false)
    expect(empty?.reliabilityLabel).toBe('无样本')
    expect(empty?.mae).toBe('—')
    const solo = rows.find((row) => row.set === 'K11')
    expect(solo?.count).toBe('非零 74 / 零 36')
    expect(solo?.reliabilityLabel).toBe('可靠')
  })

  /** 验证组合误差列取热行统计并分别映射判零率与判出率。 */
  it('⚠ 误差列取热行统计，判零率与判出率各一列', () => {
    const rows = toSetRows(metrics().by_set)
    const solo = rows.find((row) => row.set === 'K11')
    expect(solo?.mae).toBe('4.0 分钟')
    expect(solo?.coverage).toBe('84%')
    expect(solo?.zeroHit).toBe('96%')
    expect(solo?.hotHit).toBe('94%')
    expect(solo?.r2).toBe('0.79')
    expect(solo?.mse).toBe('15.21 分钟²')
    const empty = rows.find((row) => row.set === 'K11+K12')
    expect(empty?.r2).toBe('—')
    expect(empty?.mse).toBe('—')
    expect(empty?.hotHit).toBe('—')
  })

  /** 验证缺少热行拆分的老评估回退到整体统计与样本总数。 */
  it('老评估没有热行拆分时退回整体值，样本列给总数', () => {
    const block = metrics().by_set['K11']
    if (!block) throw new Error('夹具里应有 K11 分组')
    const legacy = {
      ...block,
      hot: null,
      zero_count: null,
      zero_hit_rate: null,
      hot_hit_rate: null,
    }
    const rows = toSetRows({ K11: legacy })
    const solo = rows.find((row) => row.set === 'K11')
    expect(solo?.count).toBe('110')
    expect(solo?.mae).toBe('2.0 分钟')
    expect(solo?.zeroHit).toBe('—')
  })
})
