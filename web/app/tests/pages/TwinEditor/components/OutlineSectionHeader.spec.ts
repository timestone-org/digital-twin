/**
 * @fileoverview 类别新增与菜单常驻，折叠开关带 aria-expanded，标题命中走 <mark> 切片。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import OutlineSectionHeader from '@/pages/TwinEditor/components/OutlineSectionHeader.vue'
import type { TwinEntityKind } from '@/pages/TwinEditor/scripts/types'

/** 分组标题组件属性覆盖项。 */
interface Over {
  kind?: TwinEntityKind
  title?: string
  slices?: { before: string; match: string; after: string } | null
  countText?: string
  collapsed?: boolean
}

/**
 * 挂载分组标题组件。
 * @param over 覆盖默认属性的配置
 */
function render(over: Over = {}) {
  return mount(OutlineSectionHeader, {
    props: {
      kind: over.kind ?? 'anchors',
      title: over.title ?? '锚点',
      slices: over.slices ?? null,
      countText: over.countText ?? '2',
      collapsed: over.collapsed ?? false,
    },
    attachTo: document.body,
  })
}

/** 已挂载分组标题包装器类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 点击分组菜单按钮打开下拉菜单。
 * @param wrapper 组件包装器
 */
async function openMenu(wrapper: Wrapper): Promise<void> {
  await wrapper.get('[data-test="section-menu"]').trigger('click')
  await flushPromises()
}

/** 获取当前渲染的全部菜单项元素。 */
function menuItems(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

/**
 * 查找包含指定文案的菜单项。
 * @param label 菜单项文案片段
 */
function menuItem(label: string): HTMLElement | undefined {
  return menuItems().find((item) => item.textContent?.includes(label) === true)
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 分组标题展示与折叠开关测试。 */
describe('展示', () => {
  /** 验证展示分组标题与数量计数。 */
  it('标题与计数都画出来', () => {
    const wrapper = render()

    expect(wrapper.text()).toContain('锚点')
    expect(wrapper.get('[data-test="section-count"]').text()).toBe('2')
  })

  /** 验证标题命中片段使用 mark 标签高亮。 */
  it('标题命中段包进 <mark>', () => {
    const wrapper = render({
      slices: { before: '', match: '锚', after: '点' },
    })

    expect(wrapper.get('mark').text()).toBe('锚')
  })

  /** 验证折叠开关体现 aria-expanded 并派发 toggle 事件。 */
  it('折叠开关带 aria-expanded，点了抛 toggle', async () => {
    const wrapper = render({ collapsed: true })
    const toggle = wrapper.get('[aria-label="展开或折叠锚点"]')

    expect(toggle.attributes('aria-expanded')).toBe('false')
    await toggle.trigger('click')
    expect(wrapper.emitted('toggle')).toHaveLength(1)
  })
})

/** 分组标题新增按钮测试。 */
describe('新增入口', () => {
  /** 验证非 parts 分组显示新增按钮并派发 add 事件。 */
  it('非 parts 段直出「+」，点了抛 add', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="section-add"]').trigger('click')

    expect(wrapper.emitted('add')).toHaveLength(1)
  })

  /** 验证 parts 分组同样常驻显示新增与菜单按钮。 */
  it('部件也显示新增入口，两个操作按钮不依赖悬停', async () => {
    const wrapper = render({ kind: 'parts', title: '部件' })
    const add = wrapper.get('[data-test="section-add"]')
    const menu = wrapper.get('[data-test="section-menu"]')
    expect(add.classes()).not.toContain('opacity-0')
    expect(menu.classes()).not.toContain('opacity-0')
    await add.trigger('click')
    expect(wrapper.emitted('add')).toHaveLength(1)
  })
})

/** 分组操作菜单测试。 */
describe('段菜单', () => {
  /** 验证 parts 分组菜单提供新增、批量建与新建文件夹三项。 */
  it('parts 段菜单给新增、批量建与新建文件夹三项', async () => {
    const wrapper = render({ kind: 'parts', title: '部件' })

    await openMenu(wrapper)

    expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
      '新增部件',
      '从模型节点批量建',
      '新建文件夹',
    ])
  })

  /** 验证非 parts 分组菜单仅提供新建文件夹项。 */
  it('非 parts 段菜单只有新建文件夹', async () => {
    const wrapper = render()

    await openMenu(wrapper)

    expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
      '新建文件夹',
    ])
  })

  /** 验证点击新增部件菜单项派发 add 事件。 */
  it('「新增部件」抛 add', async () => {
    const wrapper = render({ kind: 'parts', title: '部件' })

    await openMenu(wrapper)
    menuItem('新增部件')?.click()
    await flushPromises()

    expect(wrapper.emitted('add')).toHaveLength(1)
  })

  /** 验证点击批量新建菜单项派发 bulkAdd 事件。 */
  it('「从模型节点批量建」抛 bulkAdd', async () => {
    const wrapper = render({ kind: 'parts', title: '部件' })

    await openMenu(wrapper)
    menuItem('从模型节点批量建')?.click()
    await flushPromises()

    expect(wrapper.emitted('bulkAdd')).toHaveLength(1)
  })

  /** 验证点击新建文件夹菜单项派发 folderNew 事件。 */
  it('「新建文件夹」抛 folderNew', async () => {
    const wrapper = render()

    await openMenu(wrapper)
    menuItem('新建文件夹')?.click()
    await flushPromises()

    expect(wrapper.emitted('folderNew')).toHaveLength(1)
  })
})
