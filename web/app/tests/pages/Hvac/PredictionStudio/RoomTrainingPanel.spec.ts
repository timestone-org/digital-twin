/** @fileoverview 逐房训练的评估来源、分组分母、版本权限与切换竞态。 */
import { ref } from 'vue'
import type { AcWorkflowBinding, ModelingVersion } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  RouterLinkStub,
} from '@vue/test-utils'
import * as hvac from '@/api/hvac'
import * as modeling from '@/api/modeling'
import RoomTrainingPanel from '@/pages/Hvac/PredictionStudio/components/RoomTrainingPanel.vue'
import { model } from '@/testing/modelFixtures'
import { run, version } from '@/testing/modelingTemplateFixtures'

const allowed = ref(true)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ can: () => allowed.value }),
}))

const binding: AcWorkflowBinding = {
  kind: 'hvac_shutdown_loss',
  model_version_id: 'loss',
  serial: null,
  assessment: { is_eligible: true },
}
const frozen: ModelingVersion = {
  ...version,
  name: '关机失标 v2',
  metrics: { r2: -0.32, rmse: 3, mae: 2 },
}
/**
 * 挂载房间训练评估面板。
 * @param models 当前房间的预测配置列表
 */
function render(models: ReturnType<typeof model>[]) {
  return mount(RoomTrainingPanel, {
    props: { models },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}
enableAutoUnmount(afterEach)
beforeEach(() => {
  allowed.value = true
  vi.spyOn(hvac, 'listAcWorkflowBindings').mockResolvedValue([])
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
  vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue(frozen)
  vi.spyOn(modeling, 'getModelingRun').mockResolvedValue({
    ...run,
    row_count: 2242,
    id: frozen.run_id,
    pipeline_id: frozen.pipeline_id,
  })
  vi.spyOn(modeling, 'getModelingNodeRun').mockImplementation((_, id) =>
    Promise.resolve({
      node_id: id,
      operator: id === 'split' ? 'split_dataset' : 'regression_metrics',
      alias: '',
      ordinal: 0,
      status: 'succeeded',
      duration_ms: 3,
      has_preview: true,
      error_text: null,
      is_preview_truncated: false,
      exported_ports: [],
      report: null,
      fitted: null,
      preview: {
        train: { shape: { rows: 128 } },
        test: { shape: { rows: 13 } },
        metrics: {
          evaluation_sample_rows: 13,
          pairs_truncated: false,
          pairs: Array.from({ length: 13 }, (_, i) => [i, i + 1]),
        },
      },
    }),
  )
})
afterEach(() => vi.restoreAllMocks())

/** 验证无房间配置时展示引导文案且不请求绑定列表。 */
it('没有房间配置时提供引导并跳过读取', () => {
  expect(render([]).text()).toContain('该房间尚无预测配置')
  expect(hvac.listAcWorkflowBindings).not.toHaveBeenCalled()
})
/** 验证评估指标取自绑定版本并按切分事件统计训练与测试次数。 */
it('只使用绑定版本的整组测试结果，训练和测试按切分事件计数', async () => {
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([
    { ...binding, kind: 'hvac_startup', model_version_id: 'selected' },
  ])
  const wrapper = render([model({ workflow_run_id: 'another-run' })])
  await flushPromises()
  expect(modeling.getModelingVersion).toHaveBeenCalledWith(
    'selected',
    expect.any(AbortSignal),
  )
  expect(modeling.getModelingRun).toHaveBeenCalledWith(
    frozen.run_id,
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('128 次')
  expect(wrapper.text()).toContain('13 次')
  expect(wrapper.text()).toContain('1 次开机即达标')
  expect(wrapper.text()).not.toContain('2242')
  expect(wrapper.text()).not.toContain('折外')
  expect(wrapper.text()).not.toContain('0.81')
  expect(wrapper.text()).toContain('-0.320')
  expect(wrapper.text()).toContain('9.00 分钟²')
})
/** 验证未绑定工作流版本时不展示旧历史评估分数。 */
it('未绑定版本时不给出旧历史分数', async () => {
  const wrapper = render([model({ status: 'failed', error: '样本不足' })])
  await flushPromises()
  expect(wrapper.text()).toContain('尚未绑定工作流版本')
  expect(wrapper.text()).toContain('样本不足')
  expect(wrapper.text()).not.toContain('0.81')
})
/** 验证截断的预览样本不用于代表全量测试集的零分钟次数。 */
it('抽样预览不会用局部零分钟次数代表全部测试样本', async () => {
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([
    { ...binding, kind: 'hvac_startup' },
  ])
  const getNode = vi.mocked(modeling.getModelingNodeRun).getMockImplementation()
  if (!getNode) throw new Error('缺少节点读取器')
  vi.mocked(modeling.getModelingNodeRun).mockImplementation(async (...args) => {
    const n = await getNode(...args)
    n.preview['metrics'] = {
      evaluation_sample_rows: 13,
      pairs_truncated: true,
      pairs: [[0, 0]],
    }
    return n
  })
  const wrapper = render([model()])
  await flushPromises()
  expect(wrapper.text()).not.toContain('1 次开机即达标')
  expect(wrapper.text()).toContain('13 次')
})
/** 验证关机配置仅展示对应绑定的评估结果与训练记录链接。 */
it('关机配置仅显示对应绑定的冻结评估，链接定位到生成版本的训练记录', async () => {
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([
    { ...binding, kind: 'hvac_startup', model_version_id: 'start' },
    binding,
  ])
  const wrapper = render([
    model({ prediction_mode: 'shutdown', status: 'not_requested' }),
  ])
  await flushPromises()
  expect(wrapper.text()).not.toContain('开机达标时间')
  expect(wrapper.text()).toContain('关机失标时间 · 整个房间')
  expect(wrapper.text()).toContain('-0.32')
  expect(wrapper.text()).toContain('9.00 分钟²')
  expect(
    wrapper
      .findAllComponents(RouterLinkStub)
      .find((link) => link.text() === '查看本次训练记录')
      ?.props('to'),
  ).toEqual({
    path: '/modeling/pipelines/' + frozen.pipeline_id,
    query: { run_id: frozen.run_id },
  })
})
/** 验证切换预测配置时忽略前一个配置的迟到评估响应。 */
it('切换配置时迟到的评估不会污染另一房间配置', async () => {
  /** 解析挂起的建模版本查询请求。 */
  let finish: (result: ModelingVersion) => void = () => {
    throw new Error('请求尚未发出')
  }
  const pending = new Promise<ModelingVersion>((resolve) => {
    finish = resolve
  })
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValueOnce([binding])
  vi.mocked(modeling.getModelingVersion).mockReturnValue(pending)
  const wrapper = render([
    model(),
    model({ id: 'm2', name: '夜班', metrics: null, status: 'training' }),
  ])
  await flushPromises()
  wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '预测配置')
    ?.vm.$emit('update:modelValue', 'm2')
  await flushPromises()
  finish(frozen)
  await flushPromises()
  expect(wrapper.text()).toContain('夜班')
  expect(wrapper.text()).toContain('尚未绑定工作流版本')
  expect(wrapper.text()).not.toContain(frozen.name)
})
/** 验证仅空调查看权限时展示绑定范围并跳过建模版本读取。 */
it('仅查看空调权限读到绑定范围，跳过建模版本请求', async () => {
  allowed.value = false
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([
    {
      ...binding,
      serial: 'AC3',
      assessment: { is_eligible: false, reason: '配置已变化' },
    },
  ])
  const wrapper = render([model()])
  await flushPromises()
  expect(wrapper.text()).toContain('AC3')
  expect(wrapper.text()).toContain('配置已变化')
  expect(wrapper.text()).toContain('需要分析建模查看权限')
  expect(modeling.getModelingVersion).not.toHaveBeenCalled()
})
/** 验证绑定与版本读取各自支持重试且缺失指标展示占位符。 */
it('绑定与版本读取分别可以重试，未保存的评估值显示缺失', async () => {
  vi.mocked(hvac.listAcWorkflowBindings)
    .mockRejectedValueOnce(new Error('绑定读取失败'))
    .mockResolvedValue([binding])
  vi.mocked(modeling.getModelingVersion)
    .mockRejectedValueOnce(new Error('版本读取失败'))
    .mockResolvedValue({ ...frozen, metrics: {} })
  const wrapper = render([model()])
  await flushPromises()
  /**
   * 点击面板中指定文案的按钮并等待异步更新。
   * @param label 目标按钮文案
   */
  const click = async (label: string) => {
    const button = wrapper
      .findAll('button')
      .find((item) => item.text() === label)
    expect(button).toBeDefined()
    await button?.trigger('click')
    await flushPromises()
  }
  await click('重新读取绑定')
  await click('重新读取评估')
  expect(wrapper.text()).toContain('—')
  expect(wrapper.text()).not.toContain('NaN')
})
/** 验证就绪但未绑定版本时显示待绑定状态与跳转入口，绑定后显示就绪。 */
it('模型就绪但尚未绑定工作流版本时显示中性「待绑定」并提供一键跳转工作流', async () => {
  const wrapper = render([model({ status: 'ready' })])
  await flushPromises()
  expect(wrapper.get('[data-test="training-status-tag"]').text()).toBe('待绑定')
  const jump = wrapper.get('[data-test="go-bind-workflow"]')
  await jump.trigger('click')
  expect(wrapper.emitted('go-workflows')).toHaveLength(1)

  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([binding])
  const bound = render([model({ id: 'm-bound', status: 'ready' })])
  await flushPromises()
  expect(bound.get('[data-test="training-status-tag"]').text()).toBe('就绪')
  expect(bound.find('[data-test="go-bind-workflow"]').exists()).toBe(false)
})

/** 验证评估摘要包含散点与残差分布时渲染三张回归诊断图。 */
it('评估摘要包含散点与残差分布时展示三张诊断图', async () => {
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([
    { ...binding, kind: 'hvac_startup', model_version_id: 'selected' },
  ])
  const getNode = vi.mocked(modeling.getModelingNodeRun).getMockImplementation()
  if (!getNode) throw new Error('缺少节点读取器')
  vi.mocked(modeling.getModelingNodeRun).mockImplementation(async (...args) => {
    const node = await getNode(...args)
    if (args[1] !== 'split') {
      node.preview['metrics'] = {
        kind: 'metrics',
        task: 'regression',
        evaluation_sample_rows: 4,
        pairs_truncated: false,
        pairs: [
          [0, 0],
          [10, 12],
          [20, 18],
          [35, 31],
        ],
        residual_bins: [
          [-2, 0, 1],
          [0, 2, 2],
          [2, 4, 1],
        ],
        metrics: {
          r2: 0.94,
          mae: 2,
          rmse: 2.45,
          residual_mean: 1,
          residual_std: 2.1,
        },
      }
    }
    return node
  })
  const wrapper = render([model()])
  await flushPromises()
  expect(wrapper.text()).toContain('回归诊断图')
  expect(wrapper.findAll('.dt-ml-regress__lead svg')).toHaveLength(1)
  expect(wrapper.findAll('.dt-ml-regress__aux svg')).toHaveLength(2)
  expect(wrapper.text()).toContain('横轴为预测值，纵轴为残差')
  expect(wrapper.text()).toContain('横轴为实际值，纵轴为预测值')
  expect(wrapper.text()).toContain('残差分布（真值 − 预测值）')
})
/** 验证缺少散点样本时仍展示裁剪提示与残差直方图。 */
it('评估摘要因容量裁剪缺少散点样本时仍展示裁剪提示与残差直方图', async () => {
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([binding])
  const getNode = vi.mocked(modeling.getModelingNodeRun).getMockImplementation()
  if (!getNode) throw new Error('缺少节点读取器')
  vi.mocked(modeling.getModelingNodeRun).mockImplementation(async (...args) => {
    const node = await getNode(...args)
    if (args[1] !== 'split') {
      node.preview['metrics'] = {
        kind: 'metrics',
        task: 'regression',
        evaluation_sample_rows: 10,
        residual_bins: [
          [-5, 0, 4],
          [0, 5, 6],
        ],
        metrics: { r2: 0.6, mae: 2.5, rmse: 3.1 },
      }
    }
    return node
  })
  const wrapper = render([
    model({ prediction_mode: 'shutdown', status: 'not_requested' }),
  ])
  await flushPromises()
  expect(wrapper.text()).toContain('回归诊断图')
  expect(wrapper.text()).toContain('未包含绘制散点图所需的样本')
  expect(wrapper.findAll('.dt-ml-regress__lead')).toHaveLength(0)
  expect(wrapper.findAll('.dt-ml-regress__aux svg')).toHaveLength(1)
})
/** 验证无可用绘图数据时不展示空白回归诊断图区块。 */
it('评估摘要缺少可绘数据时不渲染空白诊断图区块', async () => {
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([binding])
  const getNode = vi.mocked(modeling.getModelingNodeRun).getMockImplementation()
  if (!getNode) throw new Error('缺少节点读取器')
  vi.mocked(modeling.getModelingNodeRun).mockImplementation(async (...args) => {
    const node = await getNode(...args)
    if (args[1] !== 'split') {
      node.preview['metrics'] = {
        kind: 'metrics',
        task: 'regression',
        pairs: [],
        residual_bins: [],
        metrics: { r2: 0.5 },
      }
    }
    return node
  })
  const wrapper = render([model()])
  await flushPromises()
  expect(wrapper.text()).not.toContain('回归诊断图')
})
/** 验证关机模型与双向模型在历史/线上预测对比中的展示与切换。 */
it('关机模型加载关机历史预测对比，双向模型支持切换开关机预测对比', async () => {
  const shutdownWrapper = render([
    model({ prediction_mode: 'shutdown', status: 'not_requested' }),
  ])
  await flushPromises()
  expect(hvac.getShutdownPredictionSummary).toHaveBeenCalled()
  expect(shutdownWrapper.text()).toContain('历史 / 线上关机预测对比')
  shutdownWrapper.unmount()

  vi.mocked(hvac.getShutdownPredictionSummary).mockClear()
  const bothWrapper = render([model({ prediction_mode: 'both' })])
  await flushPromises()
  expect(bothWrapper.text()).toContain('历史 / 线上预测对比')
  const switchBtn = bothWrapper
    .findAll('button')
    .find((btn) => btn.text().trim() === '关机预测对比')
  expect(switchBtn).toBeDefined()
  await switchBtn?.trigger('click')
  await flushPromises()
  expect(hvac.getShutdownPredictionSummary).toHaveBeenCalled()
  expect(bothWrapper.text()).toContain('历史 / 线上关机预测对比')
})
