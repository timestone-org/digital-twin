/** @fileoverview 点位详情弹窗的完整时间展示、陈旧提示、历史与归档查询、对照记法与关闭交互契约测试。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  RouterLinkStub,
} from '@vue/test-utils'
import type { CollectPoint, CollectSourceRuntime } from '@dt/contracts'
import PointDetailDialog from '@/pages/Collect/components/PointDetailDialog.vue'
import {
  fetchLatestPointArchive,
  fetchPointAggregate,
} from '@/api/pointHistories'

vi.mock('@/api/pointHistories', () => ({
  fetchPointAggregate: vi.fn(),
  fetchLatestPointArchive: vi.fn(),
}))
const point: CollectPoint = {
  id: 'p1',
  source_id: 's1',
  node_key: 's1:p1',
  code: 'p1',
  name: '温度',
  address: 'ns=2;s=Temp',
  data_type: 'float',
  unit: '℃',
  sampling_interval_ms: 1000,
  deadband: 0,
  archive_enabled: false,
  archive_max_interval_ms: 60000,
  archive_retention_days: null,
  created_at: '2026-08-01T00:00:00Z',
  updated_at: '',
}
const runtime: CollectSourceRuntime = {
  state: 'online',
  point_count: 1,
  error_category: null,
  error_detail: null,
  leader_instance: null,
  updated_at: '2026-08-01T13:00:00Z',
}
const source = { is_enabled: true, runtime }
beforeEach(() => vi.mocked(fetchLatestPointArchive).mockResolvedValue(null))
enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())
/** 验证陈旧读数展示完整日期、关闭归档后仍保留趋势链接与关闭事件。 */
it('陈旧读数有完整日期，关闭历史记录后仍可查旧历史', async () => {
  vi.mocked(fetchPointAggregate).mockResolvedValue({
    items: [],
    interval: '1m',
    aggregate: 'avg',
    timezone: 'UTC',
    is_truncated: true,
  })
  const wrapper = mount(PointDetailDialog, {
    props: {
      source,
      lastGood: undefined,
      point,
      sample: {
        state: 'ok',
        quality: 'good',
        value: 12,
        timestampMs: 1789088400000,
      },
      stale: true,
    },
    global: {
      stubs: { teleport: true, DtLineChart: true, RouterLink: RouterLinkStub },
    },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('连接状态上报')
  expect(wrapper.text()).toContain('查询于')
  expect(wrapper.text()).toContain('距今')
  expect(wrapper.text()).toContain('陈旧')
  expect(wrapper.text()).toContain('2026')
  expect(wrapper.text()).toContain('仍可查看此前已保存的历史')
  expect(wrapper.text()).toContain('历史结果未完整返回')
  const link = wrapper.getComponent(RouterLinkStub)
  const sent = vi.mocked(fetchPointAggregate).mock.lastCall?.[0]
  if (!sent) throw new Error('缺少详情历史请求')
  expect(link.text()).toContain('在趋势分析中比较')
  expect(link.props('to')).toEqual({
    path: '/trend',
    query: {
      source: 'point',
      pointId: 'p1',
      nodeKey: 's1:p1',
      from: new Date(sent.fromMs).toISOString(),
      to: new Date(sent.toMs).toISOString(),
      interval: '1m',
      aggregate: 'avg',
    },
  })
  await wrapper.find('button[aria-label="关闭"]').trigger('click')
  expect(wrapper.emitted('close')).toHaveLength(1)
})
/** 验证非数值点位跳过数值聚合查询。 */
it('非数值点位不会发起数值聚合查询', async () => {
  vi.mocked(fetchPointAggregate).mockClear()
  const wrapper = mount(PointDetailDialog, {
    props: {
      source,
      lastGood: undefined,
      point: { ...point, data_type: 'string' },
      sample: undefined,
      stale: false,
    },
    global: {
      stubs: { teleport: true, DtLineChart: true, RouterLink: RouterLinkStub },
    },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('非数值类型')
  expect(fetchPointAggregate).not.toHaveBeenCalled()
})

/** 验证源连通但无首值时展示最近一次布尔归档样本。 */
it('源已连通但点位无首值时，单独显示最近实际保存的布尔样本', async () => {
  vi.mocked(fetchLatestPointArchive).mockResolvedValue({
    node_key: point.node_key,
    ts: '2026-08-01T10:00:00Z',
    value: false,
    quality: 'good',
  })
  const wrapper = mount(PointDetailDialog, {
    props: {
      point: { ...point, data_type: 'bool' },
      sample: undefined,
      stale: false,
      source,
      lastGood: undefined,
    },
    global: { stubs: { teleport: true } },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('采集中')
  expect(wrapper.text()).toContain('等待有效采样')
  expect(wrapper.text()).toContain('最近实际归档')
  expect(wrapper.text()).toContain('false')
  expect(wrapper.text()).toContain('质量良好')
  const sample = {
    state: 'ok',
    value: false,
    timestampMs: 1789088400000,
    quality: 'good',
  } as const
  await wrapper.setProps({ sample, lastGood: sample })
  expect(wrapper.text()).not.toContain('等待有效采样')
})

/** 验证切换点位时丢弃迟到归档响应并支持失败后重试。 */
it('换点时丢弃迟到归档，读取失败后可以单独重试', async () => {
  /** 最新点位归档查询返回记录类型。 */
  type ArchiveRow = Awaited<ReturnType<typeof fetchLatestPointArchive>>
  /** 兑现延迟归档请求的回调句柄。 */
  let finish: (row: ArchiveRow) => void = () => {
    throw new Error('请求未启动')
  }
  const delayed = new Promise<ArchiveRow>((resolve) => {
    finish = resolve
  })
  vi.mocked(fetchLatestPointArchive)
    .mockReturnValueOnce(delayed)
    .mockRejectedValueOnce(new Error('归档暂不可用'))
    .mockResolvedValueOnce(null)
  const wrapper = mount(PointDetailDialog, {
    props: {
      point: { ...point, data_type: 'string' },
      sample: undefined,
      stale: false,
      lastGood: undefined,
      source,
    },
    global: { stubs: { teleport: true } },
  })
  await wrapper.setProps({
    point: {
      ...point,
      id: 'p2',
      node_key: 's1:p2',
      data_type: 'string',
      archive_enabled: true,
    },
  })
  await flushPromises()
  finish({
    node_key: point.node_key,
    ts: '2026-08-01T10:00:00Z',
    value: '旧点位归档',
    quality: 'good',
  })
  await flushPromises()
  expect(wrapper.text()).toContain('归档读取失败')
  expect(wrapper.text()).not.toContain('旧点位归档')
  await wrapper.get('[aria-label="刷新归档记录"]').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('尚无保留的归档记录')
})

/** 验证订阅心跳、轮询超限、停用与错误状态的采样说明。 */
it('稳定订阅走心跳，轮询间隔超限、掉线和错误分别说明', async () => {
  const { sampleEvidence } =
    await import('@/pages/Collect/scripts/sampleEvidence')
  const input = {
    point,
    source: { is_enabled: true, read_mode: 'subscribe' as const },
    sample: {
      state: 'ok' as const,
      quality: 'good' as const,
      value: 0,
      timestampMs: 1000,
    },
  }
  expect(sampleEvidence(input, 3601000)).toMatchObject({
    stale: false,
    age: '距今 1 小时 0 分钟',
  })
  expect(
    sampleEvidence(
      { ...input, source: { read_mode: 'poll', poll_interval_ms: 3000 } },
      11000,
    ),
  ).toMatchObject({ stale: true, age: '距今 10 秒' })
  expect(sampleEvidence({ ...input, stale: true }, 62000).reason).toContain(
    '缺少心跳',
  )
  expect(
    sampleEvidence(
      { ...input, sample: { ...input.sample, state: 'stale' } },
      2000,
    ).reason,
  ).toContain('采集端')
  expect(
    sampleEvidence({ ...input, source: { is_enabled: false } }, 2000).reason,
  ).toContain('停用')
  expect(
    sampleEvidence(
      { ...input, sample: { state: 'error', errorMessage: 'offline' } },
      2000,
    ).reason,
  ).toContain('读取失败')
  expect(
    sampleEvidence({ ...input, sample: undefined }, 2000).reason,
  ).toContain('等待')
  expect(sampleEvidence(input, 900).age).toContain('时钟')
})

/** 验证 S7 点位详情展示经典对照记法与页脚关闭动作。 */
it('S7 点位详情展示西门子经典对照记法与页脚关闭按钮', async () => {
  vi.mocked(fetchPointAggregate).mockResolvedValue({
    items: [],
    interval: '1m',
    aggregate: 'avg',
    timezone: 'UTC',
    is_truncated: false,
  })
  const wrapper = mount(PointDetailDialog, {
    props: {
      source: { ...source, protocol: 's7' as const },
      lastGood: undefined,
      point: { ...point, address: 'DB10:0:float32' },
      sample: undefined,
      stale: false,
    },
    global: {
      stubs: { teleport: true, DtLineChart: true, RouterLink: RouterLinkStub },
    },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('DB10.DBD0')
  expect(wrapper.text()).toContain('占 4 字节')
  const footerClose = wrapper
    .findAll('button')
    .find((one) => one.text() === '关闭')
  expect(footerClose).toBeDefined()
  await footerClose?.trigger('click')
  expect(wrapper.emitted('close')).toHaveLength(1)
})
