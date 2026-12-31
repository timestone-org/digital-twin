/**
 * @fileoverview 验证操作按钮模块清单的声明语义、图标合法性、字段条件约束与预设完整性。
 */
import { isIconName } from '@dt/ui'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/action-button/manifest'
import { BUTTON_ICONS } from '../../../src/modules/action-button/options'

/**
 * 按配置键查找按钮清单中的字段定义。
 * @param key 配置字段键名
 */
function field(key: string) {
  return manifest.configSchema.find((item) => item.key === key)
}

/**
 * 提取指定配置字段的可选值列表。
 * @param key 配置字段键名
 */
function optionValues(key: string): unknown[] {
  return (field(key)?.options ?? []).map((option) => option.value)
}

const CONFIG_KEYS = new Set(manifest.configSchema.map((item) => item.key)) // 按钮清单配置字段键集合

/** 按钮清单基础声明契约。 */
describe('按钮清单的声明', () => {
  /** 验证按钮声明为裸框且不可配置外壳的控件模块。 */
  it('是控件模块：不套卡片框，也不许再配一层平台外观', () => {
    expect(manifest.type).toBe('action-button')
    expect(manifest.category).toBe('控件')
    expect(manifest.chrome).toBe('bare')
    expect(manifest.chromeConfigurable).toBe(false)
  })

  /** 验证按钮由自身上抛交互事件且不启用整块宿主点击兜底。 */
  it('自己上抛联动事件，不借整块可点那条兜底', () => {
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBeUndefined()
  })

  /** 验证按钮不声明数据绑定槽及状态显示职责。 */
  it('不取任何数：按钮的语义是「点了做什么」，不是「显示什么」', () => {
    expect(manifest.bindings).toEqual([])
    expect(manifest.ownsStatusDisplay).toBeUndefined()
  })

  /** 验证内容键涵盖文案、图标、提示、联动值与禁用字段。 */
  it('套用外观不会覆盖文案、图标与交互行为', () => {
    expect(manifest.contentKeys).toEqual([
      'text',
      'subText',
      'icon',
      'hint',
      'linkValue',
      'disabled',
    ])
  })

  /** 验证所有配置字段均声明了默认值。 */
  it('每个配置字段都有缺省，摊得出一份完整配置', () => {
    const missing = manifest.configSchema
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual([])
  })

  /** 验证非空图标选项均为已注册图标且首项为空选项。 */
  it('图标选项全部是已登记的名字，空串是「不要图标」那一档', () => {
    const unregistered = BUTTON_ICONS.map((option) => option.value).filter(
      (name) => name !== '' && !isIconName(name),
    )

    expect(unregistered).toEqual([])
    expect(BUTTON_ICONS[0]?.value).toBe('')
  })
})

/** 按钮清单选项枚举与条件显示契约。 */
describe('按钮清单的取值范围', () => {
  /** 验证风格与轮廓字段的可选值与预期档位一致。 */
  it('六档风格与四档轮廓的取值与组件的白名单同源', () => {
    expect(optionValues('variant')).toEqual([
      'solid',
      'soft',
      'outline',
      'ghost',
      'hud',
      'contour',
    ])
    expect(optionValues('shape')).toEqual(['rounded', 'pill', 'sharp', 'cut'])
  })

  /** 验证自定义强调色字段仅在自定义语义色档位下显示。 */
  it('自定义主色只在选了自定义那一档时才露出来', () => {
    expect(field('accent')).toMatchObject({
      when: { key: 'tone', in: ['custom'] },
    })
  })

  /** 验证圆角字段在圆角与切角两种轮廓档位下均显示。 */
  it('圆角那一格在切角档也要露出来——它在那一档是斜边长', () => {
    expect(field('radius')).toMatchObject({
      when: { key: 'shape', in: ['rounded', 'cut'] },
    })
  })

  /** 验证水平与垂直对齐字段仅在按内容尺寸模式下显示。 */
  it('落位只在「按内容」尺寸时才有意义', () => {
    expect(field('align')).toMatchObject({
      when: { key: 'sizing', in: ['auto'] },
    })
    expect(field('vAlign')).toMatchObject({
      when: { key: 'sizing', in: ['auto'] },
    })
  })

  /** 验证图标相关布局字段仅在选中非空图标时显示。 */
  it('没有图标时不显示位置、字号与间距这三个无效字段', () => {
    const enabledIcons = optionValues('icon').filter((value) => value !== '')

    for (const key of ['iconPosition', 'iconSize', 'gap']) {
      expect(field(key)?.when).toEqual({ key: 'icon', in: enabledIcons })
    }
  })

  /** 验证所有字段的条件显示均引用已存在的同级字段键。 */
  it('每条条件显示都指着一个真存在的同级字段', () => {
    const dangling = manifest.configSchema
      .filter((item) => item.when !== undefined)
      .filter((item) => !CONFIG_KEYS.has(item.when?.key ?? ''))
      .map((item) => item.key)

    expect(dangling).toEqual([])
  })
})

/** 按钮外观预设完整性与唯一性契约。 */
describe('按钮的外观预设', () => {
  /** 验证外观预设仅包含清单中已声明的配置键。 */
  it('三套预设都只写清单里有的键', () => {
    const unknown = (manifest.configPresets ?? []).flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !CONFIG_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(unknown).toEqual([])
  })

  /** 验证全部外观预设具有唯一标识。 */
  it('预设的 id 唯一，撤销与断言才认得出是哪一套', () => {
    const ids = (manifest.configPresets ?? []).map((preset) => preset.id)

    expect(new Set(ids).size).toBe(ids.length)
  })
})
