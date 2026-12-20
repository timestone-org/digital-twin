/**
 * @fileoverview 列配置表组件的功能契约测试，覆盖列信息展示、只读权限控制、排序边界与关键词及来源筛选。
 */
import '@/testing/katexDom'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetColumn } from '@dt/contracts'
import { DtSelect } from '@dt/ui'

import ColumnList from '@/pages/Dataset/TableDetail/components/ColumnList.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/datasets/t1/columns', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造台账列测试数据。
 * @param over 需要覆盖的列字段
 */
function column(over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: 'c1',
    table_id: 't1',
    key: 'inflow',
    name: '进水量',
    unit: 'm³',
    decimals: 2,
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

// 涵盖三种来源类型的默认测试列集合
const THREE = [
  column({ id: 'c1', key: 'inflow', name: '进水量', order_index: 0 }),
  column({
    id: 'c2',
    key: 'kwh',
    name: '用电量',
    source: 'point',
    agg: 'delta',
    node_key: 'src1:meter.kwh',
    order_index: 1,
  }),
  column({
    id: 'c3',
    key: 'ratio',
    name: '单耗',
    source: 'formula',
    formula: '{kwh}/{inflow}',
    order_index: 2,
  }),
]

/**
 * 为当前会话写入指定权限集合的登录状态。
 * @param codes 赋予测试用户的权限码列表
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
})

enableAutoUnmount(afterEach)

/**
 * 以指定权限与列数据渲染列配置表。
 * @param codes 测试用户持有的权限码列表
 * @param columns 待渲染的列配置列表
 * @param busy 是否处于操作繁忙态
 */
async function render(codes: string[], columns = THREE, busy = false) {
  signIn(codes)
  const wrapper = mount(ColumnList, { props: { columns, busy } })
  await flushPromises()
  return wrapper
}

/** 校验列配置表的字段展示与空态提示。 */
describe('列配置表', () => {
  /** 验证单行展示名称、标识、数据类型与单位。 */
  it('一行里给出名称、标识、类型与单位', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('进水量')
    expect(wrapper.text()).toContain('{inflow}')
    expect(wrapper.text()).toContain('数值')
    expect(wrapper.text()).toContain('m³')
  })

  /** 验证点位列展示聚合口径和点位标识。 */
  it('⚠ 点位列先摆聚合口径：不点进弹窗也答得出这个数是怎么算出来的', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('增量')
    expect(wrapper.text()).toContain('src1:meter.kwh')
  })

  /** 验证公式列在来源详情中展示公式原文与数学渲染结果。 */
  it('公式列把公式原文摆在来源详情那一格', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.get('.dt-ledger-formula').attributes('title')).toBe(
      '{kwh}/{inflow}',
    )
    expect(wrapper.find('math mfrac').exists()).toBe(true)
  })

  /** 验证必填人工录入列显示必填标记。 */
  it('必填标记跟着人工录入列走', async () => {
    const wrapper = await render(
      ['dataset:view'],
      [column({ is_required: true })],
    )
    expect(wrapper.text()).toContain('必填')
  })

  /** 验证无列配置时展示新增列引导空态。 */
  it('一列都没有时说清下一步去哪按', async () => {
    const wrapper = await render(['dataset:view'], [])
    expect(wrapper.text()).toContain('当前台账暂无数据列')
    expect(wrapper.text()).toContain('新增列')
  })
})

/** 校验只读权限与管理权限下的操作可见性。 */
describe('闸 3：只读账号', () => {
  /** 验证只读用户可见列信息但无编辑、删除与排序按钮。 */
  it('看得见列，但一个写入口都没有', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('进水量')
    expect(wrapper.find('[aria-label="编辑列"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="删除列"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="上移"]').exists()).toBe(false)
  })

  /** 验证只读视图仍展示列顺序编号。 */
  it('⚠ 顺序那一格照样显示：它就是录入表单的字段序与数据表的列序', async () => {
    const wrapper = await render(['dataset:view'])
    const cells = wrapper.findAll('td')
    expect(cells[0]?.text()).toContain('1')
  })

  /** 验证表格行内不重复渲染只读提示标签。 */
  it('行内不挂「只读」标签——每行一句是纯噪音', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.findAll('[data-test="perm-readonly"]')).toHaveLength(0)
  })

  /** 验证具备管理权限时展示行内动作与排序按钮。 */
  it('持 dataset:manage 才出现行内动作与上下移', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    expect(wrapper.find('[aria-label="编辑列"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="删除列"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="上移"]').exists()).toBe(true)
  })
})

/** 校验列上下移排序的边界禁用与事件上报。 */
describe('上下移', () => {
  /** 验证首行禁用上移且末行禁用下移。 */
  it('第一行不能上移、最后一行不能下移', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    const ups = wrapper.findAll('[aria-label="上移"]')
    const downs = wrapper.findAll('[aria-label="下移"]')
    expect(ups[0]?.attributes('disabled')).toBeDefined()
    expect(ups[1]?.attributes('disabled')).toBeUndefined()
    expect(downs[2]?.attributes('disabled')).toBeDefined()
  })

  /** 验证点击排序按钮向外抛出目标移动方向。 */
  it('点一下只上报方向，请求由页面那一层去发', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    await wrapper.findAll('[aria-label="下移"]')[0]?.trigger('click')
    expect(wrapper.emitted('move')?.[0]?.[1]).toBe(1)
  })

  /** 验证繁忙态下禁用行内排序与删除操作。 */
  it('⚠ 有一次重排在飞时整行禁用：连点会排出一个来回错乱的顺序', async () => {
    const wrapper = await render(
      ['dataset:view', 'dataset:manage'],
      THREE,
      true,
    )
    expect(
      wrapper.findAll('[aria-label="下移"]')[0]?.attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.find('[aria-label="删除列"]').attributes('disabled'),
    ).toBeDefined()
  })
})

/** 校验按关键词与来源类型筛选列配置的行为。 */
describe('筛选与宽表列检索', () => {
  /** 验证筛选时保留原始序号并禁用排序，清空后恢复全量显示。 */
  it('支持按关键词与来源筛选，保留原始序号并禁用排序按钮，清空后恢复', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])

    const search = wrapper.get('[data-test="column-search"]')
    await search.setValue('kwh')
    await flushPromises()
    expect(wrapper.text()).toContain('用电量')
    expect(wrapper.text()).not.toContain('进水量')
    expect(wrapper.text()).toContain('匹配 2 / 3 列')
    expect(wrapper.findAll('td')[0]?.text()).toContain('2')
    expect(
      wrapper.findAll('[aria-label="上移"]')[0]?.attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.findAll('[aria-label="下移"]')[0]?.attributes('disabled'),
    ).toBeDefined()

    const select = wrapper.getComponent(DtSelect)
    select.vm.$emit('update:modelValue', 'point')
    await flushPromises()
    expect(wrapper.text()).toContain('匹配 1 / 3 列')
    expect(wrapper.text()).toContain('用电量')
    expect(wrapper.text()).not.toContain('单耗')

    await search.setValue('不存在的列')
    await flushPromises()
    expect(wrapper.text()).toContain('没有匹配的数据列')

    await wrapper.get('[data-test="column-filter-reset"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('共 3 列')
    expect(wrapper.text()).toContain('进水量')
  })
})
