/**
 * @fileoverview DtDataView 的行为契约。
 *
 * 最要紧的一条：**没给 `card` 插槽时两种视图必须用同一套单元格插槽**。这个组件
 * 存在的全部理由就是不让表格和卡片各写一份渲染；那条契约破了，它就只是多了一层
 * 包装。给了 `card` 才由调用方接管卡片，那条路也要钉住插槽名与载荷。
 * 另两条：高度收敛（铺满外层、内部滚动）与分页器只在拿到分页信息时出现。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import type { DtDataColumn } from '@dt/contracts'

import DtDataView from '../../src/components/DtDataView/DtDataView.vue'
import DtPageState from '../../src/components/DtPageState/DtPageState.vue'

interface Row {
  id: string
  name: string
  note: string
}

const COLUMNS: DtDataColumn[] = [
  { key: 'name', label: '名称', card: 'title' },
  { key: 'note', label: '备注' },
  { key: 'actions', label: '操作', card: 'actions' },
]

const ROWS: Row[] = [
  { id: 'a', name: '甲', note: '第一条' },
  { id: 'b', name: '乙', note: '第二条' },
]

const SLOTS = {
  'cell-name': '<span class="c-name">{{ params.row.name }}</span>',
  'cell-note': '<span class="c-note">{{ params.row.note }}</span>',
  'cell-actions': '<button class="c-act">改</button>',
}

function render(props: Record<string, unknown> = {}) {
  return mount(DtDataView, {
    props: { columns: COLUMNS, rows: ROWS, view: 'table', ...props },
    slots: SLOTS,
    attachTo: document.body,
  })
}

// 分页器里的 DtSelect 把浮层 teleport 到 body，留着会串到下一条用例
afterEach(() => {
  document.body.innerHTML = ''
})

describe('DtDataView', () => {
  it.each(['table', 'card'])(
    '自定义pagination插槽在%s中替换内置页码器',
    (view) => {
      const wrapper = mount(DtDataView, {
        props: {
          columns: COLUMNS,
          rows: ROWS,
          view: view === 'table' ? 'table' : 'card',
          pagination: { page: 1, size: 20, total: 100 },
        },
        slots: {
          ...SLOTS,
          pagination:
            '<nav aria-label="训练记录游标分页">第 2 页 · 本页 20 条</nav>',
        },
      })
      expect(wrapper.find('.dt-pagination').exists()).toBe(false)
      expect(wrapper.get('[aria-label="训练记录游标分页"]').text()).toBe(
        '第 2 页 · 本页 20 条',
      )
      expect(wrapper.find('.dt-data-view').classes()).toContain('is-fill')
      wrapper.unmount()
    },
  )
  it('表格视图渲染 table', () => {
    const wrapper = render()
    expect(wrapper.find('table').exists()).toBe(true)
    expect(wrapper.findAll('.c-name').map((n) => n.text())).toEqual([
      '甲',
      '乙',
    ])
  })

  it('选择列向辅助技术提供表头名称和每行复选框', async () => {
    const wrapper = render({
      selection: { selectedIds: [], rowLabel: (row: Row) => row.name },
    })
    const header = wrapper.findAll('thead th')[0]
    expect(header?.text()).toBe('选择')
    expect(header?.attributes('aria-label')).toBe('选择')
    expect(header?.attributes('scope')).toBe('col')
    await wrapper.get('input[aria-label="选择 甲"]').setValue(true)
    expect(wrapper.emitted('update:selectedIds')).toEqual([[['a']]])
  })

  it('选择列靠左，行内复选框才能与工具条全选控件对齐', () => {
    const wrapper = render({
      selection: { selectedIds: [], rowLabel: (row: Row) => row.name },
    })
    expect(wrapper.findAll('thead th')[0]?.classes()).toContain('is-left')
    expect(wrapper.findAll('tbody td')[0]?.classes()).toContain('is-left')
  })

  it('卡片视图不渲染 table，但同一批数据都在', () => {
    const wrapper = render({ view: 'card' })
    expect(wrapper.find('table').exists()).toBe(false)
    expect(wrapper.findAll('.c-name').map((n) => n.text())).toEqual([
      '甲',
      '乙',
    ])
  })

  it('两种视图用的是同一套单元格插槽，内容逐字一致', () => {
    const table = render({ view: 'table' })
    const card = render({ view: 'card' })
    const pick = (w: ReturnType<typeof render>, sel: string) =>
      w.findAll(sel).map((n) => n.text())
    for (const sel of ['.c-name', '.c-note', '.c-act']) {
      expect(pick(card, sel)).toEqual(pick(table, sel))
    }
  })

  it('卡片视图给每个字段配上列名，否则一堆值读不出是什么', () => {
    const wrapper = render({ view: 'card' })
    expect(wrapper.findAll('dt').map((n) => n.text())).toContain('备注')
  })

  it('标为 title / actions 的列不重复出现在字段区', () => {
    const labels = render({ view: 'card' })
      .findAll('dt')
      .map((n) => n.text())
    expect(labels).not.toContain('名称')
    expect(labels).not.toContain('操作')
  })

  it('切换器抛出目标视图', async () => {
    const wrapper = render()
    const buttons = wrapper.findAll('.dt-segmented__item')
    await buttons[1]?.trigger('click')
    expect(wrapper.emitted('update:view')).toEqual([['card']])
  })

  it('toggle=false 时不渲染切换器——多块数据共用页面上那一个', () => {
    const wrapper = render({ layout: { toggle: false } })
    expect(wrapper.find('.dt-segmented').exists()).toBe(false)
  })

  it('首屏加载只显示加载态，不把空列表当成没数据', () => {
    const wrapper = render({ loading: true, rows: [] })
    expect(wrapper.find('.dt-spinner').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('暂无数据')
  })

  it('⚠ 手里已经有行时刷新不许盖住表：每几秒刷一次的页面会一直在闪', () => {
    const wrapper = render({ loading: true })

    expect(wrapper.find('.dt-spinner').exists()).toBe(false)
    expect(wrapper.text()).toContain('第一条')
  })

  it('出错时给原因与重试入口', async () => {
    const wrapper = render({ error: '网络不可达', rows: [] })
    expect(wrapper.text()).toContain('网络不可达')
    const retry = wrapper
      .findAll('button')
      .find((b) => b.text().includes('重试'))
    await retry?.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('空列表两种视图都给空态', () => {
    for (const view of ['table', 'card'] as const) {
      expect(render({ view, rows: [] }).text()).toContain('暂无数据')
    }
  })

  it('卡片视图也从出错态给重试入口，不是只有表格有', async () => {
    const wrapper = render({ view: 'card', error: '网络不可达', rows: [] })
    const retry = wrapper
      .findAll('button')
      .find((b) => b.text().includes('重试'))
    await retry?.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('卡片视图里没给插槽的列同样落到占位符，与表格一致', () => {
    const wrapper = render({
      view: 'card',
      columns: [...COLUMNS, { key: 'extra', label: '附加' }],
    })
    const values = wrapper.findAll('dd').map((n) => n.text())
    expect(values).toContain('—')
  })

  it('toolbar 与 summary 插槽渲染在同一条工具条上', () => {
    const wrapper = mount(DtDataView, {
      props: { columns: COLUMNS, rows: ROWS, view: 'table' },
      slots: {
        ...SLOTS,
        toolbar: '<input class="c-filter" />',
        summary: '共 2 条',
      },
    })
    expect(wrapper.find('.c-filter').exists()).toBe(true)
    expect(wrapper.text()).toContain('共 2 条')
  })

  it('空态标题可以按场景改', () => {
    const wrapper = render({ rows: [], empty: { title: '还没有账号' } })
    expect(wrapper.text()).toContain('还没有账号')
  })

  it.each(['table', 'card'])(
    '空态图标可以按场景改，%s 视图同样生效',
    (view) => {
      const wrapper = render({ rows: [], view, empty: { icon: 'folder-open' } })
      expect(wrapper.findComponent(DtPageState).props('emptyIcon')).toBe(
        'folder-open',
      )
    },
  )

  it('最小宽度透传给表格', () => {
    const wrapper = render({ layout: { minWidth: '70rem' } })
    expect(wrapper.find('table').attributes('style')).toContain('70rem')
  })

  // ⚠ prop 名写错不会报错，只会静默走回 auto 布局——而那正是列宽失效的样子
  it('固定列宽透传给表格，默认不开', () => {
    expect(render().find('table').classes()).not.toContain('is-fixed')
    expect(
      render({ layout: { fixedLayout: true } })
        .find('table')
        .classes(),
    ).toContain('is-fixed')
  })

  it('卡片列数落到栅格类名上', () => {
    const wrapper = render({ view: 'card', layout: { cardColumns: 3 } })
    expect(wrapper.find('.dt-data-view__grid').classes()).toContain('is-cols-3')
  })

  it('卡片列数设为 auto 时输出自适应铺满类名与最小宽度', () => {
    const wrapper = render({
      view: 'card',
      layout: { cardColumns: 'auto', cardMinWidth: '9.5rem' },
    })
    const grid = wrapper.find('.dt-data-view__grid')
    expect(grid.classes()).toContain('is-cols-auto')
    expect(grid.attributes('style')).toContain('--dt-card-min: 9.5rem')
  })

  // 降列的阈值是 CSS 变量喂进去的；prop 名写错不会报错，只会静默用回默认值
  it('卡片最小宽度落到栅格的 --dt-card-min 上', () => {
    const wrapper = render({ view: 'card', layout: { cardMinWidth: '22rem' } })
    expect(wrapper.find('.dt-data-view__grid').attributes('style')).toContain(
      '--dt-card-min: 22rem',
    )
  })

  it('没给最小宽度时也有默认值，栅格不会拿到 undefined', () => {
    const wrapper = render({ view: 'card' })
    expect(wrapper.find('.dt-data-view__grid').attributes('style')).toContain(
      '--dt-card-min: 18rem',
    )
  })

  it('操作列缺省贴右：窄屏横向滚动时行内操作不被挤出视口', () => {
    const heads = render().findAll('th')
    expect(heads.at(-1)?.classes()).toContain('is-sticky-end')
  })

  it('操作列显式 sticky: false 时不贴边', () => {
    const heads = render({
      columns: [
        { key: 'name', label: '名称', card: 'title' },
        { key: 'actions', label: '操作', card: 'actions', sticky: false },
      ],
    }).findAll('th')
    expect(heads.at(-1)?.classes()).not.toContain('is-sticky-end')
  })

  it('排序事件原样透传给调用方', async () => {
    const wrapper = render({
      columns: [{ key: 'name', label: '名称', sortable: true }],
    })
    await wrapper.find('th button').trigger('click')
    expect(wrapper.emitted('update:sort')).toEqual([
      [{ key: 'name', desc: false }],
    ])
  })
})

describe('DtDataView 自定义卡片插槽', () => {
  const CARD = '<article class="c-card">{{ params.row.name }}</article>'

  function renderCard(props: Record<string, unknown> = {}) {
    return mount(DtDataView, {
      props: { columns: COLUMNS, rows: ROWS, view: 'card', ...props },
      slots: { ...SLOTS, card: CARD },
      attachTo: document.body,
    })
  }

  it('给了 card 插槽就整张卡交给调用方渲染', () => {
    const wrapper = renderCard()
    expect(wrapper.findAll('.c-card').map((n) => n.text())).toEqual([
      '甲',
      '乙',
    ])
  })

  it('给了 card 插槽就不再渲染内置卡的字段表——两张卡不会同时出现', () => {
    const wrapper = renderCard()
    expect(wrapper.find('dl').exists()).toBe(false)
    expect(wrapper.find('dt').exists()).toBe(false)
  })

  it('card 插槽拿到行数据与页内序号', () => {
    const wrapper = mount(DtDataView, {
      props: { columns: COLUMNS, rows: ROWS, view: 'card' },
      slots: {
        ...SLOTS,
        card: '<article class="c-card">{{ params.row.id }}:{{ params.index }}</article>',
      },
    })
    expect(wrapper.findAll('.c-card').map((n) => n.text())).toEqual([
      'a:0',
      'b:1',
    ])
  })

  it('表格视图下 card 插槽不渲染——它只是卡片视图的一张卡', () => {
    const wrapper = renderCard({ view: 'table' })
    expect(wrapper.find('.c-card').exists()).toBe(false)
    expect(wrapper.find('table').exists()).toBe(true)
  })

  it('card 与 cell-* 同时给时，表格视图照旧走 cell-*', () => {
    const wrapper = renderCard({ view: 'table' })
    expect(wrapper.findAll('.c-name').map((n) => n.text())).toEqual([
      '甲',
      '乙',
    ])
    expect(wrapper.findAll('.c-note').map((n) => n.text())).toEqual([
      '第一条',
      '第二条',
    ])
  })

  it('card 插槽仍在网格与三态之内：空列表给空态而不是空网格', () => {
    const wrapper = renderCard({ rows: [] })
    expect(wrapper.find('.c-card').exists()).toBe(false)
    expect(wrapper.text()).toContain('暂无数据')
  })

  it('没给 card 插槽就走内置卡片，既有行为逐字不变', () => {
    const wrapper = render({ view: 'card' })
    expect(wrapper.find('.c-card').exists()).toBe(false)
    expect(wrapper.findAll('.dt-data-view__fields').length).toBe(2)
    expect(wrapper.findAll('dt').map((n) => n.text())).toEqual(['备注', '备注'])
    expect(wrapper.findAll('.c-name').map((n) => n.text())).toEqual([
      '甲',
      '乙',
    ])
  })
})

describe('DtDataView 高度收敛', () => {
  it('缺省铺满：吃满外层给的高度，超出的部分在内部滚', () => {
    const wrapper = render()
    expect(wrapper.find('.dt-data-view').classes()).toContain('is-fill')
    expect(wrapper.find('.dt-table__scroll').classes()).toContain('is-fill')
  })

  it('铺满开关关掉后按内容高度渲染——一页里若干张小表要的是这个', () => {
    const wrapper = render({ layout: { fill: false } })
    expect(wrapper.find('.dt-data-view').classes()).not.toContain('is-fill')
    expect(wrapper.find('.dt-table__scroll').classes()).not.toContain('is-fill')
  })

  it('卡片视图同样跟着开关走，两种呈现不会一个铺满一个不铺', () => {
    expect(render({ view: 'card' }).find('.dt-data-view').classes()).toContain(
      'is-fill',
    )
    expect(
      render({ view: 'card', layout: { fill: false } })
        .find('.dt-data-view')
        .classes(),
    ).not.toContain('is-fill')
  })

  it('表体在卡片外框内部滚——外框自己不跟着长高', () => {
    const wrapper = render()
    const panel = wrapper.find('.dt-data-view__panel')
    expect(panel.exists()).toBe(true)
    expect(panel.classes()).toContain('dt-card')
    expect(panel.find('.dt-table__scroll').exists()).toBe(true)
  })

  it('表格嵌入外部卡片时仍保留表体滚动与空态', async () => {
    const wrapper = render({ layout: { tableCard: false } })
    const panel = wrapper.get('.dt-data-view__panel')

    expect(panel.element.tagName).toBe('DIV')
    expect(panel.classes()).not.toContain('dt-card')
    expect(panel.attributes('padding')).toBeUndefined()
    expect(
      panel.get('.dt-table__scroll.is-fill').findAll('tbody tr'),
    ).toHaveLength(ROWS.length)

    await wrapper.setProps({ rows: [], empty: { title: '目录为空' } })
    expect(panel.text()).toContain('目录为空')
  })
})

describe('DtDataView 分页器', () => {
  const PAGER = { page: 2, size: 10, total: 95 }

  it('没给分页信息就不渲染分页器——不分页的用法不能凭空多出一条', () => {
    expect(render().find('.dt-pagination').exists()).toBe(false)
  })

  it('给了分页信息才渲染，并报出当前区间', () => {
    const wrapper = render({ pagination: PAGER })
    expect(wrapper.find('.dt-pagination').exists()).toBe(true)
    expect(wrapper.text()).toContain('第 11–20 条，共 95 条')
  })

  it('两种视图都有分页器，切到卡片不会把它弄丢', () => {
    const wrapper = render({ view: 'card', pagination: PAGER })
    expect(wrapper.find('.dt-pagination').exists()).toBe(true)
  })

  it('翻页事件透传给调用方', async () => {
    const wrapper = render({ pagination: PAGER })
    const next = wrapper.findAll('button').find((n) => n.text() === '下一页')
    await next?.trigger('click')
    expect(wrapper.emitted('update:page')).toEqual([[3]])
  })

  it('改每页条数时，页码与条数两个事件都透传给调用方', async () => {
    const wrapper = render({ pagination: PAGER })
    await wrapper.find('.dt-select__trigger').trigger('click')
    document.querySelector<HTMLElement>('.dt-select-menu__item')?.click()
    await flushPromises()
    expect(wrapper.emitted('update:size')).toEqual([[10]])
    expect(wrapper.emitted('update:page')).toEqual([[1]])
  })

  it('每页条数的备选值由调用方决定', async () => {
    const wrapper = render({
      pagination: { ...PAGER, size: 25, sizeOptions: [25, 50] },
    })
    await wrapper.find('.dt-select__trigger').trigger('click')
    expect(
      [...document.querySelectorAll('.dt-select-menu__item')].map((n) =>
        n.textContent?.trim(),
      ),
    ).toEqual(['25 条/页', '50 条/页'])
  })
})
