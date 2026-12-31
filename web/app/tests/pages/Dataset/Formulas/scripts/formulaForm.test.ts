/**
 * @fileoverview 公式表单纯逻辑单元测试，覆盖草稿回填、形参默认值解析、本地校验、入参组装与口径变更判定。
 */
import { describe, expect, it } from 'vitest'
import type { DatasetFormulaDef, DatasetFormulaParam } from '@dt/contracts'

import {
  blankParam,
  formStateOf,
  hasError,
  isSemanticChange,
  lacksDefault,
  paramDefaultText,
  parseParamDefault,
  toCreateInput,
  toParamKind,
  toPatchInput,
  validateFormulaForm,
  type FormulaFormState,
} from '@/pages/Dataset/Formulas/scripts/formulaForm'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造库公式形参测试数据。
 * @param over 需要覆盖的形参字段
 */
function param(over: Partial<DatasetFormulaParam> = {}): DatasetFormulaParam {
  return {
    name: '本期',
    kind: 'column',
    label: '',
    hint: '',
    default: null,
    ...over,
  }
}

/**
 * 构造库公式定义测试数据。
 * @param over 需要覆盖的公式定义字段
 */
function def(over: Partial<DatasetFormulaDef> = {}): DatasetFormulaDef {
  return {
    id: 'f1',
    code: '折标煤',
    name: '折标煤',
    category: 'energy',
    expression: '{电耗} * 0.1229',
    params: [param({ name: '电耗' })],
    description: null,
    is_builtin: true,
    is_enabled: true,
    signature: '@折标煤(电耗)',
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

let seed = 0
/** 生成递增的形参行标识。 */
const nextRowId = (): string => `p${(seed += 1)}`

/**
 * 构造公式表单状态测试数据。
 * @param over 需要覆盖的表单状态字段
 */
function state(over: Partial<FormulaFormState> = {}): FormulaFormState {
  return {
    code: '折标煤',
    name: '折标煤',
    category: 'energy',
    expression: '{电耗} * 0.1229',
    description: '',
    params: [{ ...param({ name: '电耗' }), rowId: 'r1' }],
    ...over,
  }
}

/** 校验表单草稿回填与默认行生成逻辑。 */
describe('草稿回填', () => {
  /** 验证新建草稿初始化为空表单并使用默认分类。 */
  it('新建时是空表单，分类落在默认档', () => {
    const draft = formStateOf(null, nextRowId)
    expect(draft.code).toBe('')
    expect(draft.category).toBe('custom')
    expect(draft.params).toEqual([])
  })

  /** 验证编辑草稿回填原有公式字段值。 */
  it('编辑时铺好现值', () => {
    const draft = formStateOf(def(), nextRowId)
    expect(draft.code).toBe('折标煤')
    expect(draft.expression).toBe('{电耗} * 0.1229')
  })

  /** 验证修改草稿形参不会污染原始公式对象。 */
  it('⚠ 形参逐项复制：改表单不该改到列表上那一行', () => {
    const source = def()
    const draft = formStateOf(source, nextRowId)
    const first = draft.params[0]
    if (first === undefined) throw new Error('形参没铺进来')
    first.name = '换了'
    expect(source.params[0]?.name).toBe('电耗')
  })

  /** 验证每条回填形参分配唯一行标识。 */
  it('⚠ 每一行都拿到一个 rowId：v-for 用索引做 key 会让删中间一行整体错位', () => {
    const draft = formStateOf(
      def({ params: [param(), param({ name: '上期' })] }),
      nextRowId,
    )
    const ids = draft.params.map((one) => one.rowId)
    expect(new Set(ids).size).toBe(2)
  })

  /** 验证新增空白形参默认类型为列引用。 */
  it('新加的空白行是列引用档', () => {
    expect(blankParam('r9').kind).toBe('column')
  })
})

/** 校验形参默认值的解析、格式化、缺失判定与类型窄化。 */
describe('形参默认值那一格', () => {
  /** 验证纯数字字符串解析为数值。 */
  it("⚠ 纯数字进数字：当字符串收会渲成 PREV({x}, '12')，那一步永远校验不过", () => {
    expect(parseParamDefault('12')).toBe(12)
  })

  /** 验证时间窗文本按去引号字符串解析。 */
  it('时间窗按字符串收，且不自己补引号——引号由后端补', () => {
    expect(parseParamDefault('24h')).toBe('24h')
    expect(parseParamDefault("'24h'")).toBe('24h')
  })

  /** 验证空白字符串解析为空值。 */
  it('留空即没有默认值，不是空串', () => {
    expect(parseParamDefault('  ')).toBeNull()
  })

  /** 验证数值、文本及空值能正确转换为输入框文本。 */
  it('数字与文本都读得回那一格里', () => {
    expect(paramDefaultText(12)).toBe('12')
    expect(paramDefaultText('24h')).toBe('24h')
    expect(paramDefaultText(null)).toBe('')
  })

  /** 验证仅取值形参缺少默认值时判定为缺失。 */
  it('⚠ 只有取值形参缺默认值才要提醒：列引用档本来就不填这一格', () => {
    expect(lacksDefault(param({ kind: 'value', default: null }))).toBe(true)
    expect(lacksDefault(param({ kind: 'value', default: 12 }))).toBe(false)
    expect(lacksDefault(param({ kind: 'column', default: null }))).toBe(false)
  })

  /** 验证有效参数类型可窄化且未知值返回未定义。 */
  it('下拉抛回来的字符串窄化成档位，不认的给 undefined', () => {
    expect(toParamKind('value')).toBe('value')
    expect(toParamKind('analysis')).toBeUndefined()
  })
})

/** 校验公式表单的本地校验规则。 */
describe('本地校验', () => {
  /** 验证名称与公式体为空时返回对应错误。 */
  it('名称与公式体空着时挡在提交前', () => {
    const found = validateFormulaForm(
      state({ name: ' ', expression: ' ' }),
      false,
    )
    expect(found.name).toBe('请填名称')
    expect(found.expression).toBe('请填写公式体')
    expect(hasError(found)).toBe(true)
  })

  /** 验证新建态拦截含非法字符的公式标识。 */
  it('标识不合法时说清哪些字符不许用——后端的 pattern 就是这一条', () => {
    expect(
      validateFormulaForm(state({ code: '带 空格' }), false).code,
    ).not.toBe('')
    expect(validateFormulaForm(state({ code: 'a@b' }), false).code).not.toBe('')
  })

  /** 验证编辑态跳过公式标识格式校验。 */
  it('⚠ 编辑态不校验标识：它建后不可改，那一格是锁死的', () => {
    expect(validateFormulaForm(state({ code: '带 空格' }), true).code).toBe('')
  })

  /** 验证重复的形参名称被校验拦截。 */
  it('形参重名挡下来——后端展开时两处会共用一个位置', () => {
    const params = [
      { ...param({ name: '甲' }), rowId: 'r1' },
      { ...param({ name: '甲' }), rowId: 'r2' },
    ]
    expect(validateFormulaForm(state({ params }), false).params).toContain(
      '重复',
    )
  })

  /** 验证空白形参名称被校验拦截。 */
  it('形参没名字也挡下来', () => {
    const params = [{ ...param({ name: '  ' }), rowId: 'r1' }]
    expect(validateFormulaForm(state({ params }), false).params).not.toBe('')
  })

  /** 验证形参数量超过上限 8 个时被拦截。 */
  it('形参超过 8 个挡下来——与后端 MAX_FX_PARAMS 同界', () => {
    const params = Array.from({ length: 9 }, (_, index) => ({
      ...param({ name: `p${index}` }),
      rowId: `r${index}`,
    }))
    expect(validateFormulaForm(state({ params }), false).params).toContain('8')
  })

  /** 验证合法表单不产生任何校验错误。 */
  it('都填对时一条错都没有', () => {
    expect(hasError(validateFormulaForm(state(), false))).toBe(false)
  })
})

/** 校验表单数据转换为创建与更新请求载荷的逻辑。 */
describe('出参组装', () => {
  /** 验证创建载荷包含标识并剔除界面行标识。 */
  it('新建带上标识，且 rowId 不进请求体', () => {
    const input = toCreateInput(state())
    expect(input.code).toBe('折标煤')
    expect(input.params[0]).toEqual(param({ name: '电耗' }))
  })

  /** 验证空白说明转换为空值提交。 */
  it('说明留空提交的是 null 而不是空串——后端不收空串', () => {
    expect(toCreateInput(state({ description: '  ' })).description).toBeNull()
  })

  /** 验证更新载荷不包含标识和启用开关字段。 */
  it('⚠ 补丁里没有 code，也没有 is_enabled：改口径与翻开关是两件事', () => {
    const patch = toPatchInput(state())
    expect(patch).not.toHaveProperty('code')
    expect(patch).not.toHaveProperty('is_enabled')
  })
})

/** 校验公式语义变更判定逻辑。 */
describe('这次改动动没动口径', () => {
  /** 验证修改公式体被判定为语义变更。 */
  it('改公式体算', () => {
    expect(
      isSemanticChange(def(), state({ expression: '{电耗} * 0.13' })),
    ).toBe(true)
  })

  /** 验证修改形参定义被判定为语义变更。 */
  it('改形参也算', () => {
    const params = [
      { ...param({ name: '电耗', kind: 'value', default: 1 }), rowId: 'r1' },
    ]
    expect(isSemanticChange(def(), state({ params }))).toBe(true)
  })

  /** 验证仅修改名称与分类不判定为语义变更。 */
  it('⚠ 只改名称与分类不算：那时提「要重算」是一句假话', () => {
    expect(
      isSemanticChange(def(), state({ name: '折标准煤', category: 'basic' })),
    ).toBe(false)
  })
})
