/** @fileoverview 创建实例弹窗的端口池展示、端口选择、冲突报错与字段校验测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { OpcuaInstance, OpcuaPortPool } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as opcuaApi from '@/api/opcua'
import InstanceFormDialog from '@/pages/Tools/OpcuaServers/components/InstanceFormDialog.vue'
import OpcuaServersPage from '@/pages/Tools/OpcuaServers/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/tools/opcua-servers', params: {}, query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

const errorToast = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: () => Promise.resolve(true) }),
    useToast: () => ({ success: vi.fn(), error: errorToast, info: vi.fn() }),
  }
})

/**
 * 构造测试用端口池状态对象。
 * @param over 需要覆盖的端口池字段
 */
function pool(over: Partial<OpcuaPortPool> = {}): OpcuaPortPool {
  return {
    total: 10,
    used: 2,
    available: 8,
    instance_count: 2,
    max_instances: 10,
    free_ports: [4842, 4843, 4844],
    ...over,
  }
}

/**
 * 构造测试用 OPC UA 实例对象。
 * @param over 需要覆盖的实例字段
 */
function instance(over: Partial<OpcuaInstance> = {}): OpcuaInstance {
  return {
    id: 'i1',
    name: 'plant',
    description: null,
    endpoint_path: '/dt',
    endpoint_url: 'opc.tcp://h:4840/dt',
    port: 4840,
    namespace_uri: 'urn:dt',
    security_policies: ['NoSecurity'],
    is_anonymous_allowed: false,
    is_autostart: false,
    desired_state: 'stopped',
    is_running: false,
    has_pending_restart: false,
    pending_fields: [],
    certificate: { fingerprint: null, subject: null, expires_at: null },
    node_count: 0,
    session_count: 0,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 挂载实例表单弹窗并预置端口池接口响应。
 * @param poolResult 端口池响应数据或错误对象
 * @param target 编辑的目标实例，新建时为 null
 */
async function dialog(
  poolResult: OpcuaPortPool | Error = pool(),
  target: OpcuaInstance | null = null,
) {
  const spy = vi.spyOn(opcuaApi, 'getPortPool')
  if (poolResult instanceof Error) spy.mockRejectedValue(poolResult)
  else spy.mockResolvedValue(poolResult)
  const wrapper = mount(InstanceFormDialog, {
    props: { modelValue: true, instance: target },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

/**
 * 按按钮文本在文档主体中查找按钮元素。
 * @param text 按钮显示文本
 */
function bodyButton(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === text,
  )
}

/** 获取当前文档主体的全部纯文本内容。 */
function bodyText(): string {
  return document.body.textContent ?? ''
}

/**
 * 按标签选中单选选项。
 * @param label 目标选项包含的文本
 */
async function pickMode(label: string): Promise<void> {
  const radio = [...document.body.querySelectorAll('[role="radio"]')].find(
    (item) => item.textContent?.includes(label),
  )
  ;(radio as HTMLElement | undefined)?.click()
  await flushPromises()
}

/** 展开端口下拉列表并返回当前全部候选项文本。 */
async function portOptions(): Promise<(string | undefined)[]> {
  const trigger = [...document.body.querySelectorAll('[role="combobox"]')].at(
    -1,
  )
  ;(trigger as HTMLElement | undefined)?.click()
  await flushPromises()
  return [...document.body.querySelectorAll('[role="option"]')].map((option) =>
    option.textContent?.trim(),
  )
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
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
  document.body.innerHTML = ''
})

/** 验证端口池容量、异常与耗尽状态展示。 */
describe('端口池的用量摆在明处', () => {
  /** 验证展示端口池总量、已用量、可用量与实例上限。 */
  it('说清池子多大、用了几个、还能选几个、实例上限多少', async () => {
    await dialog()
    const text = bodyText()
    expect(text).toContain('池内 10 个端口')
    expect(text).toContain('已用 2')
    expect(text).toContain('可选 8')
    expect(text).toContain('实例上限 10')
  })

  /** 验证端口池加载失败时显示明确错误提示。 */
  it('端口池取不到时如实说，而不是装作可以随便填', async () => {
    await dialog(new BizError(50000, '端口池服务不可用', 500, 't'))
    expect(bodyText()).toContain('端口池加载失败')
    expect(bodyText()).toContain('端口池服务不可用')
  })

  /** 验证端口池耗尽时隐藏指定端口选项并提示扩池说明。 */
  it('⚠ 池子用尽时不给「指定端口」这个选项，并说明扩池是部署期的事', async () => {
    await dialog(pool({ free_ports: [], available: 0, used: 10 }))
    expect(bodyText()).toContain('端口池已用尽')
    expect(bodyText()).toContain('容器端口映射')
    expect(bodyText()).not.toContain('指定端口')
  })
})

/** 验证端口分配方式切换与候选项约束。 */
describe('挑一个端口', () => {
  /** 验证默认选中自动分配且不展示端口下拉框。 */
  it('默认自动分配——多数人并不在意具体是哪个', async () => {
    const wrapper = await dialog()
    expect(bodyText()).toContain('自动分配')
    expect(document.body.querySelector('[role="combobox"]')).toBeNull()
    wrapper.unmount()
  })

  /** 验证切换指定端口后仅展示空闲端口候选清单。 */
  it('切到指定端口后只给池里的空闲端口，一个都不多', async () => {
    await dialog()
    await pickMode('指定端口')
    expect(await portOptions()).toEqual(['4842', '4843', '4844'])
  })

  /** 验证指定端口通过下拉选择而非自由输入。 */
  it('⚠ 选项是候选清单不是自由输入——池外的端口根本敲不进来', async () => {
    await dialog()
    await pickMode('指定端口')
    expect(document.body.querySelector('input[aria-label="端口"]')).toBeNull()
    expect(document.body.querySelector('[role="combobox"]')).not.toBeNull()
  })
})

/** 验证创建与编辑表单提交的端口参数。 */
describe('创建时下发的入参', () => {
  /**
   * 填写必填表单项并触发创建提交事件。
   * @param wrapper 已挂载的表单弹窗组件包装器
   */
  async function fill(wrapper: Awaited<ReturnType<typeof dialog>>) {
    const inputs = [...document.body.querySelectorAll('input')].filter(
      (item) => item.type !== 'radio' && item.type !== 'checkbox',
    )
    for (const [index, value] of [
      [0, 'plant'],
      [3, 'urn:dt:plant'],
    ] as const) {
      const field = inputs[index]
      if (field === undefined) continue
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    return wrapper.emitted('create')?.[0]?.[0]
  }

  /** 验证自动分配模式下提交载荷不包含 port 字段。 */
  it('自动分配时不带 port 字段', async () => {
    const wrapper = await dialog()
    const input = await fill(wrapper)
    expect(input).toBeDefined()
    expect(Object.keys(input ?? {})).not.toContain('port')
  })

  /** 验证指定端口模式下提交数字类型的 port 字段。 */
  it('指定端口时带上选中的那个，且是数字不是字符串', async () => {
    const wrapper = await dialog()
    await pickMode('指定端口')
    const input = await fill(wrapper)
    expect(input).toMatchObject({ port: 4842 })
  })

  /** 验证编辑既有实例时不请求端口池也不显示端口选择项。 */
  it('编辑既有实例时压根不问端口——改端口等于换一个对方连不上的地址', async () => {
    const spy = vi.spyOn(opcuaApi, 'getPortPool').mockResolvedValue(pool())
    mount(InstanceFormDialog, {
      props: { modelValue: true, instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    expect(spy).not.toHaveBeenCalled()
    expect(bodyText()).not.toContain('自动分配')
  })
})

/** 验证端口冲突拒绝响应的处理行为。 */
describe('⚠ 42113 被拒绝时', () => {
  /** 验证端口被拒绝时直接展示错误且不自动换端口重试。 */
  it('原样展示后端的话，绝不换个端口重试', async () => {
    vi.spyOn(opcuaApi, 'listInstances').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    vi.spyOn(opcuaApi, 'getPortPool').mockResolvedValue(pool())
    const create = vi
      .spyOn(opcuaApi, 'createInstance')
      .mockRejectedValue(
        new BizError(42113, '端口 4842 已被占用', 409, 'trace-9'),
      )
    const wrapper = mount(OpcuaServersPage, {
      attachTo: document.body,
    })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '新建实例')
      ?.trigger('click')
    await flushPromises()
    await pickMode('指定端口')
    const modal = document.body.querySelector('.dt-modal')
    const inputs = [...(modal?.querySelectorAll('input') ?? [])].filter(
      (item) => item.type !== 'radio' && item.type !== 'checkbox',
    )
    for (const [index, value] of [
      [0, 'plant'],
      [3, 'urn:dt:plant'],
    ] as const) {
      const field = inputs[index]
      if (field === undefined) continue
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    expect(errorToast).toHaveBeenCalledWith('端口 4842 已被占用')
    expect(create).toHaveBeenCalledTimes(1)
  })
})

/** 验证端口池加载中的提示与提交禁用状态。 */
describe('端口池还在读', () => {
  /** 验证端口池未返回时不误报耗尽且确认耗尽后禁用创建按钮。 */
  it('⚠ 池子没拿回来时不闪「端口池已用尽」；真用尽才说，并且不让建', async () => {
    /** 占位端口池响应完成回调。 */
    let resolve: (value: OpcuaPortPool) => void = () => undefined
    vi.spyOn(opcuaApi, 'getPortPool').mockReturnValue(
      new Promise<OpcuaPortPool>((done) => {
        resolve = done
      }),
    )
    mount(InstanceFormDialog, {
      props: { modelValue: true, instance: null },
      attachTo: document.body,
    })
    await flushPromises()
    expect(bodyText()).not.toContain('端口池已用尽')
    resolve(pool({ free_ports: [], available: 0, used: 10 }))
    await flushPromises()
    expect(bodyText()).toContain('端口池已用尽')
    expect(bodyButton('创建')?.disabled).toBe(true)
  })
})

/** 验证表单输入时的就地校验与命名空间自动联动。 */
describe('字段就地校验', () => {
  /** 查询当前文档主体中的所有文本输入框。 */
  function textInputs(): HTMLInputElement[] {
    return [...document.body.querySelectorAll('input')].filter(
      (item) => item.type !== 'radio' && item.type !== 'checkbox',
    )
  }
  /**
   * 向指定序号的文本输入框写入内容并触发输入事件。
   * @param index 输入框索引
   * @param value 要填入的文本值
   */
  function type(index: number, value: string): void {
    const field = textInputs()[index]
    if (field === undefined) throw new Error(`没有第 ${index} 个输入框`)
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }

  /** 验证命名空间随名称自动填充并在手动修改后停止联动。 */
  it('命名空间按名称预填，用户自己改过就不再跟着名称走', async () => {
    await dialog()
    type(0, 'plant2')
    await flushPromises()
    expect(textInputs()[3]?.value).toBe('urn:digitaltwin:plant2')
    type(3, 'urn:custom')
    type(0, 'plant3')
    await flushPromises()
    expect(textInputs()[3]?.value).toBe('urn:custom')
  })

  /** 验证实例名称不合规时显示错误并阻止提交。 */
  it('名称不合规时就地说明，不发一个注定 400 的请求', async () => {
    const wrapper = await dialog()
    type(0, '中文名')
    await flushPromises()
    expect(bodyText()).toContain('名称须以字母开头')
    bodyButton('创建')?.click()
    await flushPromises()
    expect(wrapper.emitted('create')).toBeUndefined()
  })

  /** 验证编辑实例支持修改名称清空描述并保留原命名空间。 */
  it('编辑实例时可更新名称并清空描述，命名空间保留原值', async () => {
    const wrapper = await dialog(pool(), instance({ description: '原描述' }))
    expect(textInputs()[0]?.value).toBe('plant')
    type(0, ' plant-new ')
    type(1, '')
    await flushPromises()
    bodyButton('保存')?.click()
    await flushPromises()
    expect(wrapper.emitted('update')?.[0]?.[0]).toMatchObject({
      name: 'plant-new',
      description: '',
      namespace_uri: 'urn:dt',
    })
  })

  /** 验证编辑实例时拦截不合规的名称输入。 */
  it('编辑实例时拦住不合规的名称', async () => {
    const wrapper = await dialog(pool(), instance())
    type(0, '4plant')
    await flushPromises()
    bodyButton('保存')?.click()
    await flushPromises()
    expect(bodyText()).toContain('名称须以字母开头')
    expect(wrapper.emitted('update')).toBeUndefined()
  })

  /** 验证提交创建时标记全部空缺或非法的必填项。 */
  it('点创建时把空着的必填项逐个标出来，端点路径也算', async () => {
    const wrapper = await dialog()
    type(2, '')
    await flushPromises()
    bodyButton('创建')?.click()
    await flushPromises()
    expect(wrapper.emitted('create')).toBeUndefined()
    expect(bodyText()).toContain('请填写名称')
    expect(bodyText()).toContain('端点路径须以 / 开头')
  })
})
