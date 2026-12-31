/** @fileoverview ExprEditor 派生槽算式编辑器单元测试，验证算子切换、嵌套深度上限、比值、列表与叶子节点契约。 */
import { TWIN_2D_EXPR_KINDS, TWIN_2D_MAX_EXPR_DEPTH } from '@dt/twin2d'
import type { Twin2dExpr } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ExprEditor from '@/pages/Twin2dEditor/components/fields/ExprEditor.vue'

const LIT: Twin2dExpr = { kind: 'lit', value: 0 } // 默认数字字面量算式

/**
 * 挂载 ExprEditor 测试实例。
 * @param expr 初始算式
 * @param depth 当前嵌套深度
 */
function mountEditor(expr: Twin2dExpr | null, depth = 0) {
  return mount(ExprEditor, { props: { modelValue: expr, depth } })
}

/** ExprEditor 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountEditor>

/**
 * 读取最近一次回写的算式。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): Twin2dExpr {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回算式')
  return events[events.length - 1]?.[0] as Twin2dExpr
}

/**
 * 获取最外层算子下拉组件。
 * @param wrapper 组件挂载封装
 */
function rootKind(wrapper: Wrapper) {
  return wrapper.findComponent(DtSelect)
}

/** 验证七档算子选项与切换行为。 */
describe('七档算子', () => {
  /** 验证切换求和与兜底算子时说明文案随之更新。 */
  it('求和与兜底切换后，问号解释各自处理缺值与零的方式', async () => {
    const wrapper = mountEditor({ kind: 'sum', of: [LIT] })
    const trigger = wrapper.get('[aria-label="算子说明"]')
    await trigger.trigger('click')
    /** 读取当前打开的帮助提示文案。 */
    const bubble = () =>
      document.querySelector('.dt-help-tip__text')?.textContent
    expect(bubble()).toContain('任何一项缺值或为文本，整条结果留空')
    await trigger.trigger('click')
    await wrapper.setProps({ modelValue: { kind: 'first', of: [LIT] } })
    await trigger.trigger('click')
    expect(bubble()).toContain('读数为 0 时直接采用 0')
    wrapper.unmount()
  })
  /** 验证下拉选项包含全部七档算子。 */
  it('七档一档不少', () => {
    const options: readonly DtSelectOption[] = rootKind(mountEditor(LIT)).props(
      'options',
    )

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_EXPR_KINDS,
    ])
  })

  /** 验证切换到组合算子时保留原算式作为首个操作数。 */
  it('换成组合档时把这一条收成第一个操作数', () => {
    const wrapper = mountEditor({ kind: 'slot', slot: 'heat' })

    rootKind(wrapper).vm.$emit('update:modelValue', 'sum')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'sum',
      of: [{ kind: 'slot', slot: 'heat' }],
    })
  })

  /** 验证切换到比值算子时提供默认分母与倍数。 */
  it('换成比值档时分母是 1、倍数是百分数那一档', () => {
    const wrapper = mountEditor(LIT)

    rootKind(wrapper).vm.$emit('update:modelValue', 'ratio')

    expect(lastWrite(wrapper)).toMatchObject({
      den: { kind: 'lit', value: 1 },
      scale: 100,
    })
  })

  /** 验证切换到当前档位或未知档位时不触发回写。 */
  it('换成同一档与认不出的档位都不写回', () => {
    const wrapper = mountEditor(LIT)

    rootKind(wrapper).vm.$emit('update:modelValue', 'lit')
    rootKind(wrapper).vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证空算式下点击新建写入默认字面量算式。 */
  it('还没有算式时只给一个新建键', async () => {
    const wrapper = mountEditor(null)

    await wrapper.find('[data-test="expr-add"]').trigger('click')

    expect(lastWrite(wrapper)).toEqual(LIT)
  })
})

/** 验证算式嵌套深度上限约束。 */
describe('三层上限', () => {
  /** 验证达到最大层级时禁用非叶子算子选项。 */
  it('最深那一层只放得下槽位与写死值', () => {
    const options: readonly DtSelectOption[] = rootKind(
      mountEditor(LIT, TWIN_2D_MAX_EXPR_DEPTH - 1),
    ).props('options')
    const off = options
      .filter((option) => option.disabled === true)
      .map((option) => option.value)

    expect(off).toEqual(['first', 'ratio', 'sum', 'scale', 'join'])
  })

  /** 验证达到最大层级时展示嵌套上限提示。 */
  it('最深那一层写明再嵌一层会被丢掉', () => {
    const wrapper = mountEditor(LIT, TWIN_2D_MAX_EXPR_DEPTH - 1)

    expect(wrapper.find('[data-test="expr-leaf-hint"]').text()).toContain(
      '表达式最多嵌套 3 层',
    )
  })

  /** 验证达到最大层级时强制切换组合算子也不触发回写。 */
  it('最深那一层强行换成组合档也不写回', () => {
    const wrapper = mountEditor(LIT, TWIN_2D_MAX_EXPR_DEPTH - 1)

    rootKind(wrapper).vm.$emit('update:modelValue', 'sum')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证未达上限层级时全部算子均可选择。 */
  it('浅一层还没到上限，七档全开', () => {
    const options: readonly DtSelectOption[] = rootKind(
      mountEditor(LIT, TWIN_2D_MAX_EXPR_DEPTH - 2),
    ).props('options')

    expect(options.every((option) => option.disabled !== true)).toBe(true)
  })

  /** 验证超出上限层级时仅显示提示并隐藏算子选择。 */
  it('已经越界的那一层只给一句说明，连下拉都不摆', () => {
    const wrapper = mountEditor(LIT, TWIN_2D_MAX_EXPR_DEPTH)

    expect(wrapper.find('[data-test="expr-too-deep"]').text()).toContain(
      '超过 3 层嵌套上限',
    )
    expect(wrapper.find('[data-test="expr-kind"]').exists()).toBe(false)
  })
})

/** 验证比值算子的子表达式、分母校验与倍数编辑。 */
describe('比值', () => {
  /** 验证分子与分母各自递增嵌套深度渲染。 */
  it('分子分母各自是一条算式，逐层往下加深度', () => {
    const wrapper = mountEditor({
      kind: 'ratio',
      num: LIT,
      den: { kind: 'slot', slot: 'plan' },
      scale: 100,
    })
    const nested = wrapper.findAllComponents(ExprEditor)

    expect(nested).toHaveLength(2)
    expect(nested.map((item) => item.props('depth'))).toEqual([1, 1])
  })

  /** 验证动态槽位分母展示常规提示。 */
  it('分母是槽位时只给常规说明', () => {
    const wrapper = mountEditor({
      kind: 'ratio',
      num: LIT,
      den: { kind: 'slot', slot: 'plan' },
      scale: 100,
    })

    expect(wrapper.find('[data-test="expr-den-hint"]').text()).toContain(
      '分母小于或等于 0 时返回空值',
    )
  })

  /** 验证字面量分母为零时给出错误提示。 */
  it('分母写死成 0 时当场标红', () => {
    const wrapper = mountEditor({
      kind: 'ratio',
      num: LIT,
      den: { kind: 'lit', value: 0 },
      scale: 100,
    })

    expect(wrapper.find('[data-test="expr-den-hint"]').text()).toContain(
      '始终返回空值',
    )
  })

  /** 验证更新分子子表达式不影响分母与倍数。 */
  it('改分子只动分子', () => {
    const wrapper = mountEditor({
      kind: 'ratio',
      num: LIT,
      den: { kind: 'lit', value: 2 },
      scale: 100,
    })
    const nested = wrapper.findAllComponents(ExprEditor)

    nested[0]?.vm.$emit('update:modelValue', { kind: 'slot', slot: 'heat' })

    expect(lastWrite(wrapper)).toEqual({
      kind: 'ratio',
      num: { kind: 'slot', slot: 'heat' },
      den: { kind: 'lit', value: 2 },
      scale: 100,
    })
  })

  /** 验证修改倍数输入框会回写新倍数。 */
  it('倍数写回', async () => {
    const wrapper = mountEditor({
      kind: 'ratio',
      num: LIT,
      den: { kind: 'lit', value: 2 },
      scale: 100,
    })

    await wrapper.find('[data-test="expr-ratio-scale"]').setValue('1')

    expect(lastWrite(wrapper)).toMatchObject({ scale: 1 })
  })
})

/** 验证列表类算子的增删、修改与分隔符行为。 */
describe('列表三档', () => {
  /** 验证新增参数追加到列表末尾。 */
  it('加一项落在末尾', async () => {
    const wrapper = mountEditor({ kind: 'sum', of: [LIT] })

    await wrapper.find('[data-test="expr-arg-add"]').trigger('click')

    expect(lastWrite(wrapper)).toEqual({ kind: 'sum', of: [LIT, LIT] })
  })

  /** 验证删除操作仅移除目标参数。 */
  it('删一项只删被点名的那一个', async () => {
    const wrapper = mountEditor({
      kind: 'first',
      of: [LIT, { kind: 'slot', slot: 'heat' }],
    })

    await wrapper.find('[data-test="expr-arg-remove-0"]').trigger('click')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'first',
      of: [{ kind: 'slot', slot: 'heat' }],
    })
  })

  /** 验证仅剩一项参数时禁用删除按钮。 */
  it('最后一项删不得', () => {
    const wrapper = mountEditor({ kind: 'sum', of: [LIT] })
    const remove = wrapper.find('[data-test="expr-arg-remove-0"]')

    expect(remove.attributes('disabled')).toBeDefined()
    expect(remove.attributes('title')).toContain('至少保留一项')
  })

  /** 验证修改指定参数不影响其余项。 */
  it('改某一项只动那一项', () => {
    const wrapper = mountEditor({ kind: 'sum', of: [LIT, LIT] })
    const nested = wrapper.findAllComponents(ExprEditor)

    nested[1]?.vm.$emit('update:modelValue', { kind: 'lit', value: 7 })

    expect(lastWrite(wrapper)).toEqual({
      kind: 'sum',
      of: [LIT, { kind: 'lit', value: 7 }],
    })
  })

  /** 验证拼接分隔符按原样写回并保留空白。 */
  it('拼接的分隔符原样写回，不去空白', async () => {
    const wrapper = mountEditor({ kind: 'join', of: [LIT], sep: '' })

    await wrapper.find('[data-test="expr-sep"]').setValue(' · ')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'join',
      of: [LIT],
      sep: ' · ',
    })
  })

  /** 验证非拼接算子不展示分隔符输入框。 */
  it('只有拼接那一档摆分隔符', () => {
    expect(
      mountEditor({ kind: 'sum', of: [LIT] })
        .find('[data-test="expr-sep"]')
        .exists(),
    ).toBe(false)
  })
})

/** 验证槽位与字面量两种叶子节点的编辑契约。 */
describe('两种叶子', () => {
  /** 验证空白槽键显示移除提示。 */
  it('空槽键当场标红', () => {
    const wrapper = mountEditor({ kind: 'slot', slot: '  ' })

    expect(wrapper.text()).toContain('保存时将移除此表达式')
  })

  /** 验证输入槽键会回写更新。 */
  it('槽键写回', async () => {
    const wrapper = mountEditor({ kind: 'slot', slot: '' })

    await wrapper.find('[data-test="expr-slot"]').setValue('heat')

    expect(lastWrite(wrapper)).toEqual({ kind: 'slot', slot: 'heat' })
  })

  /** 验证数值字面量输入框回写数值。 */
  it('写死的数写回', async () => {
    const wrapper = mountEditor(LIT)

    await wrapper.find('[data-test="expr-lit-number"]').setValue('12')

    expect(lastWrite(wrapper)).toEqual({ kind: 'lit', value: 12 })
  })

  /** 验证从数值切换为文本形字面量时重置为空串。 */
  it('换成文本形时不把数带过去', async () => {
    const wrapper = mountEditor({ kind: 'lit', value: 12 })

    await wrapper.find('[data-test="expr-lit-text"]').trigger('click')

    expect(lastWrite(wrapper)).toEqual({ kind: 'lit', value: '' })
  })

  /** 验证文本形字面量保留原始空白写回。 */
  it('文本形写回的是原文', async () => {
    const wrapper = mountEditor({ kind: 'lit', value: 'kWh' })

    await wrapper.find('[data-test="expr-lit-string"]').setValue(' kW ')

    expect(lastWrite(wrapper)).toEqual({ kind: 'lit', value: ' kW ' })
  })

  /** 验证从文本形切换回数形字面量时重置为零。 */
  it('换回数形时给 0', async () => {
    const wrapper = mountEditor({ kind: 'lit', value: 'kWh' })

    await wrapper.find('[data-test="expr-lit-text"]').trigger('click')

    expect(lastWrite(wrapper)).toEqual(LIT)
  })
})
