/**
 * @fileoverview 契约：工具条只抛事件不改文档——每个入口点下去父组件收到什么，
 * 条内只摆随时可用的入口（要先选中才成立的动作归右栏），且窄了要能滚不能换行。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import type { SnapConfig } from '@/features/dashboard/canvasSnap'
import { ZOOM_PRESETS, zoomPercent } from '@/features/dashboard/canvasZoom'
import EditorToolbar from '@/pages/DashboardEditor/components/EditorToolbar.vue'

const SNAP: SnapConfig = { mode: 'grid', step: 8, enabled: true, guides: true }

type Props = InstanceType<typeof EditorToolbar>['$props']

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

async function openSnapPopover(wrapper: ReturnType<typeof mountBar>) {
  await wrapper.get('[data-test="snap-trigger"]').trigger('click')
  await flushPromises()
  return document.body
}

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

function pick(items: Element[], label: string): void {
  items
    .find((item) => item.textContent?.includes(label) === true)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('文档动作', () => {
  it('有点位目录权限才提供离线绑定入口', async () => {
    const wrapper = mountBar()
    const selector = '[aria-label="离线点位绑定"]'
    expect(wrapper.find(selector).exists()).toBe(false)

    await wrapper.setProps({ showOfflineBindings: true })
    await wrapper.get(selector).trigger('click')

    expect(wrapper.emitted('offlineBindings')).toHaveLength(1)
  })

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

  it('没有可撤销的步骤时撤销键禁用', () => {
    const wrapper = mountBar({ canUndo: false, canRedo: false })

    expect(wrapper.find('[data-test="undo"]').attributes('disabled')).toBe('')
    expect(wrapper.find('[data-test="redo"]').attributes('disabled')).toBe('')
  })

  it('版本冲突时挡住保存，高亮重新加载这一条出口', () => {
    const wrapper = mountBar({ hasConflict: true })
    const reload = wrapper.get('[data-test="reload"]')

    expect(wrapper.text()).toContain('版本已过期')
    expect(wrapper.find('[data-test="save"]').attributes('disabled')).toBe('')
    expect(reload.attributes('disabled')).toBeUndefined()
    expect(reload.classes()).toContain('dt-btn--soft')
  })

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

  it('重新加载使用紧凑图标按钮，常态中性且带无障碍名称', () => {
    const wrapper = mountBar({ hasConflict: false })
    const reload = wrapper.get('[data-test="reload"]')

    expect(reload.classes()).toContain('dt-btn--icon-only')
    expect(reload.classes()).toContain('dt-btn--ghost')
    expect(reload.attributes('aria-label')).toBe('重新加载')
  })

  it('每个图标键都真的画出了图标', () => {
    const wrapper = mountBar()

    for (const key of ['undo', 'redo', 'help', 'reload', 'save']) {
      expect(wrapper.find(`[data-test="${key}"] .dt-icon`).exists()).toBe(true)
    }
  })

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

describe('条上只摆随时可用的入口', () => {
  // 对齐 / 分布要先多选才成立，多选时右栏的 MultiSelectPanel 本来就摆着它们。
  // 摆在顶栏等于让一排常年禁用的键占着最贵的横向空间
  it('对齐与分布不在条上', () => {
    const wrapper = mountBar()

    for (const key of ['align-left', 'align-bottom', 'distribute-x']) {
      expect(wrapper.find(`[data-test="${key}"]`).exists()).toBe(false)
    }
  })
})

describe('吸附', () => {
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

describe('低分辨率自适应收纳', () => {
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

  it('版本冲突时即使在窄屏下重新加载仍常驻顶栏不进溢出区', () => {
    const wrapper = mountBar({ hasConflict: true, maxWidth: 220 })

    expect(wrapper.find('[data-test="reload"]').exists()).toBe(true)
    expect(wrapper.get('[data-test="reload"]').classes()).toContain(
      'dt-btn--soft',
    )
    wrapper.unmount()
  })
})

describe('画布缩放', () => {
  it('适应窗口这一档显示的是真实倍率', () => {
    const wrapper = mountBar({ zoom: null, fitScale: 0.46 })

    expect(wrapper.find('[data-test="zoom"]').text()).toContain(
      zoomPercent(0.46),
    )
  })

  it('档位是适应窗口加上全部预设', async () => {
    const wrapper = mountBar()

    const items = await openMenu(wrapper, 'zoom')

    expect(items).toHaveLength(ZOOM_PRESETS.length + 1)
  })

  // ⚠ 档位数正好压在 DtSelect「≥8 自动给搜索框」的线上，不显式关掉就会冒出来。
  // 七个两三字的档位摆在眼前，搜索框只是挡路
  it('不给搜索框', async () => {
    const wrapper = mountBar()

    await openMenu(wrapper, 'zoom')

    expect(document.body.querySelector('.dt-select-menu__search')).toBeNull()
  })

  // ⚠ 定宽：不定的话宽度跟着当前档的字数走，切档时整条工具栏右半边横着跳一下
  it('宽度写死，不随当前档的字数变', () => {
    const narrow = mountBar({ zoom: 1 })
    const wide = mountBar({ zoom: null, fitScale: 0.46 })

    const classesOf = (bar: ReturnType<typeof mountBar>): string[] =>
      bar.find('[data-test="zoom"]').classes()

    expect(classesOf(narrow)).toContain('w-36')
    expect(classesOf(wide)).toContain('w-36')
  })

  it('选一个固定档位抛出倍率数字', async () => {
    const wrapper = mountBar()

    pick(await openMenu(wrapper, 'zoom'), '100%')
    await flushPromises()

    expect(wrapper.emitted('update:zoom')?.[0]).toEqual([1])
  })

  it('选回适应窗口抛的是 null', async () => {
    const wrapper = mountBar({ zoom: 1 })

    pick(await openMenu(wrapper, 'zoom'), '适应窗口')
    await flushPromises()

    expect(wrapper.emitted('update:zoom')?.[0]).toEqual([null])
  })
})
