/** @fileoverview DtDropdownMenu 的菜单语义、选中与键盘导航契约测试。 */
import type { DtMenuItem } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import DtDropdownMenu from '../../../src/components/DtDropdownMenu/DtDropdownMenu.vue'

const EDIT: DtMenuItem = { value: 'edit', label: '编辑', icon: 'pencil' } // 编辑菜单项夹具
const CLONE: DtMenuItem = { value: 'clone', label: '复制' } // 复制菜单项夹具
const REMOVE: DtMenuItem = { value: 'remove', label: '删除', danger: true } // 删除危险菜单项夹具
const ITEMS: DtMenuItem[] = [EDIT, CLONE, REMOVE] // 默认菜单项列表

/** 下拉菜单组件属性类型。 */
type MenuProps = InstanceType<typeof DtDropdownMenu>['$props']

/**
 * 挂载下拉菜单组件。
 * @param props 覆盖默认属性的选项
 */
function mountMenu(props: Partial<MenuProps> = {}) {
  return mount(DtDropdownMenu, {
    props: { items: ITEMS, ...props },
    attachTo: document.body,
  })
}

/** 获取当前渲染的全部菜单项元素。 */
function items(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

/** 获取当前打开的菜单容器元素。 */
function menu(): HTMLElement | null {
  return document.querySelector('[role="menu"]')
}

/**
 * 点击默认触发按钮并展开菜单。
 * @param wrapper 已挂载的菜单测试包装器
 */
async function openMenu(wrapper: ReturnType<typeof mountMenu>) {
  await wrapper.find('button').trigger('click')
  await nextTick()
}

/**
 * 在菜单容器上派发键盘按下事件。
 * @param key 按键名称
 */
function pressOnMenu(key: string): void {
  menu()?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证下拉菜单默认渲染与自定义触发器行为。 */
describe('DtDropdownMenu 渲染', () => {
  /** 验证缺省触发器为带可访问名称的图标按钮。 */
  it('缺省触发器是一个图标按钮，带可读名称', () => {
    const wrapper = mountMenu({ label: '行操作' })
    expect(wrapper.find('button').attributes('aria-label')).toBe('行操作')
    wrapper.unmount()
  })

  /** 验证触发器声明会弹出菜单语义。 */
  it('触发器标明它会弹出菜单', () => {
    const wrapper = mountMenu()
    expect(wrapper.find('button').attributes('aria-haspopup')).toBe('menu')
    wrapper.unmount()
  })

  /** 验证展开后每个动作渲染为对应菜单项。 */
  it('展开后每个动作渲染一项', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    expect(items()).toHaveLength(3)
    wrapper.unmount()
  })

  /** 验证菜单容器具备 menu 角色语义。 */
  it('以 role=menu 承载语义', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    expect(menu()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证危险动作具备独立警示样式类。 */
  it('危险动作单独标记，供渲染成警示色', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    expect(items()[2]?.className).toContain('dt-menu__item--danger')
    wrapper.unmount()
  })

  /** 验证禁用项设置原生 disabled 属性。 */
  it('禁用项落到原生 disabled 上，键盘也点不动', async () => {
    const wrapper = mountMenu({
      items: [EDIT, { ...CLONE, disabled: true }, REMOVE],
    })
    await openMenu(wrapper)
    expect(items()[1]?.hasAttribute('disabled')).toBe(true)
    wrapper.unmount()
  })

  /** 验证空菜单渲染空态提示文案。 */
  it('空菜单给一句空态，不留一个没内容的浮层', async () => {
    const wrapper = mountMenu({ items: [] })
    await openMenu(wrapper)
    expect(menu()?.textContent).toContain('暂无可用操作')
    wrapper.unmount()
  })

  /** 验证自定义触发器保留面板关联与展开状态。 */
  it('自定义触发器保留受控面板关联和展开状态', async () => {
    const wrapper = mount(DtDropdownMenu, {
      props: { items: ITEMS },
      slots: {
        trigger: `<template #trigger="{ toggle, isOpen, panelId }">
          <button type="button" aria-label="操作" aria-haspopup="menu"
            :aria-expanded="isOpen" :aria-controls="panelId" @click="toggle">操作</button>
        </template>`,
      },
      attachTo: document.body,
    })
    const button = wrapper.get('button')
    const panelId = button.attributes('aria-controls')
    expect(panelId).toMatch(/^dt-popover-/)
    expect(button.attributes('aria-expanded')).toBe('false')
    await openMenu(wrapper)
    expect(button.attributes('aria-expanded')).toBe('true')
    expect(document.getElementById(panelId ?? '')?.contains(menu())).toBe(true)
    items()[0]?.click()
    await nextTick()
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(wrapper.emitted('select')).toEqual([[EDIT]])
    wrapper.unmount()
  })

  /** 验证自定义触发器插槽可接管默认按钮。 */
  it('自备触发器接管默认按钮', async () => {
    const wrapper = mount(DtDropdownMenu, {
      props: { items: ITEMS },
      slots: {
        trigger: `<template #trigger="{ toggle }">
          <a class="custom" href="#" @click.prevent="toggle">操作</a>
        </template>`,
      },
      attachTo: document.body,
    })
    expect(wrapper.find('button').exists()).toBe(false)
    await wrapper.find('.custom').trigger('click')
    await nextTick()
    expect(items()).toHaveLength(3)
    wrapper.unmount()
  })
})

/** 验证菜单项选中事件与收起行为。 */
describe('DtDropdownMenu 选中', () => {
  /** 验证点击菜单项会触发包含完整项数据的 select 事件。 */
  it('点一项 emit 整个 item', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    items()[0]?.click()
    await nextTick()
    expect(wrapper.emitted('select')).toEqual([[EDIT]])
    wrapper.unmount()
  })

  /** 验证选中菜单项后自动收起菜单。 */
  it('⚠ 选中后收起：动作发出去还开着，用户会以为没生效', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    items()[1]?.click()
    await nextTick()
    expect(menu()).toBeNull()
    wrapper.unmount()
  })

  /** 验证禁用菜单项不会触发 select 事件。 */
  it('禁用项点不出 select', async () => {
    const wrapper = mountMenu({
      items: [EDIT, { ...CLONE, disabled: true }, REMOVE],
    })
    await openMenu(wrapper)
    items()[1]?.dispatchEvent(new Event('click', { bubbles: true }))
    await nextTick()
    expect(wrapper.emitted('select')).toBeUndefined()
    wrapper.unmount()
  })
})

/** 验证菜单展开后的键盘焦点导航与收起契约。 */
describe('DtDropdownMenu 键盘', () => {
  /** 验证展开后聚焦首项且下行键移至第二项。 */
  it('展开后焦点在第一项，下行键移到第二项', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    expect(document.activeElement).toBe(items()[0])
    pressOnMenu('ArrowDown')
    await nextTick()
    expect(document.activeElement).toBe(items()[1])
    wrapper.unmount()
  })

  /** 验证连续按下行键依次向下移动焦点。 */
  it('继续按下行键逐项下移', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    pressOnMenu('ArrowDown')
    pressOnMenu('ArrowDown')
    await nextTick()
    expect(document.activeElement).toBe(items()[2])
    wrapper.unmount()
  })

  /** 验证上行键从首项环绕到末项。 */
  it('上行键从首项环绕到末项', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    pressOnMenu('ArrowUp')
    await nextTick()
    expect(document.activeElement).toBe(items()[2])
    wrapper.unmount()
  })

  /** 验证方向键导航会跳过禁用项。 */
  it('跳过禁用项', async () => {
    const wrapper = mountMenu({
      items: [EDIT, { ...CLONE, disabled: true }, REMOVE],
    })
    await openMenu(wrapper)
    pressOnMenu('ArrowDown')
    await nextTick()
    expect(document.activeElement).toBe(items()[2])
    wrapper.unmount()
  })

  /** 验证首项禁用时聚焦首个可用项且上行键环绕至末项。 */
  it('首项禁用时展开落在首个可用项，上行键仍到末项', async () => {
    const wrapper = mountMenu({
      items: [{ ...EDIT, disabled: true }, CLONE, REMOVE],
    })
    await openMenu(wrapper)
    expect(document.activeElement).toBe(items()[1])
    pressOnMenu('ArrowUp')
    await nextTick()
    expect(document.activeElement).toBe(items()[2])
    wrapper.unmount()
  })

  /** 验证全部禁用时方向键保持稳定且不报错。 */
  it('全部禁用时方向键不动，也不抛错', async () => {
    const wrapper = mountMenu({
      items: [
        { ...EDIT, disabled: true },
        { ...CLONE, disabled: true },
      ],
    })
    await openMenu(wrapper)
    pressOnMenu('ArrowDown')
    await nextTick()
    expect(menu()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证按下 Tab 键会收起菜单。 */
  it('⚠ Tab 移出时收起：菜单浮在别处，留着它会挡住下一个焦点', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    pressOnMenu('Tab')
    await nextTick()
    expect(menu()).toBeNull()
    wrapper.unmount()
  })

  /** 验证无关按键不会改变当前焦点。 */
  it('无关按键不拦截，也不改焦点', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    const before = document.activeElement
    pressOnMenu('a')
    await nextTick()
    expect(document.activeElement).toBe(before)
    wrapper.unmount()
  })

  /** 验证重新展开菜单时焦点重置到首项。 */
  it('重新展开时高亮回到头，不接着上次的位置', async () => {
    const wrapper = mountMenu()
    await openMenu(wrapper)
    pressOnMenu('ArrowDown')
    pressOnMenu('ArrowDown')
    await nextTick()
    await wrapper.find('button').trigger('click')
    await openMenu(wrapper)
    expect(document.activeElement).toBe(items()[0])
    pressOnMenu('ArrowDown')
    await nextTick()
    expect(document.activeElement).toBe(items()[1])
    wrapper.unmount()
  })
})
