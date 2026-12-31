/** @fileoverview 工作流助手优化面板测试，覆盖运行分析、逐算子结果、基准比较与恢复草稿。 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'

import WorkflowCopilotDialog from '@/pages/Modeling/Canvas/components/WorkflowCopilotDialog.vue'
import type {
  WorkflowCopilotOptimizationView,
  WorkflowCopilotRunStep,
} from '@/pages/Modeling/Canvas/scripts/workflowCopilotView'

enableAutoUnmount(afterEach)

const stages: readonly WorkflowCopilotRunStep[] = [
  {
    id: 'source',
    label: '读取样本',
    operator: 'ledger_source',
    status: '成功',
    tone: 'success',
    duration: '213 ms',
    metrics: [{ label: '样本数', value: '280' }],
    canOpen: true,
  },
  {
    id: 'clean',
    label: '补齐缺失值',
    operator: 'fill_missing',
    status: '成功',
    tone: 'success',
    metrics: [],
  },
  {
    id: 'select',
    label: '选择特征',
    operator: 'select_features',
    status: '成功',
    tone: 'success',
    metrics: [],
  },
  {
    id: 'split',
    label: '划分数据',
    operator: 'split_dataset',
    status: '成功',
    tone: 'success',
    metrics: [],
  },
  {
    id: 'columns',
    label: '核对类型',
    operator: 'convert_column_types',
    status: '失败',
    tone: 'danger',
    detail: '列配置错误',
    metrics: [],
  },
  {
    id: 'train',
    label: '拟合模型',
    operator: 'linear_regression',
    status: '已跳过',
    tone: 'neutral',
    detail: '上游步骤失败',
    metrics: [],
  },
]
const optimization: WorkflowCopilotOptimizationView = {
  isRunning: false,
  isLoadingResults: false,
  runBlockReason: '',
  analyzeBlockReason: '',
  error: '',
  run: {
    label: '第 2 轮',
    status: '失败',
    tone: 'danger',
    detail: '当前画布已更新',
    steps: stages,
  },
  baseline: null,
  comparison: null,
  canPinBaseline: true,
}

/**
 * 挂载带优化视图状态的工作流助手弹窗。
 * @param view 优化运行与对比视图状态
 */
function mountDialog(view: WorkflowCopilotOptimizationView = optimization) {
  return mount(WorkflowCopilotDialog, {
    attachTo: document.body,
    props: {
      open: true,
      messages: [],
      phase: null,
      error: '',
      context: {
        nodeCount: 6,
        edgeCount: 5,
        feedback: null,
        includeFeedback: true,
      },
      proposal: null,
      isApplyDisabled: false,
      optimization: view,
    },
    global: { stubs: { teleport: true } },
  })
}

/**
 * 按按钮文案查找弹窗内操作按钮。
 * @param wrapper 组件包装器
 * @param label 目标按钮文本
 */
function button(wrapper: ReturnType<typeof mountDialog>, label: string) {
  const button = wrapper.findAll('button').find((item) => item.text() === label)
  if (!button) throw new Error(`没有操作按钮 ${label}`)
  return button
}

/** 验证可执行工作流可触发运行分析且存在阻断原因时禁用按钮。 */
it('已配置的工作流可以运行并分析，权限提示会禁用运行', async () => {
  const wrapper = mountDialog()
  expect(wrapper.text()).toContain('保存当前画布后开始运行')
  await button(wrapper, '运行并分析').trigger('click')
  expect(wrapper.emitted('run-workflow')).toEqual([[]])
  await wrapper.setProps({
    optimization: { ...optimization, runBlockReason: '需要运行权限' },
  })
  expect(wrapper.text()).toContain('需要运行权限')
  expect(button(wrapper, '运行并分析').attributes('disabled')).toBeDefined()
})

/** 验证算子列表按顺序呈现各步结果、失败原因与未执行状态。 */
it('按顺序保留每个算子的结果与未执行状态', async () => {
  const wrapper = mountDialog()
  const list = wrapper.get('[aria-label="算子结果"]')
  const rows = list.findAll('button[aria-controls][aria-expanded]')
  expect(rows).toHaveLength(6)
  expect(rows.map((row) => row.attributes('aria-label'))).toEqual(
    stages.map(
      (step, index) => `第 ${index + 1} 步 ${step.label}，${step.status}`,
    ),
  )
  await rows[0]?.trigger('click')
  expect(list.text()).toContain('样本数280')
  expect(list.text()).toContain('耗时 213 ms')
  await button(wrapper, '查看完整结果').trigger('click')
  expect(wrapper.emitted('select-step')).toEqual([['source']])
  await rows[4]?.trigger('click')
  expect(list.text()).toContain('列配置错误')
  expect(list.text()).not.toContain('样本数280')
  await rows[5]?.trigger('click')
  expect(list.text()).toContain('上游步骤失败')
})

/** 验证支持固定基准、切换对比指标、查看对比详情及恢复基准草稿。 */
it('可固定基准、选择指标、读取对比并显式恢复草稿', async () => {
  const wrapper = mountDialog()
  await button(wrapper, '设本轮为基准').trigger('click')
  expect(wrapper.emitted('set-baseline')).toEqual([[]])
  await wrapper.setProps({
    optimization: {
      ...optimization,
      baseline: { label: '第 1 轮', isCurrent: false },
      canRestoreBaseline: true,
      comparison: {
        title: '同口径评估的误差降低',
        detail: 'MAE 下降 0.12',
        tone: 'success',
        metrics: [{ label: 'MAE', baseline: '0.76', candidate: '0.64' }],
      },
      metricChoices: [
        { id: 'mae', label: 'MAE' },
        { id: 'rmse', label: 'RMSE' },
      ],
      metricId: 'mae',
    },
  })
  expect(wrapper.text()).toContain('同口径评估的误差降低')
  await button(wrapper, '对比详情').trigger('click')
  expect(wrapper.get('table').text()).toContain('0.760.64')
  await wrapper.get('[role="combobox"]').trigger('click')
  const option = wrapper
    .findAll('[role="option"]')
    .find((item) => item.text() === 'RMSE')
  if (!option) throw new Error('未展示可选评估指标')
  await option.trigger('click')
  expect(wrapper.emitted('select-metric')).toEqual([['rmse']])
  await button(wrapper, '恢复基准草稿').trigger('click')
  expect(wrapper.emitted('restore-baseline')).toEqual([[]])
})

/** 验证运行中可取消、结果加载失败可重试并在恢复后重新触发分析。 */
it('运行可以取消，读取失败可以重试并再次分析', async () => {
  const wrapper = mountDialog({
    ...optimization,
    isRunning: true,
    canCancelRun: true,
  })
  expect(button(wrapper, '基于结果优化').attributes('disabled')).toBeDefined()
  await button(wrapper, '取消运行').trigger('click')
  expect(wrapper.emitted('cancel-run')).toEqual([[]])
  await wrapper.setProps({
    optimization: {
      ...optimization,
      error: '算子结果读取失败',
      analyzeBlockReason: '请重新读取算子结果',
    },
  })
  expect(wrapper.text()).toContain('算子结果读取失败')
  expect(button(wrapper, '基于结果优化').attributes('disabled')).toBeDefined()
  await button(wrapper, '重新读取结果').trigger('click')
  expect(wrapper.emitted('retry-results')).toEqual([[]])
  await wrapper.setProps({ optimization })
  await button(wrapper, '基于结果优化').trigger('click')
  expect(wrapper.emitted('analyze-run')).toEqual([[]])
})

/** 验证生成可用提案后可预览应用并回到运行复验入口。 */
it('生成可用草稿后切到建议，应用后回到运行复验', async () => {
  const wrapper = mountDialog()
  await wrapper.setProps({
    proposal: {
      summary: '保留原切分方式，调整缺失值策略',
      changes: [
        {
          id: 'clean',
          kind: 'update',
          label: '填补方式',
          detail: '使用中位数',
        },
      ],
      problems: [],
    },
  })
  expect(wrapper.get('[aria-label="建议预览"]').text()).toContain(
    '调整缺失值策略',
  )
  await button(wrapper, '应用到画布').trigger('click')
  expect(wrapper.emitted('apply')).toEqual([[]])
  expect(button(wrapper, '运行并分析').exists()).toBe(true)
})
