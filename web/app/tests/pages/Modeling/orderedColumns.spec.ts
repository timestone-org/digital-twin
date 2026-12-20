/** @fileoverview 验证有序列参数在配置窗口中的排序交互及普通多选的默认顺序。 */
import type { ModelingGraphNode, ModelingOperator } from '@dt/contracts'
import { DtCheckbox } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ColumnPicker from '@/pages/Modeling/Canvas/components/ColumnPicker.vue'
import ConfigEditorDialog from '@/pages/Modeling/Canvas/components/ConfigEditorDialog.vue'
import { fieldsOf } from '@/pages/Modeling/Canvas/scripts/schemaForm'

// 示例可选列清单
const columns = [
  { key: 'F1', name: '车间' },
  { key: 'F2', name: '设备' },
  { key: 'F3', name: '能耗' },
]
// 有序列选择配置模式
const schema = {
  properties: {
    columns: {
      type: 'array',
      title: '排序列',
      items: { type: 'string' },
      default: [],
      'x-dt-widget': 'column',
      'x-dt-ordered': true,
    },
  },
}
// 多列排序示例算子定义
const operator: ModelingOperator = {
  code: 'sort_rows',
  name: '多列排序',
  category: 'preprocess',
  description: '',
  spec_version: '1',
  icon: 'table',
  fit_required: false,
  serving_enabled: false,
  serving_window_required: false,
  serving_channel: 'json',
  inputs: [],
  outputs: [],
  config_schema: schema,
}
/**
 * 构造包含指定选中列的排序节点。
 * @param selected 已选中的列标识列表
 */
function node(selected: string[]): ModelingGraphNode {
  return {
    id: 'sort',
    alias: '',
    operator: 'sort_rows',
    position: { left: 0, top: 0 },
    config: { columns: selected },
  }
}
/**
 * 挂载参数配置弹窗组件。
 * @param selected 初始已选列标识列表
 * @param isReadonly 是否为只读模式
 */
function dialog(selected: string[], isReadonly = false) {
  return mount(ConfigEditorDialog, {
    props: {
      node: node(selected),
      operator,
      fields: fieldsOf(schema),
      options: {
        tables: [],
        tablesState: 'ready',
        tablesNote: '',
        columns,
        columnsNote: '',
      },
      isReadonly,
    },
    global: { stubs: { Teleport: true } },
  })
}
/** 验证配置窗口展示已有列优先级并支持上下移调整顺序。 */
it('配置窗口显示已存优先级，上下移动保存实际列顺序', async () => {
  const wrapper = dialog(['F3', 'F1', 'F2'])
  expect(
    wrapper
      .get('ol[aria-label="排序优先级"]')
      .findAll('li')
      .map((item) => item.get('span').text()),
  ).toEqual(['1. 能耗', '2. 车间', '3. 设备'])
  expect(
    wrapper.get('button[aria-label="上移 能耗"]').attributes('disabled'),
  ).toBeDefined()
  expect(
    wrapper.get('button[aria-label="下移 设备"]').attributes('disabled'),
  ).toBeDefined()
  await wrapper.get('button[aria-label="上移 车间"]').trigger('click')
  expect(wrapper.emitted('change')?.at(-1)).toEqual([
    'columns',
    ['F1', 'F3', 'F2'],
  ])
  await wrapper.setProps({ node: node(['F1', 'F3', 'F2']) })
  await wrapper.get('button[aria-label="下移 能耗"]').trigger('click')
  expect(wrapper.emitted('change')?.at(-1)).toEqual([
    'columns',
    ['F1', 'F2', 'F3'],
  ])
  wrapper.unmount()
})
/** 验证有序多选保留点击顺序且全选会按序追加未选项。 */
it('有序选择保留点击先后，全选追加未选项', async () => {
  const wrapper = dialog(['F3'])
  wrapper.findAllComponents(DtCheckbox)[0]?.vm.$emit('update:modelValue', true)
  await wrapper.vm.$nextTick()
  expect(wrapper.emitted('change')?.at(-1)).toEqual(['columns', ['F3', 'F1']])
  await wrapper.setProps({ node: node(['F3', 'F1']) })
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '全选')
    ?.trigger('click')
  expect(wrapper.emitted('change')?.at(-1)).toEqual([
    'columns',
    ['F3', 'F1', 'F2'],
  ])
  wrapper.unmount()
})
/** 验证只读模式下保留已有顺序并禁用全部编辑与排序操作。 */
it('只读参数保留优先级且所有移动按钮禁用', async () => {
  const wrapper = dialog(['F3', '失联列'], true)
  expect(wrapper.text()).toContain('失联列')
  for (const button of wrapper.get('ol').findAll('button')) {
    expect(button.attributes('disabled')).toBeDefined()
    await button.trigger('click')
  }
  wrapper.findAllComponents(DtCheckbox)[0]?.vm.$emit('update:modelValue', true)
  await wrapper.vm.$nextTick()
  expect(wrapper.emitted('change')).toBeUndefined()
  wrapper.unmount()
})
/** 验证普通列多选维持台账顺序且不渲染排序按钮。 */
it('普通列多选继续使用台账顺序且不显示排序操作', async () => {
  const wrapper = mount(ColumnPicker, {
    props: {
      modelValue: ['F3'],
      columns,
      label: '列',
      hint: '',
      note: '',
      isReadonly: false,
    },
  })
  wrapper.findAllComponents(DtCheckbox)[0]?.vm.$emit('update:modelValue', true)
  await wrapper.vm.$nextTick()
  expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([['F1', 'F3']])
  expect(wrapper.find('ol').exists()).toBe(false)
  wrapper.unmount()
})
