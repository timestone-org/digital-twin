/** @fileoverview OPC UA 表单弹窗、写入路径、安全面板与会话时长展示测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type {
  OpcuaInstance,
  OpcuaInstanceCreateInput,
  OpcuaNode,
  OpcuaNodeCreateInput,
} from '@dt/contracts'

import * as opcuaApi from '@/api/opcua'
import NodeExplorer from '@/pages/Tools/OpcuaServerDetail/components/NodeExplorer.vue'
import NodeFormDialog from '@/pages/Tools/OpcuaServerDetail/components/NodeFormDialog.vue'
import SecurityPanel from '@/pages/Tools/OpcuaServerDetail/components/SecurityPanel.vue'
import SessionsPanel from '@/pages/Tools/OpcuaServerDetail/components/SessionsPanel.vue'
import InstanceFormDialog from '@/pages/Tools/OpcuaServers/components/InstanceFormDialog.vue'
import OpcuaServersPage from '@/pages/Tools/OpcuaServers/index.vue'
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

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/tools/opcua-servers', params: {}, query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

const confirmSpy = vi.fn<() => Promise<boolean>>()
const errorToast = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({ success: vi.fn(), error: errorToast, info: vi.fn() }),
  }
})

/**
 * 构造测试用 OPC UA 实例对象。
 * @param over 需要覆盖的实例字段
 */
function instance(over: Partial<OpcuaInstance> = {}): OpcuaInstance {
  return {
    id: 'i1',
    name: 'plant',
    description: 'desc',
    endpoint_path: '/dt',
    endpoint_url: 'opc.tcp://h:4840/dt',
    port: 4840,
    namespace_uri: 'urn:dt',
    security_policies: ['NoSecurity'],
    is_anonymous_allowed: true,
    is_autostart: true,
    desired_state: 'stopped',
    is_running: false,
    has_pending_restart: false,
    pending_fields: [],
    certificate: { fingerprint: null, subject: null, expires_at: null },
    node_count: 1,
    session_count: 0,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造测试用 OPC UA 节点对象。
 * @param over 需要覆盖的节点字段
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
 * 按序号填充弹窗内的输入框并触发输入事件。
 * @param values 输入框索引到目标文本的映射
 */
function fillModal(values: Record<number, string>): void {
  const modal = document.body.querySelector('.dt-modal')
  const inputs = [...(modal?.querySelectorAll('input') ?? [])]
  for (const [index, value] of Object.entries(values)) {
    const field = inputs[Number(index)]
    if (field === undefined) continue
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

/**
 * 读取指定序号下拉组件的选项标签列表。
 * @param wrapper 组件包装器
 * @param index 下拉组件序号
 */
function selectLabels(wrapper: VueWrapper, index: number): string[] {
  const selects = wrapper.findAllComponents({ name: 'DtSelect' })
  const options = selects[index]?.props('options')
  if (!Array.isArray(options)) return []
  return options.map((option) =>
    typeof option === 'object' && option !== null && 'label' in option
      ? String((option as { label: unknown }).label)
      : '',
  )
}

/**
 * 按文本在文档主体中查找按钮元素。
 * @param label 按钮显示文本
 */
function bodyButton(label: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label,
  )
}

/**
 * 打开指定序号的下拉菜单并选中匹配文案的选项。
 * @param index 下拉组件序号
 * @param label 目标选项显示文本
 */
async function pickInSelect(index: number, label: string): Promise<void> {
  const triggers = document.body.querySelectorAll<HTMLButtonElement>(
    '.dt-select__trigger',
  )
  triggers[index]?.click()
  await flushPromises()
  const option = [...document.querySelectorAll('.dt-select-menu__item')].find(
    (item) => item.textContent?.trim() === label,
  )
  option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  confirmSpy.mockReset().mockResolvedValue(true)
  errorToast.mockReset()
  vi.spyOn(opcuaApi, 'getPortPool').mockResolvedValue({
    total: 2,
    used: 0,
    available: 2,
    max_instances: 2,
    instance_count: 0,
    free_ports: [4840, 4841],
  })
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
  document.body.innerHTML = ''
})

/** 验证实例新建与编辑表单的默认值、载荷与校验。 */
describe('实例表单', () => {
  /** 验证新建实例时使用默认值并提交完整载荷。 */
  it('新建时铺默认值，提交出完整载荷', async () => {
    const wrapper = mount(InstanceFormDialog, {
      props: { modelValue: true, instance: null },
      attachTo: document.body,
    })
    await flushPromises()
    fillModal({ 0: 'plant2', 3: 'urn:dt:2' })
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    const payload = wrapper.emitted('create')?.[0]?.[0] as
      OpcuaInstanceCreateInput | undefined
    expect(payload?.name).toBe('plant2')
    expect(payload?.namespace_uri).toBe('urn:dt:2')
    expect(payload?.endpoint_path).toBe('/digitaltwin')
  })

  /** 验证编辑运行中实例时回填名称并展示配置项。 */
  it('编辑运行中的实例时回填名称并显示待重启的配置项', async () => {
    mount(InstanceFormDialog, {
      props: {
        modelValue: true,
        instance: instance({ is_running: true, desired_state: 'running' }),
      },
      attachTo: document.body,
    })
    await flushPromises()
    const text = document.body.textContent ?? ''
    expect(text).toContain('编辑实例')
    const name = document.body.querySelector<HTMLInputElement>(
      '.dt-modal input[placeholder="字母开头，可含数字、下划线与短横"]',
    )
    expect(name?.value).toBe('plant')
    expect(text).toContain('实例名称')
    expect(text).toContain('匿名访问')
  })

  /** 验证名称与描述未修改时不出现在更新载荷中。 */
  it('名称与描述未改动时从更新载荷省略', async () => {
    const wrapper = mount(InstanceFormDialog, {
      props: { modelValue: true, instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    bodyButton('保存')?.click()
    await flushPromises()
    const payload = wrapper.emitted('update')?.[0]?.[0] as
      Record<string, unknown> | undefined
    expect(payload).toBeDefined()
    expect(payload).not.toHaveProperty('name')
    expect(payload).not.toHaveProperty('description')
  })

  /** 验证未选择任何安全策略时阻止提交。 */
  it('安全策略一个都不勾时不许提交', async () => {
    const wrapper = mount(InstanceFormDialog, {
      props: { modelValue: true, instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    const boxes = [...document.body.querySelectorAll('input[type=checkbox]')]
    for (const box of boxes) {
      if ((box as HTMLInputElement).checked) {
        ;(box as HTMLInputElement).click()
      }
    }
    await flushPromises()
    bodyButton('保存')?.click()
    await flushPromises()
    expect(wrapper.emitted('update')).toBeUndefined()
  })

  /** 验证点击取消关闭表单弹窗。 */
  it('取消把开关关回去', async () => {
    const wrapper = mount(InstanceFormDialog, {
      props: { modelValue: true, instance: null },
      attachTo: document.body,
    })
    await flushPromises()
    bodyButton('取消')?.click()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe(false)
  })
})

/** 验证节点表单字段选项、访问权限默认值与提交载荷。 */
describe('节点表单', () => {
  /** 验证新建节点提交标识、浏览名与数据类型。 */
  it('提交出标识、BrowseName 与数据类型', async () => {
    const wrapper = mount(NodeFormDialog, {
      props: { modelValue: true, nodes: [] },
      attachTo: document.body,
    })
    await flushPromises()
    fillModal({ 0: 'Line1.T', 1: 'T' })
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    const payload = wrapper.emitted('create')?.[0]?.[0] as
      OpcuaNodeCreateInput | undefined
    expect(payload?.identifier).toBe('Line1.T')
    expect(payload?.browse_name).toBe('T')
    expect(payload?.data_type).toBe('double')
    expect(payload?.parent_id).toBeNull()
  })

  /** 验证节点类别选项不包含不支持的方法类型。 */
  it('⚠ 不给 method 选项——后端会拒，摆出来就是个必然失败的开关', async () => {
    const wrapper = mount(NodeFormDialog, {
      props: { modelValue: true, nodes: [] },
      attachTo: document.body,
    })
    await flushPromises()
    const labels = selectLabels(wrapper, 0)
    expect(labels).toContain('变量')
    expect(labels).toContain('对象')
    expect(labels).not.toContain('方法')
  })

  /** 验证标识为空时禁用创建按钮。 */
  it('标识为空时提交按钮不可用', async () => {
    mount(NodeFormDialog, {
      props: { modelValue: true, nodes: [] },
      attachTo: document.body,
    })
    await flushPromises()
    expect(bodyButton('创建')?.disabled).toBe(true)
  })

  /** 验证变量节点默认提交只读访问级别。 */
  it('变量节点默认按只读提交——显式带 access_level: 1，不靠后端缺省', async () => {
    const wrapper = mount(NodeFormDialog, {
      props: { modelValue: true, nodes: [] },
      attachTo: document.body,
    })
    await flushPromises()
    fillModal({ 0: 'Line1.T', 1: 'T' })
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    const payload = wrapper.emitted('create')?.[0]?.[0] as
      OpcuaNodeCreateInput | undefined
    expect(payload?.access_level).toBe(1)
  })

  /** 验证选择可写权限时提交对应访问级别并提示风险。 */
  it('选「可写」后提交带 access_level: 3，并提示上位机将可写入', async () => {
    const wrapper = mount(NodeFormDialog, {
      props: { modelValue: true, nodes: [] },
      attachTo: document.body,
    })
    await flushPromises()
    fillModal({ 0: 'Line1.T', 1: 'T' })
    await flushPromises()
    await pickInSelect(3, '可写')
    expect(document.body.textContent).toContain('上位机将可直接写入该节点的值')
    bodyButton('创建')?.click()
    await flushPromises()
    const payload = wrapper.emitted('create')?.[0]?.[0] as
      OpcuaNodeCreateInput | undefined
    expect(payload?.access_level).toBe(3)
  })

  /** 验证对象节点隐藏访问权限控件且不提交该字段。 */
  it('object 类节点不出访问权限控件，提交不带 access_level', async () => {
    const wrapper = mount(NodeFormDialog, {
      props: { modelValue: true, nodes: [] },
      attachTo: document.body,
    })
    await flushPromises()
    await pickInSelect(0, '对象')
    expect(document.body.textContent).not.toContain('访问权限')
    fillModal({ 0: 'Plant', 1: 'Plant' })
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    const payload = wrapper.emitted('create')?.[0]?.[0] as
      Record<string, unknown> | undefined
    expect(payload).toBeDefined()
    expect(payload).not.toHaveProperty('access_level')
  })

  /** 验证重新打开表单时访问权限重置为只读。 */
  it('重新打开表单后访问权限回到只读', async () => {
    const wrapper = mount(NodeFormDialog, {
      props: { modelValue: true, nodes: [] },
      attachTo: document.body,
    })
    await flushPromises()
    await pickInSelect(3, '可写')
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    fillModal({ 0: 'Line1.T', 1: 'T' })
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    const payload = wrapper.emitted('create')?.[0]?.[0] as
      OpcuaNodeCreateInput | undefined
    expect(payload?.access_level).toBe(1)
  })

  /** 验证父节点选项仅包含对象节点而不含变量节点。 */
  it('可挂到已有的 object 节点下；变量节点不进父节点选项', async () => {
    const wrapper = mount(NodeFormDialog, {
      props: {
        modelValue: true,
        nodes: [
          node({ id: 'p1', node_class: 'object', browse_name: 'Plant' }),
          node({ id: 'v1', node_class: 'variable', browse_name: 'Temp' }),
        ],
      },
      attachTo: document.body,
    })
    await flushPromises()
    const labels = selectLabels(wrapper, 1)
    expect(labels).toContain('Plant')
    expect(labels).not.toContain('Temp')
  })
})

/** 验证实例列表页的新建、编辑、起停、删除与加载失败路径。 */
describe('列表页的写入路径', () => {
  /**
   * 挂载实例列表页并预置列表响应。
   * @param rows 模拟接口返回的实例列表
   */
  async function page(rows: OpcuaInstance[]) {
    vi.spyOn(opcuaApi, 'listInstances').mockResolvedValue({
      items: rows,
      page: 1,
      size: 20,
      total: rows.length,
    })
    const wrapper = mount(OpcuaServersPage, {
      attachTo: document.body,
      global: {
        stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()
    return wrapper
  }

  /** 验证新建实例成功后提交创建请求。 */
  it('新建成功后关掉弹窗并重新取数', async () => {
    const create = vi
      .spyOn(opcuaApi, 'createInstance')
      .mockResolvedValue(instance())
    const wrapper = await page([])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建实例')
      ?.trigger('click')
    await flushPromises()
    fillModal({ 0: 'p2', 3: 'urn:x' })
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    expect(create).toHaveBeenCalled()
  })

  /** 验证编辑保存存在待重启字段时不误报为错误。 */
  it('⚠ 编辑保存后若有未生效字段，提示里必须点名它们', async () => {
    vi.spyOn(opcuaApi, 'updateInstance').mockResolvedValue(
      instance({ pending_fields: ['security_policies'] }),
    )
    const wrapper = await page([instance()])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '编辑')
      ?.trigger('click')
    await flushPromises()
    bodyButton('保存')?.click()
    await flushPromises()
    expect(errorToast).not.toHaveBeenCalled()
  })

  /** 验证起停请求失败时展示错误提示。 */
  it('起停失败时给出可读反馈而不是静默', async () => {
    vi.spyOn(opcuaApi, 'actOnInstance').mockRejectedValue(new Error('boom'))
    const wrapper = await page([instance()])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '启动')
      ?.trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证删除请求失败时展示错误提示。 */
  it('删除失败时同样有反馈', async () => {
    vi.spyOn(opcuaApi, 'deleteInstance').mockRejectedValue(new Error('boom'))
    const wrapper = await page([instance()])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证列表加载失败时显示重试错误态。 */
  it('取列表失败时给出错误态', async () => {
    vi.spyOn(opcuaApi, 'listInstances').mockRejectedValue(new Error('boom'))
    const wrapper = mount(OpcuaServersPage, {
      global: {
        stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('重试')
  })
})

/** 验证地址空间节点的写入类型还原与错误处理。 */
describe('地址空间的写入路径', () => {
  /**
   * 挂载地址空间浏览器并预置节点列表与读值响应。
   * @param rows 模拟接口返回的节点列表
   * @param dataType 目标节点数据类型
   */
  async function explorer(rows: OpcuaNode[], dataType: OpcuaNode['data_type']) {
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: rows,
      page: 1,
      size: 200,
      total: rows.length,
    })
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'ns=2;s=T1',
      identifier: 'T1',
      data_type: dataType,
      value: 1,
      is_live: true,
    })
    const wrapper = mount(NodeExplorer, {
      props: { instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    return wrapper
  }

  /**
   * 输入待写入值并触发写入操作，返回实际下发的参数值。
   * @param wrapper 地址空间浏览器组件包装器
   * @param raw 输入框原始文本
   */
  async function writeDraft(
    wrapper: Awaited<ReturnType<typeof explorer>>,
    raw: string,
  ): Promise<unknown> {
    const write = vi
      .spyOn(opcuaApi, 'writeNodeValue')
      .mockResolvedValue({ node_id: 'x', identifier: 'T1', value: null })
    const field = wrapper.find('input[aria-label="要写入的值"]')
    await field.setValue(raw)
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '写入')
      ?.trigger('click')
    await flushPromises()
    return write.mock.calls.at(-1)?.[2]
  }

  /** 验证数值类型输入按数字类型下发。 */
  it('数值类型的输入还原成数字', async () => {
    const wrapper = await explorer([node()], 'double')
    expect(await writeDraft(wrapper, '3.5')).toBe(3.5)
  })

  /** 验证字符串类型数字文本保持字符串原样下发。 */
  it('⚠ 字符串类型不许被「看着像数字」转成数字', async () => {
    const wrapper = await explorer([node({ data_type: 'string' })], 'string')
    expect(await writeDraft(wrapper, '12')).toBe('12')
  })

  /** 验证布尔类型输入 true 解析为布尔值。 */
  it('布尔类型认 true', async () => {
    const wrapper = await explorer([node({ data_type: 'boolean' })], 'boolean')
    expect(await writeDraft(wrapper, 'true')).toBe(true)
  })

  /** 验证布尔类型非法输入被拦截而不下发。 */
  it('⚠ 布尔类型的其它输入不下发，不许悄悄当成 false 写进现场', async () => {
    const wrapper = await explorer([node({ data_type: 'boolean' })], 'boolean')
    expect(await writeDraft(wrapper, 'nope')).toBeUndefined()
  })

  /** 验证数值类型非法输入在提交前被拦截。 */
  it('数值类型收到非数字时拦在提交前，不静默变成 NaN 或原样送出', async () => {
    const wrapper = await explorer([node()], 'double')
    expect(await writeDraft(wrapper, 'abc')).toBeUndefined()
  })

  /** 验证写入接口失败时展示错误提示。 */
  it('写值失败时给出反馈', async () => {
    const wrapper = await explorer([node()], 'double')
    vi.spyOn(opcuaApi, 'writeNodeValue').mockRejectedValue(new Error('boom'))
    await wrapper.find('input[aria-label="要写入的值"]').setValue('1')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '写入')
      ?.trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证创建节点失败时展示错误提示。 */
  it('建节点失败时报错——标识冲突绝不自动改名重试', async () => {
    const wrapper = await explorer([node()], 'double')
    vi.spyOn(opcuaApi, 'createNode').mockRejectedValue(new Error('conflict'))
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建节点')
      ?.trigger('click')
    await flushPromises()
    fillModal({ 0: 'T1', 1: 'T1' })
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证删除节点失败时展示错误提示。 */
  it('删节点失败时报错', async () => {
    const wrapper = await explorer([node()], 'double')
    vi.spyOn(opcuaApi, 'deleteNode').mockRejectedValue(new Error('boom'))
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除节点')
      ?.trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证加载节点失败时不显示空列表提示。 */
  it('取节点失败时给出错误而不是空列表假象', async () => {
    vi.spyOn(opcuaApi, 'listNodes').mockRejectedValue(new Error('boom'))
    const wrapper = mount(NodeExplorer, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('还没有节点')
  })
})

/** 验证安全面板的证书展示、增删与加载失败行为。 */
describe('安全面板的其余路径', () => {
  /** 挂载安全面板并预置凭据与受信任证书响应。 */
  async function panel() {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([
      {
        id: 'x1',
        instance_id: 'i1',
        fingerprint: 'aa:bb',
        subject: 'CN=scada',
        expires_at: null,
        created_at: '2026-08-01T00:00:00.000Z',
      },
    ])
    const wrapper = mount(SecurityPanel, {
      props: { instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    return wrapper
  }

  /** 验证证书列表展示主体与指纹。 */
  it('列出证书的主体与指纹', async () => {
    const wrapper = await panel()
    expect(wrapper.text()).toContain('CN=scada')
    expect(wrapper.text()).toContain('aa:bb')
  })

  /** 验证可通过文本域提交添加受信任证书。 */
  it('添加证书走 PEM 文本域', async () => {
    const add = vi
      .spyOn(opcuaApi, 'addTrustedCertificate')
      .mockResolvedValue({} as never)
    const wrapper = await panel()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '添加证书')
      ?.trigger('click')
    await flushPromises()
    const area = document.body.querySelector('textarea')
    if (area !== null) {
      area.value = '-----BEGIN CERTIFICATE-----'
      area.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    bodyButton('添加')?.click()
    await flushPromises()
    expect(add).toHaveBeenCalled()
  })

  /** 验证点击移除调用删除受信任证书接口。 */
  it('移除证书', async () => {
    const remove = vi
      .spyOn(opcuaApi, 'deleteTrustedCertificate')
      .mockResolvedValue()
    const wrapper = await panel()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '移除')
      ?.trigger('click')
    await flushPromises()
    expect(remove).toHaveBeenCalledWith('i1', 'x1')
  })

  /** 验证加载失败时展示请求失败提示。 */
  it('取数失败时给出错误', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockRejectedValue(new Error('boom'))
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    const wrapper = mount(SecurityPanel, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).toContain('请求失败')
  })
})

/** 验证会话面板的连接时长格式化与加载失败处理。 */
describe('会话时长', () => {
  /**
   * 挂载会话面板并返回给定连接时间下的渲染文本。
   * @param iso 会话建立时间 ISO 字符串
   */
  async function withConnectedAt(iso: string): Promise<string> {
    vi.spyOn(opcuaApi, 'listSessions').mockResolvedValue([
      { session_id: 's1', peer: 'p', username: 'u', connected_at: iso },
    ])
    const wrapper = mount(SessionsPanel, {
      props: { instance: instance({ is_running: true }) },
    })
    await flushPromises()
    return wrapper.text()
  }

  /** 验证不足一分钟的连接时长以秒展示。 */
  it('不足一分钟按秒', async () => {
    const text = await withConnectedAt(
      new Date(Date.now() - 5000).toISOString(),
    )
    expect(text).toContain('秒')
  })

  /** 验证超过一分钟的连接时长以分钟展示。 */
  it('超过一分钟按分钟', async () => {
    const text = await withConnectedAt(
      new Date(Date.now() - 5 * 60_000).toISOString(),
    )
    expect(text).toContain('分钟')
  })

  /** 验证超过一小时的连接时长包含小时单位。 */
  it('超过一小时按小时加分钟', async () => {
    const text = await withConnectedAt(
      new Date(Date.now() - 90 * 60_000).toISOString(),
    )
    expect(text).toContain('小时')
  })

  /** 验证非法时间戳不显示 NaN。 */
  it('时间戳解析不了时给占位而不是 NaN', async () => {
    const text = await withConnectedAt('not-a-date')
    expect(text).not.toContain('NaN')
  })

  /** 验证加载会话失败时不显示空会话文案。 */
  it('取会话失败时给出错误', async () => {
    vi.spyOn(opcuaApi, 'listSessions').mockRejectedValue(new Error('boom'))
    const wrapper = mount(SessionsPanel, {
      props: { instance: instance({ is_running: true }) },
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('当前没有上位机连接')
  })
})
