/**
 * @fileoverview 验证页脚模块清单的区域声明、容器几何、预览配置与异步组件契约。
 */
import { describe, expect, it, vi } from 'vitest'

import manifest from '../../../src/modules/footer/manifest'
import { configDefaults } from '../../../src/shared/config'
import {
  CONTAINER_CONFIG_KEY,
  SHOW_TITLE_CONFIG_KEY,
  hasTitleBar,
  resolveContentInset,
} from '../../../src/shared/container'

/**
 * 按键名查找页脚配置字段定义。
 * @param key 配置字段键名
 */
function field(key: string) {
  return manifest.configSchema.find((item) => item.key === key)
}

/** 校验页脚清单的基础属性、尺寸与默认值完整性。 */
describe('页脚清单的声明', () => {
  /** 校验页脚归属页脚区域并声明为裸容器。 */
  it('钉在页脚区域，是容器，且不套卡片框', () => {
    expect(manifest.type).toBe('footer')
    expect(manifest.region).toBe('footer')
    expect(manifest.isContainer).toBe(true)
    expect(manifest.chrome).toBe('bare')
  })

  /** 校验页脚默认尺寸与最小尺寸约束。 */
  it('初始尺寸是整宽的一条，且给了缩放下限', () => {
    expect(manifest.defaultSize).toEqual({
      width: 1920,
      height: 72,
      minWidth: 240,
      minHeight: 40,
    })
  })

  /** 校验页脚自身不声明数据绑定槽位。 */
  it('自己不取数——版权与状态灯都是各自绑点的子节点', () => {
    expect(manifest.bindings).toEqual([])
  })

  /** 校验页脚内容键仅包含容器布局键。 */
  it('套用外观不会改变子节点坐标系', () => {
    expect(manifest.contentKeys).toEqual([CONTAINER_CONFIG_KEY])
  })

  /** 校验全部配置字段均提供默认值。 */
  it('每个配置字段都有缺省，摊得出一份完整配置', () => {
    const missing = manifest.configSchema
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual([])
  })
})

/** 校验页脚清单配置与容器内缩几何规则的一致性。 */
describe('页脚清单与容器几何的对齐', () => {
  /** 校验无标题条时顶部内容内缩仅包含内边距。 */
  it('没有标题条这一档，内容区因此只内缩一个内边距', () => {
    const defaults = configDefaults(manifest.configSchema)

    expect(defaults[SHOW_TITLE_CONFIG_KEY]).toBeUndefined()
    expect(hasTitleBar(manifest)).toBe(false)
    expect(resolveContentInset(defaults, manifest).top).toBe(8)
  })

  /** 校验内部布局默认值为完整对象字面量。 */
  it('内部布局的缺省是整块写死的，不从子字段拼', () => {
    expect(field(CONTAINER_CONFIG_KEY)?.default).toEqual({ pad: 8 })
  })

  /** 校验内边距字段范围与容器几何规则一致。 */
  it('内边距的可配范围与容器几何一致', () => {
    const pad = field(CONTAINER_CONFIG_KEY)?.fields?.[0]

    expect(pad).toMatchObject({ key: 'pad', min: 0, max: 64, default: 8 })
  })
})

/** 校验页脚预览配置与默认配置保持一致。 */
describe('页脚清单的设计态预览', () => {
  /** 校验预览配置不引入偏离默认值的字段。 */
  it('预览不提任何与缺省不一致的键——刚拖进画布与保存后必须长得一样', () => {
    const defaults = configDefaults(manifest.configSchema)
    const drift = Object.entries(manifest.preview?.config ?? {}).filter(
      ([key, value]) => defaults[key] !== value,
    )

    expect(drift).toEqual([])
  })

  /** 校验合并预览配置后内容区内缩保持不变。 */
  it('预览铺过一遍之后内容区内缩不变，子节点不会被顶下去', () => {
    const dragged = {
      ...configDefaults(manifest.configSchema),
      ...(manifest.preview?.config ?? {}),
    }

    expect(resolveContentInset(dragged, manifest).top).toBe(8)
  })
})

/** 校验页脚观感配置项的单一控制语义与默认值。 */
describe('页脚可配观感的声明', () => {
  /** 校验分隔线与扫光均采用单一数值字段控制。 */
  it('分隔线与扫光各只有一个旋钮，没有另一半的显隐开关', () => {
    expect(field('showDivider')).toBeUndefined()
    expect(field('showSweep')).toBeUndefined()
    expect(field('dividerWidth')).toMatchObject({
      default: 1,
      min: 0,
      max: 8,
      step: 1,
    })
    expect(field('sweepOpacity')).toMatchObject({
      default: 0.6,
      min: 0,
      max: 1,
      step: 0.05,
    })
  })

  /** 校验点阵底纹开关默认关闭。 */
  it('点阵缺省是关的——页脚一直没有底纹，存量不能凭空多一层', () => {
    expect(field('showDotGrid')?.default).toBe(false)
  })

  /** 校验背景底图使用图片类型且默认留空。 */
  it('背景底图走素材库那一档，缺省留空', () => {
    expect(field('backgroundImage')).toMatchObject({
      type: 'image',
      default: '',
    })
  })
})

/** 校验页脚声明的不支持外壳样式键列表。 */
describe('页脚壳不消费的 chrome 键', () => {
  /** 校验不支持的外壳样式键完整覆盖全部标题配置项。 */
  it('逐键声明：整套标题键，字体与正文排版照常消费', () => {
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

/** 校验页脚清单按异步方式加载渲染组件。 */
describe('页脚清单的渲染组件', () => {
  /** 校验清单组件加载器可异步解析出默认导出组件。 */
  it('渲染组件是异步装载的，清单本身不把它拽进首屏包体', async () => {
    const loaded = await vi.waitFor(() => manifest.component())

    expect(loaded.default).toBeDefined()
  })
})
