/**
 * @fileoverview 录入表单初值填充、字段过滤、提交载荷与填写提示的契约测试。
 */
import { describe, expect, it } from 'vitest'
import type { DatasetColumn, DatasetRecord } from '@dt/contracts'

import {
  formulaColumns,
  isBlankInput,
  recordFormOf,
  toRecordInput,
  writableColumns,
  writeHint,
} from '@/pages/Dataset/TableDetail/scripts/recordForm'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造测试用台账列定义。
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

// 测试用点位汇总列定义
const POINT_COLUMN = column({
  id: 'c2',
  key: 'kwh',
  name: '用电量',
  source: 'point',
})

// 测试用混合来源列集合
const COLUMNS = [
  column({ id: 'c1', key: 'inflow', name: '进水量' }),
  POINT_COLUMN,
  column({ id: 'c3', key: 'on', name: '在运', data_type: 'bool' }),
  column({
    id: 'c4',
    key: 'ratio',
    name: '单耗',
    source: 'formula',
    formula: '{kwh}/{inflow}',
  }),
]

/**
 * 构造测试用台账记录。
 * @param over 需要覆盖的记录字段
 */
function record(over: Partial<DatasetRecord> = {}): DatasetRecord {
  return {
    row_id: 'r1',
    ts: '2026-02-02T03:04:00.000Z',
    values: { inflow: 12, kwh: 34, on: true },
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

/** 验证可填写列与公式只读列的分类结果。 */
describe('哪几列能填', () => {
  /** 验证公式列仅进入只读列表而不进入可填写列表。 */
  it('公式列只读展示，不进可填区', () => {
    expect(writableColumns(COLUMNS).map((one) => one.key)).toEqual([
      'inflow',
      'kwh',
      'on',
    ])
    expect(formulaColumns(COLUMNS).map((one) => one.key)).toEqual(['ratio'])
  })
})

/** 验证新建与编辑模式下打开表单的初始值。 */
describe('打开表单时的初值', () => {
  /** 验证编辑记录时使用记录的时间与生效值回填表单。 */
  it('编辑时按这一行的生效值回填，数据时间也用这一行的', () => {
    const form = recordFormOf(record(), COLUMNS)
    expect(form.ts).toBe('2026-02-02T03:04:00.000Z')
    expect(form.texts.inflow).toBe('12')
    expect(form.texts.on).toBe('true')
  })

  /** 验证新建记录时默认使用当前时间并应用人工录入列的默认值。 */
  it('新建时数据时间默认此刻，人工录入列吃默认值', () => {
    const at = new Date('2026-05-05T06:00:00.000Z')
    const form = recordFormOf(
      null,
      [column({ default_value: 5 }), POINT_COLUMN],
      at,
    )
    expect(form.ts).toBe('2026-05-05T06:00:00.000Z')
    expect(form.texts.inflow).toBe('5')
  })

  /** 验证新建记录时点位汇总列始终留空。 */
  it('⚠ 新建时点位汇总列一律留空：填上什么，保存时就等于替它建了一格修正', () => {
    const form = recordFormOf(
      null,
      [column({ key: 'kwh', source: 'point', default_value: 99 })],
      new Date(STAMP),
    )
    expect(form.texts.kwh).toBe('')
  })
})

/** 验证不同来源列在初值格式化时的小数位处理。 */
describe('点位汇总列的初值按列的小数位', () => {
  /** 验证点位汇总列按配置小数位格式化且未修改时不参与提交。 */
  it('采集值的浮点噪声按 decimals 收齐，没动过照样不提交', () => {
    const columns = [{ ...POINT_COLUMN, decimals: 3 }]
    const row = record({ values: { kwh: 1.2869999408721924 } })
    const form = recordFormOf(row, columns)
    expect(form.texts.kwh).toBe('1.287')
    expect(toRecordInput(form, form, columns).values).not.toHaveProperty('kwh')
  })

  /** 验证人工录入列保留原始数值精度而不按小数位截断。 */
  it('⚠ 人工录入列不按小数位收：它整份提交，收了就改了库里的值', () => {
    const columns = [column({ decimals: 1 })]
    const form = recordFormOf(record({ values: { inflow: 1.26 } }), columns)
    expect(form.texts.inflow).toBe('1.26')
  })
})

/** 验证空行判断规则。 */
describe('一格都没填', () => {
  /** 验证仅当全部字段为空时判定为空行。 */
  it('全是空值才算空行', () => {
    expect(isBlankInput({ ts: STAMP, values: { a: null } })).toBe(true)
    expect(isBlankInput({ ts: STAMP, values: {} })).toBe(true)
    expect(isBlankInput({ ts: STAMP, values: { a: null, b: 0 } })).toBe(false)
  })
})

/** 验证录入表单生成提交载荷的规则。 */
describe('提交载荷', () => {
  /** 验证未修改的点位汇总列不会出现在提交载荷中。 */
  it('⚠ 没动过的点位汇总列不提交：原样回传会给它凭空打上修正角标', () => {
    const opened = recordFormOf(record(), COLUMNS)
    const form = recordFormOf(record(), COLUMNS)
    form.texts.inflow = '20'
    const input = toRecordInput(form, opened, COLUMNS)
    expect(input.values).toHaveProperty('inflow', '20')
    expect(input.values).not.toHaveProperty('kwh')
  })

  /** 验证已修改的点位汇总列会被纳入提交载荷。 */
  it('动过的点位汇总列才提交，那一格才会被记成人工修正', () => {
    const opened = recordFormOf(record(), COLUMNS)
    const form = recordFormOf(record(), COLUMNS)
    form.texts.kwh = '77'
    expect(toRecordInput(form, opened, COLUMNS).values.kwh).toBe('77')
  })

  /** 验证清空点位汇总列时提交 null 表示撤销修正。 */
  it('清空点位汇总列提交的是空值——那是「撤销这一格的修正」', () => {
    const opened = recordFormOf(record(), COLUMNS)
    const form = recordFormOf(record(), COLUMNS)
    form.texts.kwh = ''
    const input = toRecordInput(form, opened, COLUMNS)
    expect(Object.hasOwn(input.values, 'kwh')).toBe(true)
    expect(input.values.kwh).toBeNull()
  })

  /** 验证未修改的人工录入列仍完整提交。 */
  it('⚠ 人工录入列一格没动也照样整份提交：后端的必填校验看的是提交后的整行', () => {
    const opened = recordFormOf(record(), COLUMNS)
    const form = recordFormOf(record(), COLUMNS)
    const input = toRecordInput(form, opened, COLUMNS)
    expect(Object.keys(input.values).sort()).toEqual(['inflow', 'on'])
  })

  /** 验证公式列不会出现在提交载荷中。 */
  it('公式列一个都不提交：它由后端算，手填的会被拒', () => {
    const opened = recordFormOf(record(), COLUMNS)
    expect(toRecordInput(opened, opened, COLUMNS).values).not.toHaveProperty(
      'ratio',
    )
  })

  /** 验证修改后的布尔列按布尔值提交。 */
  it('布尔列被拨动才算动过', () => {
    const opened = recordFormOf(record(), COLUMNS)
    const form = recordFormOf(record(), COLUMNS)
    form.texts.on = 'false'
    expect(toRecordInput(form, opened, COLUMNS).values.on).toBe(false)
  })

  /** 验证原本为空的布尔列保持提交 null。 */
  it('⚠ 没填过的布尔列原样提交空值，不许变成「否」', () => {
    const row = record({ values: { inflow: 12, kwh: 34, on: null } })
    const opened = recordFormOf(row, COLUMNS)
    const form = recordFormOf(row, COLUMNS)
    expect(toRecordInput(form, opened, COLUMNS).values.on).toBeNull()
  })

  /** 验证新建模式下无默认值的布尔列提交 null。 */
  it('新建时没有默认值的布尔列也提交空值', () => {
    const opened = recordFormOf(null, COLUMNS, new Date(STAMP))
    expect(toRecordInput(opened, opened, COLUMNS).values.on).toBeNull()
  })
})

/** 验证不同列状态的输入提示文案。 */
describe('填写提示', () => {
  /** 验证点位汇总列提示填写后将记为人工修正。 */
  it('⚠ 点位汇总列必须先说清「填了会记为人工修正」', () => {
    expect(writeHint(column({ source: 'point' }), null)).toContain('人工修正')
  })

  /** 验证已有修正的点位汇总列提示清空即撤销修正。 */
  it('已经有修正的那一格改说「清空即撤销」', () => {
    const row = record({
      overrides: {
        kwh: { value: 1, by: 'u1', by_name: '张工', at: STAMP, reason: null },
      },
    })
    expect(writeHint(column({ key: 'kwh', source: 'point' }), row)).toContain(
      '撤销修正',
    )
  })

  /** 验证必填人工录入列显示必填提示而选填列留空。 */
  it('必填的人工录入列说一句必填，其余不啰嗦', () => {
    expect(writeHint(column({ is_required: true }), null)).toBe('必填')
    expect(writeHint(column(), null)).toBe('')
  })
})
