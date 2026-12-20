/**
 * @fileoverview 变体字段组件契约测试，覆盖变体次序提示与移动、命中条件、根覆盖、图元覆盖及失焦事件转发。
 */
import { normalizePrims } from '@dt/twin2d'
import type { Twin2dPrim, Twin2dVariant } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import VariantFields from '@/pages/Twin2dEditor/components/inspector/VariantFields.vue'

// 两层图元树夹具
const PRIMS: readonly Twin2dPrim[] = normalizePrims(
  [
    {
      id: 'frame',
      kind: 'box',
      children: [
        { id: 'title', kind: 'txt' },
        { id: 'dot', kind: 'vec', shape: { kind: 'rect' } },
      ],
    },
  ],
  0,
)

/**
 * 构造变体配置夹具。
 * @param over 需要覆盖的变体字段
 */
function variant(over: Partial<Twin2dVariant> = {}): Twin2dVariant {
  return {
    id: 'v1',
    when: { kind: 'state', state: 'hover' },
    patch: {},
    rootPatch: {},
    ...over,
  }
}

/**
 * 挂载变体字段组件。
 * @param modelValue 变体对象
 * @param seat 次序与总数配置
 */
function mountFields(
  modelValue: Twin2dVariant = variant(),
  seat: { order?: number; total?: number } = {},
) {
  return mount(VariantFields, {
    props: {
      modelValue,
      prims: PRIMS,
      order: seat.order ?? 0,
      total: seat.total ?? 1,
    },
  })
}

/** 变体字段挂载包装类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取最后一次提交的变体对象。
 * @param wrapper 挂好的面板
 */
function lastWrite(wrapper: Wrapper): Twin2dVariant {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回变体')
  return events[events.length - 1]?.[0] as Twin2dVariant
}

/**
 * 按 data-test 查找下拉控件实例。
 * @param wrapper 挂好的面板
 * @param test 目标下拉的 data-test
 */
function selectAt(wrapper: Wrapper, test: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((one) => one.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这个下拉`)
  return found
}

/** 验证变体次序文案、优先级提示与前后移动请求。 */
describe('次序', () => {
  /** 验证展示当前序号与变体总数。 */
  it('第几条与共几条都写在面上', () => {
    const wrapper = mountFields(variant(), { order: 1, total: 3 })

    expect(wrapper.text()).toContain('第 2 条 / 共 3 条')
  })

  /** 验证展示后者优先规则提示及帮助说明弹窗。 */
  it('提示后面的规则优先，问号解释其他属性会保留', async () => {
    const wrapper = mountFields()
    expect(wrapper.get('[data-test="variant-order-hint"]').text()).toContain(
      '同一属性',
    )
    await wrapper.get('[aria-label="变体优先级说明"]').trigger('click')
    expect(document.querySelector('.dt-help-tip__text')?.textContent).toContain(
      '只由前一条设置的属性会保留',
    )
    wrapper.unmount()
  })

  /** 验证上移与下移按钮发出对应方向事件。 */
  it('往前挪与往后挪各出各的请求', async () => {
    const wrapper = mountFields(variant(), { order: 1, total: 3 })

    await wrapper.find('[data-test="variant-up"]').trigger('click')
    expect(wrapper.emitted('move')?.[0]).toEqual(['backward'])

    await wrapper.find('[data-test="variant-down"]').trigger('click')
    expect(wrapper.emitted('move')?.[1]).toEqual(['forward'])
  })

  /** 验证首条禁用上移且末条禁用下移。 */
  it('头一条上移与末一条下移都禁用', () => {
    const first = mountFields(variant(), { order: 0, total: 2 })
    const last = mountFields(variant(), { order: 1, total: 2 })

    expect(
      first.find('[data-test="variant-up"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      last.find('[data-test="variant-down"]').attributes('disabled'),
    ).toBeDefined()
  })
})

/** 验证变体命中条件的必填约束与类型切换。 */
describe('命中条件', () => {
  /** 验证命中条件区域不渲染清除按钮。 */
  it('条件是必填的，不摆清除键', () => {
    expect(mountFields().find('[data-test="cond-clear"]').exists()).toBe(false)
  })

  /** 验证切换条件类型写回对应 when 对象。 */
  it('换一档条件写回变体的 when', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'cond-kind').vm.$emit('update:modelValue', 'status')

    expect(lastWrite(wrapper).when).toEqual({ kind: 'status', in: ['alarm'] })
  })
})

/** 验证变体根属性覆盖编辑。 */
describe('根覆盖', () => {
  /** 验证开启根属性开关写回 rootPatch。 */
  it('打开一格写回变体的 rootPatch', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="root-lift-on"] input').setValue(true)

    expect(lastWrite(wrapper).rootPatch.lift).toBeDefined()
  })
})

/** 验证变体针对图元的覆盖补丁增删改与悬空提示。 */
describe('图元覆盖', () => {
  /** 验证覆盖新增下拉列出摊平后的全部图元。 */
  it('可选项按摊平后的图元树列', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountFields(),
      'variant-add-patch',
    ).props('options')

    expect(options.map((one) => one.value)).toEqual(['frame', 'title', 'dot'])
  })

  /** 验证覆盖新增下拉排除已覆盖图元。 */
  it('已经覆盖过的那一枚不再列', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountFields(variant({ patch: { frame: {} } })),
      'variant-add-patch',
    ).props('options')

    expect(options.map((one) => one.value)).toEqual(['title', 'dot'])
  })

  /** 验证选中图元后追加一条空覆盖记录。 */
  it('挑一枚就加一条空覆盖', () => {
    const wrapper = mountFields()

    selectAt(wrapper, 'variant-add-patch').vm.$emit('update:modelValue', 'dot')

    expect(lastWrite(wrapper).patch).toEqual({ dot: {} })
  })

  /** 验证重复选中已覆盖图元不提交变更。 */
  it('挑一枚已经覆盖过的什么都不写', () => {
    const wrapper = mountFields(variant({ patch: { dot: { hidden: true } } }))

    selectAt(wrapper, 'variant-add-patch').vm.$emit('update:modelValue', 'dot')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证每条被覆盖图元渲染独立编辑行。 */
  it('每一枚被覆盖的图元一行', () => {
    const wrapper = mountFields(variant({ patch: { frame: {}, dot: {} } }))

    expect(wrapper.find('[data-test="vpatch-row-frame"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="vpatch-row-dot"]').exists()).toBe(true)
  })

  /** 验证删除覆盖仅移除目标条目。 */
  it('撤掉整条只撤那一枚', async () => {
    const wrapper = mountFields(variant({ patch: { frame: {}, dot: {} } }))

    await wrapper.find('[data-test="vpatch-remove-frame"]').trigger('click')

    expect(Object.keys(lastWrite(wrapper).patch)).toEqual(['dot'])
  })

  /** 验证行内修改字段更新对应图元覆盖补丁。 */
  it('行里改一格写回那一枚的覆盖', async () => {
    const wrapper = mountFields(variant({ patch: { dot: {} } }))

    await wrapper
      .find('[data-test="vpatch-row-dot"] [data-test="base-z"]')
      .setValue('6')

    expect(lastWrite(wrapper).patch).toEqual({ dot: { z: 6 } })
  })

  /** 验证指向不存在图元的覆盖行显示悬空警示。 */
  it('指着不存在的图元时那一行标红', () => {
    const wrapper = mountFields(variant({ patch: { gone: {} } }))

    expect(wrapper.find('[data-test="vpatch-dangling-gone"]').exists()).toBe(
      true,
    )
  })

  /** 验证全部图元已覆盖时隐藏新增下拉。 */
  it('一枚都没剩下时不摆新增下拉', () => {
    const all = { frame: {}, title: {}, dot: {} }
    const wrapper = mountFields(variant({ patch: all }))

    expect(wrapper.find('[data-test="variant-add-patch"]').exists()).toBe(false)
  })
})

/** 验证各子区域失焦事件向上转发。 */
describe('合并撤销的出口', () => {
  /** 验证条件区域失焦向上转发 blur 事件。 */
  it('条件那一段的 blur 转上去', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="variant-when"]').trigger('focusout')

    expect((wrapper.emitted('blur') ?? []).length).toBeGreaterThan(0)
  })

  /** 验证图元覆盖行失焦向上转发 blur 事件。 */
  it('覆盖行的 blur 转上去', async () => {
    const wrapper = mountFields(variant({ patch: { dot: {} } }))

    await wrapper
      .find('[data-test="vpatch-row-dot"] [data-test="base-z"]')
      .trigger('focusout')

    expect((wrapper.emitted('blur') ?? []).length).toBeGreaterThan(0)
  })
})
