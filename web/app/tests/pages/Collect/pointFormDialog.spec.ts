/** @fileoverview 点位表单弹窗的误关保护、多协议地址校验、字段提交与在途禁用契约测试。 */
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { DtNumberInput, DtSelect, DtSwitch } from '@dt/ui'

import PointFormDialog from '@/pages/Collect/components/PointFormDialog.vue'
import type { CollectPoint, CollectProtocol } from '@dt/contracts'

/**
 * 挂载点位表单弹窗组件。
 * @param protocol 数据源协议类型
 * @param busy 是否处于提交中状态
 * @param point 待编辑点位或为空表示新建
 */
async function render(
  protocol: CollectProtocol = 'opcua',
  busy = false,
  point: CollectPoint | null = null,
): Promise<VueWrapper> {
  const wrapper = mount(PointFormDialog, {
    props: {
      modelValue: true,
      point,
      protocol,
      busy,
    },
    attachTo: document.body,
    global: { stubs: { Teleport: true } },
  })
  await flushPromises()
  return wrapper
}

/**
 * 填写弹窗内第一个文本输入框。
 * @param wrapper 已挂载的弹窗包装器
 * @param value 目标输入文本
 */
async function fillFirstText(wrapper: VueWrapper, value: string) {
  const input = wrapper.findAll('input').find((one) => {
    const type = one.attributes('type')
    return type === undefined || type === 'text'
  })
  if (input === undefined) throw new Error('弹窗里没有文本输入框')
  await input.setValue(value)
}

/**
 * 批量设置表单中的数值输入框值。
 * @param wrapper 已挂载的弹窗包装器
 * @param values 按顺序写入的数值列表
 */
function setNumberInputs(wrapper: VueWrapper, values: readonly number[]): void {
  const inputs = wrapper.findAllComponents(DtNumberInput)
  values.forEach((value, index) => {
    const input = inputs[index]
    if (input === undefined) throw new Error('点位参数输入框不存在')
    input.vm.$emit('update:modelValue', value)
  })
}

/** 未保存更改时的遮罩误关保护。 */
describe('误关保护', () => {
  /** 验证未修改表单时点击遮罩可正常关闭。 */
  it('还没动过时点外面照常关得掉', async () => {
    const wrapper = await render()

    await wrapper.find('.dt-modal__backdrop').trigger('click')

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })

  /** 验证修改表单后点击遮罩保持开启并提示未提交更改。 */
  it('⚠ 填过之后点外面不关，也不清空已经填的内容', async () => {
    const wrapper = await render()

    await fillFirstText(wrapper, 'outlet_temp')
    await wrapper.find('.dt-modal__backdrop').trigger('click')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.text()).toContain('存在未提交的更改')
  })
})

/** 验证 Modbus 点位按解码类型保存并拦截越界地址。 */
it('Modbus 按解码类型保存，拒绝跨越地址末端的点位', async () => {
  const wrapper = await render('modbus_tcp')
  await wrapper.get('input[placeholder="如：outlet_temp"]').setValue('speed')
  await wrapper.get('input[placeholder="如：出口温度"]').setValue('转速')
  const address = wrapper.get('input[placeholder="holding:0:float32"]')
  const save = wrapper
    .findAll('button')
    .find((button) => /保存|创建|添加/.test(button.text()))
  if (!save) throw new Error('找不到保存按钮')
  await address.setValue('holding:0:uint16')
  await save.trigger('click')
  expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
    data_type: 'int',
  })
  await address.setValue('coil:65535:bool')
  await save.trigger('click')
  expect(wrapper.emitted('create')?.[1]?.[0]).toMatchObject({
    data_type: 'bool',
    deadband: 0,
  })
  await address.setValue('holding:65535:float32')
  await save.trigger('click')
  expect(wrapper.emitted('create')).toHaveLength(2)
  expect(wrapper.text()).toContain('越过地址上限')
  await address.setValue('holding:0:float32')
  expect(wrapper.text()).not.toContain('越过地址上限')
  wrapper.unmount()
})

/** 验证 HTTP 点位支持 JSON Pointer 配置并保留默认归档参数。 */
it('HTTP 显示 JSON Pointer 配置，并保留相同的点位归档参数', async () => {
  const wrapper = await render('http')
  await wrapper.find('input[placeholder="如：outlet_temp"]').setValue('temp')
  await wrapper.find('input[placeholder="如：出口温度"]').setValue('接口温度')
  await wrapper
    .find('input[placeholder="/data/0/value"]')
    .setValue('/data/items/0/temp')
  expect(wrapper.text()).toContain('多个点位共享同一次接口响应')
  const save = wrapper
    .findAll('button')
    .find((one) => /保存|创建|添加/.test(one.text()))
  await save?.trigger('click')
  expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
    code: 'temp',
    address: '/data/items/0/temp',
    archive_enabled: true,
    archive_max_interval_ms: 60_000,
    archive_retention_days: null,
  })
  wrapper.unmount()
})

/** 验证提交前拦截无效 HTTP JSON Pointer 路径。 */
it('HTTP 无效路径在提交前说明，避免保存后静默没有实时值', async () => {
  const wrapper = await render('http')
  await wrapper.find('input[placeholder="如：outlet_temp"]').setValue('temp')
  await wrapper.find('input[placeholder="如：出口温度"]').setValue('接口温度')
  await wrapper
    .find('input[placeholder="/data/0/value"]')
    .setValue('data.items[0].temp')
  const save = wrapper
    .findAll('button')
    .find((one) => /保存|创建|添加/.test(one.text()))
  await save?.trigger('click')
  expect(wrapper.emitted('create')).toBeUndefined()
  expect(wrapper.text()).toContain('HTTP 寻址串应为 JSON Pointer')
  wrapper.unmount()
})

/** 验证点位描述与其他元数据一并去除首尾空白后保存。 */
it('saves a point description with the other metadata', async () => {
  const wrapper = await render()
  await wrapper.find('input[placeholder="如：outlet_temp"]').setValue('temp')
  await wrapper.find('input[placeholder="如：出口温度"]').setValue('出口温度')
  await wrapper
    .find('input[placeholder="ns=2;s=Plant1.OutletTemp"]')
    .setValue('ns=2;s=temp')
  await wrapper
    .find('input[placeholder="如：一号机出风口温度，也称送风温度"]')
    .setValue(' 一号机送风温度 ')
  const save = wrapper
    .findAll('button')
    .find((one) => /保存|创建|添加/.test(one.text()))
  expect(save).toBeDefined()
  await save?.trigger('click')
  expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
    code: 'temp',
    description: '一号机送风温度',
  })
  wrapper.unmount()
})

/** 验证手动创建保留含井号的点位编码与 OPC UA 寻址串。 */
it('手动添加保留包含 # 的点位编码与 OPC UA 寻址串', async () => {
  const wrapper = await render()
  const code = 'RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ'
  const address = `ns=2;s=${code}`
  await wrapper.find('input[placeholder="如：outlet_temp"]').setValue(code)
  await wrapper.find('input[placeholder="如：出口温度"]').setValue('压力泵频率')
  await wrapper
    .find('input[placeholder="ns=2;s=Plant1.OutletTemp"]')
    .setValue(address)
  await wrapper.find('input[placeholder="如：℃"]').setValue('Hz')
  wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'int')
  setNumberInputs(wrapper, [2500, 0.5, 45000, 30])
  const save = wrapper
    .findAll('button')
    .find((one) => /保存|创建|添加/.test(one.text()))
  await save?.trigger('click')
  expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
    code,
    address,
    data_type: 'int',
    unit: 'Hz',
    sampling_interval_ms: 2500,
    deadband: 0.5,
    archive_max_interval_ms: 45000,
    archive_retention_days: 30,
  })
  wrapper.findComponent(DtSwitch).vm.$emit('update:modelValue', false)
  await save?.trigger('click')
  expect(wrapper.emitted('create')?.[1]?.[0]).toMatchObject({
    code,
    address,
    archive_enabled: false,
  })
  wrapper.unmount()
})

/** 验证手动创建拒绝不合规的点位编码。 */
it.each(['', 'pump:freq', 'pump freq', 'a'.repeat(65)])(
  '手动添加拒绝不合规编码 %s',
  async (code) => {
    const wrapper = await render()
    await wrapper.find('input[placeholder="如：outlet_temp"]').setValue(code)
    const save = wrapper
      .findAll('button')
      .find((one) => /保存|创建|添加/.test(one.text()))
    await save?.trigger('click')
    expect(wrapper.emitted('create')).toBeUndefined()
    expect(wrapper.text()).toContain('点位编码')
    wrapper.unmount()
  },
)

/** 保存请求在途时的交互锁定行为。 */
describe('提交在途', () => {
  /** 验证提交期间展示加载状态并阻止关闭与重复提交。 */
  it('保存在途时按钮转圈、点外面与取消都关不掉', async () => {
    const wrapper = await render('opcua', true)
    const buttons = wrapper.findAll('button')
    const save = buttons.find((one) => one.text() === '保存')
    const cancel = buttons.find((one) => one.text() === '取消')
    expect(save?.attributes('aria-busy')).toBe('true')
    expect(cancel?.attributes('disabled')).toBeDefined()
    await wrapper.find('.dt-modal__backdrop').trigger('click')
    await save?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.emitted('create')).toBeUndefined()
  })
})

/** 验证清空采样周期时阻断提交并提示填写。 */
it('清空采样周期提交时拦下，不靠后端默认值悄悄补上', async () => {
  const wrapper = await render()
  await wrapper.find('input[placeholder="如：outlet_temp"]').setValue('temp')
  await wrapper.find('input[placeholder="如：出口温度"]').setValue('出口温度')
  await wrapper
    .find('input[placeholder="ns=2;s=Plant1.OutletTemp"]')
    .setValue('ns=2;s=temp')
  wrapper
    .findAllComponents(DtNumberInput)[0]
    ?.vm.$emit('update:modelValue', undefined)
  await wrapper
    .findAll('button')
    .find((one) => one.text() === '保存')
    ?.trigger('click')
  expect(wrapper.emitted('create')).toBeUndefined()
  expect(wrapper.text()).toContain('请填写采样周期')
  wrapper.unmount()
})

/** 验证关闭归档时隐藏死区配置且提交仍保留原死区值。 */
it('死区只管归档：关掉归档时不显示，提交照旧带上原值', async () => {
  const wrapper = await render()
  expect(wrapper.text()).toContain('归档死区')
  expect(wrapper.find('[aria-label="归档死区说明"]').exists()).toBe(true)
  expect(wrapper.find('[aria-label="归档心跳（毫秒）说明"]').exists()).toBe(
    true,
  )
  await wrapper.find('input[placeholder="如：outlet_temp"]').setValue('temp')
  await wrapper.find('input[placeholder="如：出口温度"]').setValue('出口温度')
  await wrapper
    .find('input[placeholder="ns=2;s=Plant1.OutletTemp"]')
    .setValue('ns=2;s=temp')
  setNumberInputs(wrapper, [1000, 0.5])
  wrapper.findComponent(DtSwitch).vm.$emit('update:modelValue', false)
  await flushPromises()
  expect(wrapper.text()).not.toContain('归档死区')
  expect(wrapper.find('[aria-label="归档死区说明"]').exists()).toBe(false)
  await wrapper
    .findAll('button')
    .find((one) => one.text() === '保存')
    ?.trigger('click')
  expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
    archive_enabled: false,
    deadband: 0.5,
  })
  wrapper.unmount()
})

const lowHeartbeatPoint: CollectPoint = {
  id: 'fixture',
  source_id: 'source',
  node_key: 'source:fixture',
  code: 'fixture',
  name: '合成点位',
  address: 'ns=2;s=Fixture',
  data_type: 'float',
  unit: null,
  sampling_interval_ms: 1000,
  deadband: 0,
  archive_enabled: true,
  archive_max_interval_ms: 25,
  archive_retention_days: null,
  created_at: '',
  updated_at: '',
}

/** 验证重新输入已有短归档心跳值时按原值提交。 */
it('重新输入已有的短归档心跳时按原值保存', async () => {
  const wrapper = await render('opcua', false, lowHeartbeatPoint)
  try {
    const heartbeat = wrapper.findAll('input[role="spinbutton"]')[2]
    if (heartbeat === undefined) throw new Error('归档心跳输入不存在')
    await heartbeat.setValue('25.0')
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '保存')
      ?.trigger('click')
    expect(wrapper.emitted('update')?.[0]?.[0]).toMatchObject({
      archive_max_interval_ms: 25,
    })
  } finally {
    wrapper.unmount()
  }
})

/** 验证非整数归档心跳会被校验拦截。 */
it('归档心跳不是整数时不提交更新', async () => {
  const wrapper = await render('opcua', false, lowHeartbeatPoint)
  try {
    const heartbeat = wrapper.findAll('input[role="spinbutton"]')[2]
    if (heartbeat === undefined) throw new Error('归档心跳输入不存在')
    await heartbeat.setValue('1000.5')
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '保存')
      ?.trigger('click')
    expect(wrapper.emitted('update')).toBeUndefined()
    expect(wrapper.text()).toContain('归档心跳必须是正整数')
  } finally {
    wrapper.unmount()
  }
})
