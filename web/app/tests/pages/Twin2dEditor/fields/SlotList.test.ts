/** @fileoverview SlotList 槽位列表编辑组件单元测试，验证增删、键名草稿校验、来源/类型/格式、派生算式与取值映射契约。 */
import { TWIN_2D_SLOT_KINDS, TWIN_2D_VALUE_FORMATS } from '@dt/twin2d'
import type { Twin2dSlot } from '@dt/twin2d'
import { BINDING_DATA_TYPES } from '@dt/contracts'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import SlotList from '@/pages/Twin2dEditor/components/fields/SlotList.vue'

/**
 * 构造示例槽位配置。
 * @param over 覆盖默认字段的取值
 */
function slot(over: Partial<Twin2dSlot> = {}): Twin2dSlot {
  return {
    key: 'heat',
    label: '供热量',
    kind: 'live',
    dataType: 'number',
    unit: 'kWh',
    precision: null,
    format: 'auto',
    enumMap: {},
    placeholder: '—',
    primary: false,
    expr: null,
    ...over,
  }
}

/**
 * 挂载 SlotList 测试实例。
 * @param rows 初始槽位列表
 * @param usage 各槽位被引用的次数
 */
function mountList(
  rows: readonly Twin2dSlot[],
  usage?: Readonly<Record<string, number>>,
) {
  return mount(SlotList, {
    props:
      usage === undefined ? { modelValue: rows } : { modelValue: rows, usage },
  })
}

/** SlotList 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 读取最近一次回写的槽位列表。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): readonly Twin2dSlot[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回槽位表')
  return events[events.length - 1]?.[0] as readonly Twin2dSlot[]
}

/**
 * 按可见标签查找对应的下拉组件。
 * @param wrapper 组件挂载封装
 * @param label 下拉标签文本
 */
function selectBy(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === label)
  if (found === undefined) throw new Error(`没有标着「${label}」的下拉`)
  return found
}

/** 验证槽位列表的空态、新增与删除交互。 */
describe('增删', () => {
  /** 验证空列表渲染空态提示与新增按钮。 */
  it('一个槽位都没有时给空态与新增键', () => {
    const wrapper = mountList([])

    expect(wrapper.find('[data-test="slot-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="slot-add"]').exists()).toBe(true)
  })

  /** 验证新增槽位追加至末尾并生成唯一键名。 */
  it('新增一条落在末尾，键不与已有的重名', async () => {
    const wrapper = mountList([slot({ key: 'slot1' })])

    await wrapper.find('[data-test="slot-add"]').trigger('click')
    const rows = lastWrite(wrapper)

    expect(rows).toHaveLength(2)
    expect(rows[1]?.key).not.toBe('slot1')
    expect(rows[1]?.key).not.toBe('')
  })

  /** 验证新增槽位默认处于实时档且无算式。 */
  it('新槽位是实时档、没有算式', async () => {
    const wrapper = mountList([])

    await wrapper.find('[data-test="slot-add"]').trigger('click')

    expect(lastWrite(wrapper)[0]).toMatchObject({ kind: 'live', expr: null })
  })

  /** 验证删除操作仅移除目标槽位。 */
  it('删除只删被点名的那一条', async () => {
    const wrapper = mountList([slot(), slot({ key: 'plan' })])

    await wrapper.find('[data-test="slot-remove-heat"]').trigger('click')

    expect(lastWrite(wrapper).map((row) => row.key)).toEqual(['plan'])
  })
})

/** 验证槽位键名草稿、失焦提交、冲突校验与引用提示。 */
describe('改键', () => {
  /** 验证键名输入期间不直接触发回写。 */
  it('逐键只写草稿，一个字都不写回文档', async () => {
    const wrapper = mountList([slot()])

    await wrapper.find('[data-test="slot-key-heat"]').setValue('heat2')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证失焦时提交去除空白后的键名。 */
  it('失焦才落', async () => {
    const wrapper = mountList([slot()])
    const box = wrapper.find('[data-test="slot-key-heat"]')

    await box.setValue(' heat2 ')
    await box.trigger('focusout')

    expect(lastWrite(wrapper)[0]?.key).toBe('heat2')
  })

  /** 验证键名重复时展示错误提示且失焦不提交。 */
  it('改成另一条已经占着的键时落不下去且当场标红', async () => {
    const wrapper = mountList([slot(), slot({ key: 'plan' })])
    const box = wrapper.find('[data-test="slot-key-heat"]')

    await box.setValue('plan')
    expect(wrapper.text()).toContain('槽位标识已被占用')

    await box.trigger('focusout')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证键名为空时展示错误提示且失焦不提交。 */
  it('改成空的时候落不下去且当场标红', async () => {
    const wrapper = mountList([slot()])
    const box = wrapper.find('[data-test="slot-key-heat"]')

    await box.setValue('  ')
    expect(wrapper.text()).toContain('整条丢掉')

    await box.trigger('focusout')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证存在引用时展示引用数量提示。 */
  it('旁边写着现在有几处引用着', () => {
    expect(mountList([slot()], { heat: 2 }).text()).toContain('有 2 处引用')
  })

  /** 验证无引用时展示安全改键提示。 */
  it('一处都没引用时明说改键是安全的', () => {
    expect(mountList([slot()], { heat: 0 }).text()).toContain(
      '当前槽位暂无引用',
    )
  })
})

/** 验证来源、数据类型与显示格式三个下拉的选项与写回行为。 */
describe('闭合取值的三个下拉', () => {
  /** 验证来源下拉包含全部枚举项。 */
  it('来源两档一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([slot()]),
      '来源',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_SLOT_KINDS,
    ])
  })

  /** 验证数据类型下拉包含全部枚举项。 */
  it('数据类型四档一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([slot()]),
      '数据类型',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...BINDING_DATA_TYPES,
    ])
  })

  /** 验证显示格式下拉包含全部枚举项。 */
  it('显示格式四档一档不少，自动那一档排头', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([slot()]),
      '显示格式',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_VALUE_FORMATS,
    ])
  })

  /** 验证数据类型与显示格式各自独立写回并忽略未知值。 */
  it('换数据类型与换显示格式各写各的，认不出的取值不写回', () => {
    const wrapper = mountList([slot()])

    selectBy(wrapper, '数据类型').vm.$emit('update:modelValue', 'enum')
    expect(lastWrite(wrapper)[0]).toMatchObject({ dataType: 'enum' })

    selectBy(wrapper, '显示格式').vm.$emit('update:modelValue', 'nope')
    expect(wrapper.emitted('update:modelValue')).toHaveLength(1)
  })
})

/** 验证派生槽切换、算式编辑与降级告警。 */
describe('派生档与算式', () => {
  /** 验证实时档不渲染算式编辑器。 */
  it('实时档不摆算式面', () => {
    expect(mountList([slot()]).find('[data-test="expr-kind"]').exists()).toBe(
      false,
    )
  })

  /** 验证切换到派生档时提供默认可用算式。 */
  it('换到派生档时当场给一条算得出值的算式', () => {
    const wrapper = mountList([slot()])

    selectBy(wrapper, '来源').vm.$emit('update:modelValue', 'derived')

    expect(lastWrite(wrapper)[0]).toEqual({
      ...slot(),
      kind: 'derived',
      expr: { kind: 'lit', value: 0 },
    })
  })

  /** 验证切换回实时档时清空算式。 */
  it('换回实时档时把算式清掉', () => {
    const wrapper = mountList([
      slot({ kind: 'derived', expr: { kind: 'lit', value: 1 } }),
    ])

    selectBy(wrapper, '来源').vm.$emit('update:modelValue', 'live')

    expect(lastWrite(wrapper)[0]).toMatchObject({ kind: 'live', expr: null })
  })

  /** 验证未知来源值不触发回写。 */
  it('认不出的来源档不写回', () => {
    const wrapper = mountList([slot()])

    selectBy(wrapper, '来源').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证无效派生算式展示降级警告提示。 */
  it('算式落不了盘时当场说明这个槽会降级', () => {
    const wrapper = mountList([
      slot({ kind: 'derived', expr: { kind: 'slot', slot: '' } }),
    ])

    expect(wrapper.find('[data-test="slot-expr-error-heat"]').text()).toContain(
      '降级成实时槽',
    )
  })

  /** 验证有效派生算式不展示告警提示。 */
  it('算式落得了盘时不报警', () => {
    const wrapper = mountList([
      slot({ kind: 'derived', expr: { kind: 'lit', value: 1 } }),
    ])

    expect(wrapper.find('[data-test="slot-expr-error-heat"]').exists()).toBe(
      false,
    )
  })

  /** 验证修改算式回写到目标槽位。 */
  it('改算式写回这一条槽位', () => {
    const wrapper = mountList([
      slot({ kind: 'derived', expr: { kind: 'lit', value: 1 } }),
    ])

    selectBy(wrapper, '算子').vm.$emit('update:modelValue', 'slot')

    expect(lastWrite(wrapper)[0]?.expr).toEqual({ kind: 'slot', slot: '' })
  })
})

/** 验证枚举取值映射文本解析、去重与输入同步。 */
describe('取值映射', () => {
  /** 验证已有映射按行回显为键值文本。 */
  it('一行一条读出来', () => {
    const wrapper = mountList([slot({ enumMap: { 1: '运行', 0: '停机' } })])
    const box = wrapper.find('[data-test="slot-enum-heat"]')

    expect((box.element as HTMLTextAreaElement).value).toContain('1 = 运行')
  })

  /** 验证按行解析映射文本并忽略缺少等号的行。 */
  it('一行一条写回去，没有等号的行丢掉', async () => {
    const wrapper = mountList([slot()])

    await wrapper
      .find('[data-test="slot-enum-heat"]')
      .setValue('1 = 运行\n乱写的一行\n0 = 停机')

    expect(lastWrite(wrapper)[0]?.enumMap).toEqual({ 1: '运行', 0: '停机' })
  })

  /** 验证重复键仅保留首次出现的映射项。 */
  it('同键只留最先那一条', async () => {
    const wrapper = mountList([slot()])

    await wrapper
      .find('[data-test="slot-enum-heat"]')
      .setValue('1 = 运行\n1 = 待机')

    expect(lastWrite(wrapper)[0]?.enumMap).toEqual({ 1: '运行' })
  })

  /** 验证原型属性名作为普通映射键处理而不污染原型。 */
  it('原型那个键只是一条普通映射，不会改到原型上', async () => {
    const wrapper = mountList([slot()])

    await wrapper
      .find('[data-test="slot-enum-heat"]')
      .setValue('__proto__ = 坏了')
    const map = lastWrite(wrapper)[0]?.enumMap ?? {}

    expect(Object.getOwnPropertyNames(map)).toContain('__proto__')
    expect(Object.getPrototypeOf(map)).toBe(Object.prototype)
  })

  /** 验证编辑期间保留原始文本并在失焦时同步为文档值。 */
  it('框里留用户敲的原文，失焦才拨回文档里的值', async () => {
    const wrapper = mountList([slot()])
    const box = wrapper.find('[data-test="slot-enum-heat"]')

    await box.setValue('1 = ')
    expect((box.element as HTMLTextAreaElement).value).toBe('1 = ')

    await box.trigger('focusout')
    expect((box.element as HTMLTextAreaElement).value).toBe('')
  })
})

/** 验证槽位显示名、单位、占位符、小数位与主读数开关。 */
describe('其余几格', () => {
  /** 验证显示名、单位与占位符逐键写回。 */
  it('显示名、单位与占位符逐键写回', async () => {
    const wrapper = mountList([slot()])

    await wrapper.find('[data-test="slot-label-heat"]').setValue('累计热量')
    expect(lastWrite(wrapper)[0]?.label).toBe('累计热量')

    await wrapper.find('[data-test="slot-unit-heat"]').setValue('GJ')
    expect(lastWrite(wrapper)[0]?.unit).toBe('GJ')

    await wrapper.find('[data-test="slot-placeholder-heat"]').setValue('无')
    expect(lastWrite(wrapper)[0]?.placeholder).toBe('无')
  })

  /** 验证填写小数位数时写回对应数值。 */
  it('小数位给了就定点', async () => {
    const wrapper = mountList([slot()])

    await wrapper.find('[data-test="slot-precision-heat"]').setValue('2')

    expect(lastWrite(wrapper)[0]?.precision).toBe(2)
  })

  /** 验证清空小数位数时写回 null。 */
  it('小数位留空是「不定点」而不是零位', async () => {
    const wrapper = mountList([slot({ precision: 2 })])

    await wrapper.find('[data-test="slot-precision-heat"]').setValue('')

    expect(lastWrite(wrapper)[0]?.precision).toBeNull()
  })

  /** 验证切换主读数开关触发回写。 */
  it('主读数是一个开关', async () => {
    const wrapper = mountList([slot()])

    await wrapper.find('[data-test="slot-primary-heat"] input').setValue(true)

    expect(lastWrite(wrapper)[0]?.primary).toBe(true)
  })
})
