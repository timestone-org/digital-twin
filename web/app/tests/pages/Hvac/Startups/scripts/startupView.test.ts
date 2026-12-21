/**
 * @fileoverview 开机事件视图格式化、覆盖度排序与抽取区间校验测试。
 */
import { describe, expect, it } from 'vitest'
import type {
  CombinationCoverage,
  StartupBatch,
  StartupEpisode,
} from '@dt/contracts'

import {
  batchProgress,
  describeRebuild,
  describeSourceRange,
  estimatedShards,
  isFullHistory,
  rebuildRangeProblem,
  combinationOptions,
  coverageRows,
  curveWindow,
  formatDuration,
  formatRunningSet,
  outcomeIntent,
  outcomeLabel,
  outcomeOptions,
  sortedCoverage,
  toEpisodeRows,
} from '@/pages/Hvac/Startups/scripts/startupView'

const STAMP = '2026-08-12T02:00:00.000Z' // 测试用固定时间戳

/**
 * 构造开机事件测试数据。
 * @param over 需要覆盖的事件字段
 */
function episode(over: Partial<StartupEpisode> = {}): StartupEpisode {
  return {
    started_at: STAMP,
    running_set: ['K01', 'K02'],
    complied_at: '2026-08-12T02:25:00.000Z',
    duration_minutes: 25,
    outcome: 'usable',
    readings: {},
    idle_minutes: 390,
    is_excluded: false,
    exclusion_reason: null,
    ...over,
  }
}

/**
 * 构造开机事件批次测试数据。
 * @param over 需要覆盖的批次字段
 */
function batch(over: Partial<StartupBatch> = {}): StartupBatch {
  return {
    id: 'b1',
    status: 'ready',
    is_current: true,
    params_fingerprint: 'abc',
    logic_version: 3,
    window_start: '2026-01-01T00:00:00.000Z',
    window_end: '2026-08-01T00:00:00.000Z',
    shard_total: 8,
    shard_done: 8,
    episode_count: 120,
    unmatched_exclusion_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造组合覆盖度测试数据。
 * @param serials 空调序号列表
 * @param count 可用事件数量
 */
function coverage(serials: string[], count: number): CombinationCoverage {
  return { running_set: serials, usable_count: count }
}

/** 时长格式化函数测试。 */
describe('formatDuration', () => {
  /** 验证 0 分钟时长按原值显示。 */
  it('0 分钟要原样显示成 0——那是「一起来就已经达标」，不是没达标', () => {
    expect(formatDuration(0)).toBe('0 分钟')
  })

  /** 验证空时长显示为占位破折号。 */
  it('没达标才是破折号', () => {
    expect(formatDuration(null)).toBe('—')
  })

  /** 验证常规时长附带分钟单位。 */
  it('正常时长带单位', () => {
    expect(formatDuration(25)).toBe('25 分钟')
  })
})

/** 事件结局文案与语义色测试。 */
describe('outcomeLabel / outcomeIntent', () => {
  /** 验证各标准结局值映射为对应中文文案。 */
  it.each([
    ['usable', '可用'],
    ['set_changed', '中途改了组合'],
    ['timeout', '超时未达标'],
    ['data_gap', '数据有缺口'],
    ['unassessed', '未评估'],
  ])('%s 说成「%s」', (outcome, label) => {
    expect(outcomeLabel(outcome)).toBe(label)
  })

  /** 验证未知结局原样展示并使用中性语义色。 */
  it('目录外的新结局原样显示，不吞成空白', () => {
    expect(outcomeLabel('brand_new')).toBe('brand_new')
    expect(outcomeIntent('brand_new')).toBe('neutral')
  })

  /** 验证可用与数据缺口结局分别映射为成功和危险语义色。 */
  it('可用是成功色，数据缺口是危险色', () => {
    expect(outcomeIntent('usable')).toBe('success')
    expect(outcomeIntent('data_gap')).toBe('danger')
  })

  /** 验证结局筛选选项包含全部及全部标准状态。 */
  it('筛选选项含「全部」与未评估', () => {
    const options = outcomeOptions()
    expect(options[0]?.value).toBe('')
    expect(options).toContainEqual({ value: 'unassessed', label: '未评估' })
    expect(options).toHaveLength(6)
  })
})

/** 运行组合格式化测试。 */
describe('formatRunningSet', () => {
  /** 验证运行组合序号以顿号连接。 */
  it('序号用顿号连起来', () => {
    expect(formatRunningSet(['K01', 'K02'])).toBe('K01、K02')
  })

  /** 验证空运行组合返回明确空值文案。 */
  it('空组合说清是空的，不渲染成一片空白', () => {
    expect(formatRunningSet([])).toBe('（无）')
  })
})

/** 组合覆盖度排序与筛选选项转换测试。 */
describe('sortedCoverage / combinationOptions', () => {
  /** 验证覆盖度列表按可用事件数降序排列。 */
  it('按可用条数从多到少', () => {
    const sorted = sortedCoverage([
      coverage(['K01'], 3),
      coverage(['K02'], 40),
      coverage(['K03'], 12),
    ])
    expect(sorted.map((item) => item.usable_count)).toEqual([40, 12, 3])
  })

  /** 验证可用事件数相同时按组合标识稳定排序。 */
  it('条数相同时按组合名稳定排，不靠输入顺序', () => {
    const sorted = sortedCoverage([coverage(['K09'], 5), coverage(['K02'], 5)])
    expect(sorted.map((item) => item.running_set[0])).toEqual(['K02', 'K09'])
  })

  /** 验证低样本或零样本组合不会被过滤丢失。 */
  it('不丢掉条数少的组合——藏起来等于把「这个组合没数据」说成没问题', () => {
    expect(sortedCoverage([coverage(['K01'], 0)])).toHaveLength(1)
  })

  /** 验证组合筛选选项值使用逗号分隔序号。 */
  it('筛选选项的取值是逗号分隔的序号，与后端一致', () => {
    const options = combinationOptions([coverage(['K01', 'K02'], 7)])
    expect(options[1]?.value).toBe('K01,K02')
    expect(options[1]?.label).toContain('7')
  })
})

/** 组合覆盖度视图行构建测试。 */
describe('coverageRows', () => {
  /** 验证视图行以组内最大数量作为比例上限并统一筛选值口径。 */
  it('条形按组内最多的那条取比例，取值与筛选器同口径', () => {
    const rows = coverageRows([
      coverage(['K02', 'K03'], 25),
      coverage(['K01'], 100),
    ])
    expect(rows.map((row) => row.value)).toEqual(['K01', 'K02,K03'])
    expect(rows.map((row) => row.count)).toEqual([100, 25])
    expect(rows.every((row) => row.max === 100)).toBe(true)
  })

  /** 验证低于阈值的组合标记为样本偏少且仍保留展示。 */
  it('样本太少的那几条标出来，但一条都不藏', () => {
    const rows = coverageRows([coverage(['K01'], 19), coverage(['K02'], 20)])
    expect(rows.map((row) => row.isThin)).toEqual([false, true])
  })

  /** 验证所有组合数量均为零时比例上限兜底为 1。 */
  it('全是 0 条时上限退到 1——按 0 除会得到 NaN，整排条形静默消失', () => {
    expect(coverageRows([coverage(['K01'], 0)])[0]?.max).toBe(1)
  })

  /** 验证空覆盖度输入返回空数组。 */
  it('一个组合都没有时给空数组，不是崩在 Math.max 上', () => {
    expect(coverageRows([])).toEqual([])
  })
})

/** 下钻曲线时间窗计算测试。 */
describe('curveWindow', () => {
  /** 验证达标事件的时间窗覆盖起始前至达标后的缓冲区间。 */
  it('达标的取起始前 10 分钟到达标后 10 分钟', () => {
    expect(curveWindow(episode())).toEqual({
      from: '2026-08-12T01:50:00.000Z',
      to: '2026-08-12T02:35:00.000Z',
    })
  })

  /** 验证未达标事件使用默认截止窗口覆盖判定时刻。 */
  it('没达标的退到起始 + 100 分钟，正好盖住它被判掉的那一刻', () => {
    const found = curveWindow(
      episode({
        complied_at: null,
        duration_minutes: null,
        outcome: 'timeout',
      }),
    )
    expect(found).toEqual({
      from: '2026-08-12T01:50:00.000Z',
      to: '2026-08-12T03:50:00.000Z',
    })
  })
})

/** 批次进度百分比计算测试。 */
describe('batchProgress', () => {
  /** 验证按已完成分片与总分片计算进度百分比。 */
  it('按分片算百分比', () => {
    expect(batchProgress(batch({ shard_total: 8, shard_done: 2 }))).toBe(25)
  })

  /** 验证总分片数为零时返回零进度。 */
  it('分片总数为 0 时算 0，不做除零', () => {
    expect(batchProgress(batch({ shard_total: 0, shard_done: 0 }))).toBe(0)
  })
})

/** 事件表格行数据转换测试。 */
describe('toEpisodeRows', () => {
  /** 验证已排除事件保留在行列表中并附带排除标记与原因。 */
  it('被排除的事件照样出现在行里，只是带上标记与原因', () => {
    const rows = toEpisodeRows([
      episode({ is_excluded: true, exclusion_reason: '现场检修' }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.isExcluded).toBe(true)
    expect(rows[0]?.reason).toBe('现场检修')
  })

  /** 验证事件行标识取自事件起始时间戳。 */
  it('行 id 取起始时刻——排除接口就是按它定位的', () => {
    expect(toEpisodeRows([episode()])[0]?.id).toBe(STAMP)
  })

  /** 验证零分钟达标时长在行数据中显示为 0 分钟。 */
  it('时长 0 的那一行显示 0 分钟', () => {
    const rows = toEpisodeRows([
      episode({ duration_minutes: 0, complied_at: STAMP }),
    ])
    expect(rows[0]?.duration).toBe('0 分钟')
  })

  /** 验证缺失排除原因时行数据返回空字符串。 */
  it('没有排除原因时给空串，不把 null 显示出去', () => {
    expect(toEpisodeRows([episode()])[0]?.reason).toBe('')
  })

  it('预测时长区分 0.0 分钟、正值与缺失，并生成来源与偏差提示', () => {
    const rows = toEpisodeRows([
      episode({
        duration_minutes: 0,
        complied_at: STAMP,
        predicted_duration_minutes: 0,
        prediction_source: 'recorded',
      }),
      episode({
        duration_minutes: 20,
        predicted_duration_minutes: 22.5,
        prediction_source: 'backfilled',
      }),
      episode({ predicted_duration_minutes: null, prediction_source: null }),
    ])
    expect(rows[0]?.predicted).toBe('0.0 分钟')
    expect(rows[0]?.predictionSource).toBe('recorded')
    expect(rows[0]?.predictionHint).toBe('真实记录 · 偏差 0.0 分钟')
    expect(rows[1]?.predicted).toBe('22.5 分钟')
    expect(rows[1]?.predictionHint).toBe('历史补全 · 偏差 +2.5 分钟')
    expect(rows[2]?.predicted).toBe('—')
    expect(rows[2]?.predictionHint).toBe('暂无预测记录')
  })
})

/** 抽取时间区间校验与文案测试。 */
describe('抽取区间', () => {
  const FULL = {
    from: '2023-01-01T00:00:00.000Z',
    to: '2026-08-01T00:00:00.000Z',
  }

  /** 验证起止时间均为空时视为合法的全部历史区间。 */
  it('两端都留空是合法的——那就是「全部可用历史」，交给后端算', () => {
    expect(rebuildRangeProblem({ from: '', to: '' })).toBeNull()
    expect(isFullHistory({ from: '', to: '' })).toBe(true)
  })

  /** 验证仅填写起始或结束一端时区间校验通过且非全部历史。 */
  it('只填一端也合法，另一端同样交给后端', () => {
    expect(rebuildRangeProblem({ from: FULL.from, to: '' })).toBeNull()
    expect(rebuildRangeProblem({ from: '', to: FULL.to })).toBeNull()
    expect(isFullHistory({ from: FULL.from, to: '' })).toBe(false)
  })

  /** 验证结束时间早于起始时间时返回校验错误。 */
  it('倒置的区间拦下', () => {
    expect(rebuildRangeProblem({ from: FULL.to, to: FULL.from })).toContain(
      '早于',
    )
  })

  /** 验证按月份跨度估算分片数量。 */
  it('按月估分片数——2023-01 到 2026-08 正好 43 个月', () => {
    expect(estimatedShards(FULL)).toBe(43)
  })

  /** 验证不足一个月的跨度至少估算为一个分片。 */
  it('不足一个月也算一片，不会算成 0', () => {
    expect(
      estimatedShards({
        from: '2026-08-01T00:00:00.000Z',
        to: '2026-08-02T00:00:00.000Z',
      }),
    ).toBe(1)
  })

  /** 验证无效时间字符串返回零分片。 */
  it('区间不合法时给 0，不拿 NaN 去拼文案', () => {
    expect(estimatedShards({ from: 'x', to: 'y' })).toBe(0)
  })

  /** 验证抽取确认文案包含估算分片数及旧数据保留说明。 */
  it('确认文案说清抽哪一段、几片，以及旧数据继续服务', () => {
    const text = describeRebuild(FULL, null)
    expect(text).toContain('43 个月度分片')
    expect(text).toContain('上一批次')
  })

  /** 验证未填写区间时按数据源可用范围估算分片数。 */
  it('没填区间时按数据源的实际范围估——不猜、也不写死任何日期', () => {
    const text = describeRebuild(
      { from: '', to: '' },
      { start: FULL.from, end: FULL.to },
    )
    expect(text).toContain('43 个月度分片')
  })

  /** 验证缺失数据源范围时确认文案仅说明全部可用历史。 */
  it('连数据源范围都拿不到时只说「全部可用历史」，不编一个跨度出来', () => {
    const text = describeRebuild({ from: '', to: '' }, null)
    expect(text).toContain('全部可用历史')
    expect(text).not.toContain('分片')
  })

  /** 验证有可用范围时生成描述文案且缺失时返回空字符串。 */
  it('可用区间说给用户听；拿不到就不说', () => {
    expect(describeSourceRange({ start: FULL.from, end: FULL.to })).toContain(
      '数据源现有',
    )
    expect(describeSourceRange(null)).toBe('')
  })
})
