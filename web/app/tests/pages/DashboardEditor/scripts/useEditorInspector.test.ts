/** @fileoverview 验证编辑器属性检查器的外观预设应用、改名与层序动作接线。 */
import { describe, expect, it, vi } from 'vitest'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { computed, shallowRef } from 'vue'

import { useDashboardEditor } from '@/composables/useDashboardEditor'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createEditorInspector } from '@/pages/DashboardEditor/scripts/useEditorInspector'
import type {
  EditorMeta,
  EditorMetaDraft,
} from '@/pages/DashboardEditor/scripts/useEditorMeta'
import type { EditorSurface } from '@/pages/DashboardEditor/scripts/useEditorSurface'

// 演示卡片模块清单
const CARD: ModuleManifest = {
  type: 'demo-card',
  displayName: '演示卡片',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}
const CHART: ModuleManifest = { ...CARD, type: 'demo-chart' } // 演示图表模块清单

/**
 * 按类型查找演示模块清单。
 * @param moduleType 目标模块类型标识
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === CARD.type) return CARD
  return moduleType === CHART.type ? CHART : undefined
}

/**
 * 构造测试用大屏节点载荷。
 * @param id 节点标识
 * @param over 需要覆盖的节点字段
 */
function node(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: CARD.type,
    x: 0,
    y: 0,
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

/** 构造画布表面动作监视对象。 */
function surfaceSpy(): EditorSurface {
  return {
    onSelect: vi.fn(),
    onMarquee: vi.fn(),
    onChangeBatch: vi.fn(),
    onDropNode: vi.fn(),
    onAddAt: vi.fn(),
    onRename: vi.fn(),
    onToggleLock: vi.fn(),
    onSelectOverlap: vi.fn(),
    onMove: vi.fn(),
    onFront: vi.fn(),
    onBack: vi.fn(),
    onForward: vi.fn(),
    onBackward: vi.fn(),
  }
}

/** 构造编辑器元数据桩对象。 */
function metaStub(): EditorMeta {
  return {
    draft: shallowRef<EditorMetaDraft | null>(null),
    isDirty: computed(() => false),
    setField: vi.fn(),
    setChromeSection: vi.fn(),
    setTheme: vi.fn(),
    setThemeJson: vi.fn(),
    toPatch: () => null,
    acceptSaved: vi.fn(),
    reset: vi.fn(),
  }
}

/**
 * 初始化属性检查器测试环境。
 * @param nodes 初始节点列表
 */
function setup(nodes: DashboardNodePayload[]) {
  const editor = useDashboardEditor(getManifest)
  editor.reset(nodes)
  const actions = createEditorActions({
    editor,
    dashboardId: () => 'd1',
    getManifest,
    design: () => ({ width: 1920, height: 1080 }),
  })
  const surface = surfaceSpy()
  const centerOn = vi.fn()
  const inspector = createEditorInspector({
    editor,
    actions,
    surface,
    meta: metaStub(),
    centerOn,
  })
  return { editor, inspector, surface, centerOn }
}

const PRESET = { id: 'dark', label: '深色', config: { accent: '#000' } } // 测试外观预设

/** 验证外观预设在单选、同类型多选与混合多选场景下的应用行为。 */
describe('外观预设', () => {
  /** 验证单选应用预设时仅覆盖预设包含的键。 */
  it('单选浅合并：预设没提到的键原样保留', () => {
    const { editor, inspector } = setup([
      node('a', { configJson: { title: '标', accent: '#fff' } }),
    ])
    editor.select('a')

    inspector.applyPreset(PRESET)

    expect(editor.nodes.value[0]?.configJson).toEqual({
      title: '标',
      accent: '#000',
    })
  })

  /** 验证同类型多选时各节点分别保留自身原有配置并合并预设。 */
  it('多选同类型：全体各自浅合并，每个节点合的是自己的 configJson', () => {
    const { editor, inspector } = setup([
      node('a', { configJson: { title: '甲' } }),
      node('b', { configJson: { title: '乙', pad: 4 } }),
    ])
    editor.setSelection(['a', 'b'])

    inspector.applyPreset(PRESET)

    expect(editor.nodes.value[0]?.configJson).toEqual({
      title: '甲',
      accent: '#000',
    })
    expect(editor.nodes.value[1]?.configJson).toEqual({
      title: '乙',
      pad: 4,
      accent: '#000',
    })
  })

  /** 验证多选应用预设可通过一步撤销全部回退。 */
  it('多选批量是一次 apply 一步撤销', () => {
    const { editor, inspector } = setup([node('a'), node('b')])
    editor.setSelection(['a', 'b'])

    inspector.applyPreset(PRESET)
    editor.undo()

    expect(editor.nodes.value[0]?.configJson).toEqual({})
    expect(editor.nodes.value[1]?.configJson).toEqual({})
  })

  /** 验证混合类型多选时仅向主选中节点应用预设。 */
  it('混合类型多选退回只写主选中（选中集末位）', () => {
    const { editor, inspector } = setup([
      node('a'),
      node('b', { moduleType: CHART.type }),
    ])
    editor.setSelection(['a', 'b'])

    inspector.applyPreset(PRESET)

    expect(editor.nodes.value.find((n) => n.id === 'a')?.configJson).toEqual({})
    expect(editor.nodes.value.find((n) => n.id === 'b')?.configJson).toEqual({
      accent: '#000',
    })
  })

  /** 验证无选中节点时应用预设不产生改动。 */
  it('没选中时什么也不做', () => {
    const { editor, inspector } = setup([node('a')])

    inspector.applyPreset(PRESET)

    expect(editor.isDirty.value).toBe(false)
  })
})

/** 验证检查器的节点改名、居中与层序操作委派。 */
describe('改名与层序接线', () => {
  /** 验证改名与置顶操作委派给表面动作，居中委派给视口。 */
  it('改名与层序落到画布动作出口，居中交给视口', () => {
    const { editor, inspector, surface, centerOn } = setup([node('a')])
    editor.select('a')

    inspector.rename('新名')
    inspector.order('front')
    inspector.order('center')

    expect(surface.onRename).toHaveBeenCalledWith('a', '新名')
    expect(surface.onFront).toHaveBeenCalledWith('a')
    expect(centerOn).toHaveBeenCalledWith('a')
  })

  /** 验证置底、上移与下移操作各自调用对应出口。 */
  it('四个层序档各走各的出口', () => {
    const { editor, inspector, surface } = setup([node('a')])
    editor.select('a')

    inspector.order('back')
    inspector.order('forward')
    inspector.order('backward')

    expect(surface.onBack).toHaveBeenCalledWith('a')
    expect(surface.onForward).toHaveBeenCalledWith('a')
    expect(surface.onBackward).toHaveBeenCalledWith('a')
  })
})
