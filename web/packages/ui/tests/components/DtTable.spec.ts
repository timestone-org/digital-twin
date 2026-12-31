/** @fileoverview 验证数据表格组件的列渲染、排序交互、溢出提示与固定列契约。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DtTableColumn } from '@dt/contracts'

import DtTable from '../../src/components/DtTable/DtTable.vue'

/** 表格测试行数据结构。 */
interface Row {
  id: string
  name: string
}

// 默认测试列配置
const COLUMNS: DtTableColumn[] = [
  { key: 'name', label: '名称', sortable: true },
  { key: 'extra', label: '附加', align: 'right', width: '8rem' },
]

const ROW_A: Row = { id: 'a', name: '甲' } // 测试行甲
const ROW_B: Row = { id: 'b', name: '乙' } // 测试行乙
const ROW_C: Row = { id: 'c', name: '丙' } // 测试行丙
const ROWS: Row[] = [ROW_A, ROW_B] // 默认测试行集合

/**
 * 挂载带默认列与行数据的表格组件。
 * @param props 覆盖的表格属性。
 */
function render(props: Record<string, unknown> = {}) {
  return mount(DtTable, {
    props: { columns: COLUMNS, rows: ROWS, ...props },
    slots: { 'cell-name': '<span class="probe">{{ params.row.name }}</span>' },
  })
}

/** 校验数据表格的渲染、排序、无障碍、布局与行键稳定性契约。 */
describe('DtTable', () => {
  /** 验证单元格内容溢出时悬停提示完整文本且未溢出时移除提示。 */
  it('悬停时按当前列宽显示溢出的全文，列宽足够时取消提示', async () => {
    const name = '一号机组📈 <img src=x onerror=alert(1)> 冷却水回水温度'
    const wrapper = render({ fixedLayout: true, rows: [{ id: 'a', name }] })
    const cell = wrapper.get('td')
    const label = cell.get('.probe')
    Object.defineProperty(cell.element, 'scrollWidth', { value: 240 })
    Object.defineProperty(cell.element, 'clientWidth', {
      value: 100,
      configurable: true,
    })
    await label.trigger('mouseover')
    expect(cell.attributes('title')).toBe(name)
    expect(cell.find('img').exists()).toBe(false)
    Object.defineProperty(cell.element, 'clientWidth', { value: 240 })
    await label.trigger('mouseover')
    expect(cell.attributes('title')).toBeUndefined()
  })

  /** 验证插槽内容截断时提供全文提示并保留自定义提示。 */
  it('插槽自行截断时可查看全文，保留插槽已有的提示', async () => {
    const wrapper = render()
    const label = wrapper.get('.probe')
    Object.defineProperty(label.element, 'scrollWidth', { value: 180 })
    await label.trigger('mouseover')
    expect(wrapper.get('td').attributes('title')).toBe('甲')
    label.element.setAttribute('title', '查看详情')
    await label.trigger('mouseover')
    expect(label.attributes('title')).toBe('查看详情')
  })

  /** 验证可排序表头截断时显示完整列名提示且保留排序图标。 */
  it('可排序表头截断时提示完整列名，排序箭头仍在按钮内', async () => {
    const label = '冷冻水供水总管入口温度（℃）'
    const wrapper = render({
      columns: [{ key: 'name', label, sortable: true }],
      sort: { key: 'name', desc: true },
    })
    const button = wrapper.get('th button')
    Object.defineProperty(button.element, 'scrollWidth', { value: 200 })
    await button.trigger('mouseover')
    expect(wrapper.get('th').attributes('title')).toBe(label)
    expect(button.find('svg').exists()).toBe(true)
  })

  /** 验证表头文本及顺序与列定义一致。 */
  it('表头来自列定义，顺序一致', () => {
    const headers = render()
      .findAll('th')
      .map((th) => th.text())
    expect(headers).toEqual(['名称', '附加'])
  })

  /** 验证隐藏表头仍保留列语义与可访问名称。 */
  it('隐藏表头保留列语义、文本和可访问名称', () => {
    const headers = render({ hiddenHeaderKeys: ['extra'] }).findAll('th')
    expect(headers[0]?.text()).toBe('名称')
    expect(headers[1]?.text()).toBe('附加')
    expect(headers[1]?.attributes('scope')).toBe('col')
    expect(headers[1]?.attributes('aria-label')).toBe('附加')
  })

  /** 验证隐藏可排序表头仍可访问并触发排序事件。 */
  it('隐藏可排序表头文字时仍可命名并触发排序', async () => {
    const wrapper = render({ hiddenHeaderKeys: ['name'] })
    const sort = wrapper.get('th button')
    expect(wrapper.get('th').text()).toBe('名称')
    expect(sort.text()).toBe('')
    expect(sort.attributes('aria-label')).toBe('名称')
    await sort.trigger('click')
    expect(wrapper.emitted('update:sort')).toEqual([
      [{ key: 'name', desc: false }],
    ])
  })

  /** 验证提供插槽的列使用插槽内容渲染。 */
  it('给了插槽的列用插槽渲染', () => {
    expect(
      render()
        .findAll('.probe')
        .map((n) => n.text()),
    ).toEqual(['甲', '乙'])
  })

  /** 验证未提供插槽的列渲染占位符。 */
  it('没给插槽的列落到占位符，而不是渲染 undefined', () => {
    const cells = render().findAll('tbody tr:first-child td')
    expect(cells[1]?.text()).toBe('—')
  })

  /** 验证列宽配置应用到对应列定义元素。 */
  it('列宽落到 col 上，不写死在每个单元格里', () => {
    const cols = render().findAll('col')
    expect(cols[1]?.attributes('style')).toContain('8rem')
  })

  /** 验证列对齐样式应用到表头与单元格。 */
  it('对齐方式落到 th 与 td 上', () => {
    const wrapper = render()
    expect(wrapper.findAll('th')[1]?.classes()).toContain('is-right')
    expect(wrapper.findAll('td')[1]?.classes()).toContain('is-right')
  })

  /** 验证表格最小宽度属性应用到表格元素。 */
  it('最小宽度落到 table 上，窄屏靠外层横向滚动', () => {
    const wrapper = render({ minWidth: '70rem' })
    expect(wrapper.find('table').attributes('style')).toContain('70rem')
  })

  /** 验证默认不启用固定列宽布局。 */
  it('⚠ 默认不开固定列宽：开着会改掉全仓每一张表的列宽排布', () => {
    expect(render().find('table').classes()).not.toContain('is-fixed')
  })

  /** 验证开启固定列宽选项后应用对应样式类。 */
  it('要了固定列宽才给——不给的话 column.width 只是个建议，浏览器按内容重排', () => {
    expect(render({ fixedLayout: true }).find('table').classes()).toContain(
      'is-fixed',
    )
  })

  /** 验证仅在传入表格标题时渲染标题节点。 */
  it('caption 给了才渲染——读屏靠它知道这张表是什么', () => {
    expect(render().find('caption').exists()).toBe(false)
    expect(render({ caption: '用户列表' }).find('caption').text()).toBe(
      '用户列表',
    )
  })

  /** 验证首次点击可排序列触发升序事件。 */
  it('可排序列点一下抛升序', async () => {
    const wrapper = render()
    await wrapper.find('th button').trigger('click')
    expect(wrapper.emitted('update:sort')).toEqual([
      [{ key: 'name', desc: false }],
    ])
  })

  /** 验证升序状态下再次点击触发降序事件。 */
  it('已经是升序时再点抛降序', async () => {
    const wrapper = render({ sort: { key: 'name', desc: false } })
    await wrapper.find('th button').trigger('click')
    expect(wrapper.emitted('update:sort')).toEqual([
      [{ key: 'name', desc: true }],
    ])
  })

  /** 验证表格组件不自行改变传入行的顺序。 */
  it('组件自己不排序——顺序完全由入参决定', async () => {
    const wrapper = render({ sort: { key: 'name', desc: true } })
    await wrapper.find('th button').trigger('click')
    expect(wrapper.findAll('.probe').map((n) => n.text())).toEqual(['甲', '乙'])
  })

  /** 验证不可排序列不渲染排序按钮且不触发排序事件。 */
  it('不可排序的列不给按钮，点表头也不抛事件', async () => {
    const wrapper = render()
    const plain = wrapper.findAll('th')[1]
    expect(plain?.find('button').exists()).toBe(false)
    await plain?.trigger('click')
    expect(wrapper.emitted('update:sort')).toBeUndefined()
  })

  /** 验证表头无障碍排序状态与当前排序配置一致。 */
  it('aria-sort 跟着当前排序走——光有箭头图标读屏读不到', () => {
    const wrapper = render({ sort: { key: 'name', desc: true } })
    const headers = wrapper.findAll('th')
    expect(headers[0]?.attributes('aria-sort')).toBe('descending')
    expect(headers[1]?.attributes('aria-sort')).toBe('none')
  })

  /** 验证默认不启用容器铺满样式。 */
  it('缺省不铺满：高度由外层容器决定', () => {
    expect(render().find('.dt-table__scroll').classes()).not.toContain(
      'is-fill',
    )
  })

  /** 验证铺满模式在滚动容器上启用铺满样式并保留表头。 */
  it('铺满态把标记打在滚动容器上，表格在它内部滚而不是撑高外层', () => {
    const scroll = render({ fill: true }).find('.dt-table__scroll')
    expect(scroll.classes()).toContain('is-fill')
    expect(scroll.find('thead th').exists()).toBe(true)
  })

  /** 验证首尾列支持固定列样式并同步至表头与行单元格。 */
  it('首列标 sticky start、末列标 sticky end：表头与每行同一列都贴边', () => {
    const wrapper = render({
      columns: [
        { key: 'name', label: '名称', sticky: 'start' },
        { key: 'extra', label: '附加' },
        { key: 'ops', label: '操作', sticky: 'end' },
      ],
    })
    const heads = wrapper.findAll('th')
    expect(heads[0]?.classes()).toContain('is-sticky-start')
    expect(heads[2]?.classes()).toContain('is-sticky-end')
    expect(heads[1]?.classes()).not.toContain('is-sticky-start')
    const firstRow = wrapper.findAll('tbody tr')[0]?.findAll('td') ?? []
    expect(firstRow[0]?.classes()).toContain('is-sticky-start')
    expect(firstRow[2]?.classes()).toContain('is-sticky-end')
  })

  /** 验证非首尾位置的固定列配置不生效。 */
  it('sticky 只认首列 start 与末列 end：中间列贴边会盖住相邻列', () => {
    const wrapper = render({
      columns: [
        { key: 'name', label: '名称', sticky: 'end' },
        { key: 'extra', label: '附加', sticky: 'start' },
      ],
    })
    for (const th of wrapper.findAll('th')) {
      expect(th.classes()).not.toContain('is-sticky-start')
      expect(th.classes()).not.toContain('is-sticky-end')
    }
  })

  /** 验证删除中间行后剩余行顺序稳定。 */
  it('删掉中间行后，剩下的行不换位——key 取 id 而不是下标', async () => {
    const wrapper = render({ rows: [ROW_A, ROW_B, ROW_C] })
    expect(wrapper.findAll('.probe').map((n) => n.text())).toEqual([
      '甲',
      '乙',
      '丙',
    ])
    await wrapper.setProps({ rows: [ROW_A, ROW_C] })
    expect(wrapper.findAll('.probe').map((n) => n.text())).toEqual(['甲', '丙'])
  })

  /** 验证表格横向溢出与滚动位置切换固定列阴影状态类。 */
  it('横向溢出时在滚动容器上标记可滚动方向状态，滚至边界时自动取消', async () => {
    const wrapper = render({
      columns: [
        { key: 'name', label: '名称', sticky: 'start' },
        { key: 'extra', label: '附加' },
        { key: 'ops', label: '操作', sticky: 'end' },
      ],
    })
    const scroll = wrapper.get<HTMLElement>('.dt-table__scroll')
    let scrollLeft = 0
    Object.defineProperty(scroll.element, 'clientWidth', {
      configurable: true,
      value: 760,
    })
    Object.defineProperty(scroll.element, 'scrollWidth', {
      configurable: true,
      value: 1024,
    })
    Object.defineProperty(scroll.element, 'scrollLeft', {
      configurable: true,
      get: () => scrollLeft,
      set: (v: number) => {
        scrollLeft = v
      },
    })

    await scroll.trigger('scroll')
    expect(scroll.classes()).not.toContain('is-scrolled-start')
    expect(scroll.classes()).toContain('is-scrolled-end')

    scrollLeft = 100
    await scroll.trigger('scroll')
    expect(scroll.classes()).toContain('is-scrolled-start')
    expect(scroll.classes()).toContain('is-scrolled-end')

    scrollLeft = 264
    await scroll.trigger('scroll')
    expect(scroll.classes()).toContain('is-scrolled-start')
    expect(scroll.classes()).not.toContain('is-scrolled-end')
    wrapper.unmount()
  })

  /** 验证无固定列时不创建尺寸观察器，存在固定列时按生命周期启停观察器。 */
  it('无固定列时不注册 ResizeObserver，仅在启用固定列时监听并在卸载时断开', async () => {
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe
        disconnect = disconnect
        unobserve = vi.fn()
      },
    )
    const plain = render()
    expect(observe).not.toHaveBeenCalled()
    plain.unmount()
    expect(disconnect).not.toHaveBeenCalled()

    const sticky = render({
      columns: [
        { key: 'name', label: '名称' },
        { key: 'ops', label: '操作', sticky: 'end' },
      ],
    })
    expect(observe).toHaveBeenCalledTimes(2)
    await sticky.setProps({ columns: COLUMNS })
    expect(disconnect).toHaveBeenCalledTimes(1)
    sticky.unmount()
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})
