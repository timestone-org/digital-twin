/**
 * @fileoverview 验证编辑器右键菜单的开合、动作委托、禁用状态判定以及锁定与重叠图层交互。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { designSize } from '@dt/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

import { useDashboardEditor } from '@/composables/useDashboardEditor'
import { __resetClipboard } from '@/features/dashboard/editorClipboard'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import { useEditorContextMenu } from '@/pages/DashboardEditor/scripts/useEditorContextMenu'

// 演示模块清单样例
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  chrome: 'bare',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [],
  preview: { config: {} },
  component: () => Promise.resolve({ default: { template: '<i />' } }),
}

/** 返回测试演示模块清单。 */
const getManifest = (): ModuleManifest => MANIFEST
// 默认画布设计尺寸
const DESIGN = designSize(1920, 1080)

/**
 * 构造测试用大屏节点数据。
 * @param id 节点标识
 * @param over 需要覆盖的节点字段
 */
function node(id: string, over: Partial<DashboardNodePayload> = {}) {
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

/**
 * 初始化右键菜单及其依赖动作的测试上下文。
 * @param nodes 初始画布节点列表
 */
function setup(nodes: DashboardNodePayload[] = [node('a'), node('b')]) {
  const editor = useDashboardEditor(getManifest)
  editor.reset(nodes)
  const shared = { editor, getManifest, dashboardId: () => 'd1' }
  const actions = createEditorActions({ ...shared, design: () => DESIGN })
  const arrange = createArrangeActions({
    ...shared,
    design: () => DESIGN,
    steps: () => ({ x: 10, y: 10 }),
    chrome: {
      rules: computed(() => []),
      setInteractions: vi.fn(),
      setSnap: vi.fn(),
      setGrid: vi.fn(),
    },
    notify: vi.fn(),
  })
  const centerOn = vi.fn()
  const removeSelected = vi.fn()
  const zoom = ref<CanvasZoom>(1)
  const openSubEditor = vi.fn()
  const toggleLock = vi.fn()
  const selectOverlap = vi.fn()
  const menu = useEditorContextMenu({
    editor,
    actions,
    arrange,
    getManifest: () => undefined,
    openSubEditor,
    centerOn,
    removeSelected,
    toggleLock,
    selectOverlap,
    zoom,
  })
  return {
    editor,
    arrange,
    menu,
    centerOn,
    removeSelected,
    zoom,
    openSubEditor,
    toggleLock,
    selectOverlap,
  }
}

/**
 * 模拟在指定节点或画布空白处打开右键菜单。
 * @param ctx 测试上下文
 * @param nodeId 目标节点标识，为空表示空白处
 */
function openOn(
  ctx: ReturnType<typeof setup>,
  nodeId: string | null,
): ReturnType<typeof setup> {
  if (nodeId !== null) ctx.editor.select(nodeId)
  ctx.menu.open({ x: 30, y: 40 }, nodeId)
  return ctx
}

beforeEach(() => {
  __resetClipboard()
})

/** 验证右键菜单打开、关闭与执行后收起状态。 */
describe('开合', () => {
  /** 验证菜单初始为空且打开时记录落点与目标节点。 */
  it('没开时状态为空，开了带上落点与目标节点', () => {
    const ctx = setup()
    expect(ctx.menu.state.value).toBeNull()

    openOn(ctx, 'a')

    expect(ctx.menu.state.value?.at).toEqual({ x: 30, y: 40 })
    expect(ctx.menu.state.value?.nodeId).toBe('a')
  })

  /** 验证调用关闭后菜单状态清空。 */
  it('close 收起', () => {
    const ctx = openOn(setup(), 'a')
    ctx.menu.close()
    expect(ctx.menu.state.value).toBeNull()
  })

  /** 验证执行菜单动作后自动关闭菜单。 */
  it('执行一项之后立刻收起', () => {
    const ctx = openOn(setup(), 'a')
    ctx.menu.run('front')
    expect(ctx.menu.state.value).toBeNull()
  })
})

/** 验证各菜单项均委托至既有动作出口。 */
describe('每一项落到既有动作上', () => {
  /** 验证置顶与置底委托排布动作层序接口。 */
  it('置顶 / 置底走排布动作的层序出口', () => {
    const ctx = openOn(setup(), 'a')
    const front = vi.spyOn(ctx.arrange, 'bringSelectedToFront')
    const back = vi.spyOn(ctx.arrange, 'sendSelectedToBack')

    ctx.menu.run('front')
    openOn(ctx, 'a')
    ctx.menu.run('back')

    expect(front).toHaveBeenCalledTimes(1)
    expect(back).toHaveBeenCalledTimes(1)
  })

  /** 验证定位节点调用画布居中且不修改文档。 */
  it('定位到此节点把落点节点交给画布，不改文档', () => {
    const ctx = openOn(setup(), 'a')

    ctx.menu.run('center')

    expect(ctx.centerOn).toHaveBeenCalledWith('a')
    expect(ctx.editor.isDirty.value).toBe(false)
  })

  /** 验证复制与粘贴经剪贴板新增节点。 */
  it('复制写剪贴板，粘贴据此长出新节点', () => {
    const ctx = openOn(setup(), 'a')
    ctx.menu.run('copy')

    openOn(ctx, null)
    ctx.menu.run('paste')

    expect(ctx.editor.nodes.value).toHaveLength(3)
  })

  /** 验证再制委托排布动作且不影响剪贴板。 */
  it('再制走排布动作的再制出口，不动剪贴板', () => {
    const ctx = openOn(setup(), 'a')
    const duplicate = vi.spyOn(ctx.arrange, 'duplicateSelected')

    ctx.menu.run('duplicate')

    expect(duplicate).toHaveBeenCalledTimes(1)
    expect(ctx.editor.nodes.value).toHaveLength(3)
    expect(ctx.arrange.canPaste()).toBe(false)
  })

  /** 验证空白处粘贴将节点包围盒左上角置于指定落点。 */
  it('空白处菜单的粘贴带落点：包围盒左上角落在指的那个点上，不吃序号偏移', () => {
    const ctx = openOn(setup(), 'a')
    ctx.menu.run('copy')

    ctx.menu.open(
      {
        x: 30,
        y: 40,
        pasteAt: { parentId: null, x: 300, y: 400, layer: DESIGN },
      },
      null,
    )
    ctx.menu.run('paste')

    const pasted = ctx.editor.nodes.value.find(
      (item) => item.id !== 'a' && item.id !== 'b',
    )
    expect(pasted).toMatchObject({ parentId: null, x: 300, y: 400 })
  })

  /** 验证删除委托带确认流程的回调而不直接删除节点。 */
  it('删除走带确认弹窗的那个出口，不直接改文档', () => {
    const ctx = openOn(setup(), 'a')

    ctx.menu.run('remove')

    expect(ctx.removeSelected).toHaveBeenCalledTimes(1)
    expect(ctx.editor.nodes.value).toHaveLength(2)
  })

  /** 验证隐藏操作仅更新当前落点节点可见性。 */
  it('隐藏本节点只改落点那一个', () => {
    const ctx = openOn(setup(), 'a')

    ctx.menu.run('hide')

    expect(
      ctx.editor.nodes.value.find((item) => item.id === 'a')?.isVisible,
    ).toBe(false)
    expect(
      ctx.editor.nodes.value.find((item) => item.id === 'b')?.isVisible,
    ).toBe(true)
  })

  /** 验证全选选中全部顶层节点。 */
  it('全选选中全部顶层节点', () => {
    const ctx = openOn(setup(), null)

    ctx.menu.run('select-all')

    expect([...ctx.editor.selectedIds.value]).toEqual(['a', 'b'])
  })

  /** 验证适应窗口将缩放状态重置为空。 */
  it('适应窗口把缩放档位交还给画布', () => {
    const ctx = openOn(setup(), null)

    ctx.menu.run('fit')

    expect(ctx.zoom.value).toBeNull()
  })

  /** 验证选中画布清空节点选中并关闭菜单。 */
  it('节点菜单里的选中画布清空节点选中并收起菜单', () => {
    const ctx = openOn(setup(), 'a')
    expect([...ctx.editor.selectedIds.value]).toEqual(['a'])

    ctx.menu.run('select-canvas')

    expect([...ctx.editor.selectedIds.value]).toEqual([])
    expect(ctx.menu.state.value).toBeNull()
  })
})

/** 验证菜单项禁用状态与文案反映实时状态。 */
describe('置灰读的是真实状态', () => {
  /**
   * 查找当前打开菜单中的指定动作项。
   * @param ctx 测试上下文
   * @param action 目标动作标识
   */
  function entryOf(ctx: ReturnType<typeof setup>, action: string) {
    return (ctx.menu.state.value?.groups ?? [])
      .flatMap((group) => group.items)
      .find((item) => item.action === action)
  }

  /** 验证粘贴项在剪贴板为空时禁用、复制后启用。 */
  it('剪贴板空时粘贴置灰，复制过之后可点', () => {
    const ctx = openOn(setup(), null)
    expect(entryOf(ctx, 'paste')?.disabled).toBe(true)

    openOn(ctx, 'a')
    ctx.menu.run('copy')
    openOn(ctx, null)

    expect(entryOf(ctx, 'paste')?.disabled).toBe(false)
  })

  /** 验证无节点时全选项禁用。 */
  it('一个节点都没有时全选置灰', () => {
    const ctx = openOn(setup([]), null)
    expect(entryOf(ctx, 'select-all')?.disabled).toBe(true)
  })

  /** 验证已处于适应窗口时适应窗口项禁用。 */
  it('已经在适应窗口档时适应窗口置灰', () => {
    const ctx = setup()
    ctx.zoom.value = null
    openOn(ctx, null)
    expect(entryOf(ctx, 'fit')?.disabled).toBe(true)
  })

  /** 验证隐藏节点菜单显示恢复文案且可切换显示。 */
  it('节点已隐藏时给「显示本节点」，点下去把它显示回来', () => {
    const ctx = openOn(setup([node('a', { isVisible: false })]), 'a')
    const entry = entryOf(ctx, 'hide')
    expect(entry?.label).toBe('显示本节点')
    expect(entry?.disabled).toBe(false)

    ctx.menu.run('hide')

    expect(
      ctx.editor.nodes.value.find((item) => item.id === 'a')?.isVisible,
    ).toBe(true)
  })
})

/** 验证自定义卡片菜单入口行为。 */
describe('自定义卡片', () => {
  /** 验证触发自定义卡片将落点节点交给子编辑器入口。 */
  it('点它把落点节点交给子编辑器入口', () => {
    const ctx = openOn(setup(), 'a')

    ctx.menu.run('customize')

    expect(ctx.openSubEditor).toHaveBeenCalledWith('a')
  })

  /** 验证空白处菜单不触发子编辑器入口。 */
  it('空白处右键点不到它，也不会拿空落点去开', () => {
    const ctx = openOn(setup(), null)

    ctx.menu.run('customize')

    expect(ctx.openSubEditor).not.toHaveBeenCalled()
  })
})

/** 验证节点锁定切换与重叠图层选取行为。 */
describe('锁定与重叠图层选择', () => {
  /** 验证锁定动作调用回调并在选取重叠图层后收起菜单。 */
  it('执行 toggle-lock 调锁定出口，pickOverlap 选层后立即收起菜单', () => {
    const ctx = openOn(
      setup([node('a', { configJson: { __locked: true } })]),
      'a',
    )
    const lockItem = ctx.menu.state.value?.groups
      .flatMap((group) => group.items)
      .find((item) => item.action === 'toggle-lock')
    expect(lockItem?.label).toBe('解锁本节点')

    ctx.menu.run('toggle-lock')
    expect(ctx.toggleLock).toHaveBeenCalledWith('a')
    expect(ctx.menu.state.value).toBeNull()

    ctx.menu.open(
      {
        x: 10,
        y: 20,
        overlapping: [
          { nodeId: 'a', label: '底层', isSelected: false, isLocked: true },
        ],
      },
      null,
    )
    expect(ctx.menu.state.value?.overlapping).toHaveLength(1)
    ctx.menu.pickOverlap('a')
    expect(ctx.selectOverlap).toHaveBeenCalledWith('a')
    expect(ctx.menu.state.value).toBeNull()
  })
})
