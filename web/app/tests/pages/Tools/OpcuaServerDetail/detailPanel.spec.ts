/** @fileoverview 节点详情面板的值展示、复制、写值校验、元数据与删除交互验证。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { OpcuaNode, OpcuaNodeValue } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as opcuaApi from '@/api/opcua'
import NodeDetailPanel from '@/pages/Tools/OpcuaServerDetail/components/NodeDetailPanel.vue'
import { useAuthStore } from '@/stores/auth'
import type * as RealtimeChannel from '@/composables/useRealtimeChannel'

vi.mock('@/composables/useRealtimeChannel', async () => {
  const actual = await vi.importActual<typeof RealtimeChannel>(
    '@/composables/useRealtimeChannel',
  )
  const { fakeRealtimeChannel } = await import('@/testing/realtimeChannel')
  const channel = fakeRealtimeChannel()
  return { ...actual, useRealtimeChannel: () => channel }
})

/** 确认弹窗请求参数。 */
interface ConfirmAsk {
  title: string
  message: string
  confirmText?: string
  danger?: boolean
}
const confirmSpy = vi.fn<(request: ConfirmAsk) => Promise<boolean>>()
const successToast = vi.fn()
const errorToast = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({
      success: successToast,
      error: errorToast,
      info: vi.fn(),
    }),
  }
})

const copySpy = vi.fn<(text: string) => Promise<boolean>>()
vi.mock('@/utils/clipboard', () => ({
  copyText: (text: string) => copySpy(text),
}))

/**
 * 构造测试用节点数据。
 * @param over 覆盖默认字段的取值。
 */
function node(over: Partial<OpcuaNode> = {}): OpcuaNode {
  return {
    id: 'n1',
    instance_id: 'i1',
    parent_id: null,
    node_class: 'variable',
    identifier: 'T1',
    identifier_kind: 'string',
    node_id: 'ns=2;s=T1',
    browse_name: 'Temperature',
    data_type: 'double',
    value_rank: -1,
    array_dimensions: null,
    access_level: 3,
    initial_value: null,
    description: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 挂载节点详情面板并预置读取返回值。
 * @param over 覆盖默认节点字段的取值。
 * @param live 覆盖默认读取值结果的字段。
 * @param parentName 父节点名称。
 */
async function panel(
  over: Partial<OpcuaNode> = {},
  live: Partial<OpcuaNodeValue> = {},
  parentName: string | null = null,
) {
  const currentNode = node(over)
  vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
    node_id: 'ns=2;s=T1',
    identifier: 'T1',
    data_type: currentNode.data_type,
    value: 21.5,
    is_live: true,
    ...live,
  })
  const wrapper = mount(NodeDetailPanel, {
    props: { instanceId: 'i1', node: currentNode, parentName },
  })
  await flushPromises()
  return wrapper
}

/**
 * 在详情面板中查找指定文本的按钮。
 * @param wrapper 已挂载的详情面板包装器。
 * @param text 按钮显示文本。
 */
function button(
  wrapper: Awaited<ReturnType<typeof panel>>,
  text: string,
): ReturnType<typeof wrapper.findAll>[number] | undefined {
  return wrapper.findAll('button').find((item) => item.text() === text)
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  confirmSpy.mockReset().mockResolvedValue(true)
  copySpy.mockReset().mockResolvedValue(true)
  successToast.mockReset()
  errorToast.mockReset()
  const codes = ['opcua:view', 'opcua:operate', 'opcua:manage']
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证节点值展示、未运行说明、错误处理与手动刷新。 */
describe('先看值', () => {
  /** 验证面板优先显示读取到的实时节点值。 */
  it('当前值摆在最上面，且是取回来的实时值', async () => {
    expect((await panel()).text()).toContain('21.5')
  })

  /** 验证实例未运行时说明当前显示初值且重启恢复。 */
  it('⚠ 实例没跑时说清这是库里的初值，且节点值不落库', async () => {
    const text = (await panel({}, { is_live: false })).text()
    expect(text).toContain('实例未运行')
    expect(text).toContain('已保存的初始值')
    expect(text).toContain('重启后将恢复为初始值')
  })

  /** 验证实例运行时不展示初值提示。 */
  it('实例在跑时不出那条提示', async () => {
    expect((await panel()).text()).not.toContain('已保存的初始值')
  })

  /** 验证读取失败时展示后端返回的错误信息。 */
  it('取值失败时把后端的话原样摆在值的位置，而不是显示一个假的「—」', async () => {
    vi.spyOn(opcuaApi, 'readNodeValue').mockRejectedValue(
      new BizError(42101, '实例未运行', 409, 'trace-1'),
    )
    const wrapper = mount(NodeDetailPanel, {
      props: { instanceId: 'i1', node: node(), parentName: null },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('实例未运行')
  })

  /** 验证点击手动刷新立即重新读取节点值。 */
  it('手动刷新立刻再取一次，不用等下一个轮询周期', async () => {
    const wrapper = await panel()
    const read = vi.mocked(opcuaApi.readNodeValue)
    expect(read).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('21.5')
    read.mockClear().mockResolvedValue({
      node_id: 'ns=2;s=T1',
      identifier: 'T1',
      data_type: 'double',
      value: 22,
      is_live: true,
    })
    await button(wrapper, '刷新')?.trigger('click')
    await flushPromises()
    expect(read).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('22')
  })
})

/** 验证 NodeId 一键复制与失败提示。 */
describe('NodeId 一键可取', () => {
  /** 验证复制操作复制完整 NodeId 并给出成功提示。 */
  it('复制的是完整 NodeId——上位机组态里要粘的就是这一段', async () => {
    const wrapper = await panel()
    await wrapper.find('button[aria-label="复制 NodeId"]').trigger('click')
    await flushPromises()
    expect(copySpy).toHaveBeenCalledWith('ns=2;s=T1')
    expect(successToast).toHaveBeenCalledWith('NodeId 已复制')
  })

  /** 验证复制失败时提示手动选中而非显示成功。 */
  it('复制不了时告诉人手动选中，而不是假装成功了', async () => {
    copySpy.mockResolvedValue(false)
    const wrapper = await panel()
    await wrapper.find('button[aria-label="复制 NodeId"]').trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalledWith(expect.stringContaining('手动选中'))
  })
})

/** 验证写值确认、权限限制、类型校验与并发防护。 */
describe('写值', () => {
  /** 验证写入前弹出确认框并说明对上位机的影响。 */
  it('⚠ 写之前必须确认，并把「上位机下一次采样就会拿到新值」说出来', async () => {
    const write = vi
      .spyOn(opcuaApi, 'writeNodeValue')
      .mockResolvedValue({ node_id: 'x', identifier: 'T1', value: null })
    const wrapper = await panel()
    await wrapper.find('input[aria-label="要写入的值"]').setValue('30')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(confirmSpy.mock.calls[0]?.[0]?.message).toContain('30')
    expect(confirmSpy.mock.calls[0]?.[0]?.message).toContain('上位机')
    expect(write).toHaveBeenCalledWith('i1', 'n1', 30)
  })

  /** 验证取消确认时不发起写值请求。 */
  it('确认框里被取消时不写', async () => {
    confirmSpy.mockResolvedValue(false)
    const write = vi
      .spyOn(opcuaApi, 'writeNodeValue')
      .mockResolvedValue({ node_id: 'x', identifier: 'T1', value: null })
    const wrapper = await panel()
    await wrapper.find('input[aria-label="要写入的值"]').setValue('30')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证写入成功后立即重新读取节点值。 */
  it('写完立刻重取一次，让人当场确认上位机读到的是新值', async () => {
    vi.spyOn(opcuaApi, 'writeNodeValue').mockResolvedValue({
      node_id: 'x',
      identifier: 'T1',
      value: null,
    })
    const wrapper = await panel()
    const read = vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'ns=2;s=T1',
      identifier: 'T1',
      data_type: 'double',
      value: 30,
      is_live: true,
    })
    await wrapper.find('input[aria-label="要写入的值"]').setValue('30')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(read).toHaveBeenCalled()
    expect(wrapper.text()).toContain('30')
  })

  /** 验证写值区域提示写入会即时影响上位机读取值。 */
  it('⚠ 写值区旁边写明会立刻改变上位系统读到的现场数据', async () => {
    expect((await panel()).text()).toContain('写值会立刻改变上位系统读到的')
  })

  /** 验证只读节点隐藏写值表单并说明原因。 */
  it('⚠ 访问级别不含可写时整个写值区不出现，并说明原因', async () => {
    const wrapper = await panel({ access_level: 1 })
    expect(wrapper.find('input[aria-label="要写入的值"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('当前节点为只读')
  })

  /** 验证对象节点不展示写值表单或只读提示。 */
  it('对象节点没有值可写，也不提「不可写」这种无关的话', async () => {
    const wrapper = await panel({ node_class: 'object', access_level: 0 })
    expect(wrapper.find('input[aria-label="要写入的值"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('当前节点为只读')
  })

  /** 验证切换节点时清空上一个节点的待写入草稿。 */
  it('⚠ 换节点时清掉上一个节点的草稿，A 的输入不许被写进 B', async () => {
    const write = vi
      .spyOn(opcuaApi, 'writeNodeValue')
      .mockResolvedValue({ node_id: 'x', identifier: 'T1', value: null })
    const wrapper = await panel()
    await wrapper.find('input[aria-label="要写入的值"]').setValue('30')
    await wrapper.setProps({ node: node({ id: 'n2', browse_name: 'Other' }) })
    await flushPromises()
    expect(
      (
        wrapper.find('input[aria-label="要写入的值"]')
          .element as HTMLInputElement
      ).value,
    ).toBe('')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证空输入禁止提交写入。 */
  it('⚠ 空输入不许下发——数值类型下那会静默变成一次「写 0」', async () => {
    const write = vi
      .spyOn(opcuaApi, 'writeNodeValue')
      .mockResolvedValue({ node_id: 'x', identifier: 'T1', value: null })
    const wrapper = await panel()
    expect(button(wrapper, '写入')?.attributes('disabled')).toBeDefined()
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证数值节点允许正常写入 0。 */
  it('⚠ 写 0 本身是合法的，不能被「空值防线」一起挡掉', async () => {
    const write = vi
      .spyOn(opcuaApi, 'writeNodeValue')
      .mockResolvedValue({ node_id: 'x', identifier: 'T1', value: null })
    const wrapper = await panel()
    await wrapper.find('input[aria-label="要写入的值"]').setValue('0')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(write).toHaveBeenCalledWith('i1', 'n1', 0)
  })

  /** 验证布尔节点拒绝非法文本输入并给出提示。 */
  it.each(['True', 'yes', '1'])(
    '⚠ 布尔节点写「%s」不许悄悄变成 false 下发',
    async (text) => {
      const write = vi
        .spyOn(opcuaApi, 'writeNodeValue')
        .mockResolvedValue({ node_id: 'x', identifier: 'T1', value: null })
      const wrapper = await panel({ data_type: 'boolean' })
      await wrapper.find('input[aria-label="要写入的值"]').setValue(text)
      expect(button(wrapper, '写入')?.attributes('disabled')).toBeDefined()
      expect(wrapper.text()).toContain('true 或 false')
      await button(wrapper, '写入')?.trigger('click')
      await flushPromises()
      expect(write).not.toHaveBeenCalled()
    },
  )

  /** 验证整数节点在提交前拦截小数输入。 */
  it('整数节点写小数在提交前拦下', async () => {
    const wrapper = await panel({ data_type: 'int32' })
    await wrapper.find('input[aria-label="要写入的值"]').setValue('1.5')
    expect(button(wrapper, '写入')?.attributes('disabled')).toBeDefined()
  })

  /** 验证布尔节点允许提交带空白的合法真值。 */
  it('布尔节点写 true 照常下发真值', async () => {
    const write = vi
      .spyOn(opcuaApi, 'writeNodeValue')
      .mockResolvedValue({ node_id: 'x', identifier: 'T1', value: null })
    const wrapper = await panel({ data_type: 'boolean' })
    await wrapper.find('input[aria-label="要写入的值"]').setValue(' true ')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(write).toHaveBeenCalledWith('i1', 'n1', true)
  })

  /** 验证数据类型待重启生效时写值按当前运行类型解析。 */
  it('新类型待重启生效时，写值按当前运行类型解析', async () => {
    const write = vi.spyOn(opcuaApi, 'writeNodeValue').mockResolvedValue({
      node_id: 'ns=2;s=T1',
      identifier: 'T1',
      value: 3.5,
    })
    const wrapper = await panel(
      { data_type: 'boolean' },
      { data_type: 'double' },
    )
    await wrapper.find('input[aria-label="要写入的值"]').setValue('3.5')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(write).toHaveBeenCalledWith('i1', 'n1', 3.5)
  })

  /** 验证确认写入期间切换节点会放弃下发。 */
  it('写值确认期间换节点时不下发', async () => {
    /** 触发等待中的写值确认决议。 */
    let approve: (value: boolean) => void = () => {}
    confirmSpy.mockReturnValue(new Promise((resolve) => (approve = resolve)))
    const write = vi.spyOn(opcuaApi, 'writeNodeValue')
    const wrapper = await panel()
    await wrapper.find('input[aria-label="要写入的值"]').setValue('3.5')
    await button(wrapper, '写入')?.trigger('click')
    await wrapper.setProps({ node: node({ id: 'n2' }) })
    approve(true)
    await flushPromises()
    expect(write).not.toHaveBeenCalled()
  })

  /** 验证写入失败时展示后端返回错误消息。 */
  it('写值失败时把后端的话原样报出来', async () => {
    vi.spyOn(opcuaApi, 'writeNodeValue').mockRejectedValue(
      new BizError(42111, '该节点不可写', 409, 'trace-2'),
    )
    const wrapper = await panel()
    await wrapper.find('input[aria-label="要写入的值"]').setValue('1')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalledWith('该节点不可写')
  })

  /** 验证写入在途时禁用输入与按钮以防重复提交。 */
  it('写值在途时禁用输入与按钮，连续点击不会并发下发两次写入', async () => {
    let resolveWrite:
      | ((value: Awaited<ReturnType<typeof opcuaApi.writeNodeValue>>) => void)
      | undefined
    const writeSpy = vi.spyOn(opcuaApi, 'writeNodeValue').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve
        }),
    )
    const wrapper = await panel()
    const input = wrapper.find('input[aria-label="要写入的值"]')
    await input.setValue('42')
    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(input.attributes('disabled')).toBeDefined()
    expect(button(wrapper, '写入')?.attributes('disabled')).toBeDefined()

    await button(wrapper, '写入')?.trigger('click')
    await flushPromises()
    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(confirmSpy).toHaveBeenCalledTimes(1)

    resolveWrite?.({ node_id: 'ns=2;s=T1', identifier: 'T1', value: 42 })
    await flushPromises()
    expect(input.attributes('disabled')).toBeUndefined()
    expect(successToast).toHaveBeenCalledWith('值已写入')
  })
})

/** 验证节点元数据可读化展示。 */
describe('元数据', () => {
  /** 验证访问级别与值维度显示为可读文案。 */
  it('把裸编码翻成人话，而不是把 3 和 -1 直接摆出来', async () => {
    const text = (await panel()).text()
    expect(text).toContain('可读 · 可写')
    expect(text).toContain('标量')
  })

  /** 验证根节点将父节点显示为根标记。 */
  it('父节点名字给出来；根节点如实说是根', async () => {
    expect((await panel()).text()).toContain('（根）')
  })

  /** 验证存在父节点时展示父节点浏览名称。 */
  it('有父节点时显示父的 BrowseName', async () => {
    const wrapper = await panel({}, {}, 'Line1')
    expect(wrapper.text()).toContain('Line1')
  })

  /** 验证数组节点显示维长与维度说明。 */
  it('数组维长与初值都摆出来', async () => {
    const wrapper = await panel({
      value_rank: 1,
      array_dimensions: [3, 4],
      initial_value: 7,
    })
    expect(wrapper.text()).toContain('3 × 4')
    expect(wrapper.text()).toContain('一维数组')
  })

  /** 验证对象节点隐藏值维度字段。 */
  it('对象节点不摆值维度这些与它无关的字段', async () => {
    const wrapper = await panel({ node_class: 'object', data_type: null })
    expect(wrapper.text()).not.toContain('值维度')
  })

  /** 验证节点描述在存在时正常展示。 */
  it('有描述就显示描述', async () => {
    expect((await panel({ description: '一号线出口温度' })).text()).toContain(
      '一号线出口温度',
    )
  })
})

/** 验证删除操作事件上抛。 */
describe('删除', () => {
  /** 验证点击删除将当前节点交给上层处理。 */
  it('删除按钮把节点原样交回上层去确认，自己不发请求', async () => {
    const wrapper = await panel()
    await button(wrapper, '删除节点')?.trigger('click')
    expect(wrapper.emitted('remove')?.[0]?.[0]).toMatchObject({ id: 'n1' })
  })
})
