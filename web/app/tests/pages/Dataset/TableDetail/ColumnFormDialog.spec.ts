/**
 * @fileoverview 列配置表单弹窗的功能契约测试，覆盖初始回填、标识锁定、来源切换、公式校验门禁与提交错误处理。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetColumn, DatasetFormulaValidation } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as collect from '@/api/collect'
import * as dataset from '@/api/dataset'
import ColumnFormDialog from '@/pages/Dataset/TableDetail/components/ColumnFormDialog.vue'
import { VALIDATE_DEBOUNCE_MS } from '@/pages/Dataset/TableDetail/scripts/useFormulaValidation'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造台账列测试数据。
 * @param over 需要覆盖的列字段
 */
function column(over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: 'c1',
    table_id: 't1',
    key: 'kwh',
    name: '用电量',
    unit: 'kWh',
    decimals: 2,
    data_type: 'number',
    source: 'point',
    agg: 'delta',
    node_key: 'src1:meter.kwh',
    formula: null,
    formula_deps: null,
    order_index: 1,
    is_required: false,
    default_value: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

// 空白公式目录测试数据
const CATALOG = {
  categories: [],
  functions: [],
  operators: [],
  window_units: [],
  rules: [],
  columns: [],
  tables: [],
  library: [],
}

/**
 * 构造公式校验响应测试数据。
 * @param over 需要覆盖的校验结果字段
 */
function validation(over: Partial<DatasetFormulaValidation> = {}) {
  return {
    is_ok: true,
    error: null,
    deps: {
      same_row: [],
      prev: [],
      window: [],
      whole: [],
      external: [],
      model: [],
      referenced_keys: [],
    },
    notation: null,
    notation_text: '甲 + 乙',
    ...over,
  } satisfies DatasetFormulaValidation
}

beforeEach(() => {
  vi.spyOn(dataset, 'createDatasetColumn').mockResolvedValue(column())
  vi.spyOn(dataset, 'updateDatasetColumn').mockResolvedValue(column())
  vi.spyOn(dataset, 'getDatasetFormulaCatalog').mockResolvedValue(CATALOG)
  vi.spyOn(dataset, 'validateDatasetFormula').mockResolvedValue(validation())
  vi.spyOn(collect, 'listPoints').mockResolvedValue({
    items: [],
    page: 1,
    size: 200,
    total: 0,
  })
  vi.spyOn(collect, 'getSource').mockRejectedValue(new Error('未接'))
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 挂载并打开列配置表单弹窗。
 * @param target 待编辑的列记录，新建时为空
 */
async function open(target: DatasetColumn | null) {
  const wrapper = mount(ColumnFormDialog, {
    props: { modelValue: true, tableId: 't1', column: target },
  })
  await flushPromises()
  return wrapper
}

/** 获取弹窗内全部单行输入框。 */
function inputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.dt-input__el')]
}

/**
 * 向指定序号的输入框写入文本并触发输入事件。
 * @param index 目标输入框索引
 * @param value 输入的新文本
 */
async function type(index: number, value: string): Promise<void> {
  const field = inputs()[index]
  if (field === undefined) throw new Error(`第 ${index} 个输入框不存在`)
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

/** 点弹窗底部文案恰好等于这几个字的那个按钮。 */
/**
 * 点击文本完全匹配的按钮。
 * @param text 目标按钮文本
 */
async function click(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === text,
  )
  button?.click()
  await flushPromises()
}

/** 校验弹窗打开时的字段回填与列标识联动规则。 */
describe('打开即铺好现值', () => {
  /** 验证编辑模式下各项字段与已绑定点位标识正确展示。 */
  it('编辑态每一格都是库里的现值', async () => {
    await open(column())
    expect(inputs()[0]?.value).toBe('用电量')
    expect(inputs()[1]?.value).toBe('kwh')
    expect(document.body.textContent).toContain('src1:meter.kwh')
  })

  /** 验证编辑模式下禁止修改列标识。 */
  it('⚠ 编辑态的列标识是禁用的：改一次历史值就集体失联', async () => {
    await open(column())
    expect(inputs()[1]?.disabled).toBe(true)
    expect(document.body.textContent).toContain('创建后不可修改')
  })

  /** 验证新增模式下未手动修改标识时随列名称联动填充。 */
  it('新增态标识可填，且没手打过时跟着名称走', async () => {
    await open(null)
    expect(inputs()[1]?.disabled).toBe(false)
    await type(0, '进水量')
    expect(inputs()[1]?.value).toBe('进水量')
  })

  /** 验证手动填写标识后不再被列名称覆盖。 */
  it('手打过标识之后就再也不被名称覆盖', async () => {
    await open(null)
    await type(1, 'my_key')
    await type(0, '进水量')
    expect(inputs()[1]?.value).toBe('my_key')
  })
})

/** 校验不同列来源下对应配置表单块的展示。 */
describe('三选一的来源子块', () => {
  /** 验证人工录入来源展示默认值与必填选项。 */
  it('人工录入摆默认值与必填', async () => {
    await open(column({ source: 'manual' }))
    expect(document.body.textContent).toContain('默认值')
    expect(document.body.textContent).toContain('必填')
  })

  /** 验证点位汇总来源展示选点控件及聚合口径说明。 */
  it('点位汇总摆挑点位与聚合口径，且口径带一句怎么算的说明', async () => {
    await open(column())
    expect(document.body.textContent).toContain('选择点位')
    expect(document.body.textContent).toContain('聚合口径')
    expect(document.body.textContent).toContain('上一周期末值')
  })

  /** 验证公式来源展示公式编辑器及编辑模式切换。 */
  it('公式这一档挂的是编辑器：工具箱与两种编辑面都在', async () => {
    await open(column({ source: 'formula', formula: '{a}+{b}' }))
    expect(document.body.textContent).toContain('本表列')
    expect(document.body.textContent).toContain('分段')
  })
})

/** 校验公式列在通过校验前禁用保存按钮的行为。 */
describe('公式没校验通过就不放行保存', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** 推进校验周期并等待异步结果落定。 */
  async function settleCheck(): Promise<void> {
    await vi.advanceTimersByTimeAsync(VALIDATE_DEBOUNCE_MS)
    await flushPromises()
  }

  /** 查找弹窗中的保存按钮。 */
  function saveButton(): HTMLButtonElement | undefined {
    return [...document.querySelectorAll('button')].find(
      (one) => one.textContent?.trim() === '保存',
    )
  }

  /** 验证公式校验结果未返回时保存按钮保持禁用。 */
  it('⚠ 结论还没回来时保存是禁用的：不然点完保存才在后端撞上「公式写不通」', async () => {
    await open(column({ source: 'formula', formula: '{a}+{b}' }))
    expect(saveButton()?.disabled).toBe(true)
  })

  /** 验证公式校验通过后保存按钮恢复可用。 */
  it('校验通过就放行', async () => {
    await open(column({ source: 'formula', formula: '{a}+{b}' }))
    await settleCheck()
    expect(saveButton()?.disabled).toBe(false)
  })

  /** 验证公式校验失败时保持禁用并展示错误信息。 */
  it('后端说公式写不通就一直拦着', async () => {
    vi.mocked(dataset.validateDatasetFormula).mockResolvedValue(
      validation({ is_ok: false, error: '少了一个右括号', deps: null }),
    )
    await open(column({ source: 'formula', formula: '{a}+' }))
    await settleCheck()
    expect(saveButton()?.disabled).toBe(true)
    expect(document.body.textContent).toContain('少了一个右括号')
  })

  /** 验证非公式来源列不受公式校验门禁限制。 */
  it('⚠ 别的来源不受这条拦：那一档根本没有公式可校验', async () => {
    await open(column({ source: 'manual' }))
    expect(saveButton()?.disabled).toBe(false)
  })
})

/** 校验提交前的本地必填项校验规则。 */
describe('校验挡在提交前', () => {
  /** 验证列名称为空时拦截提交并展示错误文案。 */
  it('名称空着点保存不发请求，且那一格给出错误文案', async () => {
    await open(null)
    await click('保存')
    expect(dataset.createDatasetColumn).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('请填列名称')
  })

  /** 验证点位列未选择点位时拦截提交并提示。 */
  it('点位列没挑点位时同样挡住', async () => {
    await open(column({ node_key: '' }))
    await click('保存')
    expect(dataset.updateDatasetColumn).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('请选择点位')
  })
})

/** 校验新增与编辑列保存时的请求与错误反馈。 */
describe('保存', () => {
  /** 验证新增列提交创建请求并在回执中包含列名。 */
  it('新增走建列端点，报出的那一句带上刚建的列名', async () => {
    const wrapper = await open(null)
    await type(0, '进水量')
    await click('保存')
    expect(dataset.createDatasetColumn).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ key: '进水量', name: '进水量' }),
    )
    expect(wrapper.emitted('saved')?.[0]?.[0]).toContain('用电量')
  })

  /** 验证编辑列提交更新请求且不携带列标识字段。 */
  it('编辑走改列端点，且补丁里没有 key', async () => {
    await open(column())
    await click('保存')
    const patch = vi.mocked(dataset.updateDatasetColumn).mock.calls[0]?.[2]
    expect(Object.keys(patch ?? {})).not.toContain('key')
  })

  /** 验证列标识冲突错误落在标识输入项上。 */
  it('⚠ 标识被占用是一句指向某一格的话，不该弹成通用失败', async () => {
    vi.mocked(dataset.createDatasetColumn).mockRejectedValueOnce(
      new BizError(
        ERROR_CODES.datasetColumnKeyTaken,
        '列标识已存在',
        409,
        'trace',
      ),
    )
    await open(null)
    await type(0, '进水量')
    await click('保存')
    expect(document.body.textContent).toContain('已存在该列标识')
  })

  /** 验证其他提交错误展示失败提示且不关闭弹窗。 */
  it('别的失败走通用提示，弹窗不关', async () => {
    vi.mocked(dataset.createDatasetColumn).mockRejectedValueOnce(
      new BizError(ERROR_CODES.validationFailed, '公式校验失败', 400, 'trace'),
    )
    const wrapper = await open(null)
    await type(0, '进水量')
    await click('保存')
    expect(document.body.textContent).toContain('公式校验失败')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})
