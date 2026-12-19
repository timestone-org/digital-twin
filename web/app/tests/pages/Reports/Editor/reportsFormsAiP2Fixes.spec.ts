/**
 * @fileoverview 回归测试：MetricFormDialog 表达式偏移归零与重开重载列（BUG-299/306）、
 * NodeDialog 保留空精度与条件文本免校验（BUG-300/302）、混源与陈旧 table 图表口径（BUG-304）、
 * 外部来源 at_bucket 免填窗口（BUG-305）及报告 AI 快照体积硬上限（BUG-312）。
 */
import type {
  AssistantToolCall,
  DatasetColumn,
  DatasetTableSummary,
  ReportBody,
  ReportDocument,
  ReportMetric,
} from '@dt/contracts'
import { DtButton, DtInput, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as datasetApi from '@/api/dataset'
import MetricFormDialog from '@/pages/Reports/Editor/components/MetricFormDialog.vue'
import NodeDialog from '@/pages/Reports/Editor/components/NodeDialog.vue'
import { createReportSurface } from '@/pages/Reports/Editor/scripts/aiSurface'
import {
  formError,
  formFromNode,
  nodeFromForm,
  usesOwnPeriodSource,
} from '@/pages/Reports/Editor/scripts/nodeForm'

const STAMP = '2026-09-01T00:00:00Z'

function makeTable(id: string, code: string): DatasetTableSummary {
  return {
    id,
    code,
    name: `台账-${code}`,
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 300_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 1,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

function makeColumn(key: string, name: string): DatasetColumn {
  return {
    id: key,
    table_id: 't1',
    key,
    name,
    unit: null,
    decimals: 2,
    data_type: 'number',
    source: 'manual',
    agg: 'last',
    node_key: null,
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

function makeCall(
  name: string,
  args: Record<string, unknown>,
): AssistantToolCall {
  return { call_id: `call-${name}`, name, arguments: args }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('BUG-299 & BUG-305 & BUG-306: MetricFormDialog 表达式归零、外部来源 at_bucket 与同源重开重载', () => {
  it('切到 expr 模式保存时归零残余非法偏移与窗口，不发出 NaN', async () => {
    vi.spyOn(datasetApi, 'listDatasetColumns').mockResolvedValue([
      makeColumn('kwh', '用电量'),
    ])
    const wrapper = mount(MetricFormDialog, {
      props: {
        modelValue: true,
        metric: null,
        metrics: [
          { name: '基线', mode: 'latest', table: 'energy', key: 'kwh' },
        ],
        tables: [makeTable('t1', 'energy')],
      },
      global: { stubs: { teleport: true } },
    })

    const inputBy = (label: string) =>
      wrapper
        .findAllComponents(DtInput)
        .find((item) => item.props('label') === label)
    const selectBy = (label: string) =>
      wrapper
        .findAllComponents(DtSelect)
        .find((item) => item.props('label') === label)

    inputBy('指标名称')?.vm.$emit('update:modelValue', '增长率')
    inputBy('报告期偏移')?.vm.$emit('update:modelValue', 'abc')
    inputBy('取数窗口（可选）')?.vm.$emit('update:modelValue', 'bad')
    selectBy('取数方式')?.vm.$emit('update:modelValue', 'expr')
    await flushPromises()
    inputBy('指标表达式')?.vm.$emit('update:modelValue', '{基线}*2')
    await flushPromises()

    await wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text() === '确认添加')
      ?.trigger('click')

    const saved = wrapper.emitted<ReportMetric[][]>('save')?.[0]?.[0]
    expect(saved?.[1]).toMatchObject({
      name: '增长率',
      mode: 'expr',
      offset: 0,
      window: null,
      anchor: 'period',
      expr: '{基线}*2',
    })
    wrapper.unmount()
  })

  it('同源重开时重新加载更新后的 API 列并可在台账加载失败后重试恢复', async () => {
    const colSpy = vi
      .spyOn(datasetApi, 'listDatasetColumns')
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce([makeColumn('kwh', '用电量')])

    const initialApi = [
      {
        code: 'ems',
        name: '能耗接口',
        connection: 'c1',
        path: '/ems',
        columns: [
          {
            key: 'old_k',
            name: '旧列',
            pointer: '/a',
            data_type: 'number' as const,
          },
        ],
      },
    ]
    const updatedApi = [
      {
        code: 'ems',
        name: '能耗接口',
        connection: 'c1',
        path: '/ems',
        columns: [
          {
            key: 'new_k',
            name: '新列',
            pointer: '/b',
            data_type: 'number' as const,
          },
        ],
      },
    ]

    const wrapper = mount(MetricFormDialog, {
      props: {
        modelValue: true,
        metric: {
          name: '接口值',
          mode: 'at_bucket',
          table: 'api:ems',
          key: 'old_k',
        },
        metrics: [
          { name: '接口值', mode: 'at_bucket', table: 'api:ems', key: 'old_k' },
        ],
        tables: [makeTable('t1', 'energy')],
        apiSources: initialApi,
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    // BUG-305: api:* 来源在 at_bucket 模式下不再卡在隐藏的 window 必填校验上
    await wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text() === '保存指标修改')
      ?.trigger('click')
    expect(wrapper.emitted('save')?.[0]?.[0]).toEqual([
      expect.objectContaining({
        name: '接口值',
        mode: 'at_bucket',
        table: 'api:ems',
        key: 'old_k',
        window: null,
      }),
    ])

    // BUG-306: API 列更新后以同一 tableId 重开弹窗必须刷新字段列表
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({
      modelValue: true,
      apiSources: updatedApi,
      metric: {
        name: '接口值',
        mode: 'latest',
        table: 'api:ems',
        key: 'new_k',
      },
    })
    await flushPromises()
    const fieldSelect = wrapper
      .findAllComponents(DtSelect)
      .find((item) => item.props('label') === '数据字段')
    expect(fieldSelect?.props('modelValue')).toBe('new_k')

    // BUG-306: 台账首次拉列失败后关闭再重开同台账必须重新请求并恢复
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({
      modelValue: true,
      metric: { name: '台账值', mode: 'latest', table: 'energy', key: 'kwh' },
    })
    await flushPromises()
    expect(colSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('请求失败，请重试')

    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(colSpy).toHaveBeenCalledTimes(2)
    expect(
      wrapper
        .findAllComponents(DtSelect)
        .find((item) => item.props('label') === '数据字段')
        ?.props('modelValue'),
    ).toBe('kwh')
    wrapper.unmount()
  })
})

describe('BUG-300 & BUG-302 & BUG-304: NodeDialog/nodeForm 精度、条件文本与混源图表口径', () => {
  it('metricRef 保留 precision=null 为空串，condText 不被隐藏 precision 阻塞', () => {
    let seq = 0
    const makeId = () => `s-${++seq}`
    const refNode: ReportDocument = {
      type: 'metricRef',
      attrs: { expr: '{用电}', precision: null, unit: 'kWh' },
    }
    const refForm = formFromNode(refNode, makeId)
    expect(refForm.precision).toBe('')
    expect(formError(refForm)).toBe('')
    expect(nodeFromForm(refForm, refNode).attrs?.['precision']).toBeNull()

    const condNode: ReportDocument = {
      type: 'condText',
      attrs: { expr: 'IF({a}>0, "高", "低")', precision: null },
    }
    const condForm = formFromNode(condNode, makeId)
    expect(formError(condForm)).toBe('')
  })

  it('混源图表或陈旧 attrs.table 按实际序列判定外部来源并正确保护 anchor/window', async () => {
    vi.spyOn(datasetApi, 'listDatasetTables').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    let seq = 0
    const makeId = () => `c-${++seq}`

    // 陈旧 attrs.table='api:old' 但实际序列均为台账：保留 window 与 anchor='latest'
    const staleApiNode: ReportDocument = {
      type: 'dsChart',
      attrs: {
        table: 'api:old',
        kind: 'line',
        window: '7d',
        anchor: 'latest',
        series: [{ table: 'energy', key: 'kwh', offset: 0 }],
      },
    }
    const staleForm = formFromNode(staleApiNode, makeId)
    expect(staleForm.source).toBe('energy')
    expect(usesOwnPeriodSource(staleForm)).toBe(false)
    expect(nodeFromForm(staleForm, staleApiNode).attrs).toMatchObject({
      table: 'energy',
      window: '7d',
      anchor: 'latest',
    })

    // 混源图表（台账 + api:*）：任一序列为外部来源则清空节点级 window/anchor 以匹配后端校验
    const mixedNode: ReportDocument = {
      type: 'dsChart',
      attrs: {
        table: 'energy',
        kind: 'line',
        window: '7d',
        anchor: 'latest',
        series: [
          { table: 'energy', key: 'kwh', offset: -1 },
          { table: 'api:ems', key: 'p', offset: -1 },
        ],
      },
    }
    const mixedForm = formFromNode(mixedNode, makeId)
    expect(usesOwnPeriodSource(mixedForm)).toBe(true)
    expect(formError({ ...mixedForm, window: 'invalid' })).toBe('')
    expect(nodeFromForm(mixedForm, mixedNode).attrs).toMatchObject({
      window: null,
      anchor: 'period',
      series: [
        expect.objectContaining({ table: 'energy', offset: -1 }),
        expect.objectContaining({ table: 'api:ems', offset: 0 }),
      ],
    })

    // NodeDialog 在混源图表时隐藏取数窗口并提示外部来源说明
    const wrapper = mount(NodeDialog, {
      props: { modelValue: true, metrics: [], node: mixedNode },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('已在对应数据来源卡片中配置')
    wrapper.unmount()
  })
})

describe('BUG-305 & BUG-312: Report AI Surface 外部 at_bucket 与快照体积硬上限', () => {
  it('report.upsert_metric 允许 api:/collect: 来源在 at_bucket 下不传 window 并归零周期字段', async () => {
    let draft: ReportBody = {
      name: '月报',
      granularity: 'month',
      metrics: [],
      page_json: {},
      doc_json: { type: 'doc', content: [] },
    }
    const surface = createReportSurface({
      templateId: () => 'r1',
      draft: () => draft,
      setDraft: (next) => {
        draft = next
      },
      canEdit: () => true,
      insert: vi.fn(),
      validate: vi.fn(),
      preview: vi.fn(),
      showPreview: vi.fn(),
    })

    await surface.run(
      makeCall('report.upsert_metric', {
        name: '接口桶值',
        mode: 'at_bucket',
        table: 'api:ems',
        key: 'power',
        offset: -1,
        anchor: 'latest',
      }),
    )
    expect(draft.metrics?.[0]).toEqual({
      name: '接口桶值',
      mode: 'at_bucket',
      table: 'api:ems',
      key: 'power',
      offset: 0,
      anchor: 'period',
      window: null,
    })
  })

  it('海量指标与超长属性数组下 snapshot() 始终严格受限于预算内', () => {
    const metrics: ReportMetric[] = Array.from({ length: 300 }, (_, i) => ({
      name: `指标_${i}`,
      mode: 'expr',
      expr: '{基线}+' + '1+'.repeat(600) + '1',
      unit: 'kWh',
      offset: 0,
      anchor: 'period',
      table: null,
      key: null,
      agg: 'avg',
      window: null,
    }))
    const content: ReportDocument[] = Array.from({ length: 120 }, (_, i) => ({
      type: 'dsChart',
      attrs: {
        title: `图${i}_${'标题'.repeat(100)}`,
        keys: Array.from(
          { length: 15 },
          (__, j) => `col_${j}_${'x'.repeat(200)}`,
        ),
        series: Array.from({ length: 12 }, (__, j) => ({
          table: `table_${'t'.repeat(150)}`,
          key: `key_${j}_${'k'.repeat(150)}`,
          name: `系列_${'n'.repeat(150)}`,
          offset: 0,
          hugeBlob: 'z'.repeat(2000),
        })),
        extraArray: [true, 42, null],
      },
    }))
    const draft: ReportBody = {
      name: '报告' + '长'.repeat(300),
      granularity: 'month',
      metrics,
      page_json: {
        header: '页眉'.repeat(400),
        footer: '页脚'.repeat(400),
        watermark: { text: '水印'.repeat(200) },
      },
      doc_json: { type: 'doc', content },
    }
    const surface = createReportSurface({
      templateId: () => 'r-huge',
      draft: () => draft,
      setDraft: vi.fn(),
      canEdit: () => true,
      insert: vi.fn(),
      validate: vi.fn(),
      preview: vi.fn(),
      showPreview: vi.fn(),
    })

    const snap = surface.snapshot()
    const serialized = JSON.stringify(snap)
    expect(serialized.length).toBeLessThanOrEqual(16_000)
    expect(snap['metric_count']).toBe(300)
    expect(snap['metrics_truncated']).toBe(true)
    expect(serialized).not.toContain('hugeBlob')

    const metricsOnlyDraft: ReportBody = {
      name: '长指标报告',
      granularity: 'month',
      metrics: Array.from({ length: 40 }, (_, i) => ({
        name: `指标_${i}_${'名'.repeat(70)}`,
        mode: 'expr',
        table: `t_${'a'.repeat(70)}`,
        key: `k_${'b'.repeat(70)}`,
        window: '12mo',
        expr: '{基线}+' + '9+'.repeat(120),
        unit: 'kWh',
        offset: 0,
        anchor: 'period',
        agg: 'avg',
      })),
      page_json: {},
      doc_json: {
        type: 'doc',
        content: [
          {
            type: 'dsTable',
            attrs: { keys: [true, 123, null, 'ok'] },
          },
        ],
      },
    }
    const metricsSurface = createReportSurface({
      templateId: () => 'r-metrics',
      draft: () => metricsOnlyDraft,
      setDraft: vi.fn(),
      canEdit: () => true,
      insert: vi.fn(),
      validate: vi.fn(),
      preview: vi.fn(),
      showPreview: vi.fn(),
    })
    const mSnap = metricsSurface.snapshot()
    expect(JSON.stringify(mSnap).length).toBeLessThanOrEqual(16_000)
    expect(mSnap['metrics_truncated']).toBe(true)
  })
})

describe('BUG-321: MetricFormDialog 拒绝超长名称/单位/表达式及含花括号名称', () => {
  it('校验名称长度、花括号、单位长度与表达式 2000 字符上限', async () => {
    const wrapper = mount(MetricFormDialog, {
      props: {
        modelValue: true,
        metric: null,
        metrics: [],
        tables: [],
      },
      global: { stubs: { teleport: true } },
    })
    const inputBy = (label: string) =>
      wrapper
        .findAllComponents(DtInput)
        .find((item) => item.props('label') === label)
    const selectBy = (label: string) =>
      wrapper
        .findAllComponents(DtSelect)
        .find((item) => item.props('label') === label)
    const submit = () =>
      wrapper
        .findAllComponents(DtButton)
        .find((btn) => btn.text() === '确认添加')
        ?.trigger('click')

    selectBy('取数方式')?.vm.$emit('update:modelValue', 'expr')
    await flushPromises()

    inputBy('指标名称')?.vm.$emit('update:modelValue', '含{花括号}')
    inputBy('指标表达式')?.vm.$emit('update:modelValue', '1+1')
    await submit()
    expect(wrapper.text()).toContain('花括号')
    expect(wrapper.emitted('save')).toBeUndefined()

    inputBy('指标名称')?.vm.$emit('update:modelValue', 'a'.repeat(65))
    await submit()
    expect(wrapper.text()).toContain('64')

    inputBy('指标名称')?.vm.$emit('update:modelValue', '合法指标')
    inputBy('单位（可选）')?.vm.$emit('update:modelValue', 'u'.repeat(33))
    await submit()
    expect(wrapper.text()).toContain('32')

    inputBy('单位（可选）')?.vm.$emit('update:modelValue', 'kWh')
    inputBy('指标表达式')?.vm.$emit('update:modelValue', '1'.repeat(2001))
    await submit()
    expect(wrapper.text()).toContain('2000')
    expect(wrapper.emitted('save')).toBeUndefined()
    wrapper.unmount()
  })
})
