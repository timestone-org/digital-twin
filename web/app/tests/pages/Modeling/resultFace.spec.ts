/** @fileoverview 验证结果视图的分区骨架、页签切换、折叠行为、四类截断提示及公式区布局。 */
import '@/testing/katexDom'
import type { ModelingNodeRun } from '@dt/contracts'
import { DtModal } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import FormulaBlock from '@/pages/Modeling/Canvas/components/FormulaBlock.vue'
import ProvenanceBar from '@/pages/Modeling/Canvas/components/ProvenanceBar.vue'
import ResultDialog from '@/pages/Modeling/Canvas/components/ResultDialog.vue'
import ReportBlocks from '@/pages/Modeling/Canvas/components/ReportBlocks.vue'
import ResultView from '@/pages/Modeling/Canvas/components/ResultView.vue'
import TruncationNotice from '@/pages/Modeling/Canvas/components/TruncationNotice.vue'
import UnknownView from '@/pages/Modeling/Canvas/components/UnknownView.vue'

// 示例数据帧主体载荷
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
  index_head: [1788331980000],
  head: [[1]],
  rows_truncated: false,
  cols_truncated: false,
  provenance: {
    table_codes: ['energy_log'],
    since: '2026-01-01T00:00:00Z',
    until: '2026-09-01T00:00:00Z',
    is_truncated: true,
  },
}

// 封装在端口键下的示例数据帧结果
const FRAME = { frame: FRAME_BODY }

/**
 * 构造示例报告块对象。
 * @param over 需要覆盖的块属性
 */
function blockOf(over: Record<string, unknown> = {}) {
  return {
    kind: 'rows',
    zone: 'step',
    port: '',
    title: '取数漏斗',
    tier: 0,
    payload: { before: 12, after: 8 },
    ...over,
  }
}

/**
 * 统计指定标记在文本中出现的次数。
 * @param text 待检索的完整文本
 * @param mark 目标子串标记
 */
function countOf(text: string, mark: string): number {
  return text.split(mark).length - 1
}

/**
 * 包装报告块列表为完整报告对象。
 * @param blocks 报告块列表
 */
function reportOf(blocks: Record<string, unknown>[]) {
  return { blocks, dropped: [], note: '' }
}

/** 四类截断提示文案的区分契约。 */
describe('四档截断各说各的', () => {
  /** 验证取数上限提示明确指出保留最新并舍弃更早数据。 */
  it('取数触顶说的是「更早的没进来」，方向不指反', () => {
    const text = mount(TruncationNotice, {
      props: { kind: 'source' },
    }).text()

    expect(text).toContain('最新')
    expect(text).toContain('更早')
  })

  /** 验证容量预算截断提示按标题列出被省略的报告块。 */
  it('字节预算那一档把丢掉的块照标题点名', () => {
    const text = mount(TruncationNotice, {
      props: { kind: 'budget', dropped: ['载荷热力', '前后叠图'] },
    }).text()

    expect(text).toContain('载荷热力')
    expect(text).toContain('前后叠图')
  })

  /** 验证容量预算截断提示说明仅影响说明保存而不影响计算结果。 */
  it('字节预算那一档说的是摘要装不下，不是数据没进来', () => {
    const text = mount(TruncationNotice, { props: { kind: 'budget' } }).text()

    expect(text).toContain('部分说明未保存')
    expect(text).toContain('本次计算结果不受影响')
    expect(text).not.toContain('取数')
    expect(text).not.toContain('重新运行')
  })

  /** 验证上游截断与当前步骤预算截断使用不同提示文案。 */
  it('上游被削与这一屏被削不是同一句话', () => {
    const upstream = mount(TruncationNotice, { props: { kind: 'upstream' } })
    const budget = mount(TruncationNotice, { props: { kind: 'budget' } })

    expect(upstream.text()).toContain('上游步骤')
    expect(upstream.text()).not.toBe(budget.text())
  })

  /** 验证缺少截断标记的历史运行提示重新运行。 */
  it('老运行没记这一项，说的是重跑而不是数据不全', () => {
    const text = mount(TruncationNotice, { props: { kind: 'missing' } }).text()

    expect(text).toContain('重新运行')
    expect(text).not.toContain('取数')
  })
})

/** 缺少报告对象时的兼容展示契约。 */
describe('没有讲解的运行退回升级前的样子', () => {
  /** 验证无报告数据时不渲染锚点导航与数据折叠条。 */
  it('report 为 null 时不摆锚点条、不折叠完整数据', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: null },
    })

    expect(wrapper.find('.dt-ml-result__anchors').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-result__toggle').exists()).toBe(false)
    expect(wrapper.text()).toContain('空值率')
  })

  /** 验证无报告数据时不渲染独立来源栏与额外截断说明。 */
  it('report 为 null 时不摆出处行，也不多说一句截断', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: null },
    })

    expect(wrapper.findComponent(ProvenanceBar).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('结果摘要达到容量上限')
  })

  /** 验证无报告数据时仍由表格自身展示数据来源。 */
  it('report 为 null 时出处由那张表自己印', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: null },
    })

    expect(countOf(wrapper.text(), '台账 energy_log')).toBe(1)
  })

  /** 验证空报告块列表不渲染任何分区或空态占位。 */
  it('一个块都没有的区整个不渲染，不摆空态', () => {
    const wrapper = mount(ReportBlocks, { props: { blocks: [] } })

    expect(wrapper.findAll('[data-zone]')).toHaveLength(0)
    expect(wrapper.text()).toBe('')
  })
})

/** 包含报告数据时的分区布局与交互契约。 */
describe('有讲解时铺成六区', () => {
  const REPORT = reportOf([
    blockOf(),
    blockOf({ kind: 'bins', zone: 'charts', title: '空值率分布' }),
  ])

  /** 验证锚点导航按分区顺序排列且末项为完整数据。 */
  it('锚点条按分区顺序摆，末位是完整数据', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: REPORT },
    })
    const names = wrapper
      .findAll('.dt-ml-result__anchor')
      .map((node) => node.text())

    expect(names).toEqual(['步骤概览', '对比图', '完整数据'])
  })

  /** 验证完整数据默认折叠并在标题上显示行列数。 */
  it('完整数据默认折叠，标题上写着点开有多少', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: REPORT },
    })

    expect(wrapper.find('.dt-ml-result__toggle').text()).toContain(
      '完整数据（500 行 × 2 列）',
    )
    expect(wrapper.text()).toContain('空值率分布')
    expect(wrapper.text()).not.toContain('中位')
    expect(wrapper.find('.dt-ml-result__scroll').exists()).toBe(false)
  })

  /** 验证展开折叠条后渲染内滚数据表。 */
  it('点开才渲染那张表，且套在内滚里', async () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: REPORT },
    })

    await wrapper.find('.dt-ml-result__toggle').trigger('click')

    expect(wrapper.find('.dt-ml-result__scroll').exists()).toBe(true)
    expect(wrapper.text()).toContain('中位')
  })

  /** 验证展开数据区后不重复渲染同名标题并带展开图标。 */
  it('点开之后「完整数据」只出现一个标题，折叠条带着展开指示', async () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: FRAME,
        report: reportOf([
          blockOf(),
          blockOf({ kind: 'bins', zone: 'table', title: '残差分布' }),
        ]),
      },
    })
    const toggle = wrapper.find('.dt-ml-result__toggle')
    expect(toggle.find('.dt-ml-result__chevron').exists()).toBe(true)

    await toggle.trigger('click')

    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(
      wrapper
        .findAll('.dt-ml-blocks__title')
        .filter((title) => title.text() === '完整数据'),
    ).toHaveLength(0)
  })

  /** 验证展开数据区后来源信息仅展示一次。 */
  it('点开之后出处只印一行，不是同一句话说两遍', async () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: REPORT },
    })

    await wrapper.find('.dt-ml-result__toggle').trigger('click')

    expect(countOf(wrapper.text(), '台账 energy_log')).toBe(1)
    expect(wrapper.findComponent(ProvenanceBar).exists()).toBe(true)
  })

  /** 验证摘要达到容量上限时在顶部展示预算截断提示。 */
  it('摘要被字节预算削过时在顶上说一句', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: REPORT, isPreviewTruncated: true },
    })
    const kinds = wrapper
      .findAllComponents(TruncationNotice)
      .map((notice) => notice.props('kind'))

    expect(kinds).toContain('budget')
  })

  /** 验证被省略的报告块按标题展示。 */
  it('降档丢掉的块照标题点名，不笼统说少了几块', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: FRAME,
        report: { ...REPORT, dropped: ['载荷热力'] },
      },
    })

    expect(wrapper.text()).toContain('载荷热力')
  })

  /** 验证被省略的报告块在块流留痕区内列出。 */
  it('丢掉的块摆进块流里，不是笼统在顶上说一句', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: FRAME,
        report: { ...REPORT, dropped: ['载荷热力'] },
      },
    })

    expect(wrapper.find('.dt-ml-blocks__gone').text()).toContain('载荷热力')
  })

  /** 验证存在降档说明文案时在界面中展示。 */
  it('降到最后一档时后端那句说明也印出来', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: FRAME,
        report: {
          ...REPORT,
          note: '这一步的讲解太大，只留下了每一步都有的那几行',
        },
      },
    })

    expect(wrapper.text()).toContain('只留下了每一步都有的那几行')
  })

  /** 验证存在报告数据时各输出单元使用卡片容器包裹。 */
  it('有讲解时每一路套一张卡', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: REPORT },
    })

    expect(wrapper.find('.dt-ml-result__unit').classes()).toContain('dt-card')
  })

  /** 验证无报告数据时输出单元不额外包裹卡片边框。 */
  it('没有讲解的老运行不套卡片', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: null },
    })

    expect(wrapper.find('.dt-ml-result__unit').classes()).not.toContain(
      'dt-card',
    )
  })

  /** 验证点击锚点项滚动至对应分区。 */
  it('点锚点滚到那一区', async () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: REPORT },
      attachTo: document.body,
    })
    const target = wrapper.find('[data-zone="charts"]').element
    const calls: unknown[] = []
    target.scrollIntoView = () => calls.push('scrolled')

    await wrapper.findAll('.dt-ml-result__anchor')[1]?.trigger('click')

    expect(calls).toEqual(['scrolled'])
    wrapper.unmount()
  })

  /** 验证时间轴块中的实际区间显示在来源信息栏。 */
  it('时间轴块里的实际区间印在出处行上', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: FRAME,
        report: reportOf([
          blockOf({
            kind: 'axis',
            zone: 'charts',
            title: '时间覆盖',
            payload: { actual_since: '2026-08-12T03:00:00Z' },
          }),
        ]),
      },
    })

    expect(wrapper.findComponent(ProvenanceBar).text()).toContain('实际取到')
  })

  /** 验证数据表折叠时顶部仍显示取数触顶告警。 */
  it('取数触顶在顶上说一次——那条表被折起来时也看得见', () => {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, report: REPORT },
    })

    expect(wrapper.findComponent(TruncationNotice).props('kind')).toBe('source')
  })
})

/** 多端口输出的页签切换与共享来源展示契约。 */
describe('多路输出摆成页签', () => {
  const PORTS = { train: FRAME_BODY, test: FRAME_BODY }
  const LABELS = { train: '训练集', test: '测试集' }
  const REPORT = reportOf([
    blockOf({ port: 'train', title: '训练段行数' }),
    blockOf({ port: 'test', title: '测试段行数' }),
  ])

  /** 验证多路输出每次仅展示当前激活端口的内容。 */
  it('一次只渲染一路，不把同一份账印两遍', () => {
    const wrapper = mount(ResultView, {
      props: { payload: PORTS, labels: LABELS, report: REPORT },
    })

    expect(wrapper.findAll('.dt-segmented__item')).toHaveLength(2)
    expect(wrapper.text()).toContain('训练段行数')
    expect(wrapper.text()).not.toContain('测试段行数')
  })

  /** 验证切换页签后展示对应端口的报告块。 */
  it('切到另一路就换成那一路的块', async () => {
    const wrapper = mount(ResultView, {
      props: { payload: PORTS, labels: LABELS, report: REPORT },
    })

    await wrapper.findAll('.dt-segmented__item')[1]?.trigger('click')

    expect(wrapper.text()).toContain('测试段行数')
    expect(wrapper.text()).not.toContain('训练段行数')
  })

  /** 验证多路来源一致时仅展示一份来源栏并附共享说明。 */
  it('两路出处一字不差时补一句说明，不把同一句话印两遍', () => {
    const wrapper = mount(ResultView, {
      props: { payload: PORTS, labels: LABELS, report: REPORT },
    })

    expect(wrapper.findAll('.dt-ml-result__shared')).toHaveLength(1)
    expect(wrapper.findAllComponents(ProvenanceBar)).toHaveLength(1)
  })
})

/** 详情加载中的骨架占位契约。 */
describe('详情还没拉回时占住位置', () => {
  /** 验证加载骨架按分区渲染固定占位高度。 */
  it('骨架高度按区固定，回来之后不跳版', () => {
    const wrapper = mount(ReportBlocks, { props: { pending: true } })
    const holds = wrapper
      .findAll('.dt-ml-blocks__hold')
      .map((node) => node.attributes('style'))

    expect(holds).toEqual(['height: 3rem;', 'height: 6rem;', 'height: 14rem;'])
  })
})

/** 来源信息栏与全量下载入口的展示契约。 */
describe('出处那一行', () => {
  /** 验证存在实际区间时并排展示请求区间与实际取到区间。 */
  it('触顶时请求区间与实际区间并排两行', () => {
    const text = mount(ProvenanceBar, {
      props: {
        tableCodes: ['energy_log'],
        since: '2026-01-01T00:00:00Z',
        until: null,
        actualSince: '2026-08-12T03:00:00Z',
        actualUntil: null,
        downloadTarget: null,
      },
    }).text()

    expect(text).toContain('请求')
    expect(text).toContain('实际取到')
    expect(text).toContain('2026/8/12')
  })

  /** 验证无实际区间时仅展示请求区间。 */
  it('没有实际区间时只印请求那一行，不编一个出来', () => {
    const text = mount(ProvenanceBar, {
      props: {
        tableCodes: ['energy_log'],
        since: '2026-01-01T00:00:00Z',
        until: null,
        actualSince: null,
        actualUntil: null,
        downloadTarget: null,
      },
    }).text()

    expect(text).not.toContain('实际取到')
    expect(text).toContain('energy_log')
  })

  /** 验证缺失台账来源时仅展示时间区间而不留空标签。 */
  it('取不到台账来源时只印时间区间，不留一个空标签', () => {
    const bare = {
      tableCodes: [],
      since: '2026-01-01T00:00:00Z',
      until: null,
      actualUntil: null,
      downloadTarget: null,
    }
    const asked = mount(ProvenanceBar, {
      props: { ...bare, actualSince: null },
    })
    const truncated = mount(ProvenanceBar, {
      props: { ...bare, actualSince: '2026-08-12T03:00:00Z' },
    })

    expect(asked.text()).not.toContain('台账')
    expect(asked.text()).toContain('2026/1/1')
    expect(truncated.text()).not.toContain('台账')
    expect(truncated.text()).toContain('实际取到')
  })

  /** 验证存在导出目标时渲染下载全量结果按钮。 */
  it('留了全量结果时给认证下载按钮', () => {
    const link = mount(ProvenanceBar, {
      props: {
        tableCodes: [],
        since: null,
        until: null,
        actualSince: null,
        actualUntil: null,
        downloadTarget: { runId: 'r1', nodeId: 'n1', port: 'frame' },
      },
    }).find('button')

    expect(link.attributes('type')).toBe('button')
    expect(link.text()).toBe('下载全量结果')
  })

  /** 验证无导出目标时不渲染下载入口。 */
  it('这次运行没留全量结果时不摆链接，不给一个点了没用的入口', () => {
    const wrapper = mount(ProvenanceBar, {
      props: {
        tableCodes: ['energy_log'],
        since: null,
        until: null,
        actualSince: null,
        actualUntil: null,
        downloadTarget: null,
      },
    })

    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('下载全量结果')
  })

  /** 验证仅导出清单中包含的端口才透传下载目标。 */
  it('只有 exported_ports 里点了名的那一路才拿得到下载地址', () => {
    const shared = {
      payload: FRAME,
      report: reportOf([blockOf()]),
      runId: 'r1',
      nodeId: 'n1',
    }
    const kept = mount(ResultView, {
      props: { ...shared, exportedPorts: ['frame'] },
    })
    const gone = mount(ResultView, { props: { ...shared, exportedPorts: [] } })

    expect(kept.findComponent(ProvenanceBar).props('downloadTarget')).toEqual({
      runId: 'r1',
      nodeId: 'n1',
      port: 'frame',
    })
    expect(gone.findComponent(ProvenanceBar).props('downloadTarget')).toBeNull()
  })
})

/** 未知输出格式的兜底视图契约。 */
describe('认不出的那一路', () => {
  /** 验证未知输出展示说明文本及折叠原文内容。 */
  it('照实说明加折叠原文，不是一片空白', () => {
    const wrapper = mount(UnknownView, {
      props: {
        note: '本次运行的结果摘要已用满预算',
        raw: { kind: '将来某种' },
      },
    })

    expect(wrapper.text()).toContain('本次运行的结果摘要已用满预算')
    expect(wrapper.find('pre').text()).toContain('将来某种')
  })

  /** 验证缺少说明文本时展示默认格式识别失败提示。 */
  it('后端一句说明都没给时也给一句照实的话', () => {
    const wrapper = mount(UnknownView, { props: { note: '', raw: {} } })

    expect(wrapper.text()).toContain('无法识别该输出的格式')
  })
})

/** 结果弹窗的加载态、错误重试、结果展示与宽度契约。 */
describe('结果弹窗', () => {
  const DETAIL: ModelingNodeRun = {
    node_id: 'n1',
    operator: 'ledger_source',
    alias: null,
    ordinal: 1,
    status: 'succeeded',
    duration_ms: 12,
    has_preview: true,
    error_text: null,
    preview: FRAME,
    is_preview_truncated: false,
    exported_ports: [],
    report: null,
    fitted: null,
  }

  /**
   * 挂载结果弹窗组件。
   * @param detail 节点运行详情对象
   * @param error 加载错误提示文本
   */
  function open(detail: ModelingNodeRun | null, error = '') {
    return mount(ResultDialog, {
      props: {
        detail,
        labels: {},
        runId: 'r1',
        nodeId: 'n1',
        config: {},
        error,
      },
      attachTo: document.body,
    })
  }

  /** 验证详情加载失败时展示错误原因并触发重试事件。 */
  it('详情拉取失败时说出原因并给重试，不让骨架一直转', async () => {
    const wrapper = open(null, '没有查看权限')

    expect(document.body.textContent).toContain('没有查看权限')
    expect(document.body.querySelector('.dt-ml-blocks__hold')).toBeNull()
    const retry = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '重试',
    )
    retry?.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('retry')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证详情未就绪时展示固定数量的骨架占位。 */
  it('详情还没拉回来时摆骨架，不是一片空白', () => {
    const wrapper = open(null)

    expect(document.body.querySelectorAll('.dt-ml-blocks__hold')).toHaveLength(
      3,
    )
    wrapper.unmount()
  })

  /** 验证详情就绪后切换为结果视图并移除骨架。 */
  it('详情回来了就换成结果面', () => {
    const wrapper = open(DETAIL)

    expect(document.body.textContent).toContain('500 行 × 2 列')
    expect(document.body.querySelector('.dt-ml-blocks__hold')).toBeNull()
    wrapper.unmount()
  })

  /** 验证结果弹窗配置响应式宽屏尺寸。 */
  it('弹窗宽度给到 72rem，窄屏按视口收', () => {
    const wrapper = open(DETAIL)

    expect(wrapper.findComponent(DtModal).props('width')).toBe(
      'min(72rem, 92vw)',
    )
    wrapper.unmount()
  })
})

/** 公式区的渲染、代入态与快照配置契约。 */
describe('④ 区的公式', () => {
  const MODEL = {
    model: {
      kind: 'model',
      algo: 'linear_regression',
      task: 'regression',
      hyper_params: { use_intercept: true },
      feature_keys: ['温度', '负荷'],
      target_key: '能耗',
      serving_channel: 'json',
      fitted: { coef: { 温度: 2, 负荷: 3 }, intercept: 5 },
    },
  }

  /**
   * 挂载带模型与报告数据的结果视图组件。
   * @param over 需要覆盖的组件属性
   */
  function opened(over: Record<string, unknown> = {}) {
    return mount(ResultView, {
      props: {
        payload: MODEL,
        report: reportOf([blockOf({ zone: 'stats', title: '训练分与测试分' })]),
        code: 'linear_regression',
        config: {},
        ...over,
      },
    })
  }

  /** 验证线性拟合模型展示代入实际系数后的公式。 */
  it('线性拟合摆得出代入了系数的那一行整式', () => {
    const row = opened().get('.dt-fx__row')
    expect(row.get('math mover').text()).toBe('y^')
    expect(row.get('.katex-html').text()).toContain('=5+2⋅温度+3⋅负荷')
  })

  /** 验证公式块默认展开代入态。 */
  it('代入态默认就是展开的，不用点一下才看得到', () => {
    const spec = opened().findComponent(FormulaBlock).props('spec')

    expect(spec?.id).toBe('predict')
    expect(spec?.isOpen).toBe(true)
  })

  /** 验证符号表达式与代入表达式同时展示。 */
  it('符号态那一行也在，且与代入态不是同一串', () => {
    expect(opened().get('.dt-fx__legend msub').text()).toBe('β0')
  })

  /** 验证计算公式渲染在公式分区内且不重复生成分区。 */
  it('公式摆在 ④ 区里，不另起一个同名分区', () => {
    const zones = opened()
      .findAll('[data-zone]')
      .map((one) => one.attributes('data-zone'))

    expect(zones).toEqual(['stats', 'formula'])
    expect(countOf(opened().text(), '计算公式')).toBe(2)
  })

  /** 验证锚点导航包含计算公式入口。 */
  it('锚点条上多出「计算公式」这一格', () => {
    const anchors = opened()
      .findAll('.dt-ml-result__anchor')
      .map((one) => one.text())

    expect(anchors).toContain('计算公式')
  })

  /** 验证公式代入使用运行快照中的阈值配置。 */
  it('阈值这类只在 config 里的参数照那份快照代进去', () => {
    const text = opened({
      payload: {
        model: {
          ...MODEL.model,
          algo: 'logistic_regression',
          fitted: { coef: { 温度: 2 }, intercept: 5, classes: [0, 1] },
        },
      },
      code: 'logistic_regression',
      config: { positive_threshold: 0.7 },
    }).text()

    expect(text).toContain('0.7')
    expect(text).not.toContain('p(x) ≥ 0.5')
  })

  /** 验证无报告数据时不展示公式块。 */
  it('没有讲解的老运行一条公式都不摆', () => {
    expect(opened({ report: null }).findComponent(FormulaBlock).exists()).toBe(
      false,
    )
  })

  /** 验证未配置公式的算子不渲染空的公式分区。 */
  it('没登记公式的算子照旧不摆 ④ 区，不留一格空标题', () => {
    const zones = opened({ code: '还没登记进公式表的算子' })
      .findAll('[data-zone]')
      .map((one) => one.attributes('data-zone'))

    expect(zones).toEqual(['stats'])
  })
})

/** 公式区随有效块流定位与分区排序契约。 */
describe('④ 区跟着有块的那一段块流走', () => {
  const SEATS = ['step', 'stats', 'charts', 'formula', 'table']

  const PCA_FORMULA = {
    kind: 'fits',
    zone: 'formula',
    port: 'frame',
    title: '主成分的线性组合',
    tier: 1,
    payload: {
      method: 'pca',
      train_rows: 500,
      total_rows: 500,
      by_column: [{ key: 'pc1', weight: 0.6, center: 1 }],
    },
  }

  const MODEL = {
    model: {
      kind: 'model',
      algo: 'linear_regression',
      task: 'regression',
      hyper_params: { use_intercept: true },
      feature_keys: ['温度'],
      target_key: '能耗',
      serving_channel: 'json',
      fitted: { coef: { 温度: 2 }, intercept: 5 },
    },
  }

  const CASES: readonly {
    label: string
    props: Record<string, unknown>
    zones: string[]
  }[] = [
    {
      label: '纯端口级的 filter_rows',
      props: {
        report: reportOf([
          blockOf({ port: 'frame', title: '条件过滤' }),
          blockOf({ port: 'frame', zone: 'stats', title: '留下多少行' }),
        ]),
        code: 'filter_rows',
        config: { op: 'gte', column: '功率', value: 3 },
      },
      zones: ['step', 'stats', 'formula'],
    },
    {
      label: '端口级且自带 ④ 区块的 pca',
      props: {
        report: reportOf([
          blockOf({ port: 'frame', title: '压缩说明' }),
          blockOf({ port: 'frame', zone: 'charts', title: '解释方差与载荷' }),
          PCA_FORMULA,
        ]),
        code: 'pca',
      },
      zones: ['step', 'charts', 'formula'],
    },
    {
      label: '纯节点级的 linear_regression',
      props: {
        payload: MODEL,
        report: reportOf([
          blockOf({ title: '拟合概况' }),
          blockOf({ zone: 'stats', title: '训练分与测试分' }),
        ]),
        code: 'linear_regression',
      },
      zones: ['step', 'stats', 'formula'],
    },
    {
      label: '节点级且自带 ④ 区块的 linear_regression',
      props: {
        payload: MODEL,
        report: reportOf([
          blockOf({ title: '拟合概况' }),
          { ...PCA_FORMULA, port: '', title: '系数与可比贡献' },
        ]),
        code: 'linear_regression',
      },
      zones: ['step', 'formula'],
    },
    {
      label: '两路输出的 split_dataset',
      props: {
        payload: { train: FRAME_BODY, test: FRAME_BODY },
        report: reportOf([blockOf({ title: '切分的账' })]),
        code: 'split_dataset',
        config: { test_ratio: 0.2 },
      },
      zones: ['step', 'formula'],
    },
  ]

  /**
   * 挂载结果视图并提取自上而下的分区标识序列。
   * @param props 传给结果视图的属性集合
   */
  function zonesOf(props: Record<string, unknown>): string[] {
    const wrapper = mount(ResultView, {
      props: { payload: FRAME, config: {}, ...props },
    })
    const found = wrapper
      .findAll('[data-zone]')
      .map((one) => one.attributes('data-zone') ?? '')
    wrapper.unmount()
    return found
  }

  /** 验证各类算子的分区顺序符合预期列表。 */
  it('四类算子的分区序列都照 ZONE_ORDER 排', () => {
    for (const one of CASES) {
      expect([one.label, zonesOf(one.props)]).toEqual([one.label, one.zones])
    }
  })

  /** 验证分区索引单调递增，公式区不会前置到顶部。 */
  it('分区座次一路单调不减，④ 区不会被顶到整屏最上面', () => {
    for (const one of CASES) {
      const seats = zonesOf(one.props).map((zone) => SEATS.indexOf(zone))

      expect([one.label, seats]).toEqual([
        one.label,
        [...seats].sort((left, right) => left - right),
      ])
    }
  })

  /** 验证同一视图仅出现一个公式分区。 */
  it('同一屏只出现一个「计算公式」', () => {
    for (const one of CASES) {
      const seats = zonesOf(one.props).filter((zone) => zone === 'formula')

      expect([one.label, seats.length]).toEqual([one.label, 1])
    }
  })
})
