/** @fileoverview 算子参数的数组形状、缺省初值、列选择与只读交互测试。 */
import { DtCheckbox, DtNumberInput, DtSelect, DtSwitch } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ColumnPicker from '@/pages/Modeling/Canvas/components/ColumnPicker.vue'
import ConfigForm from '@/pages/Modeling/Canvas/components/ConfigForm.vue'
import MomentInput from '@/pages/Modeling/Canvas/components/MomentInput.vue'
import type { FormOptions } from '@/pages/Modeling/Canvas/scripts/schemaForm'
import {
  defaultsOf,
  fieldsOf,
} from '@/pages/Modeling/Canvas/scripts/schemaForm'

// 表单通用候选选项
const OPTIONS: FormOptions = {
  tables: [],
  tablesState: 'ready',
  tablesNote: '',
  columns: [{ key: '功率', name: '功率' }],
  columnsNote: '',
}
// 周期枚举数组参数结构定义
const CYCLIC_SCHEMA = {
  $defs: { Cycle: { enum: ['day', 'week'], type: 'string' } },
  properties: {
    cycles: {
      type: 'array',
      items: { $ref: '#/$defs/Cycle' },
      default: ['day', 'week'],
      minItems: 1,
      maxItems: 2,
      title: '周期',
      description: 'day=日内周期；week=周内周期',
    },
  },
}

/**
 * 挂载参数表单组件。
 * @param schema 算子参数结构定义
 * @param config 初始配置值
 */
function form(
  schema: Record<string, unknown>,
  config: Record<string, unknown> = {},
) {
  return mount(ConfigForm, {
    props: {
      fields: fieldsOf(schema),
      config,
      options: OPTIONS,
      isReadonly: false,
    },
  })
}

/** 验证数组参数按真实类型渲染与提交。 */
describe('数组参数按真实类型编辑', () => {
  /** 验证枚举数组解析为带中文标签的多选控件。 */
  it('周期、滚动项和时间项的枚举数组具有多选项', () => {
    const field = fieldsOf(CYCLIC_SCHEMA)[0]
    expect(field?.widget).toBe('multi-select')
    expect(field?.options).toEqual([
      { value: 'day', label: '日内周期' },
      { value: 'week', label: '周内周期' },
    ])
  })

  /** 验证取消多选项后提交更新后的数组。 */
  it('周期显示默认选中项，取消一项后保存数组', async () => {
    const wrapper = form(CYCLIC_SCHEMA)
    const boxes = wrapper.findAllComponents(DtCheckbox)
    expect(boxes.map((box) => box.props('modelValue'))).toEqual([true, true])
    boxes[1]?.vm.$emit('update:modelValue', false)
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('change')?.at(-1)).toEqual(['cycles', ['day']])
  })

  /** 验证整数列表编辑提交为数组并拦截小数输入。 */
  it('滞后期数显示数字列表，输入提交后仍是整数数组', async () => {
    const wrapper = form(
      {
        properties: {
          lags: {
            type: 'array',
            items: { type: 'integer' },
            title: '滞后几期',
            default: [1],
            minItems: 1,
          },
        },
      },
      { lags: [1, 3] },
    )
    expect(wrapper.get('input').element.value).toBe('1, 3')
    await wrapper.get('input').setValue('1, 12')
    expect(wrapper.emitted('change')?.at(-1)).toEqual(['lags', [1, 12]])
    await wrapper.get('input').setValue('1, 1.5')
    expect(wrapper.text()).toContain('整数')
    expect(wrapper.emitted('change')?.at(-1)).toEqual(['lags', [1, 12]])
  })

  /** 验证无默认值的数组字段初始化为空数组。 */
  it('没有默认值的数组初值保持数组形状', () => {
    const config = defaultsOf(
      fieldsOf({
        properties: {
          lags: { type: 'array', items: { type: 'integer' } },
        },
      }),
    )
    expect(config['lags']).toEqual([])
  })
})

/** 验证缺省初值回显与明确取值保留。 */
describe('缺省配置与明确值', () => {
  /** 验证缺省的开关、数值和枚举回显结构默认值。 */
  it('缺省的开关、数值和枚举回显schema初值', () => {
    const wrapper = form({
      properties: {
        use_intercept: { type: 'boolean', default: true },
        test_ratio: { type: 'number', default: 0.2 },
        method: {
          type: 'string',
          enum: ['time_order', 'random'],
          default: 'time_order',
        },
      },
    })
    expect(wrapper.findComponent(DtSwitch).props('modelValue')).toBe(true)
    expect(wrapper.findComponent(DtNumberInput).props('modelValue')).toBe(0.2)
    expect(wrapper.findComponent(DtSelect).props('modelValue')).toBe(
      'time_order',
    )
    expect(wrapper.text()).not.toContain('恢复默认')
  })

  /** 验证明确的 false 与 0 不被默认值覆盖。 */
  it('明确的false与0不会被默认值覆盖', () => {
    const wrapper = form(
      {
        properties: {
          use_intercept: { type: 'boolean', default: true },
          ridge_alpha: { type: 'number', default: 1 },
        },
      },
      { use_intercept: false, ridge_alpha: 0 },
    )
    expect(wrapper.findComponent(DtSwitch).props('modelValue')).toBe(false)
    expect(wrapper.findComponent(DtNumberInput).props('modelValue')).toBe(0)
  })

  /** 验证触及严格开区间边界的值提示校验错误。 */
  it('严格上下界的端点值给出就地错误', () => {
    const wrapper = form(
      {
        properties: {
          test_ratio: {
            type: 'number',
            default: 0.2,
            exclusiveMinimum: 0,
            exclusiveMaximum: 1,
          },
        },
      },
      { test_ratio: 0 },
    )
    expect(wrapper.text()).toContain('必须大于 0')
  })

  /** 验证小数范围参数按细粒度步进增减。 */
  it('校准分位数可以按小数步进而不是一步变为边界值', async () => {
    const wrapper = form({
      properties: {
        quantile: {
          type: 'number',
          default: 0.99,
          minimum: 0.95,
          maximum: 0.9999,
        },
      },
    })
    await wrapper.get('button[aria-label="增加"]').trigger('click')
    expect(wrapper.emitted('change')?.at(-1)).toEqual(['quantile', 0.9901])
  })

  /** 验证缺省文本参数回显默认前缀。 */
  it('缺省文本显示默认前缀', () => {
    const wrapper = form({
      properties: {
        right_prefix: { type: 'string', default: '右_', minLength: 1 },
      },
    })
    expect(wrapper.get('input').element.value).toBe('右_')
  })
})

/** 验证列集合字段的必填提示与筛选全选行为。 */
describe('列集合保持选择和业务语义', () => {
  /** 验证必填列集合不提示留空取全部。 */
  it('必须选列的算子不会提示留空取全部', () => {
    const wrapper = form(
      {
        properties: {
          columns: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description: '只保留这些列',
            'x-dt-widget': 'column',
          },
        },
        required: ['columns'],
      },
      { columns: [] },
    )
    expect(wrapper.text()).not.toContain('留空表示取全部列')
    expect(wrapper.text()).toContain('至少选择 1 项')
  })

  /** 验证搜索后全选保留其他已选列及失联列。 */
  it('搜索后全选保留其他已选列和上游暂不可见列', async () => {
    const columns = Array.from({ length: 8 }, (_, index) => ({
      key: `F${index}`,
      name: `F${index}`,
    }))
    const wrapper = mount(ColumnPicker, {
      props: {
        modelValue: ['F0', '已失联列'],
        columns,
        label: '列',
        hint: '',
        note: '',
        isReadonly: false,
      },
    })
    await wrapper.get('input[type="search"]').setValue('F3')
    await wrapper
      .findAll('button')
      .find((button) => button.text().startsWith('全选'))
      ?.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      ['F0', 'F3', '已失联列'],
    ])
  })
})

/** 验证只读态、时刻控件与嵌套配置类型校验。 */
describe('只读与嵌套配置类型', () => {
  /** 验证阻止保存的状态定位到未应用的字段。 */
  it('保存阻止原因定位未应用的字段而非已保存的不完整配置', async () => {
    const wrapper = form(
      {
        properties: {
          table_code: { type: 'string', title: '数据台账' },
          fields: {
            type: 'object',
            title: '列映射',
            default: {},
            'x-dt-widget': 'energy-rules-json',
          },
        },
        required: ['table_code'],
      },
      {},
    )
    await wrapper.get('textarea').setValue('{"energy":"用电量"}')
    expect(wrapper.emitted('status')?.at(-1)).toEqual([
      { hasDraft: true, message: '列映射：配置尚未应用' },
    ])
  })

  /** 验证切换至绝对时间后清空草稿仍保留日期控件。 */
  it('从相对切到绝对后能填写日期，清空草稿仍保留日期控件', async () => {
    const wrapper = mount(MomentInput, {
      props: {
        modelValue: '-7d',
        label: '起始时刻',
        hint: '',
        isReadonly: false,
      },
    })
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '绝对')
      ?.trigger('click')
    await wrapper.setProps({ modelValue: '' })
    expect(wrapper.find('input[type="datetime-local"]').exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证输入相对时间时不意外切换控件并在外部重置时同步。 */
  it('逐字修改相对时间不会在中途跳成日期选择器，外部重置仍同步模式', async () => {
    const wrapper = mount(MomentInput, {
      props: {
        modelValue: '-7d',
        label: '起始时刻',
        hint: '',
        isReadonly: false,
      },
    })
    await wrapper.get('input[placeholder="或自己写，如 -12h"]').setValue('-')
    await wrapper.setProps({ modelValue: '-' })
    expect(wrapper.find('input[type="datetime-local"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('相对写法形如')
    await wrapper.get('input[placeholder="或自己写，如 -12h"]').setValue('-12h')
    await wrapper.setProps({ modelValue: '-12h' })
    expect(wrapper.text()).not.toContain('相对写法形如')
    await wrapper.setProps({ modelValue: '2026-10-27T00:00:00Z' })
    expect(wrapper.find('input[type="datetime-local"]').exists()).toBe(true)
    await wrapper.setProps({ modelValue: '' })
    expect(wrapper.text()).toContain('不限——起始取最早')
    wrapper.unmount()
  })

  /** 验证非预设相对时间下拉显示常用档提示。 */
  it('自定义相对时刻不在常用档里时，下拉显示「常用档」而不是默认占位', () => {
    const wrapper = mount(MomentInput, {
      props: {
        modelValue: '-12h',
        label: '起始时刻',
        hint: '',
        isReadonly: false,
      },
    })
    expect(wrapper.text()).toContain('常用档')
    expect(wrapper.text()).not.toContain('请选择')
    wrapper.unmount()
  })

  /** 验证只读时刻控件禁止切换模式。 */
  it('只读时刻不提供可修改的模式按钮', async () => {
    const wrapper = mount(MomentInput, {
      props: {
        modelValue: '-90d',
        label: '起始时刻',
        hint: '',
        isReadonly: true,
      },
    })
    const button = wrapper
      .findAll('button')
      .find((item) => item.text() === '绝对')
    if (button) await button.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.text()).toContain('相对')
  })

  /** 验证数组输入无法替代要求对象的规则参数。 */
  it('数组不能替代要求对象的规则参数', async () => {
    const wrapper = form(
      {
        properties: {
          fields: {
            type: 'object',
            title: '列映射',
            'x-dt-widget': 'energy-rules-json',
          },
        },
      },
      { fields: {} },
    )
    await wrapper.get('textarea').setValue('[]')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '应用配置')
      ?.trigger('click')
    expect(wrapper.emitted('change')).toBeUndefined()
    expect(wrapper.text()).toContain('配置必须是对象')
  })

  /** 验证对象输入无法替代要求列表的拓扑参数。 */
  it('对象不能替代要求列表的拓扑参数', async () => {
    const wrapper = form(
      {
        properties: {
          topology: {
            type: 'array',
            title: '能源流向',
            'x-dt-widget': 'energy-rules-json',
          },
        },
      },
      { topology: [] },
    )
    await wrapper.get('textarea').setValue('{}')
    expect(wrapper.text()).toContain('配置必须是列表')
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证只读多选列表禁用变更并保留未知历史选项。 */
  it('只读列表不能修改选择，已有未知选项保持可见', async () => {
    const wrapper = mount(ConfigForm, {
      props: {
        fields: fieldsOf(CYCLIC_SCHEMA),
        config: { cycles: ['day', '旧周期'] },
        options: OPTIONS,
        isReadonly: true,
      },
    })
    const boxes = wrapper.findAllComponents(DtCheckbox)
    expect(wrapper.text()).toContain('旧周期（不在可选项中）')
    expect(boxes.every((box) => box.props('disabled'))).toBe(true)
    boxes[0]?.vm.$emit('update:modelValue', false)
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('change')).toBeUndefined()
  })
})
