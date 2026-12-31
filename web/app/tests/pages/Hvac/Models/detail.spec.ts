/**
 * @fileoverview 空调模型详情页的评估展示、折外预测、组合过滤、轮询与操作契约测试。
 */
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import {
  DtButton,
  DtConfirmHost,
  DtIconButton,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtToastHost,
  useConfirm,
  useToast,
} from '@dt/ui'

import { BizError, TransportError } from '@/api/client'
import * as hvac from '@/api/hvac'
import * as opcua from '@/api/opcua'
import DetailActions from '@/pages/Hvac/ModelDetail/components/DetailActions.vue'
import ServingSetsPanel from '@/pages/Hvac/ModelDetail/components/ServingSetsPanel.vue'
import TrainingSchedulePanel from '@/pages/Hvac/ModelDetail/components/TrainingSchedulePanel.vue'
import WorkflowBindingPanel from '@/pages/Hvac/ModelDetail/components/WorkflowBindingPanel.vue'
import DetailPage from '@/pages/Hvac/ModelDetail/index.vue'
import { useAuthStore } from '@/stores/auth'
import {
  STAMP,
  liveReadings,
  model,
  prediction,
  predictionPage,
} from '@/testing/modelFixtures'

const pushMock = vi.fn()
const detailParams = reactive({ modelId: 'm1' })

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: pushMock }),
  useRoute: () => ({
    path: '/hvac/models/m1',
    params: detailParams,
    query: {},
  }),
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 设置当前登录用户及权限列表。
 * @param codes 授权权限码集合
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
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

beforeEach(() => {
  detailParams.modelId = 'm1'
  vi.mocked(onBeforeRouteLeave).mockClear()
  vi.mocked(onBeforeRouteUpdate).mockClear()
  setActivePinia(createPinia())
  signIn(['ac:view', 'ac:manage'])
  document.body.innerHTML = ''
  useToast().clear()
  pushMock.mockClear()
  vi.spyOn(hvac, 'listAcUnits').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 200,
  })
  vi.spyOn(hvac, 'getAcModel').mockResolvedValue(model())
  vi.spyOn(hvac, 'getRoomLiveReadings').mockResolvedValue(liveReadings())
  vi.spyOn(hvac, 'getStartupPredictionSummary').mockResolvedValue({
    total_episodes: 0,
    predicted_episodes: 0,
    missing_predictions: 0,
    overall: {
      sample_count: 0,
      mae: null,
      rmse: null,
      bias: null,
      zero_count: 0,
      zero_mae: null,
      waiting_count: 0,
      waiting_mae: null,
    },
    recorded: {
      sample_count: 0,
      mae: null,
      rmse: null,
      bias: null,
      zero_count: 0,
      zero_mae: null,
      waiting_count: 0,
      waiting_mae: null,
    },
    backfilled: {
      sample_count: 0,
      mae: null,
      rmse: null,
      bias: null,
      zero_count: 0,
      zero_mae: null,
      waiting_count: 0,
      waiting_mae: null,
    },
    versions: [],
    points: [],
    is_points_truncated: false,
    latest_backfill: null,
  })
  vi.spyOn(hvac, 'listStartupEpisodes').mockResolvedValue({
    items: [],
    next: null,
    has_more: false,
  })
  vi.spyOn(hvac, 'listStartupPredictionBackfills').mockResolvedValue([])
  vi.spyOn(hvac, 'getShutdownPredictionSummary').mockResolvedValue({
    total_episodes: 0,
    predicted_episodes: 0,
    missing_predictions: 0,
    overall: {
      sample_count: 0,
      mae: null,
      rmse: null,
      bias: null,
      zero_count: 0,
      zero_mae: null,
      waiting_count: 0,
      waiting_mae: null,
    },
    recorded: {
      sample_count: 0,
      mae: null,
      rmse: null,
      bias: null,
      zero_count: 0,
      zero_mae: null,
      waiting_count: 0,
      waiting_mae: null,
    },
    backfilled: {
      sample_count: 0,
      mae: null,
      rmse: null,
      bias: null,
      zero_count: 0,
      zero_mae: null,
      waiting_count: 0,
      waiting_mae: null,
    },
    versions: [],
    points: [],
    is_points_truncated: false,
    latest_backfill: null,
  })
  vi.spyOn(hvac, 'listShutdownEpisodes').mockResolvedValue({
    items: [],
    next: null,
    has_more: false,
  })
  vi.spyOn(hvac, 'listShutdownPredictionBackfills').mockResolvedValue([])
  vi.spyOn(hvac, 'listModelPredictions').mockResolvedValue(
    predictionPage([
      prediction(),
      prediction({
        started_at: '2026-08-11T02:00:00.000Z',
        actual_minutes: 60,
        p10: 20,
        p50: 30,
        p90: 40,
      }),
      prediction({
        started_at: '2026-08-10T02:00:00.000Z',
        actual_minutes: 0,
        p10: 0,
        p50: 0,
        p90: 0,
      }),
    ]),
  )
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useConfirm().resolve(false)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** 挂载模型详情页并等待初始请求完成。 */
async function open() {
  const wrapper = mount(DetailPage, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

/** 模型维护与自动重训周期配置测试。 */
describe('模型维护', () => {
  /** 验证读取并保存默认重训周期且展示验证误差。 */
  it('读取并保存默认周期，展示共同验证误差', async () => {
    vi.spyOn(hvac, 'getAcTrainingSchedule').mockResolvedValue({
      is_enabled: false,
      interval_minutes: 1440,
      revision: 0,
    })
    const save = vi.spyOn(hvac, 'saveAcTrainingSchedule').mockResolvedValue({
      is_enabled: true,
      interval_minutes: 1440,
      revision: 1,
      next_run_at: STAMP,
      last_run_at: STAMP,
      last_status: 'promoted',
      sample_count: 12,
      incumbent_mae: 8,
      candidate_mae: 5,
    })
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({ training_pipeline_id: 'p' }),
    )
    const wrapper = await open()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '自动重训')
      ?.trigger('click')
    await flushPromises()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '保存周期')
      ?.trigger('click')
    await flushPromises()

    expect(save).toHaveBeenCalledWith('m1', {
      is_enabled: true,
      interval_minutes: 1440,
      first_run_at: null,
      expected_revision: 0,
    })
    expect(wrapper.text()).toContain('自动重训计划已保存')
    expect(wrapper.text()).toContain('候选 MAE 5.00 分钟')
  })
})

/** 点击删除确认弹层中的确认按钮。 */
async function clickConfirm(): Promise<void> {
  const dialog = document.querySelector('[role="dialog"]') ?? document.body
  const buttons = [...dialog.querySelectorAll('button')]
  const accept = buttons.find((node) => node.textContent?.includes('删除'))
  accept?.click()
  await flushPromises()
}

/** 模型评估指标与来源信息展示测试。 */
describe('评估呈现', () => {
  /** 验证评估卡片主口径展示非零时长指标及样本拆分。 */
  it('⚠ 评估卡的主口径是热行：MAE/覆盖率取 hot，样本按热/零拆开', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('4.2 分钟')
    expect(wrapper.text()).toContain('82%')
    expect(wrapper.text()).toContain('非零时长 80 / 零时长 40')
    expect(wrapper.text()).toContain('97%')
    expect(wrapper.text()).toContain('95%')
  })

  /** 验证摘要和组合表均展示包含零时长样本的 R² 与 MSE。 */
  it('摘要和组合表各用本组含零行的 R² 与 MSE', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('R²（全部样本）')
    expect(wrapper.text()).toContain('MSE（全部样本）')
    expect(wrapper.text()).toContain('16.81 分钟²')
    expect(wrapper.text()).toContain('15.21 分钟²')
    expect(wrapper.text()).not.toContain('热行 R²')
    expect(wrapper.text()).toContain('0.81')
    expect(wrapper.text()).not.toContain('0.64')
  })

  /** 验证出处栏汇总数据窗口、样本、半衰期与特征版本。 */
  it('出处条把窗口、样本、半衰期与特征版本收进一行', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('数据窗口')
    expect(wrapper.text()).toContain('半衰期 180 天')
    expect(wrapper.text()).toContain('特征 v1')
    expect(wrapper.text()).toContain('训练于')
  })

  /** 验证出处信息缺失时展示占位符与未训练文案。 */
  it('⚠ 出处条缺什么写破折号，从没训过就写「尚未训练」，不编数', async () => {
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({
        window_start: null,
        window_end: null,
        sample_count: null,
        feature_version: null,
        trained_at: null,
      }),
    )
    const wrapper = await open()
    expect(wrapper.text()).toContain('数据窗口 —')
    expect(wrapper.text()).toContain('样本 —')
    expect(wrapper.text()).toContain('尚未训练')
  })

  /** 验证负 R² 与低覆盖率分别展示对应状态样式。 */
  it('⚠ R² 为负数照实显示并标危险色；覆盖率跌破 0.7 标警示', async () => {
    const base = model()
    if (base.metrics === null) throw new Error('夹具里应有评估')
    const hot = base.metrics.overall.hot
    if (hot === null) throw new Error('夹具里应有热行')
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({
        metrics: {
          ...base.metrics,
          overall: {
            ...base.metrics.overall,
            r2: -0.14,
            hot: { ...hot, coverage: 0.5 },
          },
        },
      }),
    )
    const wrapper = await open()
    expect(wrapper.text()).toContain('-0.14')
    expect(wrapper.find('.text-state-danger').exists()).toBe(true)
    expect(wrapper.text()).toContain('50%')
  })

  /** 验证无样本组合显示无样本提示而非零误差。 */
  it('⚠ 没样本的组合标「无样本」，不显示成零误差', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('无样本')
    expect(wrapper.text()).toContain('K11+K12')
  })

  /** 验证逐条对比表高亮未覆盖实际值的行并显示折号。 */
  it('逐条对比里区间没盖住实际值的行标出来，并给出折号', async () => {
    const wrapper = await open()
    expect(wrapper.find('.text-state-warning').exists()).toBe(true)
    const headers = wrapper.findAll('th').map((node) => node.text())
    expect(headers).toContain('折')
  })

  /** 验证散点图中零时长样本以淡化样式呈现。 */
  it('⚠ 散点上零行淡化：它们堆在原点，不许压住热行的真实表现', async () => {
    const wrapper = await open()
    const paints = wrapper
      .findAll('circle')
      .map((node) => node.attributes('class'))
    expect(paints).toContain('fill-text-disabled/40')
    expect(paints).toContain('fill-state-warning')
    expect(paints).toContain('fill-accent-primary/70')
  })

  /** 验证失败状态模型展示失败原因并保留上次评估。 */
  it('失败的模型把人话原因亮出来，同时保留上一次的评估', async () => {
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({ status: 'failed', error: '训练超过 600 秒被掐断' }),
    )
    const wrapper = await open()
    expect(wrapper.text()).toContain('训练超过 600 秒被掐断')
    expect(wrapper.text()).toContain('4.2 分钟')
  })

  /** 验证无成功训练记录时隐藏折外区并禁用推荐入口。 */
  it('从未训练成功时不渲染折外区，实时测试也点不动', async () => {
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({ metrics: null, trained_at: null, status: 'failed', error: 'x' }),
    )
    const wrapper = await open()
    expect(wrapper.text()).toContain('暂无成功的训练记录')
    expect(wrapper.text()).not.toContain('折外预测概览')
    const live = wrapper
      .findAll('button')
      .find((item) => item.text() === '开机组合推荐')
    expect(live?.attributes('disabled')).toBeDefined()
  })
})

/** 折外预测概览图表与加载恢复测试。 */
describe('折外预测概览', () => {
  /** 验证散点图例说明与实际着色分类一致。 */
  it('⚠ 图例照着实际着色说：灰的是判零的零行，蓝的是命中，不只限热行', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('零时长（预测为零）')
    expect(wrapper.text()).not.toContain('热行命中')
  })

  /** 验证全量绘图与分页表格分别取数并显示样本数脚注。 */
  it('全量取数与分页表各走各的，脚注说清画了多少条', async () => {
    const wrapper = await open()
    expect(hvac.listModelPredictions).toHaveBeenCalledWith('m1', {
      page: 1,
      size: 200,
    })
    expect(hvac.listModelPredictions).toHaveBeenCalledWith('m1', {
      page: 1,
      size: 20,
    })
    expect(wrapper.text()).toContain('共 3 条折外预测，图表显示 3 条')
  })

  /** 验证概览区完整展示图例、误差分布、各折稳定性与最大误差项。 */
  it('图例、误差分布与按折稳定性都在', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('漏盖')
    expect(wrapper.text()).toContain('非零时长样本误差分布（P50 − 实际值）')
    expect(wrapper.text()).toContain('各折误差（非零时长样本 MAE）')
    expect(wrapper.text()).toContain('误差最大的 5 次')
  })

  /** 验证有符号误差明确提示偏差方向。 */
  it('⚠ 有符号误差要说出偏差方向，不只说误差大', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('预测偏短')
  })

  /** 验证散点图下方文本摘要展示未覆盖比例。 */
  it('散点下方的可见文字摘要给出漏盖比例', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain(
      '共 3 点，其中 1 点的 80% 区间未覆盖实际值',
    )
  })

  /** 验证切换坐标刻度不会重新发起折外预测查询。 */
  it('切坐标刻度不重新取数', async () => {
    const wrapper = await open()
    const before = vi.mocked(hvac.listModelPredictions).mock.calls.length
    const compress = wrapper
      .findAll('button')
      .find((item) => item.text() === '压缩')
    await compress?.trigger('click')
    await flushPromises()
    expect(hvac.listModelPredictions).toHaveBeenCalledTimes(before)
  })

  /** 验证折外预测读取失败时展示错误提示并提供重试入口。 */
  it('取不回折外时整块换成错误提示并可重试', async () => {
    vi.mocked(hvac.listModelPredictions).mockRejectedValue(new Error('boom'))
    const wrapper = await open()
    expect(wrapper.text()).toContain('请求失败')
    const retry = wrapper
      .findAll('button')
      .find((item) => item.text() === '重试')
    await retry?.trigger('click')
    await flushPromises()
    expect(hvac.listModelPredictions).toHaveBeenCalled()
  })
})

/** 运行组合过滤联动测试。 */
describe('组合过滤', () => {
  /** 验证点击组合表行会同步过滤器并重置逐条表页码。 */
  it('⚠ 点按组合表的行写回同一个过滤器，逐条表跟着回第一页重取', async () => {
    const wrapper = await open()
    const row = wrapper.findAll('button').find((item) => item.text() === 'K11')
    await row?.trigger('click')
    await flushPromises()
    expect(hvac.listModelPredictions).toHaveBeenLastCalledWith('m1', {
      page: 1,
      size: 20,
      running_set: 'K11',
    })
    expect(wrapper.find('[aria-pressed="true"]').exists()).toBe(true)
  })

  /** 验证无样本组合保持禁用不可选。 */
  it('⚠ 无样本的组合不可点：藏起来等于说「这个组合没问题」', async () => {
    const wrapper = await open()
    const empty = wrapper
      .findAll('button')
      .find((item) => item.text() === 'K11+K12')
    expect(empty?.attributes('disabled')).toBeDefined()
  })

  /** 验证通过下拉筛选切换组合同样回到第一页并序列化组合键。 */
  it('从下拉换组合同样回第一页，组合键转成逗号分隔', async () => {
    await open()
    const trigger = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="按组合过滤"]',
    )
    trigger?.click()
    await flushPromises()
    const option = [...document.body.querySelectorAll('[role="option"]')].find(
      (item) => item.textContent?.includes('K11+K12'),
    )
    ;(option as HTMLElement | undefined)?.click()
    await flushPromises()
    expect(hvac.listModelPredictions).toHaveBeenLastCalledWith('m1', {
      page: 1,
      size: 20,
      running_set: 'K11,K12',
    })
  })
})

/** 逐条折外预测分页表格测试。 */
describe('逐条表', () => {
  /** 验证翻页与修改每页条数分别重新请求且改条数重置到第一页。 */
  it('翻页与改每页条数各自重取，改条数回第一页', async () => {
    vi.mocked(hvac.listModelPredictions).mockResolvedValue({
      items: [prediction()],
      page: 1,
      size: 20,
      total: 120,
    })
    const wrapper = await open()
    const next = wrapper
      .findAll('button')
      .find((item) => item.text() === '下一页')
    await next?.trigger('click')
    await flushPromises()
    expect(hvac.listModelPredictions).toHaveBeenLastCalledWith('m1', {
      page: 2,
      size: 20,
    })
    const sizer = document.body.querySelector<HTMLSelectElement>('select')
    if (sizer !== null) {
      sizer.value = '50'
      sizer.dispatchEvent(new Event('change', { bubbles: true }))
      await flushPromises()
      expect(hvac.listModelPredictions).toHaveBeenLastCalledWith('m1', {
        page: 1,
        size: 50,
      })
    }
  })

  /** 验证逐条表格读取失败时可独立重试不影响概览区。 */
  it('逐条取数失败时可就地重试，图与表各有各的重试键', async () => {
    vi.mocked(hvac.listModelPredictions).mockRejectedValue(new Error('boom'))
    const wrapper = await open()
    const retries = wrapper
      .findAll('button')
      .filter((item) => item.text() === '重试')
    expect(retries.length).toBe(2)
    vi.mocked(hvac.listModelPredictions).mockResolvedValue(
      predictionPage([prediction()]),
    )
    const before = vi.mocked(hvac.listModelPredictions).mock.calls.length
    await retries.at(-1)?.trigger('click')
    await flushPromises()
    expect(
      vi.mocked(hvac.listModelPredictions).mock.calls.length,
    ).toBeGreaterThan(before)
    expect(wrapper.findAll('tbody tr').length).toBeGreaterThan(0)
  })
})

/** 训练中状态轮询与异常容错测试。 */
describe('训练中', () => {
  /** 验证轮询到达终态后停止并刷新折外预测数据。 */
  it('轮询到终态即停，并刷新折外的两处取数', async () => {
    vi.useFakeTimers()
    vi.mocked(hvac.getAcModel)
      .mockResolvedValueOnce(model({ status: 'training' }))
      .mockResolvedValue(model())
    mount(DetailPage, { attachTo: document.body })
    await vi.advanceTimersByTimeAsync(0)
    expect(hvac.getAcModel).toHaveBeenCalledTimes(1)
    expect(hvac.listModelPredictions).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(hvac.getAcModel).toHaveBeenCalledTimes(2)
    expect(hvac.listModelPredictions).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(15000)
    expect(hvac.getAcModel).toHaveBeenCalledTimes(2)
  })

  /** 验证慢响应期间跳过重复轮询并在返回后正常更新视图。 */
  it('响应慢于轮询间隔时跳过新一拍，慢响应照样落地', async () => {
    vi.useFakeTimers()
    vi.mocked(hvac.getAcModel).mockResolvedValueOnce(
      model({ status: 'training' }),
    )
    /** 解析挂起的模型详情请求。 */
    let answer: (found: ReturnType<typeof model>) => void = () => undefined
    vi.mocked(hvac.getAcModel).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    vi.mocked(hvac.getAcModel).mockResolvedValue(model({ status: 'training' }))
    const wrapper = mount(DetailPage, { attachTo: document.body })
    await vi.advanceTimersByTimeAsync(15000)
    expect(hvac.getAcModel).toHaveBeenCalledTimes(2)

    answer(model({ status: 'failed', error: '慢响应带来的结论' }))
    await vi.advanceTimersByTimeAsync(0)

    expect(wrapper.text()).toContain('慢响应带来的结论')
  })

  /** 验证模型返回 404 后立即停止轮询。 */
  it('模型被删后 404 就停表，不再一直请求', async () => {
    vi.useFakeTimers()
    vi.mocked(hvac.getAcModel)
      .mockResolvedValueOnce(model({ status: 'training' }))
      .mockRejectedValue(new BizError(404001, '模型不存在', 404, 'trace'))
    mount(DetailPage, { attachTo: document.body })
    await vi.advanceTimersByTimeAsync(5000)
    expect(hvac.getAcModel).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(15000)

    expect(hvac.getAcModel).toHaveBeenCalledTimes(2)
  })

  /** 验证临时网络错误不会中断后续轮询。 */
  it('暂时取数失败不停表，下一拍继续', async () => {
    vi.useFakeTimers()
    vi.mocked(hvac.getAcModel)
      .mockResolvedValueOnce(model({ status: 'training' }))
      .mockRejectedValueOnce(
        new TransportError(0, '无法连接服务器，请检查网络'),
      )
      .mockResolvedValue(model({ status: 'training' }))
    mount(DetailPage, { attachTo: document.body })

    await vi.advanceTimersByTimeAsync(10000)

    expect(hvac.getAcModel).toHaveBeenCalledTimes(3)
  })
})

/** 组件卸载后的异步响应清理测试。 */
describe('卸载', () => {
  /** 验证卸载后返回轮询响应不会重新启动轮询。 */
  it('在途的轮询响应在卸载后回来，不再拉起定时器', async () => {
    vi.useFakeTimers()
    vi.mocked(hvac.getAcModel).mockResolvedValueOnce(
      model({ status: 'training' }),
    )
    /** 解析挂起的模型详情请求。 */
    let answer: (found: ReturnType<typeof model>) => void = () => undefined
    vi.mocked(hvac.getAcModel).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    const wrapper = mount(DetailPage, { attachTo: document.body })
    await vi.advanceTimersByTimeAsync(5000)
    expect(hvac.getAcModel).toHaveBeenCalledTimes(2)

    wrapper.unmount()
    answer(model({ status: 'training' }))
    await vi.advanceTimersByTimeAsync(15000)

    expect(hvac.getAcModel).toHaveBeenCalledTimes(2)
  })

  /** 验证卸载后返回重训响应不会继续刷新或轮询。 */
  it('重训响应在卸载后才回来，不再取数也不再起表', async () => {
    vi.useFakeTimers()
    vi.mocked(hvac.getAcModel).mockResolvedValue(model({ status: 'training' }))
    /** 解析挂起的重训请求。 */
    let answer: (found: ReturnType<typeof model>) => void = () => undefined
    vi.spyOn(hvac, 'retrainAcModel').mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    const wrapper = mount(DetailPage, { attachTo: document.body })
    await vi.advanceTimersByTimeAsync(0)
    wrapper.findComponent(DetailActions).vm.$emit('retrain')
    await vi.advanceTimersByTimeAsync(0)
    const before = vi.mocked(hvac.getAcModel).mock.calls.length

    wrapper.unmount()
    answer(model({ status: 'queued' }))
    await vi.advanceTimersByTimeAsync(15000)

    expect(hvac.getAcModel).toHaveBeenCalledTimes(before)
  })
})

/** 模型详情页操作与权限控制测试。 */
describe('操作', () => {
  /** 验证触发重训后提交请求并刷新模型详情。 */
  it('重训入队后提示并刷新详情', async () => {
    vi.spyOn(hvac, 'retrainAcModel').mockResolvedValue(
      model({ status: 'queued' }),
    )
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({ training_pipeline_id: 'p' }),
    )
    const wrapper = await open()
    const retrain = wrapper
      .findAll('button')
      .find((item) => item.text() === '重训')
    await retrain?.trigger('click')
    await flushPromises()
    expect(hvac.retrainAcModel).toHaveBeenCalledWith('m1')
    expect(hvac.getAcModel).toHaveBeenCalledTimes(2)
  })

  /** 验证确认删除模型后调用删除接口并跳转回工作室列表。 */
  it('删除过确认后跳回列表', async () => {
    vi.spyOn(hvac, 'deleteAcModel').mockResolvedValue(undefined)
    const wrapper = mount(
      {
        components: { DetailPage, DtConfirmHost, DtToastHost },
        template: '<DetailPage /><DtConfirmHost /><DtToastHost />',
      },
      { attachTo: document.body },
    )
    await flushPromises()
    const remove = wrapper
      .findAll('button')
      .find((item) => item.text() === '删除')
    await remove?.trigger('click')
    await flushPromises()
    await clickConfirm()
    expect(hvac.deleteAcModel).toHaveBeenCalledWith('m1')
    expect(pushMock).toHaveBeenCalledWith(
      '/hvac/prediction-studio?view=service&room=r1',
    )
  })

  /** 验证读取模型失败时展示错误提示。 */
  it('取模型失败时把原因亮出来', async () => {
    vi.mocked(hvac.getAcModel).mockRejectedValue(new Error('boom'))
    const wrapper = await open()
    expect(wrapper.text()).toContain('请求失败')
  })

  /** 验证特征口径过期时提示用户重训。 */
  it('特征口径过期时提示重训', async () => {
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({ is_feature_stale: true }),
    )
    const wrapper = await open()
    expect(wrapper.text()).toContain('特征口径已更新')
  })

  /** 验证只读账号隐藏修改操作但保留开机组合推荐入口。 */
  it('⚠ 只读账号看不到重训与删除，但实时测试保留（纯计算读操作）', async () => {
    setActivePinia(createPinia())
    signIn(['ac:view'])
    const wrapper = await open()
    expect(
      wrapper.findAll('button').some((button) => button.text() === '重训'),
    ).toBe(false)
    expect(wrapper.text()).not.toContain('删除')
    expect(wrapper.text()).toContain('开机组合推荐')
  })
})

/** 验证不同预测模式仅展示对应操作页签与数据请求。 */
it.each([
  {
    mode: 'startup' as const,
    buttons: ['评估', '开机组合推荐', '自动重训', '重训'],
    hidden: ['关机失标', '提前关机'],
  },
  {
    mode: 'shutdown' as const,
    buttons: ['关机失标', '自动重训', '重训'],
    hidden: ['评估', '开机组合推荐', '提前关机'],
  },
])('$mode 详情只显示对应操作及数据', async ({ mode, buttons, hidden }) => {
  vi.mocked(hvac.getAcModel).mockResolvedValue(
    model({
      prediction_mode: mode,
      training_pipeline_id: 'p',
      status: mode === 'shutdown' ? 'not_requested' : 'ready',
    }),
  )
  const wrapper = await open()
  const labels = wrapper.findAll('button').map((button) => button.text())
  for (const label of [...buttons, '工作流绑定', '点位绑定'])
    expect(labels).toContain(label)
  for (const label of hidden) expect(labels).not.toContain(label)
  expect(hvac.listModelPredictions).not.toHaveBeenCalled()
  expect(wrapper.text()).not.toContain('历史开机折外评估')
  if (mode === 'shutdown') {
    expect(hvac.listAcUnits).toHaveBeenCalled()
  } else {
    expect(hvac.listAcUnits).not.toHaveBeenCalled()
  }
})

/** 验证切换到仅关机模型后忽略旧模型的迟到响应。 */
it('进入仅关机模型后，先前模型迟到的响应不能恢复开机训练数据', async () => {
  /** 解析挂起的旧模型详情请求。 */
  let finish: (value: ReturnType<typeof model>) => void = () => undefined
  vi.mocked(hvac.getAcModel)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    .mockResolvedValueOnce(
      model({
        id: 'loss',
        prediction_mode: 'shutdown',
        status: 'not_requested',
      }),
    )
  const wrapper = mount(DetailPage, { attachTo: document.body })
  detailParams.modelId = 'loss'
  await flushPromises()
  finish(model({ prediction_mode: 'startup' }))
  await flushPromises()
  expect(
    wrapper
      .get('[aria-label="模型详情页签"] button[aria-pressed="true"]')
      .text(),
  ).toBe('关机失标')
  expect(wrapper.text()).not.toContain('开机组合推荐')
  expect(hvac.listModelPredictions).not.toHaveBeenCalled()
})

/** 验证删除确认期间路由切换时会取消原删除操作。 */
it('删除确认期间路由切到其他模型时放弃删除，不误删当前路由模型', async () => {
  const deleteSpy = vi.spyOn(hvac, 'deleteAcModel').mockResolvedValue(undefined)
  vi.mocked(hvac.getAcModel).mockImplementation((id) =>
    Promise.resolve(model({ id, name: id === 'm1' ? '旧模型' : '新模型' })),
  )
  const wrapper = mount(
    {
      components: { DetailPage, DtConfirmHost, DtToastHost },
      template: '<DetailPage /><DtConfirmHost /><DtToastHost />',
    },
    { attachTo: document.body },
  )
  await flushPromises()

  const removeButton = wrapper
    .findAll('button')
    .find((item) => item.text() === '删除')
  await removeButton?.trigger('click')
  await flushPromises()

  detailParams.modelId = 'm2'
  await flushPromises()

  await clickConfirm()
  expect(deleteSpy).not.toHaveBeenCalled()
})

/**
 * 构造用于路由守卫断言的目标路由对象。
 * @param modelId 模型标识
 */
function routeOf(modelId: string) {
  return {
    params: { modelId },
    fullPath: `/hvac/models/${modelId}`,
    path: `/hvac/models/${modelId}`,
    query: {},
    hash: '',
    name: 'hvac-model-detail',
    matched: [],
    meta: {},
    redirectedFrom: undefined,
  }
}

/** 整页未保存草稿离页守卫、防连击锁与子面板准确性测试。 */
describe('模型详情离页守卫与子面板精度', () => {
  /** 验证点位绑定存在未保存草稿时拦截路由跳转、模型切换与浏览器刷新。 */
  it('点位绑定有未保存草稿时触发离页与刷新拦截，无改动直接放行', async () => {
    vi.spyOn(opcua, 'listInstances').mockResolvedValue({
      items: [],
      page: 1,
      size: 100,
      total: 0,
    })
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue({
      model_id: 'm1',
      opcua_instance_id: 'inst-1',
      recommendation_node_id: null,
      recommendation_identifier: null,
      shutdown_loss_node_id: null,
      shutdown_loss_identifier: null,
      is_enabled: true,
      is_fully_bound: false,
      unbound_set_keys: [],
      set_bindings: [],
      last_published_at: null,
      last_status: null,
      last_error: null,
    })
    const wrapper = await open()
    const leaveGuard = vi.mocked(onBeforeRouteLeave).mock.calls[0]?.[0]
    const updateGuard = vi.mocked(onBeforeRouteUpdate).mock.calls[0]?.[0]
    if (!leaveGuard || !updateGuard) throw new Error('缺少离开守卫')

    expect(await leaveGuard(routeOf('m2'), routeOf('m1'), vi.fn())).toBe(true)

    await wrapper
      .findAll('button')
      .find((item) => item.text() === '点位绑定')
      ?.trigger('click')
    await flushPromises()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()

    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)

    expect(await updateGuard(routeOf('m1'), routeOf('m1'), vi.fn())).toBe(true)

    const crossModel = updateGuard(routeOf('m2'), routeOf('m1'), vi.fn())
    await flushPromises()
    expect(useConfirm().pending.value?.danger).toBe(true)
    useConfirm().resolve(false)
    expect(await crossModel).toBe(false)

    const leaving = leaveGuard(routeOf('m2'), routeOf('m1'), vi.fn())
    await flushPromises()
    useConfirm().resolve(true)
    expect(await leaving).toBe(true)
  })

  /** 验证自动重训与工作流绑定子面板存在未保存改动时触发整页离开守卫。 */
  it('自动重训与工作流绑定有未保存草稿时均上报并触发离页确认', async () => {
    signIn(['ac:view', 'ac:manage', 'modeling:view', 'modeling:publish'])
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({ training_pipeline_id: 'p1' }),
    )
    vi.spyOn(hvac, 'getAcTrainingSchedule').mockResolvedValue({
      is_enabled: false,
      interval_minutes: 1440,
      revision: 0,
    })
    vi.spyOn(hvac, 'listAcWorkflowBindings').mockResolvedValue([])
    vi.spyOn(hvac, 'listAcWorkflowCandidates').mockResolvedValue([
      {
        kind: 'hvac_startup',
        serial: 'K11',
        model_version_id: 'v1',
        pipeline_id: 'p1',
        evaluation_mae: 1.2,
        evaluation_rmse: 2.1,
        name: '开机工作流',
        version: 1,
      },
    ])
    const wrapper = await open()
    const leaveGuard = vi.mocked(onBeforeRouteLeave).mock.calls[0]?.[0]
    if (!leaveGuard) throw new Error('缺少离开守卫')

    await wrapper
      .findAll('button')
      .find((item) => item.text() === '自动重训')
      ?.trigger('click')
    await flushPromises()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await flushPromises()
    const scheduleLeave = leaveGuard(routeOf('m2'), routeOf('m1'), vi.fn())
    await flushPromises()
    expect(useConfirm().pending.value?.title).toBe('尚有未保存的配置修改')
    useConfirm().resolve(false)
    expect(await scheduleLeave).toBe(false)

    await wrapper
      .findAll('button')
      .find((item) => item.text() === '工作流绑定')
      ?.trigger('click')
    await flushPromises()
    expect(await leaveGuard(routeOf('m2'), routeOf('m1'), vi.fn())).toBe(true)

    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'v1')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((item) => item.text() === '选用')
      ?.trigger('click')
    await flushPromises()
    const workflowLeave = leaveGuard(routeOf('m2'), routeOf('m1'), vi.fn())
    await flushPromises()
    expect(useConfirm().pending.value?.title).toBe('尚有未保存的配置修改')
    useConfirm().resolve(false)
    expect(await workflowLeave).toBe(false)
  })

  /** 验证重训与删除在途期间锁定并发操作并禁用头部动作按钮。 */
  it('重训与删除在途时防连击并透传忙碌态禁用头部操作按钮', async () => {
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({ training_pipeline_id: 'p1' }),
    )
    let resolveRetrain: ((value: ReturnType<typeof model>) => void) | undefined
    const retrainSpy = vi.spyOn(hvac, 'retrainAcModel').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRetrain = resolve
        }),
    )
    let resolveDelete: (() => void) | undefined
    const deleteSpy = vi.spyOn(hvac, 'deleteAcModel').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve
        }),
    )
    const wrapper = await open()
    const actions = wrapper.getComponent(DetailActions)
    const retrainBtn = actions
      .findAllComponents(DtButton)
      .find((item) => item.text().trim() === '重训')
    const deleteBtn = actions.getComponent(DtIconButton)

    await retrainBtn?.trigger('click')
    await flushPromises()
    actions.vm.$emit('retrain')
    actions.vm.$emit('remove')
    await flushPromises()
    expect(retrainSpy).toHaveBeenCalledTimes(1)
    expect(retrainBtn?.props('loading')).toBe(true)
    expect(deleteBtn.props('disabled')).toBe(true)

    resolveRetrain?.(model({ status: 'queued', training_pipeline_id: 'p1' }))
    await flushPromises()
    expect(retrainBtn?.props('loading')).toBe(false)

    await deleteBtn.get('button').trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    actions.vm.$emit('remove')
    actions.vm.$emit('retrain')
    await flushPromises()
    expect(deleteSpy).toHaveBeenCalledTimes(1)
    expect(deleteBtn.props('loading')).toBe(true)
    expect(retrainBtn?.props('disabled')).toBe(true)

    resolveDelete?.()
    await flushPromises()
    expect(pushMock).toHaveBeenCalledWith(
      '/hvac/prediction-studio?view=service&room=r1',
    )
  })

  /** 验证自动重训周期输入强制整数精度并在非法时给出校验提示。 */
  it('自动重训周期配置整数精度并在清空或非法取值时展示校验提示', async () => {
    vi.spyOn(hvac, 'getAcTrainingSchedule').mockResolvedValue({
      is_enabled: false,
      interval_minutes: 1440,
      revision: 0,
    })
    const panel = mount(TrainingSchedulePanel, { props: { modelId: 'm1' } })
    await flushPromises()
    const numberInput = panel.getComponent(DtNumberInput)
    expect(numberInput.props('range')).toMatchObject({
      min: 5,
      max: 525600,
      step: 1,
      precision: 0,
    })

    const field = panel.get<HTMLInputElement>('input[role="spinbutton"]')
    await field.setValue('12.6')
    await field.trigger('change')
    await flushPromises()
    expect(field.element.value).toBe('13')

    await field.setValue('')
    await field.trigger('change')
    await flushPromises()
    expect(panel.text()).toContain('请输入 5 至 525600 之间的整数分钟')
  })

  /** 验证工作流绑定失败提示采用危险提示条且服务组合取消按钮为中性语义。 */
  it('工作流绑定错误改用危险提示条，服务组合取消按钮采用中性语义', async () => {
    vi.spyOn(hvac, 'listAcWorkflowBindings').mockRejectedValue(
      new Error('加载失败'),
    )
    const workflowPanel = mount(WorkflowBindingPanel, {
      props: { modelId: 'm1', model: model() },
    })
    await flushPromises()
    expect(workflowPanel.find('.text-danger').exists()).toBe(false)
    expect(workflowPanel.getComponent(DtNotice).props('intent')).toBe('danger')

    const setsPanel = mount(ServingSetsPanel, { props: { model: model() } })
    await setsPanel
      .findAll('button')
      .find((item) => item.text() === '编辑服务组合')
      ?.trigger('click')
    await flushPromises()
    await setsPanel.get('button[aria-label="移除 K11"]').trigger('click')
    await flushPromises()
    expect(setsPanel.emitted('dirty')?.at(-1)).toEqual([true])
    const cancelBtn = setsPanel
      .findAllComponents(DtButton)
      .find((item) => item.text() === '取消')
    expect(cancelBtn?.props('intent')).toBe('neutral')
    await cancelBtn?.trigger('click')
    await flushPromises()
    expect(setsPanel.emitted('dirty')?.at(-1)).toEqual([false])
  })
})
