/** @fileoverview DtSelect 的触发器渲染、开合选中、键盘交互、搜索过滤、事件清理与浮层宽度契约测试。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import type { DtSelectOption } from '@dt/contracts'

import DtHelpTip from '../../../src/components/DtHelpTip/DtHelpTip.vue'
import DtModal from '../../../src/components/DtModal/DtModal.vue'
import DtSelect from '../../../src/components/DtSelect/DtSelect.vue'

// 少量测试选项列表
const FEW: DtSelectOption[] = [
  { value: 'a', label: '甲' },
  { value: 'b', label: '乙', disabled: true },
  { value: 'c', label: '丙' },
]

// 触发默认搜索的多条测试选项列表
const MANY: DtSelectOption[] = Array.from({ length: 10 }, (_, index) => ({
  value: `v${index}`,
  label: `选项 ${index}`,
}))

/**
 * 挂载 DtSelect 测试实例。
 * @param props 覆盖默认组件属性的配置
 */
function render(props: Record<string, unknown> = {}) {
  return mount(DtSelect, {
    props: { modelValue: '', options: FEW, ...props },
    attachTo: document.body,
  })
}

/** 获取下拉选择器的触发器按钮元素。 */
function trigger() {
  return document.querySelector<HTMLButtonElement>('.dt-select__trigger')
}

/** 获取当前打开的选项元素列表。 */
function items() {
  return [...document.querySelectorAll('.dt-select-menu__item')]
}

/** 获取当前打开的选项文本列表。 */
function labels() {
  return items().map((node) => node.textContent?.trim() ?? '')
}

/**
 * 在目标元素或触发器上派发键盘事件并等待异步更新。
 * @param key 按键名称
 * @param target 可选事件目标元素
 */
function press(key: string, target?: Element | null): Promise<unknown> {
  const node = target ?? trigger()
  node?.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  )
  return flushPromises()
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 验证 DtSelect 触发器展示文案、语义属性与表单字段接线。 */
describe('DtSelect 触发器', () => {
  /** 验证聚焦字段说明插槽时展示提示且不展开下拉菜单。 */
  it('聚焦字段说明时展示帮助并保持选项收起', async () => {
    const wrapper = mount(DtSelect, {
      props: { modelValue: '', options: FEW, label: '聚合方式' },
      slots: {
        'label-extra': () =>
          h(DtHelpTip, { label: '聚合方式说明', text: '按时间段汇总读数。' }),
      },
      attachTo: document.body,
    })
    await wrapper.get('[aria-label="聚合方式说明"]').trigger('focusin')
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      '按时间段汇总读数。',
    )
    expect(trigger()?.getAttribute('aria-expanded')).toBe('false')
    wrapper.unmount()
  })

  /** 验证未选中时触发器显示占位文案。 */
  it('没有选中时显示 placeholder', () => {
    render({ display: { placeholder: '全部角色' } })
    expect(trigger()?.textContent).toContain('全部角色')
  })

  /** 验证选中后触发器显示选项标签文本。 */
  it('选中后显示对应的 label 而不是取值', () => {
    render({ modelValue: 'c' })
    expect(trigger()?.textContent).toContain('丙')
  })

  /** 验证取值不在选项列表时回退显示占位文案。 */
  it('取值不在选项里时回落 placeholder，不显示裸取值', () => {
    render({ modelValue: 'ghost', display: { placeholder: '请选择' } })
    expect(trigger()?.textContent).toContain('请选择')
    expect(trigger()?.textContent).not.toContain('ghost')
  })

  /** 验证触发器具有 combobox 角色及展开态属性。 */
  it('是 combobox 且带展开态——只靠箭头图标读屏读不到', async () => {
    const wrapper = render()
    expect(trigger()?.getAttribute('role')).toBe('combobox')
    expect(trigger()?.getAttribute('aria-expanded')).toBe('false')
    await wrapper.get('.dt-select__trigger').trigger('click')
    expect(trigger()?.getAttribute('aria-expanded')).toBe('true')
  })

  /** 验证无可见标签时使用 ariaLabel 作为可访问名称。 */
  it('没有可见 label 时用 ariaLabel 补可读名称', () => {
    render({ ariaLabel: '按角色筛选' })
    expect(trigger()?.getAttribute('aria-label')).toBe('按角色筛选')
  })

  /** 验证标签、提示与错误信息通过字段容器渲染并关联校验状态。 */
  it('label / hint / error 由 DtField 渲染并接线', () => {
    const wrapper = render({ label: '角色', hint: '可留空', error: '必填' })
    expect(wrapper.text()).toContain('角色')
    expect(wrapper.text()).toContain('必填')
    expect(wrapper.text()).not.toContain('可留空')
    expect(trigger()?.getAttribute('aria-invalid')).toBe('true')
  })

  /** 验证 required 属性显示必填标记。 */
  it('required 由 DtField 打星号', () => {
    expect(render({ label: '角色', required: true }).text()).toContain('*')
  })

  /** 验证 size 属性映射到对应尺寸类名。 */
  it('size 落到尺寸类名上', () => {
    const wrapper = render({ size: 'lg' })
    expect(wrapper.get('.dt-select').classes()).toContain('dt-select--lg')
  })
})

/** 验证下拉列表的展开、收起、选项选中与禁用控制。 */
describe('DtSelect 开合与选中', () => {
  /** 验证点击触发器展开具备 listbox 角色的选项列表。 */
  it('点击展开，列表是 listbox', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    expect(document.querySelector('[role="listbox"]')).not.toBeNull()
    expect(labels()).toEqual(['甲', '乙', '丙'])
  })

  /** 验证当前选中项正确标记 aria-selected 属性。 */
  it('当前选中项标 aria-selected', async () => {
    const wrapper = render({ modelValue: 'c' })
    await wrapper.get('.dt-select__trigger').trigger('click')
    expect(items()[2]?.getAttribute('aria-selected')).toBe('true')
    expect(items()[0]?.getAttribute('aria-selected')).toBe('false')
  })

  /** 验证点击可选选项会发出更新事件并收起菜单。 */
  it('点选项抛值并收起', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    items()[2]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toEqual([['c']])
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  /** 验证点击禁用选项不会触发选中事件。 */
  it('禁用项点不动', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    items()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证禁用状态下无法展开下拉菜单。 */
  it('disabled 时点不开', async () => {
    const wrapper = render({ disabled: true })
    await wrapper.get('.dt-select__trigger').trigger('click')
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  /** 验证菜单展开后切换为禁用状态会自动收起。 */
  it('展开着被禁用时自动收起——否则还能点选项写入', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await wrapper.setProps({ disabled: true })
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  /** 验证点击外部区域会收起菜单。 */
  it('点外面收起', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })
})

/** 验证下拉菜单键盘导航、收起与弹窗挂载行为。 */
describe('DtSelect 键盘', () => {
  /** 验证收起状态按方向键会自动展开菜单。 */
  it('未展开时按下方向键先展开', async () => {
    render()
    await press('ArrowDown')
    expect(document.querySelector('[role="listbox"]')).not.toBeNull()
  })

  /** 验证方向键导航跳过禁用选项。 */
  it('方向键跳过禁用项', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await press('ArrowDown')
    expect(items()[2]?.getAttribute('data-active')).toBe('true')
  })

  /** 验证回车键选中当前高亮选项。 */
  it('回车选中当前高亮项', async () => {
    const wrapper = render()
    await press('ArrowDown')
    await press('ArrowDown')
    await press('Enter')
    expect(wrapper.emitted('update:modelValue')).toEqual([['c']])
  })

  /** 验证 Home 与 End 键分别跳至首个与最后一个可用项。 */
  it('Home / End 跳到首尾可用项', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await press('End')
    expect(items()[2]?.getAttribute('data-active')).toBe('true')
    await press('Home')
    expect(items()[0]?.getAttribute('data-active')).toBe('true')
  })

  /** 验证按 Esc 收起已展开的菜单。 */
  it('Esc 收起', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await press('Escape')
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  /** 验证收起状态下按 Esc 不阻止事件默认行为。 */
  it('未展开时的 Esc 不拦截——否则弹窗里按 Esc 关不掉弹窗', () => {
    render()
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    trigger()?.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  /** 验证按 Tab 收起菜单并将焦点归还触发器。 */
  it('Tab 收起，并把焦点收回触发器', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await press('Tab')
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  /** 验证搜索输入框内按 Tab 同样将焦点归还触发器。 */
  it('带搜索框时 Tab 同样把焦点从浮层收回触发器', async () => {
    const wrapper = render({ options: MANY })
    await wrapper.get('.dt-select__trigger').trigger('click')
    const input = document.querySelector('.dt-select-menu__input')
    await press('Tab', input)
    expect(document.activeElement).toBe(trigger())
  })

  /** 验证位于弹窗内的下拉菜单挂载到弹窗面板内。 */
  it('在弹窗里时浮层挂进弹窗面板，而不是 body 的兄弟节点', async () => {
    const panel = document.createElement('div')
    panel.className = 'dt-modal__panel'
    document.body.appendChild(panel)
    const wrapper = mount(DtSelect, {
      props: { modelValue: '', options: FEW },
      attachTo: panel,
    })
    await wrapper.get('.dt-select__trigger').trigger('click')
    expect(panel.querySelector('[role="listbox"]')).not.toBeNull()
  })

  /** 验证未展开时触发器不设置 aria-activedescendant。 */
  it('未展开时的 aria-activedescendant 不指向任何东西', () => {
    render()
    expect(trigger()?.getAttribute('aria-activedescendant')).toBeNull()
  })
})

/** 验证下拉搜索框显示策略、关键词过滤与分层 Esc 退出。 */
describe('DtSelect 搜索', () => {
  /** 验证选项数量较少时默认不展示搜索框。 */
  it('选项少时不给搜索框——三个选项配个搜索框只是碍事', async () => {
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    expect(document.querySelector('.dt-select-menu__input')).toBeNull()
  })

  /** 验证选项数量较多时默认自动展示搜索框。 */
  it('选项多时自动给搜索框', async () => {
    const wrapper = render({ options: MANY })
    await wrapper.get('.dt-select__trigger').trigger('click')
    expect(document.querySelector('.dt-select-menu__input')).not.toBeNull()
  })

  /** 验证 searchable 配置可强制开启或关闭搜索框。 */
  it('searchable 可以强制打开或关掉自动判断', async () => {
    const forced = render({ display: { searchable: true } })
    await forced.get('.dt-select__trigger').trigger('click')
    expect(document.querySelector('.dt-select-menu__input')).not.toBeNull()
    forced.unmount()
    document.body.innerHTML = ''

    const off = render({ options: MANY, display: { searchable: false } })
    await off.get('.dt-select__trigger').trigger('click')
    expect(document.querySelector('.dt-select-menu__input')).toBeNull()
  })

  /**
   * 打开下拉菜单并在搜索框中输入指定关键词。
   * @param text 待输入的搜索关键词
   * @param props 额外覆盖组件属性的配置
   */
  async function openWithQuery(text: string, props = {}) {
    const wrapper = render({ options: MANY, ...props })
    await wrapper.get('.dt-select__trigger').trigger('click')
    const input = document.querySelector<HTMLInputElement>(
      '.dt-select-menu__input',
    )
    if (input) {
      input.value = text
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    return { wrapper, input }
  }

  /** 验证按输入关键词过滤可见选项。 */
  it('按关键词过滤', async () => {
    await openWithQuery('选项 3')
    expect(labels()).toEqual(['选项 3'])
  })

  /** 验证搜索无匹配结果时显示空态提示文案。 */
  it('没命中时给空态文案，不是空白一片', async () => {
    await openWithQuery('不存在的东西')
    expect(
      document.querySelector('.dt-select-menu__empty')?.textContent,
    ).toContain('无匹配项')
  })

  /** 验证空态文案与搜索占位符支持自定义配置。 */
  it('emptyText 与 searchPlaceholder 可定制', async () => {
    await openWithQuery('nope', {
      display: { emptyText: '没有这个角色', searchPlaceholder: '搜角色' },
    })
    expect(document.body.textContent).toContain('没有这个角色')
    expect(
      document
        .querySelector('.dt-select-menu__input')
        ?.getAttribute('placeholder'),
    ).toBe('搜角色')
  })

  /** 验证过滤状态下按回车选中过滤结果中的项。 */
  it('过滤后回车选中的是过滤结果里的那一项', async () => {
    const { wrapper, input } = await openWithQuery('选项 7')
    await press('Enter', input)
    expect(wrapper.emitted('update:modelValue')).toEqual([['v7']])
  })

  /** 验证输入法组词期间回车与 Esc 不触发选中或收起。 */
  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229', { keyCode: 229 }],
  ] as const)(
    '输入法组词时（%s）的回车与 Esc 归输入法，不选项也不收起',
    async (_name, init) => {
      const { wrapper, input } = await openWithQuery('选项 7')
      for (const key of ['Enter', 'Escape']) {
        input?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
            ...init,
          }),
        )
        await flushPromises()
      }
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
      expect(input?.value).toBe('选项 7')
      expect(document.querySelector('.dt-select-menu')).not.toBeNull()
    },
  )

  /** 验证弹窗内按 Esc 逐层清空搜索词、关闭下拉并关闭弹窗。 */
  it('弹窗里按 Esc 依次清词、收下拉、关弹窗，一下只退一层', async () => {
    const modal = mount(DtModal, {
      props: { modelValue: true, title: '表单' },
      slots: {
        default: () => h(DtSelect, { modelValue: '', options: MANY }),
      },
      attachTo: document.body,
    })
    await flushPromises()
    trigger()?.click()
    await flushPromises()
    const input = document.querySelector<HTMLInputElement>(
      '.dt-select-menu__input',
    )
    if (input === null) throw new Error('浮层没有搜索框')
    input.value = '3'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()

    await press('Escape', input)
    expect(input.value).toBe('')
    expect(modal.emitted('update:modelValue')).toBeUndefined()

    await press('Escape', input)
    expect(document.querySelector('.dt-select-menu')).toBeNull()
    expect(modal.emitted('update:modelValue')).toBeUndefined()

    await press('Escape', trigger())
    expect(modal.emitted('update:modelValue')).toEqual([[false]])
    modal.unmount()
  })

  /** 验证存在搜索词时首次按 Esc 清空关键词，再次按才收起菜单。 */
  it('有关键词时 Esc 先清关键词，再按才收起', async () => {
    const { input } = await openWithQuery('选项 7')
    await press('Escape', input)
    expect(document.querySelector('[role="listbox"]')).not.toBeNull()
    expect(labels()).toHaveLength(MANY.length)
    await press('Escape', input)
    await flushPromises()
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  /** 验证关闭并重新展开菜单后搜索关键词已重置。 */
  it('重新展开时关键词是干净的', async () => {
    const { wrapper } = await openWithQuery('选项 7')
    await press('Escape')
    await press('Escape')
    await wrapper.get('.dt-select__trigger').trigger('click')
    expect(labels()).toHaveLength(MANY.length)
  })
})

/** 验证下拉菜单收起与卸载时的全局事件监听清理。 */
describe('DtSelect 资源清理', () => {
  /** 验证收起菜单后移除滚动与窗口尺寸变化监听。 */
  it('收起时摘掉滚动与 resize 监听', async () => {
    const off = vi.spyOn(window, 'removeEventListener')
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await press('Escape')
    const removed = off.mock.calls.map((call) => call[0])
    expect(removed).toContain('scroll')
    expect(removed).toContain('resize')
  })

  /** 验证展开状态下卸载组件同样清理 window 与 document 监听。 */
  it('浮层还开着就卸载时，监听同样摘干净——不然会一直累积', async () => {
    const off = vi.spyOn(window, 'removeEventListener')
    const docOff = vi.spyOn(document, 'removeEventListener')
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    off.mockClear()
    docOff.mockClear()
    wrapper.unmount()
    expect(off.mock.calls.map((call) => call[0])).toContain('scroll')
    expect(docOff.mock.calls.map((call) => call[0])).toContain('pointerdown')
  })

  /** 验证移除滚动监听时传入匹配的 capture 参数。 */
  it('摘监听时带上与注册时相同的 capture 标志', async () => {
    const off = vi.spyOn(window, 'removeEventListener')
    const wrapper = render()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await press('Escape')
    const scrollCall = off.mock.calls.find((call) => call[0] === 'scroll')
    expect(scrollCall?.[2]).toBe(true)
  })
})

/** 验证浮层菜单独立宽度配置。 */
describe('DtSelect 浮层独立宽度', () => {
  /** 验证 menuWidth 支持固定像素宽度与内容自适应宽度。 */
  it('display.menuWidth 支持脱离触发器宽度的固定像素与 auto 自适应', async () => {
    const wrapper = render({ display: { menuWidth: 240 } })
    const el = wrapper.get('.dt-select').element
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      x: 100,
      y: 200,
      left: 100,
      top: 200,
      right: 240,
      bottom: 232,
      width: 140,
      height: 32,
      toJSON: () => ({}),
    })
    await wrapper.get('.dt-select__trigger').trigger('click')
    await flushPromises()

    const menu = document.querySelector<HTMLElement>('.dt-select-menu')
    expect(menu?.style.width).toBe('240px')

    await wrapper.setProps({ display: { menuWidth: 'auto' } })
    await wrapper.get('.dt-select__trigger').trigger('click')
    await flushPromises()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await flushPromises()

    const autoMenu = document.querySelector<HTMLElement>('.dt-select-menu')
    expect(autoMenu?.style.width).toBe('max-content')
    expect(autoMenu?.style.minWidth).toBe('140px')
    wrapper.unmount()
  })
})
