/** @fileoverview 观察图挂载选择器测试，覆盖校验门禁、单位一致性约束及选项保留。 */
import type {
  ModelingGraphCheck,
  ModelingObservation,
  ModelingOperator,
} from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ObserverPicker from '@/pages/Modeling/Canvas/components/ObserverPicker.vue'

const spec: ModelingOperator = {
  code: 'ledger_source',
  name: '台账',
  description: '',
  category: 'source',
  spec_version: '1.1',
  icon: 'table',
  inputs: [],
  outputs: [
    {
      name: 'frame',
      label: '数据',
      contract: 'frame@v1',
      is_required: true,
      description: '',
    },
  ],
  config_schema: {},
  fit_required: false,
  serving_enabled: false,
  serving_window_required: false,
  serving_channel: '',
}
/**
 * 构造含指定第二列单位的模拟图校验结果。
 * @param secondUnit 对照数值列的计量单位
 */
function check(secondUnit: string | null = 'cm'): ModelingGraphCheck {
  return {
    is_valid: true,
    issues: [],
    known_columns: {},
    observation_kinds: { s: { frame: ['missing_rate', 'time_series'] } },
    observation_outputs: {
      s: {
        frame: {
          has_time_index: true,
          columns: [
            { key: 'length', dtype: 'number', unit: 'cm' },
            { key: 'width', dtype: 'number', unit: secondUnit },
            { key: 'volts', dtype: 'number', unit: 'V' },
            { key: 'text', dtype: 'string', unit: null },
          ],
        },
      },
    },
  }
}
/**
 * 挂载观察图选择器组件。
 * @param existing 已有的观察定义
 * @param graphCheck 图校验结果
 */
function mountPicker(
  existing?: ModelingObservation,
  graphCheck?: ModelingGraphCheck,
) {
  return mount(ObserverPicker, {
    props: {
      nodeId: 's',
      title: '台账',
      port: 'frame',
      operator: spec,
      check: graphCheck,
      existing,
    },
    global: {
      stubs: {
        DtModal: { template: '<div><slot/><slot name="footer"/></div>' },
        DtNotice: { template: '<aside><slot/></aside>' },
        DtSelect: {
          props: ['modelValue', 'label', 'options'],
          emits: ['update:modelValue'],
          template:
            '<select :aria-label="label" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="o in options" :key="o.value" :value="o.value">{{o.label}}</option></select>',
        },
        DtButton: {
          props: ['disabled'],
          emits: ['click'],
          template:
            '<button :disabled="disabled" @click="$emit(\'click\')"><slot/></button>',
        },
      },
    },
  })
}
/** 验证校验未返回时禁用挂载且完成后仅提供允许的图表类型。 */
it('校验未返回时禁挂，完成后只给允许挂载的图型', async () => {
  const wrapper = mountPicker()
  expect(wrapper.find('[data-observer-kind]').exists()).toBe(false)
  expect(wrapper.text()).toContain('核对')
  await wrapper.setProps({ check: check() })
  expect(wrapper.find('[data-observer-kind="confusion_matrix"]').exists()).toBe(
    false,
  )
  await wrapper.get('[data-observer-kind="missing_rate"]').trigger('click')
  await wrapper.get('[data-observer-apply]').trigger('click')
  expect(wrapper.emitted('apply')).toEqual([['frame', 'missing_rate', []]])
  wrapper.unmount()
})
/** 验证第二条时序曲线必须同单位且列单位变更后禁止提交旧配置。 */
it('第二条线必须同单位，目标列刷新后不得提交旧列', async () => {
  const existing: ModelingObservation = {
    id: 'view',
    kind: 'time_series',
    source_node: 's',
    source_port: 'frame',
    columns: ['length', 'width'],
    position: { left: 0, top: 0 },
  }
  const wrapper = mountPicker(existing, check())
  expect(wrapper.get('select[aria-label="同单位对照列"]').text()).toContain(
    'width',
  )
  expect(wrapper.get('select[aria-label="同单位对照列"]').text()).not.toContain(
    'volts',
  )
  await wrapper.setProps({ check: check('V') })
  await wrapper.get('[data-observer-apply]').trigger('click')
  expect(wrapper.emitted('apply') ?? []).not.toContainEqual([
    'frame',
    'time_series',
    ['length', 'width'],
  ])
  wrapper.unmount()
})
/** 验证单条无单位列允许绘制而两列均无单位时禁止共轴叠加。 */
it('单条无单位可画，两列未知单位不能共轴', async () => {
  const clean = check(null)
  const columns = clean.observation_outputs?.['s']?.['frame']?.columns
  if (!columns?.[0]) throw new Error('缺少模拟列')
  columns[0].unit = null
  const wrapper = mountPicker(undefined, clean)
  await wrapper.get('[data-observer-kind="time_series"]').trigger('click')
  expect(
    wrapper.get('[data-observer-apply]').attributes('disabled'),
  ).toBeDefined()
  await wrapper.get('select[aria-label="数值列"]').setValue('length')
  expect(
    wrapper.get('select[aria-label="同单位对照列"]').findAll('option'),
  ).toHaveLength(1)
  await wrapper.get('[data-observer-apply]').trigger('click')
  expect(wrapper.emitted('apply')).toEqual([
    ['frame', 'time_series', ['length']],
  ])
  wrapper.unmount()
})

/** 验证同一来源校验刷新时保留用户已选定的时序列。 */
it('同一来源的校验刷新仍保留用户选定的时序列', async () => {
  const wrapper = mountPicker(undefined, check())
  const selected = {
    kind: 'time_series' as const,
    value: 'frame',
    options: [
      { node: 's', port: 'frame', value: 'frame', label: '台账 › 数据' },
    ],
    hint: '',
  }
  await wrapper.setProps({ palette: selected })
  await wrapper.get('select[aria-label="数值列"]').setValue('length')
  await wrapper.setProps({ palette: { ...selected } })
  await wrapper.get('[data-observer-apply]').trigger('click')
  expect(wrapper.emitted('apply')).toEqual([
    ['frame', 'time_series', ['length']],
  ])
  wrapper.unmount()
})
