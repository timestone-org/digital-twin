/** @fileoverview 点位表组件的实时订阅退订、读数状态、写值安全校验、权限控制、筛选查询与批量操作契约测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import type { CollectPoint, CollectSource } from '@dt/contracts'
import { DtTooltip } from '@dt/ui'

import * as collectApi from '@/api/collect'
import * as histories from '@/api/pointHistories'
import { BizError } from '@/api/client'
import HttpPointMappingDialog from '@/pages/Collect/components/HttpPointMappingDialog.vue'
import ImportPointsDialog from '@/pages/Collect/components/ImportPointsDialog.vue'
import NodeTable from '@/pages/Collect/components/NodeTable.vue'
import PointFormDialog from '@/pages/Collect/components/PointFormDialog.vue'
import S7DbBatchDialog from '@/pages/Collect/components/S7DbBatchDialog.vue'
import { STREAM_TIMEOUT_MS } from '@/pages/Collect/scripts/useSampleFreshness'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/collect/opcua/s1/points', query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

const confirmSpy = vi.fn<() => Promise<boolean>>()
const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastWarning = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: vi.fn(),
      warning: toastWarning,
    }),
  }
})

const subscribed: string[] = []
const unsubscribed: string[] = []
/** 当前订阅回调的实时帧推送函数占位。 */
let pushFrame: (payload: Record<string, unknown>) => void = () => undefined
const isConnected = ref(true)

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({
    isConnected,
    subscribe: (
      topic: string,
      handler: (p: Record<string, unknown>) => void,
    ) => {
      subscribed.push(topic)
      pushFrame = handler
      return () => unsubscribed.push(topic)
    },
  }),
}))

/**
 * 构造测试用数据源对象。
 * @param over 需要覆盖的数据源字段
 */
function source(over: Partial<CollectSource> = {}): CollectSource {
  return {
    id: 's1',
    name: '一号车间 PLC',
    code: 'plant1',
    protocol: 'opcua',
    description: null,
    endpoint: 'opc.tcp://10.0.0.2:4840',
    username: null,
    has_credential: false,
    options_json: {},
    read_mode: 'subscribe',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 1,
    live_point_limit: 1000,
    runtime: {
      state: 'online',
      point_count: 1,
      error_category: null,
      error_detail: null,
      leader_instance: 'c1',
      updated_at: null,
    },
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造测试用点位对象。
 * @param over 需要覆盖的点位字段
 */
function point(over: Partial<CollectPoint> = {}): CollectPoint {
  return {
    id: 'p1',
    source_id: 's1',
    node_key: 's1:outlet_temp',
    code: 'outlet_temp',
    name: '出口温度',
    address: 'ns=2;s=Plant1.OutletTemp',
    data_type: 'float',
    unit: '℃',
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 60_000,
    archive_retention_days: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 设置当前登录账号与权限列表。
 * @param permissions 赋予用户的权限标识列表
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
 * 挂载点位表组件并等待初始请求完成。
 * @param rows 初始返回的点位列表
 * @param over 需要覆盖的数据源字段
 * @param total 后端声明的匹配总数
 */
async function render(
  rows: CollectPoint[] = [point()],
  over: Partial<CollectSource> = {},
  total = rows.length,
): Promise<VueWrapper> {
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
    items: rows,
    page: 1,
    size: 20,
    total,
  })
  const wrapper = mount(NodeTable, {
    props: { source: source(over) },
    attachTo: document.body,
    global: {
      stubs: {
        RouterLink: { props: ['to'], template: '<a><slot /></a>' },
        DtLineChart: true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

/**
 * 点击包装器中文本完全匹配的按钮。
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
 * 查找挂载在文档根部的弹窗按钮。
 * @param label 目标按钮文本
 */
function bodyButton(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find(
    (one) => one.textContent?.trim() === label,
  )
  if (found === undefined) throw new Error(`弹窗里没有按钮「${label}」`)
  return found
}

/** 获取当前打开弹窗内的文本输入框。 */
function modalInput(): HTMLInputElement {
  const found = document.body
    .querySelector('.dt-modal')
    ?.querySelector<HTMLInputElement>('input[type="text"]')
  if (found === null || found === undefined) throw new Error('弹窗里没有输入框')
  return found
}

/**
 * 在写值弹窗输入目标值并触发下发。
 * @param value 待提交的输入文本
 */
async function typeAndSubmit(value: string): Promise<void> {
  const input = modalInput()
  input.value = value
  input.dispatchEvent(new Event('input'))
  await flushPromises()
  bodyButton('下发').click()
  await flushPromises()
}

/**
 * 向订阅处理器推送单条实时帧数据。
 * @param item 实时点位载荷对象
 */
async function push(item: Record<string, unknown>): Promise<void> {
  pushFrame({ items: [item] })
  await flushPromises()
}

/**
 * 勾选指定名称的点位行。
 * @param wrapper 已挂载的组件包装器
 * @param name 目标点位名称
 */
async function selectRow(wrapper: VueWrapper, name: string): Promise<void> {
  await wrapper.find(`input[aria-label="选择 ${name}"]`).setValue(true)
  await flushPromises()
}

/**
 * 在工具栏搜索框中输入关键词。
 * @param wrapper 已挂载的组件包装器
 * @param text 搜索关键词
 */
async function search(wrapper: VueWrapper, text: string): Promise<void> {
  const input = wrapper.find('input[placeholder="搜索名称或编码"]')
  await input.setValue(text)
  await flushPromises()
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  subscribed.length = 0
  unsubscribed.length = 0
  isConnected.value = true
  confirmSpy.mockReset().mockResolvedValue(true)
  toastError.mockReset()
  toastSuccess.mockReset()
  toastWarning.mockReset()
  document.body.innerHTML = ''
  signIn(['collect:view', 'collect:operate', 'collect:manage'])
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 实时主题订阅、卸载退订与断连提示行为。 */
describe('实时订阅', () => {
  /** 验证挂载时订阅当前数据源主题。 */
  it('订的是这个数据源的主题', async () => {
    await render()
    expect(subscribed).toEqual(['collect:s1'])
  })

  /** 验证组件卸载时取消订阅。 */
  it('⚠ 卸载时退订——不退就是在更新一个已经不在的页面', async () => {
    const wrapper = await render()
    wrapper.unmount()
    expect(unsubscribed).toEqual(['collect:s1'])
  })

  /** 验证实时通道断开时显示明确提示。 */
  it('通道断了要说出来，不让上一批值冒充现值', async () => {
    isConnected.value = false
    expect((await render()).text()).toContain('实时通道未连接')
  })
})

/** 当前实时读数各状态的展示区分。 */
describe('当前值的四种情形', () => {
  /** 验证未收到过数据时显示未上报占位文案。 */
  it('还没收到过时说「未上报」，不摆一个 0', async () => {
    const text = (await render()).text()
    expect(text).toContain('未上报')
    expect(text).not.toContain('0 ℃')
  })

  /** 验证收到有效读数时按两位小数并带单位展示。 */
  it('收到现值时带单位显示，小数补齐两位', async () => {
    const wrapper = await render()
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'ok',
      value: 36.5,
      timestampMs: Date.UTC(2026, 7, 16, 2, 0),
      quality: 'good',
    })
    expect(wrapper.text()).toContain('36.50 ℃')
  })

  /** 验证零值作为合法读数展示而非视作未上报。 */
  it('⚠ 0 是合法读数，不当成「没有值」', async () => {
    const wrapper = await render()
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'ok',
      value: 0,
      timestampMs: Date.UTC(2026, 7, 16, 2, 0),
      quality: 'good',
    })
    expect(wrapper.text()).toContain('0 ℃')
    expect(wrapper.text()).not.toContain('未上报')
  })

  /** 验证收到实时帧后解除旧的离线状态显示。 */
  it('实时首帧恢复后解除来源列表里的旧离线状态', async () => {
    const wrapper = await render([point()], {
      runtime: { ...source().runtime, state: 'offline' },
    })
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'stale',
      value: 37.25,
      timestampMs: 1000,
      quality: 'uncertain',
    })
    expect(wrapper.find('tbody').text()).toContain('陈旧 · 质量存疑')
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'ok',
      value: 38.5,
      timestampMs: 2000,
      quality: 'good',
    })
    expect(wrapper.find('tbody').text()).toContain('38.50 ℃')
    expect(wrapper.find('tbody').text()).not.toContain('陈旧')
  })

  /** 验证长时间未变化的正常读数不误标陈旧。 */
  it('很久没变的值照显示，不因为时刻旧就标出来', async () => {
    const wrapper = await render()
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'ok',
      value: 36.5,
      timestampMs: Date.UTC(2026, 7, 15, 2, 0),
      quality: 'good',
    })
    expect(wrapper.text()).toContain('36.5')
    expect(wrapper.find('tbody').text()).not.toContain('陈旧')
  })

  /** 验证读取错误状态明确提示失败。 */
  it('取不到时标「取不到」，不留着上一个值', async () => {
    const wrapper = await render()
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'error',
      errorMessage: '点位暂无快照值',
    })
    expect(wrapper.text()).toContain('读取失败')
  })

  /** 验证其他点位的实时推送不会影响当前行。 */
  it('别的点位的推送不会串到这一行上', async () => {
    const wrapper = await render()
    await push({
      nodeKey: 's1:other',
      state: 'ok',
      value: 99,
      timestampMs: Date.UTC(2026, 7, 16, 2, 0),
      quality: 'good',
    })
    expect(wrapper.text()).not.toContain('99')
  })
})

/** 实时值覆盖范围提示规则。 */
describe('实时值的覆盖范围', () => {
  /** 验证点位较多时不再限制实时值覆盖并移除截断提示。 */
  it('实时值覆盖全部点位，不再出「只覆盖前 N 个」的提示', async () => {
    const text = (
      await render([point()], { point_count: 1500, live_point_limit: 1500 })
    ).text()
    expect(text).not.toContain('实时值只覆盖')
  })
})

/** 寻址串列的单行省略、完整提示与固定列宽契约。 */
describe('寻址串那一列', () => {
  const LONG = 'ns=2;s=DLS01.IFIX.Server.Tags.Analog Input.K01_X.Value.F_CV'

  /**
   * 定位表格中第一行的寻址串单元格文本节点。
   * @param wrapper 已挂载的组件包装器
   */
  function addressCell(wrapper: VueWrapper) {
    return wrapper.find('tbody tr td:nth-child(8) span')
  }

  /** 验证长寻址串单行中段省略且保留尾部标识。 */
  it('⚠ 单行中段省略保留尾部标识，绝不按字符换行', async () => {
    const cell = addressCell(await render([point({ address: LONG })]))
    const parts = cell.findAll('span')

    expect(cell.classes()).toContain('whitespace-nowrap')
    expect(cell.classes()).not.toContain('break-all')
    expect(parts[0]?.classes()).toContain('truncate')
    expect(parts[1]?.classes()).toContain('shrink-0')
    expect(parts[1]?.text()).toContain('Value.F_CV')
    expect(cell.text()).toBe(LONG)
  })

  /** 验证截断后的寻址串可通过悬停属性查看全文。 */
  it('截断了也要够得着完整值——鼠标悬停看 title', async () => {
    const cell = addressCell(await render([point({ address: LONG })]))

    expect(cell.attributes('title')).toBe(LONG)
  })

  /** 验证表格启用固定列宽布局。 */
  it('⚠ 表格必须开固定列宽，否则列宽只是建议、这一列会被挤没', async () => {
    const table = (await render()).find('table')

    expect(table.classes()).toContain('is-fixed')
  })
})

/** 下发写值交互与安全防护。 */
describe('下发写值', () => {
  /** 挂载点位表并打开第一行的写值弹窗。 */
  async function openWriteDialog(): Promise<VueWrapper> {
    const wrapper = await render()
    const button = wrapper.get('button[aria-label="写值"]')
    expect(button.find('svg').exists()).toBe(true)
    await button.trigger('click')
    await flushPromises()
    return wrapper
  }

  /** 验证写值弹窗展示完整寻址串供人工核对。 */
  it('弹窗里摆出寻址串，核对是下发前唯一的人工防线', async () => {
    await openWriteDialog()
    expect(document.body.textContent).toContain('ns=2;s=Plant1.OutletTemp')
  })

  /** 验证下发写值携带幂等键调用动作接口。 */
  it('写值打动作端点并带幂等键', async () => {
    const write = vi.spyOn(collectApi, 'writePoint').mockResolvedValue({
      point_id: 'p1',
      node_key: 's1:outlet_temp',
      is_written: true,
    })
    await openWriteDialog()
    await typeAndSubmit('42')

    const [pointId, value, key] = write.mock.calls[0] ?? []
    expect([pointId, value]).toEqual(['p1', 42])
    expect(key).toBeTruthy()
  })

  /** 验证拒绝提交非数值输入。 */
  it('⚠ 填了非数字就拒绝，绝不当成 0 写下去', async () => {
    const write = vi.spyOn(collectApi, 'writePoint')
    await openWriteDialog()
    await typeAndSubmit('abc')

    expect(write).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('不是有效的数值')
  })

  /** 验证未确认写入成功时提示错误。 */
  it('⚠ 采集侧没确认写入时报错，不显示成成功', async () => {
    vi.spyOn(collectApi, 'writePoint').mockResolvedValue({
      point_id: 'p1',
      node_key: 's1:outlet_temp',
      is_written: false,
    })
    await openWriteDialog()
    await typeAndSubmit('42')

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalled()
  })

  /** 验证写请求失败后不会自动重试。 */
  it('⚠ 失败之后不自动重发——写超时不代表没写成功', async () => {
    const write = vi
      .spyOn(collectApi, 'writePoint')
      .mockRejectedValue(new Error('超时'))
    await openWriteDialog()
    await typeAndSubmit('42')

    expect(write).toHaveBeenCalledTimes(1)
  })
})

/** 基于权限的按钮显隐规则。 */
describe('权限', () => {
  /** 验证只读权限隐藏写值与新建入口。 */
  it('只读账号看不到写入口', async () => {
    signIn(['collect:view'])
    const labels = (await render()).findAll('button').map((one) => one.text())
    expect(labels).not.toContain('写值')
    expect(labels).not.toContain('新建点位')
  })

  /** 验证写值入口独立受操作权限控制。 */
  it('⚠ 下发写值单包 operate，不跟着 manage 一起放行', async () => {
    signIn(['collect:view', 'collect:manage'])
    const wrapper = await render()
    const ariaLabels = wrapper
      .findAll('button')
      .map((one) => one.attributes('aria-label') ?? '')
    expect(ariaLabels.some((label) => label.startsWith('点位设置'))).toBe(true)
    const labels = wrapper.findAll('button').map((one) => one.text())
    expect(labels).not.toContain('写值')
  })

  /** 验证只读账号仍可执行配置导出。 */
  it('导出不需要写权限——它只是把配置读出来', async () => {
    signIn(['collect:view'])
    const labels = (await render()).findAll('button').map((one) => one.text())
    expect(labels).toContain('导出 CSV')
  })
})

/** 只读协议下的写值入口隐藏行为。 */
describe('只读 Modbus TCP', () => {
  /** 验证 Modbus TCP 数据源不显示写值入口。 */
  it('不渲染任何写值入口', async () => {
    const wrapper = await render(undefined, { protocol: 'modbus_tcp' })
    expect(wrapper.text()).not.toContain('写值')
  })
})

/** HTTP 协议点位表专属能力与权限控制。 */
describe('HTTP 接口点位', () => {
  /** 验证 HTTP 数据源提供 JSON 映射入口并隐藏写值按钮。 */
  it('复用相同实时主题和历史开关，提供 JSON 映射入口并移除写值', async () => {
    const wrapper = await render([point({ address: '/data/temperature' })], {
      protocol: 'http',
      read_mode: 'poll',
      endpoint: 'https://api.example.com/metrics',
    })
    expect(subscribed).toEqual(['collect:s1'])
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'ok',
      value: 23.5,
      timestampMs: Date.UTC(2026, 9, 5),
      quality: 'good',
    })
    expect(wrapper.text()).toContain('23.50 ℃')
    expect(wrapper.find('[aria-label="正在记录历史：出口温度"]').exists()).toBe(
      true,
    )
    expect(wrapper.text()).not.toContain('写值')
    await clickByText(wrapper, '从 JSON 生成点位')
    await flushPromises()
    expect(document.body.textContent).toContain('从 JSON 响应生成点位')
  })
  /** 验证只读账号可查看 HTTP 实时值但无映射创建入口。 */
  it('只读账号看得到 HTTP 实时值而不能创建解析映射', async () => {
    signIn(['collect:view'])
    const wrapper = await render([point({ address: '/data/temperature' })], {
      protocol: 'http',
      read_mode: 'poll',
    })
    expect(wrapper.text()).not.toContain('从 JSON 生成点位')
    expect(wrapper.text()).not.toContain('写值')
  })
})

/** 未导入点位与无匹配筛选结果两类空态区分。 */
describe('两种空态', () => {
  /** 验证初始无点位时引导从浏览树导入。 */
  it('一个点位都没导过时，引导去浏览树里勾选', async () => {
    const wrapper = await render([])

    expect(wrapper.text()).toContain('尚未导入点位')
  })

  /** 验证搜索无结果时展示无匹配提示而非未导入引导。 */
  it('⚠ 搜不到时不许说「尚未导入」：那会让人把同一批点位再导一遍', async () => {
    const wrapper = await render([])

    await search(wrapper, 'zzz')

    expect(wrapper.text()).toContain('没有匹配的点位')
    expect(wrapper.text()).not.toContain('尚未导入点位')
    expect(wrapper.text()).not.toContain('CSV 批量导入')
  })
})

/** 全数据源范围的状态筛选与分页联动。 */
describe('全数据源状态查询', () => {
  /**
   * 在状态下拉框中选择指定文案的筛选选项。
   * @param wrapper 已挂载的组件包装器
   * @param label 目标选项文本
   */
  async function chooseStatus(
    wrapper: VueWrapper,
    label: string,
  ): Promise<void> {
    await wrapper
      .find('[role="combobox"][aria-label$="点位状态"]')
      .trigger('click')
    await flushPromises()
    const option = [
      ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((one) => one.textContent?.includes(label))
    if (option === undefined) throw new Error(`没有状态选项「${label}」`)
    option.click()
    await flushPromises()
  }

  /** 验证跨页异常点位可通过全数据源状态筛选查出。 */
  it('异常节点在未加载分页中也能查询并显示匹配总数', async () => {
    const rows = Array.from({ length: 20 }, (_unused, index) =>
      point({
        id: `p${index + 1}`,
        code: `normal_${index}`,
        node_key: `s1:normal_${index}`,
        name: `正常节点${index + 1}`,
      }),
    )
    const wrapper = await render(rows, {}, 25)
    expect(wrapper.text()).toContain('共 25 个点位')
    expect(wrapper.text()).not.toContain('跨页异常节点')
    const abnormal = point({
      id: 'p25',
      code: 'fault_25',
      node_key: 's1:fault_25',
      name: '跨页异常节点',
    })
    const listed = vi.mocked(collectApi.listPoints)
    listed.mockImplementation((query = {}) =>
      Promise.resolve({
        items: query.status === 'abnormal' ? [abnormal] : [point()],
        page: 1,
        size: 20,
        total: query.status === 'abnormal' ? 1 : 25,
      }),
    )
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'ok',
      value: 1,
      timestampMs: 1,
      quality: 'good',
    })

    await chooseStatus(wrapper, '异常')

    expect(wrapper.text()).toContain('跨页异常节点')
    expect(wrapper.text()).toContain('共 1 个点位')
    expect(wrapper.text()).not.toContain('本页没有符合状态的点位')
    expect(listed).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceId: 's1', status: 'abnormal', page: 1 }),
      expect.any(AbortSignal),
    )
  })

  /** 验证切换状态回到第一页并在翻页时保留筛选条件。 */
  it('在后续页切状态回第一页，再翻页仍保留状态与匹配总数', async () => {
    const wrapper = await render()
    const listed = vi.mocked(collectApi.listPoints)
    listed.mockImplementation((query = {}) =>
      Promise.resolve({
        items: [point({ name: `查询第${query.page ?? 1}页` })],
        page: query.page ?? 1,
        size: query.size ?? 20,
        total: query.status === 'abnormal' ? 25 : 60,
      }),
    )
    await clickByText(wrapper, '查询')
    await flushPromises()
    await clickByText(wrapper, '下一页')
    await flushPromises()
    expect(wrapper.text()).toContain('查询第2页')

    await chooseStatus(wrapper, '异常')
    expect(wrapper.text()).toContain('查询第1页')
    expect(wrapper.text()).toContain('共 25 个点位')
    await clickByText(wrapper, '下一页')
    await flushPromises()
    expect(listed).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'abnormal', page: 2 }),
      expect.any(AbortSignal),
    )
    expect(wrapper.text()).toContain('查询第2页')
  })

  /** 验证关键词与状态可组合筛选并支持刷新保持。 */
  it('关键词和状态组合查询，刷新列表重新获取筛选集合', async () => {
    const wrapper = await render()
    const listed = vi.mocked(collectApi.listPoints)
    await search(wrapper, '温度')
    await chooseStatus(wrapper, '异常')
    expect(listed).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sourceId: 's1',
        q: '温度',
        status: 'abnormal',
        page: 1,
      }),
      expect.any(AbortSignal),
    )

    listed.mockResolvedValue({
      items: [point({ name: '刷新后的异常点' })],
      page: 1,
      size: 20,
      total: 1,
    })
    await clickByText(wrapper, '刷新列表')
    await flushPromises()
    expect(wrapper.text()).toContain('刷新后的异常点')
    expect(
      wrapper
        .findAllComponents(DtTooltip)
        .some((tip) =>
          String(tip.props('content')).includes(
            '状态筛选覆盖当前数据源的全部点位',
          ),
        ),
    ).toBe(true)
  })

  /** 验证切换状态清空选择且切换数据源重置筛选与订阅。 */
  it('切状态清多选，换源同时重置关键词与状态并切换实时主题', async () => {
    const wrapper = await render()
    await selectRow(wrapper, '出口温度')
    await chooseStatus(wrapper, '异常')
    expect(wrapper.text()).not.toContain('已选 1 项')
    await search(wrapper, '温度')
    const listed = vi.mocked(collectApi.listPoints)
    listed.mockClear()
    await wrapper.setProps({ source: source({ id: 's2', code: 'plant2' }) })
    await flushPromises()
    expect(listed).toHaveBeenCalledTimes(1)
    expect(listed).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sourceId: 's2',
        q: undefined,
        status: 'all',
        page: 1,
      }),
      expect.any(AbortSignal),
    )
    expect(
      wrapper.find('input[placeholder="搜索名称或编码"]').element,
    ).toHaveProperty('value', '')
    expect(wrapper.find('[aria-label="点位状态"]').text()).toContain('全部状态')
    expect(subscribed).toEqual(['collect:s1', 'collect:s2'])
    expect(unsubscribed).toContain('collect:s1')
  })

  /** 验证全选仅选中当前筛选页的点位行。 */
  it('全选只选择后端筛选结果的当前页', async () => {
    const wrapper = await render()
    vi.mocked(collectApi.listPoints).mockResolvedValue({
      items: [point({ id: 'fault', name: '筛选到的异常点' })],
      page: 1,
      size: 20,
      total: 1,
    })
    await chooseStatus(wrapper, '异常')
    await clickByText(wrapper, '全选本页')
    await flushPromises()
    expect(
      wrapper.find('input[aria-label="选择 筛选到的异常点"]').element,
    ).toHaveProperty('checked', true)
    expect(wrapper.text()).toContain('已选 1 项')
  })

  /** 验证快速切换状态时中止并忽略迟到的旧响应。 */
  it('快速切换状态时迟到的旧请求不能覆盖最新结果', async () => {
    const wrapper = await render()
    const listed = vi.mocked(collectApi.listPoints)
    let finish: (() => void) | undefined
    listed.mockImplementation((query = {}) => {
      if (query.status === 'abnormal')
        return new Promise((resolve) => {
          finish = () =>
            resolve({
              items: [point({ name: '旧异常结果' })],
              page: 1,
              size: 20,
              total: 1,
            })
        })
      return Promise.resolve({
        items: [point({ name: '最新正常结果' })],
        page: 1,
        size: 20,
        total: 1,
      })
    })
    await chooseStatus(wrapper, '异常')
    const previousSignal = listed.mock.calls.at(-1)?.[1]
    await chooseStatus(wrapper, '正常')
    expect(previousSignal?.aborted).toBe(true)
    expect(wrapper.text()).toContain('最新正常结果')
    finish?.()
    await flushPromises()
    expect(wrapper.text()).toContain('最新正常结果')
    expect(wrapper.text()).not.toContain('旧异常结果')
  })

  /** 验证状态筛选失败时展示错误且支持重试恢复。 */
  it('状态查询失败显示错误，重试与零结果不引导重复导入', async () => {
    const wrapper = await render()
    const listed = vi.mocked(collectApi.listPoints)
    listed.mockRejectedValueOnce(
      new BizError(51104, '运行状态暂不可用', 503, 'trace'),
    )
    await chooseStatus(wrapper, '异常')
    expect(wrapper.text()).toContain('运行状态暂不可用')
    listed.mockResolvedValue({ items: [], page: 1, size: 20, total: 0 })
    await clickByText(wrapper, '重试')
    await flushPromises()
    expect(wrapper.text()).toContain('没有匹配的点位')
    expect(wrapper.text()).not.toContain('尚未导入点位')
  })
})

/** 批量开关历史归档的并发限流与部分失败提示。 */
describe('批量开关记录历史', () => {
  const SAVED = { point: point(), address_check: null }

  /** 挂载两行点位并同时勾选它们。 */
  async function selectBoth(): Promise<VueWrapper> {
    const wrapper = await render([
      point(),
      point({ id: 'p2', name: '进口温度' }),
    ])
    await selectRow(wrapper, '出口温度')
    await selectRow(wrapper, '进口温度')
    return wrapper
  }

  /** 验证批量开启后更新所有已选点位并提示数量。 */
  it('勾中的每一行都改过去，并把改了几个说出来', async () => {
    const update = vi.spyOn(collectApi, 'updatePoint').mockResolvedValue(SAVED)
    await clickByText(await selectBoth(), '批量开启记录历史')
    await flushPromises()

    expect(update).toHaveBeenCalledWith('p1', { archive_enabled: true })
    expect(update).toHaveBeenCalledWith('p2', { archive_enabled: true })
    expect(toastSuccess).toHaveBeenCalledWith('已开启记录历史：2 个点位')
  })

  /** 验证批量更新的并发在途请求数不超过上限。 */
  it('⚠ 一次最多 4 个请求在途：每个改动都会触发重新下发采集计划', async () => {
    const pending: (() => void)[] = []
    vi.spyOn(collectApi, 'updatePoint').mockImplementation(
      () =>
        new Promise((done) => {
          pending.push(() => done(SAVED))
        }),
    )
    const rows = Array.from({ length: 10 }, (_, index) =>
      point({ id: `p${index}`, name: `点${index}`, code: `c${index}` }),
    )
    const wrapper = await render(rows)
    await clickByText(wrapper, '全选本页')
    await clickByText(wrapper, '批量开启记录历史')
    let peak = 0
    while (pending.length > 0) {
      peak = Math.max(peak, pending.length)
      pending.shift()?.()
      await flushPromises()
    }
    expect(peak).toBe(4)
    expect(toastSuccess).toHaveBeenCalledWith('已开启记录历史：10 个点位')
  })

  /** 验证部分更新失败时明确提示成功与失败个数。 */
  it('⚠ 部分失败要报出失败个数，静默吞掉会让人以为整批都改成了', async () => {
    vi.spyOn(collectApi, 'updatePoint')
      .mockResolvedValueOnce(SAVED)
      .mockRejectedValueOnce(new Error('冲突'))
    await clickByText(await selectBoth(), '批量关闭记录历史')
    await flushPromises()

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('1 个成功，1 个失败')
  })
})

/** 批量删除的确认流程、引用冲突提示与安全边界。 */
describe('批量删除', () => {
  const BOUND = new BizError(41105, '这批里有 1 个点位还被大屏绑着', 409, 't')

  /**
   * 勾选全部给定点位并触发批量删除确认弹窗。
   * @param rows 待删除的点位列表
   */
  async function askToDelete(rows: CollectPoint[]): Promise<VueWrapper> {
    const wrapper = await render(rows)
    for (const row of rows) await selectRow(wrapper, row.name)
    await clickByText(wrapper, '批量删除')
    await flushPromises()
    return wrapper
  }

  /** 验证仅在存在选中行时展示批量操作条。 */
  it('勾中之后才出现批量条，没勾时不占位', async () => {
    const wrapper = await render()
    expect(wrapper.text()).not.toContain('批量删除')

    await selectRow(wrapper, '出口温度')
    expect(wrapper.text()).toContain('已选 1 项')
    expect(wrapper.text()).toContain('批量删除')
  })

  /** 验证批量删除合并为单次批量接口调用。 */
  it('⚠ 整批一次发出去，不是勾几个就打几次接口', async () => {
    const remove = vi
      .spyOn(collectApi, 'deletePoints')
      .mockResolvedValue(undefined)
    await askToDelete([point(), point({ id: 'p2', name: '进口温度' })])
    bodyButton('删除').click()
    await flushPromises()

    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith(['p1', 'p2'], false)
  })

  /** 验证删除确认框说明影响点数与历史保留规则。 */
  it('确认框里说清删的是几个点位，以及历史仍然留着', async () => {
    vi.spyOn(collectApi, 'deletePoints').mockResolvedValue(undefined)
    await askToDelete([point(), point({ id: 'p2', name: '进口温度' })])

    expect(document.body.textContent).toContain('2 个点位')
    expect(document.body.textContent).toContain('已归档的历史会保留')
  })

  /** 验证删除成功后提示数量并重新加载列表。 */
  it('删完把删掉几个说出来，并重拉当前页', async () => {
    vi.spyOn(collectApi, 'deletePoints').mockResolvedValue(undefined)
    await askToDelete([point()])
    const listed = vi.mocked(collectApi.listPoints)
    const before = listed.mock.calls.length
    bodyButton('删除').click()
    await flushPromises()

    expect(toastSuccess).toHaveBeenCalledWith('已删除 1 个点位')
    expect(listed.mock.calls.length).toBeGreaterThan(before)
  })

  /** 验证点位存在外部引用冲突时进入二次确认。 */
  it.each(['还被大屏绑着', '仍有台账列引用'])(
    '%s时先打开二次确认',
    async (reason) => {
      const remove = vi
        .spyOn(collectApi, 'deletePoints')
        .mockRejectedValueOnce(new BizError(41105, reason, 409, 't'))
      await askToDelete([point()])
      bodyButton('删除').click()
      await flushPromises()

      expect(remove).toHaveBeenCalledTimes(1)
      expect(document.body.textContent).toContain(reason)
      expect(document.body.textContent).toContain('强制删除会使这些引用失效')
    },
  )

  /** 验证引用冲突详情仅展示当前已选中的受阻点位。 */
  it('批量引用冲突只展示受阻的已选点位编码和计数', async () => {
    vi.spyOn(collectApi, 'deletePoints').mockRejectedValueOnce(
      new BizError(41105, '这批里有 1 个点位仍有台账列引用', 409, 't', [
        {
          field: 'points[p1]',
          code: 'point_bound',
          message: '出口温度 被 2 个台账列绑着',
        },
        {
          field: 'dataset_columns',
          code: 'point_bound',
          message: '不可展示的台账列',
        },
        {
          field: 'points[unselected]',
          code: 'point_bound',
          message: '未选点位',
        },
      ]),
    )
    await askToDelete([
      point({ code: 'OUTLET_TEMP' }),
      point({ id: 'p2', code: 'INLET_TEMP', name: '进口温度' }),
    ])
    bodyButton('删除').click()
    await flushPromises()

    const details = document.body.querySelector('[aria-label="引用详情"]')
    expect(details).not.toBeNull()
    expect(details?.textContent).toContain('OUTLET_TEMP')
    expect(details?.textContent).toContain('2 个台账列')
    expect(details?.querySelectorAll('li')).toHaveLength(1)
    expect(details?.textContent).not.toContain('INLET_TEMP')
    expect(document.body.textContent).not.toContain('不可展示的台账列')
    expect(document.body.textContent).not.toContain('未选点位')
  })

  /** 验证二次确认强删时才会传递强制参数。 */
  it('二次确认按下去才带 force，后果已经在文案里说过了', async () => {
    const remove = vi
      .spyOn(collectApi, 'deletePoints')
      .mockRejectedValueOnce(BOUND)
      .mockResolvedValueOnce(undefined)
    await askToDelete([point()])
    bodyButton('删除').click()
    await flushPromises()
    bodyButton('强制删除').click()
    await flushPromises()

    expect(remove).toHaveBeenLastCalledWith(['p1'], true)
  })

  /** 验证普通网络错误不会升级为强制删除确认。 */
  it('⚠ 网络错误不许升级成强删——那会诱导人删掉还被绑着的点位', async () => {
    vi.spyOn(collectApi, 'deletePoints').mockRejectedValue(new Error('超时'))
    await askToDelete([point()])
    bodyButton('删除').click()
    await flushPromises()

    expect(toastError).toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('强制删除')
  })

  /** 验证只读账号不渲染批量选择复选框。 */
  it('只读账号连勾选框都没有，也就点不到批量删除', async () => {
    signIn(['collect:view'])
    const wrapper = await render()

    expect(wrapper.find('input[aria-label="选择 出口温度"]').exists()).toBe(
      false,
    )
  })
})

/** 失败项保留选择、心跳陈旧判定与重复提交防抖。 */
describe('操作反馈与实时有效性', () => {
  /** 验证批量失败项在刷新后保留勾选以便单独重试。 */
  it('批量失败的点位在刷新后仍选中，只重试失败项', async () => {
    const update = vi
      .spyOn(collectApi, 'updatePoint')
      .mockResolvedValueOnce({ point: point(), address_check: null })
      .mockRejectedValueOnce(new Error('冲突'))
      .mockResolvedValue({ point: point(), address_check: null })
    const wrapper = await render([
      point(),
      point({ id: 'p2', name: '进口温度' }),
    ])
    await selectRow(wrapper, '出口温度')
    await selectRow(wrapper, '进口温度')
    await clickByText(wrapper, '批量关闭记录历史')
    await flushPromises()
    expect(wrapper.text()).toContain('已选 1 项')
    await clickByText(wrapper, '批量关闭记录历史')
    await flushPromises()
    expect(update.mock.calls.map(([id]) => id)).toEqual(['p1', 'p2', 'p2'])
  })

  /** 验证超过心跳超时后标记读数陈旧并在恢复推送后清除。 */
  it('通道在线但点位超过心跳期限没有消息时标明陈旧', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = await render()
      await push({
        nodeKey: 's1:outlet_temp',
        state: 'ok',
        value: 36.5,
        timestampMs: 1,
        quality: 'good',
      })
      await vi.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS - 1_000)
      expect(wrapper.find('tbody').text()).not.toContain('陈旧')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(wrapper.find('tbody').text()).toContain('陈旧')
      await push({
        nodeKey: 's1:outlet_temp',
        state: 'ok',
        value: 36.5,
        timestampMs: 1,
        quality: 'good',
      })
      expect(wrapper.find('tbody').text()).not.toContain('陈旧')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  /** 验证写请求未返回前忽略重复提交操作。 */
  it('写请求在途时重复点击只下发一次', async () => {
    let finish: (() => void) | undefined
    const write = vi.spyOn(collectApi, 'writePoint').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              point_id: 'p1',
              node_key: 's1:outlet_temp',
              is_written: true,
            })
        }),
    )
    const wrapper = await render()
    const button = wrapper.get('button[aria-label="写值"]')
    expect(button.find('svg').exists()).toBe(true)
    await button.trigger('click')
    await flushPromises()
    await typeAndSubmit('42')
    await typeAndSubmit('43')
    expect(write).toHaveBeenCalledTimes(1)
    finish?.()
    await flushPromises()
  })
})

/** 卡片视图模式下的信息呈现、操作转发与权限限制。 */
describe('紧凑点位卡片', () => {
  beforeEach(() =>
    localStorage.setItem('dt.view-mode.collect-points-opcua', 'card'),
  )
  afterEach(() => localStorage.removeItem('dt.view-mode.collect-points-opcua'))

  /** 验证卡片优先展示名称与读数并隐藏冗余配置字段。 */
  it('名称与读数优先，单位随值显示，配置字段不重复铺开', async () => {
    const wrapper = await render()
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'ok',
      value: 36.5,
      timestampMs: 1,
      quality: 'good',
    })
    const card = wrapper.find('.point-card')
    expect(card.find('.point-card__name').text()).toBe('出口温度')
    expect(card.find('.point-card__number').text()).toBe('36.50')
    expect(card.find('.point-card__unit').text()).toBe('℃')
    expect(card.text()).toContain('正常')
    expect(card.find('dl').exists()).toBe(false)
    expect(card.text()).not.toContain('寻址串')
    expect(card.find('.point-card__code').attributes('title')).toBe(
      'outlet_temp',
    )
  })

  /** 验证卡片中未上报、错误及断连陈旧状态清晰可见。 */
  it('未上报、质量异常与断线陈旧仍明确可见', async () => {
    const wrapper = await render()
    expect(wrapper.find('.point-card').text()).toContain('未上报')
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'error',
      errorMessage: '点位读取失败',
    })
    expect(wrapper.find('.point-card__error').text()).toBe('点位读取失败')
    isConnected.value = false
    await flushPromises()
    expect(wrapper.find('.point-card__status').text()).toBe('读取失败')
    await push({
      nodeKey: 's1:outlet_temp',
      state: 'ok',
      value: 37.25,
      timestampMs: 1000,
      quality: 'bad',
    })
    expect(wrapper.find('.point-card__status').text()).toBe('陈旧 · 质量不可用')
  })

  /** 验证卡片勾选与历史开关正确触发对应操作。 */
  it('勾选与历史开关转发到原有操作', async () => {
    const update = vi
      .spyOn(collectApi, 'updatePoint')
      .mockResolvedValue({ point: point(), address_check: null })
    const wrapper = await render()
    await selectRow(wrapper, '出口温度')
    expect(wrapper.find('.point-card').classes()).toContain('is-selected')
    expect(wrapper.text()).toContain('已选 1 项')
    await wrapper.find('.point-card [role="switch"]').trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('p1', { archive_enabled: false })
  })

  /** 验证点击卡片名称打开点位详情弹窗。 */
  it('点击名称打开原有详情，完整寻址串仍可查到', async () => {
    vi.spyOn(histories, 'fetchLatestPointArchive').mockResolvedValue(null)
    vi.spyOn(histories, 'fetchPointAggregate').mockResolvedValue({
      items: [],
      interval: '1m',
      aggregate: 'avg',
      timezone: 'UTC',
      is_truncated: false,
    })
    const wrapper = await render()
    await wrapper.find('.point-card__name').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('完整采样时间')
    expect(document.body.textContent).toContain('ns=2;s=Plant1.OutletTemp')
  })

  /** 验证卡片写值入口复用写值弹窗与提交逻辑。 */
  it('卡片写值使用已有弹窗和下发流程', async () => {
    const write = vi.spyOn(collectApi, 'writePoint').mockResolvedValue({
      point_id: 'p1',
      node_key: 's1:outlet_temp',
      is_written: true,
    })
    const wrapper = await render()
    const button = wrapper.get('button[aria-label="写值"]')
    expect(button.find('svg').exists()).toBe(true)
    await button.trigger('click')
    await flushPromises()
    await typeAndSubmit('42')
    expect(write).toHaveBeenCalledWith('p1', 42, expect.any(String))
  })

  /** 验证卡片设置与删除入口分别打开编辑弹窗与确认框。 */
  it('设置入口打开点位表单，删除入口仍先确认', async () => {
    const remove = vi.spyOn(collectApi, 'deletePoint')
    const wrapper = await render()
    await wrapper
      .find('.point-card button[aria-label="点位设置"]')
      .trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('编辑点位')
    bodyButton('取消').click()
    await flushPromises()
    await wrapper
      .find('.point-card button[aria-label="删除点位"]')
      .trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('已归档的历史会保留')
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证只读账号在卡片模式下仅保留详情查看入口。 */
  it('只读账号保留查看入口，但没有勾选、写值与配置操作', async () => {
    signIn(['collect:view'])
    const wrapper = await render()
    const card = wrapper.find('.point-card')
    expect(card.find('input[type="checkbox"]').exists()).toBe(false)
    expect(card.text()).not.toContain('写值')
    expect(card.find('button[aria-label="删除点位"]').exists()).toBe(false)
    expect(card.find('[role="switch"]').attributes('disabled')).toBeDefined()
    expect(card.find('.point-card__name').exists()).toBe(true)
  })
})

/** 点位增删与批量导入后向外发出点位变更事件。 */
describe('点位变更通知', () => {
  /** 验证新建成功、单删、批删与三类导入入口均向外发出 points-changed。 */
  it('新建、单删、批删、CSV 导入、HTTP 映射与 S7 批量建点成功后均触发 points-changed', async () => {
    vi.spyOn(collectApi, 'createPoints')
      .mockRejectedValueOnce(new Error('编码冲突'))
      .mockResolvedValueOnce({
        items: [point({ id: 'p2', code: 'new_pt' })],
        address_checks: [],
      })
    vi.spyOn(collectApi, 'deletePoint').mockResolvedValue(undefined)
    vi.spyOn(collectApi, 'deletePoints').mockResolvedValue(undefined)

    const wrapper = await render([point()])
    const form = wrapper.findComponent(PointFormDialog)
    const draft = {
      code: 'new_pt',
      name: '新点位',
      address: 'ns=2;s=NewPt',
    }
    form.vm.$emit('create', draft)
    await flushPromises()
    expect(wrapper.emitted('points-changed')).toBeUndefined()

    form.vm.$emit('create', draft)
    await flushPromises()
    expect(wrapper.emitted('points-changed')).toHaveLength(1)

    await wrapper.get('button[aria-label="删除点位"]').trigger('click')
    await flushPromises()
    bodyButton('删除').click()
    await flushPromises()
    expect(wrapper.emitted('points-changed')).toHaveLength(2)

    await selectRow(wrapper, '出口温度')
    await clickByText(wrapper, '批量删除')
    await flushPromises()
    bodyButton('删除').click()
    await flushPromises()
    expect(wrapper.emitted('points-changed')).toHaveLength(3)

    wrapper.findComponent(ImportPointsDialog).vm.$emit('imported')
    await flushPromises()
    expect(wrapper.emitted('points-changed')).toHaveLength(4)

    const httpWrapper = await render([point()], {
      protocol: 'http',
      read_mode: 'poll',
    })
    httpWrapper.findComponent(HttpPointMappingDialog).vm.$emit('imported')
    await flushPromises()
    expect(httpWrapper.emitted('points-changed')).toHaveLength(1)

    const s7Wrapper = await render([point()], {
      protocol: 's7',
      read_mode: 'poll',
    })
    s7Wrapper.findComponent(S7DbBatchDialog).vm.$emit('imported')
    await flushPromises()
    expect(s7Wrapper.emitted('points-changed')).toHaveLength(1)
  })
})
