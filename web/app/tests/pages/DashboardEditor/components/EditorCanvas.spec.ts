/**
 * @fileoverview 契约：画布按排版结果摆节点，点选/Shift 多选/右键/模块库拖放各自
 * 抛出对应事件，钉位节点点得中却拖不动，且**卸载时把拖动的 window 监听摘掉**——
 * 大屏一开就是几天，漏一次就留下一副永远跟着鼠标走的监听。
 */
import type {
  CardChrome,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import {
  normalizeEditorGrid,
  normalizeSnapConfig,
  type SnapConfig,
} from '@/features/dashboard/canvasSnap'
import { layoutFrames } from '@/features/dashboard/editorLayout'
import { MODULE_DRAG_MIME } from '@/features/dashboard/moduleLibrary'
import EditorCanvas from '@/pages/DashboardEditor/components/EditorCanvas.vue'

const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  chrome: 'bare',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [],
  preview: { config: { title: '演示标题' } },
  component: () => Promise.resolve({ default: { template: '<i />' } }),
}

const PINNED: ModuleManifest = { ...MANIFEST, type: 'pinned', region: 'header' }
const FOOTER: ModuleManifest = { ...MANIFEST, type: 'footed', region: 'footer' }
const CONTAINER: ModuleManifest = {
  ...MANIFEST,
  type: 'box',
  isContainer: true,
}

function getManifest(moduleType: string): ModuleManifest {
  if (moduleType === 'pinned') return PINNED
  if (moduleType === 'footed') return FOOTER
  return moduleType === 'box' ? CONTAINER : MANIFEST
}

/** 步进 10 的像素吸附：栅格档的周期是小数，断言会被浮点噪声淹掉。 */
const SNAP: SnapConfig = normalizeSnapConfig({ mode: 'px', step: 10 })
const GRID = normalizeEditorGrid()

function node(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 10,
    y: 20,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...over,
  }
}

function mountCanvas(
  nodes: DashboardNodePayload[],
  selectedIds: string[] = [],
  snap: SnapConfig = SNAP,
  cardChrome: CardChrome = {},
) {
  return mount(EditorCanvas, {
    props: {
      design: { width: 1920, height: 1080 },
      frames: layoutFrames(nodes, getManifest).frames,
      nodes,
      selectedIds,
      getManifest,
      cardChrome,
      snap,
      grid: GRID,
      zoom: null,
    },
  })
}

function pointer(type: string, clientX: number, clientY: number): void {
  window.dispatchEvent(new MouseEvent(type, { clientX, clientY }))
}

describe('摆节点', () => {
  it('一个节点一格，位置来自排版结果', () => {
    const wrapper = mountCanvas([node('a')])

    const box = wrapper.find('.dt-node')
    expect(box.attributes('style')).toContain('left: 10px')
    expect(box.attributes('style')).toContain('top: 20px')
  })

  it('图层隐藏的节点不在设计画布渲染', () => {
    const wrapper = mountCanvas([node('a', { isVisible: false })])

    expect(wrapper.find('.dt-node').exists()).toBe(false)
  })

  it('选中的那一格挂上选中样式，没选中的不挂', () => {
    const wrapper = mountCanvas([node('a'), node('b', { zIndex: 1 })], ['b'])

    const boxes = wrapper.findAll('.dt-node')
    expect(boxes[0]?.classes()).not.toContain('dt-node--selected')
    expect(boxes[1]?.classes()).toContain('dt-node--selected')
  })

  it('单选的那一格给 8 个手柄，没选中的一个都没有', () => {
    const wrapper = mountCanvas([node('a'), node('b', { zIndex: 1 })], ['a'])

    expect(wrapper.findAll('.dt-node__handle')).toHaveLength(8)
  })

  it('多选时不出手柄——拖手柄该改谁的尺寸没有定义', () => {
    const wrapper = mountCanvas(
      [node('a'), node('b', { zIndex: 1 })],
      ['a', 'b'],
    )

    expect(wrapper.findAll('.dt-node__handle')).toHaveLength(0)
  })

  // 钉住的边与可拖的边是对偶的，两处各写一遍必然对不上——这两条用例就是那道闸
  it('页头钉顶：只给下沿一个手柄', () => {
    const wrapper = mountCanvas(
      [node('h', { moduleType: 'pinned', x: 0, y: 0, w: 1920, h: 80 })],
      ['h'],
    )

    const handles = wrapper.findAll('.dt-node__handle')
    expect(handles).toHaveLength(1)
    expect(handles[0]?.attributes('data-test')).toBe('handle-s')
  })

  it('页脚钉底：只给上沿一个手柄', () => {
    const wrapper = mountCanvas(
      [node('f', { moduleType: 'footed', x: 0, y: 1000, w: 1920, h: 80 })],
      ['f'],
    )

    const handles = wrapper.findAll('.dt-node__handle')
    expect(handles).toHaveLength(1)
    expect(handles[0]?.attributes('data-test')).toBe('handle-n')
  })

  it('一个节点都没有时出中央引导层，且挂在缩放变换的舞台之外', () => {
    const wrapper = mountCanvas([])

    const empty = wrapper.find('.dt-canvas__empty')
    expect(empty.exists()).toBe(true)
    expect(empty.text()).toContain('从左侧模块库拖入模块开始搭建')
    // 挂在 stage 外：引导文字不随画布倍率缩放（pointer-events 在 SCSS 里，vitest 不编译）
    expect(wrapper.find('.dt-canvas__stage .dt-canvas__empty').exists()).toBe(
      false,
    )
  })

  it('有节点时不出引导层', () => {
    const wrapper = mountCanvas([node('a')])

    expect(wrapper.find('.dt-canvas__empty').exists()).toBe(false)
  })
})

describe('点选', () => {
  it('按下一格就选中它，且不是累加', async () => {
    const wrapper = mountCanvas([node('a')])

    await wrapper
      .find('.dt-node__surface')
      .trigger('pointerdown', { button: 0 })

    expect(wrapper.emitted('select')?.[0]).toEqual(['a', false])
  })

  it('按住 Shift 点选是累加，且不起手拖动', async () => {
    const wrapper = mountCanvas([node('a')])

    await wrapper
      .find('.dt-node__surface')
      .trigger('pointerdown', { button: 0, shiftKey: true })
    pointer('pointermove', 40, 0)

    expect(wrapper.emitted('select')?.[0]).toEqual(['a', true])
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('在空白处按下再松手清掉选中', async () => {
    const wrapper = mountCanvas([node('a')], ['a'])

    await wrapper.find('.dt-canvas__grid').trigger('pointerdown', { button: 0 })
    pointer('pointerup', 0, 0)

    expect(wrapper.emitted('select')?.at(-1)).toEqual([null, false])
  })

  it('在画布外围工作区点击清掉选中，点原生滚动条轨道不误触发', async () => {
    const wrapper = mountCanvas([node('a')], ['a'])

    await wrapper.find('.dt-canvas').trigger('pointerdown', { button: 0 })
    pointer('pointerup', 0, 0)
    expect(wrapper.emitted('select')?.at(-1)).toEqual([null, false])

    const viewport = wrapper.get('.dt-canvas').element as HTMLElement
    Object.defineProperty(viewport, 'clientWidth', {
      value: 200,
      configurable: true,
    })
    Object.defineProperty(viewport, 'clientHeight', {
      value: 200,
      configurable: true,
    })
    Object.defineProperty(viewport, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 215, height: 215 }),
      configurable: true,
    })

    const countBefore = wrapper.emitted('select')?.length ?? 0
    await wrapper.find('.dt-canvas').trigger('pointerdown', {
      button: 0,
      clientX: 208,
      clientY: 50,
    })
    pointer('pointerup', 208, 50)
    expect(wrapper.emitted('select')?.length ?? 0).toBe(countBefore)
  })

  it('点击画板顶栏标签选中画布，右键唤出画布菜单（舞台外不带落点坐标）', async () => {
    const selectedNode = mountCanvas([node('a')], ['a'])
    const header = selectedNode.get('[data-test="canvas-select-header"]')
    expect(header.attributes('aria-pressed')).toBe('false')
    expect(selectedNode.get('.dt-canvas__stage').classes()).not.toContain(
      'dt-canvas__stage--selected',
    )

    await header.trigger('click')
    expect(selectedNode.emitted('select')?.at(-1)).toEqual([null, false])

    await header.trigger('contextmenu', { clientX: -10, clientY: -20 })
    expect(selectedNode.emitted('canvas-menu')?.at(-1)).toEqual([
      { x: -10, y: -20, pasteAt: null },
      null,
    ])

    const selectedCanvas = mountCanvas([node('a')], [])
    expect(
      selectedCanvas
        .get('[data-test="canvas-select-header"]')
        .attributes('aria-pressed'),
    ).toBe('true')
    expect(selectedCanvas.get('.dt-canvas__stage').classes()).toContain(
      'dt-canvas__stage--selected',
    )
  })

  it('右键外围工作区唤出画布菜单且舞台外坐标不生成落点', async () => {
    const wrapper = mountCanvas([node('a')], ['a'])

    await wrapper
      .find('.dt-canvas')
      .trigger('contextmenu', { clientX: -12, clientY: -8 })

    expect(wrapper.emitted('canvas-menu')?.[0]).toEqual([
      { x: -12, y: -8, pasteAt: null },
      null,
    ])
  })

  it('右键未选中的节点：先单选它再上抛画布菜单的 client 坐标，不带粘贴落点', async () => {
    const wrapper = mountCanvas([node('a')])

    await wrapper
      .find('.dt-node__surface')
      .trigger('contextmenu', { clientX: 30, clientY: 40 })

    expect(wrapper.emitted('select')?.[0]).toEqual(['a', false])
    expect(wrapper.emitted('canvas-menu')?.[0]).toEqual([
      { x: 30, y: 40, pasteAt: null },
      'a',
    ])
  })

  it('右键空白处上抛菜单：节点 id 为空且带上命中层的粘贴落点', async () => {
    const wrapper = mountCanvas([node('a')])

    await wrapper
      .find('.dt-canvas__grid')
      .trigger('contextmenu', { clientX: 12, clientY: 8 })

    expect(wrapper.emitted('canvas-menu')?.[0]).toEqual([
      {
        x: 12,
        y: 8,
        pasteAt: {
          parentId: null,
          x: 12,
          y: 8,
          layer: { width: 1920, height: 1080 },
        },
      },
      null,
    ])
  })
})

describe('拖动', () => {
  it('拖动过程中连续抛出几何，松手那一下抛一次收尾', async () => {
    const wrapper = mountCanvas([node('a')], ['a'])

    await wrapper.find('.dt-node__surface').trigger('pointerdown', {
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    pointer('pointermove', 30, 0)
    pointer('pointerup', 30, 0)

    const changes = wrapper.emitted('change') ?? []
    expect(changes).toHaveLength(2)
    expect(changes[1]).toEqual(['a', { x: 40, y: 20, w: 100, h: 50 }, false])
  })

  it('拖动中出几何浮标显示实时位置，松手即收', async () => {
    const wrapper = mountCanvas([node('a')], ['a'])

    await wrapper.find('.dt-node__surface').trigger('pointerdown', {
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    pointer('pointermove', 30, 0)
    await nextTick()

    expect(wrapper.find('.dt-readout').text()).toBe('40, 20')

    pointer('pointerup', 30, 0)
    await nextTick()
    expect(wrapper.find('.dt-readout').exists()).toBe(false)
  })

  it('原地单击不闪浮标', async () => {
    const wrapper = mountCanvas([node('a')], ['a'])

    await wrapper.find('.dt-node__surface').trigger('pointerdown', {
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    pointer('pointermove', 0, 0)
    await nextTick()

    expect(wrapper.find('.dt-readout').exists()).toBe(false)
    pointer('pointerup', 0, 0)
  })

  it('钉位节点点得中却拖不动', async () => {
    const nodes = [
      node('h', { moduleType: 'pinned', x: 0, y: 0, w: 1920, h: 80 }),
    ]
    const wrapper = mountCanvas(nodes)

    await wrapper.find('.dt-node__surface').trigger('pointerdown', {
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    pointer('pointermove', 40, 40)
    pointer('pointerup', 40, 40)

    expect(wrapper.emitted('select')?.[0]).toEqual(['h', false])
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('卸载之后再动鼠标不再抛出几何变更', async () => {
    const wrapper = mountCanvas([node('a')], ['a'])
    await wrapper.find('.dt-node__surface').trigger('pointerdown', {
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    wrapper.unmount()

    pointer('pointermove', 90, 90)
    pointer('pointerup', 90, 90)

    expect(wrapper.emitted('change')).toBeUndefined()
  })
})

describe('框选与参考线', () => {
  it('空白处拖出框：与框相交的顶层节点整批选中', async () => {
    const wrapper = mountCanvas([node('a')])

    await wrapper.find('.dt-canvas__grid').trigger('pointerdown', {
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    pointer('pointermove', 200, 200)
    pointer('pointerup', 200, 200)

    expect(wrapper.emitted('marquee')?.[0]).toEqual([['a'], false])
  })

  it('拖到与兄弟对齐时画出参考线', async () => {
    const nodes = [node('a'), node('b', { x: 200, zIndex: 1 })]
    const wrapper = mountCanvas(nodes, ['a'])

    await wrapper.findAll('.dt-node__surface')[0]?.trigger('pointerdown', {
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    pointer('pointermove', 0, 3)
    await nextTick()

    expect(wrapper.findAll('.dt-guides line').length).toBeGreaterThan(0)
  })
})

describe('换父', () => {
  it('松手落进容器时抛换父，坐标换算成容器内的局部值', async () => {
    const nodes = [
      node('a'),
      node('box', {
        moduleType: 'box',
        x: 200,
        y: 200,
        w: 400,
        h: 300,
        zIndex: 1,
      }),
    ]
    const wrapper = mountCanvas(
      nodes,
      ['a'],
      normalizeSnapConfig({ mode: 'px', step: 10, guides: false }),
    )

    await wrapper.findAll('.dt-node__surface')[0]?.trigger('pointerdown', {
      button: 0,
      clientX: 0,
      clientY: 0,
    })
    pointer('pointermove', 300, 300)
    pointer('pointerup', 300, 300)

    expect(wrapper.emitted('drop-node')?.[0]).toEqual([
      'a',
      'box',
      { x: 100, y: 110, w: 100, h: 50 },
    ])
  })
})

describe('模块库拖放', () => {
  it('落在顶层：按落点吸附后上抛模块类型与坐标', async () => {
    const wrapper = mountCanvas([node('a')])

    await wrapper.find('.dt-canvas__stage').trigger('drop', {
      clientX: 104,
      clientY: 47,
      dataTransfer: {
        getData: (type: string) => (type === MODULE_DRAG_MIME ? 'demo' : ''),
      },
    })

    expect(wrapper.emitted('add-at')?.[0]).toEqual([
      'demo',
      { parentId: null, x: 100, y: 50 },
    ])
  })

  it('拖进来的不是模块就什么都不发', async () => {
    const wrapper = mountCanvas([node('a')])

    await wrapper.find('.dt-canvas__stage').trigger('drop', {
      clientX: 10,
      clientY: 10,
      dataTransfer: { getData: () => '' },
    })

    expect(wrapper.emitted('add-at')).toBeUndefined()
  })
})

describe('大屏级卡片外观', () => {
  // ⚠ 画布不套外观的话，右栏改了边框只有预览页看得见，用户读到的是「配了没生效」
  it('注入到画布上每一格的渲染根', () => {
    const wrapper = mountCanvas([node('a')], [], SNAP, { radius: 12 })

    expect(wrapper.get('.dt-module').attributes('style')).toContain(
      '--card-radius: 12px',
    )
  })

  it('一个键都没配时一格也不注入', () => {
    const wrapper = mountCanvas([node('a')])

    expect(wrapper.get('.dt-module').attributes('style')).toBeUndefined()
  })
})

describe('智能点选、分离操控框与锁定透传', () => {
  it('选中底层大模块时不抬升本体 z-index，避免遮住并锁死上层小模块', async () => {
    const bg = node('bg', { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 })
    const card = node('card', { x: 200, y: 120, w: 240, h: 140, zIndex: 2 })
    const wrapper = mountCanvas([bg, card], ['bg'])

    const boxes = wrapper.findAll('.dt-node')
    expect(boxes[0]?.attributes('style')).toContain('z-index: 0')
    expect(boxes[1]?.attributes('style')).toContain('z-index: 2')

    // 选中大底图后直接点击上层卡片，一次单击即可切到上层卡片
    await wrapper
      .findAll('.dt-node__surface')[1]
      ?.trigger('pointerdown', { button: 0, clientX: 260, clientY: 160 })
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['card', false])
  })

  it('重叠处原地再单击穿透到下一层，按住拖动则保持拖动当前层不误穿', async () => {
    const bg = node('bg', { x: 0, y: 0, w: 600, h: 400, zIndex: 0 })
    const top = node('top', { x: 100, y: 100, w: 200, h: 120, zIndex: 2 })
    const wrapper = mountCanvas([bg, top], ['top'])

    // 原地再单击未拖动 -> 松手穿透到 bg
    await wrapper
      .findAll('.dt-node__surface')[1]
      ?.trigger('pointerdown', { button: 0, clientX: 150, clientY: 140 })
    pointer('pointerup', 150, 140)
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['bg', false])

    // 按住拖动 -> 只触发几何变化，不穿透切层
    const selectCountBefore = wrapper.emitted('select')?.length ?? 0
    await wrapper
      .findAll('.dt-node__surface')[1]
      ?.trigger('pointerdown', { button: 0, clientX: 150, clientY: 140 })
    pointer('pointermove', 190, 140)
    pointer('pointerup', 190, 140)
    expect(wrapper.emitted('select')?.length ?? 0).toBe(selectCountBefore)
    expect(wrapper.emitted('change')?.at(-1)?.[0]).toBe('top')
  })

  it('锁定节点不挂抓取面、显示锁角标且框选自动跳过它', async () => {
    const lockedBg = node('bg', {
      x: 0,
      y: 0,
      w: 500,
      h: 400,
      zIndex: 0,
      configJson: { __locked: true },
    })
    const free = node('card', { x: 50, y: 50, w: 120, h: 80, zIndex: 1 })
    const wrapper = mountCanvas([lockedBg, free])

    expect(wrapper.findAll('.dt-node__surface')).toHaveLength(1)
    expect(wrapper.find('[data-test="node-lock-badge"]').exists()).toBe(true)

    await wrapper
      .find('.dt-canvas__grid')
      .trigger('pointerdown', { button: 0, clientX: 0, clientY: 0 })
    pointer('pointermove', 300, 300)
    pointer('pointerup', 300, 300)
    expect(wrapper.emitted('marquee')?.[0]).toEqual([['card'], false])
  })

  it('顶层分离框支持边框拖动、单手切层与一键锁定，且右键重叠处附带重叠图层列表', async () => {
    const bg = node('bg', { x: 0, y: 0, w: 600, h: 400, zIndex: 0 })
    const top = node('top', { x: 100, y: 100, w: 200, h: 120, zIndex: 2 })
    const wrapper = mountCanvas([bg, top], ['top'])

    // 从顶层操控框抓边框即可移动
    await wrapper
      .get('[data-test="edge-grab-top"]')
      .trigger('pointerdown', { button: 0, clientX: 150, clientY: 100 })
    pointer('pointermove', 170, 100)
    pointer('pointerup', 170, 100)
    expect(wrapper.emitted('change')?.at(-1)?.[0]).toBe('top')

    // 单手切层与锁定按钮
    await wrapper.get('[data-test="selection-cycle-overlap"]').trigger('click')
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['bg', false])

    await wrapper.get('[data-test="selection-toggle-lock"]').trigger('click')
    expect(wrapper.emitted('toggle-lock')?.[0]).toEqual(['top'])

    // 右键重叠处上抛 overlapping 列表
    await wrapper
      .findAll('.dt-node__surface')[1]
      ?.trigger('contextmenu', { clientX: 150, clientY: 140 })
    const menuPayload = wrapper.emitted('canvas-menu')?.at(-1)?.[0] as {
      overlapping?: Array<{ nodeId: string }>
    }
    expect(menuPayload?.overlapping?.map((item) => item.nodeId)).toEqual([
      'top',
      'bg',
    ])
  })
})
