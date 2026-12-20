/** @fileoverview 算子参数 schema 转换为字段定义与初值的契约，含引用解析、控件映射与枚举文案。 */
import { describe, expect, it } from 'vitest'

import {
  defaultsOf,
  fieldsOf,
} from '@/pages/Modeling/Canvas/scripts/schemaForm'

// 含各类控件与引用的测试算子 schema
const LEDGER_SCHEMA = {
  $defs: {
    RowSource: { enum: ['collect', 'manual', 'all'], type: 'string' },
  },
  properties: {
    table_code: {
      title: '数据台账',
      type: 'string',
      'x-dt-widget': 'table',
    },
    columns: {
      title: '取哪些列',
      type: 'array',
      items: { type: 'string' },
      'x-dt-widget': 'column',
    },
    since: { title: '起始时刻', type: 'string', 'x-dt-widget': 'moment' },
    row_source: {
      $ref: '#/$defs/RowSource',
      default: 'collect',
      description: 'collect=按周期聚合；manual=人工录入；all=全要',
      title: '行来源',
    },
    row_limit: {
      default: 50_000,
      maximum: 200_000,
      minimum: 1,
      title: '行数上限',
      type: 'integer',
    },
    keep_first: { default: true, title: '只留第一条', type: 'boolean' },
    target_column: {
      title: '目标列',
      type: 'string',
      'x-dt-widget': 'column',
    },
  },
  required: ['table_code'],
  type: 'object',
}

/** 验证算子 schema 解析为表单字段定义的行为。 */
describe('把算子 schema 摊成字段表', () => {
  /** 验证结构化规则参数映射为 JSON 控件并保留对应容器默认值。 */
  it('结构化规则参数保留对象与数组，使用专用编辑控件', () => {
    const fields = fieldsOf({
      properties: {
        fields: { type: 'object', 'x-dt-widget': 'energy-rules-json' },
        topology: { type: 'array', 'x-dt-widget': 'energy-rules-json' },
      },
    })
    expect(fields.map((field) => field.widget)).toEqual(['json', 'json'])
    expect(defaultsOf(fields)).toEqual({ fields: {}, topology: [] })
  })
  /** 验证按列汇总参数映射为列映射控件并解析聚合选项。 */
  it('按列汇总使用列映射控件并解析聚合枚举', () => {
    const fields = fieldsOf({
      $defs: { Agg: { type: 'string', enum: ['sum', 'avg'] } },
      properties: {
        column_aggregations: {
          type: 'object',
          additionalProperties: { $ref: '#/$defs/Agg' },
          'x-dt-widget': 'column-aggregations',
          description: 'sum=求和；avg=平均',
        },
      },
    })
    expect(fields[0]?.widget).toBe('column-aggregations')
    expect(fields[0]?.options).toEqual([
      { value: 'sum', label: '求和' },
      { value: 'avg', label: '平均' },
    ])
    expect(defaultsOf(fields)).toEqual({ column_aggregations: {} })
  })
  /** 验证自定义控件标记映射到对应的表单控件。 */
  it('三个自定义标记各自映射到自己的控件', () => {
    const byKey = new Map(fieldsOf(LEDGER_SCHEMA).map((f) => [f.key, f]))

    expect(byKey.get('table_code')?.widget).toBe('table')
    expect(byKey.get('columns')?.widget).toBe('columns')
    expect(byKey.get('since')?.widget).toBe('moment')
  })

  /** 验证列引用字段按值类型区分单选与多选控件。 */
  it('列引用按 schema 的类型分成单选与多选两种控件', () => {
    const byKey = new Map(fieldsOf(LEDGER_SCHEMA).map((f) => [f.key, f]))

    expect(byKey.get('target_column')?.widget).toBe('column')
  })

  /** 验证单值列引用的初值为空字符串。 */
  it('单值列引用的初值是空串而不是空数组', () => {
    const config = defaultsOf(fieldsOf(LEDGER_SCHEMA))

    expect(config['target_column']).toBe('')
  })

  /** 验证未指定自定义标记时按 schema 类型选择控件。 */
  it('没有标记时按 JSON Schema 的类型选控件', () => {
    const byKey = new Map(fieldsOf(LEDGER_SCHEMA).map((f) => [f.key, f]))

    expect(byKey.get('row_limit')?.widget).toBe('integer')
    expect(byKey.get('keep_first')?.widget).toBe('switch')
  })

  /** 验证通过引用定义的枚举仍解析为下拉选择控件。 */
  it('枚举跟着 $ref 跳进 $defs，不会退化成自由文本框', () => {
    const field = fieldsOf(LEDGER_SCHEMA).find((f) => f.key === 'row_source')

    expect(field?.widget).toBe('select')
    expect(field?.options.map((o) => o.value)).toEqual([
      'collect',
      'manual',
      'all',
    ])
  })

  /** 验证描述中的键值映射完整覆盖枚举时用作选项文案。 */
  it('描述里的「值=说明」成对写法当作选项文案', () => {
    const field = fieldsOf(LEDGER_SCHEMA).find((f) => f.key === 'row_source')

    expect(field?.options.map((o) => o.label)).toEqual([
      '按周期聚合',
      '人工录入',
      '全要',
    ])
    expect(field?.hint).toBe('')
  })

  /** 验证仅剔除已被选项展示的说明并保留其余提示文本。 */
  it('只去掉下拉已展示的说明，保留额外的使用条件', () => {
    const [field] = fieldsOf({
      properties: {
        mode: {
          enum: ['sum', 'avg'],
          description: 'sum=求和；avg=平均；缺失值会跳过',
        },
      },
    })

    expect(field?.options.map((option) => option.label)).toEqual([
      '求和',
      '平均',
    ])
    expect(field?.hint).toBe('缺失值会跳过')
  })

  /** 验证描述映射未完整覆盖枚举时保留原始枚举值并保留提示文本。 */
  it('成对写法只覆盖了一部分枚举值时，一个都不用', () => {
    const partial = {
      $defs: { Mode: { enum: ['a', 'b'], type: 'string' } },
      properties: {
        mode: { $ref: '#/$defs/Mode', description: 'a=甲' },
      },
    }

    const field = fieldsOf(partial)[0]

    expect(field?.options.map((o) => o.label)).toEqual(['a', 'b'])
    expect(field?.hint).toBe('a=甲')
  })

  /** 验证数值上下限与必填标记正确透传至字段定义。 */
  it('上下限与必填原样带出来', () => {
    const byKey = new Map(fieldsOf(LEDGER_SCHEMA).map((f) => [f.key, f]))

    expect(byKey.get('row_limit')?.min).toBe(1)
    expect(byKey.get('row_limit')?.max).toBe(200_000)
    expect(byKey.get('table_code')?.isRequired).toBe(true)
    expect(byKey.get('since')?.isRequired).toBe(false)
  })

  /** 验证异常形态的属性定义可安全降级而不中断解析。 */
  it('认不出的属性形状不会让整份 schema 崩掉', () => {
    const junk = { properties: { odd: 42 }, required: 'not-a-list' }

    const field = fieldsOf(junk)[0]

    expect(field?.key).toBe('odd')
    expect(field?.widget).toBe('text')
    expect(field?.isRequired).toBe(false)
  })
})

/** 验证依据字段定义生成参数初值的规则。 */
describe('一份参数的初值', () => {
  /** 验证优先采用 schema 显式声明的默认值。 */
  it('schema 写了默认就用它', () => {
    const config = defaultsOf(fieldsOf(LEDGER_SCHEMA))

    expect(config['row_source']).toBe('collect')
    expect(config['row_limit']).toBe(50_000)
    expect(config['keep_first']).toBe(true)
  })

  /** 验证未声明默认值时按控件类型填充空值。 */
  it('没写默认的按控件给空值，不留 undefined', () => {
    const config = defaultsOf(fieldsOf(LEDGER_SCHEMA))

    expect(config['table_code']).toBe('')
    expect(config['columns']).toEqual([])
    expect(Object.values(config).some((v) => v === undefined)).toBe(false)
  })
})
