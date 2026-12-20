/** @fileoverview 矢量图元属性编辑组件契约测试，覆盖几何与坐标口径、取点请求透传、上色描边、局部渐变、基类联动及失焦事件。 */
import { normalizePrims } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import type { Twin2dPrim, Twin2dVecPrim } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import VecFields from '@/pages/Twin2dEditor/components/inspector/prim/VecFields.vue'

/**
 * 构造用于测试的矢量图元数据。
 * @param over 覆盖默认字段的属性对象
 */
function vecPrim(over: Readonly<Record<string, unknown>> = {}): Twin2dVecPrim {
  const one = normalizePrims(
    [{ id: 'p1', kind: 'vec', shape: { kind: 'rect' }, ...over }],
    0,
  )[0]
  if (one === undefined || one.kind !== 'vec')
    throw new Error('样例矢量没造出来')
  return one
}

/**
 * 挂载矢量图元属性编辑组件。
 * @param modelValue 初始矢量图元对象
 * @param canPick 是否允许触发画布取点操作
 */
function mountFields(modelValue: Twin2dVecPrim = vecPrim(), canPick = false) {
  return mount(VecFields, { props: { modelValue, canPick } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取组件最近一次向外写回的矢量图元。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dVecPrim {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回矢量')
  const one = events[events.length - 1]?.[0] as Twin2dPrim
  if (one.kind !== 'vec') throw new Error('写回的不是矢量')
  return one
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

/** 验证矢量几何参数与坐标口径编辑契约。 */
describe('几何', () => {
  /** 验证几何参数修改会写回图元的 shape 字段。 */
  it('几何那一格写回图元的 shape', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="geometry-w"]').setValue('0.8')

    expect(lastWrite(wrapper).shape).toMatchObject({ kind: 'rect', w: 0.8 })
  })

  /** 验证切换坐标口径时保持几何数值不变。 */
  it('坐标口径换档只换口径不换数', () => {
    const wrapper = mountFields(vecPrim({ coord: 'unit' }))

    selectAt(wrapper, 'geometry-coord').vm.$emit('update:modelValue', 'px')
    const next = lastWrite(wrapper)

    expect(next.coord).toBe('px')
    expect(next.shape).toEqual(vecPrim().shape)
  })

  /** 验证拉伸填满开关可切换并写回。 */
  it('拉伸填满是一个开关', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="vec-stretch"] input').setValue(true)

    expect(lastWrite(wrapper).stretch).toBe(true)
  })
})

/** 验证画布取点按钮显隐与事件透传契约。 */
describe('取点', () => {
  /** 验证未启用取点能力时不渲染取点按钮。 */
  it('上层接不住时不摆取点键', () => {
    expect(mountFields().find('[data-test="geometry-pick"]').exists()).toBe(
      false,
    )
  })

  /** 验证启用取点能力时点击按钮会透传形状类型事件。 */
  it('上层接得住时把请求原样转交', async () => {
    const wrapper = mountFields(
      vecPrim({
        shape: {
          kind: 'poly',
          points: [
            [0, 0],
            [1, 1],
          ],
        },
      }),
      true,
    )

    await wrapper.find('[data-test="geometry-pick"]').trigger('click')

    expect(wrapper.emitted('pick')?.[0]).toEqual(['poly'])
  })
})

/** 验证矢量填充与描边配置编辑契约。 */
describe('上色与描边', () => {
  /** 验证填充色修改会写回图元并经过安全校验。 */
  it('填充那一格写回图元的 fill', async () => {
    const wrapper = mountFields(
      vecPrim({ fill: { kind: 'color', color: 'red' } }),
    )

    await wrapper
      .find('[data-test="vec-fill"] .dt-color__text input')
      .setValue('url(a.png)')

    expect(lastWrite(wrapper).fill).toEqual({
      kind: 'color',
      color: 'currentColor',
    })
  })

  /** 验证描边列表为空时展示默认描边说明。 */
  it('描边空表时给一句说明', () => {
    expect(mountFields().text()).toContain('SVG 缺省的 1px')
  })

  /** 验证新增描边会写回图元的 strokes 字段。 */
  it('加一遍描边写回图元的 strokes', async () => {
    const wrapper = mountFields()

    await wrapper
      .find('[data-test="vec-strokes"] [data-test="stroke-add"]')
      .trigger('click')

    expect(lastWrite(wrapper).strokes).toHaveLength(1)
  })
})

/** 验证矢量图元局部渐变表联动契约。 */
describe('局部渐变', () => {
  /** 验证新增渐变会写回图元的 gradients 字段。 */
  it('加一条渐变写回图元的 gradients', async () => {
    const wrapper = mountFields()

    await wrapper
      .find('[data-test="vec-gradients"] [data-test="grad-add"]')
      .trigger('click')

    expect(lastWrite(wrapper).gradients).toHaveLength(1)
  })

  /** 验证当前填充引用的渐变条目会在渐变表中标识。 */
  it('填充正引着的那一条在渐变表上标出来', () => {
    const one = vecPrim({
      fill: { kind: 'gradient', id: 'g1' },
      gradients: [
        {
          kind: 'linear',
          id: 'g1',
          stops: [{ id: 's1', color: 'red', at: 0 }],
        },
      ],
    })

    expect(mountFields(one).text()).toContain('当前填充正在引用此渐变')
  })
})

/** 验证基类字段合并契约。 */
describe('基类', () => {
  /** 验证修改基类字段时保留矢量自身属性。 */
  it('基类那一段的改动连着矢量自己的字段一起交出去', async () => {
    const wrapper = mountFields(vecPrim({ stretch: true }))

    await wrapper.find('[data-test="base-z"]').setValue('2')

    const next = lastWrite(wrapper)
    expect(next.z).toBe(2)
    expect(next.stretch).toBe(true)
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证输入项失焦会向外发出 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountFields()

    await wrapper.find('[data-test="base-z"]').trigger('focusout')

    expect((wrapper.emitted('blur') ?? []).length).toBeGreaterThan(0)
  })
})
