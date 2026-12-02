/** @fileoverview 离线模板必须读完整点位目录，并只带用于配对的字段。 */
import type { CollectPoint, CollectSource, Page } from '@dt/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { listPoints, listSources } from '@/api/collect'
import { loadOfflineBindingCatalog } from '@/pages/DashboardEditor/scripts/offlineBindingCatalog'

vi.mock('@/api/collect', () => ({ listPoints: vi.fn(), listSources: vi.fn() }))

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
