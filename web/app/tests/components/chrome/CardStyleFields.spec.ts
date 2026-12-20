/** @fileoverview 卡片外观字段组契约测试，覆盖无操作零写入、分组折叠、写值语义、标题内边距、外观风格、字段覆盖面、模块适配与帮助气泡。 */
import {
  DtColorInput,
  DtHelpTip,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import CardStyleFields from '@/components/chrome/CardStyleFields.vue'
import type { CardFieldContext } from '@/features/dashboard/cardStyleFields'

/**
 * 挂载卡片外观字段组组件。
 * @param modelValue 当前样式配置对象
 * @param context 可选的模块级适配上下文
 */
function mountFields(
  modelValue: Record<string, unknown> = {},
  context?: CardFieldContext,
) {
  return mount(CardStyleFields, {
    props: context === undefined ? { modelValue } : { modelValue, context },
  })
}

/**
 * 构造模块级适配上下文测试数据。
 * @param over 需要覆盖的上下文字段
 */
function contextOf(over: Partial<CardFieldContext> = {}): CardFieldContext {
  return {
    chrome: 'card',
    unsupportedKeys: new Set<string>(),
    effective: {},
    ...over,
  }
}

/** 卡片外观字段组挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 展开指定名称的高级配置分组。
 * @param wrapper 组件挂载包装器
 * @param label 分组标题文案
 */
async function openGroup(wrapper: Wrapper, label: string): Promise<void> {
  const head = wrapper
    .findAll('.card-style__group')
    .find((button) => button.text().includes(label))
  if (!head) throw new Error(`未找到分组折叠头：${label}`)
  if (head.attributes('aria-expanded') !== 'true') await head.trigger('click')
}

/**
 * 展开全部高级配置分组。
 * @param wrapper 组件挂载包装器
 */
async function openAll(wrapper: Wrapper): Promise<void> {
  for (const label of ['边框', '四角', '标题条', '文字', '交互']) {
    await openGroup(wrapper, label)
  }
}

/**
 * 按字段名称查找数字输入控件。
 * @param wrapper 组件挂载包装器
 * @param label 字段中文名称
 */
function numField(wrapper: Wrapper, label: string) {
  const found = wrapper.findAllComponents(DtNumberInput).find((item) => {
    const shown = String(item.props('label'))
    return shown === label || shown.startsWith(`${label} (`)
  })
  if (!found) throw new Error(`未找到数字控件：${label}`)
  return found
}

/**
 * 按标签查找下拉选择控件。
 * @param wrapper 组件挂载包装器
 * @param label 下拉控件标签
 */
function selectField(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === label)
  if (!found) throw new Error(`未找到下拉控件：${label}`)
  return found
}

/**
 * 按无障碍标签查找开关控件。
 * @param wrapper 组件挂载包装器
 * @param label 开关无障碍标签
 */
function switchField(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSwitch)
    .find((item) => item.props('ariaLabel') === label)
  if (!found) throw new Error(`未找到开关控件：${label}`)
  return found
}

/**
 * 读取组件首次写回的配置对象。
 * @param wrapper 组件挂载包装器
 */
function written(wrapper: Wrapper): Record<string, unknown> {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.[0]) throw new Error('没有写回任何值')
  return events[0][0] as Record<string, unknown>
}

/** 未操作控件时不产生写入的契约。 */
describe('不动控件就不写值', () => {
  /** 验证组件挂载时不触发写回事件。 */
  it('挂载不写回任何值', () => {
    expect(mountFields().emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证展开全部分组仍不触发写回事件。 */
  it('展开全部分组仍不写回任何值', async () => {
    const wrapper = mountFields()
    await openAll(wrapper)

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证空配置下数值控件回显为未设置状态。 */
  it('空袋子下所有数值控件回填为未设置，只显示占位符', async () => {
    const wrapper = mountFields()
    await openAll(wrapper)

    for (const input of wrapper.findAllComponents(DtNumberInput)) {
      expect(input.props('modelValue')).toBeUndefined()
    }
  })

  /** 验证空配置下枚举控件回显为空串默认项。 */
  it('空袋子下所有枚举控件回填为「（默认）」空串', async () => {
    const wrapper = mountFields()
    await openAll(wrapper)
    const enums = wrapper
      .findAllComponents(DtSelect)
      .filter((item) => item.props('label') !== '外观风格')

    expect(enums.length).toBe(8)
    for (const item of enums) expect(item.props('modelValue')).toBe('')
  })

  /** 验证默认开启的开关在未设置时显示开启状态。 */
  it('默认开的两个开关把未设置画成开，否则面板与渲染相反', () => {
    const wrapper = mountFields()

    expect(switchField(wrapper, '四角辉光').props('modelValue')).toBe(true)
    expect(switchField(wrapper, '显示标题').props('modelValue')).toBe(true)
    expect(switchField(wrapper, '呼吸描边').props('modelValue')).toBe(false)
  })
})

/** 高级配置分组折叠契约。 */
describe('分组折叠', () => {
  /** 验证默认仅展开边框分组。 */
  it('五个高级分组默认只展开「边框」', () => {
    const heads = mountFields().findAll('.card-style__group')

    expect(heads.map((head) => head.text())).toEqual([
      '边框',
      '四角',
      '标题条',
      '文字',
      '交互',
    ])
    expect(heads.map((head) => head.attributes('aria-expanded'))).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
    ])
  })

  /** 验证折叠分组仅隐藏当前分组控件而不影响其他分组。 */
  it('收起分组后其控件不再渲染，其他分组不受影响', async () => {
    const wrapper = mountFields()
    await openGroup(wrapper, '四角')
    const head = wrapper
      .findAll('.card-style__group')
      .find((item) => item.text() === '边框')
    if (!head) throw new Error('未找到分组折叠头：边框')

    await head.trigger('click')

    const hasPulse = wrapper
      .findAllComponents(DtSwitch)
      .some((item) => item.props('ariaLabel') === '呼吸描边')
    expect(hasPulse).toBe(false)
    expect(selectField(wrapper, '角标形状').exists()).toBe(true)
  })
})

/** 各类型字段写值与回填语义契约。 */
describe('写值语义', () => {
  /** 验证布尔开关按实际状态显式写入真假值。 */
  it('布尔照实写 true 与 false，模块级要靠显式 false 压过大屏级', async () => {
    const wrapper = mountFields()
    await switchField(wrapper, '呼吸描边').trigger('click')
    expect(written(wrapper)).toEqual({ borderPulse: true })

    const off = mountFields({ borderPulse: true })
    await switchField(off, '呼吸描边').trigger('click')
    expect(written(off)).toEqual({ borderPulse: false })
  })

  /** 验证清空数值字段时移除对应配置键。 */
  it('数值清空即删键，回到平台默认', () => {
    const wrapper = mountFields({ borderPulseDuration: 6, radius: 4 })

    numField(wrapper, '呼吸周期').vm.$emit('update:modelValue', undefined)

    expect(written(wrapper)).toEqual({ radius: 4 })
  })

  /** 验证枚举选择默认项时移除对应配置键。 */
  it('枚举选「（默认）」同样删键', () => {
    const wrapper = mountFields({ borderSide: 'top' })
    expect(selectField(wrapper, '描边边数').props('modelValue')).toBe('top')

    selectField(wrapper, '描边边数').vm.$emit('update:modelValue', '')

    expect(written(wrapper)).toEqual({})
  })

  /** 验证取色控件输入的色值原样写回。 */
  it('取色控件填的值原样写入', () => {
    const wrapper = mountFields()
    const color = wrapper
      .findAllComponents(DtColorInput)
      .find((item) => item.props('label') === '悬停边框色')
    if (!color) throw new Error('未找到取色控件：悬停边框色')

    color.vm.$emit('update:modelValue', 'var(--accent-primary)')

    expect(written(wrapper)).toEqual({ borderHover: 'var(--accent-primary)' })
  })

  /** 验证零值和负数均作为合法数值回填和写回。 */
  it('0 是合法值不是「没填」，存量的负内缩照常回填', async () => {
    const wrapper = mountFields({ cornerOffset: -1 })
    await openGroup(wrapper, '四角')
    expect(numField(wrapper, '角标内缩').props('modelValue')).toBe(-1)

    numField(wrapper, '角标内缩').vm.$emit('update:modelValue', 0)

    expect(written(wrapper)).toEqual({ cornerOffset: 0 })
  })

  /** 验证数字字符串可正常回填且非法值视为未设置。 */
  it('数值回填容忍后端 JSON 的数字串，非数值脏值当作未设置', async () => {
    const wrapper = mountFields({ cornerSize: '4', cornerOpacity: 'x' })
    await openGroup(wrapper, '四角')

    expect(numField(wrapper, '角标尺寸').props('modelValue')).toBe(4)
    expect(numField(wrapper, '角标透明度').props('modelValue')).toBeUndefined()
  })

  /** 验证数字字重值可映射回填到对应枚举项。 */
  it('字重存成数字也能回填到对应选项', async () => {
    const wrapper = mountFields({ titleFontWeight: 400 })
    await openGroup(wrapper, '标题条')

    expect(selectField(wrapper, '标题字重').props('modelValue')).toBe('400')
  })

  /** 验证读数字体选项完整且支持显式写回覆盖值。 */
  it('读数字体目录可选默认字体与 DS-Digital，节点可以显式盖过整屏', async () => {
    const wrapper = mountFields()
    await openGroup(wrapper, '文字')
    const control = selectField(wrapper, '读数字体')

    expect(control.props('options')).toEqual([
      { value: '', label: '继承上级' },
      { value: 'harmony', label: '默认字体' },
      { value: 'ds-digital', label: 'DS-Digital' },
    ])

    control.vm.$emit('update:modelValue', 'ds-digital')

    expect(written(wrapper)).toEqual({ digitFont: 'ds-digital' })
  })

  /** 验证修改单项字段时保留其余配置键。 */
  it('改一项不动其余键', () => {
    const wrapper = mountFields({ radius: 4, titleGap: 8 })

    numField(wrapper, '圆角').vm.$emit('update:modelValue', 12)

    expect(written(wrapper)).toEqual({ radius: 12, titleGap: 8 })
  })
})

/** 标题内边距复合字段契约。 */
describe('标题内边距', () => {
  /** 验证修改单项内边距时自动补齐其余方向默认值。 */
  it('改一格时用平台现值补齐另外两格，渲染侧只认三项全合法的数组', async () => {
    const wrapper = mountFields()
    await openGroup(wrapper, '标题条')

    numField(wrapper, '上').vm.$emit('update:modelValue', 10)

    expect(written(wrapper)).toEqual({ titlePadding: [10, 12, 6] })
  })

  /** 验证已有内边距数组时仅更新被修改位置。 */
  it('已有值时只替换对应位', async () => {
    const wrapper = mountFields({ titlePadding: [10, 12, 8] })
    await openGroup(wrapper, '标题条')
    expect(numField(wrapper, '左右').props('modelValue')).toBe(12)

    numField(wrapper, '下').vm.$emit('update:modelValue', 4)

    expect(written(wrapper)).toEqual({ titlePadding: [10, 12, 4] })
  })

  /** 验证清空最后一项有效内边距时移除整个配置键。 */
  it('清空最后一格整条删键', async () => {
    const wrapper = mountFields({ titlePadding: [undefined, undefined, 8] })
    await openGroup(wrapper, '标题条')

    numField(wrapper, '下').vm.$emit('update:modelValue', undefined)

    expect(written(wrapper)).toEqual({})
  })

  /** 验证长度异常的内边距数据按未设置处理。 */
  it('长度不为 3 的脏值当作未设置', async () => {
    const wrapper = mountFields({ titlePadding: [10, 12] })
    await openGroup(wrapper, '标题条')

    expect(numField(wrapper, '上').props('modelValue')).toBeUndefined()
  })
})

/** 外观风格预设切换契约。 */
describe('外观风格', () => {
  /** 验证空配置默认选中平台默认风格。 */
  it('空袋子回填「平台默认」', () => {
    expect(selectField(mountFields(), '外观风格').props('modelValue')).toBe(
      'default',
    )
  })

  /** 验证模块级未覆盖时继承大屏风格并支持重置覆盖项。 */
  it('未覆盖的模块显示跟随大屏和继承的开关，选回跟随可清除本模块改动', async () => {
    const wrapper = mountFields(
      {},
      contextOf({ effective: { corners: false, radius: 16 } }),
    )
    expect(selectField(wrapper, '外观风格').text()).toContain('跟随大屏')
    expect(switchField(wrapper, '四角辉光').props('modelValue')).toBe(false)
    expect(numField(wrapper, '圆角').props('modelValue')).toBe(16)
    await wrapper.setProps({ modelValue: { corners: true, hoverLift: 8 } })
    selectField(wrapper, '外观风格').vm.$emit('update:modelValue', 'inherit')
    expect(written(wrapper)).toEqual({})
  })

  /** 验证选择预设风格时批量写入对应字段值。 */
  it('选一个风格整批写入，一步到位', () => {
    const wrapper = mountFields()

    selectField(wrapper, '外观风格').vm.$emit('update:modelValue', 'minimal')

    const next = written(wrapper)
    expect(next['borderStyle']).toBe('breathe')
    expect(next['titlePadding']).toEqual([10, 12, 8])
    expect(next['corners']).toBe(false)
  })

  /** 验证切回平台默认时清除预设写入的字段并保留其余键。 */
  it('选回平台默认把风格写过的键全部删掉，别的键留着', () => {
    const wrapper = mountFields({ radius: 4, hoverLift: 6 })

    selectField(wrapper, '外观风格').vm.$emit('update:modelValue', 'default')

    expect(written(wrapper)).toEqual({ hoverLift: 6 })
  })

  /** 验证存在单项覆盖时回显为不可选的自定义选项。 */
  it('动过单项后回填成不可选的「自定义」，不谎报成平台默认', async () => {
    const wrapper = mountFields({ radius: 4 })
    const control = selectField(wrapper, '外观风格')
    expect(control.props('modelValue')).toBe('custom')

    await control.get('.dt-select__trigger').trigger('click')

    const custom = [...document.querySelectorAll('[role="option"]')].find(
      (option) => option.textContent?.trim() === '自定义',
    )
    expect(custom?.getAttribute('aria-disabled')).toBe('true')
    wrapper.unmount()
  })
})

/** 全部外观字段覆盖面契约。 */
describe('字段覆盖面', () => {
  const REQUIRED_LABELS = [
    '边框样式',
    '卡片背景',
    '边框色',
    '悬停边框色',
    '角标色',
    '圆角',
    '四角辉光',
    '显示标题',
    '标题色',
    '呼吸描边',
    '呼吸周期',
    '描边边数',
    '角标形状',
    '角标尺寸',
    '角标辉光',
    '角标透明度',
    '角标内缩',
    '纵向对齐',
    '标题内边距',
    '竖条与文字间距',
    '标题字号',
    '标题字重',
    '标题字距',
    '竖条宽度',
    '竖条贯穿整行',
    '竖条圆角',
    '竖条辉光',
    '竖条颜色',
    '竖条脉动辅色',
    '标题脉动',
    '脉动周期',
    '右侧装饰带',
    '装饰带高度',
    '装饰带透明度',
    '正文字体',
    '读数字体',
    '正文字号',
    '正文字色',
    '毛玻璃模糊',
    '悬停上浮',
    '悬停辉光',
  ]

  /** 验证清单中的每个外观字段标签均已渲染对应控件。 */
  it('清单里的每个键都有控件，漏一个用户就配不了', async () => {
    const wrapper = mountFields()
    await openAll(wrapper)
    const text = wrapper.text()

    for (const label of REQUIRED_LABELS) expect(text).toContain(label)
  })
})

/** 模块级字段隐藏适配契约。 */
describe('模块级适配：隐藏', () => {
  /** 验证不支持的字段不渲染控件与标签。 */
  it('清单声明不消费的键连控件带标签一起不渲染', () => {
    const wrapper = mountFields(
      {},
      contextOf({ unsupportedKeys: new Set(['showTitle', 'titleColor']) }),
    )

    const switches = wrapper
      .findAllComponents(DtSwitch)
      .map((item) => item.props('ariaLabel'))
    expect(switches).not.toContain('显示标题')
    expect(wrapper.text()).not.toContain('标题色')
    expect(switches).toContain('四角辉光')
  })

  /** 验证整组字段均不支持时隐藏该分组标题。 */
  it('整组都不消费时连组标题一起藏——空组比少一个组更像坏了', () => {
    const titleKeys = [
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
    ]
    const wrapper = mountFields(
      {},
      contextOf({ unsupportedKeys: new Set(titleKeys) }),
    )

    const heads = wrapper
      .findAll('.card-style__group')
      .map((head) => head.text())
    expect(heads).toEqual(['边框', '四角', '文字', '交互'])
  })

  /** 验证裸渲染壳隐藏框类字段及交互分组。 */
  it('裸渲染壳隐藏框类四键，「交互」组因此整组消失', () => {
    const wrapper = mountFields({}, contextOf({ chrome: 'bare' }))

    expect(wrapper.text()).not.toContain('卡片背景')
    const heads = wrapper
      .findAll('.card-style__group')
      .map((head) => head.text())
    expect(heads).toEqual(['边框', '四角', '标题条', '文字'])
  })

  /** 验证未传上下文时展示全部字段与分组。 */
  it('大屏级面板（不传 context）一个键都不许少', async () => {
    const wrapper = mountFields()
    await openAll(wrapper)

    expect(wrapper.text()).toContain('卡片背景')
    expect(wrapper.text()).toContain('毛玻璃模糊')
    expect(
      wrapper.findAll('.card-style__group').map((head) => head.text()),
    ).toEqual(['边框', '四角', '标题条', '文字', '交互'])
  })

  /** 验证无边框样式时隐藏描边子项并在切回时恢复。 */
  it('边框样式选为「无边框」时隐藏描边子项，切回有边框时恢复显示', async () => {
    const wrapper = mountFields({ borderStyle: 'none' })
    expect(selectField(wrapper, '边框样式').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('边框色')
    expect(wrapper.text()).not.toContain('悬停边框色')
    expect(wrapper.text()).not.toContain('呼吸描边')
    expect(wrapper.text()).not.toContain('描边边数')

    await wrapper.setProps({ modelValue: { borderStyle: 'solid' } })
    expect(wrapper.text()).toContain('边框色')
    expect(wrapper.text()).toContain('描边边数')
  })
})

/** 模块级组级禁用适配契约。 */
describe('模块级适配：组级禁用', () => {
  /** 验证关闭四角辉光时禁用四角分组并提示原因。 */
  it('有效 corners=false 时四角组给原因行并整组置灰', async () => {
    const wrapper = mountFields(
      { cornerSize: 12 },
      contextOf({ effective: { corners: false } }),
    )
    await openGroup(wrapper, '四角')

    const reason = wrapper.find('[data-test="card-group-off-corner"]')
    expect(reason.exists()).toBe(true)
    expect(reason.text()).toContain('四角辉光')
    expect(numField(wrapper, '角标尺寸').props('disabled')).toBe(true)
  })

  /** 验证禁用分组仍回填已有值且不触发写回。 */
  it('禁用组照常回填已存值且一笔都不写回', async () => {
    const wrapper = mountFields(
      { cornerSize: 12 },
      contextOf({ effective: { corners: false } }),
    )
    await openGroup(wrapper, '四角')

    expect(numField(wrapper, '角标尺寸').props('modelValue')).toBe(12)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证关闭显示标题时标题条分组展示禁用原因。 */
  it('有效 showTitle=false 时标题条组给原因行', async () => {
    const wrapper = mountFields(
      {},
      contextOf({ effective: { showTitle: false } }),
    )
    await openGroup(wrapper, '标题条')

    expect(wrapper.find('[data-test="card-group-off-title"]').text()).toContain(
      '显示标题',
    )
  })

  /** 验证裸渲染未选边框样式时四角分组提示前置条件。 */
  it('裸渲染没配边框样式时四角组说明要先选边框', async () => {
    const wrapper = mountFields({}, contextOf({ chrome: 'bare' }))
    await openGroup(wrapper, '四角')

    expect(
      wrapper.find('[data-test="card-group-off-corner"]').text(),
    ).toContain('需先选择边框样式')
  })

  /** 验证相关开关开启时无禁用提示且控件可编辑。 */
  it('开关都开着时没有任何原因行，控件不置灰', async () => {
    const wrapper = mountFields(
      {},
      contextOf({ effective: { corners: true, showTitle: true } }),
    )
    await openGroup(wrapper, '四角')

    expect(wrapper.find('[data-test^="card-group-off-"]').exists()).toBe(false)
    expect(numField(wrapper, '角标尺寸').props('disabled')).toBe(false)
  })
})

/** 字段帮助气泡渲染契约。 */
describe('问号气泡', () => {
  /** 验证颜色、数值和字体字段的说明跟随标签展示。 */
  it('颜色、数值与读数字体的说明跟随标签，不占用输入框宽度', async () => {
    const wrapper = mountFields()
    await openAll(wrapper)
    for (const label of ['正文字色', '角标尺寸 (px)', '读数字体']) {
      const labels = wrapper.findAll('.dt-field__label-row')
      const row = labels.find((entry) => entry.find('label').text() === label)
      expect(row?.findComponent(DtHelpTip).exists(), label).toBe(true)
    }
  })

  /** 验证仅声明帮助文案的字段渲染问号气泡。 */
  it('带 help 的数值 / 颜色 / 枚举字段都有气泡，没 help 的没有', async () => {
    const wrapper = mountFields({}, contextOf())
    await openGroup(wrapper, '四角')
    await openGroup(wrapper, '文字')

    const tips = wrapper
      .findAllComponents(DtHelpTip)
      .map((tip) => tip.props('label'))
    expect(tips).toContain('角标尺寸 (px)说明')
    expect(tips).toContain('角标辉光 (px)说明')
    expect(tips).toContain('正文字色说明')
    expect(tips).not.toContain('圆角 (px)说明')
    expect(tips).toContain('角标透明度说明')
  })
})
