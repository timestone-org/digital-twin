/** @fileoverview 局部渐变列表编辑组件契约测试，覆盖增删、引用高亮、类型切换、坐标编辑、色标管理与失焦事件。 */
import type { Twin2dGradient, Twin2dGradientStop } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import GradientList from '@/pages/Twin2dEditor/components/inspector/prim/GradientList.vue'

/** 线性渐变类型别名。 */
type LinearGradient = Extract<Twin2dGradient, { kind: 'linear' }>
/** 径向渐变类型别名。 */
type RadialGradient = Extract<Twin2dGradient, { kind: 'radial' }>

/**
 * 构造用于测试的线性渐变数据。
 * @param over 覆盖默认字段的属性对象
 */
function linear(
  over: Partial<Omit<LinearGradient, 'kind'>> = {},
): LinearGradient {
  return {
    kind: 'linear',
    id: 'g1',
    x1: 0,
    y1: 0,
    x2: 1,
    y2: 0,
    stops: [{ id: 'g1-a', color: 'red', at: 0 }],
    ...over,
  }
}

/**
 * 构造用于测试的径向渐变数据。
 * @param stops 渐变色标列表
 */
function radial(stops: readonly Twin2dGradientStop[] = []): RadialGradient {
  return {
    kind: 'radial',
    id: 'g1',
    cx: 0.5,
    cy: 0.5,
    r: 0.5,
    fx: 0.5,
    fy: 0.5,
    stops,
  }
}

/**
 * 挂载局部渐变列表编辑组件。
 * @param rows 初始渐变列表
 * @param usedId 当前正被引用的渐变标识
 */
function mountList(rows: readonly Twin2dGradient[] = [linear()], usedId = '') {
  return mount(GradientList, {
    props: { modelValue: rows, usedId, hint: '还没有渐变' },
  })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 获取组件最近一次向外写回的渐变列表。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): readonly Twin2dGradient[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回渐变表')
  return events[events.length - 1]?.[0] as readonly Twin2dGradient[]
}

/**
 * 按 data-test 查找下拉选择器组件。
 * @param wrapper 组件挂载包装器
 * @param test 目标 data-test 标识
 */
function selectAt(wrapper: Wrapper, test: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((one) => one.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这个下拉`)
  return found
}

/** 验证局部渐变条目增删与引用提示契约。 */
describe('增删', () => {
  /** 验证空表时展示空状态说明与新增按钮。 */
  it('空表时给说明与新增键', () => {
    const wrapper = mountList([])

    expect(wrapper.text()).toContain('还没有渐变')
    expect(wrapper.find('[data-test="grad-add"]').exists()).toBe(true)
  })

  /** 验证新增渐变条目默认包含多个色标。 */
  it('新增一条落地就有两个色标', async () => {
    const wrapper = mountList([])

    await wrapper.find('[data-test="grad-add"]').trigger('click')
    const rows = lastWrite(wrapper)

    expect(rows).toHaveLength(1)
    expect(rows[0]?.stops.length).toBeGreaterThan(1)
  })

  /** 验证新增渐变条目的标识不与已有标识冲突。 */
  it('新条目的 id 不与已有的重名', async () => {
    const wrapper = mountList([linear({ id: 'grad-aaaaaa' })])

    await wrapper.find('[data-test="grad-add"]').trigger('click')

    expect(lastWrite(wrapper)[1]?.id).not.toBe('grad-aaaaaa')
  })

  /** 验证删除操作仅移除目标渐变条目。 */
  it('删除只删被点名的那一条', async () => {
    const wrapper = mountList([linear(), linear({ id: 'g2' })])

    await wrapper.find('[data-test="grad-remove-g1"]').trigger('click')

    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['g2'])
  })

  /** 验证正被填充引用的渐变条目展示引用提示。 */
  it('正被填充引着的那一条先标出来', () => {
    expect(mountList([linear()], 'g1').text()).toContain(
      '当前填充正在引用此渐变',
    )
    expect(mountList([linear()]).text()).not.toContain('当前填充正在引用此渐变')
  })
})

/** 验证线性与径向渐变切换及坐标编辑契约。 */
describe('两档互换', () => {
  /** 验证切换至径向渐变时保留原有色标。 */
  it('换径向时色标跟着过去', () => {
    const wrapper = mountList()

    selectAt(wrapper, 'grad-kind-g1').vm.$emit('update:modelValue', 'radial')
    const row = lastWrite(wrapper)[0]

    expect(row?.kind).toBe('radial')
    expect(row?.stops).toHaveLength(1)
  })

  /** 验证重复选择当前类型或非法类型时不触发写回。 */
  it('换成本来那一档与认不出的档位都不写回', () => {
    const wrapper = mountList()

    selectAt(wrapper, 'grad-kind-g1').vm.$emit('update:modelValue', 'linear')
    selectAt(wrapper, 'grad-kind-g1').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证线性与径向渐变各自展示对应的坐标输入项。 */
  it('线性四格与径向五格各摆各的', () => {
    const one = mountList()
    const other = mountList([radial()])

    expect(one.find('[data-test="grad-x1-g1"]').exists()).toBe(true)
    expect(one.find('[data-test="grad-cx-g1"]').exists()).toBe(false)
    expect(other.find('[data-test="grad-cx-g1"]').exists()).toBe(true)
    expect(other.find('[data-test="grad-x1-g1"]').exists()).toBe(false)
  })

  /** 验证线性渐变坐标修改可正确写回。 */
  it('线性坐标写得进去', async () => {
    const wrapper = mountList()

    await wrapper.find('[data-test="grad-y2-g1"]').setValue('1')

    expect(lastWrite(wrapper)[0]).toMatchObject({ kind: 'linear', y2: 1 })
  })

  /** 验证径向渐变坐标修改可正确写回。 */
  it('径向坐标写得进去', async () => {
    const wrapper = mountList([radial()])

    await wrapper.find('[data-test="grad-r-g1"]').setValue('0.8')

    expect(lastWrite(wrapper)[0]).toMatchObject({ kind: 'radial', r: 0.8 })
  })
})

/** 验证渐变色标增删与取值校验契约。 */
describe('色标', () => {
  /** 验证新增色标会追加到色标列表末尾。 */
  it('加一个色标落在末尾', async () => {
    const wrapper = mountList()

    await wrapper.find('[data-test="grad-stop-add-g1"]').trigger('click')

    expect(lastWrite(wrapper)[0]?.stops).toHaveLength(2)
  })

  /** 验证删除色标仅移除被点击的那一项。 */
  it('删一个色标只删那一个', async () => {
    const wrapper = mountList([
      linear({
        stops: [
          { id: 's1', color: 'red', at: 0 },
          { id: 's2', color: 'blue', at: 1 },
        ],
      }),
    ])

    await wrapper.find('[data-test="grad-stop-remove-s1"]').trigger('click')

    expect(lastWrite(wrapper)[0]?.stops.map((one) => one.id)).toEqual(['s2'])
  })

  /** 验证色标位置会被钳制在 0 到 1 区间。 */
  it('色标位置夹在 0 到 1', async () => {
    const wrapper = mountList()

    await wrapper.find('[data-test="grad-at-g1-a"]').setValue('3')

    expect(lastWrite(wrapper)[0]?.stops[0]?.at).toBe(1)
  })

  /** 验证非法的色标颜色会被回落为安全颜色。 */
  it('色标颜色经消毒', async () => {
    const wrapper = mountList()

    await wrapper
      .find('[data-test="grad-stop-g1-a"] .dt-color__text input')
      .setValue('url(a.png)')

    expect(lastWrite(wrapper)[0]?.stops[0]?.color).toBe('currentColor')
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证色标输入失焦会向外发出一次 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountList()

    await wrapper.find('[data-test="grad-at-g1-a"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
