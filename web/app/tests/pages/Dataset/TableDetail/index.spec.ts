/**
 * @fileoverview 台账详情页外壳组件的测试套件，验证身份条信息展示、写入口权限控制、分区页签链接与加载失败重试行为。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetColumn, DatasetTable } from '@dt/contracts'

import { TransportError } from '@/api/client'
import * as dataset from '@/api/dataset'
import DetailPage from '@/pages/Dataset/TableDetail/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({
    path: '/datasets/t1/columns',
    name: 'dataset-table-columns',
    params: { tableId: 't1' },
    query: {},
  }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
  RouterView: { template: '<div data-test="router-view" />' },
}))

const STAMP = '2026-01-01T00:00:00.000Z' // 测试默认时间戳

/**
 * 构造台账列测试对象。
 * @param over 需要覆盖的列字段
 */
function column(over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: 'c1',
    table_id: 't1',
    key: 'inflow',
    name: '进水量',
    unit: null,
    decimals: null,
    data_type: 'number',
    source: 'manual',
    agg: 'avg',
    node_key: null,
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造台账详情测试对象。
 * @param over 需要覆盖的台账字段
 */
function table(over: Partial<DatasetTable> = {}): DatasetTable {
  return {
    id: 't1',
    code: 'energy_log',
    name: '一号机组能耗台账',
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 3_600_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 2,
    created_at: STAMP,
    updated_at: STAMP,
    columns: [column(), column({ id: 'c2', key: 'kwh', order_index: 1 })],
    ...over,
  }
}

/**
 * 设置当前测试用户的权限并标记为已登录。
 * @param codes 权限代码列表
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.spyOn(dataset, 'getDatasetTable').mockResolvedValue(table())
  vi.spyOn(dataset, 'getDatasetBackfill').mockResolvedValue(null)
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

// 路由链接测试桩组件
const ROUTER_LINK = { props: ['to'], template: '<a :href="to"><slot /></a>' }

/**
 * 按指定权限挂载台账详情页组件。
 * @param codes 权限代码列表
 */
async function render(codes: string[]) {
  signIn(codes)
  const wrapper = mount(DetailPage, {
    global: { components: { RouterLink: ROUTER_LINK } },
  })
  await flushPromises()
  return wrapper
}

/** 验证台账身份条展示的基础信息与状态。 */
describe('身份条', () => {
  /** 验证身份条展示台账名称、编码、启用状态及列数。 */
  it('一眼说清这是哪张表：名称、编码、启用状态与列数', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('一号机组能耗台账')
    expect(wrapper.text()).toContain('energy_log')
    expect(wrapper.text()).toContain('启用')
    expect(wrapper.text()).toContain('2 列')
  })

  /** 验证停用状态台账在身份条显示停用标记。 */
  it('停用的台账在身份条上就看得出来', async () => {
    vi.mocked(dataset.getDatasetTable).mockResolvedValue(
      table({ is_enabled: false }),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('停用')
  })

  /** 验证身份条展示自动采集周期信息。 */
  it('取数方式也摆出来：人工录入的表不会自己长出数据行', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('自动采集 · 每 1 小时')
  })

  /** 验证列数基于当前返回的列数组长度计算。 */
  it('列数跟着手上这份列走，不读列表页那份可能已经过期的 column_count', async () => {
    vi.mocked(dataset.getDatasetTable).mockResolvedValue(
      table({ column_count: 99, columns: [column()] }),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('1 列')
    expect(wrapper.text()).not.toContain('99 列')
  })
})

/** 验证回填、新增列按钮与只读提示的权限控制。 */
describe('闸 3：写入口', () => {
  /** 验证汇总台账的历史桶回填按钮仅对具备回填权限的用户可见。 */
  it('汇总台账的历史桶回填入口只给 dataset:backfill', async () => {
    const writer = await render(['dataset:view', 'dataset:backfill'])
    expect(writer.text()).toContain('历史桶回填')
    writer.unmount()
    const reader = await render(['dataset:view', 'dataset:manage'])
    expect(reader.find('button[data-test="backfill-open"]').exists()).toBe(
      false,
    )
  })

  /** 验证手动录入台账不展示历史桶回填入口。 */
  it('手动录入台账不摆回填入口，也不在每个分区挂一句用不上的说明', async () => {
    vi.mocked(dataset.getDatasetTable).mockResolvedValue(
      table({ collect_mode: 'manual' }),
    )
    const wrapper = await render(['dataset:view', 'dataset:backfill'])
    expect(wrapper.text()).not.toContain('回填')
    expect(wrapper.find('button[data-test="backfill-open"]').exists()).toBe(
      false,
    )
  })

  /** 验证只读用户隐藏新增列按钮且仅展示一处只读提示。 */
  it('⚠ 只读账号看到「只读」，且整页只摆这一处——每行一句是纯噪音', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).not.toContain('新增列')
    expect(wrapper.findAll('[data-test="perm-readonly"]')).toHaveLength(1)
  })

  /** 验证具备管理权限时展示新增列按钮且不显示只读提示。 */
  it('持 dataset:manage 才出现新增列，且不再摆「只读」', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    expect(wrapper.text()).toContain('新增列')
    expect(wrapper.findAll('[data-test="perm-readonly"]')).toHaveLength(0)
  })

  /** 验证持有任意写权限时不显示只读提示。 */
  it.each([
    ['dataset:record:write'],
    ['dataset:override'],
    ['dataset:backfill'],
  ])('持 %s 的人不算只读，哪怕他改不了列', async (code) => {
    const wrapper = await render(['dataset:view', code])
    expect(wrapper.findAll('[data-test="perm-readonly"]')).toHaveLength(0)
  })

  /** 验证新增列入口仅对具备管理权限的用户开放。 */
  it('新增列仍然只认 dataset:manage：录数据的人改不了表结构', async () => {
    const wrapper = await render(['dataset:view', 'dataset:record:write'])
    expect(wrapper.text()).not.toContain('新增列')
  })
})

/** 验证详情页各分区页签链接与子路由出口。 */
describe('分区页签', () => {
  /** 验证分区页签渲染为真实链接。 */
  it('页签是真链接：可收藏、可中键新开、后退可用', async () => {
    const wrapper = await render(['dataset:view'])
    const tab = wrapper.find('[aria-label="台账详情分区"] a')
    expect(tab.attributes('href')).toBe('/datasets/t1/columns')
    expect(tab.text()).toContain('列配置')
  })

  /** 验证三个分区页签分别指向对应子路由地址。 */
  it('三个分区各有自己的地址', async () => {
    const wrapper = await render(['dataset:view'])
    const hrefs = wrapper
      .findAll('[aria-label="台账详情分区"] a')
      .map((one) => one.attributes('href'))
    expect(hrefs).toEqual([
      '/datasets/t1/columns',
      '/datasets/t1/records',
      '/datasets/t1/trend',
    ])
  })

  /** 验证详情页仅渲染唯一一个子路由出口。 */
  it('分区出口只有一个，内容由子路由决定', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.findAll('[data-test="router-view"]')).toHaveLength(1)
  })
})

/** 验证台账加载失败时的错误提示、重试与按钮隐藏行为。 */
describe('取不到台账时', () => {
  /** 验证台账不存在时展示对应错误文案。 */
  it('说「台账不存在」而不是摆一张空壳', async () => {
    vi.mocked(dataset.getDatasetTable).mockRejectedValue(
      new TransportError(404, '台账不存在'),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('台账不存在')
  })

  /** 验证网络失败时支持通过重试按钮重新加载台账。 */
  it('取数失败给得出重试，重试真的再取一次', async () => {
    vi.mocked(dataset.getDatasetTable).mockRejectedValue(
      new TransportError(0, '无法连接服务器，请检查网络'),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('无法连接服务器')

    vi.mocked(dataset.getDatasetTable).mockResolvedValue(table())
    const retry = wrapper
      .findAll('button')
      .find((one) => one.text().trim() === '重试')
    await retry?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('一号机组能耗台账')
  })

  /** 验证台账未成功加载时隐藏新增列按钮。 */
  it('⚠ 台账没取回来时不摆新增列：那个按钮点下去没有可挂列的表', async () => {
    vi.mocked(dataset.getDatasetTable).mockRejectedValue(
      new TransportError(404, '台账不存在'),
    )
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    expect(wrapper.text()).not.toContain('新增列')
  })
})
