/**
 * @fileoverview 校验构成环图外观预设的标识、观感键完整性、内容键隔离及枚举与几何约束。
 */
import { styleKeysOf, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/pie-chart/manifest'
import { PIE_CHART_PRESETS } from '../../../src/modules/pie-chart/presets'

const SCHEMA = manifest.configSchema // 清单配置字段定义列表
const TOP_KEYS = new Set(SCHEMA.map((item) => item.key)) // 顶层配置键集合
const CONTENT_KEYS = manifest.contentKeys ?? [] // 内容配置键列表
const STYLE_KEYS = styleKeysOf(manifest) // 观感配置键列表

/**
 * 提取指定配置字段的可选值列表。
 * @param target 目标配置字段定义
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/**
 * 按预设标识获取预设配置对象。
 * @param id 预设标识
 */
function configOf(id: string): Record<string, unknown> {
  return PIE_CHART_PRESETS.find((preset) => preset.id === id)?.config ?? {}
}

/** 构成环图预设完整性与约束测试。 */
describe('构成环图的四套预设', () => {
  /** 校验预设标识集合及排列顺序。 */
  it('id 集合恰是写死的这四个，顺序即面板上的排布', () => {
    expect(PIE_CHART_PRESETS.map((preset) => preset.id)).toEqual([
      'energy-donut',
      'share-pie',
      'rose-rank',
      'compact-ring',
    ])
  })

  /** 校验每套预设均具备标签与说明文案。 */
  it('每一套都有按钮文案与一句说明', () => {
    const bare = PIE_CHART_PRESETS.filter(
      (preset) => preset.label === '' || (preset.hint ?? '') === '',
    ).map((preset) => preset.id)

    expect(bare).toEqual([])
  })

  /** 校验预设仅包含清单中已定义的顶层键。 */
  it('只写清单里有的顶层键', () => {
    const stray = PIE_CHART_PRESETS.flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !TOP_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(stray).toEqual([])
  })

  /** 校验预设除环心读数外不覆盖其他内容键。 */
  it('只允许有意覆盖中心读数，其余内容键保持不变', () => {
    const leaked = PIE_CHART_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter(
        (key) => key !== 'centerText' && key in preset.config,
      ).map((key) => `${preset.id}.${key}`),
    )

    expect(leaked).toEqual([])
  })

  /** 校验每套预设均完整声明所有观感键。 */
  it('每一套都把观感键写全，缺一个就会残留上一套的值', () => {
    const missing = PIE_CHART_PRESETS.flatMap((preset) =>
      STYLE_KEYS.filter((key) => !(key in preset.config)).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(missing).toEqual([])
    expect(STYLE_KEYS.length).toBeGreaterThan(0)
  })

  /** 校验预设中枚举字段取值均合法。 */
  it('枚举取值都在该字段的选项名单里', () => {
    const stray = PIE_CHART_PRESETS.flatMap((preset) =>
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

  /** 校验预设不硬编码自定义色板。 */
  it('没有一套写死自定义色板，配色因此跟着主题走', () => {
    const overridden = PIE_CHART_PRESETS.filter((preset) => {
      const palette = preset.config.palette
      return !Array.isArray(palette) || palette.length > 0
    }).map((preset) => preset.id)

    expect(overridden).toEqual([])
  })

  /** 校验带环心读数的预设开启图例并关闭扇区标签。 */
  it('带环心读数的那两套关掉扇区标签，名字不写两遍', () => {
    for (const id of ['energy-donut', 'rose-rank']) {
      expect(configOf(id).showLegend).toBe(true)
      expect(configOf(id).showValueLabel).toBe(false)
    }
  })

  /** 校验仅紧凑环预设关闭图例并在说明中提示影响。 */
  it('只有紧凑环关掉图例，且它的说明里写清了代价', () => {
    const off = PIE_CHART_PRESETS.filter(
      (preset) => preset.config.showLegend !== true,
    )

    expect(off.map((preset) => preset.id)).toEqual(['compact-ring'])
    expect(off[0]?.hint ?? '').toContain('不再显示原因')
  })

  /** 校验占比饼预设为实心样式且关闭环心读数。 */
  it('占比饼是实心的，环心那一档跟着写成不显示', () => {
    expect(configOf('share-pie').chartStyle).toBe('pie')
    expect(configOf('share-pie').centerText).toBe('none')
    expect(configOf('share-pie').showValueLabel).toBe(true)
  })

  /** 校验仅紧凑环预设开启动画并采用较窄环带。 */
  it('紧凑环最窄，四套里只有它开着动画', () => {
    const animated = PIE_CHART_PRESETS.filter(
      (preset) => preset.config.animation === true,
    ).map((preset) => preset.id)

    expect(animated).toEqual(['compact-ring'])
    expect(configOf('compact-ring').innerRadius).toBe(64)
  })

  /** 校验所有环形预设的内半径均小于外半径。 */
  it('每一套的内半径都留得下环带，不会画成宽度为 0', () => {
    const flat = PIE_CHART_PRESETS.filter(
      (preset) =>
        preset.config.chartStyle !== 'pie' &&
        Number(preset.config.innerRadius) >= Number(preset.config.outerRadius),
    ).map((preset) => preset.id)

    expect(flat).toEqual([])
  })
})
