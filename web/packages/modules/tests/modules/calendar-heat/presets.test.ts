/**
 * @fileoverview 验证日历热力预设集合的标识唯一性、观感键完整性、内容键隔离及枚举与参数合法性契约。
 */
import { styleKeysOf, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/calendar-heat/manifest'
import { CALENDAR_HEAT_PRESETS } from '../../../src/modules/calendar-heat/presets'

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
  return CALENDAR_HEAT_PRESETS.find((preset) => preset.id === id)?.config ?? {}
}

/** 验证四套日历热力预设的结构完整性、隔离性与参数取值。 */
describe('日历热力的四套预设', () => {
  /** 验证预设标识集合与顺序固定。 */
  it('id 集合恰是写死的这四个，顺序即面板上的排布', () => {
    expect(CALENDAR_HEAT_PRESETS.map((preset) => preset.id)).toEqual([
      'year-calendar',
      'month-matrix',
      'deviation-scan',
      'dense-year',
    ])
  })

  /** 验证每套预设均具备非空文案与说明。 */
  it('每一套都有按钮文案与一句说明', () => {
    const bare = CALENDAR_HEAT_PRESETS.filter(
      (preset) => preset.label === '' || (preset.hint ?? '') === '',
    ).map((preset) => preset.id)

    expect(bare).toEqual([])
  })

  /** 验证预设仅使用清单已声明的顶层键。 */
  it('只写清单里有的顶层键', () => {
    const stray = CALENDAR_HEAT_PRESETS.flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !TOP_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(stray).toEqual([])
  })

  /** 验证预设不包含任何内容键。 */
  it('内容键一个都不写，否则套预设会把用户配好的指标与时区抹掉', () => {
    const leaked = CALENDAR_HEAT_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter((key) => key in preset.config).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(leaked).toEqual([])
  })

  /** 验证每套预设完整覆盖全部观感键。 */
  it('每一套都把观感键写全，缺一个就会残留上一套的值', () => {
    const missing = CALENDAR_HEAT_PRESETS.flatMap((preset) =>
      STYLE_KEYS.filter((key) => !(key in preset.config)).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(missing).toEqual([])
    expect(STYLE_KEYS.length).toBeGreaterThan(0)
  })

  /** 验证预设中枚举字段值均位于合法选项内。 */
  it('枚举取值都在该字段的选项名单里', () => {
    const stray = CALENDAR_HEAT_PRESETS.flatMap((preset) =>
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

  /** 验证仅月矩阵预设采用矩阵布局。 */
  it('只有一套换了铺法，其余三套都是日历', () => {
    const matrix = CALENDAR_HEAT_PRESETS.filter(
      (preset) => preset.config.chartStyle === 'matrix',
    ).map((preset) => preset.id)

    expect(matrix).toEqual(['month-matrix'])
  })

  /** 验证仅偏差扫描预设采用发散色阶并附带适用说明。 */
  it('只有偏差扫描用发散色阶，且说明里写清了它的适用面', () => {
    const diverging = CALENDAR_HEAT_PRESETS.filter(
      (preset) => preset.config.colorScale === 'diverging',
    )

    expect(diverging.map((preset) => preset.id)).toEqual(['deviation-scan'])
    expect(diverging[0]?.hint ?? '').toContain('双向指标')
  })

  /** 验证紧凑年历预设将格缝置零且开启过渡动画。 */
  it('紧凑年历把格缝收成 0，四套里只有它开着动画', () => {
    const animated = CALENDAR_HEAT_PRESETS.filter(
      (preset) => preset.config.animation === true,
    ).map((preset) => preset.id)

    expect(animated).toEqual(['dense-year'])
    expect(configOf('dense-year').cellGap).toBe(0)
  })

  /** 验证各预设格缝值均处于允许范围内。 */
  it('每一套的格缝都在可配区间里，不会被渲染侧夹回去', () => {
    const outside = CALENDAR_HEAT_PRESETS.filter((preset) => {
      const gap = Number(preset.config.cellGap)
      return !Number.isFinite(gap) || gap < 0 || gap > 6
    }).map((preset) => preset.id)

    expect(outside).toEqual([])
  })

  /** 验证四套预设均启用提示框。 */
  it('四套都开着提示框：日历上一格就是一个像素块，日期只能靠它认', () => {
    const off = CALENDAR_HEAT_PRESETS.filter(
      (preset) => preset.config.showTooltip !== true,
    ).map((preset) => preset.id)

    expect(off).toEqual([])
  })
})
