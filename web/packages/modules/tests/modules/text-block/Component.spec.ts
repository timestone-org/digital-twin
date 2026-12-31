/**
 * @fileoverview 验证文本块模块的渲染契约，包括分行处理、标题栏、排版夹取、
 * 按需样式注入、溢出与辉光以及默认配置一致性。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/text-block/Component.vue'
import textBlockManifest from '../../../src/modules/text-block/manifest'
import { configDefaults } from '../../../src/shared/config'

/**
 * 挂载文本块组件。
 * @param config 组件配置对象
 */
function render(config: Record<string, unknown> = {}) {
  return mount(Component, { props: { config, values: {} } })
}

/**
 * 读取文本块容器的内联样式字符串。
 * @param config 组件配置对象
 */
function boxStyle(config: Record<string, unknown>): string {
  return render(config).get('.dt-text-block').attributes('style') ?? ''
}

/**
 * 读取文本块渲染出的各行文本。
 * @param config 组件配置对象
 */
function lineTexts(config: Record<string, unknown>): string[] {
  return render(config)
    .findAll('.dt-text-block__line')
    .map((line) => line.element.textContent ?? '')
}

/** 验证文本块的分行与文本更新行为。 */
describe('文本块的分行', () => {
  /** 验证按换行符拆分为多行渲染。 */
  it('按换行逐行渲染', () => {
    expect(lineTexts({ text: '一号线\n二号线\n三号线' })).toEqual([
      '一号线',
      '二号线',
      '三号线',
    ])
  })

  /** 验证 CRLF 换行不会在行尾残留回车符。 */
  it('Windows 粘过来的 CRLF 不在行尾留回车', () => {
    expect(lineTexts({ text: 'a\r\nb\nc' })).toEqual(['a', 'b', 'c'])
  })

  /** 验证空行保留占位字符以维持行高。 */
  it('空行用不换行空格占位，行高不塌陷', () => {
    expect(lineTexts({ text: 'a\n\nb' })).toEqual(['a', '\u00a0', 'b'])
  })

  /** 验证未配置文本时展示默认示例文本。 */
  it('没配文字时渲染清单里的示例文本', () => {
    expect(lineTexts({})).toEqual(['示例文本'])
  })

  /** 验证更新文本配置后视图同步刷新。 */
  it('换了文字内容整块跟着更新', async () => {
    const wrapper = render({ text: '第一版' })
    await wrapper.setProps({ config: { text: '第二版' } })

    expect(wrapper.get('.dt-text-block__line').text()).toBe('第二版')
  })
})

/** 验证文本块标题栏的显隐与内容。 */
describe('文本块的标题栏', () => {
  /** 验证未配置标题时不渲染标题栏。 */
  it('没填标题就不画标题栏', () => {
    expect(render({}).find('.module-title-bar').exists()).toBe(false)
  })

  /** 验证配置标题后渲染对应标题文本。 */
  it('填了标题才画，文字原样上屏', () => {
    const wrapper = render({ title: '机组说明' })

    expect(wrapper.get('.module-title-bar__text').text()).toBe('机组说明')
  })
})

/** 验证文本块的排版属性与边界夹取。 */
describe('文本块的排版', () => {
  /** 验证字号、行高、字重与内边距按配置应用。 */
  it('字号、行高、字重、内边距按配置上屏', () => {
    const style = boxStyle({
      fontSize: 24,
      lineHeight: 2,
      weight: 700,
      padding: 16,
    })

    expect(style).toContain('font-size: 24px')
    expect(style).toContain('line-height: 2')
    expect(style).toContain('font-weight: 700')
    expect(style).toContain('padding: 16px')
  })

  /** 验证越界字号被夹取至允许上限。 */
  it('越界的字号被夹回上限，而不是原样上屏', () => {
    expect(boxStyle({ fontSize: 999 })).toContain('font-size: 120px')
  })

  /** 验证负内边距被夹取为零值。 */
  it('负的内边距被夹成 0，不生成会被浏览器整条丢掉的声明', () => {
    expect(boxStyle({ padding: -5 })).toContain('padding: 0px')
  })

  /** 验证非数字字号回落到默认字号。 */
  it('非数字的字号回落缺省，不产出 NaNpx', () => {
    const style = boxStyle({ fontSize: '很大' })

    expect(style).toContain('font-size: 16px')
    expect(style).not.toContain('NaN')
  })

  /** 验证水平与垂直对齐样式正确应用。 */
  it('对齐落到水平与垂直两处', () => {
    const style = boxStyle({ align: 'right', vAlign: 'bottom' })

    expect(style).toContain('text-align: right')
    expect(style).toContain('justify-content: flex-end')
  })

  /** 验证非法对齐取值回落到默认值。 */
  it('清单里没有的对齐档一律回落，不让脏值挑走一档语义', () => {
    const style = boxStyle({ align: 'justify', vAlign: 'middle' })

    expect(style).toContain('text-align: left')
    expect(style).toContain('justify-content: center')
  })
})

/** 验证文本块缺省不注入内联样式的配置项。 */
describe('文本块「没配就不注入」的那几项', () => {
  /** 验证字间距为零时不注入内联字间距样式。 */
  it('字间距为 0 时不注入，交给样式表的内置字间距', () => {
    expect(boxStyle({})).not.toContain('letter-spacing')
    expect(boxStyle({ letterSpacing: 4 })).toContain('letter-spacing: 4px')
  })

  /** 验证不透明度为默认值时不注入内联样式。 */
  it('不透明度为 1 时不注入，免得凭空建一个层叠上下文', () => {
    expect(boxStyle({})).not.toContain('opacity')
    expect(boxStyle({ opacity: 0.7 })).toContain('opacity: 0.7')
  })

  /** 验证默认字体不注入字体族，指定预设档位时注入对应变量。 */
  it('默认字体不注入 font-family，继承外层正文字体', () => {
    expect(boxStyle({})).not.toContain('font-family')
    expect(boxStyle({ fontFamily: 'display' })).toContain(
      'font-family: var(--font-display)',
    )
    expect(boxStyle({ fontFamily: 'mono' })).toContain(
      'font-family: var(--font-mono)',
    )
  })

  /** 验证自定义字体档位注入用户指定的字体名。 */
  it('自定义档把填的字体名注入 font-family', () => {
    expect(
      boxStyle({ fontFamily: 'custom', fontFamilyCustom: 'Impact' }),
    ).toContain('font-family: Impact')
    expect(
      boxStyle({ fontFamily: 'custom', fontFamilyCustom: 'Source Han Sans' }),
    ).toContain('Source Han Sans')
  })

  /** 验证自定义字体名为空或空白时不注入字体族。 */
  it('自定义档留空（含一串空白）时不注入，回到继承正文', () => {
    expect(boxStyle({ fontFamily: 'custom' })).not.toContain('font-family')
    expect(
      boxStyle({ fontFamily: 'custom', fontFamilyCustom: '   ' }),
    ).not.toContain('font-family')
  })

  /** 验证未选择自定义字体档位时忽略自定义字体名。 */
  it('没选自定义档时填了字体名也不生效', () => {
    expect(
      boxStyle({ fontFamily: 'mono', fontFamilyCustom: 'Comic Sans MS' }),
    ).toContain('font-family: var(--font-mono)')
  })

  /** 验证背景留空时不注入背景样式。 */
  it('背景留空不注入，填了才写', () => {
    expect(boxStyle({})).not.toContain('background')
    expect(boxStyle({ background: 'var(--surface-panel)' })).toContain(
      'background: var(--surface-panel)',
    )
  })
})

/** 验证文本块的溢出模式、辉光、柔化与默认配置一致性。 */
describe('文本块的溢出与辉光', () => {
  /** 验证默认裁剪与滚动溢出模式的样式。 */
  it('缺省硬裁，滚动档才给滚动条', () => {
    expect(boxStyle({})).toContain('overflow: hidden')
    expect(boxStyle({ overflow: 'scroll' })).toContain('overflow: auto')
  })

  /** 验证省略号溢出模式保留纵向裁剪并添加对应样式类。 */
  it('省略号档仍然纵向裁剪，横向截断由行自己做', () => {
    const wrapper = render({ overflow: 'ellipsis' })

    expect(wrapper.get('.dt-text-block').classes()).toContain(
      'dt-text-block--ellipsis',
    )
    expect(wrapper.get('.dt-text-block').attributes('style')).toContain(
      'overflow: hidden',
    )
  })

  /** 验证辉光开关控制辉光样式类。 */
  it('辉光是一个类，颜色跟着文字走', () => {
    expect(render({}).get('.dt-text-block').classes()).not.toContain(
      'dt-text-block--glow',
    )
    expect(render({ glow: true }).get('.dt-text-block').classes()).toContain(
      'dt-text-block--glow',
    )
  })

  /** 验证辉光半径按配置应用并夹取在有效范围内。 */
  it('辉光半径按配置上屏，越界先夹回区间', () => {
    expect(boxStyle({ glow: true, glowRadius: 24 })).toContain(
      '--dt-text-glow-radius: 24px',
    )
    expect(boxStyle({ glow: true, glowRadius: 999 })).toContain(
      '--dt-text-glow-radius: 40px',
    )
    expect(boxStyle({ glow: true, glowRadius: -5 })).toContain(
      '--dt-text-glow-radius: 0px',
    )
  })

  /** 验证未配置辉光半径时使用默认半径。 */
  it('没配半径时与样式表里的兜底同值，存量辉光的观感不变', () => {
    expect(boxStyle({ glow: true })).toContain('--dt-text-glow-radius: 10px')
    expect(boxStyle({ glow: true, glowRadius: 10 })).toBe(
      boxStyle({ glow: true }),
    )
  })

  /** 验证关闭辉光时不注入辉光半径属性。 */
  it('辉光关着时不注入半径，免得留一个没人用的自定义属性', () => {
    expect(boxStyle({ glowRadius: 24 })).not.toContain('--dt-text-glow-radius')
  })

  /** 验证柔化半径在非正值时不生效，正值被夹取至上限。 */
  it('柔化半径为零时保留原生字形，正值夹到清单上限', () => {
    expect(boxStyle({ softness: 0 })).not.toContain('filter:')
    expect(boxStyle({ softness: -1 })).not.toContain('filter:')
    expect(boxStyle({ softness: 0.8 })).toContain('filter: blur(0.8px)')
    expect(boxStyle({ softness: 9 })).toContain('filter: blur(2px)')
  })

  /** 验证空配置与展开后的清单默认配置渲染结果一致。 */
  it('空配置与清单缺省摊出来的配置渲染逐字相同', () => {
    const fromEmpty = render({}).html()
    const fromDefaults = render(configDefaults(textBlockManifest.configSchema))

    expect(fromDefaults.html()).toBe(fromEmpty)
  })
})
