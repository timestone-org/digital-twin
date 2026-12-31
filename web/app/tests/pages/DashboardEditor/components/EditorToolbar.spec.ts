/**
 * @fileoverview 验证编辑器工具条的文档动作事件、吸附与缩放交互、窄屏溢出收纳与按钮状态展示。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import type { SnapConfig } from '@/features/dashboard/canvasSnap'
import { ZOOM_PRESETS, zoomPercent } from '@/features/dashboard/canvasZoom'
import EditorToolbar from '@/pages/DashboardEditor/components/EditorToolbar.vue'

// 默认吸附配置样例
const SNAP: SnapConfig = { mode: 'grid', step: 8, enabled: true, guides: true }

/** 编辑器工具条组件属性类型。 */
type Props = InstanceType<typeof EditorToolbar>['$props']

/**
 * 挂载编辑器工具条测试实例。
 * @param over 需要覆盖的组件属性
 */
function mountBar(over: Partial<Props> = {}) {
  return mount(EditorToolbar, {
    attachTo: document.body,
    props: {
      isDirty: true,
      canUndo: true,
      canRedo: true,
      saving: false,
      hasConflict: false,
      zoom: null,
      fitScale: 0.46,
      snap: SNAP,
      ...over,
    },
  })
}

/**
 * 打开吸附配置浮层并返回宿主文档节点。
 * @param wrapper 工具条挂载包装器
 */
async function openSnapPopover(wrapper: ReturnType<typeof mountBar>) {
  await wrapper.get('[data-test="snap-trigger"]').trigger('click')
  await flushPromises()
  return document.body
}

/**
 * 展开指定下拉菜单并返回全部选项元素。
 * @param root 工具条包装器或宿主元素
 * @param test 目标控件标识
 */
async function openMenu(
  root: ReturnType<typeof mountBar> | HTMLElement,
  test: string,
) {
  const trigger =
    root instanceof HTMLElement
      ? root.querySelector<HTMLElement>(
          `[data-test="${test}"] .dt-select__trigger`,
        )
      : root.find(`[data-test="${test}"] .dt-select__trigger`).element
  trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
  return [...document.querySelectorAll('.dt-select-menu__item')]
}

/**
 * 点击文本匹配指定标签的菜单选项。
 * @param items 下拉选项元素集合
 * @param label 目标选项文本
 */
function pick(items: Element[], label: string): void {
  items
    .find((item) => item.textContent?.includes(label) === true)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证工具条文档动作事件与状态显示。 */
describe('文档动作', () => {
  /** 验证仅在具备权限时显示离线点位绑定入口并抛事件。 */
  it('有点位目录权限才提供离线绑定入口', async () => {
    const wrapper = mountBar()
    const selector = '[aria-label="离线点位绑定"]'
    expect(wrapper.find(selector).exists()).toBe(false)

    await wrapper.setProps({ showOfflineBindings: true })
    await wrapper.get(selector).trigger('click')

    expect(wrapper.emitted('offlineBindings')).toHaveLength(1)
  })

  /** 验证撤销、重做、重载与保存各自触发对应事件。 */
  it('撤销 / 重做 / 重新加载 / 保存各抛各的', async () => {
    const wrapper = mountBar()

    for (const key of ['undo', 'redo', 'reload', 'save']) {
      await wrapper.find(`[data-test="${key}"]`).trigger('click')
    }

    expect(wrapper.emitted('undo')).toHaveLength(1)
    expect(wrapper.emitted('redo')).toHaveLength(1)
    expect(wrapper.emitted('reload')).toHaveLength(1)
    expect(wrapper.emitted('save')).toHaveLength(1)
  })

  /** 验证无可撤销或重做记录时对应按钮禁用。 */
  it('没有可撤销的步骤时撤销键禁用', () => {
    const wrapper = mountBar({ canUndo: false, canRedo: false })

    expect(wrapper.find('[data-test="undo"]').attributes('disabled')).toBe('')
    expect(wrapper.find('[data-test="redo"]').attributes('disabled')).toBe('')
  })

  /** 验证版本冲突时禁用保存并突出重新加载入口。 */
  it('版本冲突时挡住保存，高亮重新加载这一条出口', () => {
    const wrapper = mountBar({ hasConflict: true })
    const reload = wrapper.get('[data-test="reload"]')

    expect(wrapper.text()).toContain('版本已过期')
    expect(wrapper.find('[data-test="save"]').attributes('disabled')).toBe('')
    expect(reload.attributes('disabled')).toBeUndefined()
    expect(reload.classes()).toContain('dt-btn--soft')
  })

  /** 验证保存按钮与定宽状态文案随脏标记正确切换。 */
  it('没有改动时保存禁用并保持定宽状态槽，改动过原地切为未保存', () => {
    const clean = mountBar({ isDirty: false })
    const dirty = mountBar({ isDirty: true })
    const conflict = mountBar({ isDirty: true, hasConflict: true })

    expect(clean.find('[data-test="save"]').attributes('disabled')).toBe('')
    expect(clean.text()).toContain('已保存')
    expect(clean.text()).not.toContain('未保存')
    expect(dirty.text()).toContain('未保存')

    for (const bar of [clean, dirty, conflict]) {
      expect(bar.get('[data-test="save-status"]').classes()).toContain(
        'dt-save-status--wide',
      )
    }
  })

  /** 验证常态重新加载按钮渲染为带无障碍标签的图标按钮。 */
  it('重新加载使用紧凑图标按钮，常态中性且带无障碍名称', () => {
    const wrapper = mountBar({ hasConflict: false })
    const reload = wrapper.get('[data-test="reload"]')

    expect(reload.classes()).toContain('dt-btn--icon-only')
    expect(reload.classes()).toContain('dt-btn--ghost')
    expect(reload.attributes('aria-label')).toBe('重新加载')
  })

  /** 验证主要图标动作按钮均正确渲染图标。 */
  it('每个图标键都真的画出了图标', () => {
    const wrapper = mountBar()

    for (const key of ['undo', 'redo', 'help', 'reload', 'save']) {
      expect(wrapper.find(`[data-test="${key}"] .dt-icon`).exists()).toBe(true)
    }
  })

  /** 验证帮助、整理与画布配置入口事件及按下状态。 */
  it('帮助、整理与画布配置各抛一次，且画布配置报出按下态', async () => {
    const wrapper = mountBar({ isCanvasSelected: true })

    expect(
      wrapper.get('[data-test="select-canvas"]').attributes('aria-pressed'),
    ).toBe('true')
    await wrapper.find('[data-test="help"]').trigger('click')
    await wrapper.find('[data-test="tidy"]').trigger('click')
    await wrapper.find('[data-test="select-canvas"]').trigger('click')

    expect(wrapper.emitted('help')).toHaveLength(1)
    expect(wrapper.emitted('tidy')).toHaveLength(1)
    expect(wrapper.emitted('select-canvas')).toHaveLength(1)

    await wrapper.setProps({ isCanvasSelected: false })
    expect(
      wrapper.get('[data-test="select-canvas"]').attributes('aria-pressed'),
    ).toBe('false')
  })
})

/** 验证工具条不包含依赖选中状态的排布入口。 */
describe('条上只摆随时可用的入口', () => {
  /** 验证对齐与分布按钮未放置在工具条上。 */
  it('对齐与分布不在条上', () => {
    const wrapper = mountBar()

    for (const key of ['align-left', 'align-bottom', 'distribute-x']) {
      expect(wrapper.find(`[data-test="${key}"]`).exists()).toBe(false)
    }
  })
})

/** 验证吸附浮层与开关状态交互。 */
describe('吸附', () => {
  /** 验证吸附浮层可切换总开关与参考线并抛出补丁。 */
  it('顶栏只保留单枚带状态高亮的吸附触发钮，打开浮层后可切换总开关与参考线', async () => {
    const wrapper = mountBar()
    expect(wrapper.get('[data-test="snap-trigger"]').classes()).toContain(
      'dt-btn--soft',
    )

    const body = await openSnapPopover(wrapper)
    body.querySelector<HTMLButtonElement>('[data-test="snap-enabled"]')?.click()
    body.querySelector<HTMLButtonElement>('[data-test="snap-guides"]')?.click()
    await flushPromises()

    expect(wrapper.emitted('set-snap')).toEqual([
      [{ enabled: false }],
      [{ guides: false }],
    ])
    wrapper.unmount()
  })

  /** 验证吸附与参考线按钮状态与关闭态视觉样式。 */
  it('吸附与参考线在浮层内报出按下状态，关闭吸附时触发钮回到中性幽灵态', async () => {
    const on = mountBar()
    const onBody = await openSnapPopover(on)
    expect(
      onBody
        .querySelector('[data-test="snap-enabled"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true')
    expect(
      onBody
        .querySelector('[data-test="snap-guides"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true')
    on.unmount()

    const off = mountBar({
      snap: { ...SNAP, enabled: false, guides: false },
    })
    expect(off.get('[data-test="snap-trigger"]').classes()).toContain(
      'dt-btn--ghost',
    )
    const offBody = await openSnapPopover(off)
    expect(
      offBody
        .querySelector('[data-test="snap-enabled"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('false')
    expect(
      offBody
        .querySelector('[data-test="snap-guides"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('false')
    off.unmount()
  })

  /** 验证切换到像素模式时抛出模式更新补丁。 */
  it('切到像素模式抛的是模式补丁', async () => {
    const wrapper = mountBar()
    const body = await openSnapPopover(wrapper)
    const modes = body.querySelectorAll<HTMLButtonElement>(
      '[data-test="snap-mode"] button',
    )

    modes[1]?.click()
    await flushPromises()

    expect(wrapper.emitted('set-snap')?.[0]).toEqual([{ mode: 'px' }])
    wrapper.unmount()
  })

  /** 验证像素步进选项仅在像素模式显示并抛出数值。 */
  it('步进档位仅在像素模式显示，选档后抛数字而不是字符串', async () => {
    const gridBar = mountBar()
    const gridBody = await openSnapPopover(gridBar)
    expect(gridBody.querySelector('[data-test="snap-step"]')).toBeNull()
    gridBar.unmount()

    const pxBar = mountBar({ snap: { ...SNAP, mode: 'px' } })
    const pxBody = await openSnapPopover(pxBar)
    pick(await openMenu(pxBody, 'snap-step'), '5px')
    await flushPromises()

    expect(pxBar.emitted('set-snap')?.[0]).toEqual([{ step: 5 }])
    pxBar.unmount()
  })
})

/** 验证窄屏下工具条的动作收纳策略。 */
describe('低分辨率自适应收纳', () => {
  /** 验证窄屏保留核心动作并将低频入口收进溢出菜单。 */
  it('空间收窄时撤销、重做与保存始终常驻，低频动作收进更多浮层可点击触发', async () => {
    const wrapper = mountBar({ showOfflineBindings: true, maxWidth: 120 })

    expect(wrapper.find('[data-test="undo"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="redo"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="save"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="help"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="export"]').exists()).toBe(false)

    for (const [id, eventName] of [
      ['preview', 'preview'],
      ['tidy', 'tidy'],
      ['offlineBindings', 'offlineBindings'],
      ['export', 'export'],
      ['reload', 'reload'],
      ['help', 'help'],
      ['selectCanvas', 'select-canvas'],
    ] as const) {
      await wrapper
        .get('[data-test="toolbar-overflow-trigger"]')
        .trigger('click')
      await flushPromises()
      document.body
        .querySelector<HTMLButtonElement>(
          `[data-toolbar-overflow-item="${id}"]`,
        )
        ?.click()
      await flushPromises()
      expect(wrapper.emitted(eventName)).toHaveLength(1)
    }
    wrapper.unmount()
  })

  /** 验证版本冲突时窄屏仍保留重新加载按钮在顶栏。 */
  it('版本冲突时即使在窄屏下重新加载仍常驻顶栏不进溢出区', () => {
    const wrapper = mountBar({ hasConflict: true, maxWidth: 220 })

    expect(wrapper.find('[data-test="reload"]').exists()).toBe(true)
    expect(wrapper.get('[data-test="reload"]').classes()).toContain(
      'dt-btn--soft',
    )
    wrapper.unmount()
  })
})

/** 验证画布缩放下拉选项、样式与事件输出。 */
describe('画布缩放', () => {
  /** 验证适应窗口选项展示当前实际缩放百分比。 */
  it('适应窗口这一档显示的是真实倍率', () => {
    const wrapper = mountBar({ zoom: null, fitScale: 0.46 })

    expect(wrapper.find('[data-test="zoom"]').text()).toContain(
      zoomPercent(0.46),
    )
  })

  /** 验证缩放选项包含适应窗口与全部预设档位。 */
  it('档位是适应窗口加上全部预设', async () => {
    const wrapper = mountBar()

    const items = await openMenu(wrapper, 'zoom')

    expect(items).toHaveLength(ZOOM_PRESETS.length + 1)
  })

  /** 验证缩放下拉菜单不显示搜索输入框。 */
  it('不给搜索框', async () => {
    const wrapper = mountBar()

    await openMenu(wrapper, 'zoom')

    expect(document.body.querySelector('.dt-select-menu__search')).toBeNull()
  })

  /** 验证缩放下拉控件使用固定宽度防止布局抖动。 */
  it('宽度写死，不随当前档的字数变', () => {
    const narrow = mountBar({ zoom: 1 })
    const wide = mountBar({ zoom: null, fitScale: 0.46 })

    /**
     * 读取工具条缩放下拉控件的样式类列表。
     * @param bar 工具条挂载包装器
     */
    const classesOf = (bar: ReturnType<typeof mountBar>): string[] =>
      bar.find('[data-test="zoom"]').classes()

    expect(classesOf(narrow)).toContain('w-36')
    expect(classesOf(wide)).toContain('w-36')
  })

  /** 验证选择固定缩放档位时抛出数值倍率。 */
  it('选一个固定档位抛出倍率数字', async () => {
    const wrapper = mountBar()

    pick(await openMenu(wrapper, 'zoom'), '100%')
    await flushPromises()

    expect(wrapper.emitted('update:zoom')?.[0]).toEqual([1])
  })

  /** 验证选回适应窗口时抛出空值。 */
  it('选回适应窗口抛的是 null', async () => {
    const wrapper = mountBar({ zoom: 1 })

    pick(await openMenu(wrapper, 'zoom'), '适应窗口')
    await flushPromises()

    expect(wrapper.emitted('update:zoom')?.[0]).toEqual([null])
  })
})
