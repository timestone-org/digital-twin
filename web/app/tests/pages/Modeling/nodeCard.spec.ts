/**
 * @fileoverview 节点卡片：每个端口一个具名接点、错误摘要、卡片上那行结果数字，
 * 以及拉线时兼容端口要看得出来。
 */
import type {
  ModelingGraphNode,
  ModelingNodeRun,
  ModelingOperator,
} from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ModelingNode from '@/pages/Modeling/Canvas/components/ModelingNode.vue'
import {
  PORT_NAME_ATTR,
  PORT_SIDE_ATTR,
} from '@/pages/Modeling/Canvas/scripts/portHits'
import type { NodeRunState } from '@/pages/Modeling/Canvas/scripts/nodeState'

function spec(): ModelingOperator {
  const port = (name: string) => ({
    name,
    contract: 'frame',
    label: name,
    is_required: true,
    description: '',
  })
  return {
    code: 'join',
    name: '两表相接',
    description: '',
    category: 'preprocess',
    spec_version: '1',
    icon: 'workflow',
    inputs: [port('left'), port('right')],
    outputs: [port('out')],
    config_schema: {},
    fit_required: false,
    serving_enabled: false,
    serving_window_required: false,
    serving_channel: 'json',
  }
}

const NODE: ModelingGraphNode = {
  id: 'n1',
  operator: 'join',
  alias: '',
  position: { left: 0, top: 0 },
  config: {},
}

interface Over {
  spec?: ModelingOperator | undefined
  state?: NodeRunState
  errorText?: string
  headline?: string
  hasResult?: boolean
  openPorts?: ReadonlySet<string> | null
  node?: ModelingGraphNode
}

function open(over: Over = {}) {
  return mount(ModelingNode, {
    props: {
      node: over.node ?? NODE,
      spec: 'spec' in over ? over.spec : spec(),
      runtime: {
        state: over.state ?? 'idle',
        errorText: over.errorText ?? '',
        headline: over.headline ?? '',
        hasResult: over.hasResult ?? false,
      },
      isSelected: false,
      isReadonly: false,
      openPorts: over.openPorts ?? null,
    },
  })
}

describe('节点卡片', () => {
  it('每个端口一个具名接点，多输入算子分得清主副', () => {
    const names = open()
      .findAll(`[${PORT_NAME_ATTR}]`)
      .map((el) => el.attributes(PORT_NAME_ATTR))

    expect(names).toEqual(['left', 'right', 'out'])
  })

  it('入口与出口分得开，命中测试才认得出方向', () => {
    const sides = open()
      .findAll(`[${PORT_SIDE_ATTR}]`)
      .map((el) => el.attributes(PORT_SIDE_ATTR))

    expect(sides).toEqual(['in', 'in', 'out'])
  })

  it('失败时把后端那句错误显示在卡片上', () => {
    const wrapper = open({
      state: 'failed',
      errorText: '台账 energy_log 不存在',
    })

    expect(wrapper.text()).toContain('台账 energy_log 不存在')
    expect(wrapper.classes()).toContain('dt-ml-node--failed')
  })

  // ⚠ 卡片上那行是单行省略号，长报错只剩十来个字；悬停要看得到全文
  it('错误全文挂在悬停提示上', () => {
    const wrapper = open({ state: 'failed', errorText: '列 x 不存在于上游' })

    expect(wrapper.get('.dt-ml-node__error').attributes('title')).toBe(
      '列 x 不存在于上游',
    )
  })

  it('没有结果时不给「结果」那颗键', () => {
    expect(open({ state: 'succeeded' }).text()).not.toContain('结果')
  })

  it('认不出算子时用节点自己的 operator 顶上，不显示成空标题', () => {
    expect(open({ spec: undefined }).text()).toContain('join')
  })

  it('改过名就显示改的那个名字', () => {
    const wrapper = open({ node: { ...NODE, alias: '剔除异常行' } })

    expect(wrapper.text()).toContain('剔除异常行')
    expect(wrapper.text()).toContain('两表相接')
  })

  it('跑完之后那行数字直接印在卡片上，不用点开弹窗', () => {
    expect(
      open({ state: 'succeeded', headline: '1,200 行 × 8 列' }).text(),
    ).toContain('1,200 行 × 8 列')
  })

  it('有错误时错误优先，不与结果数字挤在一起', () => {
    const wrapper = open({
      state: 'failed',
      errorText: '目标列必须是数值列',
      headline: '1,200 行 × 8 列',
    })

    expect(wrapper.text()).toContain('目标列必须是数值列')
    expect(wrapper.text()).not.toContain('1,200 行')
  })

  it('双击卡片就是看参数——最常用的那一下不该只能点小按钮', async () => {
    const wrapper = open()

    await wrapper.trigger('dblclick')

    expect(wrapper.emitted('openConfig')).toHaveLength(1)
  })

  it('拉线时接得住的口高亮、接不住的口变淡', () => {
    const wrapper = open({ openPorts: new Set(['in:left']) })

    const ports = wrapper.findAll(`[${PORT_NAME_ATTR}]`)
    expect(ports[0]?.classes()).toContain('dt-ml-node__port--open')
    expect(ports[1]?.classes()).toContain('dt-ml-node__port--shut')
    expect(ports[2]?.classes()).toContain('dt-ml-node__port--shut')
  })

  it('没在拉线时所有口都是常态，不平白变淡', () => {
    const ports = open().findAll(`[${PORT_NAME_ATTR}]`)

    expect(ports[0]?.classes()).not.toContain('dt-ml-node__port--shut')
    expect(ports[0]?.classes()).not.toContain('dt-ml-node__port--open')
  })
})

it('输出标签旁的观察动作上报具名端口，历史回看只展示端口名称', async () => {
  const wrapper = open()
  const button = wrapper.get('button[aria-label="给「out」添加可视化"]')
  await button.trigger('click')
  expect(wrapper.emitted('observe')).toEqual([['out']])
  await wrapper.setProps({ isReadonly: true })
  expect(wrapper.find('.dt-ml-node__observe').exists()).toBe(false)
  expect(wrapper.get('[data-port-name="out"]').text()).toBe('out')
})

it('过期结果保留回看入口，在当前配置中收起旧训练数值', async () => {
  const wrapper = open({ headline: '9,999 行', hasResult: true })
  await wrapper.setProps({ isStale: true })
  expect(wrapper.text()).toContain('上次结果')
  expect(wrapper.text()).toContain('重新训练')
  expect(wrapper.text()).not.toContain('9,999')
})

it('实测切分行数同时显示在卡上，缩小后仍辨认两端数量与比例', async () => {
  const wrapper = open({
    node: { ...NODE, operator: 'split_dataset' },
    hasResult: true,
  })
  const detail: ModelingNodeRun = {
    node_id: 'n1',
    alias: null,
    operator: 'split_dataset',
    ordinal: 1,
    status: 'succeeded',
    duration_ms: 15,
    has_preview: true,
    error_text: null,
    fitted: null,
    exported_ports: [],
    is_preview_truncated: false,
    report: null,
    preview: {
      train: { kind: 'frame', shape: { rows: 30, cols: 9 } },
      test: { kind: 'frame', shape: { rows: 10, cols: 9 } },
    },
  }
  await wrapper.setProps({
    runtime: {
      state: 'succeeded',
      errorText: '',
      hasResult: true,
      headline: '',
      detail,
    },
    isOverview: true,
  })
  expect(wrapper.get('[role="img"]').attributes('aria-label')).toBe(
    '训练占 75%，测试占 25%',
  )
  expect(wrapper.get('.dt-ml-node__facts').text()).toContain('训练集30 行')
  expect(wrapper.get('.dt-ml-node__facts').text()).toContain('测试集10 行')
  expect(wrapper.find('.dt-ml-node__settings').exists()).toBe(false)
  await wrapper.setProps({
    runtime: {
      state: 'succeeded',
      errorText: '',
      hasResult: true,
      headline: '',
      detail: { ...detail, preview: {}, is_preview_truncated: true },
    },
  })
  expect(wrapper.text()).toContain('摘要已裁剪')
})

it('配置、冻结目标和受限来源同卡可核对，参数与结果按钮各自触发一次', async () => {
  const specWithConfig = {
    ...spec(),
    config_schema: {
      type: 'object',
      properties: { limit: { type: 'integer', title: '上限', default: 2 } },
    },
  }
  const wrapper = open({ spec: specWithConfig, hasResult: true })
  const detail: ModelingNodeRun = {
    operator: 'regression_model',
    node_id: 'n1',
    alias: null,
    ordinal: 0,
    status: 'succeeded',
    duration_ms: null,
    has_preview: true,
    error_text: null,
    is_preview_truncated: false,
    report: null,
    fitted: null,
    exported_ports: [],
    preview: {
      model: { kind: 'model', target_key: '功率', feature_keys: ['x'] },
      scored: {
        kind: 'frame',
        shape: { rows: 5, cols: 3 },
        provenance: { is_truncated: true },
      },
    },
  }
  await wrapper.setProps({
    runtime: {
      state: 'succeeded',
      errorText: '',
      headline: '',
      hasResult: true,
      detail,
    },
    inputLabels: { left: '供水温度', right: '气温' },
  })
  expect(wrapper.text()).toContain('上限2')
  expect(wrapper.text()).toContain('目标 · 功率')
  expect(wrapper.text()).toContain('触及行数上限')
  expect(wrapper.get('[data-port-name="left"]').text()).toContain('供水温度')
  for (const button of wrapper.findAll('.dt-ml-node__action'))
    await button.trigger('click')
  expect(wrapper.emitted('openConfig')).toHaveLength(1)
  expect(wrapper.emitted('openResult')).toHaveLength(1)
})

it('日期范围分别显示起止两行，单个很长的字段保留完整文字', () => {
  const specWithWindow = {
    ...spec(),
    code: 'ledger_source',
    config_schema: {
      type: 'object',
      properties: {
        table_code: { type: 'string', title: '台账' },
        since: { type: 'string', title: '起始', 'x-dt-widget': 'moment' },
        until: { type: 'string', title: '截止', 'x-dt-widget': 'moment' },
      },
    },
  }
  const source = '华北一号站冷冻水总管每十五分钟修订后能耗台账'
  const wrapper = open({
    spec: specWithWindow,
    node: {
      ...NODE,
      operator: 'ledger_source',
      config: {
        table_code: source,
        since: '2026-11-01T00:00:00Z',
        until: '2026-11-03T00:00:00Z',
      },
    },
  })
  const range = wrapper
    .get('.dt-ml-node__settings')
    .findAll('[data-time-bound]')
  expect(range.map((el) => el.attributes('data-time-bound'))).toEqual([
    'since',
    'until',
  ])
  expect(range.every((el) => el.text().includes('2026'))).toBe(true)
  expect(wrapper.get('.dt-ml-node__settings').text()).toContain(source)
})
