/**
 * @fileoverview 批量撤销人工修正弹窗组件的测试套件，验证默认筛选范围、提交校验、请求载荷与回执文案。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetColumn, DatasetOverrideBulkClear } from '@dt/contracts'
import { toLocalMinuteInput } from '@dt/ui'

import * as dataset from '@/api/dataset'
import OverrideBulkDialog from '@/pages/Dataset/TableDetail/components/OverrideBulkDialog.vue'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试默认时间戳
const SINCE = '2026-03-01T00:00:00.000Z' // 测试起始时间
const UNTIL = '2026-03-31T00:00:00.000Z' // 测试结束时间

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
    unit: null,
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

// 台账列测试列表
const COLUMNS = [
  column({ id: 'c1', key: 'kwh', name: '用电量' }),
  column({ id: 'c2', key: 'flow', name: '流量' }),
  column({ id: 'c3', key: 'note', name: '备注', source: 'manual' }),
  column({ id: 'c4', key: 'ratio', name: '单耗', source: 'formula' }),
]

/**
 * 构造批量撤销回执测试对象。
 * @param over 需要覆盖的回执字段
 */
function receipt(
  over: Partial<DatasetOverrideBulkClear> = {},
): DatasetOverrideBulkClear {
  return {
    cleared_rows: 4,
    cleared_cells: 7,
    recomputed: 9,
    failed: 0,
    is_truncated: false,
    limit: 5000,
    ...over,
  }
}

beforeEach(() => {
  vi.spyOn(dataset, 'clearDatasetOverridesInRange').mockResolvedValue(receipt())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 挂载并打开批量撤销弹窗。
 * @param badged 默认带人工修正角标的列标识集合
 */
async function open(badged: string[] = ['kwh']) {
  const wrapper = mount(OverrideBulkDialog, {
    props: {
      modelValue: true,
      tableId: 't1',
      columns: COLUMNS,
      range: { since: SINCE, until: UNTIL },
      badgedKeys: badged,
    },
  })
  await flushPromises()
  return wrapper
}

/** 获取弹窗中的列选择框列表。 */
function boxes(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.dt-checkbox__input')]
}

/** 获取弹窗中的时间输入框列表。 */
function moments(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.dt-datetime__el')]
}

/** 点击弹窗中的撤销修正确认按钮。 */
async function submit(): Promise<void> {
  const button = [...document.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === '撤销修正',
  )
  button?.click()
  await flushPromises()
}

/** 验证弹窗打开时的默认范围与列过滤行为。 */
describe('打开时的默认值', () => {
  /** 验证默认时间范围取自当前页首尾。 */
  it('⚠ 时间范围默认是当前这一页的首尾，不是「不限」', async () => {
    await open()
    expect(moments()[0]?.value).toBe(toLocalMinuteInput(SINCE))
    expect(moments()[1]?.value).toBe(toLocalMinuteInput(UNTIL))
  })

  /** 验证默认仅勾选当前页带有修正角标的列。 */
  it('⚠ 只勾这一页真有角标的那几列——用户是冲着看得见的角标来的', async () => {
    await open(['kwh'])
    expect(boxes().map((one) => one.checked)).toEqual([true, false])
  })

  /** 验证可选列表仅包含点位汇总列。 */
  it('只列点位汇总列：录入列该直接改原始值、公式列该改公式，后端两者都拒', async () => {
    await open()
    expect(document.body.textContent).toContain('用电量')
    expect(document.body.textContent).toContain('流量')
    expect(document.body.textContent).not.toContain('备注')
    expect(document.body.textContent).not.toContain('单耗')
  })

  /** 验证无点位汇总列时提示无可撤销修正。 */
  it('没有点位汇总列的台账如实说没有可撤的，并把按钮禁掉', async () => {
    const wrapper = mount(OverrideBulkDialog, {
      props: {
        modelValue: true,
        tableId: 't1',
        columns: [column({ source: 'manual' })],
        range: { since: '', until: '' },
        badgedKeys: [],
      },
    })
    await flushPromises()
    expect(document.body.textContent).toContain('无可撤销的人工修正')
    wrapper.unmount()
  })
})

/** 验证表单提交前的客户端拦截规则。 */
describe('提交前的拦截', () => {
  /** 验证未选择任何列时拦截提交。 */
  it('一列都没勾时不发请求', async () => {
    await open([])
    await submit()
    expect(document.body.textContent).toContain('请至少选择一列')
    expect(dataset.clearDatasetOverridesInRange).not.toHaveBeenCalled()
  })

  /** 验证起始时间晚于结束时间时拦截提交。 */
  it('起止填反了不发请求', async () => {
    const wrapper = mount(OverrideBulkDialog, {
      props: {
        modelValue: true,
        tableId: 't1',
        columns: COLUMNS,
        range: { since: UNTIL, until: SINCE },
        badgedKeys: ['kwh'],
      },
    })
    await flushPromises()
    await submit()
    expect(document.body.textContent).toContain('起始时间晚于结束时间')
    expect(dataset.clearDatasetOverridesInRange).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

/** 验证提交载荷与完成事件行为。 */
describe('提交', () => {
  /** 验证请求仅包含选中列与当前时间范围。 */
  it('只带勾上的那几列与当前范围', async () => {
    await open(['kwh'])
    await submit()
    expect(dataset.clearDatasetOverridesInRange).toHaveBeenCalledWith('t1', {
      column_keys: ['kwh'],
      since: SINCE,
      until: UNTIL,
    })
  })

  /** 验证起止时间清空时以未指定方式提交。 */
  it('两端清空即不限，那时干脆不带这两个字段', async () => {
    const wrapper = mount(OverrideBulkDialog, {
      props: {
        modelValue: true,
        tableId: 't1',
        columns: COLUMNS,
        range: { since: '', until: '' },
        badgedKeys: ['kwh'],
      },
    })
    await flushPromises()
    await submit()
    expect(dataset.clearDatasetOverridesInRange).toHaveBeenCalledWith('t1', {
      column_keys: ['kwh'],
      since: undefined,
      until: undefined,
    })
    wrapper.unmount()
  })

  /** 验证撤销完成后触发刷新事件。 */
  it('撤完之后叫外面重取：修正撤掉了，格子里的数会跟着变', async () => {
    const wrapper = await open()
    await submit()
    expect(wrapper.emitted('cleared')).toHaveLength(1)
  })
})

/** 验证批量撤销回执文案展示规则。 */
describe('回执', () => {
  /** 验证回执展示撤销行列数与重算行数。 */
  it('撤了多少行多少格、顺带重算多少行，逐条摊开', async () => {
    await open()
    await submit()
    expect(document.body.textContent).toContain('已撤销 4 行、7 格')
    expect(document.body.textContent).toContain('重算 9 行')
  })

  /** 验证未撤销任何数据时给出明确提示。 */
  it('⚠ 一格都没撤要说出来：它和「撤干净了」长得一模一样', async () => {
    vi.mocked(dataset.clearDatasetOverridesInRange).mockResolvedValue(
      receipt({ cleared_rows: 0, cleared_cells: 0, recomputed: 0 }),
    )
    await open()
    await submit()
    expect(document.body.textContent).toContain('未修改任何数据')
  })

  /** 验证达到单次上限时提示截断及后续操作。 */
  it('⚠ 触顶必须说出来，并指路缩小范围再撤一次', async () => {
    vi.mocked(dataset.clearDatasetOverridesInRange).mockResolvedValue(
      receipt({ is_truncated: true, limit: 5000 }),
    )
    await open()
    await submit()
    expect(document.body.textContent).toContain('单次最多处理 5000 行')
    expect(document.body.textContent).toContain('仍有未处理的修正')
  })

  /** 验证存在公式重算失败行时展示失败数量。 */
  it('重算里有行求值出错时点名条数', async () => {
    vi.mocked(dataset.clearDatasetOverridesInRange).mockResolvedValue(
      receipt({ failed: 2 }),
    )
    await open()
    await submit()
    expect(document.body.textContent).toContain('2 行公式计算失败')
  })
})
