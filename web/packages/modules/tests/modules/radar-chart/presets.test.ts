/**
 * @fileoverview 校验多维雷达外观预设的标识、观感键完整性、内容键隔离及取值范围约束。
 */
import { styleKeysOf, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/radar-chart/manifest'
import {
  RADAR_AREA_OPACITY_MAX,
  RADAR_SPLIT_MAX,
  RADAR_SPLIT_MIN,
} from '../../../src/modules/radar-chart/options'
import { RADAR_CHART_PRESETS } from '../../../src/modules/radar-chart/presets'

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
  return RADAR_CHART_PRESETS.find((preset) => preset.id === id)?.config ?? {}
}

/** 多维雷达预设完整性与取值范围测试。 */
describe('多维雷达的四套预设', () => {
  /** 校验预设标识集合及排列顺序。 */
  it('id 集合恰是写死的这四个，顺序即面板上的排布', () => {
    expect(RADAR_CHART_PRESETS.map((preset) => preset.id)).toEqual([
      'green-factory',
      'group-compare',
      'outline-clean',
      'compact-radar',
    ])
  })

  /** 校验每套预设均具备标签与说明文案。 */
  it('每一套都有按钮文案与一句说明', () => {
    const bare = RADAR_CHART_PRESETS.filter(
      (preset) => preset.label === '' || (preset.hint ?? '') === '',
    ).map((preset) => preset.id)

    expect(bare).toEqual([])
  })

  /** 校验预设仅包含清单中已定义的顶层键。 */
  it('只写清单里有的顶层键', () => {
    const stray = RADAR_CHART_PRESETS.flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !TOP_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(stray).toEqual([])
  })

  /** 校验预设不覆盖任何内容键。 */
  it('内容键一个都不写，否则套预设会把用户配好的指标抹掉', () => {
    const leaked = RADAR_CHART_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter((key) => key in preset.config).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(leaked).toEqual([])
  })

  /** 校验每套预设均完整声明所有观感键。 */
  it('每一套都把观感键写全，缺一个就会残留上一套的值', () => {
    const missing = RADAR_CHART_PRESETS.flatMap((preset) =>
      STYLE_KEYS.filter((key) => !(key in preset.config)).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(missing).toEqual([])
    expect(STYLE_KEYS.length).toBeGreaterThan(0)
  })

  /** 校验描边样式预设仍显式声明填充浓度。 */
  it('描边那两套也把填充浓度写全：不写就残留上一套的浓度', () => {
    for (const id of ['outline-clean', 'compact-radar']) {
      expect(configOf(id).chartStyle).toBe('line')
      expect(typeof configOf(id).areaOpacity).toBe('number')
    }
  })

  /** 校验预设中枚举字段取值均合法。 */
  it('枚举取值都在该字段的选项名单里', () => {
    const stray = RADAR_CHART_PRESETS.flatMap((preset) =>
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
    const overridden = RADAR_CHART_PRESETS.filter((preset) => {
      const palette = preset.config.palette
      return !Array.isArray(palette) || palette.length > 0
    }).map((preset) => preset.id)

    expect(overridden).toEqual([])
  })

  /** 校验预设的填充浓度与环数均位于合法区间内。 */
  it('每一套的浓度与环数都落在可配区间里', () => {
    const outOfRange = RADAR_CHART_PRESETS.filter((preset) => {
      const opacity = Number(preset.config.areaOpacity)
      const split = Number(preset.config.splitCount)
      return (
        opacity > RADAR_AREA_OPACITY_MAX ||
        split < RADAR_SPLIT_MIN ||
        split > RADAR_SPLIT_MAX
      )
    }).map((preset) => preset.id)

    expect(outOfRange).toEqual([])
  })

  /** 校验双组对比预设使用更低填充浓度。 */
  it('双组对比那一套把面调得比单组那一套淡：叠着才分得出谁压着谁', () => {
    expect(Number(configOf('group-compare').areaOpacity)).toBeLessThan(
      Number(configOf('green-factory').areaOpacity),
    )
    expect(configOf('group-compare').chartStyle).toBe('area')
  })

  /** 校验仅净描边预设开启顶点数值标签。 */
  it('只有净描边那一套开着顶点标签：不铺面时才摆得下数字', () => {
    const labelled = RADAR_CHART_PRESETS.filter(
      (preset) => preset.config.showValueLabel === true,
    ).map((preset) => preset.id)

    expect(labelled).toEqual(['outline-clean'])
    expect(configOf('outline-clean').shape).toBe('circle')
  })

  /** 校验仅紧凑轮预设关闭图例并在说明中提示影响。 */
  it('只有紧凑轮关掉图例，且它的说明里写清了代价', () => {
    const off = RADAR_CHART_PRESETS.filter(
      (preset) => preset.config.showLegend !== true,
    )

    expect(off.map((preset) => preset.id)).toEqual(['compact-radar'])
    expect(off[0]?.hint ?? '').toContain('不再显示原因')
  })

  /** 校验仅紧凑轮预设开启动画并使用最少环数。 */
  it('紧凑轮环数最少，四套里只有它开着动画', () => {
    const animated = RADAR_CHART_PRESETS.filter(
      (preset) => preset.config.animation === true,
    ).map((preset) => preset.id)

    expect(animated).toEqual(['compact-radar'])
    expect(configOf('compact-radar').splitCount).toBe(RADAR_SPLIT_MIN + 2)
  })

  /** 校验四套预设均开启提示框。 */
  it('四套都开着提示框：关掉图例的那一套只剩它能报读数', () => {
    const off = RADAR_CHART_PRESETS.filter(
      (preset) => preset.config.showTooltip !== true,
    ).map((preset) => preset.id)

    expect(off).toEqual([])
  })
})
