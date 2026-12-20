/**
 * @fileoverview 验证文本块模块清单的声明、配置字段取值范围、异步组件加载
 * 与正文控件配置。
 */
import { describe, expect, it, vi } from 'vitest'

import manifest from '../../../src/modules/text-block/manifest'

/**
 * 按键名查找文本块清单中的配置字段。
 * @param key 配置字段键名
 */
function field(key: string) {
  return manifest.configSchema.find((item) => item.key === key)
}

/**
 * 读取指定配置字段的全部枚举取值。
 * @param key 配置字段键名
 */
function optionValues(key: string): unknown[] {
  return (field(key)?.options ?? []).map((option) => option.value)
}

/** 验证文本块清单的基础元数据声明。 */
describe('文本块清单的声明', () => {
  /** 验证模块归类为非容器装饰模块。 */
  it('是装饰模块：不套卡片框、不是容器、不钉区域', () => {
    expect(manifest.type).toBe('text-block')
    expect(manifest.category).toBe('装饰')
    expect(manifest.chrome).toBe('bare')
    expect(manifest.isContainer).toBeUndefined()
    expect(manifest.region).toBeUndefined()
  })

  /** 验证点击交互由宿主接管且模块不自行上抛事件。 */
  it('整块可点交给宿主，模块自己不上抛联动事件', () => {
    expect(manifest.hostClickable).toBe(true)
    expect(manifest.emitsInteractions).toBeUndefined()
  })

  /** 验证模块未声明数据绑定槽。 */
  it('自己不取数——要显示读数得用读数类模块', () => {
    expect(manifest.bindings).toEqual([])
  })

  /** 验证内容键包含标题与正文。 */
  it('套用外观不会覆盖标题与正文', () => {
    expect(manifest.contentKeys).toEqual(['title', 'text'])
  })

  /** 验证所有配置字段均提供默认值。 */
  it('每个配置字段都有缺省，摊得出一份完整配置', () => {
    const missing = manifest.configSchema
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual([])
  })
})

/** 验证文本块清单各配置字段的枚举与数值范围。 */
describe('文本块清单的取值范围', () => {
  /** 验证水平与垂直对齐选项集合。 */
  it('三档对齐与组件的白名单逐一对上', () => {
    expect(optionValues('align')).toEqual(['left', 'center', 'right'])
    expect(optionValues('vAlign')).toEqual(['top', 'center', 'bottom'])
  })

  /** 验证字体选项包含内置档位与自定义档位。 */
  it('字体三档不引入额外资源，第四档把字体名交给用户自己填', () => {
    expect(optionValues('fontFamily')).toEqual([
      'sans',
      'display',
      'mono',
      'custom',
    ])
  })

  /** 验证自定义字体名字段仅在选择自定义档位时显示。 */
  it('自定义字体名只在选了自定义那一档时才露出来', () => {
    expect(field('fontFamilyCustom')).toMatchObject({
      type: 'string',
      default: '',
      when: { key: 'fontFamily', in: ['custom'] },
    })
  })

  /** 验证辉光半径范围及显示条件。 */
  it('辉光半径的范围就是组件的夹取区间，且只在辉光开着时露出来', () => {
    expect(field('glowRadius')).toMatchObject({
      default: 10,
      min: 0,
      max: 40,
      when: { key: 'glow', in: [true] },
    })
  })

  /** 验证溢出选项集合。 */
  it('溢出三档：裁剪、滚动、逐行省略号', () => {
    expect(optionValues('overflow')).toEqual(['hidden', 'scroll', 'ellipsis'])
  })

  /** 验证字号与行高默认值和范围。 */
  it('字号与行高的范围就是组件的夹取区间', () => {
    expect(field('fontSize')).toMatchObject({ default: 16, min: 8, max: 120 })
    expect(field('lineHeight')).toMatchObject({ default: 1.4, min: 1, max: 3 })
  })

  /** 验证字重、内边距与不透明度默认值和范围。 */
  it('字重、内边距、不透明度的范围也与组件一致', () => {
    expect(field('weight')).toMatchObject({ default: 400, min: 100, max: 900 })
    expect(field('padding')).toMatchObject({ default: 8, min: 0, max: 48 })
    expect(field('opacity')).toMatchObject({ default: 1, min: 0, max: 1 })
  })

  /** 验证正文默认值为示例文本。 */
  it('文字缺省与组件里的兜底同值，脱开运行时也看得到示例文本', () => {
    expect(field('text')?.default).toBe('示例文本')
  })

  /** 验证不透明度帮助文案说明取值范围为 0 到 1。 */
  it('不透明度的 help 写明量纲是 0–1', () => {
    expect(field('opacity')?.help).toContain('0–1')
  })

  /** 验证字间距帮助文案说明零值与正数语义。 */
  it('字间距的 help 写明 0 是「沿用内置」而不是零字距', () => {
    const help = field('letterSpacing')?.help ?? ''

    expect(help).toContain('0 表示沿用内置字间距')
    expect(help).toContain('正数表示使用指定像素值')
  })
})

/** 验证文本块清单的异步组件加载行为。 */
describe('文本块清单的渲染组件', () => {
  /** 验证组件可通过异步加载函数解析。 */
  it('渲染组件是异步装载的，清单本身不把它拽进首屏包体', async () => {
    const loaded = await vi.waitFor(() => manifest.component())

    expect(loaded.default).toBeDefined()
  })
})

/** 验证文本块正文配置控件的类型与说明。 */
describe('文本块的正文控件', () => {
  /** 验证正文字段为多行文本域并保留默认值和帮助文案。 */
  it('text 字段是 textarea 档，缺省与帮助文案原样保留', () => {
    const text = field('text')

    expect(text?.type).toBe('textarea')
    expect(text?.default).toBe('示例文本')
    expect(text?.help).toContain('换行')
  })
})
