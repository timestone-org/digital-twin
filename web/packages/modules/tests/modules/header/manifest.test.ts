/**
 * @fileoverview 验证页头清单的区域声明、无标题条几何对齐及外观键排除契约。
 */
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/header/manifest'
import { configDefaults } from '../../../src/shared/config'
import {
  CONTAINER_CONFIG_KEY,
  SHOW_TITLE_CONFIG_KEY,
  hasTitleBar,
  resolveContentInset,
} from '../../../src/shared/container'

/** 校验页头清单的基础模块与容器声明。 */
describe('页头清单的声明', () => {
  /** 确认页头固定区域、容器能力及无框渲染配置。 */
  it('钉在页头区域，是容器，且不套卡片框', () => {
    expect(manifest.type).toBe('header')
    expect(manifest.region).toBe('header')
    expect(manifest.isContainer).toBe(true)
    expect(manifest.chrome).toBe('bare')
  })

  /** 确认内容键仅包含容器布局键。 */
  it('套用外观不会改变子节点坐标系', () => {
    expect(manifest.contentKeys).toEqual([CONTAINER_CONFIG_KEY])
  })
})

/** 校验页头清单与容器内容区几何计算的对齐关系。 */
describe('页头清单与容器几何的对齐', () => {
  /** 确认配置架构不含标题与标题条开关字段。 */
  it('没有标题与标题条这两档配置', () => {
    const keys = manifest.configSchema.map((item) => item.key)

    expect(keys).not.toContain('title')
    expect(keys).not.toContain(SHOW_TITLE_CONFIG_KEY)
  })

  /** 确认默认配置不写入标题条开关字段。 */
  it('出厂配置里也不再落标题条开关', () => {
    expect(manifest.defaultConfig?.[SHOW_TITLE_CONFIG_KEY]).toBeUndefined()
  })

  /** 确认顶部内边距计算忽略遗留的标题条开关。 */
  it('内容区只内缩一个内边距，遗留的开关也顶不出那 28px', () => {
    const defaults = configDefaults(manifest.configSchema)

    expect(hasTitleBar(manifest)).toBe(false)
    expect(resolveContentInset(defaults, manifest).top).toBe(8)
    expect(
      resolveContentInset(
        { ...defaults, [SHOW_TITLE_CONFIG_KEY]: true },
        manifest,
      ).top,
    ).toBe(8)
  })
})

/** 校验页头声明排除的标题类外观配置键集合。 */
describe('页头壳不消费的 chrome 键', () => {
  /** 确认不支持列表完整声明全部标题类外观键。 */
  it('逐键声明：整套标题键，边框与四角照常消费', () => {
    expect(manifest.unsupportedChromeKeys).toEqual([
      'showTitle',
      'titleColor',
      'titleAlign',
      'titlePadding',
      'titleGap',
      'titleFontSize',
      'titleFontWeight',
      'titleLetterSpacing',
      'titleBarWidth',
      'titleBarFull',
      'titleBarRadius',
      'titleBarGlow',
      'titleBarColor',
      'titleBarColorAlt',
      'titlePulse',
      'titlePulseDuration',
      'titleRule',
      'titleRuleHeight',
      'titleRuleOpacity',
    ])
  })
})

const shapedHeaders = ['terrace', 'folio', 'horizon']

/** 校验页头轮廓变体与兼容旧配置的表现。 */
describe('页头轮廓与旧配置', () => {
  /** 确认新建默认配置与空配置缺省值各自对应预期轮廓。 */
  it('新节点有悬浮中庭外观，存量空配置仍走原有斜纹', () => {
    expect(manifest.defaultConfig).toMatchObject({
      variant: 'terrace',
      __cardStyle: { corners: false, borderStyle: 'none' },
    })
    expect(configDefaults(manifest.configSchema).variant).toBe('default')
  })

  /** 确认各轮廓预设仅写入对应变体且不覆盖卡片外观与子布局。 */
  it('三种轮廓只写风格，翼台使用内置底图并保留卡片外观和子布局', () => {
    const presets = manifest.configPresets ?? []
    expect(presets.map((preset) => preset.id)).toEqual([
      ...shapedHeaders,
      'podium',
    ])
    for (const id of shapedHeaders) {
      expect(presets.find((preset) => preset.id === id)?.config).toEqual({
        variant: id,
      })
    }
    for (const preset of presets) {
      if (preset.id === 'podium')
        expect(preset.config.bgImage).toContain('--fx-decor-topbg')
      else expect(preset.config).not.toHaveProperty('bgImage')
      expect(preset.config).not.toHaveProperty('__cardStyle')
      expect(preset.config).not.toHaveProperty(CONTAINER_CONFIG_KEY)
    }
  })

  /** 确认次色、表面浓度与旧装饰配置的条件显示范围。 */
  it('次色、表面浓度与旧装饰的可见范围分别对应可用轮廓', () => {
    /**
     * 按键名查找页头配置字段定义。
     * @param key 字段键名
     */
    const field = (key: string) =>
      manifest.configSchema.find((item) => item.key === key)
    expect(field('secondaryAccent')).toMatchObject({
      default: 'var(--accent-secondary)',
      when: { key: 'variant', in: shapedHeaders },
    })
    expect(field('surfaceStrength')).toMatchObject({
      default: 70,
      min: 0,
      max: 100,
      when: { key: 'variant', in: shapedHeaders },
    })
    for (const key of [
      'deco',
      'glowLineInset',
      'glowLineGlow',
      'scan',
      'scanlines',
    ]) {
      const values = field(key)?.when?.in ?? []
      expect(values).toContain('winged')
      for (const id of shapedHeaders) expect(values).not.toContain(id)
    }
  })
})
