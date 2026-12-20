/**
 * @fileoverview 校验页签栏模块清单的控件契约、出厂页签项、字段取值范围、条件显示与外观预设约束。
 */
import { isIconName } from '@dt/ui'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/nav-tabs/manifest'
import { TABS_ICONS } from '../../../src/modules/nav-tabs/options'

/**
 * 按键名查找顶层配置字段定义。
 * @param key 配置字段键名
 */
function field(key: string) {
  return manifest.configSchema.find((item) => item.key === key)
}

/**
 * 提取指定枚举配置字段的可选值列表。
 * @param key 配置字段键名
 */
function optionValues(key: string): unknown[] {
  return (field(key)?.options ?? []).map((option) => option.value)
}

const CONFIG_KEYS = new Set(manifest.configSchema.map((item) => item.key)) // 清单顶层配置键集合

const ITEM_SCHEMA = field('items')?.itemSchema ?? [] // 页签项行内字段定义

// 出厂默认页签项列表
const DEFAULT_ITEMS = (field('items')?.default ?? []) as Record<
  string,
  unknown
>[]

/** 页签栏模块基础声明校验。 */
describe('页签栏清单的声明', () => {
  /** 校验模块归类为不套平台卡片框的控件。 */
  it('是控件模块：不套卡片框，也不许再配一层平台外观', () => {
    expect(manifest.type).toBe('nav-tabs')
    expect(manifest.category).toBe('控件')
    expect(manifest.chrome).toBe('bare')
    expect(manifest.chromeConfigurable).toBe(false)
  })

  /** 校验模块自行上抛联动事件且不启用整块点击兜底。 */
  it('自己上抛联动事件，不借整块可点那条兜底', () => {
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBeUndefined()
  })

  /** 校验模块仅声明选项点击这一种交互事件。 */
  it('只发「选项点击」：它是带值那一档，也是进场重放互斥组认的那一档', () => {
    expect(manifest.interactionEvents).toEqual(['select'])
  })

  /** 校验模块不声明任何数据绑定或自持状态展示。 */
  it('不取任何数：页签的语义是「切到哪」，不是「显示什么」', () => {
    expect(manifest.bindings).toEqual([])
    expect(manifest.ownsStatusDisplay).toBeUndefined()
  })

  /** 校验内容键仅包含页签表与默认选中项且均存在于配置中。 */
  it('内容键是页签表与默认选中，其余都是观感——套样式时不许动到这两个', () => {
    expect(manifest.contentKeys).toEqual(['items', 'activeIndex'])
    expect(
      (manifest.contentKeys ?? []).filter((key) => !CONFIG_KEYS.has(key)),
    ).toEqual([])
  })

  /** 校验每个顶层配置字段都提供默认值。 */
  it('每个配置字段都有缺省，摊得出一份完整配置', () => {
    const missing = manifest.configSchema
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual([])
  })
})

/** 出厂默认页签项结构与图标合法性校验。 */
describe('出厂的那几格', () => {
  /** 校验出厂默认包含三个页签项。 */
  it('出厂就是三格，空轨道看着像模块坏了', () => {
    expect(DEFAULT_ITEMS).toHaveLength(3)
  })

  /** 校验每个默认页签项均配置联动值。 */
  it('每一格都带联动值，否则第一次试点击静默无反应', () => {
    const silent = DEFAULT_ITEMS.filter((item) => item.emitValue === undefined)

    expect(silent).toEqual([])
  })

  /** 校验页签行内字段集合及行标题键名。 */
  it('行内字段就是文案、联动值、图标与禁用四样', () => {
    expect(ITEM_SCHEMA.map((item) => item.key)).toEqual([
      'label',
      'emitValue',
      'icon',
      'disabled',
    ])
    expect(field('items')?.itemLabelKey).toBe('label')
  })

  /** 校验图标选项均已在图标库注册且首项为空值。 */
  it('图标选项全部是已登记的名字，空串是「不要图标」那一档', () => {
    const unregistered = TABS_ICONS.map((option) => option.value).filter(
      (name) => name !== '' && !isIconName(name),
    )

    expect(unregistered).toEqual([])
    expect(TABS_ICONS[0]?.value).toBe('')
  })
})

/** 配置项取值范围与条件显示规则校验。 */
describe('页签栏清单的取值范围', () => {
  /** 校验风格与轮廓枚举取值列表。 */
  it('五档风格与四档轮廓的取值与组件的白名单同源', () => {
    expect(optionValues('variant')).toEqual([
      'track',
      'underline',
      'solid',
      'hud',
      'plain',
      'gradient',
    ])
    expect(optionValues('shape')).toEqual(['rounded', 'pill', 'sharp', 'cut'])
  })

  /** 校验默认选中索引上限与页签数量上限一致。 */
  it('默认选中的上界与页签数的上界同值，配得出来的都是真格', () => {
    expect(field('activeIndex')?.max).toBe(field('items')?.maxItems)
  })

  /** 校验自定义主色仅在自定义色调档位下显示。 */
  it('自定义主色只在选了自定义那一档时才露出来', () => {
    expect(field('accent')).toMatchObject({
      when: { key: 'tone', in: ['custom'] },
    })
  })

  /** 校验每格圆角在圆角与切角轮廓下均显示。 */
  it('每格圆角在切角档也要露出来——它在那一档是斜边长', () => {
    expect(field('itemRadius')).toMatchObject({
      when: { key: 'shape', in: ['rounded', 'cut'] },
    })
  })

  /** 校验对齐配置仅在按内容尺寸模式下显示。 */
  it('落位只在「按内容」尺寸时才有意义', () => {
    expect(field('align')).toMatchObject({
      when: { key: 'sizing', in: ['auto'] },
    })
    expect(field('vAlign')).toMatchObject({
      when: { key: 'sizing', in: ['auto'] },
    })
  })

  /** 校验所有条件显示规则均引用有效的同级字段。 */
  it('每条条件显示都指着一个真存在的同级字段', () => {
    const dangling = manifest.configSchema
      .filter((item) => item.when !== undefined)
      .filter((item) => !CONFIG_KEYS.has(item.when?.key ?? ''))
      .map((item) => item.key)

    expect(dangling).toEqual([])
  })
})

/** 页签栏外观预设有效性校验。 */
describe('页签栏的外观预设', () => {
  /** 校验所有预设只引用清单中存在的配置键。 */
  it('四套预设都只写清单里有的键', () => {
    const unknown = (manifest.configPresets ?? []).flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !CONFIG_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(unknown).toEqual([])
  })

  /** 校验所有预设均不覆盖内容键。 */
  it('预设只写观感、不碰页签表与默认选中', () => {
    const content = new Set(manifest.contentKeys ?? [])
    const touched = (manifest.configPresets ?? []).flatMap((preset) =>
      Object.keys(preset.config).filter((key) => content.has(key)),
    )

    expect(touched).toEqual([])
  })

  /** 校验各预设标识唯一。 */
  it('预设的 id 唯一，撤销与断言才认得出是哪一套', () => {
    const ids = (manifest.configPresets ?? []).map((preset) => preset.id)

    expect(new Set(ids).size).toBe(ids.length)
  })
})

/** 校验格间分隔线仅在支持分隔线的轮廓下显示。 */
it('切角会裁掉格间分隔线，限定支持分隔线的轮廓', () => {
  expect(field('divider')?.when).toEqual({
    key: 'shape',
    in: ['rounded', 'pill', 'sharp'],
  })
})
