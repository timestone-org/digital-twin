/** @fileoverview 验证距离字段按当前参考系读取距离、统一小数口径并在无结果时拒绝写回。 */
import type { TwinDistanceRule } from '@dt/twin-config'
import { DtButton, DtSelect, useToast } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import DistanceField from '@/pages/TwinEditor/components/fields/DistanceField.vue'
import {
  provideTwinMeasure,
  type TwinMeasureDistance,
} from '@/pages/TwinEditor/scripts/twinMeasure'

const LABEL = '远于此距离隐藏' // 测试字段标签
const RULE: TwinDistanceRule = { ref: 'orbit', value: 10 } // 默认测试距离规则

/**
 * 挂载注入测距回调的距离字段测试宿主。
 * @param measure 测距回调替身
 * @param modelValue 初始距离阈值规则
 */
function mountField(
  measure: TwinMeasureDistance,
  modelValue: TwinDistanceRule | null = RULE,
) {
  const writes: (TwinDistanceRule | null)[] = []
  const host = defineComponent({
    /** 注入测距能力并渲染距离字段组件。 */
    setup() {
      provideTwinMeasure(measure)
      return () =>
        h(DistanceField, {
          modelValue,
          label: LABEL,
          'onUpdate:modelValue': (next: TwinDistanceRule | null) =>
            writes.push(next),
        })
    },
  })
  return { wrapper: mount(host), writes }
}

/**
 * 获取候选按钮列表中的测距按钮。
 * @param found 查找到的按钮组件列表
 */
function ruler(
  found: readonly { trigger: (event: string) => Promise<void> }[],
) {
  const button = found[0]
  if (button === undefined) throw new Error('没有获取当前距离的按钮')
  return button
}

beforeEach(() => {
  useToast().clear()
})

/** 验证距离字段的测距获取、参考系说明与空值防护契约。 */
describe('获取当前距离', () => {
  /** 验证参考系说明支持点击打开并展示三种参考系定义。 */
  it('每项阈值的参考系有可聚焦的字段说明', async () => {
    const { wrapper } = mountField(() => 12)
    const name = `${LABEL}参考系说明`
    const toggle = wrapper.get(`button[aria-label="${name}"]`)
    await toggle.trigger('click')
    const dialog = document.querySelector(
      `[role="dialog"][aria-label="${name}"]`,
    )
    expect(dialog?.textContent).toContain('相机')
    expect(dialog?.textContent).toContain('轨道中心')
    expect(dialog?.textContent).toContain('部件中心')
    wrapper.unmount()
  })

  /** 验证测距结果写入阈值且保留原有参考系。 */
  it('把量出来的数填进阈值，参考系原样留着', async () => {
    const { wrapper, writes } = mountField(() => 42.5)

    await ruler(wrapper.findAllComponents(DtButton)).trigger('click')

    expect(writes).toEqual([{ ref: 'orbit', value: 42.5 }])
  })

  /** 验证测距请求携带当前配置的参考系。 */
  it('量的是当前那个参考系，不是恒定的某一档', async () => {
    const measure = vi.fn<TwinMeasureDistance>(() => 7)
    const { wrapper } = mountField(measure, { ref: 'part-center', value: 3 })

    await ruler(wrapper.findAllComponents(DtButton)).trigger('click')

    expect(measure).toHaveBeenCalledWith('part-center')
  })

  /** 验证测距结果按统一小数位舍入后写回阈值。 */
  it('小数位与读数同一套口径，不把一串长小数塞进表单', async () => {
    const { wrapper, writes } = mountField(() => 12.345678)

    await ruler(wrapper.findAllComponents(DtButton)).trigger('click')

    expect(writes).toEqual([{ ref: 'orbit', value: 12.35 }])
  })

  /** 验证测距为空时不写回阈值并给出具体原因提示。 */
  it('量不出时一个字都不写回，并说清是哪一档量不出', async () => {
    const { wrapper, writes } = mountField(() => null, {
      ref: 'part-center',
      value: 3,
    })

    await ruler(wrapper.findAllComponents(DtButton)).trigger('click')

    expect(writes).toEqual([])
    const messages = useToast().toasts.value.map((item) => item.message)
    expect(messages.join(' ')).toContain('当前对象不是部件')
  })

  /** 验证未提供测距能力时点击按钮不写回且不报错。 */
  it('没有测距来源时按钮不写回，也不炸', async () => {
    const wrapper = mount(DistanceField, {
      props: { modelValue: RULE, label: LABEL },
    })

    await ruler(wrapper.findAllComponents(DtButton)).trigger('click')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证规则为空时不渲染测距按钮与参考系选择框。 */
  it('整条没配时不摆尺子——没有阈值可填', () => {
    const { wrapper } = mountField(() => 42.5, null)

    expect(wrapper.findAllComponents(DtButton)).toHaveLength(0)
    expect(wrapper.findAllComponents(DtSelect)).toHaveLength(0)
  })
})
