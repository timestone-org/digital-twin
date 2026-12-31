/**
 * @fileoverview 验证对比柱图预设集合的标识唯一性、观感键完整性、内容键隔离及各预设关键配置契约。
 */
import { styleKeysOf, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/bar-chart/manifest'
import { BAR_CHART_PRESETS } from '../../../src/modules/bar-chart/presets'

const SCHEMA = manifest.configSchema // 模块配置字段定义列表
const TOP_KEYS = new Set(SCHEMA.map((item) => item.key)) // 顶层配置键名集合
const CONTENT_KEYS = manifest.contentKeys ?? [] // 内容键名列表
const STYLE_KEYS = styleKeysOf(manifest) // 观感键名列表

/**
 * 提取字段的枚举选项值列表。
 * @param target 目标配置字段定义
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/**
 * 获取指定标识预设的配置对象。
 * @param id 预设标识
 */
function configOf(id: string): Record<string, unknown> {
  return BAR_CHART_PRESETS.find((preset) => preset.id === id)?.config ?? {}
}

/** 验证五套对比柱图预设的通用结构与隔离约束。 */
describe('对比柱图的五套预设', () => {
  /** 验证预设标识集合与顺序固定。 */
  it('五套 id 与顺序钉住，重名的那一套点亮判定会打架', () => {
    expect(BAR_CHART_PRESETS.map((preset) => preset.id)).toEqual([
      'rank-bars',
      'rank-horizontal',
      'stacked-hours',
      'share-percent',
      'balance-diverging',
    ])
  })

  /** 验证每套预设均包含非空标签与说明。 */
  it('每套都有一句写清代价的提示，不留空标签', () => {
    for (const preset of BAR_CHART_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0)
      expect((preset.hint ?? '').length).toBeGreaterThan(0)
    }
  })

  /** 验证预设仅包含清单已声明的顶层键。 */
  it('只写清单里真有的顶层键：写错的那个键点了没有任何反应', () => {
    const stray = BAR_CHART_PRESETS.flatMap((preset) =>
      Object.keys(preset.config).filter((key) => !TOP_KEYS.has(key)),
    )

    expect(stray).toEqual([])
  })

  /** 验证每套预设覆盖全部观感键。 */
  it('每套都把观感键写全，少一个上一套的值就原样残留', () => {
    const missing = BAR_CHART_PRESETS.map((preset) => ({
      id: preset.id,
      lack: STYLE_KEYS.filter((key) => !(key in preset.config)),
    })).filter((item) => item.lack.length > 0)

    expect(missing).toEqual([])
  })

  /** 验证预设不包含任何内容键。 */
  it('内容键一套都不写，写了会覆盖用户配置的数据与数值口径', () => {
    const stray = BAR_CHART_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter((key) => key in preset.config).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(stray).toEqual([])
  })

  /** 验证预设样式取值均在清单枚举选项内。 */
  it('几何档位都在 chartStyle 的选项里，不写一个渲染时会静默回落的值', () => {
    const allowed = optionValues(
      SCHEMA.find((item) => item.key === 'chartStyle'),
    )

    for (const preset of BAR_CHART_PRESETS) {
      expect(allowed).toContain(preset.config.chartStyle)
    }
  })

  /** 验证各预设使用互不相同的图表样式。 */
  it('五套的几何档互不相同：两套长一样等于白白多一个按钮', () => {
    const styles = BAR_CHART_PRESETS.map((preset) => preset.config.chartStyle)

    expect(new Set(styles).size).toBe(styles.length)
  })
})

/** 验证各预设的关键差异配置取值。 */
describe('逐套那几个照抄别套就会错的取值', () => {
  /** 验证竖排名预设的样式、标签与缩放配置。 */
  it('竖排名：并排 + 柱顶读数，不摆缩放条', () => {
    const config = configOf('rank-bars')

    expect(config.chartStyle).toBe('grouped')
    expect(config.showValueLabel).toBe(true)
    expect(config.showDataZoom).toBe(false)
  })

  /** 验证横排名预设的样式、类目标签与柱宽配置。 */
  it('横排名：类目转到左边，类目标签全显、图例让位给条本身', () => {
    const config = configOf('rank-horizontal')

    expect(config.chartStyle).toBe('horizontal')
    expect(config.xLabelInterval).toBe('0')
    expect(config.showLegend).toBe(false)
    expect(config.barWidth).toBe(18)
  })

  /** 验证堆叠与占比预设将圆角置零。 */
  it('分时堆叠与构成占比都把圆角调回 0：堆叠时圆角会在段间切出缝', () => {
    expect(configOf('stacked-hours').barRadius).toBe(0)
    expect(configOf('share-percent').barRadius).toBe(0)
  })

  /** 验证分时堆叠预设开启缩放条并隐藏数值标签。 */
  it('分时堆叠开缩放条、关逐段数值标签：段里每一段都写数会糊成一片', () => {
    const config = configOf('stacked-hours')

    expect(config.showDataZoom).toBe(true)
    expect(config.showValueLabel).toBe(false)
  })

  /** 验证正负对比预设关闭数值轴自动缩放。 */
  it('正负对比不开「不强制含 0」：对称量程已经把 0 摆在正中', () => {
    const config = configOf('balance-diverging')

    expect(config.chartStyle).toBe('diverging')
    expect(config.yScale).toBe(false)
  })

  /** 验证全部预设不锁定渐变、色板与透明度。 */
  it('五套都不带渐变、不锁色板：换肤与自定义色板照样接得上', () => {
    for (const preset of BAR_CHART_PRESETS) {
      expect(preset.config.barGradient).toBe(false)
      expect(preset.config.palette).toEqual([])
      expect(preset.config.barOpacity).toBe(1)
    }
  })
})
