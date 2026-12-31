/** @fileoverview DtPagination 的条目区间文案、页码窗口、翻页控制、每页条数与无障碍契约测试。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import DtPagination from '../../../src/components/DtPagination/DtPagination.vue'

/** DtPagination 挂载封装实例类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 挂载 DtPagination 组件实例。
 * @param props 覆盖默认分页属性的配置对象
 */
function render(props: Record<string, unknown> = {}) {
  return mount(DtPagination, {
    props: { page: 1, size: 10, total: 95, ...props },
    attachTo: document.body,
  })
}

/**
 * 查找指定文案的操作按钮。
 * @param wrapper 组件挂载包装器
 * @param label 目标按钮文本
 */
function step(wrapper: Wrapper, label: string) {
  return wrapper.findAll('button').find((node) => node.text() === label)
}

/**
 * 获取全部页码按钮节点。
 * @param wrapper 组件挂载包装器
 */
function pageButtons(wrapper: Wrapper) {
  return wrapper.findAll('.dt-pagination__page')
}

/**
 * 获取全部页码按钮的显示文本列表。
 * @param wrapper 组件挂载包装器
 */
function pageLabels(wrapper: Wrapper): string[] {
  return pageButtons(wrapper).map((node) => node.text())
}

/**
 * 获取当前激活页码的显示文本。
 * @param wrapper 组件挂载包装器
 */
function currentPage(wrapper: Wrapper): string | undefined {
  return pageButtons(wrapper)
    .find((node) => node.attributes('aria-current') === 'page')
    ?.text()
}

/** 打开每页条数选择菜单并等待渲染完成。 */
async function openSizeMenu(): Promise<void> {
  document.querySelector<HTMLButtonElement>('.dt-select__trigger')?.click()
  await flushPromises()
}

/** 获取当前打开的每页条数选项节点列表。 */
function sizeOptions(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.dt-select-menu__item')]
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证当前页条目区间文案展示。 */
describe('DtPagination 条目区间', () => {
  /** 验证首页展示正确的条目区间与总数。 */
  it('报出当前页覆盖的条目与总数', () => {
    expect(render().text()).toContain('第 1–10 条，共 95 条')
  })

  /** 验证每页条数变化时区间同步更新。 */
  it('每页条数改变时区间跟着走', () => {
    expect(render({ page: 2, size: 20 }).text()).toContain('第 21–40 条')
  })

  /** 验证末页区间上界不超过实际总条数。 */
  it('末页只报到实际条数，不报出不存在的第 100 条', () => {
    expect(render({ page: 10 }).text()).toContain('第 91–95 条，共 95 条')
  })

  /** 验证总条数为 0 时仅显示共 0 条。 */
  it('一条都没有时只说共 0 条，不写出「第 0–0 条」这种读不通的区间', () => {
    const text = render({ total: 0 }).text()
    expect(text).toContain('共 0 条')
    expect(text).not.toContain('第 0')
  })
})

/** 验证页码按钮渲染、折叠与点击事件。 */
describe('DtPagination 页码', () => {
  /** 验证页码列表按总数与每页条数生成。 */
  it('页码按总数与每页条数算出来', () => {
    expect(pageLabels(render({ total: 30 }))).toEqual(['1', '2', '3'])
  })

  /** 验证仅当前页标记 aria-current 属性。 */
  it('当前页标 aria-current，其余不标——只靠颜色区分读屏读不到', () => {
    const wrapper = render({ page: 3, total: 50 })
    expect(currentPage(wrapper)).toBe('3')
    expect(
      pageButtons(wrapper).filter(
        (node) => node.attributes('aria-current') === 'page',
      ),
    ).toHaveLength(1)
  })

  /** 验证页数较多时中间页码折叠为省略号。 */
  it('页数多时中间折成省略号，页码不会铺满一整行', () => {
    const wrapper = render({ page: 10, total: 500 })
    expect(pageLabels(wrapper)).toEqual(['1', '9', '10', '11', '50'])
    expect(wrapper.findAll('.dt-pagination__gap')).toHaveLength(2)
  })

  /** 验证页数较少时不显示省略号。 */
  it('页数少时不出现省略号', () => {
    expect(render({ total: 50 }).findAll('.dt-pagination__gap')).toHaveLength(0)
  })

  /** 验证省略号节点对辅助技术隐藏。 */
  it('省略号对读屏隐藏——它不是可点的页码', () => {
    const gap = render({ page: 10, total: 500 }).find('.dt-pagination__gap')
    expect(gap.attributes('aria-hidden')).toBe('true')
  })

  /** 验证点击页码按钮触发对应页码事件。 */
  it('点页码抛出该页', async () => {
    const wrapper = render({ total: 50 })
    await pageButtons(wrapper)[2]?.trigger('click')
    expect(wrapper.emitted('update:page')).toEqual([[3]])
  })

  /** 验证点击当前页不重复触发翻页事件。 */
  it('点当前页不抛事件——白发一次请求把列表闪一下', async () => {
    const wrapper = render({ page: 2, total: 50 })
    await pageButtons(wrapper)[1]?.trigger('click')
    expect(wrapper.emitted('update:page')).toBeUndefined()
  })

  /** 验证越界页码自动收回至末页并禁用下一页。 */
  it('越界的页码收回末页再渲染，不留一个点不亮的当前页', () => {
    const wrapper = render({ page: 999 })
    expect(currentPage(wrapper)).toBe('10')
    expect(step(wrapper, '下一页')?.attributes('disabled')).toBeDefined()
  })
})

/** 验证上一页与下一页按钮的跳转及禁用逻辑。 */
describe('DtPagination 上一页 / 下一页', () => {
  /** 验证点击下一页触发下一页页码事件。 */
  it('点下一页抛出下一页页码', async () => {
    const wrapper = render({ page: 3 })
    await step(wrapper, '下一页')?.trigger('click')
    expect(wrapper.emitted('update:page')).toEqual([[4]])
  })

  /** 验证点击上一页触发上一页页码事件。 */
  it('点上一页抛出上一页页码', async () => {
    const wrapper = render({ page: 3 })
    await step(wrapper, '上一页')?.trigger('click')
    expect(wrapper.emitted('update:page')).toEqual([[2]])
  })

  /** 验证处于首页时禁用上一页按钮。 */
  it('第一页禁用上一页', async () => {
    const wrapper = render()
    const prev = step(wrapper, '上一页')
    expect(prev?.attributes('disabled')).toBeDefined()
    await prev?.trigger('click')
    expect(wrapper.emitted('update:page')).toBeUndefined()
  })

  /** 验证处于末页时禁用下一页按钮。 */
  it('最后一页禁用下一页', async () => {
    const wrapper = render({ page: 10 })
    const next = step(wrapper, '下一页')
    expect(next?.attributes('disabled')).toBeDefined()
    await next?.trigger('click')
    expect(wrapper.emitted('update:page')).toBeUndefined()
  })

  /** 验证总条数为 0 时上一页与下一页均禁用。 */
  it('一条都没有时两个方向都禁用', () => {
    const wrapper = render({ total: 0 })
    expect(step(wrapper, '上一页')?.attributes('disabled')).toBeDefined()
    expect(step(wrapper, '下一页')?.attributes('disabled')).toBeDefined()
    expect(pageLabels(wrapper)).toEqual(['1'])
  })
})

/** 验证游标分页模式、整体禁用与固定每页条数场景。 */
describe('DtPagination 游标与固定页大小', () => {
  /** 验证游标模式仅展示可达页码且不推断总条数。 */
  it('只给出已有游标可到达的页码，无下一页时不推断总数', async () => {
    const wrapper = mount(DtPagination, {
      props: { page: 3, size: 10, cursor: { count: 8, hasNext: true } },
    })
    expect(pageLabels(wrapper)).toEqual(['1', '2', '3', '4'])
    expect(wrapper.text()).toContain('第 3 页 · 本页 8 条')
    expect(wrapper.text()).not.toContain('共')
    await step(wrapper, '1')?.trigger('click')
    await step(wrapper, '下一页')?.trigger('click')
    expect(wrapper.emitted('update:page')).toEqual([[1], [4]])
    await wrapper.setProps({ cursor: { count: 1, hasNext: false } })
    expect(pageLabels(wrapper)).toEqual(['1', '2', '3'])
    expect(step(wrapper, '下一页')?.attributes('disabled')).toBeDefined()
  })

  /** 验证禁用态下所有操作按钮均不可点击。 */
  it('禁用时锁住页码、前后页和每页条数', () => {
    const wrapper = render({ page: 2, disabled: true })
    expect(
      wrapper.findAll('button').every((item) => item.element.disabled),
    ).toBe(true)
  })

  /** 验证每页条数仅有一档时隐藏选择器。 */
  it('固定条数时隐藏只有一档的选择器', () => {
    expect(
      render({ sizeOptions: [10] })
        .find('[aria-label="每页条数"]')
        .exists(),
    ).toBe(false)
  })
})

/** 验证每页条数下拉选项渲染与切换行为。 */
describe('DtPagination 每页条数', () => {
  /** 验证下拉选项来自传入的 sizeOptions。 */
  it('备选值来自 sizeOptions', async () => {
    render({ size: 5, sizeOptions: [5, 25] })
    await openSizeMenu()
    expect(sizeOptions().map((node) => node.textContent?.trim())).toEqual([
      '5 条/页',
      '25 条/页',
    ])
  })

  /** 验证默认提供四档每页条数选项。 */
  it('缺省备选值给出四档', async () => {
    render()
    await openSizeMenu()
    expect(sizeOptions()).toHaveLength(4)
  })

  /** 验证当前条数不在候选列表时自动补入选项。 */
  it('当前档不在备选里时补进列表，否则下拉显示的是 placeholder', async () => {
    const wrapper = render({ size: 15, sizeOptions: [10, 20] })
    await openSizeMenu()
    expect(sizeOptions().map((node) => node.textContent?.trim())).toEqual([
      '10 条/页',
      '15 条/页',
      '20 条/页',
    ])
    expect(wrapper.find('.dt-select__value').text()).toBe('15 条/页')
  })

  /** 验证切换每页条数时同时将页码重置为第 1 页。 */
  it('换每页条数时页码回到第 1 页——不回就直接落到一个空页', async () => {
    const wrapper = render({ page: 9, size: 10, total: 95 })
    await openSizeMenu()
    sizeOptions()[3]?.click()
    await flushPromises()
    expect(wrapper.emitted('update:size')).toEqual([[100]])
    expect(wrapper.emitted('update:page')).toEqual([[1]])
  })

  /** 验证当前已在第 1 页时切换条数仍发出页码更新事件。 */
  it('已经在第 1 页时也照样抛页码，调用方不必自己兜', async () => {
    const wrapper = render({ page: 1, size: 10, total: 95 })
    await openSizeMenu()
    sizeOptions()[1]?.click()
    await flushPromises()
    expect(wrapper.emitted('update:page')).toEqual([[1]])
    expect(wrapper.emitted('update:size')).toEqual([[20]])
  })
})

/** 验证分页容器与每页条数控件的无障碍名称。 */
describe('DtPagination 无障碍', () => {
  /** 验证分页容器默认具备导航语义与标签。 */
  it('整块是 nav，缺省有可读名称', () => {
    expect(render().find('nav').attributes('aria-label')).toBe('分页')
  })

  /** 验证支持自定义分页导航的可访问名称。 */
  it('同页多个分页器时可以各起各的名字', () => {
    const wrapper = render({ ariaLabel: '用户列表分页' })
    expect(wrapper.find('nav').attributes('aria-label')).toBe('用户列表分页')
  })

  /** 验证每页条数触发器具备可读标签。 */
  it('每页条数下拉有可读名称——它没有可见 label', () => {
    expect(render().find('.dt-select__trigger').attributes('aria-label')).toBe(
      '每页条数',
    )
  })
})
