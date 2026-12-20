/**
 * @fileoverview 图元字段面板契约测试，覆盖按图元类型分派、身份字段只读保护、取点请求转发与合并段事件。
 */
import { TWIN_2D_PRIM_KINDS, normalizePrims } from '@dt/twin2d'
import type { Twin2dPrim, Twin2dPrimKind } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PrimFields from '@/pages/Twin2dEditor/components/inspector/PrimFields.vue'

/**
 * 构造归一化后的图元夹具。
 * @param seed 图元初始字段
 */
function primOf(seed: Readonly<Record<string, unknown>>): Twin2dPrim {
  const one = normalizePrims([{ id: 'p1', ...seed }], 0)[0]
  if (one === undefined) throw new Error('样例图元没造出来')
  return one
}

/**
 * 按图元类型构造默认夹具。
 * @param kind 图元类型
 */
function prim(kind: Twin2dPrimKind): Twin2dPrim {
  return primOf({
    kind,
    ...(kind === 'vec' ? { shape: { kind: 'rect' } } : {}),
  })
}

/**
 * 挂载图元字段面板组件。
 * @param kind 图元类型
 * @param canPick 是否允许取点
 */
function mountFields(kind: Twin2dPrimKind = 'box', canPick = false) {
  return mount(PrimFields, { props: { modelValue: prim(kind), canPick } })
}

/** 图元字段面板挂载包装类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取最后一次提交的新图元对象。
 * @param wrapper 挂好的面板
 */
function lastWrite(wrapper: Wrapper): Twin2dPrim {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回图元')
  return events[events.length - 1]?.[0] as Twin2dPrim
}

/** 验证不同图元类型分派到对应的字段子面板。 */
describe('分派', () => {
  /** 验证全部图元类型均渲染对应类型的面板标记。 */
  it('四档各画各的面', () => {
    for (const kind of TWIN_2D_PRIM_KINDS) {
      const wrapper = mountFields(kind)

      expect(
        wrapper.find('[data-test="prim-fields"]').attributes('data-kind'),
        kind,
      ).toBe(kind)
    }
  })

  /** 验证盒图元展示盒专属字段。 */
  it('盒那一档摆的是盒自己的格子', () => {
    const wrapper = mountFields('box')

    expect(wrapper.find('[data-test="box-clip"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="txt-nowrap"]').exists()).toBe(false)
  })

  /** 验证矢量图元展示矢量专属字段。 */
  it('矢量那一档摆的是矢量自己的格子', () => {
    const wrapper = mountFields('vec')

    expect(wrapper.find('[data-test="vec-stretch"]').exists()).toBe(true)
  })

  /** 验证图标图元展示图标专属字段。 */
  it('图标那一档摆的是图标自己的格子', () => {
    const wrapper = mountFields('ico')

    expect(wrapper.find('[data-test="ico-kind"]').exists()).toBe(true)
  })

  /** 验证文本图元展示文本专属字段。 */
  it('文本那一档摆的是文本自己的格子', () => {
    const wrapper = mountFields('txt')

    expect(wrapper.find('[data-test="txt-nowrap"]').exists()).toBe(true)
  })

  /** 验证四类图元均包含通用基类字段。 */
  it('四档都摆得出基类那一段', () => {
    for (const kind of TWIN_2D_PRIM_KINDS) {
      const wrapper = mountFields(kind)

      expect(wrapper.find('[data-test="base-z"]').exists(), kind).toBe(true)
    }
  })
})

/** 验证图元标识与类型只读且修改时原样保留。 */
describe('身份', () => {
  /** 验证标识仅展示且不提供类型切换下拉。 */
  it('id 与类型只显示不给改', () => {
    const wrapper = mountFields('box')

    expect(wrapper.find('[data-test="prim-id"]').text()).toContain('p1')
    expect(wrapper.find('[data-test="prim-kind-select"]').exists()).toBe(false)
  })

  /** 验证修改字段后回传对象保留原标识与类型。 */
  it('改一格之后 id 与 kind 原样带回', async () => {
    const wrapper = mountFields('txt')

    await wrapper.find('[data-test="base-z"]').setValue('3')
    const next = lastWrite(wrapper)

    expect(next.id).toBe('p1')
    expect(next.kind).toBe('txt')
  })
})

/** 验证画布取点与结束取点事件的转发行为。 */
describe('取点', () => {
  /** 验证支持取点时转发 pick 请求。 */
  it('接得住时把请求转交上去', async () => {
    const poly = primOf({
      kind: 'vec',
      shape: {
        kind: 'poly',
        points: [
          [0, 0],
          [1, 1],
        ],
      },
    })
    const wrapper = mount(PrimFields, {
      props: { modelValue: poly, canPick: true },
    })

    await wrapper.find('[data-test="geometry-pick"]').trigger('click')

    expect(wrapper.emitted('pick')?.[0]).toEqual(['poly'])
  })

  /** 验证结束取点操作转发 pickEnd 事件。 */
  it('结束取点的请求也转交上去', async () => {
    const poly = primOf({
      kind: 'vec',
      shape: {
        kind: 'poly',
        points: [
          [0, 0],
          [1, 1],
        ],
      },
    })
    const wrapper = mount(PrimFields, {
      props: { modelValue: poly, canPick: true, picked: [[0, 0]] },
    })

    await wrapper.find('[data-test="geometry-pick-end"]').trigger('click')

    expect(wrapper.emitted('pickEnd')).toHaveLength(1)
  })

  /** 验证不支持取点时隐藏取点按钮。 */
  it('接不住时不摆取点键', () => {
    expect(
      mountFields('vec').find('[data-test="geometry-pick"]').exists(),
    ).toBe(false)
  })
})

/** 验证各类型图元面板的失焦断段与整枚提交出口。 */
describe('合并撤销的出口', () => {
  /** 验证四类图元面板失焦均向上转发 blur 事件。 */
  it('四档的 blur 都原样转上去', async () => {
    for (const kind of TWIN_2D_PRIM_KINDS) {
      const wrapper = mountFields(kind)

      await wrapper.find('[data-test="base-z"]').trigger('focusout')

      expect((wrapper.emitted('blur') ?? []).length, kind).toBeGreaterThan(0)
    }
  })

  /** 验证四类图元修改字段均向上提交完整图元。 */
  it('四档改一格都往上抛整枚图元', async () => {
    for (const kind of TWIN_2D_PRIM_KINDS) {
      const wrapper = mountFields(kind)

      await wrapper.find('[data-test="base-z"]').setValue('3')

      expect(lastWrite(wrapper).z, kind).toBe(3)
    }
  })
})
