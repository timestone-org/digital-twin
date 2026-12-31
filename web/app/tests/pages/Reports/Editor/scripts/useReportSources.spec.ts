/**
 * @fileoverview 报告数据源管理重试清错与原型键安全查找测试。
 */
import type { DatasetColumn, DatasetTableSummary } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as datasetApi from '@/api/dataset'
import { useReportSources } from '@/pages/Reports/Editor/scripts/useReportSources'

const STAMP = '2026-09-01T00:00:00Z' // 测试用固定时间戳

/**
 * 构造测试用台账摘要。
 * @param id 台账标识。
 * @param code 台账编码。
 */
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

/**
 * 构造测试用台账字段。
 * @param key 字段键名。
 * @param name 字段名称。
 */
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

/** 挂载宿主组件并暴露报告数据源实例。 */
function mountSources() {
  let exposed!: ReturnType<typeof useReportSources>
  const Host = defineComponent({
    /** 初始化报告数据源管理实例。 */
    setup() {
      exposed = useReportSources(() => [])
      return () => null
    },
  })
  const wrapper = mount(Host)
  return { wrapper, sources: exposed }
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 报告数据源重试清错与安全键查找测试集。 */
describe('useReportSources（BUG-324）', () => {
  /** 验证目录与列加载失败后重试成功会清空错误状态。 */
  it('目录加载失败后重试成功会清空 error，列加载重试成功亦清空 error', async () => {
    const listTablesSpy = vi
      .spyOn(datasetApi, 'listDatasetTables')
      .mockRejectedValueOnce(new Error('catalog down'))
      .mockResolvedValueOnce({
        items: [makeTable('t1', 'energy')],
        total: 1,
        page: 1,
        size: 200,
      })
    const listColsSpy = vi
      .spyOn(datasetApi, 'listDatasetColumns')
      .mockRejectedValueOnce(new Error('columns down'))
      .mockResolvedValueOnce([makeColumn('kwh', '用电量')])

    const { wrapper, sources } = mountSources()
    sources.start()
    await flushPromises()
    expect(sources.error.value).not.toBe('')

    sources.start()
    await flushPromises()
    expect(listTablesSpy).toHaveBeenCalledTimes(2)
    expect(sources.error.value).toBe('')

    await sources.ensure('energy')
    expect(sources.error.value).not.toBe('')

    await sources.ensure('energy')
    expect(listColsSpy).toHaveBeenCalledTimes(2)
    expect(sources.error.value).toBe('')
    expect(sources.columnsOf('energy')).toEqual([
      { key: 'kwh', name: '用电量', dataType: 'number' },
    ])
    wrapper.unmount()
  })

  /** 验证原型链同名键不会误命中且仍可按真实编码拉取列。 */
  it('不命中 Object.prototype 键：toString/constructor 返回空数组且仍可正常按 code 拉取列', async () => {
    vi.spyOn(datasetApi, 'listDatasetTables').mockResolvedValueOnce({
      items: [makeTable('t-proto', 'toString')],
      total: 1,
      page: 1,
      size: 200,
    })
    const listColsSpy = vi
      .spyOn(datasetApi, 'listDatasetColumns')
      .mockResolvedValueOnce([makeColumn('val', '值')])

    const { wrapper, sources } = mountSources()
    expect(sources.columnsOf('toString')).toEqual([])
    expect(sources.columnsOf('constructor')).toEqual([])

    sources.start()
    await flushPromises()
    await sources.ensure('toString')

    expect(listColsSpy).toHaveBeenCalledWith('t-proto')
    expect(sources.columnsOf('toString')).toEqual([
      { key: 'val', name: '值', dataType: 'number' },
    ])
    wrapper.unmount()
  })
})
