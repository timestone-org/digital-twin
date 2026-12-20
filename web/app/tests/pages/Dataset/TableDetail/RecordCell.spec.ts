/**
 * @fileoverview 记录单元格组件的测试套件，验证计算失败展示、取值来源、样本标记与人工修正角标权限规则。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  DatasetColumn,
  DatasetOverride,
  DatasetRecord,
} from '@dt/contracts'
import { DtTooltip } from '@dt/ui'

import RecordCell from '@/pages/Dataset/TableDetail/components/RecordCell.vue'
import {
  toRecordRows,
  type RecordRow,
} from '@/pages/Dataset/TableDetail/scripts/recordView'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/datasets/t1/records', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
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
    key: 'kwh',
    name: '用电量',
    unit: 'kWh',
    decimals: null,
    data_type: 'number',
    source: 'point',
    agg: 'avg',
    node_key: 'src1:meter.kwh',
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
 * 构造数据行测试对象。
 * @param over 需要覆盖的数据行字段
 */
function record(over: Partial<DatasetRecord> = {}): DatasetRecord {
  return {
    row_id: 'r1',
    ts: STAMP,
    values: { kwh: 12 },
    overrides: null,
    samples: null,
    computed: {},
    compute_error: null,
    source: 'collect',
    created_by_name: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 将单条数据行转换为表格行视图对象。
 * @param row 原始数据行
 */
function oneRow(row: DatasetRecord): RecordRow {
  const made = toRecordRows([row])[0]
  if (made === undefined) throw new Error('这一行没能转成表格行')
  return made
}

/**
 * 构造人工修正记录测试对象。
 * @param over 需要覆盖的修正字段
 */
function override(over: Partial<DatasetOverride> = {}): DatasetOverride {
  return {
    value: 99,
    by: 'u1',
    by_name: '张工',
    at: STAMP,
    reason: null,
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
    role: { id: 'r1', name: 'ops', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

enableAutoUnmount(afterEach)

/**
 * 按给定权限与数据挂载单元格组件。
 * @param codes 权限代码列表
 * @param one 列配置
 * @param row 数据行
 * @param median 参考样本中位数
 */
async function render(
  codes: string[],
  one: DatasetColumn,
  row: DatasetRecord,
  median: number | null = null,
) {
  signIn(codes)
  const wrapper = mount(RecordCell, {
    props: { column: one, row: oneRow(row), median, busy: false },
  })
  await flushPromises()
  return wrapper
}

/** 验证计算失败状态的优先级与提示方向。 */
describe('第一层：计算失败', () => {
  /** 验证计算失败时优先显示失败文案并在悬停提示中展示原因。 */
  it('求值出错的格子说「计算失败」，原因挂在悬停里', async () => {
    const wrapper = await render(
      ['dataset:view'],
      column({ key: 'ratio', source: 'formula' }),
      record({ computed: { ratio: 5 }, compute_error: { ratio: '除数为零' } }),
    )
    expect(wrapper.text()).toContain('计算失败')
    expect(wrapper.text()).not.toContain('5')
    expect(wrapper.findComponent(DtTooltip).props('content')).toBe('除数为零')
  })

  /** 验证表格内失败提示气泡朝下方展开。 */
  it('⚠ 表格里的气泡一律向下开：向上会被滚动容器的上边缘整个裁掉', async () => {
    const wrapper = await render(
      ['dataset:view'],
      column({ key: 'ratio', source: 'formula' }),
      record({ compute_error: { ratio: '除数为零' } }),
    )
    expect(wrapper.findComponent(DtTooltip).props('side')).toBe('bottom')
  })
})

/** 验证不同列来源下的单元格取值来源。 */
describe('第二层：取值', () => {
  /** 验证公式列读取计算结果而其他列读取原始值。 */
  it('公式列读 computed，其余读 values', async () => {
    const values = await render(['dataset:view'], column(), record())
    expect(values.text()).toContain('12')
    const computed = await render(
      ['dataset:view'],
      column({ key: 'ratio', source: 'formula' }),
      record({ computed: { ratio: 3.5 } }),
    )
    expect(computed.text()).toContain('3.5')
  })

  /** 验证存在修正记录时仍展示生效值字段。 */
  it('⚠ 修正过的格子显示的是 values 里那个生效值，不再叠一次 overrides', async () => {
    const wrapper = await render(
      ['dataset:view'],
      column(),
      record({
        values: { kwh: 12 },
        overrides: { kwh: override({ value: 99 }) },
      }),
    )
    expect(wrapper.text()).toContain('12')
    expect(wrapper.text()).not.toContain('99')
  })
})

/** 验证样本数不足或为空时的视觉标记规则。 */
describe('第三层：样本数标记', () => {
  /** 验证零样本时展示无样本标记及说明文案。 */
  it('一条都没采到的格子调灰并说清「没有数据」不是「值是空的」', async () => {
    const wrapper = await render(
      ['dataset:view'],
      column(),
      record({ values: { kwh: null }, samples: { kwh: 0 } }),
    )
    const marked = wrapper.find('[data-sample="empty"]')
    expect(marked.exists()).toBe(true)
    expect(marked.classes()).toContain('decoration-dotted')
    expect(wrapper.findComponent(DtTooltip).props('content')).toContain(
      '本周期未采集到样本',
    )
  })

  /** 验证样本充足时不显示样本告警标记。 */
  it('样本充足的格子不挂任何标记，免得一屏虚线', async () => {
    const wrapper = await render(
      ['dataset:view'],
      column(),
      record({ samples: { kwh: 120 } }),
      100,
    )
    expect(wrapper.find('[data-sample]').exists()).toBe(false)
  })
})

/** 验证人工修正角标的类型区分与撤销权限控制。 */
describe('人工修正角标', () => {
  /** 验证人工修改与迁移写入使用不同角标标识。 */
  it('人改的与迁移带进来的用不同的角标', async () => {
    const human = await render(
      ['dataset:view'],
      column(),
      record({ overrides: { kwh: override() } }),
    )
    expect(human.find('[data-override="human"]').exists()).toBe(true)
    const migrated = await render(
      ['dataset:view'],
      column(),
      record({ overrides: { kwh: override({ by: null, by_name: null }) } }),
    )
    expect(migrated.find('[data-override="migration"]').exists()).toBe(true)
  })

  /** 验证无撤销权限时仍展示修正角标但隐藏撤销按钮。 */
  it('⚠ 没有撤销权限的人照样看得见角标：看不见就会以为这个数是采出来的', async () => {
    const wrapper = await render(
      ['dataset:view'],
      column(),
      record({ overrides: { kwh: override() } }),
    )
    expect(wrapper.find('[data-override="human"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="撤销人工修正：用电量"]').exists()).toBe(
      false,
    )
  })

  /** 验证具备撤销权限时可点击撤销按钮并上抛事件。 */
  it('持 dataset:override 才点得动那颗撤销键，点一下只上报不发请求', async () => {
    const wrapper = await render(
      ['dataset:view', 'dataset:override'],
      column(),
      record({ overrides: { kwh: override() } }),
    )
    const button = wrapper.find('[aria-label="撤销人工修正：用电量"]')
    expect(button.exists()).toBe(true)
    await button.trigger('click')
    expect(wrapper.emitted('revoke')).toHaveLength(1)
  })

  /** 验证未修正单元格不展示修正角标。 */
  it('没有修正的格子不挂角标', async () => {
    const wrapper = await render(['dataset:view'], column(), record())
    expect(wrapper.find('[data-override]').exists()).toBe(false)
  })
})
