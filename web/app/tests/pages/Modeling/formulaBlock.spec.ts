/** @fileoverview 建模公式排版、数值切换与纯文本复制。 */
import '@/testing/katexDom'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import FormulaBlock from '@/pages/Modeling/Canvas/components/FormulaBlock.vue'
import {
  cases,
  frac,
  columnOf,
  numOf,
  opOf,
  run,
  sqrt,
  sum,
  varOf,
} from '@/pages/Modeling/Canvas/scripts/formula'
import MathFormula from '@/components/MathFormula.vue'
import PredictFormula from '@/pages/Modeling/Models/components/PredictFormula.vue'
import {
  formulaCodes,
  formulasOf,
  type FormulaSpec,
} from '@/pages/Modeling/Canvas/scripts/formulaCatalog'
import { copyText } from '@/utils/clipboard'

vi.mock('@/utils/clipboard', () => ({ copyText: vi.fn() }))

const copied = vi.mocked(copyText) // 剪贴板复制函数桩

/**
 * 构造公式展示规格夹具。
 * @param patch 需覆盖的规格字段
 */
function spec(patch: Partial<FormulaSpec> = {}): FormulaSpec {
  return {
    id: 'predict',
    title: '预测值',
    symbolic: [
      run(varOf('ŷ'), opOf('='), varOf('β₀'), opOf('+')),
      sum('j = 1', 'p', [run(varOf('βⱼ'), opOf('·'), varOf('xⱼ'))]),
    ],
    filled: [
      run(
        varOf('ŷ'),
        opOf('='),
        numOf(1403.2),
        opOf('+'),
        numOf(3.21),
        opOf('·'),
        columnOf('温度'),
      ),
    ],
    fallback: null,
    isOpen: false,
    legend: [{ symbol: 'β₀', text: '截距' }],
    notes: ['系数跟着量纲走。'],
    ...patch,
  }
}

beforeEach(() => {
  copied.mockReset()
  copied.mockResolvedValue(true)
})

/** 验证悬停查看公式说明不会触发数值代入状态切换。 */
it('公式说明支持悬停，查看说明不切换数值代入状态', async () => {
  const wrapper = mount(FormulaBlock, {
    props: {
      spec: spec({ title: '决定系数', help: '用于比较模型与均值基准。' }),
    },
  })
  expect(wrapper.find('[aria-label="决定系数说明"]').exists()).toBe(true)
  await wrapper.get('.dt-tooltip').trigger('mouseenter')
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
    '均值基准',
  )
  expect(wrapper.text()).not.toContain('1403.2')
  wrapper.unmount()
})

/** 验证公式符号态与数值代入态的切换及辅助信息渲染。 */
describe('两态', () => {
  /** 验证折叠状态默认展示符号形式。 */
  it('折叠时是符号态', () => {
    const wrapper = mount(FormulaBlock, { props: { spec: spec() } })

    expect(wrapper.find('.dt-fx__row msub').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('1403.2')
  })

  /** 验证默认展开的公式直接展示代入数值。 */
  it('默认展开的那几条一上来就是代入态', () => {
    const wrapper = mount(FormulaBlock, {
      props: { spec: spec({ isOpen: true }) },
    })

    expect(wrapper.text()).toContain('1403.2')
  })

  /** 验证点击切换按钮可在符号态与代入态之间互切。 */
  it('点一下就在两态之间来回切', async () => {
    const wrapper = mount(FormulaBlock, { props: { spec: spec() } })
    const toggle = wrapper.findAll('button')[0]

    await toggle?.trigger('click')
    expect(wrapper.text()).toContain('1403.2')

    await toggle?.trigger('click')
    expect(wrapper.find('.dt-fx__row msub').exists()).toBe(true)
  })

  /** 验证缺少代入内容时隐藏切换按钮并展示回退原因。 */
  it('代不进实参时既没有切换键，也把原因写在脸上', () => {
    const wrapper = mount(FormulaBlock, {
      props: {
        spec: spec({ filled: null, fallback: '这个模型没有可读的系数' }),
      },
    })

    expect(wrapper.text()).toContain('这个模型没有可读的系数')
    expect(wrapper.findAll('button')).toHaveLength(1)
  })

  /** 验证图例说明与注意事项逐条展示。 */
  it('变量表与告警逐条摆出来', () => {
    const wrapper = mount(FormulaBlock, { props: { spec: spec() } })

    expect(wrapper.text()).toContain('截距')
    expect(wrapper.text()).toContain('系数跟着量纲走。')
  })
})

/** 验证公式纯文本复制行为与状态反馈。 */
describe('复制', () => {
  /** 验证代入态复制结果为纯 ASCII 文本并显示成功反馈。 */
  it('复制的是纯 ASCII，不是屏幕上那串符号', async () => {
    const wrapper = mount(FormulaBlock, {
      props: { spec: spec({ isOpen: true }) },
    })

    await wrapper.find('button[aria-label="复制成纯文本"]').trigger('click')
    await wrapper.vm.$nextTick()

    expect(copied).toHaveBeenCalledWith('y = 1403.2 + 3.21*温度')
    expect(wrapper.text()).toContain('已复制')
  })

  /** 验证符号态复制结果为对应符号表达式。 */
  it('复制当前那一态：符号态就复制符号态', async () => {
    const wrapper = mount(FormulaBlock, { props: { spec: spec() } })

    await wrapper.find('button[aria-label="复制成纯文本"]').trigger('click')

    expect(copied).toHaveBeenCalledWith('y = b0 + sum(j = 1..p, bj*xj)')
  })

  /** 验证已复制提示在超时后自动消失。 */
  it('「已复制」过两秒自己退场，不赖在标题旁边', async () => {
    vi.useFakeTimers()
    const wrapper = mount(FormulaBlock, { props: { spec: spec() } })

    await wrapper.find('button[aria-label="复制成纯文本"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('已复制')

    vi.advanceTimersByTime(3000)
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain('已复制')
    vi.useRealTimers()
  })

  /** 验证剪贴板写入失败时展示失败提示。 */
  it('内网纯 HTTP 下复制不了时，改叫用户自己选中', async () => {
    copied.mockResolvedValue(false)
    const wrapper = mount(FormulaBlock, { props: { spec: spec() } })

    await wrapper.find('button[aria-label="复制成纯文本"]').trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('复制失败')
  })
})

/** 验证数学公式结构化排版与空节点处理。 */
describe('LaTeX 排版', () => {
  /** 验证公式同时输出可视数学结果与结构化标注。 */
  it('同一式子渲染可视公式和结构化数学标记', () => {
    const wrapper = mount(FormulaBlock, { props: { spec: spec() } })
    expect(wrapper.find('.dt-fx__row .katex-html').exists()).toBe(true)
    expect(wrapper.find('.dt-fx__row math munderover').exists()).toBe(true)
    expect(wrapper.find('.dt-fx__legend math msub').exists()).toBe(true)
    expect(wrapper.find('.dt-fx__row annotation').text()).toContain('\\hat{y}')
  })

  /** 验证根号与分式、上下标及求和界限的嵌套排版结构。 */
  it('根号覆盖整个分数，上下标和求和界限嵌在分子里', () => {
    const nodes = [
      sqrt([frac([sum('i = 1', 'n', [run(varOf('eᵢ²'))])], [run(varOf('n'))])]),
    ]
    const wrapper = mount(FormulaBlock, { props: { nodes } })
    expect(wrapper.find('math msqrt mfrac msubsup').exists()).toBe(true)
    expect(wrapper.find('.katex-html .sqrt .mfrac').exists()).toBe(true)
  })

  /** 验证分段条件逐行对齐并正确转义比较符号。 */
  it('分段条件逐行对齐，比较符不会被当作 HTML', () => {
    const nodes = [
      cases([
        { when: 'p(x) ≥ 0.5', then: [run(varOf('c₁'))] },
        { when: 'p(x) < 0.5', then: [run(varOf('c₀'))] },
      ]),
    ]
    const wrapper = mount(FormulaBlock, { props: { nodes } })
    expect(wrapper.findAll('math mtr')).toHaveLength(2)
    expect(wrapper.findAll('math mtd')).toHaveLength(4)
    expect(wrapper.get('.katex-html').text()).toContain('<')
  })

  /** 验证空节点集合渲染空容器且隐藏操作按钮。 */
  it('没有节点时保留空容器，不出现复制和切换按钮', () => {
    const wrapper = mount(FormulaBlock, { props: { nodes: [] } })
    expect(wrapper.get('.dt-fx__row').text()).toBe('')
    expect(wrapper.find('button').exists()).toBe(false)
  })
})

/** 验证算子目录中各类公式的排版安全性、回退与预测表达式复制。 */
describe('算子目录', () => {
  const configurations: Record<string, Record<string, unknown>[]> = {
    regression_model: [
      'xgboost',
      'lightgbm',
      'catboost',
      'ridge',
      'lasso',
      'elastic_net',
      'bayesian_ridge',
      'huber',
      'sgd',
      'decision_tree',
      'random_forest',
      'extra_trees',
      'gradient_boosting',
      'hist_gradient_boosting',
      'adaboost',
      'knn',
      'svr',
      'mlp',
    ].map((algorithm) => ({ algorithm })),
    classification_model: [
      'xgboost',
      'lightgbm',
      'catboost',
      'logistic',
      'sgd',
      'decision_tree',
      'random_forest',
      'extra_trees',
      'gradient_boosting',
      'hist_gradient_boosting',
      'adaboost',
      'knn',
      'svc',
      'linear_svc',
      'gaussian_nb',
      'bernoulli_nb',
      'lda',
      'qda',
      'mlp',
    ].map((algorithm) => ({ algorithm })),
    anomaly_model: [
      'isolation_forest',
      'local_outlier_factor',
      'one_class_svm',
      'elliptic_envelope',
    ].map((algorithm) => ({ algorithm })),
    clustering_analysis: [
      'kmeans',
      'minibatch_kmeans',
      'gaussian_mixture',
      'dbscan',
      'agglomerative',
      'birch',
      'mean_shift',
      'spectral',
    ].map((algorithm) => ({ algorithm })),
    energy_rules: [
      'hvac_compliance',
      'efficiency_fluctuation',
      'energy_aggregation',
      'energy_trace',
      'unit_consumption',
      'efficiency_benchmark',
      'equipment_efficiency',
      'supply_diagnosis',
    ].map((kind) => ({ kind })),
    classification_metrics: [{ average: 'weighted' }, { average: 'macro' }],
    difference: [{ method: 'pct_change' }, { method: 'ratio' }],
    describe_stats: [{ ddof: 'sample' }],
    clip_outlier: [{ method: 'iqr' }],
    cast_type: [{ to: 'number' }],
    cyclic_time: [{ timezone_offset_minutes: 480 }],
    filter_rows: [{ column: 'sensor_a%', op: 'gte', value: 0.00003 }],
    cross_validate: [{ method: 'kfold' }],
    drop_missing: [{ axis: 'column' }],
  }
  /** 验证所有算子目录公式及图例均以结构化数学格式渲染。 */
  it.each(formulaCodes())('%s 的公式和图例使用真实数学排版', (code) => {
    for (const config of [{}, ...(configurations[code] ?? [])]) {
      for (const spec of formulasOf(code, { config, ports: [], blocks: [] })) {
        for (const nodes of [spec.symbolic, spec.filled]) {
          if (!nodes) continue
          const wrapper = mount(FormulaBlock, {
            props: { spec: { ...spec, symbolic: nodes, filled: null } },
          })
          const expressions = wrapper.findAll('.dt-math-formula')
          expect(expressions.length).toBeGreaterThan(spec.legend.length)
          for (const el of expressions)
            expect(el.find('math').exists(), el.text()).toBe(true)
          wrapper.unmount()
        }
      }
    }
  })
  /** 验证相关系数公式包含根式且四条等式独立排版。 */
  it('相关系数使用根式，四条独立等式分开排', () => {
    const [spec] = formulasOf('correlation', {
      config: {},
      ports: [],
      blocks: [],
    })
    const wrapper = mount(FormulaBlock, { props: { spec } })
    expect(wrapper.findAll('.dt-fx__row math')).toHaveLength(4)
    expect(wrapper.find('mfrac msqrt').exists()).toBe(true)
  })
  /** 验证列名中的特殊字符与标记不会被解析为 HTML 或破坏数学结构。 */
  it('输入列名不能生成标签、链接或更改数学结构', () => {
    const label = String.raw`T_1%{A}&$#~^\href{javascript:alert(1)}{x}<img src=x onerror=alert(1)>`
    const wrapper = mount(FormulaBlock, {
      props: { nodes: [run(numOf(0.00003), opOf('·'), columnOf(label))] },
    })
    expect(wrapper.find('img,a,script,msub').exists()).toBe(false)
    expect(wrapper.get('.katex-html').text()).toContain('T_1%{A}&$#')
    expect(wrapper.get('msup').text()).toBe('10−5')
  })
  /** 验证无效表达式回退为转义纯文本，并在输入修复后恢复渲染。 */
  it('无效 LaTeX 回退到转义过的纯文本，并可再次更新', async () => {
    const wrapper = mount(MathFormula, {
      props: { latex: '\\frac{', fallback: '<script>bad</script>' },
    })
    expect(wrapper.text()).toBe('<script>bad</script>')
    expect(wrapper.find('script').exists()).toBe(false)
    await wrapper.setProps({ latex: 'x^2' })
    expect(wrapper.get('msup').text()).toBe('x2')
  })
  /** 验证预测公式按原始参数顺序展示并复制花括号形参。 */
  it('PREDICT 按原始顺序复制公式编码和花括号形参', async () => {
    const wrapper = mount(PredictFormula, {
      props: { code: 'power_kW', parameters: ['{进气温度}', '{湿度%}'] },
    })
    expect(wrapper.get('.katex-html').text()).toContain('{湿度%}')
    await wrapper.get('button').trigger('click')
    expect(copied).toHaveBeenCalledWith(
      "PREDICT('power_kW', {进气温度}, {湿度%})",
    )
  })
})

/** 验证图例与注释中的数学片段渲染为行内公式且保留参数名原文。 */
it('图例中的残差和注释中的阈值使用行内公式，参数名保留原文', () => {
  const wrapper = mount(FormulaBlock, {
    props: {
      spec: spec({
        legend: [{ symbol: 'eᵢ', text: '第 i 行的残差 yᵢ − β₀ − Σ βⱼ·xᵢⱼ' }],
        notes: ['当 I_j ≤ 0 时检查 top_k'],
      }),
    },
  })
  expect(
    wrapper.get('.dt-fx__legend li > span:nth-child(2) math').text(),
  ).toContain('∑')
  expect(wrapper.text()).toContain('时检查 top_k')
  expect(wrapper.findAll('math')).toHaveLength(4)
})
