/** @fileoverview 验证结果视图按输出类型派发、空值与截断提示、多端口展示及全量下载入口。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import FrameDownloadButton from '@/pages/Modeling/Canvas/components/FrameDownloadButton.vue'
import ResultView from '@/pages/Modeling/Canvas/components/ResultView.vue'

// 示例模型输出载荷主体
const MODEL_BODY = {
  kind: 'model',
  algo: 'linear',
  task: 'regression',
  hyper_params: { use_intercept: true },
  feature_keys: ['power', 'temp'],
  target_key: 'y',
  serving_channel: 'json',
  fitted: { coef: { power: 2, temp: -0.5 }, intercept: 1 },
}
// 封装在端口键下的示例模型结果
const MODEL = { model: MODEL_BODY }

// 示例数据帧输出载荷主体
const FRAME_BODY = {
  kind: 'frame',
  shape: { rows: 500, cols: 2 },
  columns: [
    {
      key: 'power',
      name: '功率',
      dtype: 'number',
      role: 'feature',
      unit: 'kW',
      null_ratio: 0.5,
      n_unique: 3,
      min: 1,
      max: 9,
      mean: 5,
      p50: 4,
    },
  ],
  index_name: '时刻',
  index_head: ['2026-01-01T00:00:00Z'],
  head: [[null]],
  rows_truncated: true,
  cols_truncated: false,
}
// 封装在端口键下的示例数据帧结果
const FRAME = { frame: FRAME_BODY }

/** 结果视图按输出类型分派的渲染契约。 */
describe('结果视图按 kind 派发', () => {
  /** 验证规则模型展示封存状态与嵌套参数文本。 */
  it('规则模型说明封存状态并保留完整嵌套参数', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          model: {
            ...MODEL_BODY,
            task: 'rule_calculation',
            target_key: null,
            hyper_params: {
              kind: 'unit_consumption',
              fields: { energy: '能耗' },
            },
            fitted: { config: { kind: 'unit_consumption' } },
          },
        },
      },
    })
    expect(wrapper.text()).toContain('可部署：业务规则已封存')
    expect(wrapper.text()).toContain('规则计算')
    expect(wrapper.text()).toContain('能耗')
    expect(wrapper.text()).not.toContain('[object Object]')
  })
  /** 验证规则模型未生成时使用规则专属提示文案。 */
  it('规则尚未生成时不使用训练模型提示', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          model: {
            ...MODEL_BODY,
            task: 'rule_calculation',
            fitted: {},
          },
        },
      },
    })
    expect(wrapper.text()).toContain('尚未生成规则模型')
    expect(wrapper.text()).not.toContain('尚未训练出模型')
    expect(wrapper.text()).not.toContain('业务规则已封存')
  })
  /** 验证数据帧输出展示行列形状及预览截断说明。 */
  it('帧：形状与截断都写在页面上', () => {
    const wrapper = mount(ResultView, { props: { payload: FRAME } })

    expect(wrapper.text()).toContain('500 行 × 2 列')
    expect(wrapper.text()).toContain('当前仅展示前几行')
  })

  /** 验证数据帧空值单元格显示占位符号。 */
  it('帧：空值显示成「—」而不是一格空白', () => {
    const wrapper = mount(ResultView, { props: { payload: FRAME } })

    expect(wrapper.text()).toContain('—')
  })

  /** 验证未训练完成的模型输出明确提示状态。 */
  it('模型：没训练出来的要明说下游用不了', () => {
    const wrapper = mount(ResultView, {
      props: { payload: { model: { ...MODEL_BODY, fitted: {} } } },
    })

    expect(wrapper.text()).toContain('尚未训练出模型')
  })

  /** 验证回归评估展示中文指标标签及散点图。 */
  it('评估：指标名换成中文口径，散点也画出来', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          metrics: {
            kind: 'metrics',
            task: 'regression',
            metrics: { r2: 0.9 },
            pairs: [
              [1, 1.1],
              [2, 1.9],
            ],
            pairs_truncated: false,
          },
        },
      },
    })

    expect(wrapper.text()).toContain('R²')
    expect(wrapper.findAll('.dt-ml-scatter__dots')).toHaveLength(2)
    expect(wrapper.text()).toContain('共 2 个点')
  })

  /** 验证常量真值散点绘制不产生无效路径数值。 */
  it('评估：真值全都一样时不会因为除以 0 画出 NaN', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          metrics: {
            kind: 'metrics',
            task: 'regression',
            metrics: {},
            pairs: [
              [5, 5],
              [5, 5],
            ],
            pairs_truncated: false,
          },
        },
      },
    })

    const paths = wrapper
      .findAll('.dt-ml-scatter__dots')
      .map((dots) => dots.attributes('d'))
    expect(paths).toHaveLength(2)
    expect(
      paths.every((value) => value !== undefined && !value.includes('NaN')),
    ).toBe(true)
  })

  /** 验证未知输出类型展示透传说明文案。 */
  it('认不出的 kind 给一句照实的说明，不是一片空白', () => {
    const wrapper = mount(ResultView, {
      props: { payload: { out: { kind: '将来某种', note: '这一步没有摘要' } } },
    })

    expect(wrapper.text()).toContain('这一步没有摘要')
  })
})

/** 模型结果的权重排序、正负区分及可上线状态展示契约。 */
describe('模型结果', () => {
  /** 验证包含拟合参数的模型不提示未训练完成。 */
  it('训好了就不喊「还没训练出来」', () => {
    const wrapper = mount(ResultView, { props: { payload: MODEL } })

    expect(wrapper.text()).not.toContain('尚未训练出模型')
  })

  /** 验证特征系数按绝对值降序展示并单列截距。 */
  it('系数按绝对值从大到小排，截距单独写出来', () => {
    const wrapper = mount(ResultView, { props: { payload: MODEL } })

    const names = wrapper.findAll('.dt-ml-model__name').map((el) => el.text())
    expect(names).toEqual(['power', 'temp'])
    expect(wrapper.text()).toContain('截距 1')
  })

  /** 验证负权重条应用负向样式修饰类。 */
  it('负权重画在零线另一边，色也不一样', () => {
    const wrapper = mount(ResultView, { props: { payload: MODEL } })

    const bars = wrapper.findAll('.dt-ml-model__bar')
    expect(bars[0]?.classes()).not.toContain('dt-ml-model__bar--minus')
    expect(bars[1]?.classes()).toContain('dt-ml-model__bar--minus')
  })

  /** 验证不同服务通道对应清晰的可上线说明。 */
  it('可服务性说清楚能不能配到台账里去', () => {
    expect(mount(ResultView, { props: { payload: MODEL } }).text()).toContain(
      '可上线：拟合参数是纯 JSON',
    )
    expect(
      mount(ResultView, {
        props: {
          payload: { model: { ...MODEL_BODY, serving_channel: '' } },
        },
      }).text(),
    ).toContain('不生成可发布的模型')
  })

  /** 验证二进制服务通道模型提示为可上线。 */
  it('二进制通道不说成不可上线', () => {
    const text = mount(ResultView, {
      props: {
        payload: { model: { ...MODEL_BODY, serving_channel: 'binary' } },
      },
    }).text()

    expect(text).not.toContain('不可上线')
    expect(text).toContain('可上线')
  })

  /** 验证二进制通道模型在拟合字典为空时不误报未训练。 */
  it('二进制通道的模型拟合参数为空也不喊「还没训练出来」', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          model: { ...MODEL_BODY, serving_channel: 'binary', fitted: {} },
        },
      },
    })

    expect(wrapper.text()).not.toContain('尚未训练出模型')
  })

  /** 验证摘要裁剪掉拟合参数时提示未包含而非未训练。 */
  it('摘要被截掉拟合参数时说的是被截断，不是没训出来', () => {
    const trimmed: Record<string, unknown> = { ...MODEL_BODY }
    delete trimmed['fitted']

    const wrapper = mount(ResultView, {
      props: { payload: { model: trimmed } },
    })

    expect(wrapper.text()).toContain('未包含拟合参数')
    expect(wrapper.text()).not.toContain('尚未训练出模型')
  })
})

/** 评估指标与残差图表的展示契约。 */
describe('评估结果', () => {
  const METRICS_BODY = {
    kind: 'metrics',
    task: 'regression',
    metrics: { r2: 0.95, mape: 8, mae: 3, rmse: null },
    pairs: [[1, 1.1]],
    pairs_truncated: false,
    residual_bins: [
      [-2, -1, 3],
      [-1, 0, 9],
      [0, 1, 4],
    ],
  }
  const METRICS = { metrics: METRICS_BODY }

  /** 验证残差直方图渲染分箱条、标题及横轴标签。 */
  it('残差直方图按桶画出来', () => {
    const wrapper = mount(ResultView, { props: { payload: METRICS } })

    expect(wrapper.findAll('.dt-ml-hist__bar-kept')).toHaveLength(3)
    expect(wrapper.find('.dt-ml-hist figcaption').text()).toContain('残差分布')
    expect(wrapper.find('.dt-ml-hist__axis-name').text()).toBe('残差')
  })

  /** 验证残差跨越零点时绘制零误差参考线。 */
  it('残差跨过 0 时把零线画出来', () => {
    const wrapper = mount(ResultView, { props: { payload: METRICS } })

    expect(wrapper.find('.dt-ml-hist__mark').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-hist__mark-label').text()).toBe('零误差 0')
  })

  /** 验证残差全在单侧时隐藏零线并展示文字说明。 */
  it('残差全在一侧时不画零线，改成图下一行字', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: { metrics: { ...METRICS_BODY, residual_bins: [[1, 2, 5]] } },
      },
    })

    expect(wrapper.find('.dt-ml-hist__mark').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-hist__stray').text()).toContain('零误差 0')
  })

  /** 验证同时提供残差均值与标准差时叠加参考曲线。 */
  it('残差分析给了偏均值与离散度时叠一条正态参考曲线', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          metrics: {
            ...METRICS_BODY,
            metrics: { residual_mean: -0.2, residual_std: 1.4 },
          },
        },
      },
    })

    expect(wrapper.find('.dt-ml-hist__curve').exists()).toBe(true)
  })

  /** 验证缺少残差离散度时不绘制正态参考曲线。 */
  it('只有偏均值没有离散度时不硬画那条曲线', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          metrics: { ...METRICS_BODY, metrics: { residual_mean: -0.2 } },
        },
      },
    })

    expect(wrapper.find('.dt-ml-hist__curve').exists()).toBe(false)
  })

  /** 验证散点数据缺失时提示未包含绘图样本。 */
  it('散点被摘要削掉时照实说一句，不是一声不吭地少一张图', () => {
    const trimmed: Record<string, unknown> = {
      ...METRICS_BODY,
      pairs_truncated: true,
    }
    delete trimmed['pairs']

    const wrapper = mount(ResultView, {
      props: { payload: { metrics: trimmed } },
    })

    expect(wrapper.text()).toContain('未包含绘制散点图所需的样本')
    expect(wrapper.text()).not.toContain('点太多')
  })

  /** 验证散点抽样截断时提示部分展示原因。 */
  it('点太多只画了一部分时说的是另一句', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: { metrics: { ...METRICS_BODY, pairs_truncated: true } },
      },
    })

    expect(wrapper.text()).toContain('点太多')
    expect(wrapper.text()).not.toContain('未包含绘制散点图所需的样本')
  })

  /** 验证空指标值展示无定义而非零。 */
  it('无定义的指标写「无定义」，不写 0', () => {
    const wrapper = mount(ResultView, { props: { payload: METRICS } })

    expect(wrapper.text()).toContain('无定义')
  })

  /** 验证 MAPE 按百分数格式保留三位小数显示。 */
  it('MAPE 按百分数显示并保留三位小数', () => {
    const wrapper = mount(ResultView, { props: { payload: METRICS } })

    expect(wrapper.text()).toContain('8.000%')
  })
})

/** 数据来源溯源信息与列角色展示契约。 */
describe('取数溯源', () => {
  const SOURCED = {
    frame: {
      ...FRAME_BODY,
      provenance: {
        table_codes: ['energy_log'],
        since: '2026-01-01T00:00:00Z',
        until: null,
        is_truncated: true,
      },
    },
  }

  /** 验证来源台账编码与时间范围展示在结果顶部。 */
  it('台账编码与时间范围写在最上面', () => {
    const wrapper = mount(ResultView, { props: { payload: SOURCED } })

    expect(wrapper.text()).toContain('energy_log')
    expect(wrapper.text()).toContain('此刻')
  })

  /** 验证取数触顶时展示告警说明更早数据未参与计算。 */
  it('取数触顶时给一条告警，说清是数据没进来', () => {
    const wrapper = mount(ResultView, { props: { payload: SOURCED } })

    expect(wrapper.text()).toContain('更早的数据未参与本次计算')
  })

  /** 验证列统计中展示中文列角色标签。 */
  it('列角色印在列名旁边', () => {
    const wrapper = mount(ResultView, { props: { payload: SOURCED } })

    expect(wrapper.text()).toContain('特征列')
  })
})

/** 按端口建键的多输出摘要展示契约。 */
describe('摘要按端口建键', () => {
  /** 验证单端口数据帧摘要正常读取行列形状。 */
  it('取数那一路包在 frame 端口里，照样把形状读出来', () => {
    const wrapper = mount(ResultView, { props: { payload: FRAME } })

    expect(wrapper.text()).toContain('500 行 × 2 列')
    expect(wrapper.text()).not.toContain('当前步骤暂无结果')
  })

  /** 验证多路输出按端口标签分别渲染小标题。 */
  it('多路输出逐路摆开，小标题用算子声明的端口标签', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: { train: FRAME_BODY, test: FRAME_BODY },
        labels: { train: '训练集', test: '测试集' },
      },
    })

    expect(wrapper.text()).toContain('训练集')
    expect(wrapper.text()).toContain('测试集')
    expect(wrapper.findAll('.dt-ml-result__port')).toHaveLength(2)
  })

  /** 验证单路输出不重复展示端口小标题。 */
  it('只有一路时不摆小标题——那只是重复卡片名', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, labels: { frame: '输出' } },
    })

    expect(wrapper.findAll('.dt-ml-result__port')).toHaveLength(0)
  })

  /** 验证空输出对象展示暂无结果提示。 */
  it('一路输出都没有时照实说一句，不是一片空白', () => {
    const wrapper = mount(ResultView, { props: { payload: {} } })

    expect(wrapper.text()).toContain('当前步骤暂无结果')
  })
})

/** 前若干行预览表的动态列渲染与空值占位契约。 */
describe('前若干行那张表', () => {
  /**
   * 构造指定键名的数值列统计元数据。
   * @param key 列标识与显示名
   */
  function columnOf(key: string) {
    return {
      key,
      name: key,
      dtype: 'number',
      role: 'feature',
      unit: '',
      null_ratio: 0,
      n_unique: 2,
      min: 0,
      max: 2,
      mean: 1,
      p50: 1,
    }
  }

  const ROWS = {
    frame: {
      kind: 'frame',
      shape: { rows: 2, cols: 3 },
      columns: [columnOf('F1'), columnOf('F2'), columnOf('F3')],
      index_name: 'ts',
      index_head: [1788331980000, 1788332040000],
      head: [
        [0, 0, -1.2032851449288888],
        [null, 1.5, 2],
      ],
      rows_truncated: false,
      cols_truncated: false,
    },
  }

  /** 验证动态列单元格正常渲染对应数值。 */
  it('每一列都真的印出值，不是一整屏占位符', () => {
    const wrapper = mount(ResultView, { props: { payload: ROWS } })

    expect(wrapper.text()).toContain('-1.2033')
    expect(wrapper.text()).toContain('1.5')
  })

  /** 验证毫秒时间索引格式化为可读日期时间。 */
  it('时间索引按时刻印出来，不是一列空白也不是行号', () => {
    const wrapper = mount(ResultView, { props: { payload: ROWS } })

    expect(wrapper.text()).toContain('2026')
  })

  /** 验证空值单元格仍渲染占位符。 */
  it('空的那一格仍旧显示「—」', () => {
    const wrapper = mount(ResultView, { props: { payload: ROWS } })

    expect(wrapper.text()).toContain('—')
  })
})

/** 全量结果导出下载按钮的展示条件契约。 */
describe('全量结果的下载入口', () => {
  /** 验证已导出端口渲染带完整参数的下载按钮。 */
  it('留过的端口才摆认证下载按钮', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: FRAME,
        runId: 'r1',
        nodeId: 'n1',
        exportedPorts: ['frame'],
      },
    })

    const button = wrapper.findComponent(FrameDownloadButton)
    expect(button.find('button').exists()).toBe(true)
    expect(button.props('target')).toEqual({
      runId: 'r1',
      nodeId: 'n1',
      port: 'frame',
    })
  })

  /** 验证未导出端口不渲染下载按钮。 */
  it('没留过就一个链接都不摆', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: FRAME,
        runId: 'r1',
        nodeId: 'n1',
        exportedPorts: [],
      },
    })

    expect(wrapper.findComponent(FrameDownloadButton).exists()).toBe(false)
  })

  /** 验证缺少运行标识时不渲染下载按钮。 */
  it('不知道是哪次运行时也不摆——地址拼不出来', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, exportedPorts: ['frame'] },
    })

    expect(wrapper.findComponent(FrameDownloadButton).exists()).toBe(false)
  })
})
