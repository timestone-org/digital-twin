/** @fileoverview 变体条件编辑组件契约测试，覆盖七类条件切换、嵌套取反上限、缺值提示、数据槽快选与失焦事件。 */
import {
  TWIN_2D_CONDITION_KINDS,
  normalizeCondition,
  normalizeNodeStyles,
} from '@dt/twin2d'
import type { Twin2dCondition } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ConditionField from '@/pages/Twin2dEditor/components/inspector/prim/ConditionField.vue'

const HOVER: Twin2dCondition = { kind: 'state', state: 'hover' } // 默认悬停状态条件

/**
 * 挂载条件编辑组件。
 * @param modelValue 初始条件值，可为空
 * @param extra 附加嵌套深度与必填属性
 */
function mountField(
  modelValue: Twin2dCondition | null,
  extra: { depth?: number; required?: boolean } = {},
) {
  return mount(ConditionField, { props: { modelValue, ...extra } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 获取组件最近一次向外写回的条件值。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dCondition | null {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回条件')
  return events[events.length - 1]?.[0] as Twin2dCondition | null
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

/**
 * 构造指定嵌套层数的取反条件。
 * @param count 取反嵌套层数
 */
function nested(count: number): Twin2dCondition {
  let cond: Twin2dCondition = HOVER
  for (let round = 0; round < count; round += 1)
    cond = { kind: 'not', of: cond }
  return cond
}

/** 验证条件类型档位切换与新增契约。 */
describe('档位', () => {
  /** 验证条件类型下拉包含全部七种条件。 */
  it('七档一档不少', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountField(HOVER),
      'cond-kind',
    ).props('options')

    expect(options.map((one) => one.value)).toEqual([
      ...TWIN_2D_CONDITION_KINDS,
    ])
  })

  /** 验证无条件时仅展示新增按钮。 */
  it('还没有条件时只摆一个新增键', () => {
    const wrapper = mountField(null)

    expect(wrapper.find('[data-test="cond-add"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="cond-kind"]').exists()).toBe(false)
  })

  /** 验证点击新增会生成可通过归一化的有效条件。 */
  it('新增给的是一条立得住的条件', async () => {
    const wrapper = mountField(null)

    await wrapper.find('[data-test="cond-add"]').trigger('click')

    expect(normalizeCondition(lastWrite(wrapper))).not.toBeNull()
  })

  /** 验证切换至其他所有条件类型都能输出对应 kind。 */
  it('换档给的每一档都认得出 kind', () => {
    const from: Twin2dCondition = { kind: 'tag', key: 'k', in: ['a'] }
    const others = TWIN_2D_CONDITION_KINDS.filter((one) => one !== 'tag')

    for (const kind of others) {
      const wrapper = mountField(from)

      selectAt(wrapper, 'cond-kind').vm.$emit('update:modelValue', kind)

      expect(lastWrite(wrapper)?.kind, kind).toBe(kind)
    }
  })

  /** 验证切换至默认完备的条件类型可保留通过归一化。 */
  it('换档给的每一档落盘时都留得住', () => {
    const from: Twin2dCondition = { kind: 'tag', key: 'k', in: ['a'] }
    const filled = ['state', 'status', 'not']

    for (const kind of filled) {
      const wrapper = mountField(from)

      selectAt(wrapper, 'cond-kind').vm.$emit('update:modelValue', kind)

      expect(normalizeCondition(lastWrite(wrapper)), kind).not.toBeNull()
    }
  })

  /** 验证切换为取反条件时包裹当前条件。 */
  it('换成取反时把当下这条收进去', () => {
    const wrapper = mountField({ kind: 'status', in: ['alarm'] })

    selectAt(wrapper, 'cond-kind').vm.$emit('update:modelValue', 'not')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'not',
      of: { kind: 'status', in: ['alarm'] },
    })
  })

  /** 验证重复选择当前条件类型不触发写回。 */
  it('换成本来那一档什么都不写', () => {
    const wrapper = mountField(HOVER)

    selectAt(wrapper, 'cond-kind').vm.$emit('update:modelValue', 'state')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证非法条件类型不触发写回。 */
  it('认不出的档位什么都不写', () => {
    const wrapper = mountField(HOVER)

    selectAt(wrapper, 'cond-kind').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证取反条件嵌套层数上限与子条件编辑契约。 */
describe('取反的层数', () => {
  /** 验证四层嵌套取反仍可通过归一化。 */
  it('四层取反落盘时留得住', () => {
    expect(normalizeCondition(nested(4))).not.toBeNull()
  })

  /** 验证五层嵌套取反会被归一化判定为无效。 */
  it('五层取反落盘时整条被丢掉', () => {
    expect(normalizeCondition(nested(5))).toBeNull()
  })

  /** 验证达到最大深度时取反选项被禁用。 */
  it('最深那一层的取反禁用', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountField(HOVER, { depth: 3 }),
      'cond-kind',
    ).props('options')

    expect(options.find((one) => one.value === 'not')?.disabled).toBe(true)
  })

  /** 验证未达到最大深度时取反选项可用。 */
  it('浅一层时取反放开', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountField(HOVER, { depth: 2 }),
      'cond-kind',
    ).props('options')

    expect(options.find((one) => one.value === 'not')?.disabled).toBe(false)
  })

  /** 验证达到最大深度时阻止切换为取反条件。 */
  it('最深那一层挡住换成取反', () => {
    const wrapper = mountField(HOVER, { depth: 3 })

    selectAt(wrapper, 'cond-kind').vm.$emit('update:modelValue', 'not')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证修改内层取反子条件后会包裹回外层写回。 */
  it('取反里面那一条改了照样包回来', () => {
    const wrapper = mountField({ kind: 'not', of: HOVER })
    const kinds = wrapper
      .findAllComponents(DtSelect)
      .filter((one) => one.attributes('data-test') === 'cond-kind')

    kinds[1]?.vm.$emit('update:modelValue', 'status')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'not',
      of: { kind: 'status', in: ['alarm'] },
    })
  })

  /** 验证内层取反子条件为必填且不展示清除按钮。 */
  it('取反里面那一条是必填的，不摆清除键', () => {
    const wrapper = mountField({ kind: 'not', of: HOVER })

    expect(wrapper.findAll('[data-test="cond-clear"]')).toHaveLength(1)
  })
})

/** 验证运行状态条件编辑与空选提示契约。 */
describe('运行状态', () => {
  /** 验证勾选状态项按预定义顺序输出。 */
  it('勾一档按闭合表的次序收', async () => {
    const wrapper = mountField({ kind: 'status', in: ['alarm'] })

    await wrapper.find('[data-test="cond-status-online"] input').setValue(true)

    expect(lastWrite(wrapper)).toEqual({
      kind: 'status',
      in: ['online', 'alarm'],
    })
  })

  /** 验证未选中任何运行状态时显示错误提示。 */
  it('一档都不勾时当场标红', async () => {
    const wrapper = mountField({ kind: 'status', in: ['alarm'] })

    await wrapper.find('[data-test="cond-status-alarm"] input').setValue(false)
    await wrapper.setProps({ modelValue: { kind: 'status', in: [] } })

    expect(wrapper.find('[data-test="cond-status-empty"]').exists()).toBe(true)
  })
})

/** 验证节点标签条件编辑与校验提示契约。 */
describe('节点标签', () => {
  /** 验证标签键为空时显示错误提示。 */
  it('空键当场标红', () => {
    const wrapper = mountField({ kind: 'tag', key: '', in: ['a'] })

    expect(wrapper.find('[data-test="cond-tag-key"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('没有标签键')
  })

  /** 验证修改标签键会写回条件对象。 */
  it('键写回文档', async () => {
    const wrapper = mountField({ kind: 'tag', key: '', in: ['a'] })

    await wrapper.find('[data-test="cond-tag-key"]').setValue('subtype')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'tag',
      key: 'subtype',
      in: ['a'],
    })
  })

  /** 验证标签取值名单会拆分并写回条件。 */
  it('名单写回这一档自己的键', async () => {
    const wrapper = mountField({ kind: 'tag', key: 'subtype', in: [] })

    await wrapper.find('[data-test="cond-list"] input').setValue('a, b')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'tag',
      key: 'subtype',
      in: ['a', 'b'],
    })
  })

  /** 验证标签取值名单为空时显示错误提示。 */
  it('空名单当场标红', () => {
    const wrapper = mountField({ kind: 'tag', key: 'subtype', in: [] })

    expect(wrapper.text()).toContain('空名单')
  })
})

/** 验证槽位读数条件编辑与校验契约。 */
describe('槽位读数', () => {
  /** 验证槽键为空时显示错误提示。 */
  it('空槽键当场标红', () => {
    const cond: Twin2dCondition = {
      kind: 'slot',
      slot: '',
      op: 'gte',
      value: 1,
      value2: null,
    }

    expect(mountField(cond).text()).toContain('没有槽键')
  })

  /** 验证阈值留空时显示错误提示。 */
  it('界值留空时当场标红', () => {
    const cond: Twin2dCondition = {
      kind: 'slot',
      slot: 'heat',
      op: 'gte',
      value: null,
      value2: null,
    }

    expect(mountField(cond).text()).toContain('永不成立')
  })

  /** 验证仅区间类比较算子展示第二个界值输入。 */
  it('只有区间那两档才摆第二个界', () => {
    const one: Twin2dCondition = {
      kind: 'slot',
      slot: 'heat',
      op: 'gte',
      value: 1,
      value2: null,
    }
    const both: Twin2dCondition = { ...one, op: 'between' }

    expect(mountField(one).find('[data-test="cond-value2"]').exists()).toBe(
      false,
    )
    expect(mountField(both).find('[data-test="cond-value2"]').exists()).toBe(
      true,
    )
  })

  /** 验证界值与比较算子可独立修改写回。 */
  it('界值与算子各写各的', async () => {
    const cond: Twin2dCondition = {
      kind: 'slot',
      slot: 'heat',
      op: 'gte',
      value: null,
      value2: null,
    }
    const wrapper = mountField(cond)

    await wrapper.find('[data-test="cond-value"]').setValue('40')
    expect(lastWrite(wrapper)).toEqual({ ...cond, value: 40 })

    selectAt(wrapper, 'cond-op').vm.$emit('update:modelValue', 'lt')
    expect(lastWrite(wrapper)).toEqual({ ...cond, op: 'lt' })
  })

  /** 验证非法比较算子不触发写回。 */
  it('认不出的算子不写回', () => {
    const cond: Twin2dCondition = {
      kind: 'slot',
      slot: 'heat',
      op: 'gte',
      value: 1,
      value2: null,
    }
    const wrapper = mountField(cond)

    selectAt(wrapper, 'cond-op').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证槽位存在性条件编辑契约。 */
describe('槽位有没有值', () => {
  /** 验证槽键名单修改会写回 slots 字段。 */
  it('槽键名单写回 slots', async () => {
    const wrapper = mountField({ kind: 'has', slots: [], mode: 'any' })

    await wrapper.find('[data-test="cond-list"] input').setValue('heat, power')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'has',
      slots: ['heat', 'power'],
      mode: 'any',
    })
  })

  /** 验证判定模式切换会正确写回。 */
  it('判定两档写回', () => {
    const wrapper = mountField({ kind: 'has', slots: ['heat'], mode: 'any' })

    selectAt(wrapper, 'cond-mode').vm.$emit('update:modelValue', 'all')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'has',
      slots: ['heat'],
      mode: 'all',
    })
  })

  /** 验证非法判定模式不触发写回。 */
  it('认不出的判定不写回', () => {
    const wrapper = mountField({ kind: 'has', slots: ['heat'], mode: 'any' })

    selectAt(wrapper, 'cond-mode').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证节点字段条件编辑与校验契约。 */
describe('节点字段', () => {
  /** 验证目标字段与判据选项可独立写回。 */
  it('字段与判据各写各的', () => {
    const cond: Twin2dCondition = {
      kind: 'field',
      field: 'labelPos',
      test: 'in',
      in: ['top'],
    }
    const wrapper = mountField(cond)

    selectAt(wrapper, 'cond-field').vm.$emit('update:modelValue', 'badge')
    expect(lastWrite(wrapper)).toEqual({ ...cond, field: 'badge' })

    selectAt(wrapper, 'cond-test').vm.$emit('update:modelValue', 'present')
    expect(lastWrite(wrapper)).toEqual({ ...cond, test: 'present' })
  })

  /** 验证非法字段名或判据值均不触发写回。 */
  it('认不出的字段与判据都不写回', () => {
    const cond: Twin2dCondition = {
      kind: 'field',
      field: 'labelPos',
      test: 'in',
      in: ['top'],
    }
    const wrapper = mountField(cond)

    selectAt(wrapper, 'cond-field').vm.$emit('update:modelValue', 'nope')
    selectAt(wrapper, 'cond-test').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证判据为存在性校验时隐藏名单输入框。 */
  it('只要有值那一档不摆名单', () => {
    const cond: Twin2dCondition = {
      kind: 'field',
      field: 'badge',
      test: 'present',
      in: [],
    }

    expect(mountField(cond).find('[data-test="cond-list"]').exists()).toBe(
      false,
    )
  })

  /** 验证判据为集合包含且名单为空时显示错误提示。 */
  it('落在名单里那一档的空名单当场标红', () => {
    const cond: Twin2dCondition = {
      kind: 'field',
      field: 'badge',
      test: 'in',
      in: [],
    }

    expect(mountField(cond).text()).toContain('空名单')
  })
})

/** 验证条件清除按钮展示与清空契约。 */
describe('清除', () => {
  /** 验证必填模式下不展示清除按钮。 */
  it('必填那一处不摆清除键', () => {
    const wrapper = mountField(HOVER, { required: true })

    expect(wrapper.find('[data-test="cond-clear"]').exists()).toBe(false)
  })

  /** 验证可空模式下点击清除会写回 null。 */
  it('可空那一处清除写回不判条件', async () => {
    const wrapper = mountField(HOVER)

    await wrapper.find('[data-test="cond-clear"]').trigger('click')

    expect(lastWrite(wrapper)).toBeNull()
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证失焦会向外发出一次 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountField(HOVER)

    await wrapper.find('div').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})

/** 验证已有数据槽快捷选择芯片契约。 */
describe('已有数据槽快选', () => {
  /** 验证 slot 与 has 条件可通过点击数据槽芯片填入或切换槽键。 */
  it('slot 与 has 条件均可点选已有数据槽芯片快速填入或切换', async () => {
    const slots =
      normalizeNodeStyles([
        {
          id: 'st',
          name: '换热',
          slots: [
            { key: 'temp', label: '温度' },
            { key: 'flow', label: '流量' },
          ],
        },
      ])[0]?.slots ?? []

    const slotWrap = mount(ConditionField, {
      props: {
        modelValue: {
          kind: 'slot',
          slot: '',
          op: 'gte',
          value: 50,
          value2: null,
        },
        slots,
      },
    })
    await slotWrap.get('[data-test="cond-slot-chip-temp"]').trigger('click')
    expect(lastWrite(slotWrap)).toMatchObject({ kind: 'slot', slot: 'temp' })

    const hasWrap = mount(ConditionField, {
      props: {
        modelValue: { kind: 'has', slots: ['temp'], mode: 'any' },
        slots,
      },
    })
    await hasWrap.get('[data-test="cond-has-chip-flow"]').trigger('click')
    expect(lastWrite(hasWrap)).toEqual({
      kind: 'has',
      slots: ['temp', 'flow'],
      mode: 'any',
    })

    await hasWrap.get('[data-test="cond-has-chip-temp"]').trigger('click')
    expect(lastWrite(hasWrap)).toEqual({
      kind: 'has',
      slots: [],
      mode: 'any',
    })
  })
})
