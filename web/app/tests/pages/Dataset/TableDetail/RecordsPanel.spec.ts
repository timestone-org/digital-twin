/**
 * @fileoverview 数据分区面板组件的测试套件，验证数据加载、自动刷新、权限门控、下游过期提示、删除、撤销修正、重算任务与时间筛选行为。
 */
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  CursorPage,
  DatasetColumn,
  DatasetRecomputeJob,
  DatasetRecord,
  DatasetTable,
} from '@dt/contracts'

import { DtDateTimeInput, DtPagination } from '@dt/ui'
import * as dataset from '@/api/dataset'
import { TransportError } from '@/api/client'
import { WORKSPACE_PAGE_KEY } from '@/features/workspace/context'
import RecordsPanel from '@/pages/Dataset/TableDetail/components/RecordsPanel.vue'
import { RECOMPUTE_POLL_MS } from '@/pages/Dataset/TableDetail/scripts/useRecompute'
import type { TopicHandler } from '@/runtime/topicRegistry'
import { useAuthStore } from '@/stores/auth'

const wsConnectionState = ref<'open' | 'closed'>('closed')
const wsTopics = new Map<string, Set<TopicHandler>>()

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({
    isConnected: ref(false),
    connectionState: wsConnectionState,
    isRejected: ref(false),
    rejectedCount: ref(0),
    subscribe(topic: string, handler: TopicHandler) {
      const set = wsTopics.get(topic) ?? new Set<TopicHandler>()
      set.add(handler)
      wsTopics.set(topic, set)
      return () => {
        set.delete(handler)
        if (set.size === 0) wsTopics.delete(topic)
      }
    },
    requestSnapshot: vi.fn(),
    onError: vi.fn(() => () => undefined),
  }),
}))

/** 确认弹窗请求参数结构。 */
interface ConfirmAsk {
  title?: string
  message: string
  confirmText?: string
  danger?: boolean
}

const confirmSpy = vi.fn<(request: ConfirmAsk) => Promise<boolean>>()
const toastSuccess = vi.fn<(message: string) => void>()
const toastInfo = vi.fn<(message: string) => void>()
const toastWarning = vi.fn<(message: string) => void>()
const toastError = vi.fn<(message: string) => void>()

vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({
      success: toastSuccess,
      info: toastInfo,
      warning: toastWarning,
      error: toastError,
    }),
  }
})

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/datasets/t1/records', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

const STAMP = '2026-01-01T00:00:00.000Z' // 测试默认时间戳

/**
 * 构造台账列测试对象。
 * @param over 需要覆盖的列字段
 */
function column(over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: 'c1',
    table_id: 't1',
    key: 'kwh',
    name: '用电量',
    unit: null,
    decimals: null,
    data_type: 'number',
    source: 'point',
    agg: 'avg',
    node_key: 'src1:meter.kwh',
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

// 台账列测试列表
const COLUMNS = [
  column(),
  column({ id: 'c2', key: 'ratio', name: '单耗', source: 'formula' }),
]

/**
 * 构造数据行测试对象。
 * @param over 需要覆盖的数据行字段
 */
function record(over: Partial<DatasetRecord> = {}): DatasetRecord {
  return {
    row_id: 'r1',
    ts: STAMP,
    values: { kwh: 12 },
    overrides: {
      kwh: { value: 12, by: 'u9', by_name: '张工', at: STAMP, reason: null },
    },
    samples: null,
    computed: { ratio: 1 },
    compute_error: null,
    source: 'collect',
    created_by_name: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造游标分页响应对象。
 * @param items 当前页数据行列表
 */
function page(items: DatasetRecord[] = [record()]): CursorPage<DatasetRecord> {
  return { items, next: null, has_more: false }
}

/** 构造台账详情测试对象。 */
function table(): DatasetTable {
  return {
    id: 't1',
    code: 'energy',
    name: '能耗台账',
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 3_600_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 2,
    created_at: STAMP,
    updated_at: STAMP,
    columns: COLUMNS,
  }
}

/**
 * 设置当前测试用户的权限并标记为已登录。
 * @param codes 权限代码列表
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'r1', name: 'ops', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  wsConnectionState.value = 'closed'
  wsTopics.clear()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  localStorage.clear()
  confirmSpy.mockReset().mockResolvedValue(true)
  toastSuccess.mockReset()
  toastInfo.mockReset()
  toastWarning.mockReset()
  toastError.mockReset()
  vi.spyOn(dataset, 'listDatasetRecords').mockResolvedValue(page())
  vi.spyOn(dataset, 'deleteDatasetRecord').mockResolvedValue({
    deleted_row_id: 'r1',
    has_stale_downstream: false,
  })
  vi.spyOn(dataset, 'clearDatasetRecordOverrides').mockResolvedValue({
    record: record({ overrides: null }),
    has_stale_downstream: false,
    cleared: ['kwh'],
  })
  vi.spyOn(dataset, 'startDatasetRecompute').mockResolvedValue(
    recomputeJob({ status: 'running', recomputed: 0 }),
  )
  vi.spyOn(dataset, 'getDatasetRecompute').mockResolvedValue(null)
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/**
 * 按指定权限、列配置和页签激活状态挂载数据分区组件。
 * @param codes 权限代码列表
 * @param columns 台账列配置
 * @param active 当前页签是否处于激活状态
 */
async function render(codes: string[], columns = COLUMNS, active = ref(true)) {
  signIn(codes)
  const wrapper = mount(RecordsPanel, {
    props: { table: table(), columns, busy: false },
    global: {
      stubs: { teleport: true },
      provide: {
        [WORKSPACE_PAGE_KEY]: { key: 'dataset:t1', active, cached: true },
      },
    },
  })
  await flushPromises()
  return wrapper
}

/**
 * 构造公式重算任务状态对象。
 * @param overrides 需要覆盖的任务字段
 */
function recomputeJob(
  overrides: Partial<DatasetRecomputeJob> = {},
): DatasetRecomputeJob {
  return {
    table_id: 't1',
    table_code: 'demo',
    status: 'done',
    since: null,
    until: null,
    recomputed: 12,
    failed: 0,
    is_truncated: false,
    limit: 5000,
    started_at: STAMP,
    updated_at: STAMP,
    finished_at: STAMP,
    error: null,
    message: '已重算 12 行',
    ...overrides,
  }
}

/**
 * 触发重算按钮并推进一次轮询以读取任务终态。
 * @param wrapper 组件挂载包装器
 * @param label 目标按钮文字
 * @param done 轮询返回的任务状态
 */
async function recomputeUntil(
  wrapper: ReturnType<typeof mount>,
  label: string,
  done: DatasetRecomputeJob,
) {
  await button(wrapper, label)?.trigger('click')
  await flushPromises()
  vi.mocked(dataset.getDatasetRecompute).mockResolvedValue(done)
  await vi.advanceTimersByTimeAsync(RECOMPUTE_POLL_MS)
  await flushPromises()
}

/**
 * 按按钮文本查找挂载组件中的按钮。
 * @param wrapper 组件挂载包装器
 * @param text 目标按钮文字
 */
function button(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((one) => one.text().trim() === text)
}

/** 验证初始取数、主动刷新与修正统计提示行为。 */
describe('取数', () => {
  /** 验证定时刷新后展示新采集的记录值。 */
  it('五分钟台账产生新记录后，保持打开的页面会自动显示新值', async () => {
    vi.useFakeTimers()
    const wrapper = await render(['dataset:view'])
    await wrapper.setProps({
      table: { ...table(), collect_interval_ms: 300_000 },
    })
    vi.mocked(dataset.listDatasetRecords).mockResolvedValue(
      page([
        record({
          row_id: 'r2',
          ts: '2026-01-01T00:05:00.000Z',
          values: { kwh: 57.87 },
          overrides: null,
        }),
      ]),
    )
    await vi.advanceTimersByTimeAsync(300_000)
    await flushPromises()
    expect(wrapper.text()).toContain('57.87')
  })

  /** 验证只读权限用户可通过刷新按钮重新拉取记录。 */
  it('回填后只读账号也能主动刷新数据，仍从真实记录列表读取', async () => {
    const wrapper = await render(['dataset:view'])
    const refresh = button(wrapper, '刷新数据')
    expect(refresh).toBeDefined()
    await refresh?.trigger('click')
    await flushPromises()
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)
  })
  /** 验证挂载后按游标方式加载首页数据。 */
  it('挂载就取第一页，按游标不按页码', async () => {
    await render(['dataset:view'])
    expect(dataset.listDatasetRecords).toHaveBeenCalledWith(
      't1',
      { limit: 50 },
      expect.any(AbortSignal),
    )
  })

  /** 验证工具栏展示当前页人工修正总数。 */
  it('本页的修正总数摆在工具条上：角标散在表里数不过来', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('本页有 1 格人工修正')
  })

  /** 验证迁移写入的修正记录单独计数提示。 */
  it('迁移带进来的那一批单列一句，免得以为有人在动数据', async () => {
    vi.mocked(dataset.listDatasetRecords).mockResolvedValue(
      page([
        record({
          overrides: {
            kwh: { value: 1, by: null, by_name: null, at: STAMP, reason: null },
          },
        }),
      ]),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('数据迁移带进来')
  })
})

/** 验证调整每页条数后清空旧游标并重新请求首页。 */
it('数据行更换每页条数后丢弃旧游标，只请求一次首页', async () => {
  const list = vi.mocked(dataset.listDatasetRecords)
  list.mockResolvedValueOnce({ ...page(), next: 'older', has_more: true })
  const wrapper = await render(['dataset:view'])
  await button(wrapper, '下一页')?.trigger('click')
  await flushPromises()
  wrapper.getComponent(DtPagination).vm.$emit('update:size', 100)
  await flushPromises()
  expect(
    list.mock.calls.map(([, query]) => [query?.limit, query?.after]),
  ).toEqual([
    [50, undefined],
    [50, 'older'],
    [100, undefined],
  ])
})

/** 验证自动刷新轮询、暂停恢复与异常处理逻辑。 */
describe('自动刷新', () => {
  beforeEach(() => vi.useFakeTimers())

  /** 验证人工录入或停用状态的台账不触发自动轮询。 */
  it.each([{ collect_mode: 'manual' as const }, { is_enabled: false }])(
    '人工或停用台账不轮询：%j',
    async (overrides) => {
      const wrapper = await render(['dataset:view'])
      await wrapper.setProps({ table: { ...table(), ...overrides } })
      await vi.advanceTimersByTimeAsync(300_000)
      expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(1)
    },
  )

  /** 验证浏览历史页时不自动跳回第一页。 */
  it('查看历史页时保持当前页，不自动跳回最新数据', async () => {
    vi.mocked(dataset.listDatasetRecords).mockResolvedValueOnce({
      ...page(),
      next: 'older',
      has_more: true,
    })
    const wrapper = await render(['dataset:view'])
    await button(wrapper, '下一页')?.trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(wrapper.text()).toContain('第 2 页')
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)
  })

  /** 验证打开录入弹窗期间暂停刷新并在关闭后恢复。 */
  it('编辑弹窗打开期间暂停，关闭后继续按分钟刷新', async () => {
    const wrapper = await render(['dataset:view', 'dataset:record:write'])
    await button(wrapper, '录入数据')?.trigger('click')
    await vi.advanceTimersByTimeAsync(300_000)
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(1)
    await button(wrapper, '取消')?.trigger('click')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)
  })

  /** 验证页面隐藏时暂停轮询并在恢复可见时立即刷新。 */
  it('浏览器隐藏时暂停，重新可见时立即刷新', async () => {
    await render(['dataset:view'])
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(1)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)
  })

  /** 验证页面隐藏时中止进行中的后台请求并在恢复后重新拉取。 */
  it('隐藏时中止在途后台请求，恢复后可以重新读取', async () => {
    const wrapper = await render(['dataset:view'])
    vi.mocked(dataset.listDatasetRecords).mockReturnValueOnce(
      new Promise(() => undefined),
    )
    await vi.advanceTimersByTimeAsync(60_000)
    const signal = vi.mocked(dataset.listDatasetRecords).mock.calls[1]?.[2]
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(signal?.aborted).toBe(true)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(3)
    expect(wrapper.text()).toContain('本页 1 条')
  })

  /** 验证暂停后台刷新不会中止非后台的首次加载请求。 */
  it('暂停后台刷新不会中止人工台账的首次加载', async () => {
    vi.mocked(dataset.listDatasetRecords).mockReturnValueOnce(
      new Promise(() => undefined),
    )
    const wrapper = await render(['dataset:view'])
    await wrapper.setProps({ table: { ...table(), collect_mode: 'manual' } })
    const signal = vi.mocked(dataset.listDatasetRecords).mock.calls[0]?.[2]
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(signal?.aborted).toBe(false)
  })

  /** 验证工作页签失活时暂停刷新并在激活时刷新、卸载时清理定时器。 */
  it('失活的工作页签暂停，回来立即刷新，卸载后释放定时器', async () => {
    const active = ref(true)
    const wrapper = await render(['dataset:view'], COLUMNS, active)
    active.value = false
    await vi.advanceTimersByTimeAsync(300_000)
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(1)
    active.value = true
    await flushPromises()
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  /** 验证慢请求期间不重叠发起轮询且保留当前展示数据。 */
  it('慢请求不重复发送，后台读取期间保留已显示的表格', async () => {
    const wrapper = await render(['dataset:view'])
    vi.mocked(dataset.listDatasetRecords).mockReturnValue(
      new Promise(() => undefined),
    )
    await vi.advanceTimersByTimeAsync(300_000)
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('本页 1 条')
    const signal = vi.mocked(dataset.listDatasetRecords).mock.calls[1]?.[2]
    wrapper.unmount()
    expect(signal?.aborted).toBe(true)
  })

  /** 验证轮询失败展示错误并在后续请求成功后恢复正常。 */
  it('读取失败明确提示，下一次成功读取后恢复', async () => {
    const wrapper = await render(['dataset:view'])
    vi.mocked(dataset.listDatasetRecords).mockRejectedValueOnce(
      new TransportError(503, '台账暂不可用'),
    )
    await vi.advanceTimersByTimeAsync(60_000)
    expect(wrapper.text()).toContain('台账暂不可用')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(wrapper.text()).not.toContain('台账暂不可用')
    expect(wrapper.text()).toContain('本页 1 条')
  })

  /** 验证 WS 变更通知对人工与聚合台账均触发即时刷新，且在线时轮询退避至 5 分钟。 */
  it('WS 在线时收到 dataset_changed 立即刷新人工与聚合台账，且轮询退避至 5 分钟', async () => {
    wsConnectionState.value = 'open'
    const wrapper = await render(['dataset:view'])
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(1)
    expect(wsTopics.has('dataset:t1')).toBe(true)

    await vi.advanceTimersByTimeAsync(120_000)
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(1)

    for (const handler of wsTopics.get('dataset:t1') ?? []) {
      handler({
        items: [
          {
            kind: 'dataset_changed',
            tableCode: 'energy',
            tableId: 't1',
            ts: STAMP,
          },
        ],
      })
    }
    await flushPromises()
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)

    await wrapper.setProps({ table: { ...table(), collect_mode: 'manual' } })
    for (const handler of wsTopics.get('dataset:t1') ?? []) {
      handler({
        items: [
          {
            kind: 'dataset_changed',
            tableCode: 'energy',
            tableId: 't1',
            ts: STAMP,
          },
        ],
      })
    }
    await flushPromises()
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(3)

    wrapper.unmount()
    expect(wsTopics.has('dataset:t1')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})

/** 验证录入、批量撤销与重算入口各自的权限控制。 */
describe('闸 3：三颗写动作各挂各的码', () => {
  /** 验证只读账号隐藏全部写操作入口。 */
  it('只读账号一个写入口都没有', async () => {
    const wrapper = await render(['dataset:view'])
    expect(button(wrapper, '录入数据')).toBeUndefined()
    expect(button(wrapper, '批量撤销修正')).toBeUndefined()
    expect(button(wrapper, '重算公式列')).toBeUndefined()
  })

  /** 验证录入与批量撤销入口分别绑定对应权限。 */
  it('录入要 dataset:record:write，批量撤销要 dataset:override', async () => {
    const write = await render(['dataset:view', 'dataset:record:write'])
    expect(button(write, '录入数据')).toBeDefined()
    expect(button(write, '批量撤销修正')).toBeUndefined()
    const override = await render(['dataset:view', 'dataset:override'])
    expect(button(override, '批量撤销修正')).toBeDefined()
  })

  /** 验证重算按钮需具备回填权限且表内存在公式列。 */
  it('重算与回填同码，且没有公式列就不摆这颗', async () => {
    const wrapper = await render(['dataset:view', 'dataset:backfill'])
    expect(button(wrapper, '重算公式列')).toBeDefined()
    const noFormula = await render(
      ['dataset:view', 'dataset:backfill'],
      [column()],
    )
    expect(button(noFormula, '重算公式列')).toBeUndefined()
  })

  /** 验证无列配置时提示配置数据列并禁用录入按钮。 */
  it('一列都没有时指路去列配置，并把录入按钮禁掉', async () => {
    const wrapper = await render(['dataset:view', 'dataset:record:write'], [])
    expect(wrapper.text()).toContain('尚未配置数据列')
    expect(button(wrapper, '录入数据')?.attributes('disabled')).toBeDefined()
  })
})

/** 验证下游数据过期横幅与重算操作行为。 */
describe('下游过期', () => {
  /** 验证无重算权限时仍展示过期横幅但隐藏立即重算按钮。 */
  it('⚠ 横幅所有人可见，只有「立即重算」挂码', async () => {
    vi.mocked(dataset.deleteDatasetRecord).mockResolvedValue({
      deleted_row_id: 'r1',
      has_stale_downstream: true,
    })
    const wrapper = await render(['dataset:view', 'dataset:record:write'])
    await wrapper.find('[aria-label="删除数据行"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('仍是按旧数据算的')
    expect(button(wrapper, '立即重算')).toBeUndefined()
  })

  /** 验证具备回填权限时展示立即重算按钮。 */
  it('有重算权限的人才看得到那颗按钮', async () => {
    vi.mocked(dataset.deleteDatasetRecord).mockResolvedValue({
      deleted_row_id: 'r1',
      has_stale_downstream: true,
    })
    const wrapper = await render([
      'dataset:view',
      'dataset:record:write',
      'dataset:backfill',
    ])
    await wrapper.find('[aria-label="删除数据行"]').trigger('click')
    await flushPromises()
    expect(button(wrapper, '立即重算')).toBeDefined()
  })

  /** 验证重算完整完成后关闭下游过期横幅。 */
  it('算干净了才放下横幅', async () => {
    vi.useFakeTimers()
    vi.mocked(dataset.deleteDatasetRecord).mockResolvedValue({
      deleted_row_id: 'r1',
      has_stale_downstream: true,
    })
    const wrapper = await render([
      'dataset:view',
      'dataset:record:write',
      'dataset:backfill',
    ])
    await wrapper.find('[aria-label="删除数据行"]').trigger('click')
    await flushPromises()
    await recomputeUntil(wrapper, '立即重算', recomputeJob())
    expect(toastSuccess).toHaveBeenCalledWith('已重算 12 行')
    expect(wrapper.text()).not.toContain('仍是按旧数据算的')
  })

  /** 验证重算被截断时继续保留下游过期横幅。 */
  it('⚠ 触顶那一次不放下横幅：没算完却收起提示等于说已经算好了', async () => {
    vi.useFakeTimers()
    vi.mocked(dataset.deleteDatasetRecord).mockResolvedValue({
      deleted_row_id: 'r1',
      has_stale_downstream: true,
    })
    const wrapper = await render([
      'dataset:view',
      'dataset:record:write',
      'dataset:backfill',
    ])
    await wrapper.find('[aria-label="删除数据行"]').trigger('click')
    await flushPromises()
    await recomputeUntil(
      wrapper,
      '立即重算',
      recomputeJob({ recomputed: 5000, is_truncated: true }),
    )
    expect(toastWarning).toHaveBeenCalled()
    expect(wrapper.text()).toContain('仍是按旧数据算的')
  })
})

/** 验证删除数据行的二次确认与请求参数。 */
describe('删行', () => {
  /** 验证确认后携带行标识与时间戳调用删除接口。 */
  it('二次确认点名是哪一刻的数据，且带上分区键 ts', async () => {
    const wrapper = await render(['dataset:view', 'dataset:record:write'])
    await wrapper.find('[aria-label="删除数据行"]').trigger('click')
    await flushPromises()
    expect(confirmSpy.mock.calls[0]?.[0].danger).toBe(true)
    expect(dataset.deleteDatasetRecord).toHaveBeenCalledWith({
      tableId: 't1',
      rowId: 'r1',
      ts: STAMP,
    })
  })

  /** 验证取消确认时不发起删除请求。 */
  it('点了取消就什么都不发', async () => {
    confirmSpy.mockResolvedValue(false)
    const wrapper = await render(['dataset:view', 'dataset:record:write'])
    await wrapper.find('[aria-label="删除数据行"]').trigger('click')
    await flushPromises()
    expect(dataset.deleteDatasetRecord).not.toHaveBeenCalled()
  })
})

/** 验证撤销单格人工修正的确认文案与回执处理。 */
describe('撤销单格修正', () => {
  /** 验证确认提示不承诺撤销后的具体数值。 */
  it('⚠ 确认里不许承诺撤销后是哪个数——自动值不在任何一个响应里', async () => {
    const wrapper = await render(['dataset:view', 'dataset:override'])
    await wrapper.find('[aria-label="撤销人工修正：用电量"]').trigger('click')
    await flushPromises()
    const asked = confirmSpy.mock.calls[0]?.[0].message ?? ''
    expect(asked).toContain('显示结果可能变化')
    expect(asked).toContain('单元格将留空')
    expect(asked).not.toContain('12')
  })

  /** 验证撤销成功后仅清理目标列并刷新当前页。 */
  it('撤成功后只撤那一列，并原地重取当前页', async () => {
    const wrapper = await render(['dataset:view', 'dataset:override'])
    await wrapper.find('[aria-label="撤销人工修正：用电量"]').trigger('click')
    await flushPromises()
    expect(dataset.clearDatasetRecordOverrides).toHaveBeenCalledWith(
      { tableId: 't1', rowId: 'r1', ts: STAMP },
      ['kwh'],
    )
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(2)
  })

  /** 验证未撤销任何单元格时按提示信息处理而非报错。 */
  it('⚠ 回执里一格都没撤不是失败：那一格早就没有修正了', async () => {
    vi.mocked(dataset.clearDatasetRecordOverrides).mockResolvedValue({
      record: record({ overrides: null }),
      has_stale_downstream: false,
      cleared: [],
    })
    const wrapper = await render(['dataset:view', 'dataset:override'])
    await wrapper.find('[aria-label="撤销人工修正：用电量"]').trigger('click')
    await flushPromises()
    expect(toastInfo).toHaveBeenCalledWith('当前单元格已无人工修正记录')
    expect(toastError).not.toHaveBeenCalled()
  })
})

/** 验证异步公式重算任务的启动、轮询、恢复与清理行为。 */
describe('重算是后台任务', () => {
  const ALL = ['dataset:view', 'dataset:record:write', 'dataset:backfill']

  beforeEach(() => vi.useFakeTimers())

  /** 验证重算运行期间禁用写操作并在完成后恢复。 */
  it('跑的时候按钮写「重算中」、写动作一并禁用；读到终态才放开', async () => {
    const wrapper = await render(ALL)
    await button(wrapper, '重算公式列')?.trigger('click')
    await flushPromises()

    expect(button(wrapper, '重算中')?.attributes('disabled')).toBeDefined()
    expect(button(wrapper, '录入数据')?.attributes('disabled')).toBeDefined()
    expect(toastSuccess).not.toHaveBeenCalled()

    vi.mocked(dataset.getDatasetRecompute).mockResolvedValue(recomputeJob())
    await vi.advanceTimersByTimeAsync(RECOMPUTE_POLL_MS)
    await flushPromises()

    expect(toastSuccess).toHaveBeenCalledWith('已重算 12 行')
    expect(button(wrapper, '重算公式列')).toBeDefined()
    expect(button(wrapper, '录入数据')?.attributes('disabled')).toBeUndefined()
  })

  /** 验证任务仍在运行时继续轮询而不提前提示完成。 */
  it('还在跑就接着轮询，不提前报回执', async () => {
    const wrapper = await render(ALL)
    await recomputeUntil(
      wrapper,
      '重算公式列',
      recomputeJob({ status: 'running', recomputed: 0 }),
    )

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(button(wrapper, '重算中')).toBeDefined()
  })

  /** 验证任务失败时提示失败原因并保留过期横幅。 */
  it('任务失败报原因，且不放下「下游过期」的横幅', async () => {
    vi.mocked(dataset.deleteDatasetRecord).mockResolvedValue({
      deleted_row_id: 'r1',
      has_stale_downstream: true,
    })
    const wrapper = await render(ALL)
    await wrapper.find('[aria-label="删除数据行"]').trigger('click')
    await flushPromises()

    await recomputeUntil(
      wrapper,
      '立即重算',
      recomputeJob({
        status: 'failed',
        recomputed: 0,
        error: '这张台账已被删除，重算中止',
        message: '重算失败：这张台账已被删除，重算中止',
      }),
    )

    expect(toastError).toHaveBeenCalledWith(
      '重算失败：这张台账已被删除，重算中止',
    )
    expect(wrapper.text()).toContain('仍是按旧数据算的')
  })

  /** 验证轮询接口异常时不弹错误提示并维持进行中状态。 */
  it('读进度失败不弹吐司，按钮保持「重算中」直到读到终态', async () => {
    const wrapper = await render(ALL)
    await button(wrapper, '重算公式列')?.trigger('click')
    await flushPromises()
    vi.mocked(dataset.getDatasetRecompute).mockRejectedValue(
      new TransportError(503, '缓存暂不可用'),
    )
    await vi.advanceTimersByTimeAsync(RECOMPUTE_POLL_MS)
    await flushPromises()

    expect(toastError).not.toHaveBeenCalled()
    expect(button(wrapper, '重算中')).toBeDefined()
  })

  /** 验证挂载时自动接管刷新前已启动的重算任务。 */
  it('刷新页面之前起的重算，挂载时接上', async () => {
    vi.mocked(dataset.getDatasetRecompute).mockResolvedValue(
      recomputeJob({ status: 'running', recomputed: 0 }),
    )
    const wrapper = await render(ALL)

    expect(button(wrapper, '重算中')).toBeDefined()
  })

  /** 验证启动重算失败时提示错误并恢复按钮状态。 */
  it('起不来就报错并放开按钮', async () => {
    vi.mocked(dataset.startDatasetRecompute).mockRejectedValue(
      new TransportError(409, '正在回填或重算'),
    )
    const wrapper = await render(ALL)
    await button(wrapper, '重算公式列')?.trigger('click')
    await flushPromises()

    expect(toastError).toHaveBeenCalled()
    expect(button(wrapper, '重算公式列')).toBeDefined()
  })

  /** 验证组件卸载后停止继续轮询任务进度。 */
  it('卸载之后不再轮询', async () => {
    const wrapper = await render(ALL)
    await button(wrapper, '重算公式列')?.trigger('click')
    await flushPromises()
    const before = vi.mocked(dataset.getDatasetRecompute).mock.calls.length

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(RECOMPUTE_POLL_MS * 3)

    expect(vi.mocked(dataset.getDatasetRecompute).mock.calls.length).toBe(
      before,
    )
  })
})

/** 验证时间范围筛选表单的校验、查询与清空行为。 */
describe('时间范围筛选', () => {
  /** 验证起止时间合法时携带范围重载首页，倒挂时拦截并支持清空恢复。 */
  it('填写起止时间后携带 since/until 重新取首页，倒挂时拦在前端，清空后恢复全量查询', async () => {
    const list = vi.mocked(dataset.listDatasetRecords)
    const wrapper = await render(['dataset:view'])
    const inputs = wrapper.findAllComponents(DtDateTimeInput)
    const sinceInput = inputs[0]
    const untilInput = inputs[1]
    expect(sinceInput).toBeDefined()
    expect(untilInput).toBeDefined()

    sinceInput?.vm.$emit('update:modelValue', '2026-01-02T00:00:00.000Z')
    untilInput?.vm.$emit('update:modelValue', '2026-01-01T00:00:00.000Z')
    await flushPromises()
    await wrapper.get('[data-test="records-range-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-test="records-range-error"]').text()).toContain(
      '起始时间不能晚于结束时间',
    )
    expect(list).toHaveBeenCalledTimes(1)

    sinceInput?.vm.$emit('update:modelValue', '2026-01-01T00:00:00.000Z')
    untilInput?.vm.$emit('update:modelValue', '2026-01-02T00:00:00.000Z')
    await flushPromises()
    await wrapper.get('[data-test="records-range-form"]').trigger('submit')
    await flushPromises()
    expect(list).toHaveBeenLastCalledWith(
      't1',
      {
        limit: 50,
        since: '2026-01-01T00:00:00.000Z',
        until: '2026-01-02T00:00:00.000Z',
      },
      expect.any(AbortSignal),
    )

    await wrapper.get('[data-test="records-range-clear"]').trigger('click')
    await flushPromises()
    expect(list).toHaveBeenLastCalledWith(
      't1',
      { limit: 50 },
      expect.any(AbortSignal),
    )
  })
})
