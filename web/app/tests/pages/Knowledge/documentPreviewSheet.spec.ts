/**
 * @fileoverview 工作簿原件在线预览的多工作表展示、格式渲染与异常态测试。
 */
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentPreviewSheet from '@/pages/Knowledge/components/DocumentPreviewSheet.vue'

const excel = vi.hoisted(() => ({ default: vi.fn() }))
vi.mock('read-excel-file/browser', () => excel)

// 测试用多工作表示例数据
const SHEETS = [
  {
    sheet: '月度指标',
    data: [
      ['月份', '综合指数', '是否达标', '统计日'],
      ['2026-01', 0.3, false, new Date(Date.UTC(2026, 0, 31))],
      ['2026-02', 0.31, true, null],
    ],
  },
  {
    sheet: '口径说明',
    data: [
      ['列名', '含义'],
      ['综合指数', '加权平均'],
    ],
  },
]

beforeEach(() => {
  excel.default.mockReset()
  excel.default.mockResolvedValue(SHEETS)
})

/** 挂载工作簿预览组件并等待异步解析完成。 */
async function render(): Promise<VueWrapper> {
  const wrapper = mount(DocumentPreviewSheet, {
    props: { blob: new Blob(['xlsx']) },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

/** 工作簿原件预览相关测试。 */
describe('工作簿原件的画法', () => {
  /** 验证展示全部工作表页签并默认选中首张工作表。 */
  it('摆出全部工作表的页签，默认停在第一张', async () => {
    const wrapper = await render()

    expect(wrapper.text()).toContain('月度指标')
    expect(wrapper.text()).toContain('口径说明')
    expect(wrapper.findAll('th').map((one) => one.text())).toEqual([
      '月份',
      '综合指数',
      '是否达标',
      '统计日',
    ])
  })

  /** 验证布尔值、空值与日期按统一格式渲染。 */
  it('⚠ 各类单元格各有各的摆法，日期按 ISO 摆而不跟 locale 走', async () => {
    const wrapper = await render()

    const cells = wrapper
      .findAll('tbody tr')
      .map((row) => row.findAll('td').map((one) => one.text()))
    expect(cells[0]).toEqual(['2026-01', '0.3', '否', '2026-01-31'])
    expect(cells[1]).toEqual(['2026-02', '0.31', '是', ''])
  })

  /** 验证切换工作表页签后更新表头与数据内容。 */
  it('换一张工作表就换一份表头与正文', async () => {
    const wrapper = await render()

    const tab = wrapper
      .findAll('button')
      .find((one) => one.text() === '口径说明')
    await tab?.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('th').map((one) => one.text())).toEqual([
      '列名',
      '含义',
    ])
  })

  /** 验证超出显示上限时截断行数并提示未显示行数。 */
  it('⚠ 超过上限的行不画，但要如实说还剩多少', async () => {
    const rows = Array.from({ length: 500 }, (_unused, at) => [
      `2026-${at}`,
      at,
    ])
    excel.default.mockResolvedValue([
      { sheet: '大表', data: [['月份', '值'], ...rows] },
    ])

    const wrapper = await render()

    expect(wrapper.findAll('tbody tr')).toHaveLength(399)
    expect(wrapper.text()).toContain('另有 101 行未显示')
  })

  /** 验证仅含单张工作表时不显示页签切换栏。 */
  it('只有一张表时不摆页签——一个页签的切换器是纯噪音', async () => {
    excel.default.mockResolvedValue([SHEETS[0]])

    const wrapper = await render()

    expect(wrapper.text()).not.toContain('口径说明')
    expect(wrapper.find('.doc-sheet__tabs').exists()).toBe(false)
  })

  /** 验证无工作表时显示空态提示并结束加载状态。 */
  it('⚠ 一张工作表都没有时要说一句，而不是留一片空白', async () => {
    excel.default.mockResolvedValue([])

    const wrapper = await render()

    expect(wrapper.text()).toContain('工作簿中未找到工作表')
    expect(wrapper.find('.dt-spinner').exists()).toBe(false)
  })

  /** 验证空工作表显示无数据提示且保留页签切换能力。 */
  it('⚠ 工作表在、但一行都没有时也要说一句', async () => {
    excel.default.mockResolvedValue([{ sheet: '待填', data: [] }, SHEETS[1]])

    const wrapper = await render()

    expect(wrapper.text()).toContain('当前工作表暂无数据')
    expect(wrapper.find('.doc-sheet__tabs').exists()).toBe(true)
    expect(wrapper.find('table').exists()).toBe(false)
  })

  /** 验证工作簿解析失败时显示错误提示并结束加载状态。 */
  it('读不出来时说一句人话，而不是停在加载态', async () => {
    excel.default.mockRejectedValue(new Error('not a zip'))

    const wrapper = await render()

    expect(wrapper.text()).toContain('工作簿预览失败')
    expect(wrapper.find('.dt-spinner').exists()).toBe(false)
  })
})
