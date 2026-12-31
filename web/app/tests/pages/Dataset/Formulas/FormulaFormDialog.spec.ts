/**
 * @fileoverview 新建与编辑库公式弹窗的功能契约测试，覆盖表单回填、插入引用、预览、提交校验与错误反馈。
 */
import '@/testing/katexDom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  DatasetFormulaDef,
  DatasetFormulaDefWithUsages,
  DatasetFormulaParam,
  DatasetFormulaUsage,
  DatasetTableSummary,
  DatasetColumn,
} from '@dt/contracts'
import { ERROR_CODES, PERMISSION_CODES } from '@dt/contracts'
import { DtSelect } from '@dt/ui'

import { BizError } from '@/api/client'
import * as dataset from '@/api/dataset'
import * as formulas from '@/api/datasetFormulas'
import FormulaFormDialog from '@/pages/Dataset/Formulas/components/FormulaFormDialog.vue'
import { useAuthStore } from '@/stores/auth'
import { createPinia, setActivePinia } from 'pinia'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造库公式形参测试数据。
 * @param over 需要覆盖的形参字段
 */
function param(over: Partial<DatasetFormulaParam> = {}): DatasetFormulaParam {
  return {
    name: '电耗',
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
    params: [param()],
    description: null,
    is_builtin: false,
    is_enabled: true,
    signature: '@折标煤(电耗)',
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造公式引用记录测试数据。
 * @param over 需要覆盖的引用记录字段
 */
function usage(over: Partial<DatasetFormulaUsage> = {}): DatasetFormulaUsage {
  return {
    table_id: 't1',
    table_code: 'energy',
    table_name: '能耗台账',
    column_id: 'c1',
    column_key: '标煤',
    column_name: '折标煤量',
    formula: '@折标煤({电耗})',
    is_direct: true,
    ...over,
  }
}

/**
 * 构造附带引用列表的库公式详情测试数据。
 * @param usages 引用该公式的台账列列表
 */
function withUsages(
  usages: DatasetFormulaUsage[] = [],
): DatasetFormulaDefWithUsages {
  return { ...def(), usages }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(formulas, 'createDatasetFormula').mockResolvedValue(def())
  vi.spyOn(formulas, 'updateDatasetFormula').mockResolvedValue(withUsages())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 挂载并打开公式表单弹窗。
 * @param formula 待编辑的公式定义，新建时为空
 */
async function open(formula: DatasetFormulaDef | null) {
  const wrapper = mount(FormulaFormDialog, {
    props: { modelValue: true, formula },
  })
  await flushPromises()
  return wrapper
}

/** 获取弹窗内全部单行输入框。 */
function inputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.dt-input__el')]
}

/** 获取弹窗内全部多行文本框。 */
function textareas(): HTMLTextAreaElement[] {
  return [...document.querySelectorAll<HTMLTextAreaElement>('.dt-textarea__el')]
}

/**
 * 向指定输入元素写入文本并触发输入事件。
 * @param field 目标输入元素
 * @param value 输入的新文本
 */
async function type(field: HTMLElement | undefined, value: string) {
  if (field === undefined) throw new Error('这一格不存在')
  Object.assign(field, { value })
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

/**
 * 点击文本完全匹配的按钮。
 * @param text 目标按钮文本
 */
function clickByText(text: string): void {
  const button = [...document.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === text,
  )
  button?.click()
}

/** 点击保存按钮并等待异步更新完成。 */
async function save(): Promise<void> {
  clickByText('保存')
  await flushPromises()
}

/** 填写新建公式所需的必填字段。 */
async function fillNew(): Promise<void> {
  await type(inputs()[0], '折标煤')
  await type(inputs()[1], '折标煤')
  await type(textareas()[0], '{电耗} * 0.1229')
}

/** 校验建/改库公式弹窗的核心交互与提交流程。 */
describe('建 / 改库公式弹窗', () => {
  /** 验证插入形参和跨表列引用时能替换选区并恢复焦点。 */
  it('插入形参与其他台账列时替换光标选区并恢复焦点', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'can').mockImplementation((codes) =>
      codes.includes(PERMISSION_CODES.datasetView),
    )
    const table = {
      id: 'water-1',
      code: 'water',
      name: '水量台账',
    } as DatasetTableSummary
    const column = {
      id: 'column-1',
      key: 'usage',
      name: '耗水量',
    } as DatasetColumn
    vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue({
      items: [table],
      total: 1,
      page: 1,
      size: 20,
    })
    vi.spyOn(dataset, 'listDatasetColumns').mockResolvedValue([column])
    await open(def({ expression: 'A + X' }))
    const editor = textareas()[0]
    expect(editor).toBeDefined()
    if (!editor) return
    editor.focus()
    editor.setSelectionRange(0, 1)
    editor.dispatchEvent(new Event('select', { bubbles: true }))
    clickByText('{电耗}')
    await flushPromises()
    expect(editor.value).toBe('{电耗} + X')
    expect(document.activeElement).toBe(editor)
    editor.setSelectionRange(7, 8)
    editor.dispatchEvent(new Event('select', { bubbles: true }))
    document
      .querySelector<HTMLButtonElement>('button[aria-label="引用台账"]')
      ?.click()
    await flushPromises()
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role=option]'),
    ].find((node) => node.textContent?.includes('水量台账'))
    expect(option).toBeDefined()
    option?.click()
    await flushPromises()
    clickByText('耗水量')
    await flushPromises()
    expect(editor.value).toBe('{电耗} + {water.usage}')
    expect(document.activeElement).toBe(editor)
  })

  /** 验证新建模式下名称与标识为空。 */
  it('新建时是空表单', async () => {
    await open(null)
    expect(inputs()[0]?.value).toBe('')
    expect(inputs()[1]?.value).toBe('')
  })

  /** 验证公式预览随输入动态更新并在清空后隐藏。 */
  it('公式体随输入更新分式、根式和分段预览，清空后隐藏', async () => {
    await open(def())
    const editor = textareas()[0]
    if (!editor) throw new Error('没有公式编辑器')
    editor.value = 'IF({总量}>0, SQRT({电耗}/{总量}), 0)'
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect(
      document.querySelectorAll('.dt-ledger-formula math mtr'),
    ).toHaveLength(2)
    expect(
      document.querySelector('.dt-ledger-formula math msqrt mfrac'),
    ).toBeTruthy()
    editor.value = ''
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect(document.querySelector('.dt-ledger-formula')).toBeNull()
  })

  /** 验证编辑模式下正确回填名称、标识和公式体。 */
  it('编辑时打开即铺好名称、标识与公式体', async () => {
    await open(def())
    expect(inputs()[0]?.value).toBe('折标煤')
    expect(inputs()[1]?.value).toBe('折标煤')
    expect(textareas()[0]?.value).toBe('{电耗} * 0.1229')
  })

  /** 验证编辑模式下禁止修改公式标识。 */
  it('⚠ 编辑时标识锁死：它就是调用点上的字面量，改一次每处调用当场解析失败', async () => {
    await open(def())
    expect(inputs()[1]?.disabled).toBe(true)
    expect(document.body.textContent).toContain('创建后不可修改')
  })

  /** 验证编辑模式下提示公式变更的影响范围。 */
  it('编辑时先把爆炸半径说在前面：改动即刻生效、历史行要重算', async () => {
    await open(def())
    expect(document.body.textContent).toContain(
      '公式变更将立即对所有引用该公式的台账列生效',
    )
  })

  /** 验证未改动内容直接重新打开后仍可正常保存。 */
  it('⚠ 重开同一条、一个字不改，保存照样发得出去（保存键不吊在校验结论上）', async () => {
    const wrapper = await open(def())
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    await save()
    expect(formulas.updateDatasetFormula).toHaveBeenCalledTimes(1)
  })

  /** 验证新建成功后的提示包含调用语法并关闭弹窗。 */
  it('建成之后的回执告诉人怎么调用它', async () => {
    const wrapper = await open(null)
    await fillNew()
    await save()
    expect(wrapper.emitted('saved')?.[0]?.[0]).toContain('@折标煤(…)')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })

  /** 验证说明留空时按空值提交并保留形参列表。 */
  it('说明留空提交 null，且形参原样带上', async () => {
    await open(null)
    await fillNew()
    await save()
    expect(formulas.createDatasetFormula).toHaveBeenCalledWith(
      expect.objectContaining({ description: null, params: [] }),
    )
  })

  /** 验证修改公式口径后回执包含受影响列数与重算提示。 */
  it('⚠ 改完口径的回执报出跟着走的列数与「要重算」', async () => {
    vi.mocked(formulas.updateDatasetFormula).mockResolvedValue(
      withUsages([usage(), usage({ column_id: 'c2', table_id: 't2' })]),
    )
    const wrapper = await open(def())
    await type(textareas()[0], '{电耗} * 0.13')
    await save()
    const message = String(wrapper.emitted('saved')?.[0]?.[0])
    expect(message).toContain('张台账中的 2 列')
    expect(message).toContain('重算')
  })

  /** 验证仅修改名称时回执不包含重算提示。 */
  it('⚠ 只改名称时回执不提重算——历史行一个都没过期', async () => {
    vi.mocked(formulas.updateDatasetFormula).mockResolvedValue(
      withUsages([usage()]),
    )
    const wrapper = await open(def())
    await type(inputs()[0], '折标准煤')
    await save()
    expect(String(wrapper.emitted('saved')?.[0]?.[0])).not.toContain('重算')
  })

  /** 验证标识冲突时展示提示并保持弹窗开启。 */
  it('标识被占用是一句指向那一格的话，且弹窗不关', async () => {
    vi.mocked(formulas.createDatasetFormula).mockRejectedValue(
      new BizError(
        ERROR_CODES.datasetFormulaCodeTaken,
        '公式标识已被占用：折标煤',
        409,
        'trace',
      ),
    )
    const wrapper = await open(null)
    await fillNew()
    await save()
    expect(document.body.textContent).toContain('该公式标识已被占用')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证公式非法时将错误信息展示在公式体附近。 */
  it('公式写不通时把后端那句话落在公式体那一格上', async () => {
    vi.mocked(formulas.createDatasetFormula).mockRejectedValue(
      new BizError(
        ERROR_CODES.datasetFormulaInvalid,
        '未知函数 FOO',
        400,
        'trace',
      ),
    )
    await open(null)
    await fillNew()
    await save()
    expect(document.body.textContent).toContain('未知函数 FOO')
  })

  /** 验证含取值形参时校验失败会补充检查默认值的提示。 */
  it('⚠ 有取值形参时补一句「报错可能指错地方」——那句话说的是样例调用', async () => {
    vi.mocked(formulas.createDatasetFormula).mockRejectedValue(
      new BizError(
        ERROR_CODES.datasetFormulaInvalid,
        '时间窗必须是字符串字面量',
        400,
        'trace',
      ),
    )
    const wrapper = await open(null)
    await fillNew()
    clickByText('添加参数')
    await flushPromises()
    wrapper
      .findAllComponents(DtSelect)[1]
      ?.vm.$emit('update:modelValue', 'value')
    await flushPromises()
    await type(inputs()[2], '窗口')
    await save()
    expect(document.body.textContent).toContain('时间窗必须是字符串字面量')
    expect(document.body.textContent).toContain('检查相应取值参数的默认值')
  })

  /** 验证无取值形参时不展示默认值检查提示。 */
  it('没有取值形参时不摆那句提示——它只会添乱', async () => {
    vi.mocked(formulas.createDatasetFormula).mockRejectedValue(
      new BizError(
        ERROR_CODES.datasetFormulaInvalid,
        '未知函数 FOO',
        400,
        'trace',
      ),
    )
    await open(null)
    await fillNew()
    await save()
    expect(document.body.textContent).not.toContain('检查相应取值参数的默认值')
  })

  /** 验证修改会破坏已有调用时列出不兼容项并保留输入。 */
  it('保存会破坏已有调用时，列出每一处并保留输入', async () => {
    vi.mocked(formulas.updateDatasetFormula).mockRejectedValue(
      new BizError(
        ERROR_CODES.datasetFormulaInUse,
        '两个调用不再兼容',
        409,
        'trace',
        [
          {
            field: 'columns[plant.a]',
            code: 'formula_incompatible',
            message: '月报的产量列需要两个实参',
          },
          {
            field: 'formulas[heat]',
            code: 'formula_incompatible',
            message: '供热公式需要两个实参',
          },
        ],
      ),
    )
    const wrapper = await open(def())
    await type(textareas()[0], '{电耗} * 3')
    await save()
    expect(document.body.textContent).toContain('月报的产量列需要两个实参')
    expect(document.body.textContent).toContain('供热公式需要两个实参')
    expect(textareas()[0]?.value).toBe('{电耗} * 3')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证通用请求失败时给出错误提示且不关闭弹窗。 */
  it('其余失败照旧给一句原因，且弹窗不关', async () => {
    vi.mocked(formulas.createDatasetFormula).mockRejectedValue(
      new Error('boom'),
    )
    const wrapper = await open(null)
    await fillNew()
    await save()
    expect(document.body.textContent).toContain('请求失败')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证必填项缺失时本地拦截提交。 */
  it('本地校验挡在提交前：名称空着不发请求', async () => {
    await open(null)
    await type(inputs()[1], '折标煤')
    await type(textareas()[0], '1')
    await save()
    expect(formulas.createDatasetFormula).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('请填名称')
  })
})

/** 校验表单内形参编辑表的增删与取值参数处理。 */
describe('形参表', () => {
  /** 验证添加和删除形参行后的列表状态变化。 */
  it('加一个之后多出一行，删掉之后回到没有形参', async () => {
    await open(null)
    clickByText('添加参数')
    await flushPromises()
    expect(document.body.textContent).not.toContain('尚未设置参数')
    const remove = document.querySelector<HTMLButtonElement>(
      'button[aria-label^="删除形参"]',
    )
    remove?.click()
    await flushPromises()
    expect(document.body.textContent).toContain('尚未设置参数')
  })

  /** 验证切换为取值类型后展示默认值输入框及必填提示。 */
  it('⚠ 切成取值档才出现默认值那一格，且当场说清它是干什么的', async () => {
    const wrapper = await open(null)
    clickByText('添加参数')
    await flushPromises()
    const kind = wrapper.findAllComponents(DtSelect)[1]
    kind?.vm.$emit('update:modelValue', 'value')
    await flushPromises()
    expect(document.body.textContent).toContain('必须填写默认值')
  })

  /** 验证纯数字默认值按数值类型提交。 */
  it('⚠ 数字默认值以数字提交：当字符串收的话后端渲成带引号的字面量，永远存不下来', async () => {
    const wrapper = await open(null)
    await fillNew()
    clickByText('添加参数')
    await flushPromises()
    const kind = wrapper.findAllComponents(DtSelect)[1]
    kind?.vm.$emit('update:modelValue', 'value')
    await flushPromises()
    await type(inputs()[2], '周期数')
    const slots = inputs()
    await type(slots[slots.length - 1], '12')
    await save()
    expect(formulas.createDatasetFormula).toHaveBeenCalledWith(
      expect.objectContaining({
        params: [
          { name: '周期数', kind: 'value', label: '', hint: '', default: 12 },
        ],
      }),
    )
  })
})
