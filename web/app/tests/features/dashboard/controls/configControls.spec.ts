/**
 * @fileoverview 验证各类配置字段控件的注册完整性、读写上抛、嵌套编辑与非法 JSON 处理契约。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ConfigField } from '@dt/contracts'
import { __resetConfigControls } from '@dt/modules'
import { missingConfigControls } from '@dt/modules/testing'
import { DtHelpTip, DtSelect } from '@dt/ui'

import { installConfigControls } from '@/features/dashboard/configControls'
import ConfigFieldControl from '@/features/dashboard/controls/ConfigFieldControl.vue'

/**
 * 构造测试用配置字段定义。
 * @param over 需要覆盖的字段属性与类型
 */
function field(
  over: Partial<ConfigField> & Pick<ConfigField, 'type'>,
): ConfigField {
  return { key: 'demo', label: '演示', ...over }
}

/**
 * 挂载指定类型的配置字段控件。
 * @param target 目标字段定义
 * @param value 字段初始值
 * @param depth 递归嵌套深度
 */
function mountField(target: ConfigField, value: unknown, depth = 0) {
  return mount(ConfigFieldControl, { props: { field: target, value, depth } })
}

/**
 * 读取控件最后一次抛出的 update 事件参数。
 * @param wrapper 已挂载的控件包装器
 */
function lastUpdate(wrapper: ReturnType<typeof mountField>): unknown[] {
  const events = wrapper.emitted('update') ?? []
  return events.at(-1) ?? []
}

beforeEach(() => {
  __resetConfigControls()
  installConfigControls()
})

/** 验证配置控件登记表覆盖全部字段类型。 */
describe('登记表铺满', () => {
  /** 验证全部配置字段类型均已登记对应控件。 */
  it('CONFIG_FIELD_TYPES 每一档都登记了控件', () => {
    expect(missingConfigControls()).toEqual([])
  })
})

/** 验证文本与颜色控件的回显和连续输入行为。 */
describe('文本与颜色', () => {
  /** 验证文本控件回显当前值并按连续输入上抛。 */
  it('文本读当前值，打字算连续输入', async () => {
    const wrapper = mountField(field({ type: 'string' }), '旧')

    expect(
      (wrapper.find('.dt-input__el').element as HTMLInputElement).value,
    ).toBe('旧')
    await wrapper.find('.dt-input__el').setValue('新')

    expect(lastUpdate(wrapper)).toEqual(['新', true])
  })

  /** 验证非字符串值在文本控件中回退为空字符串。 */
  it('值不是字符串时回落成空串，而不是把面板打不开', () => {
    const wrapper = mountField(field({ type: 'string' }), { oops: true })

    expect(
      (wrapper.find('.dt-input__el').element as HTMLInputElement).value,
    ).toBe('')
  })

  /** 验证颜色控件以连续输入模式上抛变更。 */
  it('颜色也是连续输入', async () => {
    const wrapper = mountField(field({ type: 'color' }), '#101010')

    await wrapper.find('.dt-input__el').setValue('#202020')

    expect(lastUpdate(wrapper)).toEqual(['#202020', true])
  })
})

/** 验证多行文本控件的回显、属性透传与组合输入行为。 */
describe('多行文本', () => {
  /** 验证多行文本控件回显当前值并按连续输入上抛。 */
  it('读当前值，打字算连续输入', async () => {
    const wrapper = mountField(field({ type: 'textarea' }), '第一行\n第二行')
    const el = wrapper.find('textarea')

    expect((el.element as HTMLTextAreaElement).value).toBe('第一行\n第二行')
    await el.setValue('改过的\n两行')

    expect(lastUpdate(wrapper)).toEqual(['改过的\n两行', true])
  })

  /** 验证多行文本控件的默认行数与占位符透传。 */
  it('缺省三行高，占位符经清单声明透传', () => {
    const wrapper = mountField(
      field({ type: 'textarea', placeholder: '一行一条' }),
      '',
    )
    const el = wrapper.find('textarea')

    expect(el.attributes('rows')).toBe('3')
    expect(el.attributes('placeholder')).toBe('一行一条')
  })

  /** 验证非字符串值在多行文本控件中回退为空字符串。 */
  it('值不是字符串时回落成空串，而不是把面板打不开', () => {
    const wrapper = mountField(field({ type: 'textarea' }), { oops: true })

    expect(
      (wrapper.find('textarea').element as HTMLTextAreaElement).value,
    ).toBe('')
  })

  /** 验证输入法组合期间不上抛草稿并在结束后写回最终文本。 */
  it('IME 组合期间不上抛，组合结束才写一次', async () => {
    const wrapper = mountField(field({ type: 'textarea' }), '')
    const el = wrapper.find('textarea')

    await el.trigger('compositionstart')
    await el.setValue("zhong'wen")
    expect(wrapper.emitted('update')).toBeUndefined()

    ;(el.element as HTMLTextAreaElement).value = '中文'
    await el.trigger('compositionend')

    expect(wrapper.emitted('update')).toEqual([['中文', true]])
  })

  /** 验证禁用状态透传到原生多行输入框。 */
  it('禁用态透传到原生元素', () => {
    const wrapper = mount(ConfigFieldControl, {
      props: { field: field({ type: 'textarea' }), value: '', disabled: true },
    })

    expect(wrapper.find('textarea').attributes('disabled')).toBeDefined()
  })
})

/** 验证数字与滑杆控件的回显和边界值处理。 */
describe('数字与滑杆', () => {
  /** 验证数字控件回显当前值并按连续输入上抛。 */
  it('数字读当前值并按连续输入抛出', async () => {
    const wrapper = mountField(
      field({ type: 'number', min: 0, max: 100, step: 1 }),
      12,
    )

    await wrapper.find('.dt-number__el').setValue('34')

    expect(lastUpdate(wrapper)).toEqual([34, true])
  })

  /** 验证非有限数值按未配置渲染为空输入。 */
  it('非有限数按没配过处理，不显示成 NaN', () => {
    const wrapper = mountField(field({ type: 'number' }), Number.NaN)

    expect(
      (wrapper.find('.dt-number__el').element as HTMLInputElement).value,
    ).toBe('')
  })

  /** 验证滑杆在缺省值时位于配置下限。 */
  it('滑杆缺省落在下限上', () => {
    const wrapper = mountField(field({ type: 'range', min: 5, max: 50 }), null)

    expect(wrapper.find('input[type="range"]').attributes('value')).toBe('5')
  })
})

/** 验证开关与枚举控件的离散更新和值类型约束。 */
describe('开关与枚举', () => {
  /** 验证开关切换以离散动作模式上抛布尔值。 */
  it('开关是离散动作，不参与合并', async () => {
    const wrapper = mountField(field({ type: 'boolean' }), false)

    await wrapper.find('button[role="switch"]').trigger('click')

    expect(lastUpdate(wrapper)).toEqual([true, false])
  })

  /** 验证非布尔值在开关控件中按关闭状态显示。 */
  it('只认真正的布尔，字符串 true 一律按关', () => {
    const wrapper = mountField(field({ type: 'boolean' }), 'true')

    expect(
      wrapper.find('button[role="switch"]').attributes('aria-checked'),
    ).toBe('false')
  })

  /** 验证枚举选择回写选项的原始值。 */
  it('枚举写回原始取值而不是它的字符串键', async () => {
    const wrapper = mountField(
      field({
        type: 'enum',
        options: [
          { value: 1, label: '运行' },
          { value: 0, label: '停机' },
        ],
      }),
      1,
    )
    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', '0')
    await wrapper.vm.$nextTick()

    expect(lastUpdate(wrapper)).toEqual([0, false])
  })
})

/** 验证对象与数组复合字段的子表单、JSON 回退与增删行行为。 */
describe('对象与数组', () => {
  /** 验证对象子字段展示默认值和按需帮助提示。 */
  it('对象子字段回显自己的缺省值与按需帮助', () => {
    const wrapper = mountField(
      field({
        type: 'object',
        fields: [
          {
            key: 'pad',
            label: '内边距',
            type: 'number',
            default: 8,
            help: '按设计坐标系像素计。',
          },
        ],
      }),
      {},
    )

    expect(
      (wrapper.find('.dt-number__el').element as HTMLInputElement).value,
    ).toBe('8')
    expect(wrapper.text()).not.toContain('按设计坐标系像素计。')
    expect(wrapper.findComponent(DtHelpTip).props()).toMatchObject({
      label: '内边距说明',
      text: '按设计坐标系像素计。',
    })
  })

  /** 验证修改对象子字段时写回完整对象。 */
  it('对象按 fields 摊出子表单，改子键写回整块', async () => {
    const wrapper = mountField(
      field({
        type: 'object',
        fields: [{ key: 'pad', label: '内边距', type: 'number' }],
      }),
      { pad: 4 },
    )

    await wrapper.find('.dt-number__el').setValue('9')

    expect(lastUpdate(wrapper)).toEqual([{ pad: 9 }, true])
  })

  /** 验证未定义子字段的对象回退为 JSON 编辑模式。 */
  it('对象没声明 fields 时降级成 JSON 编辑，而不是画成空白', () => {
    const wrapper = mountField(field({ type: 'object' }), { any: 1 })

    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  /** 验证非法 JSON 输入不写回并展示错误提示。 */
  it('JSON 解不出来时不写回，只挂一条错误', async () => {
    const wrapper = mountField(field({ type: 'object' }), { any: 1 })

    await wrapper.find('textarea').setValue('{ 坏掉的 json')

    expect(wrapper.emitted('update')).toBeUndefined()
    expect(wrapper.text()).toContain('JSON 格式无效')
  })

  /** 验证清空 JSON 输入会取消当前项配置。 */
  it('JSON 清空即取消这一项的配置', async () => {
    const wrapper = mountField(field({ type: 'object' }), { any: 1 })

    await wrapper.find('textarea').setValue('   ')

    expect(lastUpdate(wrapper)).toEqual([undefined, true])
  })

  /** 验证数组新增行以离散动作模式写回整表。 */
  it('数组按 itemSchema 摊行，增删行是离散动作', async () => {
    const target = field({
      type: 'array',
      itemSchema: [{ key: 'label', label: '名称', type: 'string' }],
      itemLabelKey: 'label',
    })
    const wrapper = mountField(target, [{ label: '一' }])
    const add = wrapper
      .findAll('button')
      .find((item) => item.text().includes('新增一行'))

    await add?.trigger('click')

    expect(lastUpdate(wrapper)).toEqual([[{ label: '一' }, {}], false])
  })

  /** 验证数组行标题读取指定标识字段值。 */
  it('数组行标题取 itemLabelKey 指的子字段', () => {
    const wrapper = mountField(
      field({
        type: 'array',
        itemSchema: [{ key: 'label', label: '名称', type: 'string' }],
        itemLabelKey: 'label',
      }),
      [{ label: '甲' }],
    )

    expect(wrapper.text()).toContain('甲')
  })

  /** 验证未定义行内字段的数组展示明确提示。 */
  it('数组没声明行内字段时说清楚，而不是给一个空框', () => {
    const wrapper = mountField(field({ type: 'array' }), [])

    expect(wrapper.text()).toContain('未定义行内字段')
  })

  /** 验证删除数组行会写回移除对应项后的数组。 */
  it('删一行写回去的是少了那一行的整表', async () => {
    const wrapper = mountField(
      field({
        type: 'array',
        itemSchema: [{ key: 'label', label: '名称', type: 'string' }],
      }),
      [{ label: '一' }, { label: '二' }],
    )
    const remove = wrapper
      .findAll('button')
      .filter((item) => item.attributes('aria-label') === '删除数据行')

    await remove[0]?.trigger('click')

    expect(lastUpdate(wrapper)).toEqual([[{ label: '二' }], false])
  })
})

/** 验证嵌套深度达到上限时的控件回退行为。 */
describe('递归深度', () => {
  /** 验证达到深度上限的结构化字段回退为 JSON 编辑。 */
  it('到顶之后带子结构的字段降级成 JSON 编辑', () => {
    const wrapper = mountField(
      field({
        type: 'object',
        fields: [{ key: 'pad', label: '内边距', type: 'number' }],
      }),
      { pad: 1 },
      3,
    )

    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  /** 验证达到深度上限的无子结构字段仍渲染原控件。 */
  it('到顶但没有子结构的字段照常渲染自己的控件', () => {
    const wrapper = mountField(field({ type: 'string' }), '值', 9)

    expect(wrapper.find('.dt-input__el').exists()).toBe(true)
  })
})
