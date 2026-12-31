/**
 * @fileoverview 验证数据表格预设配置的键完整性、内容边界与枚举取值契约。
 */
import { styleKeysOf, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/data-table/manifest'
import { DATA_TABLE_PRESETS } from '../../../src/modules/data-table/presets'

const SCHEMA = manifest.configSchema // 表格配置清单
const TOP_KEYS = new Set(SCHEMA.map((item) => item.key)) // 顶层合法配置键集合
const CONTENT_KEYS = manifest.contentKeys ?? [] // 内容边界键列表
const SEMANTIC_PRESET_KEYS = ['maxRows'] as const // 允许预设覆盖的语义键
const STYLE_KEYS = styleKeysOf(manifest) // 每套预设需完整声明的外观键

/**
 * 提取枚举配置字段的选项值列表。
 * @param target 目标配置字段定义
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/**
 * 按预设标识读取其配置对象。
 * @param id 预设标识
 */
function configOf(id: string): Record<string, unknown> {
  return DATA_TABLE_PRESETS.find((preset) => preset.id === id)?.config ?? {}
}

/** 校验四套数据表格预设的结构、边界与取值。 */
describe('数据表格的四套预设', () => {
  /** 校验预设标识集合及排列顺序。 */
  it('id 集合恰是写死的这四个，顺序即面板上的排布', () => {
    expect(DATA_TABLE_PRESETS.map((preset) => preset.id)).toEqual([
      'dense-matrix',
      'ledger',
      'wall-board',
      'top-ten',
    ])
  })

  /** 校验每套预设均具备标签与说明文案。 */
  it('每一套都有按钮文案与一句说明', () => {
    const bare = DATA_TABLE_PRESETS.filter(
      (preset) => preset.label === '' || (preset.hint ?? '') === '',
    ).map((preset) => preset.id)

    expect(bare).toEqual([])
  })

  /** 校验预设仅包含清单中声明的顶层键。 */
  it('只写清单里有的顶层键', () => {
    const stray = DATA_TABLE_PRESETS.flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !TOP_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(stray).toEqual([])
  })

  /** 校验预设仅覆盖允许的语义内容键。 */
  it('内容键仅允许明确的截行模板覆盖', () => {
    const semantic = new Set<string>(SEMANTIC_PRESET_KEYS)
    const leaked = DATA_TABLE_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter(
        (key) => key in preset.config && !semantic.has(key),
      ).map((key) => `${preset.id}.${key}`),
    )

    expect(leaked).toEqual([])
    expect(
      DATA_TABLE_PRESETS.flatMap((preset) =>
        SEMANTIC_PRESET_KEYS.filter((key) => !(key in preset.config)).map(
          (key) => `${preset.id}.${key}`,
        ),
      ),
    ).toEqual([])
  })

  /** 校验每套预设均完整声明全部外观键。 */
  it('每一套都把观感键写全，缺一个就会残留上一套的值', () => {
    const missing = DATA_TABLE_PRESETS.flatMap((preset) =>
      STYLE_KEYS.filter((key) => !(key in preset.config)).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(missing).toEqual([])
    expect(STYLE_KEYS.length).toBeGreaterThan(0)
  })

  /** 校验预设中枚举取值均位于合法选项名单中。 */
  it('枚举取值都在该字段的选项名单里', () => {
    const stray = DATA_TABLE_PRESETS.flatMap((preset) =>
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

  /** 校验所有预设均未写死读数颜色。 */
  it('没有一套写死读数颜色，配色因此跟着主题走', () => {
    const painted = DATA_TABLE_PRESETS.filter(
      (preset) => preset.config.valueColor !== '',
    ).map((preset) => preset.id)

    expect(painted).toEqual([])
  })

  /** 校验所有预设均显式关闭千分位格式。 */
  it('四套都显式关闭千分位，切换预设不会残留旧格式', () => {
    expect(DATA_TABLE_PRESETS.map((preset) => preset.config.grouping)).toEqual([
      false,
      false,
      false,
      false,
    ])
  })

  /** 校验仅前十行预设启用行数截断并在说明中提示。 */
  it('四套里只有前十行截行，且它的说明里写清了代价', () => {
    const capped = DATA_TABLE_PRESETS.filter(
      (preset) => preset.config.maxRows !== 0,
    )

    expect(capped.map((preset) => preset.id)).toEqual(['top-ten'])
    expect(capped[0]?.hint).toContain('不参与渲染')
  })

  /** 校验大屏看板预设采用最大读数字号。 */
  it('大屏看板是四套里字号最大的一套', () => {
    const sizes = DATA_TABLE_PRESETS.map((preset) =>
      Number(preset.config.valueSize),
    )

    expect(Math.max(...sizes)).toBe(Number(configOf('wall-board').valueSize))
  })

  /** 校验台账清单预设启用双向网格线并关闭斑马纹。 */
  it('台账清单靠线分格，因此关掉斑马纹', () => {
    expect(configOf('ledger').gridLines).toBe('both')
    expect(configOf('ledger').striped).toBe(false)
  })

  /** 校验仅大屏看板预设关闭固定表头。 */
  it('行少的那一套不钉表头，其余三套都钉', () => {
    const loose = DATA_TABLE_PRESETS.filter(
      (preset) => preset.config.headerSticky === false,
    ).map((preset) => preset.id)

    expect(loose).toEqual(['wall-board'])
  })

  /** 校验全部预设均默认显示表头。 */
  it('四套都留着表头：关掉之后没有一处写着这几列各是什么', () => {
    const hidden = DATA_TABLE_PRESETS.filter(
      (preset) => preset.config.showHeader !== true,
    ).map((preset) => preset.id)

    expect(hidden).toEqual([])
  })
})
