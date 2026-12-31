/** @fileoverview 染色档位行的命中方式切换、取值编辑与排序删除测试。 */
import type { TwinTintStop } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TintStopRow from '@/pages/TwinEditor/components/fields/TintStopRow.vue'

/**
 * 构造测试用染色档位对象。
 * @param over 档位字段覆盖项
 */
function stop(over: Partial<TwinTintStop> = {}): TwinTintStop {
  return {
    id: 's1',
    match: 'range',
    from: null,
    to: null,
    equals: '',
    color: '',
    label: '',
    ...over,
  }
}

/**
 * 挂载染色档位行组件。
 * @param over 档位字段覆盖项
 * @param index 当前档位索引
 * @param total 档位总数
 */
function mountRow(over: Partial<TwinTintStop> = {}, index = 0, total = 3) {
  return mount(TintStopRow, {
    props: { modelValue: stop(over), index, total, swatches: [] },
  })
}

/** 染色档位行测试挂载包装类型。 */
type Wrapper = ReturnType<typeof mountRow>

/**
 * 读取最近一次整份写回的档位对象。
 * @param wrapper 组件挂载包装
 */
function lastWrite(wrapper: Wrapper): TwinTintStop {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回档位')
  return events[events.length - 1]?.[0] as TwinTintStop
}

/** 验证区间与等值命中方式的控件切换与写回。 */
describe('命中方式', () => {
  /** 验证区间档位展示上下界输入框及开闭说明。 */
  it('区间档摆两个数字框，并写明上界不含', () => {
    const wrapper = mountRow({ match: 'range' })

    expect(wrapper.find('input[aria-label="下界（含）"]').exists()).toBe(true)
    expect(wrapper.find('input[aria-label="上界（不含）"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('≤ 值 <')
  })

  /** 验证等值档位仅展示单一文本框。 */
  it('等值档只摆一个文本框，数值与状态码共用它', () => {
    const wrapper = mountRow({ match: 'equals' })

    expect(wrapper.find('input[aria-label="等于"]').exists()).toBe(true)
    expect(wrapper.find('input[aria-label="下界（含）"]').exists()).toBe(false)
  })

  /** 验证切换命中方式时保留两侧已填取值。 */
  it('切命中方式只改这一项，已填的两边取值都留着', async () => {
    const wrapper = mountRow({ match: 'range', from: 10, equals: 'run' })

    const toEquals = wrapper
      .findAll('button')
      .find((item) => item.text() === '等于某值')
    await toEquals?.trigger('click')

    expect(lastWrite(wrapper)).toMatchObject({
      match: 'equals',
      from: 10,
      equals: 'run',
    })
  })
})

/** 验证上下界与档位说明的输入写回行为。 */
describe('取值', () => {
  /** 验证清空下界写回 null 而非 0。 */
  it('清空下界写回 null，不是 0', async () => {
    const wrapper = mountRow({ match: 'range', from: 10 })

    await wrapper.find('input[aria-label="下界（含）"]').setValue('')

    expect(lastWrite(wrapper).from).toBeNull()
  })

  /** 验证填写上界写回对应数值。 */
  it('填上界写回数字', async () => {
    const wrapper = mountRow({ match: 'range' })

    await wrapper.find('input[aria-label="上界（不含）"]').setValue('80')

    expect(lastWrite(wrapper).to).toBe(80)
  })

  /** 验证档位说明输入后整份写回。 */
  it('档位说明整份写回', async () => {
    const wrapper = mountRow()

    await wrapper.find('input[aria-label="档位说明"]').setValue('偏高')

    expect(lastWrite(wrapper).label).toBe('偏高')
  })
})

/** 验证档位移动、删除事件与行号展示。 */
describe('挪动与删除', () => {
  /** 验证上移与下移按钮分别抛出对应方向值。 */
  it('上下移各上抛一个方向', async () => {
    const wrapper = mountRow({}, 1)

    await wrapper.find('button[aria-label="上移档位"]').trigger('click')
    await wrapper.find('button[aria-label="下移档位"]').trigger('click')

    expect(wrapper.emitted('move')).toEqual([[-1], [1]])
  })

  /** 验证删除按钮抛出移除事件。 */
  it('删除只上抛一个信号，由上层整份重建', async () => {
    const wrapper = mountRow()

    await wrapper.find('button[aria-label="删除档位"]').trigger('click')

    expect(wrapper.emitted('remove')).toHaveLength(1)
  })

  /** 验证展示行号从 1 开始计数。 */
  it('行号从 1 起，与档位表上的顺序一致', () => {
    expect(mountRow({}, 2).text()).toContain('第 3 档')
  })
})
