/**
 * @fileoverview 公式编辑器组件的功能契约测试，覆盖实时校验防抖与竞态隔离、文本与分段编辑面切换、选区光标恢复与目录降级。
 */
import '@/testing/katexDom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  DatasetFormulaCatalog,
  DatasetFormulaValidation,
} from '@dt/contracts'

import * as dataset from '@/api/dataset'
import FormulaEditor from '@/pages/Dataset/TableDetail/components/FormulaEditor.vue'
import FormulaToolbox from '@/pages/Dataset/TableDetail/components/FormulaToolbox.vue'
import { VALIDATE_DEBOUNCE_MS } from '@/pages/Dataset/TableDetail/scripts/useFormulaValidation'

// 预置公式目录测试数据
const CATALOG: DatasetFormulaCatalog = {
  categories: [{ value: 'math', label: '数学' }],
  functions: [
    {
      name: 'ABS',
      category: 'math',
      signature: 'ABS(x)',
      description: '绝对值',
      example: 'ABS({差值})',
      args: ['x'],
      min_args: 1,
      max_args: 1,
    },
  ],
  operators: [{ value: '+', label: '加' }],
  window_units: [{ value: '1h', label: '1 小时' }],
  rules: ['除数为 0 时结果为空'],
  columns: [
    {
      key: '进水量',
      name: '进水量',
      unit: 'm³',
      data_type: 'number',
      source: 'point',
    },
    {
      key: '出水量',
      name: '出水量',
      unit: 'm³',
      data_type: 'number',
      source: 'point',
    },
  ],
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
      same_row: ['进水量'],
      prev: [],
      window: [],
      whole: [],
      external: [],
      model: [],
      referenced_keys: ['进水量'],
    },
    notation: { t: 'col', name: '进水量', unit: 'm³', key: '进水量' },
    notation_text: '进水量',
    ...over,
  } satisfies DatasetFormulaValidation
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(dataset, 'getDatasetFormulaCatalog').mockResolvedValue(CATALOG)
  vi.spyOn(dataset, 'validateDatasetFormula').mockResolvedValue(validation())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/**
 * 挂载公式编辑器并等待首次校验完成。
 * @param formula 初始公式文本
 */
async function open(formula = '{进水量}') {
  const wrapper = mount(FormulaEditor, {
    props: { formula, tableId: 't1', columnKey: 'ratio', unit: 'm³' },
  })
  await settle()
  return wrapper
}

/** 推进防抖时间并等待异步校验完成。 */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(VALIDATE_DEBOUNCE_MS)
  await flushPromises()
}

/** 公式编辑器组件包装器类型。 */
type Editor = Awaited<ReturnType<typeof open>>

/**
 * 获取编辑器当前渲染的多行文本框。
 * @param wrapper 编辑器组件包装器
 */
function textarea(wrapper: Editor) {
  return wrapper.get('textarea')
}

/**
 * 设置文本框内容并等待视图同步。
 * @param wrapper 编辑器组件包装器
 * @param value 输入的新公式文本
 */
async function type(wrapper: Editor, value: string): Promise<void> {
  await textarea(wrapper).setValue(value)
  await flushPromises()
}

/**
 * 点击工具箱中以指定文本开头的按钮。
 * @param wrapper 编辑器组件包装器
 * @param text 目标按钮前缀文本
 */
async function clickChip(wrapper: Editor, text: string): Promise<void> {
  const chip = wrapper
    .findAll('button')
    .find((one) => one.text().trim().startsWith(text))
  if (chip === undefined) throw new Error(`工具箱里没有「${text}」`)
  await chip.trigger('click')
  await flushPromises()
}

/**
 * 点击文本完全匹配的按钮。
 * @param wrapper 编辑器组件包装器
 * @param text 目标按钮文本
 */
async function click(wrapper: Editor, text: string): Promise<void> {
  const button = wrapper
    .findAll('button')
    .find((one) => one.text().trim() === text)
  if (button === undefined) throw new Error(`没有「${text}」这个按钮`)
  await button.trigger('click')
  await flushPromises()
}

/**
 * 读取组件最近一次抛出的校验通过状态。
 * @param wrapper 编辑器组件包装器
 */
function lastValidity(wrapper: Editor): boolean | undefined {
  const events = wrapper.emitted('validity')
  const last = events?.[events.length - 1]
  return typeof last?.[0] === 'boolean' ? last[0] : undefined
}

/** 校验公式实时校验的防抖、错误呈现与过期结果过滤。 */
describe('实时校验', () => {
  /** 验证挂载时校验初始公式并在通过后展示可用态与读法。 */
  it('挂上就校验一次现有公式，通过后亮「可用」并画出读法', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('可用')
    expect(wrapper.find('.fe-math math').exists()).toBe(true)
    expect(lastValidity(wrapper)).toBe(true)
  })

  /** 验证未达到防抖时长时不发起校验请求。 */
  it('⚠ 防抖 400ms：没到点一次都不发', async () => {
    const wrapper = await open()
    vi.mocked(dataset.validateDatasetFormula).mockClear()
    await type(wrapper, '{进水量} +')
    await vi.advanceTimersByTimeAsync(VALIDATE_DEBOUNCE_MS - 50)
    expect(dataset.validateDatasetFormula).not.toHaveBeenCalled()
    await settle()
    expect(dataset.validateDatasetFormula).toHaveBeenCalledTimes(1)
  })

  /** 验证连续输入合并为一次校验请求。 */
  it('连着敲只发最后那一次', async () => {
    const wrapper = await open()
    vi.mocked(dataset.validateDatasetFormula).mockClear()
    await type(wrapper, '{进')
    await type(wrapper, '{进水')
    await type(wrapper, '{进水量}')
    await settle()
    expect(dataset.validateDatasetFormula).toHaveBeenCalledTimes(1)
  })

  /** 验证语法不合法作为正常校验状态展示而非服务异常。 */
  it('⚠ is_ok=false 是正常的编辑器状态，不是请求失败', async () => {
    vi.mocked(dataset.validateDatasetFormula).mockResolvedValue(
      validation({
        is_ok: false,
        error: '公式写不通：少了一个右括号',
        deps: null,
      }),
    )
    const wrapper = await open('{进水量} +')
    expect(wrapper.text()).toContain('少了一个右括号')
    expect(wrapper.text()).not.toContain('无法连接校验服务')
    expect(lastValidity(wrapper)).toBe(false)
  })

  /** 验证校验请求失败时提示异常但不阻塞保存。 */
  it('⚠ 校验这条链路打不通时不拦保存：「不知道对不对」不是「不对」', async () => {
    vi.mocked(dataset.validateDatasetFormula).mockRejectedValue(
      new Error('boom'),
    )
    const wrapper = await open()
    expect(wrapper.text()).toContain('无法连接校验服务')
    expect(lastValidity(wrapper)).toBe(true)
  })

  /** 验证先发后到的过期校验结果不会覆盖新结论。 */
  it('⚠ 慢的那次回来晚了不许覆盖新结论', async () => {
    const wrapper = await open()
    /** 释放较慢校验请求的占位回调。 */
    let releaseSlow: (value: DatasetFormulaValidation) => void = () => {}
    vi.mocked(dataset.validateDatasetFormula)
      .mockImplementationOnce(
        () =>
          new Promise<DatasetFormulaValidation>((resolve) => {
            releaseSlow = resolve
          }),
      )
      .mockResolvedValue(validation({ notation_text: '出水量' }))

    await type(wrapper, '{进水量} + 1')
    await vi.advanceTimersByTimeAsync(VALIDATE_DEBOUNCE_MS)
    await type(wrapper, '{出水量} + 2')
    await settle()
    releaseSlow(validation({ is_ok: false, error: '旧的错误', deps: null }))
    await flushPromises()

    expect(wrapper.text()).not.toContain('旧的错误')
    expect(wrapper.text()).toContain('可用')
  })
})

/** 校验输入变更后立即清除旧校验结论的行为。 */
describe('时序规矩三：文本一变立刻熄灯', () => {
  /** 验证修改字符后立即移除可用状态与预览。 */
  it('改一个字符就撤掉上一次的结论与读法', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('可用')
    await type(wrapper, '{进水量} + ')
    expect(wrapper.text()).not.toContain('可用')
    expect(wrapper.find('.fe-math math').exists()).toBe(false)
    expect(lastValidity(wrapper)).toBe(false)
  })

  /** 验证公式清空后回到未校验态且不发送校验请求。 */
  it('清空即回到未校验态，也不再发请求', async () => {
    const wrapper = await open()
    vi.mocked(dataset.validateDatasetFormula).mockClear()
    await type(wrapper, '   ')
    await settle()
    expect(dataset.validateDatasetFormula).not.toHaveBeenCalled()
    expect(lastValidity(wrapper)).toBe(false)
  })
})

/** 校验切换至分段编辑面时的单次初始化与写回行为。 */
describe('时序规矩一：分段面只在切进去那一刻播种', () => {
  /** 验证可拆分的分支公式按各分支初始化分段输入。 */
  it('拆得开就按各档播种', async () => {
    const wrapper = await open('IF({进水量} > 0, 1, 0)')
    await click(wrapper, '分段')
    const boxes = wrapper.findAll('textarea')
    expect(boxes.map((one) => one.element.value)).toEqual([
      '{进水量} > 0',
      '1',
      '0',
    ])
  })

  /** 验证不可拆分公式放入兜底分支且不丢失原文。 */
  it('⚠ 拆不开就把整条公式放进「否则」，不许丢掉用户写好的算式', async () => {
    const wrapper = await open('{进水量} - {出水量}')
    await click(wrapper, '分段')
    const boxes = wrapper.findAll('textarea')
    expect(boxes.map((one) => one.element.value)).toEqual([
      '',
      '',
      '{进水量} - {出水量}',
    ])
  })

  /** 验证后续校验结果返回不会覆盖正在编辑的分段输入。 */
  it('⚠ 播种之后校验回包不许再动各档：正在打字的那一格会被光标复位', async () => {
    const wrapper = await open('IF({进水量} > 0, 1, 0)')
    await click(wrapper, '分段')
    await wrapper.findAll('textarea')[1]?.setValue('12')
    await settle()
    expect(wrapper.findAll('textarea')[1]?.element.value).toBe('12')
  })

  /** 验证修改分段内容后回写为统一公式文本。 */
  it('改一档就拼回同一行文本，多档拼成 IFS', async () => {
    const wrapper = await open('IF({进水量} > 0, 1, 0)')
    await click(wrapper, '分段')
    await click(wrapper, '加一个分支')
    await wrapper.findAll('textarea')[2]?.setValue('{出水量} > 0')
    await flushPromises()
    const emitted = wrapper.emitted('update:formula')
    expect(emitted?.[emitted.length - 1]?.[0]).toBe(
      'IFS({进水量} > 0, 1, {出水量} > 0, , 0)',
    )
  })
})

/** 校验从分段面切回文本面时的选区重置行为。 */
describe('时序规矩二：切回文本面重置选区', () => {
  /** 验证切回文本面后再次插入不会替换原有开头内容。 */
  it('⚠ 切回来再插入不许吃掉开头几个字符', async () => {
    const wrapper = await open('{进水量} - {出水量}')
    const box = textarea(wrapper)
    box.element.setSelectionRange(0, 6)
    await box.trigger('select')

    await click(wrapper, '分段')
    await click(wrapper, '文本')
    await clickChip(wrapper, '进水量')

    const emitted = wrapper.emitted('update:formula')
    const last = emitted?.[emitted.length - 1]?.[0]
    expect(last).toBe('{进水量} - {出水量}{进水量}')
  })
})

/** 校验文本面插入片段后的光标定位。 */
describe('文本面插入后的光标', () => {
  /** 验证插入函数片段后光标定位至指定偏移位置。 */
  it('⚠ 插入函数后光标落在括号里，而不是整条公式末尾', async () => {
    const wrapper = await open('{进水量}')
    const box = textarea(wrapper)
    box.element.setSelectionRange(0, 0)
    await box.trigger('select')

    wrapper
      .getComponent(FormulaToolbox)
      .vm.$emit('insert', { snippet: 'ABS()', caret: 4 })
    await flushPromises()

    const node = box.element
    expect(node.value).toBe('ABS(){进水量}')
    expect(node.selectionStart).toBe(4)
    expect(node.selectionEnd).toBe(4)
  })
})

/** 校验文本面与分段面共享同一公式状态的行为。 */
describe('两种面共用同一条公式', () => {
  /** 验证分段模式下从工具箱插入会写入最近聚焦的分段格。 */
  it('分段面下工具箱插进最近聚焦的那一格，而不是那个已经不在的文本框', async () => {
    const wrapper = await open('IF({进水量} > 0, 1, 0)')
    await click(wrapper, '分段')
    const box = wrapper.findAll('textarea')[1]
    box?.element.setSelectionRange(0, 1)
    await box?.trigger('select')
    await clickChip(wrapper, '出水量')
    const emitted = wrapper.emitted('update:formula')
    expect(emitted?.[emitted.length - 1]?.[0]).toBe(
      'IF({进水量} > 0, {出水量}, 0)',
    )
  })

  /** 验证删除最后一个分支后保留兜底表达式并切回文本面。 */
  it('删到一档不剩就不再是分支公式，把兜底那一支留成整条公式', async () => {
    const wrapper = await open('IF({进水量} > 0, 1, {出水量})')
    await click(wrapper, '分段')
    const remove = wrapper
      .findAll('button')
      .find((one) => one.attributes('aria-label') === '删除第 1 档')
    await remove?.trigger('click')
    await flushPromises()
    const emitted = wrapper.emitted('update:formula')
    expect(emitted?.[emitted.length - 1]?.[0]).toBe('{出水量}')
    expect(wrapper.find('textarea').attributes('aria-label')).toBe('公式')
  })

  /** 验证清空公式后重置状态并切回文本编辑面。 */
  it('清空回到未校验态，且退回文本面', async () => {
    const wrapper = await open('IF({进水量} > 0, 1, 0)')
    await click(wrapper, '分段')
    const clear = wrapper
      .findAll('button')
      .find((one) => one.attributes('aria-label') === '清空公式')
    await clear?.trigger('click')
    await flushPromises()
    const emitted = wrapper.emitted('update:formula')
    expect(emitted?.[emitted.length - 1]?.[0]).toBe('')
    expect(wrapper.find('textarea').attributes('aria-label')).toBe('公式')
  })
})

/** 校验公式目录加载失败时的降级可用性。 */
describe('降级', () => {
  /** 验证函数目录失败时仅提示异常，公式编辑与校验仍可正常进行。 */
  it('⚠ 函数目录取不到只是没有快速插入，公式照样能写、照样校验', async () => {
    vi.mocked(dataset.getDatasetFormulaCatalog).mockRejectedValue(
      new Error('boom'),
    )
    const wrapper = await open()
    expect(wrapper.text()).toContain('函数目录加载失败')
    expect(wrapper.find('textarea').exists()).toBe(true)
    expect(wrapper.text()).toContain('可用')
    expect(lastValidity(wrapper)).toBe(true)
  })
})
