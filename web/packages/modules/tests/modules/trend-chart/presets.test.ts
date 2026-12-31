/**
 * @fileoverview 验证趋势曲线预设的完整性、内容键隔离及枚举值合法性。
 */
import { styleKeysOf, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/trend-chart/manifest'
import { TREND_CHART_PRESETS } from '../../../src/modules/trend-chart/presets'

const SCHEMA = manifest.configSchema // 清单配置字段列表
const TOP_KEYS = new Set(SCHEMA.map((item) => item.key)) // 顶层配置键名集合
const CONTENT_KEYS = manifest.contentKeys ?? [] // 内容键列表
const STYLE_KEYS = styleKeysOf(manifest) // 观感键列表

/**
 * 读取配置字段的全部枚举选项值。
 * @param target 目标配置字段
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/**
 * 获取指定预设标识对应的配置对象。
 * @param id 预设标识
 */
function configOf(id: string): Record<string, unknown> {
  return TREND_CHART_PRESETS.find((preset) => preset.id === id)?.config ?? {}
}

/** 验证趋势曲线内置预设集合的契约约束。 */
describe('趋势曲线的三套预设', () => {
  /** 验证预设标识集合与排列顺序。 */
  it('id 集合恰是写死的这三个，顺序即面板上的排布', () => {
    expect(TREND_CHART_PRESETS.map((preset) => preset.id)).toEqual([
      'process-line',
      'filled-area',
      'long-window',
    ])
  })

  /** 验证每套预设均包含非空按钮文案与说明。 */
  it('每一套都有按钮文案与一句说明', () => {
    const bare = TREND_CHART_PRESETS.filter(
      (preset) => preset.label === '' || (preset.hint ?? '') === '',
    ).map((preset) => preset.id)

    expect(bare).toEqual([])
  })

  /** 验证预设仅包含清单已声明的顶层配置键。 */
  it('只写清单里有的顶层键', () => {
    const stray = TREND_CHART_PRESETS.flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !TOP_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(stray).toEqual([])
  })

  /** 验证预设不包含任何内容键。 */
  it('内容键一个都不写，否则套预设会把用户配好的系列抹掉', () => {
    const leaked = TREND_CHART_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter((key) => key in preset.config).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(leaked).toEqual([])
  })

  /** 验证每套预设均完整覆盖全部观感键。 */
  it('每一套都把观感键写全，缺一个就会残留上一套的值', () => {
    const missing = TREND_CHART_PRESETS.flatMap((preset) =>
      STYLE_KEYS.filter((key) => !(key in preset.config)).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(missing).toEqual([])
    expect(STYLE_KEYS.length).toBeGreaterThan(0)
  })

  /** 验证预设中的枚举取值均属于字段声明范围。 */
  it('枚举取值都在该字段的选项名单里', () => {
    const stray = TREND_CHART_PRESETS.flatMap((preset) =>
      Object.entries(preset.config)
        .filter(([key, value]) => {
          const target = SCHEMA.find((item) => item.key === key)
          return (
            target?.type === 'enum' && !optionValues(target).includes(value)
          )
        })
        .map(([key]) => `${preset.id}.${key}`),
    )

    expect(stray).toEqual([])
  })

  /** 验证预设不覆盖主题色板。 */
  it('没有一套写死自定义色板，配色因此跟着主题走', () => {
    const overridden = TREND_CHART_PRESETS.filter((preset) => {
      const palette = preset.config.palette
      return !Array.isArray(palette) || palette.length > 0
    }).map((preset) => preset.id)

    expect(overridden).toEqual([])
  })

  /** 验证仅填充面积预设启用渐变且末端色留空。 */
  it('三套里只有渐变面积开着填充，且末端色留空跟着主色走', () => {
    const filled = TREND_CHART_PRESETS.filter(
      (preset) => preset.config.areaGradient === true,
    )

    expect(filled.map((preset) => preset.id)).toEqual(['filled-area'])
    expect(configOf('filled-area').chartStyle).toBe('area')
    expect(configOf('filled-area').areaGradientTo).toBe('')
  })

  /** 验证仅长窗回放预设启用缩放条并关闭图例。 */
  it('只有长窗回放开缩放条、也只有它关图例，且说明里写清了代价', () => {
    const zoomed = TREND_CHART_PRESETS.filter(
      (preset) => preset.config.showDataZoom === true,
    )
    const noLegend = TREND_CHART_PRESETS.filter(
      (preset) => preset.config.showLegend !== true,
    )

    expect(zoomed.map((preset) => preset.id)).toEqual(['long-window'])
    expect(noLegend.map((preset) => preset.id)).toEqual(['long-window'])
    expect(noLegend[0]?.hint ?? '').toContain('读取失败')
  })

  /** 验证全部预设均关闭数据点与数值标签。 */
  it('三套一律不画数据点与数值标签：几百个点逐点标会糊成一片', () => {
    const noisy = TREND_CHART_PRESETS.filter(
      (preset) =>
        preset.config.showSymbol === true ||
        preset.config.showValueLabel === true,
    ).map((preset) => preset.id)

    expect(noisy).toEqual([])
  })
})
