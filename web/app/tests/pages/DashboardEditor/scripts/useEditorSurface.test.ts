/** @fileoverview 验证大屏画布与图层树事件接线的选中、落位、改名、层序及锁定交互。 */
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import type { ArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import type { EditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createEditorSurface } from '@/pages/DashboardEditor/scripts/useEditorSurface'

/**
 * 构造测试用大屏节点载荷。
 * @param id 节点标识
 * @param zIndex 节点层序
 */
function makeNode(id: string, zIndex: number): DashboardNodePayload {
  return {
    id,
    dashboardId: 'dash-1',
    parentId: null,
    clientKey: null,
    moduleType: 'kpi-card',
    x: 0,
    y: 0,
    w: 200,
    h: 100,
    zIndex,
    isVisible: true,
    configJson: {},
    bindings: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

/** 验证画布表面事件处理器与编辑器动作的接线行为。 */
describe('createEditorSurface', () => {
  /**
   * 构造带监视函数的画布事件处理上下文。
   * @param addAllowed 模拟添加节点是否允许
   */
  function setup(addAllowed = true) {
    const nodes = ref<DashboardNodePayload[]>([
      makeNode('n1', 1),
      makeNode('n2', 2),
    ])
    const selectedIds = ref<readonly string[]>(['n1'])
    const select = vi.fn()
    const toggleSelect = vi.fn()
    const setSelection = vi.fn()
    const apply = vi.fn(
      (fn: (list: DashboardNodePayload[]) => DashboardNodePayload[]) => {
        nodes.value = fn(nodes.value)
      },
    )
    const changeGeometryBatch = vi.fn()
    const moveNode = vi.fn()
    const addModuleAt = vi.fn(() => addAllowed)
    const onRejected = vi.fn()
    const manifest = { type: 'kpi-card' } as ModuleManifest

    const surface = createEditorSurface({
      editor: {
        nodes,
        selectedIds,
        select,
        toggleSelect,
        setSelection,
        apply,
      } as unknown as DashboardEditor,
      actions: { addModuleAt } as unknown as EditorActions,
      arrange: {
        changeGeometryBatch,
        moveNode,
      } as unknown as ArrangeActions,
      getManifest: (type) => (type === 'kpi-card' ? manifest : undefined),
      onRejected,
    })
    return {
      nodes,
      surface,
      select,
      toggleSelect,
      setSelection,
      apply,
      changeGeometryBatch,
      moveNode,
      addModuleAt,
      onRejected,
      manifest,
    }
  }

  /** 验证选中、框选、批量几何变更与跨层拖放正确委派。 */
  it('画布选中、框选、批量几何与跨层拖放正确委派', () => {
    const ctx = setup()
    ctx.surface.onSelect(null, false)
    expect(ctx.select).toHaveBeenCalledWith(null)
    ctx.surface.onSelect('n2', false)
    expect(ctx.select).toHaveBeenCalledWith('n2')
    ctx.surface.onSelect('n2', true)
    expect(ctx.toggleSelect).toHaveBeenCalledWith('n2')

    ctx.surface.onMarquee(['n2'], false)
    expect(ctx.setSelection).toHaveBeenLastCalledWith(['n2'])
    ctx.surface.onMarquee(['n2'], true)
    expect(ctx.setSelection).toHaveBeenLastCalledWith(['n1', 'n2'])

    const batch = new Map([['n1', { x: 10, y: 20, w: 300, h: 150 }]])
    ctx.surface.onChangeBatch(batch, true)
    expect(ctx.changeGeometryBatch).toHaveBeenCalledWith(batch, true)

    ctx.surface.onDropNode('n1', null, { x: 50, y: 60, w: 200, h: 100 })
    expect(ctx.apply).toHaveBeenCalledTimes(1)
    expect(ctx.nodes.value.find((n) => n.id === 'n1')).toMatchObject({
      x: 50,
      y: 60,
    })
  })

  /** 验证新增节点、单例拦截、改名、换父及层序调整行为。 */
  it('图层树新增、单例拦截、改名、换父与四向层序正确执行', () => {
    const rejected = setup(false)
    rejected.surface.onAddAt('unknown', { parentId: null, x: 0, y: 0 })
    expect(rejected.addModuleAt).not.toHaveBeenCalled()

    rejected.surface.onAddAt('kpi-card', { parentId: null, x: 10, y: 20 })
    expect(rejected.onRejected).toHaveBeenCalledWith(
      '每张大屏最多添加一个此类固定位置模块',
    )

    const ctx = setup(true)
    ctx.surface.onAddAt('kpi-card', { parentId: null, x: 10, y: 20 })
    expect(ctx.onRejected).not.toHaveBeenCalled()

    ctx.surface.onRename('missing', '标题')
    ctx.surface.onRename('n1', '能耗卡片')
    expect(ctx.nodes.value.find((n) => n.id === 'n1')?.configJson).toEqual({
      __label: '能耗卡片',
    })

    ctx.surface.onMove('n1', null, 1)
    expect(ctx.moveNode).toHaveBeenCalledWith('n1', null, 1)

    ctx.surface.onFront('n1')
    ctx.surface.onBack('n1')
    ctx.surface.onForward('n1')
    ctx.surface.onBackward('n2')
    expect(ctx.apply).toHaveBeenCalledTimes(5)
  })

  /** 验证切换锁定状态与重叠选中解锁节点的行为。 */
  it('锁定节点写入 __locked 并自动移出选中集，重叠选中自动解锁节点及锁定祖先', () => {
    const ctx = setup()
    ctx.surface.onToggleLock('n1')
    expect(ctx.nodes.value.find((n) => n.id === 'n1')?.configJson).toEqual({
      __locked: true,
    })
    expect(ctx.setSelection).toHaveBeenCalledWith([])

    ctx.surface.onSelectOverlap('n1')
    expect(ctx.nodes.value.find((n) => n.id === 'n1')?.configJson).toEqual({})
    expect(ctx.select).toHaveBeenCalledWith('n1')

    ctx.surface.onToggleLock('missing')
  })
})
