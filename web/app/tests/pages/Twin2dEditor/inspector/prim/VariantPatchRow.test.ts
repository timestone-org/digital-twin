/** @fileoverview 变体图元补丁行组件契约测试，覆盖悬空目标警示、已覆盖键展示与撤销、增量补丁合并及失焦事件。 */
import { normalizePrims } from '@dt/twin2d'
import type { Twin2dPrim, Twin2dPrimPatch } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import VariantPatchRow from '@/pages/Twin2dEditor/components/inspector/prim/VariantPatchRow.vue'

/**
 * 构造用于测试的盒图元数据。
 * @param over 覆盖默认字段的属性对象
 */
function boxPrim(over: Readonly<Record<string, unknown>> = {}): Twin2dPrim {
  const one = normalizePrims([{ id: 'frame', kind: 'box', ...over }], 0)[0]
  if (one === undefined) throw new Error('样例图元没造出来')
  return one
}

/**
 * 挂载变体图元补丁行组件。
 * @param patch 初始图元补丁对象
 * @param base 基础图元对象，不存在时为 null
 */
function mountRow(
  patch: Twin2dPrimPatch = {},
  base: Twin2dPrim | null = boxPrim(),
) {
  return mount(VariantPatchRow, { props: { primId: 'frame', base, patch } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountRow>

/**
 * 获取组件最近一次向外写回的补丁对象。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dPrimPatch {
  const events = wrapper.emitted('update')
  if (!events?.length) throw new Error('没有写回覆盖')
  return events[events.length - 1]?.[0] as Twin2dPrimPatch
}

/** 验证目标图元缺失时的警示与禁用契约。 */
describe('指空', () => {
  /** 验证目标图元不存在时显示悬空警示。 */
  it('样式里没有这枚图元时当场标红', () => {
    const wrapper = mountRow({}, null)

    expect(wrapper.find('[data-test="vpatch-dangling-frame"]').exists()).toBe(
      true,
    )
  })

  /** 验证目标图元不存在时不渲染图元编辑表单。 */
  it('指空时不摆图元那一面', () => {
    expect(mountRow({}, null).find('[data-test="prim-fields"]').exists()).toBe(
      false,
    )
  })

  /** 验证目标图元存在时不显示悬空警示。 */
  it('指得到时不标红', () => {
    expect(
      mountRow().find('[data-test="vpatch-dangling-frame"]').exists(),
    ).toBe(false)
  })
})

/** 验证已覆盖字段列表展示与清除操作契约。 */
describe('盖住了哪几格', () => {
  /** 验证无覆盖字段时展示空提示文案。 */
  it('一格都没盖时给一句说明', () => {
    expect(mountRow().text()).toContain('还没盖住任何一格')
  })

  /** 验证已覆盖字段以中文名称逐项展示。 */
  it('盖住的那几格逐格摆出来，写的是中文名', () => {
    const wrapper = mountRow({ hidden: true, opacity: 0.5 })

    expect(
      wrapper.find('[data-test="vpatch-clear-frame-hidden"]').exists(),
    ).toBe(true)
    expect(wrapper.text()).toContain('不透明度')
  })

  /** 验证清除单个覆盖字段时保留其他覆盖键。 */
  it('点一格就把那一格撤掉，别的留着', async () => {
    const wrapper = mountRow({ hidden: true, opacity: 0.5 })

    await wrapper
      .find('[data-test="vpatch-clear-frame-hidden"]')
      .trigger('click')

    expect(lastWrite(wrapper)).toEqual({ opacity: 0.5 })
  })

  /** 验证移除整条补丁会发出 remove 事件。 */
  it('整条撤掉走的是另一个出口', async () => {
    const wrapper = mountRow({ hidden: true })

    await wrapper.find('[data-test="vpatch-remove-frame"]').trigger('click')

    expect(wrapper.emitted('remove')).toHaveLength(1)
  })
})

/** 验证基于合并视图编辑并生成增量补丁契约。 */
describe('编的是盖过之后的样子', () => {
  /** 验证编辑表单展示基础图元被补丁覆盖后的值。 */
  it('图元那一面上是补丁盖过之后的取值', () => {
    const wrapper = mountRow({ z: 7 })
    const box = wrapper.find('[data-test="base-z"]').element as HTMLInputElement

    expect(box.value).toBe('7')
  })

  /** 验证仅实际修改的字段会被写入补丁。 */
  it('改一格只把那一格写进补丁', async () => {
    const wrapper = mountRow()

    await wrapper.find('[data-test="base-z"]').setValue('9')

    expect(lastWrite(wrapper)).toEqual({ z: 9 })
  })

  /** 验证新增覆盖项时保留已有补丁键。 */
  it('已经盖住的那几格照旧留着', async () => {
    const wrapper = mountRow({ hidden: true })

    await wrapper.find('[data-test="base-opacity"]').setValue('0.4')

    expect(lastWrite(wrapper)).toEqual({ hidden: true, opacity: 0.4 })
  })

  /** 验证标识、类型与子树字段不会被写入补丁。 */
  it('身份与子树进不了补丁', async () => {
    const wrapper = mountRow(
      {},
      boxPrim({ children: [{ id: 'c1', kind: 'txt' }] }),
    )

    await wrapper.find('[data-test="base-z"]').setValue('2')
    const next = lastWrite(wrapper)

    expect('id' in next).toBe(false)
    expect('kind' in next).toBe(false)
    expect('children' in next).toBe(false)
  })

  /** 验证盒图元专属属性同样支持补丁覆盖。 */
  it('盒自己的那几格也盖得住', async () => {
    const wrapper = mountRow()

    await wrapper.find('[data-test="box-clip"] input').setValue(true)

    expect(lastWrite(wrapper)).toEqual({ clip: true })
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证子输入项失焦会向外发出 blur 事件。 */
  it('失焦转出 blur', async () => {
    const wrapper = mountRow()

    await wrapper.find('[data-test="base-z"]').trigger('focusout')

    expect((wrapper.emitted('blur') ?? []).length).toBeGreaterThan(0)
  })
})
