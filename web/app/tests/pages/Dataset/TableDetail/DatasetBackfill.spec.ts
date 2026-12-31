/**
 * @fileoverview 台账历史回填、详情竞态、列与公式弹窗校验以及防重操作锁的功能契约测试。
 */
import { defineComponent, effectScope, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  type VueWrapper,
} from '@vue/test-utils'
import type {
  DatasetBackfillJob,
  DatasetColumn,
  DatasetFormulaCatalog,
  DatasetFormulaDef,
  DatasetFormulaDefWithUsages,
  DatasetFormulaValidation,
  DatasetOverrideBulkClear,
  DatasetRecomputeJob,
  DatasetTable,
  DatasetTableSummary,
} from '@dt/contracts'
import { DtButton, DtModal, DtNumberInput, useToast } from '@dt/ui'
import * as collect from '@/api/collect'
import * as dataset from '@/api/dataset'
import * as formulas from '@/api/datasetFormulas'
import { BizError, TransportError } from '@/api/client'
import ColumnFormDialog from '@/pages/Dataset/TableDetail/components/ColumnFormDialog.vue'
import DatasetBackfill from '@/pages/Dataset/TableDetail/components/DatasetBackfill.vue'
import OverrideBulkDialog from '@/pages/Dataset/TableDetail/components/OverrideBulkDialog.vue'
import {
  useRecompute,
  type RecomputeTask,
} from '@/pages/Dataset/TableDetail/scripts/useRecompute'
import { useTableDetail } from '@/pages/Dataset/TableDetail/scripts/useTableDetail'
import FormulaParamRows from '@/pages/Dataset/Formulas/components/FormulaParamRows.vue'
import type { ParamDraft } from '@/pages/Dataset/Formulas/scripts/formulaForm'
import {
  useFormulaOps,
  type FormulaOps,
} from '@/pages/Dataset/Formulas/scripts/useFormulaOps'
import {
  useTableOps,
  type TableOps,
} from '@/pages/Dataset/Tables/scripts/useTableOps'
import { useAuthStore } from '@/stores/auth'

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }))
vi.mock('@dt/ui', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@dt/ui')),
  useConfirm: () => ({ ask: confirm }),
}))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳
/**
 * 构造台账表定义测试数据。
 * @param over 需要覆盖的台账表字段
 */
function table(over: Partial<DatasetTable> = {}): DatasetTable {
  return {
    id: 't1',
    code: 'energy',
    name: '能耗台账',
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 3600000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    columns: [],
    ...over,
  }
}
/**
 * 构造历史回填任务状态测试数据。
 * @param over 需要覆盖的任务状态字段
 */
function job(over: Partial<DatasetBackfillJob> = {}): DatasetBackfillJob {
  return {
    table_id: 't1',
    table_code: 'energy',
    status: 'running',
    interval_ms: 3600000,
    since: STAMP,
    until: '2026-01-02T00:00:00.000Z',
    requested_since: STAMP,
    requested_until: '2026-01-02T00:00:00.000Z',
    is_clamped: false,
    fast_path: 'raw',
    total_buckets: 25,
    done_buckets: 3,
    written_rows: 3,
    recomputed: 0,
    recompute_failed: 0,
    is_recompute_truncated: false,
    cursor: null,
    started_at: STAMP,
    updated_at: STAMP,
    finished_at: null,
    error: null,
    message: '',
    notes: [],
    ...over,
  }
}
/**
 * 为当前会话写入指定权限集合的登录状态。
 * @param codes 赋予测试用户的权限码列表
 */
function signIn(codes = ['dataset:view', 'dataset:backfill']): void {
  useAuthStore().user = {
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
  useAuthStore().accessToken = 'test-token'
}
/** 创建可手动触发完成或失败的延迟任务对象。 */
function deferred<T>() {
  /** 默认的未初始化完成占位回调。 */
  let resolve: (value: T) => void = () => {
    throw new Error('promise not initialized')
  }
  /** 默认的未初始化失败占位回调。 */
  let reject: (reason?: unknown) => void = () => {
    throw new Error('promise not initialized')
  }
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
/**
 * 以指定台账配置与权限挂载历史回填组件。
 * @param over 需要覆盖的台账表字段
 * @param codes 测试用户持有的权限码列表
 */
async function render(over: Partial<DatasetTable> = {}, codes?: string[]) {
  signIn(codes)
  const wrapper = mount(DatasetBackfill, {
    props: { table: table(over) },
    global: { stubs: { teleport: true } },
  })
  await flushPromises()
  return wrapper
}
/**
 * 点击回填进度按钮并等待弹窗状态同步。
 * @param wrapper 组件包装器
 */
async function open(wrapper: VueWrapper): Promise<void> {
  const button = wrapper
    .findAll('button')
    .find((item) => item.text() === '回填进度')
  if (!button) throw new Error('missing progress button')
  await button.trigger('click')
  await flushPromises()
}
/**
 * 填写回填起始与结束时间输入框。
 * @param wrapper 组件包装器
 * @param since 起始时间字符串
 * @param until 结束时间字符串
 */
async function fillRange(
  wrapper: VueWrapper,
  since = '2026-01-01T00:00',
  until = '2026-01-02T00:00',
): Promise<void> {
  const inputs = wrapper.findAll('input[type="datetime-local"]')
  if (!inputs[0] || !inputs[1]) throw new Error('missing period fields')
  await inputs[0].setValue(since)
  await inputs[1].setValue(until)
}
beforeEach(() => {
  setActivePinia(createPinia())
  confirm.mockReset().mockResolvedValue(true)
  vi.spyOn(dataset, 'getDatasetBackfill').mockResolvedValue(null)
  vi.spyOn(dataset, 'startDatasetBackfill').mockResolvedValue(job())
  vi.spyOn(dataset, 'cancelDatasetBackfill').mockResolvedValue(job())
})
enableAutoUnmount(afterEach)
afterEach(() => {
  useToast().clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** 校验历史回填入口权限、确认交互与状态回执展示。 */
describe('入口、确认与实际回执', () => {
  /** 验证无回填权限用户仅可查看状态且不可见写控件。 */
  it('读者与仅 manage 账号可看状态，写控件不在 DOM', async () => {
    const wrapper = await render({}, ['dataset:view', 'dataset:manage'])
    await open(wrapper)
    expect(wrapper.find('[data-test="backfill-open"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="backfill-start"]').exists()).toBe(false)
    expect(wrapper.find('input').exists()).toBe(false)
  })
  /** 验证手动台账不显示回填入口且不请求状态，停用汇总台账仍可回填。 */
  it('手动台账不可启动且不发 GET；停用的汇总台账仍可回填', async () => {
    const manual = await render({ collect_mode: 'manual' })
    expect(manual.text()).not.toContain('回填')
    expect(dataset.getDatasetBackfill).not.toHaveBeenCalled()
    manual.unmount()
    const aggregate = await render({ is_enabled: false })
    expect(aggregate.find('[data-test="backfill-open"]').exists()).toBe(true)
  })
  /** 验证空时间范围与反向时间范围禁止提交回填。 */
  it('空范围或反向范围不能提交', async () => {
    const wrapper = await render()
    await open(wrapper)
    expect(
      wrapper.get('[data-test="backfill-start"]').attributes('disabled'),
    ).toBeDefined()
    await fillRange(wrapper, '2026-01-03T00:00', '2026-01-01T00:00')
    expect(
      wrapper.get('[data-test="backfill-start"]').attributes('disabled'),
    ).toBeDefined()
    expect(dataset.startDatasetBackfill).not.toHaveBeenCalled()
  })
  /** 验证每次发起回填均需确认，提交后展示实际进度与时间范围。 */
  it('拒绝确认不写，下一次开始仍逐次确认，提交 UTC 并显示实际范围', async () => {
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    confirm.mockResolvedValueOnce(false)
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await flushPromises()
    expect(dataset.startDatasetBackfill).not.toHaveBeenCalled()
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await flushPromises()
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(dataset.startDatasetBackfill).toHaveBeenCalledWith('t1', {
      since: new Date('2026-01-01T00:00').toISOString(),
      until: new Date('2026-01-02T00:00').toISOString(),
    })
    expect(wrapper.text()).toContain('桶进度 3 / 25')
    expect(wrapper.text()).toContain('实际范围')
  })
  /** 验证确认过程中防止重复触发且权限收回后中止启动。 */
  it('等待确认时重复点击不会并发启动，权限变更后不派发', async () => {
    const pending = deferred<boolean>()
    confirm.mockReturnValueOnce(pending.promise)
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    expect(confirm).toHaveBeenCalledTimes(1)
    signIn(['dataset:view'])
    pending.resolve(true)
    await flushPromises()
    expect(dataset.startDatasetBackfill).not.toHaveBeenCalled()
  })
  /** 验证取消回填需确认且以实际状态为准展示终态。 */
  it('取消需确认，DELETE 返回 running 时不能冒充已取消', async () => {
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(job())
    const wrapper = await render()
    await open(wrapper)
    confirm.mockResolvedValueOnce(false)
    await wrapper.get('[data-test="backfill-cancel"]').trigger('click')
    await flushPromises()
    expect(dataset.cancelDatasetBackfill).not.toHaveBeenCalled()
    await wrapper.get('[data-test="backfill-cancel"]').trigger('click')
    await flushPromises()
    expect(dataset.cancelDatasetBackfill).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('等待后台实际终态')
    expect(wrapper.text()).not.toContain('任务已取消')
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(
      job({ status: 'cancelled' }),
    )
    await wrapper.get('[data-test="backfill-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('任务已取消，已经写入的历史桶保留')
  })
  /** 验证完成、失败、范围裁剪与未完成重算信息准确呈现。 */
  it('完成、失败、裁剪和未完成重算逐项展示，不假报完整成功', async () => {
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(
      job({
        status: 'done',
        is_clamped: true,
        is_recompute_truncated: true,
        recompute_failed: 1,
        notes: ['已裁剪历史范围'],
        finished_at: STAMP,
      }),
    )
    const wrapper = await render()
    await open(wrapper)
    expect(wrapper.text()).toContain('回填完成')
    expect(wrapper.text()).toContain('后续公式重算未全部完成')
    expect(wrapper.text()).toContain('已裁剪历史范围')
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(
      job({ status: 'failed', error: 'history unavailable' }),
    )
    await wrapper.get('[data-test="backfill-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('回填失败')
    expect(wrapper.text()).toContain('history unavailable')
  })
})

/** 校验回填任务的状态恢复、并发排他与请求竞态处理。 */
describe('恢复、排他与竞态', () => {
  /** 验证等待确认期间弹窗阻止关闭且切换台账后不再发送启动请求。 */
  it('确认期间弹窗阻止关闭，切换台账后不派发旧开始请求', async () => {
    const pending = deferred<boolean>()
    confirm.mockReturnValueOnce(pending.promise)
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(
      wrapper.get('button[aria-label="关闭"]').attributes('disabled'),
    ).toBeDefined()
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    expect(wrapper.getComponent(DtModal).props('modelValue')).toBe(true)
    pending.resolve(false)
    await flushPromises()
    expect(dataset.startDatasetBackfill).not.toHaveBeenCalled()
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)
    const next = deferred<boolean>()
    confirm.mockReturnValueOnce(next.promise)
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await wrapper.setProps({ table: table({ id: 't2' }) })
    next.resolve(true)
    await flushPromises()
    expect(dataset.startDatasetBackfill).not.toHaveBeenCalled()
    expect(dataset.getDatasetBackfill).toHaveBeenLastCalledWith(
      't2',
      expect.any(AbortSignal),
    )
  })

  /** 验证切换台账后丢弃旧表写响应并重新读取新表状态。 */
  it('换表后迟到写回执不覆盖新表，结束旧写后恢复新表实际 GET', async () => {
    const pending = deferred<DatasetBackfillJob>()
    vi.mocked(dataset.startDatasetBackfill).mockReturnValueOnce(pending.promise)
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await flushPromises()
    await wrapper.setProps({ table: table({ id: 't2' }) })
    pending.resolve(job())
    await flushPromises()
    await open(wrapper)
    expect(wrapper.text()).not.toContain('桶进度 3 / 25')
    expect(dataset.getDatasetBackfill).toHaveBeenLastCalledWith(
      't2',
      expect.any(AbortSignal),
    )
  })

  /** 验证弹窗关闭或组件卸载时停止轮询并中止未完成读取。 */
  it('运行中关闭停止轮询，重开后继续；卸载也停止并取消 GET', async () => {
    vi.useFakeTimers()
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(job())
    const wrapper = await render()
    await open(wrapper)
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    await flushPromises()
    const calls = vi.mocked(dataset.getDatasetBackfill).mock.calls.length
    await vi.advanceTimersByTimeAsync(10000)
    expect(dataset.getDatasetBackfill).toHaveBeenCalledTimes(calls)
    await open(wrapper)
    const signal = vi.mocked(dataset.getDatasetBackfill).mock.calls.at(-1)?.[1]
    wrapper.unmount()
    expect(signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(dataset.cancelDatasetBackfill).not.toHaveBeenCalled()
  })

  /** 验证已有运行中任务冲突时仅刷新实际状态而不重试启动。 */
  it('409 只 GET 实际任务，不重试 POST', async () => {
    vi.mocked(dataset.startDatasetBackfill).mockRejectedValue(
      new BizError(41231, 'active', 409, 'trace'),
    )
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(job())
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await flushPromises()
    expect(dataset.startDatasetBackfill).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('已有任务正在执行')
    expect(wrapper.text()).toContain('桶进度 3 / 25')
  })

  /** 验证区分普通冲突与回填占用错误并在取消遇终态时回读最新状态。 */
  it('其他 409 不冒充已有回填，取消时 41232 才读取实际终态', async () => {
    vi.mocked(dataset.startDatasetBackfill).mockRejectedValue(
      new BizError(40901, 'different request', 409, 'trace'),
    )
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('different request')
    expect(wrapper.text()).not.toContain('已有任务正在执行')
    expect(dataset.getDatasetBackfill).toHaveBeenCalledTimes(2)
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(job())
    await wrapper.get('[data-test="backfill-refresh"]').trigger('click')
    await flushPromises()
    vi.mocked(dataset.cancelDatasetBackfill).mockRejectedValue(
      new BizError(41232, 'not running', 404, 'trace'),
    )
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(
      job({ status: 'done' }),
    )
    await wrapper.get('[data-test="backfill-cancel"]').trigger('click')
    await flushPromises()
    expect(dataset.cancelDatasetBackfill).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('任务已不在运行')
    expect(wrapper.text()).toContain('回填完成')
  })
  /**
   * 验证写请求结果未知时禁用重复开始，直至手动刷新恢复。
   * @param error 模拟的请求失败异常
   */
  it.each([
    new TransportError(0, 'timeout'),
    new BizError(503, 'unavailable', 503, 'trace'),
  ])('写结果未知时禁再开始，手动 GET 后才恢复：%s', async (error) => {
    vi.mocked(dataset.startDatasetBackfill).mockRejectedValue(error)
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('操作状态未确认')
    expect(
      wrapper.get('[data-test="backfill-start"]').attributes('disabled'),
    ).toBeDefined()
    expect(dataset.getDatasetBackfill).toHaveBeenCalledTimes(2)
    expect(dataset.startDatasetBackfill).toHaveBeenCalledTimes(1)
    await wrapper.get('[data-test="backfill-refresh"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.get('[data-test="backfill-start"]').attributes('disabled'),
    ).toBeUndefined()
  })
  /** 验证状态读取失败时保留上次状态并禁用写入操作。 */
  it('GET 失败保留最后回执并锁写，不当成没有任务', async () => {
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(
      job({ status: 'done' }),
    )
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    vi.mocked(dataset.getDatasetBackfill).mockRejectedValue(
      new TransportError(503, 'offline'),
    )
    await wrapper.get('[data-test="backfill-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('回填完成')
    expect(wrapper.text()).toContain('进度读取失败')
    expect(
      wrapper.get('[data-test="backfill-start"]').attributes('disabled'),
    ).toBeDefined()
  })
  /** 验证关闭弹窗不取消任务且重新打开可恢复最新进度。 */
  it('关闭不取消任务，重新打开 GET 恢复实际状态', async () => {
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(job())
    const wrapper = await render()
    await open(wrapper)
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    await flushPromises()
    expect(dataset.cancelDatasetBackfill).not.toHaveBeenCalled()
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(
      job({ status: 'done' }),
    )
    await open(wrapper)
    expect(wrapper.text()).toContain('回填完成')
    expect(dataset.startDatasetBackfill).not.toHaveBeenCalled()
  })
  /** 验证切换台账时中止并丢弃旧表的迟到查询结果。 */
  it('换表及同表重开舍弃迟到 GET 回执，并中止旧读取', async () => {
    const slow = deferred<DatasetBackfillJob | null>()
    const wrapper = await render()
    vi.mocked(dataset.getDatasetBackfill).mockReturnValueOnce(slow.promise)
    const click = wrapper.get('[data-test="backfill-open"]').trigger('click')
    await click
    const signal = vi.mocked(dataset.getDatasetBackfill).mock.calls.at(-1)?.[1]
    await wrapper.setProps({ table: table({ id: 't2', name: '第二张' }) })
    await flushPromises()
    expect(signal?.aborted).toBe(true)
    slow.resolve(job())
    await flushPromises()
    await open(wrapper)
    expect(wrapper.text()).not.toContain('桶进度 3 / 25')
  })
  /** 验证弹窗关闭时对运行中任务提示状态可能陈旧并展示可读周期。 */
  it('⚠ 关着弹窗时运行中的状态标成可能陈旧，周期用人话', async () => {
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(
      job({ interval_ms: 86_400_000 }),
    )
    const wrapper = await render()
    expect(wrapper.text()).toContain('正在回填')
    expect(wrapper.text()).toContain('打开进度查看最新')
    await open(wrapper)
    expect(wrapper.text()).toContain('周期 1 天')
  })
  /** 验证遇到未知任务状态时回退展示原始状态码。 */
  it('认不出的状态显示原始代码，不渲染成空标签', async () => {
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue({
      ...job(),
      status: 'paused' as never,
    })
    const wrapper = await render()
    expect(wrapper.text()).toContain('paused')
  })
  /** 验证仅在弹窗打开且任务运行中时轮询并在终态或卸载后停止。 */
  it('只在打开且 running 时轮询，终态、关闭及卸载停止定时器', async () => {
    vi.useFakeTimers()
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(job())
    const wrapper = await render()
    await open(wrapper)
    vi.mocked(dataset.getDatasetBackfill).mockResolvedValue(
      job({ status: 'done' }),
    )
    await vi.advanceTimersByTimeAsync(2000)
    await flushPromises()
    expect(wrapper.text()).toContain('回填完成')
    const calls = vi.mocked(dataset.getDatasetBackfill).mock.calls.length
    await vi.advanceTimersByTimeAsync(10000)
    expect(dataset.getDatasetBackfill).toHaveBeenCalledTimes(calls)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

/**
 * 构造台账列测试数据。
 * @param over 需要覆盖的列字段
 */
function sampleColumn(over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: 'c1',
    table_id: 't1',
    key: 'kwh',
    name: '用电量',
    unit: 'kWh',
    decimals: 2,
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

/**
 * 构造台账摘要测试数据。
 * @param over 需要覆盖的摘要字段
 */
function sampleSummary(
  over: Partial<DatasetTableSummary> = {},
): DatasetTableSummary {
  return {
    id: 't1',
    code: 'energy',
    name: '能耗台账',
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 3600000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 1,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造库公式定义测试数据。
 * @param over 需要覆盖的公式字段
 */
function sampleFormula(
  over: Partial<DatasetFormulaDef> = {},
): DatasetFormulaDef {
  return {
    id: 'f1',
    code: 'coal',
    name: '折标煤',
    category: 'energy',
    expression: '{kwh} * 0.1229',
    params: [],
    description: null,
    is_builtin: false,
    is_enabled: true,
    signature: '@coal(kwh)',
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

// 空白公式目录测试夹具
const EMPTY_CATALOG: DatasetFormulaCatalog = {
  categories: [],
  functions: [],
  operators: [],
  window_units: [],
  rules: [],
  columns: [],
  tables: [],
  library: [],
}

/** 校验台账详情与公式重算在跨台账切换与卸载时的竞态隔离。 */
describe('台账详情与重算跨表竞态隔离', () => {
  /** 验证整页加载取消在途列请求且作用域销毁时中止未完成请求。 */
  it('切换台账整页加载会取消在途列刷新，作用域卸载同步中止全部在途请求', async () => {
    const colPending = deferred<DatasetColumn[]>()
    let colSignal: AbortSignal | undefined
    vi.spyOn(dataset, 'listDatasetColumns').mockImplementationOnce(
      (_id, signal) => {
        colSignal = signal
        return colPending.promise
      },
    )
    vi.spyOn(dataset, 'getDatasetTable').mockResolvedValue(
      table({ id: 't2', columns: [] }),
    )
    const scope = effectScope()
    const currentId = ref('t1')
    const detail = scope.run(() => useTableDetail(() => currentId.value))
    if (detail === undefined) throw new Error('missing table detail')

    const reloadPromise = detail.reloadColumns()
    expect(colSignal?.aborted).toBe(false)
    currentId.value = 't2'
    await detail.load()
    expect(colSignal?.aborted).toBe(true)
    colPending.resolve([sampleColumn({ id: 'stale', key: 'stale' })])
    await reloadPromise
    expect(detail.columns.value).toEqual([])

    const disposePending = deferred<DatasetColumn[]>()
    let disposeSignal: AbortSignal | undefined
    vi.mocked(dataset.listDatasetColumns).mockImplementationOnce(
      (_id, signal) => {
        disposeSignal = signal
        return disposePending.promise
      },
    )
    const pendingOnDispose = detail.reloadColumns()
    scope.stop()
    expect(disposeSignal?.aborted).toBe(true)
    disposePending.resolve([sampleColumn({ id: 'late', key: 'late' })])
    await pendingOnDispose
    expect(detail.columns.value).toEqual([])
  })

  /** 验证台账切换后旧台账重算启动失败不会清除新台账运行态或弹出误报。 */
  it('切换台账后旧台账重算启动失败不污染新台账运行状态与错误提示', async () => {
    const runningB: DatasetRecomputeJob = {
      table_id: 't2',
      table_code: 'water',
      status: 'running',
      since: null,
      until: null,
      recomputed: 0,
      failed: 0,
      is_truncated: false,
      limit: 5000,
      started_at: STAMP,
      updated_at: STAMP,
      finished_at: null,
      error: null,
      message: '',
    }
    vi.spyOn(dataset, 'getDatasetRecompute').mockImplementation((id) =>
      Promise.resolve(id === 't2' ? runningB : null),
    )
    const startPending = deferred<DatasetRecomputeJob>()
    vi.spyOn(dataset, 'startDatasetRecompute').mockReturnValueOnce(
      startPending.promise,
    )
    const tableId = ref('t1')
    const onStartFailed = vi.fn()
    const onFinished = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    let task: RecomputeTask | undefined
    const Host = defineComponent({
      setup() {
        task = useRecompute(() => tableId.value, { onStartFailed, onFinished })
        return () => null
      },
    })
    const wrapper = mount(Host)
    await flushPromises()
    if (task === undefined) throw new Error('missing recompute task')

    const startPromise = task.start()
    tableId.value = 't2'
    await flushPromises()
    expect(task.running.value).toBe(true)

    startPending.reject(new Error('台账 A 启动失败'))
    await startPromise
    await flushPromises()
    expect(onStartFailed).not.toHaveBeenCalled()
    expect(task.running.value).toBe(true)
    wrapper.unmount()
  })
})

/** 校验列配置弹窗的公式提交门禁与小数位整数精度限制。 */
describe('列配置弹窗提交守卫与小数位精度', () => {
  /** 验证公式未通过校验时表单回车提交被拦截且小数位仅接收整数。 */
  it('非法公式回车提交被拦截，小数位仅允许整数', async () => {
    vi.spyOn(dataset, 'getDatasetFormulaCatalog').mockResolvedValue(
      EMPTY_CATALOG,
    )
    const invalidFormula: DatasetFormulaValidation = {
      is_ok: false,
      error: '缺少右括号',
      deps: null,
      notation: null,
      notation_text: '',
    }
    vi.spyOn(dataset, 'validateDatasetFormula').mockResolvedValue(
      invalidFormula,
    )
    vi.spyOn(dataset, 'updateDatasetColumn').mockResolvedValue(sampleColumn())
    vi.spyOn(collect, 'listPoints').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    vi.spyOn(collect, 'getSource').mockRejectedValue(new Error('skip'))

    const wrapper = mount(ColumnFormDialog, {
      props: {
        modelValue: true,
        tableId: 't1',
        column: sampleColumn({ source: 'formula', formula: '{a}+' }),
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(dataset.updateDatasetColumn).not.toHaveBeenCalled()

    const decimals = wrapper.getComponent(DtNumberInput)
    expect(decimals.props('range')).toEqual({ min: 0, max: 10, precision: 0 })
    const numInput = decimals.get<HTMLInputElement>('input')
    await numInput.setValue('2.6')
    await numInput.trigger('change')
    await flushPromises()
    const updatedDecimals = wrapper.getComponent(DtNumberInput)
    expect(updatedDecimals.props('modelValue')).toBe(3)
    expect(updatedDecimals.get<HTMLInputElement>('input').element.value).toBe(
      '3',
    )
    wrapper.unmount()
  })
})

/** 校验公式形参默认值编辑小数时保留未完成的小数点并在失焦时规范化。 */
describe('公式形参默认值小数编辑', () => {
  /** 验证退格修改小数时不吞掉小数点，失焦后按数值收敛。 */
  it('将 1.5 退格改为 1.2 时保留小数点，失焦后按数值规范化', async () => {
    const params = ref<ParamDraft[]>([
      {
        rowId: 'p1',
        name: '系数',
        kind: 'value',
        label: '',
        hint: '',
        default: 1.5,
      },
    ])
    const Host = defineComponent({
      components: { FormulaParamRows },
      setup() {
        return { params }
      },
      template:
        '<FormulaParamRows :params="params" error="" :disabled="false" @update="params = $event" />',
    })
    const wrapper = mount(Host)
    const defaultInput = wrapper.get<HTMLInputElement>(
      'input[aria-label="形参默认值"]',
    )
    expect(defaultInput.element.value).toBe('1.5')

    await defaultInput.setValue('1.')
    await flushPromises()
    expect(defaultInput.element.value).toBe('1.')

    await defaultInput.setValue('1.2')
    await flushPromises()
    expect(defaultInput.element.value).toBe('1.2')
    expect(params.value[0]?.default).toBe(1.2)

    await defaultInput.setValue('1.')
    await flushPromises()
    await defaultInput.trigger('blur')
    await flushPromises()
    expect(defaultInput.element.value).toBe('1')
    expect(params.value[0]?.default).toBe(1)
    wrapper.unmount()
  })
})

/** 校验批量撤销弹窗忙碌防关窗及台账与公式写操作的防重锁。 */
describe('忙碌关窗拦截与删除停用恢复防重锁', () => {
  /** 验证批量撤销提交期间阻止关闭弹窗并禁用页脚关闭按钮。 */
  it('OverrideBulkDialog 提交期间阻止关闭并禁用页脚关闭按钮', async () => {
    const pending = deferred<DatasetOverrideBulkClear>()
    vi.spyOn(dataset, 'clearDatasetOverridesInRange').mockReturnValueOnce(
      pending.promise,
    )
    const wrapper = mount(OverrideBulkDialog, {
      props: {
        modelValue: true,
        tableId: 't1',
        columns: [sampleColumn({ source: 'point' })],
        range: { since: '', until: '' },
        badgedKeys: ['kwh'],
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    const submitBtn = wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text() === '撤销修正')
    await submitBtn?.trigger('click')
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    const closeFooter = wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text() === '关闭')
    expect(closeFooter?.props('disabled')).toBe(true)
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    pending.resolve({
      cleared_rows: 1,
      cleared_cells: 1,
      recomputed: 0,
      failed: 0,
      is_truncated: false,
      limit: 5000,
    })
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)
    expect(
      wrapper
        .findAllComponents(DtButton)
        .find((btn) => btn.text() === '关闭')
        ?.props('disabled'),
    ).toBe(false)
    wrapper.unmount()
  })

  /** 验证台账与公式在确认及请求在途期间忽略同项重复写操作。 */
  it('useTableOps 与 useFormulaOps 在删除、停用和恢复在途时拦截同项重复调用', async () => {
    const reload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    let tableOps: TableOps | undefined
    let formulaOps: FormulaOps | undefined
    const Host = defineComponent({
      setup() {
        tableOps = useTableOps(reload)
        formulaOps = useFormulaOps(reload)
        return () => null
      },
    })
    const wrapper = mount(Host)
    if (tableOps === undefined || formulaOps === undefined) {
      throw new Error('missing ops')
    }

    const delTable = deferred<void>()
    vi.spyOn(dataset, 'deleteDatasetTable')
      .mockReturnValueOnce(delTable.promise)
      .mockResolvedValueOnce(undefined)
    const summary = sampleSummary()
    const firstTable = tableOps.removeTable(summary)
    await flushPromises()
    const secondTable = tableOps.removeTable(summary)
    await flushPromises()
    expect(dataset.deleteDatasetTable).toHaveBeenCalledTimes(1)
    delTable.resolve(undefined)
    await Promise.all([firstTable, secondTable])
    await tableOps.removeTable(summary)
    expect(dataset.deleteDatasetTable).toHaveBeenCalledTimes(2)

    const delFormula = deferred<void>()
    vi.spyOn(formulas, 'deleteDatasetFormula').mockReturnValueOnce(
      delFormula.promise,
    )
    const formulaItem = sampleFormula()
    const firstRemove = formulaOps.removeFormula(formulaItem)
    await flushPromises()
    const secondRemove = formulaOps.removeFormula(formulaItem)
    await flushPromises()
    expect(formulas.deleteDatasetFormula).toHaveBeenCalledTimes(1)
    delFormula.resolve(undefined)
    await Promise.all([firstRemove, secondRemove])

    const togglePending = deferred<DatasetFormulaDefWithUsages>()
    vi.spyOn(formulas, 'updateDatasetFormula').mockReturnValueOnce(
      togglePending.promise,
    )
    const firstToggle = formulaOps.toggleEnabled(formulaItem)
    await flushPromises()
    const secondToggle = formulaOps.toggleEnabled(formulaItem)
    await flushPromises()
    expect(formulas.updateDatasetFormula).toHaveBeenCalledTimes(1)
    togglePending.resolve({ ...formulaItem, usages: [] })
    await Promise.all([firstToggle, secondToggle])

    const restorePending = deferred<DatasetFormulaDef>()
    vi.spyOn(formulas, 'restoreDatasetFormula').mockReturnValueOnce(
      restorePending.promise,
    )
    const firstRestore = formulaOps.restorePreset(formulaItem)
    await flushPromises()
    const secondRestore = formulaOps.restorePreset(formulaItem)
    await flushPromises()
    expect(formulas.restoreDatasetFormula).toHaveBeenCalledTimes(1)
    restorePending.resolve(formulaItem)
    await Promise.all([firstRestore, secondRestore])
    wrapper.unmount()
  })
})
