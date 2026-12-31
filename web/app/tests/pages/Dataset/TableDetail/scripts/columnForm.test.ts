/**
 * @fileoverview 列表单纯逻辑的测试套件，验证标识建议、表单回显、字段校验、默认值解析、请求载荷组装与预填规则。
 */
import { describe, expect, it } from 'vitest'
import type { DatasetColumn } from '@dt/contracts'

import {
  emptyColumnForm,
  formStateOf,
  hasNoError,
  parseDefaultValue,
  suggestKey,
  toCreateInput,
  toPatchInput,
  validateColumnForm,
  type ColumnFormState,
} from '@/pages/Dataset/TableDetail/scripts/columnForm'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试默认时间戳

/**
 * 构造台账列测试对象。
 * @param over 需要覆盖的列字段
 */
function column(over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: 'c1',
    table_id: 't1',
    key: '进水量',
    name: '进水量',
    unit: 'm³',
    decimals: 2,
    data_type: 'number',
    source: 'point',
    agg: 'delta',
    node_key: 'src1:meter.kwh',
    formula: null,
    formula_deps: null,
    order_index: 3,
    is_required: true,
    default_value: 12,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造列表单状态测试对象。
 * @param over 需要覆盖的表单字段
 */
function form(over: Partial<ColumnFormState> = {}): ColumnFormState {
  return { ...emptyColumnForm(), key: 'k', name: '名称', ...over }
}

/** 验证从列名生成列标识的规则。 */
describe('标识建议', () => {
  /** 验证中文字符原样保留。 */
  it('⚠ 中文原样留着：公式里写 {进水量} 比 {inflow} 直观，后端也放行', () => {
    expect(suggestKey('进水量')).toBe('进水量')
  })

  /** 验证将可能引起公式歧义的字符替换为下划线。 */
  it('只把会让公式歧义的字符换掉', () => {
    expect(suggestKey('进水量 (m³)')).toBe('进水量_m³')
    expect(suggestKey('a.b:c')).toBe('a_b_c')
  })

  /** 验证去除首尾多余空白与下划线。 */
  it('首尾不留下划线', () => {
    expect(suggestKey('  进水量  ')).toBe('进水量')
  })
})

/** 验证现有列配置与空状态转换为表单状态的规则。 */
describe('铺回表单', () => {
  /** 验证编辑模式下回显列配置各字段值。 */
  it('打开编辑时每一格都是库里的现值', () => {
    const state = formStateOf(column())
    expect(state.key).toBe('进水量')
    expect(state.agg).toBe('delta')
    expect(state.nodeKey).toBe('src1:meter.kwh')
    expect(state.decimals).toBe(2)
    expect(state.isRequired).toBe(true)
  })

  /** 验证对象、空值与布尔默认值按可还原格式序列化。 */
  it('⚠ 默认值不走 String()：对象会变成 [object Object]，再也存不回去', () => {
    expect(formStateOf(column({ default_value: { a: 1 } })).defaultValue).toBe(
      '{"a":1}',
    )
    expect(formStateOf(column({ default_value: null })).defaultValue).toBe('')
    expect(formStateOf(column({ default_value: false })).defaultValue).toBe(
      'false',
    )
  })

  /** 验证新增模式下返回默认空表单状态。 */
  it('新增时是一份空表单', () => {
    expect(formStateOf(null).key).toBe('')
    expect(formStateOf(null).source).toBe('manual')
  })
})

/** 验证列表单各字段在新建与编辑模式下的校验规则。 */
describe('校验', () => {
  /** 验证名称与列标识不能为空。 */
  it('名称与标识都不许空——保存键在 form 之外，原生 required 永远不触发', () => {
    const found = validateColumnForm(form({ key: '', name: ' ' }), false)
    expect(found.key).not.toBe('')
    expect(found.name).not.toBe('')
    expect(hasNoError(found)).toBe(false)
  })

  /** 验证列标识符合允许的字符集约束。 */
  it('标识的字符集与后端 pattern 同集合', () => {
    expect(validateColumnForm(form({ key: 'a b' }), false).key).not.toBe('')
    expect(validateColumnForm(form({ key: 'a{b}' }), false).key).not.toBe('')
    expect(validateColumnForm(form({ key: '进水量_1' }), false).key).toBe('')
  })

  /** 验证编辑模式下跳过列标识校验。 */
  it('编辑态不再校验标识：那一格是禁用的，报错指不到任何能改的地方', () => {
    expect(validateColumnForm(form({ key: 'a b' }), true).key).toBe('')
  })

  /** 验证点位来源列必须填写有效点位标识。 */
  it('点位列必须给点位标识，且短于后端下界就报错', () => {
    expect(
      validateColumnForm(form({ source: 'point', nodeKey: '' }), false).nodeKey,
    ).not.toBe('')
    expect(
      validateColumnForm(form({ source: 'point', nodeKey: 'a:b' }), false)
        .nodeKey,
    ).toBe('')
  })

  /** 验证公式来源列必须填写公式表达式。 */
  it('公式列必须写公式', () => {
    expect(
      validateColumnForm(form({ source: 'formula', formula: '  ' }), false)
        .formula,
    ).not.toBe('')
  })

  /** 验证人工录入列不校验点位与公式字段。 */
  it('人工录入列不因为空的点位标识或空公式被拦住', () => {
    expect(hasNoError(validateColumnForm(form(), false))).toBe(true)
  })
})

/** 验证不同数据类型下默认值的解析规则。 */
describe('默认值解析', () => {
  /** 验证数值、布尔与文本默认值按目标类型解析。 */
  it('按列的数据类型存原值保类型', () => {
    expect(
      parseDefaultValue(form({ dataType: 'number', defaultValue: '3.5' })),
    ).toBe(3.5)
    expect(
      parseDefaultValue(form({ dataType: 'bool', defaultValue: '是' })),
    ).toBe(true)
    expect(
      parseDefaultValue(form({ dataType: 'bool', defaultValue: 'no' })),
    ).toBe(false)
    expect(
      parseDefaultValue(form({ dataType: 'string', defaultValue: ' x ' })),
    ).toBe('x')
  })

  /** 验证无法解析或为空的数值默认值返回 null。 */
  it('⚠ 数值填不成数值时落 null 而不是 NaN：空的默认值只是「不预填」', () => {
    expect(
      parseDefaultValue(form({ dataType: 'number', defaultValue: '是' })),
    ).toBeNull()
    expect(parseDefaultValue(form({ defaultValue: '' }))).toBeNull()
  })
})

/** 验证创建与更新请求载荷的字段裁剪与归一化规则。 */
describe('出参组装', () => {
  /** 验证切换为人工录入时清空点位与公式字段。 */
  it('⚠ 切成人工录入后点位与公式一并清空：不清的话下次改回来会拿到旧绑定', () => {
    const input = toCreateInput(
      form({ source: 'manual', nodeKey: 'src1:x', formula: '{a}+1' }),
    )
    expect(input.node_key).toBeNull()
    expect(input.formula).toBeNull()
  })

  /** 验证非点位列仍填充默认聚合方式。 */
  it('非点位列也给一个合法的 agg——后端那一列 NOT NULL', () => {
    expect(toCreateInput(form({ source: 'manual' })).agg).toBe('avg')
    expect(toCreateInput(form({ source: 'point', agg: 'sum' })).agg).toBe('sum')
  })

  /** 验证非人工录入列忽略必填与默认值设置。 */
  it('必填与默认值只对人工录入列有意义', () => {
    const input = toCreateInput(
      form({ source: 'point', isRequired: true, defaultValue: '7' }),
    )
    expect(input.is_required).toBe(false)
    expect(input.default_value).toBeNull()
  })

  /** 验证空白单位文本归一化为 null。 */
  it('空单位落 null 而不是空串——后端 minLength 是 1', () => {
    expect(toCreateInput(form({ unit: '  ' })).unit).toBeNull()
    expect(toCreateInput(form({ unit: 'kWh' })).unit).toBe('kWh')
  })

  /** 验证未填写的小数位数归一化为 null。 */
  it('留空的小数位落 null = 不限', () => {
    expect(toCreateInput(form({ decimals: undefined })).decimals).toBeNull()
  })

  /** 验证更新载荷不包含不可变的列标识字段。 */
  it('⚠ 补丁里没有 key：改一次等于让这一列的历史值集体失联', () => {
    expect(Object.keys(toPatchInput(form()))).not.toContain('key')
    expect(toCreateInput(form({ key: ' 进水量 ' })).key).toBe('进水量')
  })
})

/** 验证带公式预填参数初始化列表单的规则。 */
describe('助手提议的预填', () => {
  /** 验证预填公式时同步将来源切换为公式。 */
  it('连来源一起切成公式', () => {
    const state = formStateOf(null, { formula: '{本期} * 2' })
    expect(state.source).toBe('formula')
    expect(state.formula).toBe('{本期} * 2')
  })

  /** 验证新增模式下同时预填列标识。 */
  it('新增时连列标识一起预填', () => {
    const state = formStateOf(null, { formula: '1 + 1', key: '增量' })
    expect(state.key).toBe('增量')
  })

  /** 验证编辑模式下保持既有列标识不变。 */
  it('编辑时不动列标识：它建后不可改', () => {
    const state = formStateOf(column(), { formula: '1 + 1', key: '别的' })
    expect(state.key).toBe(column().key)
  })

  /** 验证未提供预填内容时返回原始默认状态。 */
  it('没有预填时原样返回', () => {
    expect(formStateOf(null).formula).toBe('')
    expect(formStateOf(null, {}).source).toBe('manual')
  })
})
