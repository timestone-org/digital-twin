/**
 * @fileoverview 台账历史回填组件的功能契约测试，覆盖权限控制、二次确认、取消流程、竞态隔离、进度同步与状态回执展示。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  type VueWrapper,
} from '@vue/test-utils'
import type { DatasetBackfillJob, DatasetTable } from '@dt/contracts'
import * as dataset from '@/api/dataset'
import { BizError, TransportError } from '@/api/client'
import DatasetBackfill from '@/pages/Dataset/TableDetail/components/DatasetBackfill.vue'
import { useAuthStore } from '@/stores/auth'

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }))
vi.mock('@dt/ui', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@dt/ui')),
  useConfirm: () => ({ ask: confirm }),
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
/** 创建可手动触发完成的延迟任务对象。 */
function deferred<T>() {
  /** 默认的未初始化完成占位回调。 */
  let resolve: (value: T) => void = () => {
    throw new Error('promise not initialized')
  }
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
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
  /** 验证等待确认期间关闭弹窗或切换台账后不再发送启动请求。 */
  it('确认期间关闭或返回另一张台账，不派发旧开始请求', async () => {
    const pending = deferred<boolean>()
    confirm.mockReturnValueOnce(pending.promise)
    const wrapper = await render()
    await open(wrapper)
    await fillRange(wrapper)
    await wrapper.get('[data-test="backfill-start"]').trigger('click')
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    pending.resolve(true)
    await flushPromises()
    expect(dataset.startDatasetBackfill).not.toHaveBeenCalled()
    const next = deferred<boolean>()
    confirm.mockReturnValueOnce(next.promise)
    await open(wrapper)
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
