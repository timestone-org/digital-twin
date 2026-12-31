/**
 * @fileoverview 公式试算面板组件的测试套件，验证样例值输入、结果提示、缺失说明与过期结果清理行为。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetFormulaPreview } from '@dt/contracts'

import * as dataset from '@/api/dataset'
import FormulaTrial from '@/pages/Dataset/TableDetail/components/FormulaTrial.vue'

// 试算列元数据测试夹具
const COLUMNS = [
  {
    key: 'inflow',
    name: '进水量',
    unit: 'm³',
    data_type: 'number' as const,
    source: 'point' as const,
  },
]

/**
 * 构造公式试算结果对象。
 * @param over 需要覆盖的试算结果字段
 */
function preview(over: Partial<DatasetFormulaPreview> = {}) {
  return {
    is_ok: true,
    value: 12.5,
    error: null,
    missing: [],
    should_suggest_sum: false,
    history_refs: [],
    ...over,
  } satisfies DatasetFormulaPreview
}

beforeEach(() => {
  vi.spyOn(dataset, 'previewDatasetFormula').mockResolvedValue(preview())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 挂载公式试算组件。
 * @param over 需要覆盖的组件属性
 */
function open(over: Record<string, unknown> = {}) {
  return mount(FormulaTrial, {
    props: {
      tableId: 't1',
      columnKey: 'ratio',
      formula: '{inflow} * 2',
      sameRow: ['inflow'],
      columns: COLUMNS,
      ready: true,
      unit: 'm³',
      ...over,
    },
  })
}

/** 公式试算组件挂载包装器类型。 */
type Trial = ReturnType<typeof open>

/**
 * 点击试算按钮并等待异步更新完成。
 * @param wrapper 组件挂载包装器
 */
async function run(wrapper: Trial): Promise<void> {
  await wrapper.get('button').trigger('click')
  await flushPromises()
}

/** 验证试算样例值表单的展示与提交流程。 */
describe('样例值', () => {
  /** 验证仅列出公式引用的本表列并展示名称与单位。 */
  it('只列公式真的引用到的本表列，名字与单位取自目录', () => {
    const wrapper = open()
    expect(wrapper.text()).toContain('进水量')
    expect(wrapper.get('input').attributes('placeholder')).toBe('m³')
  })

  /** 验证缺少列目录时回退展示列标识。 */
  it('目录取不到时退回列 key，而不是什么都不显示', () => {
    expect(open({ columns: [] }).text()).toContain('inflow')
  })

  /** 验证可解析的数值输入按数字类型提交。 */
  it('填得成数就按数发，否则原样当文本', async () => {
    const wrapper = open()
    await wrapper.get('input').setValue('3.5')
    await run(wrapper)
    expect(dataset.previewDatasetFormula).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ values: { inflow: 3.5 } }),
      expect.anything(),
    )
  })

  /** 验证留空的样例值不会以空字符串发送。 */
  it('留空即「这一列没有值」，不往上发一个空串', async () => {
    const wrapper = open()
    await run(wrapper)
    expect(dataset.previewDatasetFormula).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ values: {} }),
      expect.anything(),
    )
  })

  /** 验证公式未通过校验时禁用试算操作。 */
  it('公式还没校验通过时不给试算', () => {
    const wrapper = open({ ready: false })
    expect(wrapper.text()).toContain('公式校验通过之后才能试算')
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  })
})

/** 验证试算结果与异常状态的展示行为。 */
describe('结果', () => {
  /** 验证正常结果包含计算值与列单位。 */
  it('算出来多少就报多少，带上这一列的单位', async () => {
    const wrapper = open()
    await run(wrapper)
    expect(wrapper.text()).toContain('12.5')
    expect(wrapper.text()).toContain('m³')
  })

  /** 验证空结果会明确提示缺失的列名。 */
  it('⚠ 空不是算错了，要说清是哪几列没填', async () => {
    vi.mocked(dataset.previewDatasetFormula).mockResolvedValue(
      preview({ value: null, missing: ['inflow'] }),
    )
    const wrapper = open()
    await run(wrapper)
    expect(wrapper.text()).toContain('结果：空')
    expect(wrapper.text()).toContain('进水量')
  })

  /** 验证缺失导致为空且存在建议时提示改用 SUM。 */
  it('纯加法被缺失弄空时才提议改用 SUM', async () => {
    vi.mocked(dataset.previewDatasetFormula).mockResolvedValue(
      preview({ value: null, missing: ['inflow'], should_suggest_sum: true }),
    )
    const wrapper = open()
    await run(wrapper)
    expect(wrapper.text()).toContain('改用 SUM')
  })

  /** 验证包含历史引用时提示试算不读取历史数据。 */
  it('⚠ 读历史的那些引用要照实说是按空算的', async () => {
    vi.mocked(dataset.previewDatasetFormula).mockResolvedValue(
      preview({ history_refs: ["SUM_OVER(inflow, '1d')"] }),
    )
    const wrapper = open()
    await run(wrapper)
    expect(wrapper.text()).toContain('试算不读历史')
    expect(wrapper.text()).toContain("SUM_OVER(inflow, '1d')")
  })

  /** 验证公式求值失败时展示错误信息。 */
  it('后端说算不出来就照说，不假装有个数', async () => {
    vi.mocked(dataset.previewDatasetFormula).mockResolvedValue(
      preview({ is_ok: false, value: null, error: '除数为 0' }),
    )
    const wrapper = open()
    await run(wrapper)
    expect(wrapper.text()).toContain('除数为 0')
  })

  /** 验证请求异常时不显示虚假结果。 */
  it('请求本身失败说的是「试算失败」，不是一个假的结果', async () => {
    vi.mocked(dataset.previewDatasetFormula).mockRejectedValue(new Error('x'))
    const wrapper = open()
    await run(wrapper)
    expect(wrapper.text()).not.toContain('结果：')
  })
})

/** 验证公式变更时陈旧试算结果的处理规则。 */
describe('陈旧结果', () => {
  /** 验证公式变化后立即隐藏之前的试算结果。 */
  it('⚠ 公式一改，上一次那个数立刻从界面上消失', async () => {
    const wrapper = open()
    await run(wrapper)
    expect(wrapper.text()).toContain('12.5')

    await wrapper.setProps({ formula: '{inflow} * 3' })
    await flushPromises()
    expect(wrapper.text()).not.toContain('12.5')
  })

  /** 验证公式恢复为已试算文本时保留对应结果。 */
  it('改回原样时那次结果仍然算数：它本来就是这条公式的', async () => {
    const wrapper = open()
    await run(wrapper)
    await wrapper.setProps({ formula: '{inflow} * 3' })
    await wrapper.setProps({ formula: '{inflow} * 2' })
    await flushPromises()
    expect(wrapper.text()).toContain('12.5')
  })
})
