/**
 * @fileoverview 特效插件动态配置表单、全类型字段项与三维空间字段组件的交互与分支单测。
 */
import type {
  EffectPluginConfigField,
  EffectPluginConfigSchema,
  ModelEffectVariable,
} from '@dt/contracts'
import {
  DtButton,
  DtHelpTip,
  DtIconButton,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  DtTag,
} from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import EffectConfigFieldItem from '@/pages/Assets/components/EffectConfigFieldItem.vue'
import EffectConfigForm from '@/pages/Assets/components/EffectConfigForm.vue'
import EffectSpatialField from '@/pages/Assets/components/EffectSpatialField.vue'

const SAMPLE_VARS: readonly ModelEffectVariable[] = [
  {
    key: 'level',
    label: '液位',
    unit: '%',
    kind: 'number',
    defaultValue: 50,
    min: 0,
    max: 100,
    step: 1,
    description: '',
    options: [],
  },
  {
    key: 'alarm',
    label: '告警',
    unit: '',
    kind: 'boolean',
    defaultValue: false,
    min: null,
    max: null,
    step: null,
    description: '',
    options: [],
  },
]

describe('EffectConfigForm', () => {
  it('空 schema 或全部字段不可见时展示无需配置提示', () => {
    const emptyWrapper = mount(EffectConfigForm, {
      props: { schema: undefined, modelValue: {} },
    })
    expect(emptyWrapper.text()).toContain('该特效无需额外配置参数。')

    const hiddenSchema: EffectPluginConfigSchema = {
      groups: [{ key: 'g1', label: '隐藏组', description: '说明' }],
      fields: [
        {
          key: 'onlyHidden',
          label: '隐藏项',
          type: 'string',
          group: 'g1',
          when: { field: 'enabled', op: 'eq', value: true, scope: 'self' },
        },
      ],
    }
    const hiddenWrapper = mount(EffectConfigForm, {
      props: { schema: hiddenSchema, modelValue: { enabled: false } },
    })
    expect(hiddenWrapper.text()).toContain('该特效无需额外配置参数。')
  })

  it('按分组渲染标题、说明、其他参数及无分组默认标题，并合并更新配置', () => {
    const ungroupedSchema: EffectPluginConfigSchema = {
      groups: [],
      fields: [{ key: 'title', label: '标题', type: 'string' }],
    }
    const ungrouped = mount(EffectConfigForm, {
      props: { schema: ungroupedSchema, modelValue: { title: '旧标题' } },
    })
    expect(ungrouped.text()).toContain('特效参数')

    const groupedSchema: EffectPluginConfigSchema = {
      groups: [
        { key: 'visual', label: '视觉样式', description: '配色与透明度' },
        { key: 'hiddenGroup', label: '空分组' },
      ],
      fields: [
        {
          key: 'color',
          label: '主色',
          type: 'color',
          group: 'visual',
          default: '#00e5ff',
        },
        {
          key: 'bindVar',
          label: '绑定变量',
          type: 'varRef',
          group: 'visual',
        },
        {
          key: 'note',
          label: '备注',
          type: 'string',
          placeholder: '填写备注',
        },
      ],
    }
    const wrapper = mount(EffectConfigForm, {
      props: {
        schema: groupedSchema,
        modelValue: { color: '#00e5ff', bindVar: 'level', note: '' },
        variables: SAMPLE_VARS,
        nodeNames: ['Fan_01'],
        materialNames: ['Metal_Mat'],
      },
    })
    expect(wrapper.text()).toContain('视觉样式')
    expect(wrapper.text()).toContain('配色与透明度')
    expect(wrapper.text()).toContain('其他参数')
    expect(wrapper.text()).not.toContain('空分组')

    const varSelect = wrapper.findComponent(DtSelect)
    expect(varSelect.props('options')).toEqual([
      { value: 'level', label: '液位（%）' },
      { value: 'alarm', label: '告警' },
    ])

    const items = wrapper.findAllComponents(EffectConfigFieldItem)
    items[2]?.vm.$emit('update:modelValue', '新备注')
    expect(wrapper.emitted('update:modelValue')).toEqual([
      [{ color: '#00e5ff', bindVar: 'level', note: '新备注' }],
    ])
  })
})

describe('EffectConfigFieldItem', () => {
  const baseProps = {
    rootConfig: { mode: 'advanced' },
    nodeNames: ['Fan_A', 'Fan_B'],
    materialNames: ['Mat_Steel'],
    variableOptions: [{ value: 'level', label: '液位（level · %）' }],
  }

  it('支持 boolean、number、select、varRef、nodeName、materialName、color 与 string 字段交互', async () => {
    // boolean + help tip
    const boolW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: {
          key: 'enabled',
          label: '启用脉冲',
          type: 'boolean',
          help: '开启后闪烁',
        },
        modelValue: false,
      },
    })
    expect(boolW.findComponent(DtHelpTip).exists()).toBe(true)
    boolW.findComponent(DtSwitch).vm.$emit('update:modelValue', true)
    expect(boolW.emitted('update:modelValue')).toEqual([[true]])

    // number + unit + 非数值回退 + undefined 归零
    const numW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: {
          key: 'speed',
          label: '风速',
          unit: 'm/s',
          type: 'number',
          default: 3.5,
          min: 0,
          max: 20,
          step: 0.5,
        },
        modelValue: 'not-a-number',
      },
    })
    const numInput = numW.findComponent(DtNumberInput)
    expect(numInput.props('label')).toBe('风速')
    expect(numInput.props('unit')).toBe('m/s')
    expect(numInput.props('modelValue')).toBe(3.5)
    numInput.vm.$emit('update:modelValue', 8)
    numInput.vm.$emit('update:modelValue', undefined)
    expect(numW.emitted('update:modelValue')).toEqual([[8], [0]])

    // select
    const selW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: {
          key: 'mode',
          label: '模式',
          type: 'select',
          options: [
            { value: 'steady', label: '常亮' },
            { value: 'pulse', label: '脉冲' },
          ],
        },
        modelValue: 'steady',
      },
    })
    selW.findComponent(DtSelect).vm.$emit('update:modelValue', 'pulse')
    expect(selW.emitted('update:modelValue')).toEqual([['pulse']])

    // varRef 当当前值不在变量清单中时前置保留
    const varW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: { key: 'v', label: '变量', type: 'varRef' },
        modelValue: 'custom_var',
      },
    })
    expect(varW.findComponent(DtSelect).props('options')).toEqual([
      { value: 'custom_var', label: 'custom_var' },
      { value: 'level', label: '液位（level · %）' },
    ])

    // nodeName 有候选列表且包含自定义当前值 -> DtSelect
    const nodeSelW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: { key: 'node', label: '绑定节点', type: 'nodeName' },
        modelValue: 'Legacy_Node',
      },
    })
    expect(nodeSelW.findComponent(DtSelect).props('options')).toEqual([
      { value: '', label: '未选择' },
      { value: 'Legacy_Node', label: 'Legacy_Node' },
      { value: 'Fan_A', label: 'Fan_A' },
      { value: 'Fan_B', label: 'Fan_B' },
    ])

    // materialName 有候选列表 -> DtSelect；空候选且空值 -> 退回 DtInput
    const matSelW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: { key: 'mat', label: '材质', type: 'materialName' },
        modelValue: 'Mat_Steel',
      },
    })
    expect(matSelW.findComponent(DtSelect).exists()).toBe(true)

    const emptyNodeW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        nodeNames: [],
        field: {
          key: 'node',
          label: '绑定节点',
          type: 'nodeName',
          placeholder: '手动填写节点名',
        },
        modelValue: '',
      },
    })
    expect(emptyNodeW.findComponent(DtSelect).exists()).toBe(false)
    emptyNodeW.findComponent(DtInput).vm.$emit('update:modelValue', 'Pump_1')
    expect(emptyNodeW.emitted('update:modelValue')).toEqual([['Pump_1']])

    // color：非 # 开头色值回退默认拾色值 + 原生 color input 与文本输入双向更新
    const colorW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: { key: 'tint', label: '主题色', type: 'color' },
        modelValue: 'cyan',
      },
    })
    const picker = colorW.get('input[type="color"]')
    expect(picker.attributes('value')).toBe('#00e5ff')
    await picker.setValue('#ff3355')
    colorW.findComponent(DtInput).vm.$emit('update:modelValue', '#112233')
    expect(colorW.emitted('update:modelValue')).toEqual([
      ['#ff3355'],
      ['#112233'],
    ])

    // string 默认值兜底
    const strW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: {
          key: 'tag',
          label: '标签',
          type: 'string',
          default: '默认文案',
        },
        modelValue: 123,
      },
    })
    expect(strW.findComponent(DtInput).props('modelValue')).toBe('默认文案')
  })

  it('支持 nodeNameList 节点切换与自定义节点添加（去重与空白拦截）', async () => {
    const field: EffectPluginConfigField = {
      key: 'targets',
      label: '目标节点',
      type: 'nodeNameList',
    }
    const wrapper = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field,
        modelValue: ['Fan_A', 123],
      },
    })
    expect(wrapper.findAllComponents(DtTag).map((t) => t.text())).toEqual([
      'Fan_A',
    ])

    const buttons = wrapper.findAllComponents(DtButton)
    // 点击已选中 Fan_A 取消选中；点击未选中 Fan_B 添加
    await buttons[0]?.trigger('click')
    await buttons[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([
      [[]],
      [['Fan_A', 'Fan_B']],
    ])

    // 空白与重复名称不触发更新；新名称通过回车或点击添加成功
    const draftInput = wrapper.findComponent(DtInput)
    draftInput.vm.$emit('update:modelValue', '   ')
    draftInput.vm.$emit('enter')
    draftInput.vm.$emit('update:modelValue', 'Fan_A')
    draftInput.vm.$emit('enter')
    expect(wrapper.emitted('update:modelValue')).toHaveLength(2)

    draftInput.vm.$emit('update:modelValue', 'Custom_Node')
    await buttons.find((b) => b.text() === '添加')?.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      ['Fan_A', 'Custom_Node'],
    ])

    // 点击已选标签右侧关闭按钮可移除任意已选节点（含自定义节点）
    await wrapper.setProps({ modelValue: ['Fan_A', 'Custom_Node'] })
    await wrapper
      .get('button[aria-label="移除节点 Custom_Node"]')
      .trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([['Fan_A']])

    // 非数组初值安全回退为空数组
    const emptyListW = mount(EffectConfigFieldItem, {
      props: { ...baseProps, field, modelValue: null },
    })
    expect(emptyListW.findAllComponents(DtTag)).toHaveLength(0)
  })

  it('支持 list 嵌套列表的新增、条件显隐、单字段修改与删除', async () => {
    const listField: EffectPluginConfigField = {
      key: 'emitters',
      label: '发射器列表',
      type: 'list',
      itemFields: [
        { key: 'name', label: '名称', type: 'string', default: '风口' },
        {
          key: 'boost',
          label: '增压倍率',
          type: 'number',
          default: 2,
          when: { field: 'mode', op: 'eq', value: 'advanced', scope: 'root' },
        },
        {
          key: 'hiddenSub',
          label: '隐藏子项',
          type: 'string',
          when: { field: 'name', op: 'eq', value: 'never', scope: 'self' },
        },
      ],
    }
    const wrapper = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: listField,
        modelValue: [
          { name: '入口', boost: 1 },
          { name: '出口', boost: 3 },
          'bad',
        ],
      },
    })
    expect(wrapper.text()).toContain('发射器列表（2 项）')
    expect(wrapper.text()).not.toContain('隐藏子项')

    // 新增一项
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('新增项'))
      ?.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      [
        { name: '入口', boost: 1 },
        { name: '出口', boost: 3 },
        { name: '风口', boost: 2, hiddenSub: '' },
      ],
    ])

    // 修改第 1 项的名称，第 2 项原样保留
    const nestedItems = wrapper.findAllComponents(EffectConfigFieldItem)
    nestedItems[0]?.vm.$emit('update:modelValue', '新入口')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      [
        { name: '新入口', boost: 1 },
        { name: '出口', boost: 3 },
      ],
    ])

    // 删除第 1 项
    await wrapper
      .findAllComponents(DtIconButton)[0]
      ?.get('button')
      .trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      [{ name: '出口', boost: 3 }],
    ])

    // 删除首项时剩余子项保持稳定实例键，不泄漏已删项的局部输入草稿
    const draftField: EffectPluginConfigField = {
      key: 'groups',
      label: '分组',
      type: 'list',
      itemFields: [{ key: 'nodes', label: '节点', type: 'nodeNameList' }],
    }
    const stableW = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: draftField,
        modelValue: [{ nodes: ['Fan_A'] }, { nodes: ['Fan_B'] }],
      },
    })
    const initialChildren = stableW.findAllComponents(EffectConfigFieldItem)
    await initialChildren[0]?.find('input').setValue('stale-draft-from-row-0')
    await stableW
      .findAllComponents(DtIconButton)[0]
      ?.get('button')
      .trigger('click')
    await stableW.setProps({ modelValue: [{ nodes: ['Fan_B'] }] })
    expect(
      stableW.findAllComponents(EffectConfigFieldItem)[0]?.find('input').element
        .value,
    ).toBe('')

    // 非数组 modelValue 渲染 0 项
    const emptyW = mount(EffectConfigFieldItem, {
      props: { ...baseProps, field: listField, modelValue: 'invalid' },
    })
    expect(emptyW.text()).toContain('0 项')
  })

  it('空间类型字段委托给 EffectSpatialField 并向上透传更新', () => {
    const wrapper = mount(EffectConfigFieldItem, {
      props: {
        ...baseProps,
        field: { key: 'origin', label: '原点', type: 'vec3' },
        modelValue: [1, 2, 3],
      },
    })
    const spatial = wrapper.findComponent(EffectSpatialField)
    expect(spatial.exists()).toBe(true)
    spatial.vm.$emit('update:modelValue', [4, 2, 3])
    expect(wrapper.emitted('update:modelValue')).toEqual([[[4, 2, 3]]])
  })
})

describe('EffectSpatialField', () => {
  it('vec3 支持三轴编辑、undefined 归零与非法初值回退', () => {
    const field: EffectPluginConfigField = {
      key: 'offset',
      label: '偏移',
      type: 'vec3',
    }
    const fallback = mount(EffectSpatialField, {
      props: { field, label: '偏移', modelValue: 'bad' },
    })
    expect(
      fallback
        .findAllComponents(DtNumberInput)
        .map((c) => c.props('modelValue')),
    ).toEqual([0, 0, 0])

    const wrapper = mount(EffectSpatialField, {
      props: { field, label: '偏移', modelValue: [1, 'NaN', 3] },
    })
    const inputs = wrapper.findAllComponents(DtNumberInput)
    inputs[0]?.vm.$emit('update:modelValue', 9)
    inputs[1]?.vm.$emit('update:modelValue', 5)
    inputs[2]?.vm.$emit('update:modelValue', undefined)
    expect(wrapper.emitted('update:modelValue')).toEqual([
      [[9, 0, 3]],
      [[1, 5, 3]],
      [[1, 0, 0]],
    ])
  })

  it('path3d 支持编辑路径点、添加点、删除点（<=2 点禁用删除）与空初值回退', async () => {
    const field: EffectPluginConfigField = {
      key: 'path',
      label: '轨迹',
      type: 'path3d',
    }
    const emptyW = mount(EffectSpatialField, {
      props: { field, label: '轨迹', modelValue: 'invalid' },
    })
    expect(emptyW.text()).toContain('轨迹（0 点）')
    await emptyW.findComponent(DtButton).trigger('click')
    expect(emptyW.emitted('update:modelValue')).toEqual([[[[1, 1, 0]]]])

    const wrapper = mount(EffectSpatialField, {
      props: {
        field,
        label: '轨迹',
        modelValue: [[0, 1, 2], [2, 1, 2], [4, 1, 2], 'bad'],
      },
    })
    expect(wrapper.text()).toContain('轨迹（3 点）')
    const firstInputEl = wrapper.findAll('input')[0]?.element
    const inputs = wrapper.findAllComponents(DtNumberInput)
    inputs[0]?.vm.$emit('update:modelValue', 1.5)
    await wrapper.setProps({
      modelValue: [
        [1.5, 1, 2],
        [2, 1, 2],
        [4, 1, 2],
      ],
    })
    // 编辑坐标值后节点行不重新挂载，键盘焦点不丢失
    expect(wrapper.findAll('input')[0]?.element).toBe(firstInputEl)
    await wrapper.setProps({
      modelValue: [[0, 1, 2], [2, 1, 2], [4, 1, 2], 'bad'],
    })
    inputs[1]?.vm.$emit('update:modelValue', 2.5)
    inputs[2]?.vm.$emit('update:modelValue', undefined)
    expect(wrapper.emitted('update:modelValue')).toEqual([
      [
        [
          [1.5, 1, 2],
          [2, 1, 2],
          [4, 1, 2],
        ],
      ],
      [
        [
          [0, 2.5, 2],
          [2, 1, 2],
          [4, 1, 2],
        ],
      ],
      [
        [
          [0, 1, 0],
          [2, 1, 2],
          [4, 1, 2],
        ],
      ],
    ])

    await wrapper.findComponent(DtButton).trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      [
        [0, 1, 2],
        [2, 1, 2],
        [4, 1, 2],
        [5, 1, 2],
      ],
    ])

    const deleteButtons = wrapper.findAllComponents(DtIconButton)
    expect(deleteButtons[0]?.props('disabled')).toBe(false)
    await deleteButtons[1]?.get('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      [
        [0, 1, 2],
        [4, 1, 2],
      ],
    ])
  })

  it('bbox3d 支持最小/最大六轴编辑与非对象初值回退', () => {
    const field: EffectPluginConfigField = {
      key: 'bounds',
      label: '包围盒',
      type: 'bbox3d',
    }
    const fallback = mount(EffectSpatialField, {
      props: { field, label: '包围盒', modelValue: null },
    })
    expect(
      fallback
        .findAllComponents(DtNumberInput)
        .map((c) => c.props('modelValue')),
    ).toEqual([-1, 0, -1, 1, 2, 1])

    const wrapper = mount(EffectSpatialField, {
      props: {
        field,
        label: '包围盒',
        modelValue: { min: [-2, 0, -3], max: [2, 4, 3] },
      },
    })
    const inputs = wrapper.findAllComponents(DtNumberInput)
    inputs[0]?.vm.$emit('update:modelValue', -5)
    inputs[1]?.vm.$emit('update:modelValue', 1)
    inputs[2]?.vm.$emit('update:modelValue', undefined)
    inputs[3]?.vm.$emit('update:modelValue', 6)
    inputs[4]?.vm.$emit('update:modelValue', 8)
    inputs[5]?.vm.$emit('update:modelValue', undefined)
    expect(wrapper.emitted('update:modelValue')).toEqual([
      [{ min: [-5, 0, -3], max: [2, 4, 3] }],
      [{ min: [-2, 1, -3], max: [2, 4, 3] }],
      [{ min: [-2, 0, 0], max: [2, 4, 3] }],
      [{ min: [-2, 0, -3], max: [6, 4, 3] }],
      [{ min: [-2, 0, -3], max: [2, 8, 3] }],
      [{ min: [-2, 0, -3], max: [2, 4, 0] }],
    ])
  })
})
