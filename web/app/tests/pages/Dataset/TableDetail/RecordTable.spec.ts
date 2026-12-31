/**
 * @fileoverview 记录表格组件的测试套件，验证动态列与单元格插槽映射、固定列展示、权限门控、游标分页与列显隐筛选。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetColumn, DatasetRecord } from '@dt/contracts'
import { DtPagination } from '@dt/ui'

import RecordCell from '@/pages/Dataset/TableDetail/components/RecordCell.vue'
import RecordTable from '@/pages/Dataset/TableDetail/components/RecordTable.vue'
import { toRecordRows } from '@/pages/Dataset/TableDetail/scripts/recordView'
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

// 默认三列测试夹具
const THREE = [
  column({ id: 'c1', key: 'inflow', name: '进水量', unit: 'm³' }),
  column({ id: 'c2', key: 'kwh', name: '用电量', source: 'point' }),
  column({ id: 'c3', key: 'ratio', name: '单耗', source: 'formula' }),
]

/**
 * 构造数据行测试对象。
 * @param over 需要覆盖的数据行字段
 */
function record(over: Partial<DatasetRecord> = {}): DatasetRecord {
  return {
    row_id: 'r1',
    ts: STAMP,
    values: { inflow: 12, kwh: 34 },
    overrides: null,
    samples: null,
    computed: { ratio: 2.8 },
    compute_error: null,
    source: 'collect',
    created_by_name: null,
    created_at: STAMP,
    updated_at: STAMP,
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
 * 按指定权限、列配置与数据行挂载记录表格组件。
 * @param codes 权限代码列表
 * @param columns 台账列配置
 * @param records 数据行列表
 * @param over 需要覆盖的组件属性
 */
async function render(
  codes: string[],
  columns = THREE,
  records = [record()],
  over: Record<string, unknown> = {},
) {
  signIn(codes)
  const wrapper = mount(RecordTable, {
    props: {
      rows: toRecordRows(records),
      columns,
      loading: false,
      error: null,
      page: 1,
      size: 50,
      hasNext: false,
      busy: false,
      ...over,
    },
  })
  await flushPromises()
  return wrapper
}

/** 验证动态列配置与单元格插槽的一一对应关系。 */
describe('动态列 ⇄ 单元格插槽', () => {
  /** 验证每条动态列都渲染出对应的单元格。 */
  it('每一列都真的渲染出一格，没有哪一列静静掉成占位符', async () => {
    const wrapper = await render(['dataset:view'])
    const keys = wrapper
      .findAll('[data-column]')
      .map((one) => one.attributes('data-column'))
    expect(keys).toEqual(['inflow', 'kwh', 'ratio'])
  })

  /** 验证表头按列顺序展示并包含单位信息。 */
  it('表头按列配置的顺序铺开，并带上单位', async () => {
    const wrapper = await render(['dataset:view'])
    const headers = wrapper.findAll('th').map((one) => one.text())
    expect(headers).toEqual([
      '数据时间',
      '进水量（m³）',
      '用电量',
      '单耗',
      '录入者',
      '操作',
    ])
  })

  /** 验证追加动态列时自动渲染新增表头与单元格。 */
  it('加一列就多一格，不必改任何插槽名', async () => {
    const wrapper = await render(
      ['dataset:view'],
      [...THREE, column({ id: 'c4', key: 'cod', name: 'COD' })],
    )
    expect(wrapper.findAllComponents(RecordCell)).toHaveLength(4)
    expect(wrapper.findAll('th').map((one) => one.text())).toContain('COD')
  })

  /** 验证动态列标识与固定列重名时固定列仍完整保留。 */
  it('⚠ 列标识撞上固定列的名字时，固定列不许被挤掉', async () => {
    const wrapper = await render(
      ['dataset:view'],
      [
        column({ id: 'c9', key: 'ts', name: '班次时刻' }),
        column({ id: 'c8', key: 'actions', name: '处置动作' }),
      ],
    )
    const headers = wrapper.findAll('th').map((one) => one.text())
    expect(headers).toEqual([
      '数据时间',
      '班次时刻',
      '处置动作',
      '录入者',
      '操作',
    ])
    expect(wrapper.findAllComponents(RecordCell)).toHaveLength(2)
  })
})

/** 验证时间、录入者与操作等固定列的展示规则。 */
describe('固定的三列', () => {
  /** 验证数据时间列按本地格式展示。 */
  it('数据时间按本地时展示', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.findAll('td')[0]?.text()).not.toBe('—')
  })

  /** 验证自动采集记录的录入者显示为自动采集。 */
  it('自动采集的行说「自动采集」而不是一个破折号', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('自动采集')
  })

  /** 验证人工录入记录展示录入者姓名。 */
  it('人工录入的行署名录入者', async () => {
    const wrapper = await render(['dataset:view'], THREE, [
      record({ source: 'manual', created_by_name: '张工' }),
    ])
    expect(wrapper.text()).toContain('张工')
  })
})

/** 验证行内操作按钮在不同权限下的显隐与禁用行为。 */
describe('闸 3：只读账号', () => {
  /** 验证只读权限下可见数据但隐藏编辑与删除按钮。 */
  it('看得见每一格的数，看不见编辑与删除', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('12')
    expect(wrapper.find('[aria-label="编辑数据行"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="删除数据行"]').exists()).toBe(false)
  })

  /** 验证具备记录写权限时点击编辑和删除仅触发事件。 */
  it('持 dataset:record:write 才出现行内动作，点一下只上报', async () => {
    const wrapper = await render(['dataset:view', 'dataset:record:write'])
    await wrapper.find('[aria-label="编辑数据行"]').trigger('click')
    await wrapper.find('[aria-label="删除数据行"]').trigger('click')
    expect(wrapper.emitted('edit')).toHaveLength(1)
    expect(wrapper.emitted('remove')).toHaveLength(1)
  })

  /** 验证处于忙碌状态时禁用行内操作按钮。 */
  it('⚠ 有一次写在飞时行内动作全禁：连点会拿着已经删掉的那一行再发一次', async () => {
    const wrapper = await render(
      ['dataset:view', 'dataset:record:write'],
      THREE,
      [record()],
      { busy: true },
    )
    expect(
      wrapper.find('[aria-label="删除数据行"]').attributes('disabled'),
    ).toBeDefined()
  })
})

/** 验证游标分页器的展示与翻页事件上抛。 */
describe('游标翻页', () => {
  /** 验证分页器仅展示页序与当前页条数且不展示总数。 */
  it('只报页序与本页条数——这个端点根本给不出总数', async () => {
    const wrapper = await render(['dataset:view'], THREE, [record()], {
      page: 3,
      hasNext: true,
    })
    const pager = wrapper.findComponent(DtPagination)
    expect(pager.props('page')).toBe(3)
    expect(pager.props('cursor')?.count).toBe(1)
    expect(wrapper.text()).not.toContain('共')
  })

  /** 验证切换页码时向父组件转发翻页事件。 */
  it('翻页只上报，请求由分区那一层去发', async () => {
    const wrapper = await render(['dataset:view'], THREE, [record()], {
      hasNext: true,
    })
    wrapper.findComponent(DtPagination).vm.$emit('update:page', 2)
    await flushPromises()
    expect(wrapper.emitted('update:page')).toEqual([[2]])
  })
})

/** 验证无数据记录时的空状态文案。 */
describe('空态', () => {
  /** 验证空态提示包含录入指引与采集周期说明。 */
  it('一行都没有时说清下一步去哪按，以及自动采集要等一个周期', async () => {
    const wrapper = await render(['dataset:view'], THREE, [])
    expect(wrapper.text()).toContain('当前台账暂无记录')
    expect(wrapper.text()).toContain('录入数据')
    expect(wrapper.text()).toContain('首个采集周期')
  })
})

/** 验证宽表首尾冻结列与动态列显隐筛选交互。 */
describe('宽表冻结列与列显隐筛选', () => {
  /** 验证数据时间列固定在左侧且操作列固定在右侧。 */
  it('固定数据时间在左端、操作列在右端', async () => {
    const wrapper = await render(['dataset:view'])
    const headers = wrapper.findAll('th')
    expect(headers[0]?.classes()).toContain('is-sticky-start')
    expect(headers[headers.length - 1]?.classes()).toContain('is-sticky-end')
    expect(wrapper.find('[data-test="record-columns-toggle"]').exists()).toBe(
      false,
    )
  })

  /** 验证超过阈值列数时支持列搜索、勾选显隐、快捷筛选与恢复全部列。 */
  it('超过 6 列时支持展开列筛选、检索列名、仅看前 10 列与恢复全部列', async () => {
    const twelve = Array.from({ length: 12 }, (_, idx) =>
      column({
        id: `c${idx + 1}`,
        key: `col_${idx + 1}`,
        name: `指标${idx + 1}`,
        order_index: idx,
      }),
    )
    const wrapper = await render(['dataset:view'], twelve, [record()])

    const toggle = wrapper.get('[data-test="record-columns-toggle"]')
    expect(toggle.text()).toContain('12/12')
    await toggle.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="record-columns-panel"]').exists()).toBe(
      true,
    )

    const search = wrapper.get('[data-test="record-columns-search"]')
    await search.setValue('指标12')
    await flushPromises()
    const checkboxes = wrapper.findAll(
      '[data-test="record-columns-panel"] input[type="checkbox"]',
    )
    expect(checkboxes).toHaveLength(1)
    await checkboxes[0]?.setValue(false)
    await flushPromises()
    expect(wrapper.get('[data-test="record-columns-toggle"]').text()).toContain(
      '11/12',
    )
    expect(wrapper.findAll('th').map((one) => one.text())).not.toContain(
      '指标12',
    )

    await wrapper.get('[data-test="record-columns-top10"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test="record-columns-toggle"]').text()).toContain(
      '10/12',
    )

    await wrapper.setProps({ columns: twelve.slice(0, 11) })
    await flushPromises()
    expect(wrapper.get('[data-test="record-columns-toggle"]').text()).toContain(
      '10/11',
    )

    await wrapper.get('[data-test="record-columns-reset"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test="record-columns-toggle"]').text()).toContain(
      '11/11',
    )
    expect(wrapper.find('[data-test="record-columns-reset"]').exists()).toBe(
      false,
    )

    await wrapper.get('[data-test="record-columns-top10"]').trigger('click')
    await wrapper.get('[data-test="record-columns-all"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test="record-columns-toggle"]').text()).toContain(
      '11/11',
    )
  })
})
