/**
 * @fileoverview 数据行录入与编辑弹窗组件的测试套件，验证初始回显、增量提交、时间戳定位与错误提示行为。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetColumn, DatasetRecord } from '@dt/contracts'
import { toLocalMinuteInput } from '@dt/ui'

import * as dataset from '@/api/dataset'
import RecordFormDialog from '@/pages/Dataset/TableDetail/components/RecordFormDialog.vue'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试默认时间戳
const ROW_TS = '2026-02-02T03:04:00.000Z' // 测试原始行时间
const MOVED_TS = '2026-02-03T03:04:00.000Z' // 测试修改后行时间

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

// 台账列测试列表
const COLUMNS = [
  column({ id: 'c1', key: 'inflow', name: '进水量' }),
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
    ts: ROW_TS,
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
 * 构造写入接口返回的回执对象。
 * @param hasStale 是否存在下游待重算标记
 */
function writeOut(hasStale = false) {
  return { record: record(), has_stale_downstream: hasStale }
}

beforeEach(() => {
  vi.spyOn(dataset, 'createDatasetRecord').mockResolvedValue(writeOut())
  vi.spyOn(dataset, 'updateDatasetRecord').mockResolvedValue(writeOut())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 挂载并打开录入或编辑弹窗。
 * @param target 待编辑的数据行，为空时表示新建
 */
async function open(target: DatasetRecord | null) {
  const wrapper = mount(RecordFormDialog, {
    props: {
      modelValue: true,
      tableId: 't1',
      columns: COLUMNS,
      record: target,
    },
  })
  await flushPromises()
  return wrapper
}

/** 获取弹窗中的文本输入框列表。 */
function inputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.dt-input__el')]
}

/**
 * 向指定索引的输入框填入值并触发输入事件。
 * @param index 目标输入框索引
 * @param value 待输入的文本值
 */
async function type(index: number, value: string): Promise<void> {
  const field = inputs()[index]
  if (field === undefined) throw new Error(`第 ${index} 个输入框不存在`)
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

/**
 * 设置数据时间输入框的值。
 * @param iso ISO 时间字符串
 */
async function pickMoment(iso: string): Promise<void> {
  const field = document.querySelector<HTMLInputElement>('.dt-datetime__el')
  if (field === null) throw new Error('数据时间那一格不存在')
  field.value = toLocalMinuteInput(iso)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

/** 点击弹窗中的保存按钮。 */
async function save(): Promise<void> {
  const button = [...document.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === '保存',
  )
  button?.click()
  await flushPromises()
}

/** 验证弹窗打开时的字段初始值与提示文案。 */
describe('打开即铺好现值', () => {
  /** 验证编辑模式下回显各列当前生效值。 */
  it('编辑态每一格都是这一行的生效值', async () => {
    await open(record())
    expect(inputs()[0]?.value).toBe('12')
    expect(inputs()[1]?.value).toBe('34')
  })

  /** 验证公式列以只读方式展示并提示计算时机。 */
  it('公式列只读摆着，说清是保存后算的', async () => {
    await open(record())
    expect(document.body.textContent).toContain('单耗')
    expect(document.body.textContent).toContain('2.8')
    await open(null)
    expect(document.body.textContent).toContain('保存后计算')
  })

  /** 验证新建模式下点位汇总列默认保持为空。 */
  it('⚠ 新建时点位汇总列留空：填上什么，保存时就等于替它建了一格修正', async () => {
    await open(null)
    expect(inputs()[1]?.value).toBe('')
  })

  /** 验证存在点位汇总列时展示人工修正提示。 */
  it('表里有点位汇总列时先把「填了会记为人工修正」说在前面', async () => {
    await open(record())
    expect(document.body.textContent).toContain('人工修正')
    expect(document.body.textContent).toContain('未修改的单元格不会提交')
  })
})

/** 验证新建与编辑提交时的载荷与校验规则。 */
describe('提交', () => {
  /** 验证未修改的点位汇总列不会出现在更新载荷中。 */
  it('⚠ 没动过的点位汇总列不进载荷', async () => {
    await open(record())
    await type(0, '20')
    await save()
    const [, input] = vi.mocked(dataset.updateDatasetRecord).mock.calls[0] ?? []
    expect(input?.values).toHaveProperty('inflow', '20')
    expect(input?.values).not.toHaveProperty('kwh')
  })

  /** 验证已修改的点位汇总列会纳入更新载荷。 */
  it('动过的点位汇总列才提交，那一格才会被记成人工修正', async () => {
    await open(record())
    await type(1, '77')
    await save()
    const [, input] = vi.mocked(dataset.updateDatasetRecord).mock.calls[0] ?? []
    expect(input?.values).toHaveProperty('kwh', '77')
  })

  /** 验证未修改数据时间时保留精确时间定位参数且不提交时间变更。 */
  it('精确时刻定位，未修改的数据时间不进载荷', async () => {
    const locatorTs = '2026-08-12T09:20:00.123456Z'
    await open(record({ locator_ts: locatorTs, source: 'manual' }))
    await type(0, '20')
    await save()

    const [row, input] =
      vi.mocked(dataset.updateDatasetRecord).mock.calls[0] ?? []
    expect(row).toEqual({ tableId: 't1', rowId: 'r1', ts: ROW_TS, locatorTs })
    expect(input).not.toHaveProperty('ts')
  })

  /** 验证修改数据时间时定位参数仍使用原时间戳。 */
  it('⚠ 改数据时间时，`?ts=` 仍是改之前那一刻——它是分区键', async () => {
    await open(record({ source: 'manual' }))
    await pickMoment(MOVED_TS)
    await save()
    const [row, input] =
      vi.mocked(dataset.updateDatasetRecord).mock.calls[0] ?? []
    expect(row).toEqual({ tableId: 't1', rowId: 'r1', ts: ROW_TS })
    expect(input?.ts).toBe(MOVED_TS)
  })

  /** 验证采集来源记录的数据时间输入框处于禁用状态。 */
  it('⚠ 采集行的数据时间锁住：它由桶决定，后端会拒绝改动', async () => {
    await open(record({ source: 'collect' }))
    const field = document.querySelector<HTMLInputElement>('.dt-datetime__el')
    expect(field?.disabled).toBe(true)
    expect(document.body.textContent).toContain('采集记录的时间由汇总周期确定')
  })

  /** 验证人工录入来源记录允许编辑数据时间。 */
  it('人工录入的行仍可改数据时间', async () => {
    await open(record({ source: 'manual' }))
    const field = document.querySelector<HTMLInputElement>('.dt-datetime__el')
    expect(field?.disabled).toBe(false)
  })

  /** 验证新建成功后触发保存事件并透传下游重算信号。 */
  it('新建走建行那条，回执里的脏信号原样上报', async () => {
    vi.mocked(dataset.createDatasetRecord).mockResolvedValue(writeOut(true))
    const wrapper = await open(null)
    await type(0, '9')
    await save()
    expect(dataset.createDatasetRecord).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('saved')?.[0]).toEqual(['数据行已录入', true])
  })

  /** 验证新建模式全空提交时阻止请求并提示用户。 */
  it('⚠ 新建时一格都没填就拦下，不落一整行空值', async () => {
    const wrapper = await open(null)
    await save()
    expect(dataset.createDatasetRecord).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('请至少填写一个单元格')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证列单位与必填标识正确体现在表单字段上。 */
  it('单位写进标签，必填的人工录入列打上必填标记', async () => {
    mount(RecordFormDialog, {
      props: {
        modelValue: true,
        tableId: 't1',
        columns: [column({ unit: 'm³', is_required: true })],
        record: null,
      },
    })
    await flushPromises()
    expect(document.body.textContent).toContain('进水量（m³）')
    expect(inputs()[0]?.required).toBe(true)
  })

  /** 验证服务端业务校验错误消息原样展示且不关闭弹窗。 */
  it('⚠ 后端的取值裁定原样转述，不在前端再写一份规则', async () => {
    vi.mocked(dataset.updateDatasetRecord).mockRejectedValue(
      new (await import('@/api/client')).BizError(
        41213,
        '必填列未填写：进水量',
        422,
        'trace',
      ),
    )
    const wrapper = await open(record())
    await type(0, '')
    await save()
    expect(document.body.textContent).toContain('必填列未填写：进水量')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})
