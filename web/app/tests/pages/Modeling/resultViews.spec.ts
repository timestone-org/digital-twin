/**
 * @fileoverview 结果视图：按 kind 派发、截断要说出来、空值不显示成空白。
 *
 * ⚠ 桩必须按**真实线形**建：后端给的摘要是按端口建键的
 * （`{frame: {kind: 'frame', …}}`），摊平一层的桩会让 `previewOf` 与视图各自
 * 自洽地全绿，而真跑起来每一步都显示「没有可展示的结果」。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import FrameDownloadButton from '@/pages/Modeling/Canvas/components/FrameDownloadButton.vue'
import ResultView from '@/pages/Modeling/Canvas/components/ResultView.vue'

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
const MODEL = { model: MODEL_BODY }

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
const FRAME = { frame: FRAME_BODY }

describe('结果视图按 kind 派发', () => {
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
  it('帧：形状与截断都写在页面上', () => {
    const wrapper = mount(ResultView, { props: { payload: FRAME } })

    expect(wrapper.text()).toContain('500 行 × 2 列')
    expect(wrapper.text()).toContain('当前仅展示前几行')
  })

  it('帧：空值显示成「—」而不是一格空白', () => {
    const wrapper = mount(ResultView, { props: { payload: FRAME } })

    expect(wrapper.text()).toContain('—')
  })

  it('模型：没训练出来的要明说下游用不了', () => {
    const wrapper = mount(ResultView, {
      props: { payload: { model: { ...MODEL_BODY, fitted: {} } } },
    })

    expect(wrapper.text()).toContain('尚未训练出模型')
  })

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
    // 真值-预测与预测-残差两张：后者才看得出异方差（规格 §5-20）
    expect(wrapper.findAll('.dt-ml-scatter__dots')).toHaveLength(2)
    expect(wrapper.text()).toContain('共 2 个点')
  })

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

  it('认不出的 kind 给一句照实的说明，不是一片空白', () => {
    const wrapper = mount(ResultView, {
      props: { payload: { out: { kind: '将来某种', note: '这一步没有摘要' } } },
    })

    expect(wrapper.text()).toContain('这一步没有摘要')
  })
})

describe('模型结果', () => {
  // ⚠ `fitted` 是拟合参数字典不是布尔，按布尔读的话每个训好的模型都会喊没训出来
  it('训好了就不喊「还没训练出来」', () => {
    const wrapper = mount(ResultView, { props: { payload: MODEL } })

    expect(wrapper.text()).not.toContain('尚未训练出模型')
  })

  it('系数按绝对值从大到小排，截距单独写出来', () => {
    const wrapper = mount(ResultView, { props: { payload: MODEL } })

    const names = wrapper.findAll('.dt-ml-model__name').map((el) => el.text())
    expect(names).toEqual(['power', 'temp'])
    expect(wrapper.text()).toContain('截距 1')
  })

  it('负权重画在零线另一边，色也不一样', () => {
    const wrapper = mount(ResultView, { props: { payload: MODEL } })

    const bars = wrapper.findAll('.dt-ml-model__bar')
    expect(bars[0]?.classes()).not.toContain('dt-ml-model__bar--minus')
    expect(bars[1]?.classes()).toContain('dt-ml-model__bar--minus')
  })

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

  // ⚠ 通道 B 也是可上线的：发布那一侧判的是「二进制产物在不在」而不是
  // 「fitted 空不空」（`services/publish_service.py::_channel_refusal`）
  it('二进制通道不说成不可上线', () => {
    const text = mount(ResultView, {
      props: {
        payload: { model: { ...MODEL_BODY, serving_channel: 'binary' } },
      },
    }).text()

    expect(text).not.toContain('不可上线')
    expect(text).toContain('可上线')
  })

  // ⚠ 树模型的 `fitted` 刻意是空的（`operators/trees.py::run`），按空不空判
  // 会把每一个训练成功的树模型说成没训出来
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

  // ⚠ 「摘要被截断」与「没训出来」是两回事，混作一处会冤枉一个跑成功的模型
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

  it('残差直方图按桶画出来', () => {
    const wrapper = mount(ResultView, { props: { payload: METRICS } })

    expect(wrapper.findAll('.dt-ml-hist__bar-kept')).toHaveLength(3)
    // ⚠ 标题与轴名是靠 prop 传下去的，名字写错时 typecheck 与 lint 双双放行
    expect(wrapper.find('.dt-ml-hist figcaption').text()).toContain('残差分布')
    expect(wrapper.find('.dt-ml-hist__axis-name').text()).toBe('残差')
  })

  it('残差跨过 0 时把零线画出来', () => {
    const wrapper = mount(ResultView, { props: { payload: METRICS } })

    expect(wrapper.find('.dt-ml-hist__mark').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-hist__mark-label').text()).toBe('零误差 0')
  })

  // ⚠ 零线落到框外去会骗人，但「不画」也不能一声不吭：残差全同号本身就是结论
  it('残差全在一侧时不画零线，改成图下一行字', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: { metrics: { ...METRICS_BODY, residual_bins: [[1, 2, 5]] } },
      },
    })

    expect(wrapper.find('.dt-ml-hist__mark').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-hist__stray').text()).toContain('零误差 0')
  })

  // ⚠ 偏均值与离散度就在同一份 metrics 里，今天只印成两个数字，与那张直方图
  // 互不相干（规格 §5-22）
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

  // ⚠ 「点太多只画了一部分」与「整份散点被摘要预算削掉」要分开说：
  // `preview.py::_stripped` 摘 `pairs` 时留着 `pairs_truncated`，只读后者的话
  // 那张图会无声消失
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

  it('点太多只画了一部分时说的是另一句', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: { metrics: { ...METRICS_BODY, pairs_truncated: true } },
      },
    })

    expect(wrapper.text()).toContain('点太多')
    expect(wrapper.text()).not.toContain('未包含绘制散点图所需的样本')
  })

  // ⚠ 无定义写成 0 会被读成「一点都不准」
  it('无定义的指标写「无定义」，不写 0', () => {
    const wrapper = mount(ResultView, { props: { payload: METRICS } })

    expect(wrapper.text()).toContain('无定义')
  })

  it('MAPE 按百分数显示并保留三位小数', () => {
    const wrapper = mount(ResultView, { props: { payload: METRICS } })

    expect(wrapper.text()).toContain('8.000%')
  })
})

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

  it('台账编码与时间范围写在最上面', () => {
    const wrapper = mount(ResultView, { props: { payload: SOURCED } })

    expect(wrapper.text()).toContain('energy_log')
    expect(wrapper.text()).toContain('此刻')
  })

  // ⚠ 取数触顶是「数据根本没进来」，与「摘要只带回前几行」不是一回事
  it('取数触顶时给一条告警，说清是数据没进来', () => {
    const wrapper = mount(ResultView, { props: { payload: SOURCED } })

    expect(wrapper.text()).toContain('更早的数据未参与本次计算')
  })

  it('列角色印在列名旁边', () => {
    const wrapper = mount(ResultView, { props: { payload: SOURCED } })

    expect(wrapper.text()).toContain('特征列')
  })
})

// ⚠ 这一组钉的是「摘要按端口建键」这条线形本身。二期把整包当成一份摊平的摘要
// 去读 `kind`，于是每一步都显示成「没有可展示的结果」，而全套用例是绿的——
// 因为桩也摊平了一层。
describe('摘要按端口建键', () => {
  it('取数那一路包在 frame 端口里，照样把形状读出来', () => {
    const wrapper = mount(ResultView, { props: { payload: FRAME } })

    expect(wrapper.text()).toContain('500 行 × 2 列')
    expect(wrapper.text()).not.toContain('当前步骤暂无结果')
  })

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

  it('只有一路时不摆小标题——那只是重复卡片名', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, labels: { frame: '输出' } },
    })

    expect(wrapper.findAll('.dt-ml-result__port')).toHaveLength(0)
  })

  it('一路输出都没有时照实说一句，不是一片空白', () => {
    const wrapper = mount(ResultView, { props: { payload: {} } })

    expect(wrapper.text()).toContain('当前步骤暂无结果')
  })
})

// ⚠ DtTable **没有默认的单元格渲染**：列上没挂 `#cell-<key>` 插槽就渲染成占位符
// 「—」，而「前 N 行」那张表的列是随台账变的（F1/F2/F3），只能逐列动态给。漏了
// 的表现是列统计一切正常、下面那张表整屏「—」，看着像数据根本没取到。
describe('前若干行那张表', () => {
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
      // ⚠ 后端给的是毫秒时间戳整数，不是时刻串
      index_head: [1788331980000, 1788332040000],
      head: [
        [0, 0, -1.2032851449288888],
        [null, 1.5, 2],
      ],
      rows_truncated: false,
      cols_truncated: false,
    },
  }

  it('每一列都真的印出值，不是一整屏占位符', () => {
    const wrapper = mount(ResultView, { props: { payload: ROWS } })

    expect(wrapper.text()).toContain('-1.2033')
    expect(wrapper.text()).toContain('1.5')
  })

  it('时间索引按时刻印出来，不是一列空白也不是行号', () => {
    const wrapper = mount(ResultView, { props: { payload: ROWS } })

    expect(wrapper.text()).toContain('2026')
  })

  it('空的那一格仍旧显示「—」', () => {
    const wrapper = mount(ResultView, { props: { payload: ROWS } })

    expect(wrapper.text()).toContain('—')
  })
})

describe('全量结果的下载入口', () => {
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

  it('不知道是哪次运行时也不摆——地址拼不出来', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, exportedPorts: ['frame'] },
    })

    expect(wrapper.findComponent(FrameDownloadButton).exists()).toBe(false)
  })
})
