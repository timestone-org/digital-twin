/**
 * @fileoverview 引用反查弹窗的功能契约测试，覆盖标题、引用明细、间接标记、重算指引与失败重试。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

import FormulaUsagesDialog from '@/pages/Dataset/Formulas/components/FormulaUsagesDialog.vue'
import type { FormulaUsageRow } from '@/pages/Dataset/Formulas/scripts/formulaView'

/**
 * 构造公式引用列表行测试数据。
 * @param over 需要覆盖的引用行字段
 */
function row(over: Partial<FormulaUsageRow> = {}): FormulaUsageRow {
  return {
    id: 'c1',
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

enableAutoUnmount(afterEach)

/**
 * 挂载并打开引用反查弹窗。
 * @param over 需要覆盖的组件属性
 */
function open(over: Partial<Record<string, unknown>> = {}) {
  return mount(FormulaUsagesDialog, {
    props: {
      modelValue: true,
      title: '折标煤',
      rows: [row()],
      loading: false,
      error: null,
      ...over,
    },
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  })
}

/** 判断列表中是否存在「间接」标签。 */
function hasIndirectTag(): boolean {
  return [...document.querySelectorAll('.dt-tag')].some((node) =>
    node.textContent?.includes('间接'),
  )
}

/** 校验引用反查弹窗的展示与交互行为。 */
describe('引用反查弹窗', () => {
  /** 验证弹窗标题标明被反查的公式名称。 */
  it('标题点名是哪一条公式的引用面', () => {
    open()
    expect(document.body.textContent).toContain('引用「折标煤」的台账列')
  })

  /** 验证弹窗指引用户前往台账详情页执行重算。 */
  it('⚠ 指清重算在各自的台账详情页做——这里没有批量重算', () => {
    open()
    expect(document.body.textContent).toContain('详情页重算')
  })

  /** 验证展示引用台账、列名及调用公式文本。 */
  it('列出台账、列名与那一列的公式', () => {
    open()
    expect(document.body.textContent).toContain('能耗台账')
    expect(document.body.textContent).toContain('折标煤量')
    expect(document.body.textContent).toContain('@折标煤({电耗})')
  })

  /** 验证间接引用记录展示「间接」标签。 */
  it('间接引用要标出来：改这一列救不了，得去改那条库公式', () => {
    open({ rows: [row({ is_direct: false })] })
    expect(hasIndirectTag()).toBe(true)
  })

  /** 验证直接引用记录不展示「间接」标签。 */
  it('直接引用不标', () => {
    open()
    expect(hasIndirectTag()).toBe(false)
  })

  /** 验证加载失败时展示错误并支持触发重试事件。 */
  it('取数失败给得出重试，而不是一片空白', async () => {
    const wrapper = open({ rows: [], error: '请求失败，请重试' })
    expect(document.body.textContent).toContain('请求失败')
    const retry = [...document.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === '重试',
    )
    retry?.click()
    await flushPromises()
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  /** 验证点击关闭时向外同步关闭状态。 */
  it('关掉时把开关交回调用方', async () => {
    const wrapper = open()
    const close = [...document.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === '关闭',
    )
    close?.click()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })
})
