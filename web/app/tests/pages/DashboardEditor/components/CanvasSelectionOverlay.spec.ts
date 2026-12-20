/**
 * @fileoverview 验证画布分离选中覆盖层的手柄、边抓手、顶部操控胶囊、
 * 锁定节点控件收敛以及悬停透视预览标签渲染契约。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import { layoutFrames } from '@/features/dashboard/editorLayout'
import CanvasSelectionOverlay from '@/pages/DashboardEditor/components/CanvasSelectionOverlay.vue'
import { buildPlacements } from '@/pages/DashboardEditor/scripts/canvasLayers'
import type { HoverPreview } from '@/pages/DashboardEditor/scripts/canvasPicking'
import type { SelectedOverlayItem } from '@/pages/DashboardEditor/scripts/canvasWiring'

enableAutoUnmount(afterEach)

// 测试用演示模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '指标卡',
  category: '演示',
  chrome: 'bare',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [],
  preview: { config: {} },
  component: () => Promise.resolve({ default: { template: '<i />' } }),
}

/** 返回测试用默认模块清单。 */
function getManifest(): ModuleManifest {
  return MANIFEST
}

/**
 * 根据节点参数构建画布落位对象。
 * @param id 节点标识
 * @param over 需要覆盖的节点字段
 */
function makePlacement(id: string, over: Partial<DashboardNodePayload> = {}) {
  const item: DashboardNodePayload = {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 100,
    y: 80,
    w: 240,
    h: 120,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...over,
  }
  const frames = layoutFrames([item], getManifest).frames
  const placed = buildPlacements({
    nodes: [item],
    frames,
    design: { width: 1920, height: 1080 },
    getManifest,
  })[0]
  if (placed === undefined) throw new Error('未能生成节点落位')
  return placed
}

/**
 * 构造覆盖层选中项测试数据。
 * @param over 需要覆盖的选中项字段
 */
function overlayItem(
  over: Partial<SelectedOverlayItem> = {},
): SelectedOverlayItem {
  return {
    placement: makePlacement('n1'),
    label: '实时功率',
    isLocked: false,
    isOccluded: false,
    pinnedEdge: null,
    overlap: null,
    ...over,
  }
}

/** 验证分离操控覆盖层的交互控件与透视预览。 */
describe('CanvasSelectionOverlay', () => {
  /** 验证单选未锁定节点渲染完整手柄、边抓手与胶囊并转发交互事件。 */
  it('单选未锁定节点出 8 向手柄、4 条边抓手与顶部操控胶囊，并正确抛拖动/缩放/切层/锁定事件', async () => {
    const item = overlayItem({
      isOccluded: true,
      overlap: { index: 0, total: 3, nextNodeId: 'n2' },
    })
    const wrapper = mount(CanvasSelectionOverlay, {
      props: {
        overlays: [item],
        hoverPreview: null,
        getManifest,
        hasHandles: true,
        scale: 0.5,
      },
    })

    expect(wrapper.find('[data-test="selection-box"]').classes()).toContain(
      'dt-sel-box--occluded',
    )
    expect(wrapper.findAll('.dt-node__handle')).toHaveLength(8)
    expect(wrapper.findAll('.dt-sel-box__edge')).toHaveLength(4)

    await wrapper
      .get('[data-test="edge-grab-top"]')
      .trigger('pointerdown', { button: 0 })
    await wrapper
      .get('[data-test="selection-drag-grip"]')
      .trigger('pointerdown', { button: 0 })
    expect(wrapper.emitted('drag')).toHaveLength(2)

    await wrapper
      .get('[data-test="handle-se"]')
      .trigger('pointerdown', { button: 0 })
    expect(wrapper.emitted('resize')?.[0]?.[1]).toEqual({ x: 1, y: 1 })

    await wrapper.get('[data-test="selection-cycle-overlap"]').trigger('click')
    expect(wrapper.emitted('cycle-overlap')?.[0]).toEqual(['n2'])

    await wrapper.get('[data-test="selection-toggle-lock"]').trigger('click')
    expect(wrapper.emitted('toggle-lock')?.[0]).toEqual(['n1'])
  })

  /** 验证锁定节点隐藏缩放与边抓手但保留解锁操作。 */
  it('锁定节点不出手柄与边抓手，仍保留顶部解锁入口', async () => {
    const item = overlayItem({ isLocked: true })
    const wrapper = mount(CanvasSelectionOverlay, {
      props: {
        overlays: [item],
        hoverPreview: null,
        getManifest,
        hasHandles: true,
        scale: 1,
      },
    })

    expect(wrapper.findAll('.dt-node__handle')).toHaveLength(0)
    expect(wrapper.findAll('.dt-sel-box__edge')).toHaveLength(0)
    await wrapper
      .get('[data-test="selection-drag-grip"]')
      .trigger('pointerdown', { button: 0 })
    expect(wrapper.emitted('drag')).toBeUndefined()

    await wrapper.get('[data-test="selection-toggle-lock"]').trigger('click')
    expect(wrapper.emitted('toggle-lock')?.[0]).toEqual(['n1'])
  })

  /** 验证透视预览框展示模块名称、透视标识与叠层序号。 */
  it('悬停与 Alt X-Ray 透视预览渲染正确名称、透视标识与叠层计数', () => {
    const preview: HoverPreview = {
      placement: makePlacement('bg', { x: 0, y: 0, w: 600, h: 400 }),
      index: 1,
      total: 3,
      isXray: true,
    }
    const wrapper = mount(CanvasSelectionOverlay, {
      props: {
        overlays: [],
        hoverPreview: preview,
        getManifest,
        hasHandles: false,
        scale: 1,
      },
    })

    const box = wrapper.get('[data-test="canvas-hover-preview"]')
    expect(box.classes()).toContain('dt-sel-hover--xray')
    expect(box.text()).toContain('透视')
    expect(box.text()).toContain('指标卡')
    expect(box.text()).toContain('2/3')
  })
})
