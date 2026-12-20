/** @fileoverview 验证结果摘要的业务列隔离、模型状态提示、评估派发及全量导出边界。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ResultView from '@/pages/Modeling/Canvas/components/ResultView.vue'

/**
 * 构造示例列统计元数据。
 * @param key 列标识与显示名
 */
function column(key: string) {
  return {
    key,
    name: key,
    dtype: 'string',
    role: 'feature',
    unit: '',
    null_ratio: 0,
    n_unique: 1,
    min: null,
    max: null,
    mean: null,
    p50: null,
  }
}

/** 结果表格列键与内置索引标识隔离。 */
describe('结果数据列与显示键隔离', () => {
  /** 验证名为 index 与 id 的业务列不会覆盖内置索引与行标识。 */
  it('名为 index 和 id 的业务列不覆盖时间索引与行身份', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          frame: {
            kind: 'frame',
            shape: { rows: 1, cols: 2 },
            columns: [column('index'), column('id')],
            index_name: 'ts',
            index_head: [Date.parse('2026-10-22T00:00:00Z')],
            head: [['业务索引', '设备标识']],
            rows_truncated: false,
            cols_truncated: false,
          },
        },
      },
    })
    const cells = wrapper.findAll('table').at(-1)?.findAll('tbody td')
    expect(cells?.[0]?.text()).toContain('2026')
    expect(cells?.slice(1).map((cell) => cell.text())).toEqual([
      '业务索引',
      '设备标识',
    ])
  })
})

/** 模型拟合状态与可发布状态一致性。 */
describe('模型生成与发布状态', () => {
  /** 验证拟合参数为空的模型不提示为可上线状态。 */
  it('空拟合结果不能同时声称模型可以上线', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          model: {
            kind: 'model',
            algo: 'linear_regression',
            task: 'regression',
            feature_keys: ['功率'],
            target_key: '能耗',
            hyper_params: {},
            fitted: {},
            serving_channel: 'json',
          },
        },
      },
    })
    expect(wrapper.text()).toContain('尚未训练出模型')
    expect(wrapper.text()).not.toContain('可上线')
  })
})

/** 评估视图按算子类型分派的展示契约。 */
describe('评估结果按算子身份派发', () => {
  /** 验证异常检测指标渲染为统计列表而非特征重要性。 */
  it('异常检测概况显示样本数与比例，不误当特征重要性', () => {
    const wrapper = mount(ResultView, {
      props: {
        code: 'anomaly_distance',
        payload: {
          metrics: {
            kind: 'metrics',
            task: 'anomaly_detection',
            metrics: { test_rows: 20, threshold: 1, anomaly_rate: 0.05 },
          },
        },
      },
    })
    expect(wrapper.find('.dt-ml-metrics__list').exists()).toBe(true)
    expect(wrapper.text()).toContain('验证样本数')
    expect(wrapper.text()).toContain('异常比例')
    expect(wrapper.find('.dt-ml-importance').exists()).toBe(false)
  })

  /** 验证对称混淆矩阵优先采用已配置的正类标签。 */
  it('对称矩阵优先使用已保存的正类配置，不反查成无法识别', () => {
    const wrapper = mount(ResultView, {
      props: {
        code: 'classification_metrics',
        config: { positive_label: 0 },
        payload: {
          metrics: {
            kind: 'metrics',
            task: 'classification',
            metrics: { precision: 1, recall: 1, f1: 1, accuracy: 1 },
            labels: ['0', '1'],
            matrix: [
              [5, 0],
              [0, 5],
            ],
          },
        },
      },
    })
    expect(wrapper.text()).toContain('正类：0')
    expect(wrapper.text()).not.toContain('认不出哪一类是正类')
  })

  /** 验证特征重要性中的 mape 列保持原始列名与无量纲数值。 */
  it('重要性列恰好名为 mape 时仍保留列名和无量纲的数值', () => {
    const wrapper = mount(ResultView, {
      props: {
        code: 'feature_importance',
        payload: {
          metrics: {
            kind: 'metrics',
            task: 'regression',
            metrics: { mape: 0.12 },
          },
        },
      },
    })
    expect(wrapper.find('.dt-ml-metrics__list').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-bars__label').text()).toBe('mape')
    expect(wrapper.find('.dt-ml-bars__num').text()).toBe('0.12')
    expect(wrapper.text()).not.toContain('0.12%')
  })
})

/** 构造行预览被截断的示例表格载荷。 */
function truncatedFrame() {
  return {
    frame: {
      kind: 'frame',
      shape: { rows: 144, cols: 1 },
      columns: [column('用量')],
      index_name: 'ts',
      index_head: [],
      head: [['42']],
      rows_truncated: true,
      cols_truncated: false,
    },
  }
}

/** 摘要截断与全量结果导出的边界提示。 */
describe('摘要与全量结果的边界', () => {
  /** 验证预览达到上限时提示摘要上限而非说明缺失。 */
  it('预览预算削减不误报为讲解块丢失', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: truncatedFrame(),
        isPreviewTruncated: true,
        report: {
          blocks: [
            {
              kind: 'rows',
              zone: 'step',
              port: '',
              title: '处理记录',
              tier: 0,
              payload: { before: 144, after: 144, dropped: 0 },
            },
          ],
        },
      },
    })
    expect(wrapper.text()).toContain('结果摘要达到保存上限')
    expect(wrapper.text()).not.toContain('部分说明未保存')
  })

  /** 验证未保留全量结果时提示启用保留选项。 */
  it('未留全量的末端结果不把用户指向不存在的下游', () => {
    const wrapper = mount(ResultView, { props: { payload: truncatedFrame() } })
    expect(wrapper.text()).toContain('本次运行未保留完整结果')
    expect(wrapper.text()).toContain('请启用「保留完整结果」')
    expect(wrapper.text()).not.toContain('完整结果在下游算子里')
  })

  /** 验证已有导出产物时直接展示全量下载按钮。 */
  it('已有导出文件时直接提示下载，不要求重新运行', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: truncatedFrame(),
        exportedPorts: ['frame'],
        runId: 'run',
        nodeId: 'node',
      },
    })
    expect(wrapper.text()).toContain('已保留的全量结果')
    expect(wrapper.text()).not.toContain('本次运行未保留完整结果')
    expect(
      wrapper
        .findAll('button')
        .some((button) => button.text() === '下载全量结果'),
    ).toBe(true)
  })
})
