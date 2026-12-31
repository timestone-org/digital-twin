/** @fileoverview 采集主从单页的布局、状态口径、启停、连通性测试、删除守卫、权限与分页提交测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { DtResizableLayout, useConfirm } from '@dt/ui'
import type {
  CollectProtocol,
  CollectSource,
  CollectSourceRuntime,
} from '@dt/contracts'

import { BizError } from '@/api/client'
import * as collectApi from '@/api/collect'
import CollectOpcuaPage from '@/pages/Collect/Opcua/index.vue'
import CollectModbusPage from '@/pages/Collect/ModbusTcp/index.vue'
import CollectS7Page from '@/pages/Collect/S7/index.vue'
import CollectHttpPage from '@/pages/Collect/Http/index.vue'
import { COLLECT_PROTOCOL_PAGES } from '@/features/collect/protocols'
import { useAuthStore } from '@/stores/auth'

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))
const route = vi.hoisted(() => ({
  path: '/collect/opcua',
  query: {},
  matched: [{ path: '/collect/opcua' }],
}))
vi.mock('vue-router', () => ({
  useRouter: () => router,
  useRoute: () => route,
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: vi.fn(),
      warning: vi.fn(),
    }),
  }
})

vi.mock('@/pages/Collect/components/BrowsePanel.vue', () => ({
  default: {
    name: 'BrowsePanel',
    props: ['source'],
    template: '<div data-test="browse-panel-stub" />',
  },
}))
vi.mock('@/pages/Collect/components/NodeTable.vue', () => ({
  default: {
    name: 'NodeTable',
    props: ['source'],
    emits: ['points-changed'],
    template:
      '<div data-test="node-table-stub"><button type="button" data-test="emit-points-changed" @click="$emit(\'points-changed\')" /></div>',
  },
}))

/**
 * 构造测试用数据源运行态对象。
 * @param over 需要覆盖的运行态字段
 */
function runtime(
  over: Partial<CollectSourceRuntime> = {},
): CollectSourceRuntime {
  return {
    state: 'online',
    point_count: 3,
    error_category: null,
    error_detail: null,
    leader_instance: 'collector-1',
    updated_at: '2026-08-16T02:00:00.000Z',
    ...over,
  }
}

/**
 * 构造测试用采集数据源对象。
 * @param over 需要覆盖的数据源字段
 */
function source(over: Partial<CollectSource> = {}): CollectSource {
  return {
    id: 's1',
    name: '一号车间 PLC',
    code: 'plant1',
    description: null,
    protocol: 'opcua',
    endpoint: 'opc.tcp://10.0.0.2:4840',
    username: null,
    has_credential: false,
    options_json: {},
    read_mode: 'subscribe',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 3,
    live_point_limit: 1000,
    runtime: runtime(),
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 以指定权限集合设置当前登录用户。
 * @param permissions 授予用户的权限码列表
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  } as never
  auth.accessToken = 'token'
}

/**
 * 挂载对应协议的采集页面并预置数据源列表响应。
 * @param rows 初始数据源列表
 * @param protocol 目标采集协议
 */
async function render(
  rows: CollectSource[],
  protocol: CollectProtocol = rows[0]?.protocol ?? 'opcua',
): Promise<VueWrapper> {
  vi.spyOn(collectApi, 'listSources').mockResolvedValue({
    items: rows,
    page: 1,
    size: 100,
    total: rows.length,
  })
  route.path = COLLECT_PROTOCOL_PAGES[protocol].path
  route.matched = [{ path: route.path }]
  const pages = {
    opcua: CollectOpcuaPage,
    modbus_tcp: CollectModbusPage,
    s7: CollectS7Page,
    http: CollectHttpPage,
  }
  const wrapper = mount(pages[protocol], {
    attachTo: document.body,
    global: {
      stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
    },
  })
  await flushPromises()
  return wrapper
}

/**
 * 按按钮文案查找并触发点击。
 * @param wrapper 已挂载的组件包装器
 * @param label 目标按钮文本
 */
function clickByText(wrapper: VueWrapper, label: string): Promise<void> {
  const button = wrapper.findAll('button').find((one) => one.text() === label)
  return button === undefined
    ? Promise.reject(new Error(`没有按钮「${label}」`))
    : button.trigger('click').then(() => undefined)
}

/**
 * 查找挂载在文档主体弹窗中的指定文案按钮。
 * @param label 目标按钮文本
 */
function bodyButton(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find(
    (one) => one.textContent?.trim() === label,
  )
  if (found === undefined) throw new Error(`弹窗里没有按钮「${label}」`)
  return found
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers()
  toastError.mockReset()
  toastSuccess.mockReset()
  router.replace.mockReset()
  router.push.mockReset()
  document.body.innerHTML = ''
  signIn(['collect:view', 'collect:operate', 'collect:manage'])
})

afterEach(() => {
  useConfirm().resolve(false)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** 验证主从列表与详情区域的展示、切换和地址栏同步行为。 */
describe('主从布局', () => {
  /** 验证左栏展示名称端点且详情头展示编码。 */
  it('左栏列出名称与端点，右栏详情头带编码', async () => {
    const text = (await render([source()])).text()
    expect(text).toContain('一号车间 PLC')
    expect(text).toContain('plant1')
    expect(text).toContain('opc.tcp://10.0.0.2:4840')
  })

  /** 验证初始默认选中首条数据源并显示其详情。 */
  it('默认选中第一个源，右栏直接是它的详情', async () => {
    const wrapper = await render([
      source(),
      source({ id: 's2', name: '二号车间 PLC', code: 'plant2' }),
    ])
    expect(wrapper.find('[data-test="active-source-name"]').text()).toBe(
      '一号车间 PLC',
    )
  })

  /** 验证点击左栏条目可切换右栏详情。 */
  it('点左栏条目切换右栏详情', async () => {
    const wrapper = await render([
      source(),
      source({ id: 's2', name: '二号车间 PLC', code: 'plant2' }),
    ])
    const item = wrapper
      .findAll('button')
      .find((one) => one.text().includes('二号车间 PLC'))
    await item?.trigger('click')
    expect(wrapper.find('[data-test="active-source-name"]').text()).toBe(
      '二号车间 PLC',
    )
  })

  /** 验证选中数据源会同步写入路由查询参数。 */
  it('选中哪个源写进地址栏：刷新回得来，链接发得出去', async () => {
    const wrapper = await render([
      source(),
      source({ id: 's2', name: '二号车间 PLC', code: 'plant2' }),
    ])
    router.replace.mockClear()

    const item = wrapper
      .findAll('button')
      .find((one) => one.text().includes('二号车间 PLC'))
    await item?.trigger('click')

    expect(router.replace).toHaveBeenCalledWith({ query: { source: 's2' } })
  })

  /** 验证空数据源列表显示引导文案。 */
  it('空列表给引导语而不是空白', async () => {
    expect((await render([])).text()).toContain('暂无 OPC UA 数据源')
  })

  /** 验证详情头展示数据源描述与账户信息。 */
  it('描述与账户展示在详情头里', async () => {
    const text = (
      await render([
        source({ description: '车间主 PLC', username: 'operator' }),
      ])
    ).text()
    expect(text).toContain('车间主 PLC')
    expect(text).toContain('operator')
  })
})

/** 验证配置启用态与实际运行态的区分展示口径。 */
describe('状态口径', () => {
  /** 验证停用数据源仍带历史上报在线状态时明确标注为历史状态。 */
  it('停用后的在线上报明确标为历史状态', async () => {
    const text = (await render([source({ is_enabled: false })])).text()
    expect(text).toContain('已停用')
    expect(text).toContain('上次采集中')
    expect(text).not.toContain('已停用采集中')
    expect(text).toContain('上次上报点位')
  })

  /** 验证采集中与已断开状态分别展示。 */
  it('采集中与已断开分别成一档', async () => {
    expect((await render([source()])).text()).toContain('采集中')
    const offline = await render([
      source({ runtime: runtime({ state: 'offline' }) }),
    ])
    expect(offline.text()).toContain('已断开')
  })

  /** 验证未接管状态与已断开状态严格区分。 */
  it('⚠ 未接管与已断开不是一档——前者去查采集器，后者去查现场', async () => {
    const text = (
      await render([source({ runtime: runtime({ state: 'unknown' }) })])
    ).text()
    expect(text).toContain('未接管')
    expect(text).not.toContain('已断开')
  })

  /** 验证已停用数据源单独标示停用状态。 */
  it('⚠ 停用与断开各标各的：停用是我们自己关的', async () => {
    const text = (
      await render([
        source({ is_enabled: false, runtime: runtime({ state: 'unknown' }) }),
      ])
    ).text()
    expect(text).toContain('已停用')
  })

  /** 验证配置点位数与已订阅点位数不一致时提示差额。 */
  it('⚠ 配了 10 个只订上 8 个时，差额要写在界面上', async () => {
    const text = (
      await render([
        source({ point_count: 10, runtime: runtime({ point_count: 8 }) }),
      ])
    ).text()
    expect(text).toContain('2 个没订上')
  })

  /** 验证有点位但未在采集时顶部展示汇总提醒。 */
  it('配了点位却没在采时，页顶给一条汇总提醒', async () => {
    const text = (
      await render([source({ runtime: runtime({ state: 'offline' }) })])
    ).text()
    expect(text).toContain('不在采集')
  })

  /** 验证全部正常采集时不展示异常汇总提醒。 */
  it('都在采时不出那条提醒', async () => {
    expect((await render([source()])).text()).not.toContain('不在采集')
  })
})

/** 验证连接与断开操作对数据源启用开关的切换。 */
describe('连接与断开（= 启停采集）', () => {
  /** 验证停用数据源显示连接按钮并启用该数据源。 */
  it('已停用的源给「连接」，点下去把 is_enabled 拨成 true', async () => {
    const update = vi
      .spyOn(collectApi, 'updateSource')
      .mockResolvedValue(source({ is_enabled: true }))
    const wrapper = await render([source({ is_enabled: false })])
    await clickByText(wrapper, '连接')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('s1', { is_enabled: true })
  })

  /** 验证启用数据源点击断开须经确认，取消不请求，确认后停用。 */
  it('启用中的源给「断开」，经确认后才把 is_enabled 拨成 false', async () => {
    const update = vi
      .spyOn(collectApi, 'updateSource')
      .mockResolvedValue(source({ is_enabled: false }))
    const wrapper = await render([source()])
    await clickByText(wrapper, '断开')
    expect(useConfirm().pending.value?.danger).toBe(true)
    expect(useConfirm().pending.value?.title).toBe('断开数据源')
    useConfirm().resolve(false)
    await flushPromises()
    expect(update).not.toHaveBeenCalled()

    await clickByText(wrapper, '断开')
    useConfirm().resolve(true)
    await flushPromises()
    expect(update).toHaveBeenCalledWith('s1', { is_enabled: false })
  })
})

/** 验证数据源连通性测试的成功与失败提示口径。 */
describe('连通性测试', () => {
  /** 验证端点可达时提示测试成功。 */
  it('连得上时报成功', async () => {
    vi.spyOn(collectApi, 'testSource').mockResolvedValue({
      source_id: 's1',
      is_reachable: true,
      detail: null,
    })
    const wrapper = await render([source()])
    await clickByText(wrapper, '连通性测试')
    await flushPromises()
    expect(toastSuccess).toHaveBeenCalled()
  })

  /** 验证响应成功但结论不可达时按失败提示原因。 */
  it('⚠ 连不上也是 200——必须按结论报错，不能当成测试成功', async () => {
    vi.spyOn(collectApi, 'testSource').mockResolvedValue({
      source_id: 's1',
      is_reachable: false,
      detail: '端点无响应',
    })
    const wrapper = await render([source()])
    await clickByText(wrapper, '连通性测试')
    await flushPromises()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('端点无响应')
  })
})

/** 验证数据源删除的一级确认、强制删除升级与取消行为。 */
describe('删除（引用守卫 + 强删）', () => {
  /**
   * 渲染数据源列表并点击删除按钮打开确认弹窗。
   * @param rows 待渲染的数据源列表
   */
  async function openDelete(rows: CollectSource[]): Promise<VueWrapper> {
    const wrapper = await render(rows)
    const trash = wrapper
      .findAll('button')
      .find((one) => one.attributes('aria-label') === '删除')
    if (trash === undefined) throw new Error('没有删除按钮')
    await trash.trigger('click')
    await flushPromises()
    return wrapper
  }

  /** 验证一级确认说明联动删除点位并默认非强制删除。 */
  it('一级确认说清「点位一起删」，确认后带 force=false', async () => {
    const remove = vi.spyOn(collectApi, 'deleteSource').mockResolvedValue()
    await openDelete([source()])
    expect(document.body.textContent).toContain('已导入点位')
    bodyButton('删除').click()
    await flushPromises()
    expect(remove).toHaveBeenCalledWith('s1', false)
  })

  /** 验证遇到冲突响应时升级为强制删除并提示影响范围。 */
  it('⚠ 409 时升级为强制删除，文案要说清点位数与绑定失效', async () => {
    const remove = vi
      .spyOn(collectApi, 'deleteSource')
      .mockRejectedValueOnce(
        new BizError(41104, '这个数据源下还有点位，请先删除点位', 409, 't1'),
      )
      .mockResolvedValueOnce()
    await openDelete([source({ point_count: 12 })])
    bodyButton('删除').click()
    await flushPromises()

    expect(document.body.textContent).toContain('12 个点位')
    expect(document.body.textContent).toContain('失效')
    bodyButton('强制删除').click()
    await flushPromises()
    expect(remove).toHaveBeenLastCalledWith('s1', true)
  })

  /** 验证取消确认后不发起删除请求。 */
  it('取消时什么都不删', async () => {
    const remove = vi.spyOn(collectApi, 'deleteSource').mockResolvedValue()
    await openDelete([source()])
    bodyButton('取消').click()
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证删除提交进行中阻止遮罩、按键与头部按钮关闭确认弹窗。 */
  it('删除请求进行中禁止通过遮罩、Esc 或头部关闭按钮关闭弹窗', async () => {
    let finish: (() => void) | undefined
    vi.spyOn(collectApi, 'deleteSource').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    await openDelete([source()])
    bodyButton('删除').click()
    await flushPromises()

    const closeBtn =
      document.body.querySelector<HTMLButtonElement>('[aria-label="关闭"]')
    expect(closeBtn?.disabled).toBe(true)
    document.body.querySelector<HTMLElement>('.dt-modal__backdrop')?.click()
    document.body
      .querySelector('.dt-modal')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    finish?.()
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })
})

/** 验证不同权限组合下页面操作入口的可见性。 */
describe('权限', () => {
  /** 验证只读用户隐藏写入与已移除的参数入口。 */
  it('只读账号看不到写入口，采集页也不再提供独立运行参数入口', async () => {
    signIn(['collect:view'])
    const wrapper = await render([source()])
    const labels = wrapper.findAll('button').map((one) => one.text())
    expect(labels).not.toContain('新增数据源')
    expect(labels).not.toContain('断开')
    expect(labels).not.toContain('采集参数')
    expect(labels).not.toContain('归档参数')
  })

  /** 验证设备交互动作受独立操作权限控制。 */
  it('⚠ 触碰设备的动作单包 operate 码，不跟着 manage 一起放行', async () => {
    signIn(['collect:view', 'collect:manage'])
    const wrapper = await render([source()])
    const labels = wrapper.findAll('button').map((one) => one.text())
    expect(labels).toContain('断开')
    expect(labels).not.toContain('连通性测试')
    expect(labels).not.toContain('浏览并导入点位')
  })
})

/** 验证可调整布局分区配置与面板实例保活行为。 */
describe('可调整区块布局', () => {
  /** 验证主从布局使用独立持久化键并在窄屏切换堆叠。 */
  it('数据源与详情使用独立存档，窄屏由布局转为上下排列', async () => {
    const wrapper = await render([source()])
    const layout = wrapper.findAllComponents(DtResizableLayout)[0]
    expect(layout?.props('storageKey')).toBe('dt.collect.opcua.layout')
    expect(layout?.props('stackAt')).toBe(1000)
    expect(layout?.props('panes')).toMatchObject([
      { id: 'sources' },
      { id: 'detail' },
    ])
    expect(wrapper.get('main aside').text()).toContain('一号车间 PLC')
    expect(wrapper.find('[data-test="node-table-stub"]').exists()).toBe(true)
  })

  /** 验证切换地址浏览面板显隐时保留点位表组件实例。 */
  it('展开与收起地址浏览保留点位表实例', async () => {
    const wrapper = await render([source()])
    const nodes = wrapper.get('[data-test="node-table-stub"]').element
    const layout = wrapper.findAllComponents(DtResizableLayout)[1]
    expect(layout?.props('panes')).toMatchObject([{ id: 'nodes' }])
    expect(layout?.attributes('style')).toContain('min-height: 20rem')

    await clickByText(wrapper, '浏览并导入点位')
    await flushPromises()
    expect(layout?.props('panes')).toMatchObject([
      { id: 'browse' },
      { id: 'nodes' },
    ])
    expect(wrapper.find('[data-test="browse-panel-stub"]').exists()).toBe(true)
    expect(wrapper.get('[data-test="node-table-stub"]').element).toBe(nodes)

    await clickByText(wrapper, '收起地址浏览')
    await flushPromises()
    expect(layout?.props('panes')).toMatchObject([{ id: 'nodes' }])
    expect(wrapper.find('[data-test="browse-panel-stub"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="node-table-stub"]').element).toBe(nodes)
  })
})

/** 验证运行态定时刷新的生命周期清理。 */
describe('运行态刷新', () => {
  /** 验证组件卸载后停止继续轮询数据源列表。 */
  it('⚠ 卸载后不再打接口——不清定时器就是在更新一个已经不在的页面', async () => {
    const wrapper = await render([source()])
    const list = vi.mocked(collectApi.listSources)
    const before = list.mock.calls.length
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(list.mock.calls.length).toBe(before)
  })
})

/** 验证数据源列表的分页翻页与服务端查询行为。 */
describe('数据源分页与查找', () => {
  /** 验证总量超出一页时可切换到下一页加载数据。 */
  it('超过一页时可以访问下一页', async () => {
    const wrapper = await render([source()])
    vi.mocked(collectApi.listSources).mockResolvedValue({
      items: [source()],
      total: 101,
      page: 1,
      size: 100,
    })
    await wrapper.find('button[aria-label="刷新数据源列表"]').trigger('click')
    await flushPromises()
    await clickByText(wrapper, '下一页')
    await flushPromises()
    expect(collectApi.listSources).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
    )
  })
  /** 验证触发搜索时携带关键词并重置回第一页。 */
  it('查询在服务端执行并回到第一页', async () => {
    const wrapper = await render([source()])
    await wrapper
      .find('input[placeholder="搜索数据源名称或编码"]')
      .setValue('二号')
    await wrapper
      .find('input[placeholder="搜索数据源名称或编码"]')
      .trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(collectApi.listSources).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: '二号', page: 1 }),
    )
  })

  /** 验证点位表发生增删或导入时联动刷新左侧数据源列表。 */
  it('点位表通知点位变更后重新拉取左侧数据源列表', async () => {
    const wrapper = await render([source()])
    const list = vi.mocked(collectApi.listSources)
    const before = list.mock.calls.length
    await wrapper.find('[data-test="emit-points-changed"]').trigger('click')
    await flushPromises()
    expect(list.mock.calls.length).toBe(before + 1)
  })

  /** 验证数据源列表落到空末页且总数大于零时自动回退至有效末页。 */
  it('末页返回空列表且总数大于零时自动回退至有效末页', async () => {
    const wrapper = await render([source()])
    const list = vi.mocked(collectApi.listSources)
    vi.spyOn(collectApi, 'getSource').mockRejectedValue(
      new BizError(40401, '不存在', 404, 't'),
    )
    list.mockResolvedValueOnce({
      items: [source()],
      total: 101,
      page: 1,
      size: 100,
    })
    await wrapper.find('button[aria-label="刷新数据源列表"]').trigger('click')
    await flushPromises()

    list.mockResolvedValueOnce({
      items: [source({ id: 's101', name: '末页源', code: 'last1' })],
      total: 101,
      page: 2,
      size: 100,
    })
    await clickByText(wrapper, '下一页')
    await flushPromises()

    list
      .mockResolvedValueOnce({
        items: [],
        total: 100,
        page: 2,
        size: 100,
      })
      .mockResolvedValueOnce({
        items: [source()],
        total: 100,
        page: 1,
        size: 100,
      })
    await wrapper.find('button[aria-label="刷新数据源列表"]').trigger('click')
    await flushPromises()

    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }))
    expect(wrapper.find('[data-test="active-source-name"]').text()).toBe(
      '一号车间 PLC',
    )
  })
})

/** 验证 HTTP 数据源表单在慢请求与失败情况下的提交流程。 */
describe('HTTP 数据源提交', () => {
  /** 验证编辑请求在途时连续点击只提交一次并在完成后关窗。 */
  it('慢编辑的连续保存也只写一次，完成后关闭原资源表单', async () => {
    let complete: ((updated: CollectSource) => void) | undefined
    const target = source({
      protocol: 'http',
      read_mode: 'poll',
      endpoint: 'https://api.example.com/metrics',
    })
    const update = vi.spyOn(collectApi, 'updateSource').mockImplementation(
      () =>
        new Promise<CollectSource>((resolve) => {
          complete = resolve
        }),
    )
    const wrapper = await render([target])
    await wrapper.get('button[aria-label="编辑"]').trigger('click')
    await flushPromises()
    const submit = bodyButton('保存')
    submit.click()
    submit.click()
    await flushPromises()
    expect(update).toHaveBeenCalledTimes(1)
    expect(submit.disabled).toBe(true)
    complete?.(target)
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })
  /**
   * 打开 HTTP 数据源新建表单并填写必填字段。
   * @param wrapper 已挂载的组件包装器
   */
  async function openHttpCreate(
    wrapper: VueWrapper,
  ): Promise<HTMLButtonElement> {
    await clickByText(wrapper, '新增数据源')
    await flushPromises()
    for (const [placeholder, value] of [
      ['如：能源平台接口', 'HTTP 测试接口'],
      ['如：plant1_plc', 'http_test'],
      ['https://api.example.com/metrics', 'https://api.example.com/metrics'],
    ]) {
      const input = document.body.querySelector<HTMLInputElement>(
        `input[placeholder="${placeholder ?? ''}"]`,
      )
      if (input === null) throw new Error('缺少源配置输入框')
      input.value = value ?? ''
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    return bodyButton('创建')
  }

  /** 验证创建请求在途时连续点击只提交一次并锁定提交按钮。 */
  it('慢创建的连续点击只发一次写请求并锁定按钮，完成后关闭表单', async () => {
    const created = source({
      id: 'http-created',
      protocol: 'http',
      read_mode: 'poll',
    })
    vi.spyOn(collectApi, 'getSource').mockImplementation((id) => {
      expect(id).toBe(created.id)
      return Promise.resolve(created)
    })
    let complete: ((created: CollectSource) => void) | undefined
    const create = vi.spyOn(collectApi, 'createSource').mockImplementation(
      () =>
        new Promise<CollectSource>((resolve) => {
          complete = resolve
        }),
    )
    const wrapper = await render([], 'http')
    const submit = await openHttpCreate(wrapper)
    submit.click()
    submit.click()
    await flushPromises()
    expect(create).toHaveBeenCalledTimes(1)
    expect(submit.disabled).toBe(true)
    complete?.(created)
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  /** 验证创建失败后保留已填字段、解锁按钮并支持重试。 */
  it('创建失败保留字段、解锁按钮并允许用户再次提交', async () => {
    const created = source({
      id: 'http-created',
      protocol: 'http',
      read_mode: 'poll',
    })
    vi.spyOn(collectApi, 'getSource').mockImplementation((id) => {
      expect(id).toBe(created.id)
      return Promise.resolve(created)
    })
    const create = vi
      .spyOn(collectApi, 'createSource')
      .mockRejectedValueOnce(new Error('请求失败'))
      .mockResolvedValueOnce(created)
    const wrapper = await render([], 'http')
    const submit = await openHttpCreate(wrapper)
    submit.click()
    await flushPromises()
    expect(submit.disabled).toBe(false)
    expect(
      document.body.querySelector<HTMLInputElement>(
        'input[placeholder="如：能源平台接口"]',
      )?.value,
    ).toBe('HTTP 测试接口')
    submit.click()
    await flushPromises()
    expect(create).toHaveBeenCalledTimes(2)
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })
})
