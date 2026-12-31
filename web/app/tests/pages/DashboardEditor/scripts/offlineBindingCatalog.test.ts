/**
 * @fileoverview 验证离线绑定点位与台账目录加载的完整分页拉取、
 * 字段裁剪、并发总数变更检测以及按指定台账过滤查询行为。
 */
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

// 测试用采集数据源标识
const SOURCE_ID = '01a2371d-0000-7000-8000-000000000001'
// 测试用采集数据源对象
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

/**
 * 构造测试用采集点位。
 * @param index 点位序号
 */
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

/**
 * 构造分页响应测试数据。
 * @param items 当前页数据项
 * @param total 总条目数
 * @param index 页码
 */
function page<T>(items: T[], total: number, index = 1): Page<T> {
  return { items, total, page: index, size: 100 }
}

// 首页百条测试点位列表
const FIRST_PAGE = Array.from({ length: 100 }, (_, i) => makePoint(i))
// 第二页末条测试点位
const LAST_POINT = makePoint(100)

// 测试用台账表摘要对象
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

/**
 * 构造测试用台账列定义。
 * @param key 列标识
 * @param source 列数据来源类型
 */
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

/** 验证离线点位目录分页读取与目录变化检测。 */
describe('离线点位目录', () => {
  /** 验证翻页读取保留点位原始编码并剔除连接配置字段。 */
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

  /** 验证翻页期间总数变化时报错并提示重试。 */
  it('列表在翻页时增删造成总数变化，提示重试', async () => {
    vi.mocked(listPoints)
      .mockResolvedValueOnce(page(FIRST_PAGE, 101))
      .mockResolvedValueOnce(page([LAST_POINT], 102, 2))
    await expect(
      loadOfflineBindingCatalog(new AbortController().signal),
    ).rejects.toThrow('采集目录在读取期间发生变化')
  })
})

/** 验证离线台账列目录字段覆盖与按目标表过滤查询。 */
describe('离线台账目录', () => {
  /** 验证目录同时包含人工、点位汇总与公式列信息。 */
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

  /** 验证跨页定位指定台账后仅拉取所选台账的列。 */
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
