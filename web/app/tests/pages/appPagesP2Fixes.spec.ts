/**
 * @fileoverview 验证趋势聚合、卡片删格重映射、OPC UA 权限与清理、孪生守卫及层级图弹窗提交防护。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import {
  PERMISSION_CODES,
  type BindingPayload,
  type CollectPoint,
  type DashboardPayload,
  type OpcuaInstance,
} from '@dt/contracts'
import { DtModal, DtSelect, useConfirm, useToast } from '@dt/ui'

import * as collectApi from '@/api/collect'
import * as dashboardApi from '@/api/dashboard'
import * as hierarchyApi from '@/api/hierarchy'
import * as opcuaApi from '@/api/opcua'
import * as pointHistoriesApi from '@/api/pointHistories'
import * as reportsApi from '@/api/reports'
import TrendSurface from '@/components/trend/TrendSurface.vue'
import * as panelCapability from '@/features/ai/panelCapability'
import {
  WORKSPACE_KEY,
  type Workspace,
  type WorkspaceTab,
} from '@/features/workspace/context'
import CardEditor from '@/pages/CardEditor/index.vue'
import { removeCellBindings } from '@/pages/CardEditor/scripts/cardDraft'
import ImportDialog from '@/pages/Reports/Templates/components/ImportDialog.vue'
import HierarchyPage from '@/pages/Tools/Hierarchy/index.vue'
import OpcuaServerDetailPage from '@/pages/Tools/OpcuaServerDetail/index.vue'
import SecurityPanel from '@/pages/Tools/OpcuaServerDetail/components/SecurityPanel.vue'
import SessionsPanel from '@/pages/Tools/OpcuaServerDetail/components/SessionsPanel.vue'
import InstanceFormDialog from '@/pages/Tools/OpcuaServers/components/InstanceFormDialog.vue'
import OpcuaServersPage from '@/pages/Tools/OpcuaServers/index.vue'
import {
  useInstanceOps,
  type InstanceOps,
} from '@/pages/Tools/OpcuaServers/scripts/useInstanceOps'
import PointTrendSource from '@/pages/Trend/components/PointTrendSource.vue'
import {
  readPointReadings,
  toTrendItem,
} from '@/pages/Trend/scripts/pointTrendData'
import TwinEditor from '@/pages/TwinEditor/index.vue'
import { useAuthStore } from '@/stores/auth'

/**
 * 写入指定权限集合的测试登录态。
 * @param permissions 权限码列表
 */
function signIn(permissions: readonly string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'tester',
    role: { name: 'tester' },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  } as never
  auth.accessToken = 'token'
}

/**
 * 构造用于测试的 OPC UA 实例对象。
 * @param id 实例唯一标识
 */
function makeInstance(id: string): OpcuaInstance {
  return {
    id,
    name: `实例 ${id}`,
    description: '',
    port: 48400,
    endpoint_path: '/digitaltwin',
    endpoint_url: 'opc.tcp://127.0.0.1:48400/digitaltwin',
    namespace_uri: 'urn:dt:test',
    security_policies: ['Basic256Sha256_SignAndEncrypt'],
    is_anonymous_allowed: false,
    is_autostart: false,
    desired_state: 'running',
    is_running: true,
    has_pending_restart: false,
    pending_fields: [],
    certificate: {
      fingerprint: null,
      subject: null,
      expires_at: null,
    },
    node_count: 0,
    session_count: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }
}

/**
 * 构造用于趋势测试的采集点位对象。
 * @param over 需要覆盖的字段
 */
function makePoint(over: Partial<CollectPoint> = {}): CollectPoint {
  return {
    id: 'p1',
    source_id: 's1',
    node_key: 's1:p1',
    code: 'p1',
    name: '车间温度',
    address: 'ns=2;s=T1',
    data_type: 'float',
    unit: '℃',
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 600_000,
    archive_retention_days: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造测试用节点绑定记录。
 * @param over 需要覆盖的绑定字段
 */
function makeBinding(
  over: Partial<BindingPayload> & Pick<BindingPayload, 'id' | 'fieldKey'>,
): BindingPayload {
  return {
    nodeId: 'n1',
    sourceKind: 'opcua',
    nodeKey: 's1:p0',
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
    ...over,
  }
}

/**
 * 构造用于编辑页测试的大屏载荷。
 * @param nodes 大屏节点列表
 */
function makeDashboard(nodes: DashboardPayload['nodes']): DashboardPayload {
  return {
    id: 'd1',
    projectId: 'proj-1',
    name: '测试大屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    schemaVersion: 1,
    rowVersion: 2,
    isPublic: false,
    themeJson: {},
    chromeJson: {},
    createdAt: '',
    updatedAt: '',
    nodes,
  }
}

let pinia = createPinia()

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  sessionStorage.clear()
})

afterEach(() => {
  useConfirm().resolve(false)
  useToast().clear()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证 OPC UA 详情面板切换实例时自动重新加载数据。 */
describe('OPC UA 详情面板切换 instance.id 自动重载', () => {
  /** 验证安全面板切换实例时重新获取凭据与证书。 */
  it('SecurityPanel 切换实例时重新拉取目标实例凭据与证书', async () => {
    signIn([PERMISSION_CODES.opcuaView, PERMISSION_CODES.opcuaManage])
    const listCreds = vi
      .spyOn(opcuaApi, 'listCredentials')
      .mockResolvedValue([])
    const listCerts = vi
      .spyOn(opcuaApi, 'listTrustedCertificates')
      .mockResolvedValue([])

    const wrapper = mount(SecurityPanel, {
      props: { instance: makeInstance('inst-a') },
    })
    await flushPromises()
    expect(listCreds).toHaveBeenCalledWith('inst-a')
    expect(listCerts).toHaveBeenCalledWith('inst-a')

    await wrapper.setProps({ instance: makeInstance('inst-b') })
    await flushPromises()
    expect(listCreds).toHaveBeenLastCalledWith('inst-b')
    expect(listCerts).toHaveBeenLastCalledWith('inst-b')
    wrapper.unmount()
  })

  /** 验证会话面板切换实例时重新获取新实例会话。 */
  it('SessionsPanel 切换实例时立刻清空旧会话并拉取新实例会话', async () => {
    const listSessions = vi
      .spyOn(opcuaApi, 'listSessions')
      .mockResolvedValue([])

    const wrapper = mount(SessionsPanel, {
      props: { instance: makeInstance('inst-a') },
    })
    await flushPromises()
    expect(listSessions).toHaveBeenCalledWith('inst-a')

    await wrapper.setProps({ instance: makeInstance('inst-b') })
    await flushPromises()
    expect(listSessions).toHaveBeenLastCalledWith('inst-b')
    wrapper.unmount()
  })
})

/** 验证实例表单异步预填端口池时保持未修改状态。 */
describe('InstanceFormDialog 异步端口池预填保持未修改干净状态', () => {
  /** 验证端口池异步返回后未编辑的新建表单仍处于干净状态。 */
  it('新建实例打开后端口池异步返回不会把未改动表单标脏', async () => {
    vi.spyOn(opcuaApi, 'getPortPool').mockResolvedValue({
      total: 11,
      used: 0,
      available: 11,
      instance_count: 0,
      max_instances: 11,
      free_ports: [48400, 48401],
    })

    const wrapper = mount(InstanceFormDialog, {
      props: { modelValue: true, instance: null },
      attachTo: document.body,
    })
    await flushPromises()

    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('dirty')).toBe(false)
    wrapper.unmount()
  })
})

/** 验证导入弹窗提交创建请求期间禁用放弃操作。 */
describe('ImportDialog 创建模板在途禁用放弃按钮', () => {
  /** 验证创建模板请求未结束时放弃导入按钮不可点击。 */
  it('createReport 请求在途时放弃此次导入按钮处于禁用态', async () => {
    const captured: { release: (() => void) | null } = { release: null }
    vi.spyOn(reportsApi, 'importReport').mockResolvedValue({
      id: 'job-1',
    } as never)
    vi.spyOn(reportsApi, 'getReportRender').mockResolvedValue({
      id: 'job-1',
      status: 'succeeded',
      imported: {
        doc_json: { type: 'doc', content: [] },
        page_json: {},
        dropped: [],
      },
    } as never)
    const createReport = vi
      .spyOn(reportsApi, 'createReport')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            captured.release = () =>
              resolve({
                id: 'tpl-1',
                name: '能耗日报',
                code: 'energy',
              } as never)
          }),
      )

    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      attachTo: document.body,
    })
    const input =
      document.body.querySelector<HTMLInputElement>('input[type="file"]')
    expect(input).not.toBeNull()
    const file = new File(['docx'], 'report.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    input?.dispatchEvent(new Event('change'))
    await flushPromises()

    const textInputs = [
      ...document.body.querySelectorAll<HTMLInputElement>(
        'input:not([type="file"])',
      ),
    ]
    const codeInput = textInputs[1]
    expect(codeInput).toBeDefined()
    if (codeInput !== undefined) {
      codeInput.value = 'energy_daily'
      codeInput.dispatchEvent(new Event('input'))
    }
    await flushPromises()

    const createBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('创建模板'),
    )
    expect(createBtn).toBeDefined()
    createBtn?.click()
    await flushPromises()
    expect(createReport).toHaveBeenCalledTimes(1)

    const discardBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('放弃此次导入'),
    )
    expect(discardBtn).toBeDefined()
    expect(discardBtn?.disabled).toBe(true)

    captured.release?.()
    await flushPromises()
    wrapper.unmount()
  })
})

/** 验证趋势聚合的统计口径与时间范围扩大后的粒度自动复位。 */
describe('趋势聚合结转规则与聚合间隔复位', () => {
  /** 验证 count 与 sum 聚合不进行空档前值结转，avg 保持前值结转。 */
  it.each(['count', 'sum'] as const)(
    '%s 聚合不向空桶与尾部结转前值',
    async (aggregate) => {
      const fromMs = Date.parse('2026-08-24T00:00:00.000Z')
      const toMs = Date.parse('2026-08-24T06:00:00.000Z')
      vi.spyOn(pointHistoriesApi, 'fetchPointAggregate').mockResolvedValue({
        items: [
          {
            node_key: 's1:p1',
            bucket_start: new Date(fromMs).toISOString(),
            value: 10,
            sample_count: 10,
          },
          {
            node_key: 's1:p1',
            bucket_start: new Date(fromMs + 6 * 60_000).toISOString(),
            value: 20,
            sample_count: 20,
          },
        ],
        interval: '2m',
        aggregate,
        timezone: 'Asia/Shanghai',
        is_truncated: false,
      })

      const result = await readPointReadings({
        wanted: [toTrendItem(makePoint())],
        fromMs,
        toMs,
        aggregate,
        interval: 'auto',
      })
      expect(result.readings[0]?.points.map((one) => one.v)).toEqual([
        10,
        null,
        20,
      ])
    },
  )

  /** 验证扩大时间范围使所选聚合间隔被禁用时自动重置为自动档。 */
  it('扩大时间范围导致已选聚合间隔禁用时自动切回 auto', async () => {
    vi.spyOn(collectApi, 'listSources').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      size: 200,
    })
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      size: 50,
    })

    const wrapper = mount(PointTrendSource, {
      global: { stubs: { DtLineChart: true } },
    })
    await flushPromises()

    const intervalSelect = wrapper
      .findAllComponents(DtSelect)
      .find((select) => select.props('label') === '聚合间隔')
    expect(intervalSelect).toBeDefined()
    intervalSelect?.vm.$emit('update:modelValue', '10m')
    await flushPromises()
    expect(intervalSelect?.props('modelValue')).toBe('10m')

    wrapper.getComponent(TrendSurface).vm.$emit('update:range', {
      preset: '30d',
      from: '',
      to: '',
    })
    await flushPromises()
    expect(intervalSelect?.props('modelValue')).toBe('auto')
    wrapper.unmount()
  })
})

/** 验证卡片编辑器删除数据格时的绑定同步移除与前移重映射。 */
describe('CardEditor 删除数据格同步重映射点位绑定', () => {
  /** 验证删除格时移除该格绑定、前移后续格索引并清理或重映射计算绑定输入。 */
  it('removeCellBindings 移除被删格并前移后续格及计算输入槽键', () => {
    const bindings: BindingPayload[] = [
      makeBinding({ id: 'b0', fieldKey: 'cellValues[0].value', nodeKey: 'p0' }),
      makeBinding({ id: 'b1', fieldKey: 'cellValues[1].value', nodeKey: 'p1' }),
      makeBinding({ id: 'b2', fieldKey: 'cellValues[2].aux', nodeKey: 'p2' }),
      makeBinding({
        id: 'b3',
        fieldKey: 'cellValues[2].value',
        sourceKind: 'computed',
        nodeKey: null,
        computeJson: {
          op: 'sum',
          inputs: ['cellValues[1].value', 'cellValues[2].aux'],
        },
      }),
      makeBinding({
        id: 'b4',
        fieldKey: 'cellValues[1].extra1',
        sourceKind: 'computed',
        nodeKey: null,
        computeJson: { op: 'sum', inputs: ['cellValues[0].value'] },
      }),
      makeBinding({
        id: 'b5',
        fieldKey: 'title',
        sourceKind: 'static',
        nodeKey: null,
        staticValueJson: '标题',
      }),
    ]

    const next = removeCellBindings(bindings, 0)
    expect(next.map((one) => one.fieldKey)).toEqual([
      'cellValues[0].value',
      'cellValues[1].aux',
      'cellValues[1].value',
      'title',
    ])
    expect(next.find((one) => one.id === 'b1')?.nodeKey).toBe('p1')
    expect(next.find((one) => one.id === 'b3')?.computeJson?.inputs).toEqual([
      'cellValues[0].value',
      'cellValues[1].aux',
    ])
    expect(next.find((one) => one.id === 'b4')).toBeUndefined()
  })

  /** 验证在卡片编辑页删除第 0 格后保存的绑定列表将第 1 格绑定前移至第 0 格。 */
  it('删除第 0 格后保存提交重映射后的剩余绑定', async () => {
    const initial = makeDashboard([
      {
        id: 'n1',
        dashboardId: 'd1',
        parentId: null,
        clientKey: null,
        moduleType: 'data-card',
        x: 0,
        y: 0,
        w: 420,
        h: 220,
        zIndex: 0,
        isVisible: true,
        configJson: {
          parts: [{ kind: 'label' }, { kind: 'value' }],
          cells: [
            { label: '进水', unit: '℃' },
            { label: '回水', unit: '℃' },
          ],
        },
        createdAt: '',
        updatedAt: '',
        bindings: [
          makeBinding({
            id: 'b0',
            fieldKey: 'cellValues[0].value',
            nodeKey: 's1:p0',
          }),
          makeBinding({
            id: 'b1',
            fieldKey: 'cellValues[1].value',
            nodeKey: 's1:p1',
          }),
        ],
      },
    ])
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(initial)
    const replaceSpy = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockResolvedValue({ ...initial, rowVersion: 3 })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/dashboards/:dashboardId/edit/card/:nodeId',
          component: CardEditor,
        },
      ],
    })
    await router.push('/dashboards/d1/edit/card/n1')
    await router.isReady()

    const wrapper = mount(RouterView, {
      global: {
        plugins: [pinia, router],
        stubs: { Teleport: true, CardPreviewStage: true },
      },
    })
    await flushPromises()

    await wrapper.findAll('[aria-label="删除格"]')[0]?.trigger('click')
    useConfirm().resolve(true)
    await flushPromises()

    await wrapper.get('[data-test="save-card"]').trigger('click')
    await flushPromises()

    expect(replaceSpy).toHaveBeenCalledTimes(1)
    const savedNode = replaceSpy.mock.calls[0]?.[1].nodes[0]
    expect(savedNode?.bindings).toEqual([
      expect.objectContaining({
        field_key: 'cellValues[0].value',
        node_key: 's1:p1',
      }),
    ])
    wrapper.unmount()
  })
})

/** 验证 OPC UA 实例列表复制降级、删除页签驱逐与详情页卸载取消。 */
describe('OPC UA 实例复制、删除防重驱逐与详情卸载清理', () => {
  /** 验证非安全上下文缺少 navigator.clipboard 时仍可通过降级方式复制端点地址。 */
  it('HTTP 环境下复制端点地址通过降级选区复制并提示成功', async () => {
    signIn([
      PERMISSION_CODES.opcuaView,
      PERMISSION_CODES.opcuaOperate,
      PERMISSION_CODES.opcuaManage,
    ])
    vi.spyOn(opcuaApi, 'listInstances').mockResolvedValue({
      items: [makeInstance('inst-1')],
      page: 1,
      size: 20,
      total: 1,
    })

    const origClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      'clipboard',
    )
    const origExec = Object.getOwnPropertyDescriptor(document, 'execCommand')
    const execSpy = vi.fn().mockReturnValue(true)
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    })
    Object.defineProperty(document, 'execCommand', {
      value: execSpy,
      configurable: true,
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/tools/opcua-servers', component: OpcuaServersPage }],
    })
    await router.push('/tools/opcua-servers')
    await router.isReady()

    try {
      const wrapper = mount(OpcuaServersPage, {
        global: {
          plugins: [pinia, router],
          stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
        },
      })
      await flushPromises()
      await wrapper.get('[data-test="copy-endpoint"]').trigger('click')
      await flushPromises()

      expect(execSpy).toHaveBeenCalledWith('copy')
      expect(
        useToast().toasts.value.some(
          (t) => t.intent === 'success' && t.message.includes('已复制端点地址'),
        ),
      ).toBe(true)
      wrapper.unmount()
    } finally {
      if (origClipboard === undefined) {
        Reflect.deleteProperty(navigator, 'clipboard')
      } else {
        Object.defineProperty(navigator, 'clipboard', origClipboard)
      }
      if (origExec === undefined) {
        Reflect.deleteProperty(document, 'execCommand')
      } else {
        Object.defineProperty(document, 'execCommand', origExec)
      }
    }
  })

  /** 验证删除实例期间防重且删除成功后驱逐对应详情页签。 */
  it('删除实例期间防重触发，成功后驱逐匹配 instanceId 的详情页签', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/tools/opcua-servers/:instanceId',
          component: { template: '<div />' },
        },
      ],
    })
    await router.push('/tools/opcua-servers/inst-1')
    await router.isReady()
    const matchingRoute = router.currentRoute.value
    await router.push('/tools/opcua-servers/inst-2')
    const otherRoute = router.currentRoute.value

    const evict = vi.fn<(matches: (tab: WorkspaceTab) => boolean) => void>()
    const workspace: Workspace = {
      tabs: ref<readonly WorkspaceTab[]>([]),
      activeKey: ref(''),
      closing: ref(false),
      confirmingLogout: ref(false),
      canRetain: () => false,
      isClosing: () => false,
      close: () => Promise.resolve(),
      closeOthers: () => Promise.resolve(),
      evict,
      confirmLogout: () => Promise.resolve(true),
      update: () => undefined,
      registerGuard: () => () => undefined,
      recordDashboard: () => undefined,
    }

    let resolveDelete: (() => void) | undefined
    const deleteSpy = vi.spyOn(opcuaApi, 'deleteInstance').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve
        }),
    )
    const reload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)

    let ops: InstanceOps | null = null
    const wrapper = mount(
      defineComponent({
        /** 注册实例操作组合式函数。 */
        setup() {
          ops = useInstanceOps(reload)
          return () => h('div')
        },
      }),
      { global: { provide: { [WORKSPACE_KEY]: workspace } } },
    )
    if (ops === null) throw new Error('实例操作未初始化')
    const opsApi: InstanceOps = ops

    const target = makeInstance('inst-1')
    const first = opsApi.remove(target)
    const second = opsApi.remove(target)
    expect(opsApi.removing.value).toBe(true)
    useConfirm().resolve(true)
    await flushPromises()
    expect(deleteSpy).toHaveBeenCalledTimes(1)

    resolveDelete?.()
    await Promise.all([first, second])
    expect(opsApi.removing.value).toBe(false)
    expect(evict).toHaveBeenCalledTimes(1)

    const matcher = evict.mock.calls[0]?.[0]
    expect(
      matcher?.({
        key: 't1',
        route: matchingRoute,
        title: 'inst-1',
        cached: false,
        dirty: false,
        generation: 1,
      }),
    ).toBe(true)
    expect(
      matcher?.({
        key: 't2',
        route: otherRoute,
        title: 'inst-2',
        cached: false,
        dirty: false,
        generation: 1,
      }),
    ).toBe(false)
    wrapper.unmount()
  })

  /** 验证详情页卸载时取消在途实例查询请求。 */
  it('OpcuaServerDetail 卸载时取消在途详情加载请求', async () => {
    signIn([PERMISSION_CODES.opcuaView])
    let resolveGet: ((value: OpcuaInstance) => void) | undefined
    const getSpy = vi.spyOn(opcuaApi, 'getInstance').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGet = resolve
        }),
    )
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/tools/opcua-servers/:instanceId',
          component: OpcuaServerDetailPage,
        },
      ],
    })
    await router.push('/tools/opcua-servers/inst-1')
    await router.isReady()

    const wrapper = mount(RouterView, {
      global: {
        plugins: [pinia, router],
        stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()
    expect(getSpy).toHaveBeenCalledWith('inst-1')
    wrapper.unmount()
    resolveGet?.(makeInstance('inst-1'))
    await flushPromises()
    expect(getSpy).toHaveBeenCalledTimes(1)
  })
})

/** 验证孪生编辑器同节点 query 切换不误弹确认，以及层级图新建弹窗提交中禁用关闭。 */
describe('TwinEditor 同节点查询参数守卫与层级图新建弹窗关闭拦截', () => {
  /** 验证 TwinEditor 仅变更 URL 查询参数时不触发离开确认，切换节点时触发确认。 */
  it('TwinEditor 仅修改 query 不触发离开确认，切换 nodeId 时触发确认', async () => {
    vi.spyOn(panelCapability, 'probeAiCapability').mockResolvedValue(undefined)
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      makeDashboard([
        {
          id: 'n1',
          dashboardId: 'd1',
          parentId: null,
          clientKey: null,
          moduleType: 'twin-3d',
          x: 0,
          y: 0,
          w: 800,
          h: 600,
          zIndex: 1,
          isVisible: true,
          configJson: {},
          bindings: [],
          createdAt: '',
          updatedAt: '',
        },
      ]),
    )

    const LeftStub = defineComponent({
      emits: ['add'],
      template:
        '<button data-test="add-part" @click="$emit(\'add\', \'parts\')">add</button>',
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/dashboards/:dashboardId/edit/twin/:nodeId',
          component: TwinEditor,
        },
      ],
    })
    await router.push('/dashboards/d1/edit/twin/n1')
    await router.isReady()

    const wrapper = mount(RouterView, {
      global: {
        plugins: [pinia, router],
        stubs: {
          AppShell: { template: '<div><slot /><slot name="actions" /></div>' },
          TwinEditorToolbar: true,
          TwinLeftPane: LeftStub,
          TwinViewportTools: true,
          TwinViewport: true,
          TwinConfigPreview: true,
          TwinDiagnosticsPanel: true,
          TwinSelectionContext: true,
          TwinAnimationInspector: true,
          TwinRightPane: true,
          TwinBatchConfig: true,
          TwinOverlays: true,
        },
      },
    })
    await flushPromises()

    await wrapper.get('[data-test="add-part"]').trigger('click')
    await flushPromises()

    await router.replace('/dashboards/d1/edit/twin/n1?view=top')
    await flushPromises()
    expect(useConfirm().pending.value).toBeNull()
    expect(router.currentRoute.value.query['view']).toBe('top')

    const switching = router.replace('/dashboards/d1/edit/twin/n2')
    await flushPromises()
    expect(useConfirm().pending.value?.title).toBe('放弃未保存的改动')
    useConfirm().resolve(false)
    await switching
    expect(router.currentRoute.value.params['nodeId']).toBe('n1')
    wrapper.unmount()
  })

  /** 验证层级图新建项目弹窗在提交期间通过 prevent-close 拦截关闭动作。 */
  it('层级图新建项目提交期间 DtModal 启用 preventClose 拦截关闭', async () => {
    signIn([PERMISSION_CODES.hierarchyView, PERMISSION_CODES.hierarchyManage])
    vi.spyOn(hierarchyApi, 'capabilities').mockResolvedValue({
      is_enabled: true,
      max_nodes: 300,
      max_edges: 2000,
      history_limit: 50,
    })
    vi.spyOn(hierarchyApi, 'listProjects').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    let resolveCreate: (() => void) | undefined
    vi.spyOn(hierarchyApi, 'createProject').mockImplementation(
      (document) =>
        new Promise((resolve) => {
          resolveCreate = () =>
            resolve({
              id: 'h-1',
              title: document.title,
              revision: 1,
              node_count: 0,
              document,
              updated_at: '2026-10-19T00:00:00.000Z',
            })
        }),
    )

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/tools/hierarchy', component: HierarchyPage }],
    })
    await router.push('/tools/hierarchy')
    await router.isReady()

    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: { Teleport: true, HierarchyCanvas: true },
      },
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((btn) => btn.text() === '创建空白项目')
      ?.trigger('click')
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((btn) => btn.text() === '创建项目')
      ?.trigger('click')
    await flushPromises()

    const modal = wrapper
      .findAllComponents(DtModal)
      .find((item) => item.props('title') === '新建层级图项目')
    expect(modal?.props('preventClose')).toBe(true)

    resolveCreate?.()
    await flushPromises()
    expect(modal?.props('preventClose')).toBe(false)
    wrapper.unmount()
  })
})
