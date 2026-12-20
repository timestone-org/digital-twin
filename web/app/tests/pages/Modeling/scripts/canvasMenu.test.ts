/** @fileoverview 验证画布右键菜单的开合、选中同步、动作派发与修饰键文案。 */
import type { ModelingGraph } from '@dt/contracts'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import type { MenuAction } from '@/pages/Modeling/Canvas/scripts/menuItems'
import { useCanvasSelection } from '@/pages/Modeling/Canvas/scripts/useCanvasSelection'
import {
  modLabel,
  useCanvasMenu,
} from '@/pages/Modeling/Canvas/scripts/useCanvasMenu'

// 测试用示例流程图
const GRAPH: ModelingGraph = {
  format_version: '1',
  nodes: [
    {
      id: 'n1',
      operator: 'op',
      alias: '',
      position: { left: 0, top: 0 },
      config: {},
    },
  ],
  edges: [
    { id: 'e1', from_node: 'x', from_port: 'o', to_node: 'n1', to_port: 'i' },
  ],
}

/**
 * 构造右键菜单测试环境与动作模拟对象。
 * @param selected 初始选中的节点标识列表
 */
function setup(selected: string[] = []) {
  const actions = {
    align: vi.fn(),
    spread: vi.fn(),
    autoLayout: vi.fn(),
    nudge: vi.fn(),
    copy: vi.fn(),
    paste: vi.fn(),
    duplicate: vi.fn(),
    removeSelected: vi.fn(),
    removeEdge: vi.fn(),
    disconnect: vi.fn(),
    selectAll: vi.fn(),
    fit: vi.fn(),
    canPaste: vi.fn(() => true),
  }
  const onRename = vi.fn()
  const onOpenConfig = vi.fn()
  const onOpenResult = vi.fn()
  const selection = useCanvasSelection()
  selection.selectNodes(selected)
  const menu = useCanvasMenu({
    actions,
    selection,
    graph: ref(GRAPH),
    isReadonly: () => false,
    hasResult: () => true,
    onRename,
    onOpenConfig,
    onOpenResult,
  })
  return { menu, actions, selection, onRename, onOpenConfig, onOpenResult }
}

/**
 * 打开节点菜单并执行指定菜单动作。
 * @param action 要执行的菜单动作标识
 * @param selected 初始选中的节点标识列表
 */
function pick(action: MenuAction, selected: string[] = []) {
  const bench = setup(selected)
  bench.menu.open({ x: 10, y: 10 }, { nodeId: 'n1', edgeId: null })
  bench.menu.run(action)
  return bench
}

/** 验证右键菜单开启、关闭与选中同步行为。 */
describe('开合', () => {
  /** 验证打开菜单时记录坐标并生成菜单分组。 */
  it('开的时候把条目算好', () => {
    const bench = setup()

    bench.menu.open({ x: 10, y: 20 }, { nodeId: 'n1', edgeId: null })

    expect(bench.menu.menu.value?.at).toEqual({ x: 10, y: 20 })
    expect(bench.menu.menu.value?.groups.length).toBeGreaterThan(0)
  })

  /** 验证右键未选中节点时切换选中目标为该节点。 */
  it('右键一张没选中的卡片，选中改成它', () => {
    const bench = setup(['n2'])

    bench.menu.open({ x: 0, y: 0 }, { nodeId: 'n1', edgeId: null })

    expect(bench.selection.selectedNodeIds.value).toEqual(['n1'])
  })

  /** 验证右键已选中节点时保持原有选中集合。 */
  it('右键落在选中的那几张之一上，整份选中不变', () => {
    const bench = setup(['n1', 'n2'])

    bench.menu.open({ x: 0, y: 0 }, { nodeId: 'n1', edgeId: null })

    expect(bench.selection.selectedNodeIds.value).toEqual(['n1', 'n2'])
  })

  /** 验证关闭菜单后菜单状态清空。 */
  it('收起之后不再渲染', () => {
    const bench = setup()
    bench.menu.open({ x: 0, y: 0 }, { nodeId: null, edgeId: null })

    bench.menu.close()

    expect(bench.menu.menu.value).toBeNull()
  })

  /** 验证执行菜单动作前先收起菜单。 */
  it('点中一项先收起再执行', () => {
    const bench = pick('config')

    expect(bench.menu.menu.value).toBeNull()
    expect(bench.onOpenConfig).toHaveBeenCalledWith('n1')
  })
})

/** 验证全部菜单动作正确派发至对应处理器。 */
describe('每一项都接得上一个动作', () => {
  /** 验证对齐与分布菜单项派发至对应画布动作。 */
  it('对齐与分布', () => {
    expect(pick('align:left', ['n1', 'n2']).actions.align).toHaveBeenCalledWith(
      'left',
    )
    expect(pick('spread:y', ['n1', 'n2']).actions.spread).toHaveBeenCalledWith(
      'y',
    )
  })

  /** 验证节点操作菜单项派发至对应回调与动作。 */
  it('节点上的那几项', () => {
    expect(pick('result').onOpenResult).toHaveBeenCalledWith('n1')
    expect(pick('rename').onRename).toHaveBeenCalledWith('n1')
    expect(pick('disconnect').actions.disconnect).toHaveBeenCalledWith('n1')
  })

  /** 验证剪贴板与全局操作菜单项正确派发。 */
  it('剪贴板与整体那几项', () => {
    expect(pick('copy').actions.copy).toHaveBeenCalled()
    expect(pick('paste').actions.paste).toHaveBeenCalled()
    expect(pick('duplicate').actions.duplicate).toHaveBeenCalled()
    expect(pick('select-all').actions.selectAll).toHaveBeenCalled()
    expect(pick('auto-layout').actions.autoLayout).toHaveBeenCalled()
    expect(pick('fit').actions.fit).toHaveBeenCalled()
  })

  /** 验证在节点上触发删除时删除整个选中集合。 */
  it('落在节点上时删的是整份选中', () => {
    expect(pick('remove').actions.removeSelected).toHaveBeenCalled()
  })

  /** 验证在连线上触发删除时仅删除目标连线。 */
  it('落在线上时删的是那条线', () => {
    const bench = setup()
    bench.menu.open({ x: 0, y: 0 }, { nodeId: null, edgeId: 'e1' })

    bench.menu.run('remove')

    expect(bench.actions.removeEdge).toHaveBeenCalledWith('e1')
    expect(bench.actions.removeSelected).not.toHaveBeenCalled()
  })
})

/** 验证不同平台下的修饰键显示文本。 */
describe('修饰键的显示名', () => {
  /** 验证 macOS 显示符号而其他平台显示 Ctrl。 */
  it('Mac 上是 ⌘，别处是 Ctrl', () => {
    expect(modLabel('MacIntel')).toBe('⌘')
    expect(modLabel('Win32')).toBe('Ctrl')
    expect(modLabel('Linux x86_64')).toBe('Ctrl')
  })
})
