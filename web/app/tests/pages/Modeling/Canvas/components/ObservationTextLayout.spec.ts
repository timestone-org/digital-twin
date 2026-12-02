/** @fileoverview 观察图的长字段名、单位、坐标标记与详细表格边界。 */
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ObservationPlot from '@/pages/Modeling/Canvas/components/ObservationPlot.vue'
import type { Plot } from '@/pages/Modeling/Canvas/scripts/observationModel'

const longField =
  '华东园区最不利工况冷却塔水温差_DistrictCoolingTowerWorstCaseTemperatureDelta'
const longUnit = '千瓦时每万平方米折算标准采暖日_kWhPerTenThousandSquareMeters'

/** 只读 SVG 实际显示的文字，标题保留给指针和读屏。 */
function visibleText(node: Element) {
  return Array.from(node.childNodes)
    .filter((n) => n.nodeType === 3)
    .map((n) => n.textContent?.trim())
    .join('')
}

it.each([false, true])(
  '字段截短后仍可查完整的中文和英文名称，放大=%s',
  (expanded) => {
    const plots: Plot[] = [
      { type: 'bars', bars: [{ label: longField, ratio: 0.5 }] },
      {
        type: 'boxes',
        boxes: [{ label: longField, unit: longUnit, values: [1, 2, 3, 4, 5] }],
      },
      {
        type: 'heat',
        diverging: true,
        labels: [longField],
        cells: [[{ value: 1, text: '1', title: '配对 3 行' }]],
      },
      {
        type: 'series',
        labels: [longField],
        unit: 'cm',
        rows: [{ time: 0, values: [1] }],
      },
    ]
    for (const plot of plots) {
      const wrapper = mount(ObservationPlot, {
        props: { plot, expanded, title: '布局' },
      })
      const texts = wrapper
        .findAll('text')
        .filter((t) => t.find('title').text().includes(longField))
      expect(texts.length, plot.type).toBeGreaterThan(0)
      expect(
        texts.some((t) => !visibleText(t.element).includes(longField)),
        plot.type,
      ).toBe(true)
      wrapper.unmount()
    }
  },
)
it('坐标轴使用简记，悬停仍有原始值和完整单位', () => {
  const plot: Plot = {
    type: 'pairs',
    points: [{ x: 1e16, y: 2e16 }],
    unit: longUnit,
  }
  const wrapper = mount(ObservationPlot, {
    props: { plot, expanded: true, title: '散点' },
  })
  const fields = wrapper.findAll('text')
  const ticks = fields.filter(
    (t) => t.get('title').text() === '10000000000000000',
  )
  expect(ticks).not.toHaveLength(0)
  expect(ticks.every((t) => visibleText(t.element).length <= 8)).toBe(true)
  const units = fields.filter((t) => t.get('title').text().includes(longUnit))
  expect(units).toHaveLength(2)
  expect(units.every((t) => visibleText(t.element).includes('…'))).toBe(true)
  wrapper.unmount()
})

it('长名称前缀相同时，热力图行列标签仍可分辨点位后缀', () => {
  const first = longField + '_A12',
    second = longField + '_B36'
  const plot: Plot = {
    type: 'heat',
    labels: [first, second],
    diverging: true,
    cells: Array.from({ length: 2 }, () =>
      Array.from({ length: 2 }, () => ({
        text: '1',
        value: 1,
        title: '配对 4 行',
      })),
    ),
  }
  const wrapper = mount(ObservationPlot, {
    props: { plot, expanded: true, title: '相关热力图' },
  })
  const name = (value: string) =>
    wrapper
      .findAll('text')
      .filter((t) => t.get('title').text() === value)
      .map((t) => visibleText(t.element))
  expect(name(first)).not.toEqual(name(second))
  expect(name(first).some((label) => label.endsWith('12'))).toBe(true)
  wrapper.unmount()
})
