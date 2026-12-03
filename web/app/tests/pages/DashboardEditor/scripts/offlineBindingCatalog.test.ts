/** @fileoverview 离线模板必须读完整点位目录，并只带用于配对的字段。 */
import type {
  CollectPoint,
  CollectSource,
  DatasetColumn,
  DatasetTableSummary,
  Page,
} from '@dt/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { listPoints, listSources } from '@/api/collect'
import { listDatasetColumns, listDatasetTables } from '@/api/dataset'
import {
  loadOfflineBindingCatalog,
  loadOfflineDatasetCatalog,
} from '@/pages/DashboardEditor/scripts/offlineBindingCatalog'

vi.mock('@/api/collect', () => ({ listPoints: vi.fn(), listSources: vi.fn() }))
vi.mock('@/api/dataset', () => ({
  listDatasetTables: vi.fn(),
  listDatasetColumns: vi.fn(),
}))

const SOURCE_ID = '01a2371d-0000-7000-8000-000000000001'
const SOURCE: CollectSource = {
  id: SOURCE_ID,
  name: '现场 OPC UA',
  code: 'plant-opcua',
  description: null,
  protocol: 'opcua',
  endpoint: 'opc.tcp://127.0.0.1:4840',
  username: '样例用户',
  has_credential: true,
  options_json: {},
  read_mode: 'subscribe',
  poll_interval_ms: 1000,
  is_enabled: true,
  point_count: 101,
  live_point_limit: 101,
  runtime: {
    state: 'online',
    point_count: 101,
    error_category: null,
    error_detail: null,
    leader_instance: null,
    updated_at: null,
  },
  created_at: '',
  updated_at: '',
}

function makePoint(index: number): CollectPoint {
  const code = String(index).padStart(5, '0')
  return {
    id: `point-${index}`,
    source_id: SOURCE_ID,
    node_key: `${SOURCE_ID}:${code}`,
    code,
    name: `压力 ${code}`,
    address: `ns=2;s=pressure_${index}`,
    data_type: 'float',
    unit: 'kPa',
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 1000,
    archive_retention_days: null,
    created_at: '',
    updated_at: '',
  }
}

function page<T>(items: T[], total: number, index = 1): Page<T> {
  return { items, total, page: index, size: 100 }
}

const FIRST_PAGE = Array.from({ length: 100 }, (_, i) => makePoint(i))
const LAST_POINT = makePoint(100)

const TABLE: DatasetTableSummary = {
  id: 'energy-table',
  code: 'energy',
  name: '能耗台账',
  description: null,
  collect_mode: 'aggregate',
  collect_interval_ms: 60_000,
  retention_days: null,
  last_collected_ts: null,
  is_enabled: true,
  column_count: 3,
  created_at: '',
  updated_at: '',
}

function column(key: string, source: DatasetColumn['source']): DatasetColumn {
  return {
    id: key,
    table_id: TABLE.id,
    key,
    name: key,
    unit: 'kWh',
    decimals: null,
    data_type: 'number',
    source,
    agg: 'avg',
    node_key: null,
    formula: source === 'formula' ? '{target}-{actual}' : null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: '',
    updated_at: '',
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(listSources).mockResolvedValue(page([SOURCE], 1))
})

describe('离线点位目录', () => {
  it('翻页保留 OPC UA 原始编码并去掉连接配置', async () => {
    vi.mocked(listPoints)
      .mockResolvedValueOnce(page(FIRST_PAGE, 101))
      .mockResolvedValueOnce(page([LAST_POINT], 101, 2))
    const { signal } = new AbortController()

    const catalog = await loadOfflineBindingCatalog(signal)

    expect(catalog).toHaveLength(101)
    expect(catalog[100]).toEqual({
      sourceCode: SOURCE.code,
      sourceName: SOURCE.name,
      pointCode: '00100',
      name: LAST_POINT.name,
      nodeKey: LAST_POINT.node_key,
      description: null,
      unit: 'kPa',
      dataType: 'float',
      archiveEnabled: true,
    })
    expect(listPoints).toHaveBeenNthCalledWith(
      2,
      { page: 2, size: 100 },
      signal,
    )
  })

  it('列表在翻页时增删造成总数变化，提示重试', async () => {
    vi.mocked(listPoints)
      .mockResolvedValueOnce(page(FIRST_PAGE, 101))
      .mockResolvedValueOnce(page([LAST_POINT], 102, 2))
    await expect(
      loadOfflineBindingCatalog(new AbortController().signal),
    ).rejects.toThrow('采集目录在读取期间发生变化')
  })
})

describe('离线台账目录', () => {
  it('包含人工、点位汇总、公式列的标识和类型', async () => {
    vi.mocked(listDatasetTables).mockResolvedValue(page([TABLE], 1))
    vi.mocked(listDatasetColumns).mockResolvedValue([
      column('target', 'manual'),
      column('actual', 'point'),
      column('difference', 'formula'),
    ])

    const catalog = await loadOfflineDatasetCatalog(
      new AbortController().signal,
    )

    expect(catalog.map(({ source }) => source)).toEqual([
      'manual',
      'point',
      'formula',
    ])
    expect(catalog[2]).toEqual({
      tableCode: 'energy',
      tableName: '能耗台账',
      columnKey: 'difference',
      name: 'difference',
      unit: 'kWh',
      dataType: 'number',
      source: 'formula',
      datasetKey: 'ds:energy:difference',
    })
  })

  it('从第二页定位目标台账，只查所选台账的列', async () => {
    const others = Array.from({ length: 100 }, (_, index) => ({
      ...TABLE,
      id: `table-${index}`,
      code: `other-${index}`,
    }))
    vi.mocked(listDatasetTables)
      .mockResolvedValueOnce(page(others, 101))
      .mockResolvedValueOnce(page([TABLE], 101, 2))
    vi.mocked(listDatasetColumns).mockResolvedValue([
      column('difference', 'formula'),
    ])
    const { signal } = new AbortController()

    const catalog = await loadOfflineDatasetCatalog(signal, new Set(['energy']))

    expect(catalog.map(({ datasetKey }) => datasetKey)).toEqual([
      'ds:energy:difference',
    ])
    expect(listDatasetColumns).toHaveBeenCalledExactlyOnceWith(TABLE.id, signal)
  })
})
