/** @fileoverview 节点创建初值保持后端要求的 JSON 类型。 */
import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type {
  OpcuaDataType,
  OpcuaNode,
  OpcuaNodeCreateInput,
  OpcuaNodeUpdateInput,
} from '@dt/contracts'
import { DtField, DtInput, DtSelect } from '@dt/ui'

import NodeFormDialog from '@/pages/Tools/OpcuaServerDetail/components/NodeFormDialog.vue'

enableAutoUnmount(afterEach)

/**
 * 向弹窗中指定标签的输入项填入文本。
 * @param wrapper 已挂载的节点表单弹窗包装器。
 * @param label 目标字段标签。
 * @param value 待填入的文本值。
 */
async function fill(
  wrapper: VueWrapper,
  label: string,
  value: string,
): Promise<void> {
  const field = wrapper
    .findAllComponents(DtField)
    .find((one) => one.props('label') === label)
  if (field === undefined) throw new Error(`缺少字段 ${label}`)
  field.findComponent(DtInput).vm.$emit('update:modelValue', value)
  await flushPromises()
}

/**
 * 挂载新建节点表单弹窗并填写基础信息与初值。
 * @param dataType 目标节点数据类型。
 * @param initial 初值文本。
 */
async function render(
  dataType: OpcuaDataType,
  initial: string,
): Promise<VueWrapper> {
  const wrapper = mount(NodeFormDialog, {
    props: { modelValue: false, nodes: [] },
    global: { stubs: { Teleport: true } },
  })
  await wrapper.setProps({ modelValue: true })
  await fill(wrapper, '标识', 'Artificial.Temperature')
  await fill(wrapper, '浏览名称（BrowseName）', 'Temperature')
  const field = wrapper
    .findAllComponents(DtField)
    .find((one) => one.props('label') === '数据类型')
  field?.findComponent(DtSelect).vm.$emit('update:modelValue', dataType)
  await flushPromises()
  await fill(wrapper, '初值', initial)
  return wrapper
}

/**
 * 点击弹窗中的创建按钮提交表单。
 * @param wrapper 已挂载的节点表单弹窗包装器。
 */
async function submit(wrapper: VueWrapper): Promise<void> {
  const button = wrapper.findAll('button').find((one) => one.text() === '创建')
  if (button === undefined) throw new Error('没有创建按钮')
  await button.trigger('click')
}

/** 验证节点创建时初值类型转换、校验与字段联动。 */
describe('节点初值', () => {
  /** 验证各数据类型合法初值提交时保持对应 JSON 类型。 */
  it.each<{ dataType: OpcuaDataType; raw: string; expected: unknown }>([
    { dataType: 'double', raw: '47.2', expected: 47.2 },
    { dataType: 'float', raw: '12.5', expected: 12.5 },
    { dataType: 'double', raw: '1e40', expected: 1e40 },
    { dataType: 'int32', raw: '-2147483648', expected: -2147483648 },
    { dataType: 'int64', raw: '9007199254740991', expected: 9007199254740991 },
    { dataType: 'boolean', raw: 'false', expected: false },
    { dataType: 'boolean', raw: 'true', expected: true },
    { dataType: 'string', raw: '47.2', expected: '47.2' },
    { dataType: 'byte_string', raw: '字节', expected: '字节' },
  ])(
    '$dataType 初值 $raw 保持 JSON 类型',
    async ({ dataType, raw, expected }) => {
      const wrapper = await render(dataType, raw)
      await submit(wrapper)
      const payload =
        wrapper.emitted<[OpcuaNodeCreateInput]>('create')?.[0]?.[0]
      expect(payload?.initial_value).toBe(expected)
    },
  )

  /** 验证非法初值会阻止创建并展示字段错误提示。 */
  it.each<{ dataType: OpcuaDataType; raw: string }>([
    { dataType: 'double', raw: 'not-a-number' },
    { dataType: 'float', raw: '1e40' },
    { dataType: 'double', raw: 'Infinity' },
    { dataType: 'double', raw: '1e999' },
    { dataType: 'int32', raw: '2147483648' },
    { dataType: 'int32', raw: '1.5' },
    { dataType: 'int64', raw: '9007199254740992' },
    { dataType: 'boolean', raw: 'false-ish' },
    { dataType: 'boolean', raw: '1' },
  ])('$dataType 非法初值 $raw 阻止创建并提示', async ({ dataType, raw }) => {
    const wrapper = await render(dataType, raw)
    await submit(wrapper)
    expect(wrapper.emitted('create')).toBeUndefined()
    expect(
      wrapper
        .findAllComponents(DtField)
        .find((one) => one.props('label') === '初值')
        ?.props('error'),
    ).toBeTruthy()
  })

  /** 验证父对象节点与可写访问权限按选择值提交。 */
  it('父对象和可写权限按选择提交', async () => {
    const wrapper = await render('double', '47.2')
    const parent: OpcuaNode = {
      id: 'object-1',
      instance_id: 'instance-1',
      parent_id: null,
      node_class: 'object',
      identifier: 'Artificial',
      identifier_kind: 'string',
      node_id: 'ns=2;s=Artificial',
      browse_name: '人工对象',
      data_type: null,
      value_rank: -1,
      array_dimensions: null,
      access_level: 1,
      initial_value: null,
      description: null,
      created_at: '2026-10-04T00:00:00Z',
      updated_at: '2026-10-04T00:00:00Z',
    }
    await wrapper.setProps({ nodes: [parent] })
    const fields = wrapper.findAllComponents(DtField)
    fields
      .find((one) => one.props('label') === '父节点')
      ?.findComponent(DtSelect)
      .vm.$emit('update:modelValue', parent.id)
    fields
      .find((one) => one.props('label') === '访问权限')
      ?.findComponent(DtSelect)
      .vm.$emit('update:modelValue', 'writable')
    await flushPromises()
    await submit(wrapper)
    expect(
      wrapper.emitted<[OpcuaNodeCreateInput]>('create')?.[0]?.[0],
    ).toMatchObject({
      parent_id: parent.id,
      access_level: 3,
      initial_value: 47.2,
    })
  })

  /** 验证未填写初值时提交结果省略初值字段。 */
  it('空初值省略字段并使用后端类型零值', async () => {
    const wrapper = await render('double', '')
    await submit(wrapper)
    const payload = wrapper.emitted<[OpcuaNodeCreateInput]>('create')?.[0]?.[0]
    expect(payload).not.toHaveProperty('initial_value')
  })

  /** 验证对象节点提交时不携带变量专属字段。 */
  it('对象节点不携带变量类型与访问权限', async () => {
    const wrapper = await render('double', 'invalid')
    wrapper
      .findAllComponents(DtSelect)[0]
      ?.vm.$emit('update:modelValue', 'object')
    await flushPromises()
    await submit(wrapper)
    const payload = wrapper.emitted<[OpcuaNodeCreateInput]>('create')?.[0]?.[0]
    expect(payload).toMatchObject({ node_class: 'object', parent_id: null })
    expect(payload).not.toHaveProperty('initial_value')
    expect(payload).not.toHaveProperty('data_type')
    expect(payload).not.toHaveProperty('access_level')
  })

  /** 验证修正非法初值后可正常触发创建事件。 */
  it('非法初值改正后可以创建', async () => {
    const wrapper = await render('boolean', 'invalid')
    await submit(wrapper)
    expect(wrapper.emitted('create')).toBeUndefined()
    await fill(wrapper, '初值', 'false')
    await submit(wrapper)
    expect(
      wrapper.emitted<[OpcuaNodeCreateInput]>('create')?.[0]?.[0]
        ?.initial_value,
    ).toBe(false)
  })

  /** 验证取消并重新打开弹窗后清空表单与错误状态。 */
  it('取消和重开清除初值与错误，创建前须重填标识', async () => {
    const wrapper = await render('int32', 'invalid')
    const cancel = wrapper
      .findAll('button')
      .find((one) => one.text() === '取消')
    await cancel?.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await submit(wrapper)
    expect(wrapper.emitted('create')).toBeUndefined()
    expect(
      wrapper
        .findAllComponents(DtField)
        .find((one) => one.props('label') === '初值')
        ?.props('error'),
    ).toBeUndefined()
  })
})

/** 验证编辑既有节点配置时的字段可改性与只读保留。 */
describe('编辑节点配置', () => {
  const existing: OpcuaNode = {
    id: 'variable-1',
    instance_id: 'instance-1',
    parent_id: 'object-1',
    node_class: 'variable',
    identifier: 'Artificial.Temperature',
    identifier_kind: 'string',
    node_id: 'ns=2;s=Artificial.Temperature',
    browse_name: '温度',
    data_type: 'double',
    value_rank: -1,
    array_dimensions: null,
    access_level: 5,
    initial_value: 1,
    description: '传感器',
    created_at: '2026-10-04T00:00:00Z',
    updated_at: '2026-10-04T00:00:00Z',
  }

  /** 验证更新节点配置时保留 NodeId 与既有非可写权限位。 */
  it('数据类型、初值、描述、可写位可更新，保留其它权限位与 NodeId', async () => {
    const wrapper = mount(NodeFormDialog, {
      props: { modelValue: true, nodes: [], editNode: existing },
      global: { stubs: { Teleport: true } },
    })
    const inputs = wrapper.findAll('input')
    expect(
      inputs.some(
        (input) =>
          input.element.readOnly && input.element.value === existing.node_id,
      ),
    ).toBe(true)
    expect(wrapper.text()).not.toContain('父节点')

    const fields = wrapper.findAllComponents(DtField)
    fields
      .find((one) => one.props('label') === '数据类型')
      ?.getComponent(DtSelect)
      .vm.$emit('update:modelValue', 'int32')
    fields
      .find((one) => one.props('label') === '访问权限')
      ?.getComponent(DtSelect)
      .vm.$emit('update:modelValue', 'writable')
    await fill(wrapper, '描述', '')
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '保存')
      ?.trigger('click')

    expect(
      wrapper.emitted<[OpcuaNode, OpcuaNodeUpdateInput]>('update')?.[0]?.[1],
    ).toEqual({
      data_type: 'int32',
      initial_value: 1,
      access_level: 7,
      description: '',
    })
  })
})
