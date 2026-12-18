/**
 * @fileoverview 契约：顶层分离操控覆盖层独立渲染选中框、8 向手柄、4 边抓取区、
 * 微型操控胶囊（移动把手/单手切层/锁定）与悬停/Alt 透视标签；多选与锁定时自动收敛控件。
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

function getManifest(): ModuleManifest {
  return MANIFEST
}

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

describe('CanvasSelectionOverlay', () => {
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
