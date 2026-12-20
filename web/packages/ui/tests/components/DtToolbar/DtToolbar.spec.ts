/** @fileoverview 验证工具栏组件的常驻项布局、溢出收纳、自定义插槽与自适应测宽契约。 */
import type { DtToolbarItem } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import DtToolbar from '../../../src/components/DtToolbar/DtToolbar.vue'

// 示例工具栏动态项配置
const SAMPLE_ITEMS: readonly DtToolbarItem[] = [
  {
    id: 'preview',
    label: '预览大屏',
    icon: 'play',
    priority: 1,
    group: '视图',
    minWidth: 40,
  },
  {
    id: 'export',
    label: '导出 JSON',
    icon: 'download',
    priority: 2,
    group: '数据',
    minWidth: 40,
  },
  {
    id: 'help',
    label: '快捷键帮助',
    icon: 'keyboard',
    shortcut: '?',
    priority: 3,
    group: '辅助',
    minWidth: 40,
  },
]

afterEach(() => {
  document.body.innerHTML = ''
})

/** 校验工具栏可见项展示、溢出收纳浮层与常驻项保护。 */
describe('DtToolbar · 可见项与溢出收纳', () => {
  /** 验证空间充足时全部动态项直接展示且无溢出入口。 */
  it('空间充足时平铺全部动态项且不出现溢出触发器', () => {
    const wrapper = mount(DtToolbar, {
      props: { items: SAMPLE_ITEMS, maxWidth: 400, label: '编辑器工具条' },
    })

    expect(wrapper.get('[role="toolbar"]').attributes('aria-label')).toBe(
      '编辑器工具条',
    )
    expect(wrapper.find('[data-toolbar-item="preview"]').exists()).toBe(true)
    expect(wrapper.find('[data-toolbar-item="export"]').exists()).toBe(true)
    expect(wrapper.find('[data-toolbar-item="help"]').exists()).toBe(true)
    expect(
      wrapper.find('[data-test="toolbar-overflow-trigger"]').exists(),
    ).toBe(false)
  })

  /** 验证空间收窄时低优先级项收纳进浮层并支持触发后关闭。 */
  it('空间收窄时按优先级收纳低优项，点击后在分组浮层里触发 select 并自动关闭', async () => {
    const wrapper = mount(DtToolbar, {
      attachTo: document.body,
      props: { items: SAMPLE_ITEMS, maxWidth: 96, moreLabel: '更多工具' },
    })

    expect(wrapper.find('[data-toolbar-item="preview"]').exists()).toBe(true)
    expect(wrapper.find('[data-toolbar-item="export"]').exists()).toBe(false)
    expect(wrapper.find('[data-toolbar-item="help"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="toolbar-overflow-badge"]').text()).toBe('2')

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()

    const panel = document.body.querySelector(
      '[data-test="toolbar-overflow-panel"]',
    )
    expect(panel?.textContent).toContain('数据')
    expect(panel?.textContent).toContain('导出 JSON')
    expect(panel?.textContent).toContain('辅助')
    expect(panel?.textContent).toContain('?')

    panel
      ?.querySelector<HTMLButtonElement>(
        '[data-toolbar-overflow-item="export"]',
      )
      ?.click()
    await flushPromises()

    expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({ id: 'export' })
    expect(
      document.body.querySelector('[data-test="toolbar-overflow-panel"]'),
    ).toBeNull()
    wrapper.unmount()
  })

  /** 验证前后常驻插槽与固定项在极窄宽度下保持可见。 */
  it('前后常驻插槽与 pinned 项在极窄宽度下始终留在工具栏', () => {
    const items: DtToolbarItem[] = [
      { id: 'conflict', label: '重新加载', icon: 'refresh-cw', pinned: true },
      ...SAMPLE_ITEMS,
    ]
    const wrapper = mount(DtToolbar, {
      props: { items, maxWidth: 60 },
      slots: {
        start: '<span data-test="start-slot">撤销</span>',
        end: '<span data-test="end-slot">保存</span>',
      },
    })

    expect(wrapper.find('[data-test="start-slot"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="end-slot"]').exists()).toBe(true)
    expect(wrapper.find('[data-toolbar-item="conflict"]').exists()).toBe(true)
    expect(
      wrapper.find('[data-test="toolbar-overflow-trigger"]').exists(),
    ).toBe(true)
  })
})

/** 校验工具栏自定义插槽、告警角标、禁用项及容器尺寸变化响应。 */
describe('DtToolbar · 自定义插槽、告警与禁用态', () => {
  /** 验证溢出项告警级别透传至触发器角标样式。 */
  it('溢出项存在告警态时在触发器角标上透出对应语义样式', () => {
    const wrapper = mount(DtToolbar, {
      props: {
        maxWidth: 60,
        items: [
          {
            id: 'align',
            label: '上屏后 66%',
            icon: 'ruler',
            attention: 'warning',
            minWidth: 100,
          },
        ],
      },
    })

    expect(
      wrapper.get('[data-test="toolbar-overflow-badge"]').classes(),
    ).toContain('dt-toolbar-bar__badge--warning')
  })

  /** 验证浮层自定义插槽、禁用项拦截及保持展开项行为。 */
  it('支持自定义项插槽与溢出浮层自定义控件插槽，keepOpen 项点击后不自动关闭', async () => {
    const wrapper = mount(DtToolbar, {
      attachTo: document.body,
      props: {
        maxWidth: 60,
        items: [
          {
            id: 'mode',
            label: '操作模式',
            group: '视口',
            minWidth: 120,
          },
          {
            id: 'disabled-act',
            label: '不可用操作',
            icon: 'trash',
            disabled: true,
            danger: true,
            description: '当前无选中项',
            minWidth: 60,
          },
          {
            id: 'keep-act',
            label: '保持展开项',
            keepOpen: true,
            minWidth: 60,
          },
        ],
      },
      slots: {
        'overflow-mode': () =>
          h('div', { 'data-test': 'custom-mode-control' }, '自定义模式切换'),
      },
    })

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()

    expect(
      document.body.querySelector('[data-test="custom-mode-control"]')
        ?.textContent,
    ).toBe('自定义模式切换')

    const disabledBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-toolbar-overflow-item="disabled-act"]',
    )
    expect(disabledBtn?.disabled).toBe(true)
    expect(disabledBtn?.textContent).toContain('当前无选中项')
    disabledBtn?.click()
    await flushPromises()
    expect(wrapper.emitted('select')).toBeUndefined()

    document.body
      .querySelector<HTMLButtonElement>(
        '[data-toolbar-overflow-item="keep-act"]',
      )
      ?.click()
    await flushPromises()
    expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({
      id: 'keep-act',
    })
    expect(
      document.body.querySelector('[data-test="toolbar-overflow-panel"]'),
    ).not.toBeNull()

    wrapper.unmount()
  })

  /** 验证仅溢出项始终位于溢出菜单且不计入动态溢出角标。 */
  it('支持 overflowOnly 常驻菜单项，空间充足时不显示动态溢出角标', async () => {
    const wrapper = mount(DtToolbar, {
      attachTo: document.body,
      props: {
        maxWidth: 400,
        items: [
          { id: 'import', label: '导入', icon: 'upload', minWidth: 40 },
          {
            id: 'history',
            label: '历史版本',
            icon: 'layers',
            overflowOnly: true,
          },
        ],
      },
    })

    expect(wrapper.find('[data-toolbar-item="import"]').exists()).toBe(true)
    expect(wrapper.find('[data-toolbar-item="history"]').exists()).toBe(false)
    expect(
      wrapper.find('[data-test="toolbar-overflow-trigger"]').exists(),
    ).toBe(true)
    expect(wrapper.find('[data-test="toolbar-overflow-badge"]').exists()).toBe(
      false,
    )

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()
    expect(
      document.body.querySelector('[data-toolbar-overflow-item="history"]'),
    ).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证容器尺寸变化与项配置更新时正确重算溢出布局。 */
  it('响应容器真实测量宽度与 ResizeObserver 变化，项删除或改文案时刷新宽度缓存', async () => {
    const callbacks: ResizeObserverCallback[] = []
    /** 模拟的尺寸观察器测试替身。 */
    class SpyResizeObserver {
      callback: ResizeObserverCallback
      /**
       * 创建观察器并记录回调。
       * @param cb 尺寸变化回调函数。
       */
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb
        callbacks.push(cb)
      }
      /** 开始观察目标元素。 */
      observe(): void {}
      /** 停止观察目标元素。 */
      unobserve(): void {}
      /** 断开全部观察连接。 */
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', SpyResizeObserver)

    let rootWidth = 420
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.classList.contains('dt-toolbar-bar')) {
          return new DOMRect(0, 0, rootWidth, 32)
        }
        if (this.classList.contains('dt-toolbar-bar__pinned')) {
          return new DOMRect(0, 0, 60, 32)
        }
        if (this.hasAttribute('data-toolbar-overflow')) {
          return new DOMRect(0, 0, 38, 32)
        }
        if (this.hasAttribute('data-toolbar-item')) {
          return new DOMRect(0, 0, 90, 32)
        }
        return new DOMRect(0, 0, 0, 0)
      },
    )

    const items: DtToolbarItem[] = [
      { id: 'plain', label: '纯文本按钮', priority: 1 },
      { id: 'act', label: '次要动作', icon: 'play', priority: 2 },
    ]
    const wrapper = mount(DtToolbar, {
      attachTo: document.body,
      props: { items, align: 'between' },
      slots: {
        start: '<span>左常驻</span>',
        end: '<span>右常驻</span>',
      },
    })
    await flushPromises()

    expect(wrapper.get('[data-toolbar-item="plain"]').text()).toContain(
      '纯文本按钮',
    )
    await wrapper.get('[data-toolbar-item="plain"] button').trigger('click')
    expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({ id: 'plain' })

    rootWidth = 300
    for (const cb of callbacks) cb([], {} as ResizeObserver)
    await flushPromises()
    expect(wrapper.find('[data-toolbar-item="plain"]').exists()).toBe(true)
    expect(wrapper.find('[data-toolbar-item="act"]').exists()).toBe(false)
    expect(
      wrapper.find('[data-test="toolbar-overflow-trigger"]').exists(),
    ).toBe(true)

    await wrapper.setProps({
      items: [{ id: 'plain', label: '新文案', priority: 1 }],
    })
    await flushPromises()
    expect(wrapper.find('[data-toolbar-item="plain"]').exists()).toBe(true)

    wrapper.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
})
