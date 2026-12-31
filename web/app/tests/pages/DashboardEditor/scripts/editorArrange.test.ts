/**
 * @fileoverview 验证编辑器排布动作的同父守卫、层序调整、整理、复制粘贴、尺寸统一与规则跟随行为。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  DashboardNodePayload,
  InteractionRule,
  ModuleManifest,
} from '@dt/contracts'
import { computed, ref } from 'vue'

import { useDashboardEditor } from '@/composables/useDashboardEditor'
import { __resetClipboard } from '@/features/dashboard/editorClipboard'
import {
  createArrangeActions,
  type ArrangeActions,
  type ArrangeChrome,
} from '@/pages/DashboardEditor/scripts/editorArrange'

// 普通节点清单样例
const PLAIN: ModuleManifest = {
  type: 'text-block',
  displayName: '文本块',
  category: '装饰',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}
// 容器节点清单样例
const CONTAINER: ModuleManifest = {
  ...PLAIN,
  type: 'container',
  displayName: '容器',
  isContainer: true,
}
// 页头钉位节点清单样例
const HEADER: ModuleManifest = {
  ...PLAIN,
  type: 'header',
  displayName: '页头',
  region: 'header',
}

// 测试模块清单映射表
const MANIFESTS: Record<string, ModuleManifest> = {
  'text-block': PLAIN,
  container: CONTAINER,
  header: HEADER,
}

/**
 * 构造测试用大屏节点数据。
 * @param id 节点标识
 * @param over 需要覆盖的节点字段
 */
function node(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd-1',
    parentId: null,
    clientKey: null,
    moduleType: 'text-block',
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

/**
 * 构造最小的大屏外观控制替身。
 * @param rules 初始联动规则列表
 */
function chromeOf(rules: InteractionRule[]): ArrangeChrome & {
  table: { value: InteractionRule[] }
} {
  const table = ref(rules)
  return {
    table,
    rules: computed(() => table.value),
    setInteractions: (next) => {
      table.value = next
    },
    setSnap: vi.fn(),
    setGrid: vi.fn(),
  }
}

/**
 * 初始化编辑器与排布动作测试环境。
 * @param nodes 初始画布节点列表
 * @param rules 初始联动规则列表
 * @param dashboardId 目标大屏标识
 */
function setup(
  nodes: DashboardNodePayload[],
  rules: InteractionRule[] = [],
  dashboardId = 'd-1',
): {
  editor: ReturnType<typeof useDashboardEditor>
  actions: ArrangeActions
  chrome: ReturnType<typeof chromeOf>
  notify: ReturnType<typeof vi.fn>
} {
  const editor = useDashboardEditor((type) => MANIFESTS[type])
  editor.reset(nodes)
  const chrome = chromeOf(rules)
  const notify = vi.fn()
  const actions = createArrangeActions({
    editor,
    getManifest: (type) => MANIFESTS[type],
    design: () => ({ width: 1000, height: 800 }),
    steps: () => ({ x: 100, y: 100 }),
    dashboardId: () => dashboardId,
    chrome,
    notify,
  })
  return { editor, actions, chrome, notify }
}

/**
 * 构造一条显隐联动规则。
 * @param id 规则标识
 * @param from 触发源节点标识
 * @param targets 受控目标节点标识列表
 */
function rule(id: string, from: string, targets: string[]): InteractionRule {
  return {
    id,
    source: { nodeId: from, event: 'click' },
    action: { type: 'show', targets },
  }
}

/**
 * 按标识查找编辑器中的节点。
 * @param editor 编辑器实例
 * @param id 节点标识
 */
function byId(
  editor: ReturnType<typeof useDashboardEditor>,
  id: string,
): DashboardNodePayload | undefined {
  return editor.nodes.value.find((item) => item.id === id)
}

afterEach(__resetClipboard)

/** 验证对齐与分布的同父节点守卫。 */
describe('同父守卫', () => {
  /** 验证跨父节点选中时禁止对齐且位置不变。 */
  it('跨父选中时对齐不亮灯也不动', () => {
    const { editor, actions } = setup([
      node('c', { moduleType: 'container', zIndex: 0 }),
      node('c1', { parentId: 'c', x: 5 }),
      node('t', { zIndex: 1, x: 300 }),
    ])
    editor.setSelection(['c1', 't'])

    expect(actions.alignReady()).toBe(false)
    actions.alignSelected('left')

    expect(byId(editor, 'c1')?.x).toBe(5)
    expect(byId(editor, 't')?.x).toBe(300)
  })

  /** 验证同父两节点可对齐而分布至少需要三个节点。 */
  it('同父两个可对齐，三个才可分布', () => {
    const { editor, actions } = setup([
      node('a', { zIndex: 0 }),
      node('b', { zIndex: 1, x: 200 }),
    ])
    editor.setSelection(['a', 'b'])

    expect(actions.alignReady()).toBe(true)
    expect(actions.distributeReady()).toBe(false)

    actions.alignSelected('left')
    expect(byId(editor, 'b')?.x).toBe(0)
  })
})

/** 验证节点逐层上移与下移行为。 */
describe('逐层挪', () => {
  /**
   * 读取指定节点的层序值。
   * @param editor 编辑器实例
   * @param id 节点标识
   */
  function zOf(
    editor: ReturnType<typeof useDashboardEditor>,
    id: string,
  ): number {
    return byId(editor, id)?.zIndex ?? -1
  }

  /** 验证单选上移一层仅与相邻节点交换层序。 */
  it('单选上移一层：只与紧邻的那个换位', () => {
    const { editor, actions } = setup([
      node('a', { zIndex: 0 }),
      node('b', { zIndex: 1 }),
      node('c', { zIndex: 2 }),
    ])
    editor.setSelection(['a'])

    actions.bringSelectedForward()

    expect([zOf(editor, 'a'), zOf(editor, 'b'), zOf(editor, 'c')]).toEqual([
      1, 0, 2,
    ])
  })

  /** 验证多选同时上移一层时保持相对顺序。 */
  it('多选一起挪：两个选中的都往上走一格，没互相顶掉', () => {
    const { editor, actions } = setup([
      node('a', { zIndex: 0 }),
      node('b', { zIndex: 1 }),
      node('c', { zIndex: 2 }),
      node('d', { zIndex: 3 }),
    ])
    editor.setSelection(['a', 'b'])

    actions.bringSelectedForward()

    expect([
      zOf(editor, 'a'),
      zOf(editor, 'b'),
      zOf(editor, 'c'),
      zOf(editor, 'd'),
    ]).toEqual([1, 2, 0, 3])
  })

  /** 验证已处于边界层时不再移动且不写入撤销记录。 */
  it('到底了就不动，也不记撤销', () => {
    const { editor, actions } = setup([
      node('a', { zIndex: 0 }),
      node('b', { zIndex: 1 }),
    ])
    editor.setSelection(['a'])

    actions.sendSelectedBackward()

    expect([zOf(editor, 'a'), zOf(editor, 'b')]).toEqual([0, 1])
    expect(editor.canUndo.value).toBe(false)
  })
})

/** 验证顶层节点自动整理范围。 */
describe('整理', () => {
  /** 验证整理仅重排顶层普通节点并跳过钉位与子节点。 */
  it('只动顶层普通节点：钉位与容器子节点原样', () => {
    const { editor, actions } = setup([
      node('h', { moduleType: 'header', zIndex: 0 }),
      node('a', { zIndex: 1, x: 50, y: 60 }),
      node('b', { zIndex: 2, x: 60, y: 70 }),
      node('c', { moduleType: 'container', zIndex: 3, x: 500, y: 500 }),
      node('c1', { parentId: 'c', x: 33 }),
    ])
    const headerBefore = byId(editor, 'h')
    const childBefore = byId(editor, 'c1')

    actions.tidyTopLevel()

    expect(byId(editor, 'h')).toBe(headerBefore)
    expect(byId(editor, 'c1')).toBe(childBefore)
    const a = byId(editor, 'a')
    const b = byId(editor, 'b')
    expect(a).toBeDefined()
    expect(b).toBeDefined()
    if (a !== undefined && b !== undefined) {
      const overlap =
        a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
      expect(overlap).toBe(false)
    }
  })
})

/** 验证钉位节点被排布与微调操作排除。 */
describe('钉位节点不参与排布', () => {
  /** 验证对齐操作忽略钉位节点且不计入最小数量。 */
  it('对齐时被排除在外，也不给它凑够人数', () => {
    const { editor, actions } = setup([
      node('h', { moduleType: 'header', x: 0, y: 0, w: 1920, h: 100 }),
      node('a', { x: 50, y: 300 }),
    ])
    editor.setSelection(['h', 'a'])

    expect(actions.alignReady()).toBe(false)
    const before = byId(editor, 'h')
    actions.alignSelected('top')

    expect(byId(editor, 'h')).toBe(before)
  })

  /** 验证方向键微调不会移动钉位节点。 */
  it('方向键微调不动它', () => {
    const { editor, actions } = setup([
      node('h', { moduleType: 'header', x: 0, y: 0, w: 1920, h: 100 }),
      node('a', { x: 50, y: 300 }),
    ])
    editor.setSelection(['h', 'a'])

    actions.nudgeSelected(8, 8)

    expect(byId(editor, 'h')).toMatchObject({ x: 0, y: 0 })
    expect(byId(editor, 'a')).toMatchObject({ x: 58, y: 308 })
  })
})

/** 验证复制、粘贴与再制行为。 */
describe('复制粘贴', () => {
  /** 验证粘贴后选中带偏移的新节点且原节点不变。 */
  it('粘贴选中新节点、根带偏移、原节点不动', () => {
    const { editor, actions } = setup([node('a', { x: 100, y: 100 })])
    editor.select('a')

    expect(actions.copySelected()).toBe(true)
    editor.select(null)
    expect(actions.pasteClipboard()).toBe(true)

    expect(editor.nodes.value).toHaveLength(2)
    const pastedId = editor.selectedIds.value[0]
    expect(pastedId).toBeDefined()
    expect(pastedId).not.toBe('a')
    const pasted = byId(editor, pastedId ?? '')
    expect(pasted?.x).toBe(116)
    expect(byId(editor, 'a')?.x).toBe(100)
  })

  /** 验证选中容器时粘贴会放入容器内部。 */
  it('选中容器时粘进容器', () => {
    const { editor, actions } = setup([
      node('a', { x: 100, zIndex: 0 }),
      node('c', { moduleType: 'container', zIndex: 1 }),
    ])
    editor.select('a')
    actions.copySelected()
    editor.select('c')
    actions.pasteClipboard()

    const pasted = editor.nodes.value.find((item) => item.parentId === 'c')
    expect(pasted).toBeDefined()
  })

  /** 验证再制创建副本且不覆盖剪贴板内容。 */
  it('再制不动剪贴板', () => {
    const { editor, actions } = setup([
      node('a', { x: 100 }),
      node('b', { x: 300, zIndex: 1 }),
    ])
    editor.select('a')
    actions.copySelected()
    editor.select('b')
    actions.duplicateSelected()

    expect(editor.nodes.value).toHaveLength(3)
    editor.select(null)
    actions.pasteClipboard()
    const xs = editor.nodes.value.map((item) => item.x).sort((l, r) => l - r)
    expect(xs).toEqual([100, 116, 300, 316])
  })

  /** 验证钉位单例无法被复制进剪贴板。 */
  it('钉位单例复制不进剪贴板', () => {
    const { editor, actions } = setup([node('h', { moduleType: 'header' })])
    editor.select('h')
    expect(actions.copySelected()).toBe(false)
  })

  /** 验证复制成功后发出跨大屏可粘贴提示。 */
  it('复制给出回执，说清可以粘到别的大屏', () => {
    const { editor, actions, notify } = setup([node('a')])
    editor.select('a')

    actions.copySelected()

    expect(notify).toHaveBeenCalledWith('已复制 1 个模块，可切到其他大屏粘贴')
  })

  /** 验证遗漏外部引用规则时复制回执会报告数量。 */
  it('指向没一起复制的模块的规则不跟着走，回执里报数', () => {
    const { editor, actions, notify } = setup(
      [node('a'), node('b', { zIndex: 1 })],
      [rule('r-1', 'a', ['b'])],
    )
    editor.select('a')

    actions.copySelected()

    expect(notify).toHaveBeenCalledWith(
      '已复制 1 个模块，可切到其他大屏粘贴；另有 1 条联动规则指向没一起复制的模块，没跟过来',
    )
  })
})

/** 验证指定落点粘贴的定位与边界限制。 */
describe('落点粘贴', () => {
  /** 验证指定落点粘贴保持组内相对位置且不叠加偏移。 */
  it('包围盒左上角平移到落点，组内相对位置不变，且不吃序号偏移', () => {
    const { editor, actions } = setup([
      node('a', { x: 100, y: 100 }),
      node('b', { x: 300, y: 150, zIndex: 1 }),
    ])
    editor.setSelection(['a', 'b'])
    actions.copySelected()
    editor.select(null)

    expect(
      actions.pasteClipboard({
        parentId: null,
        x: 500,
        y: 400,
        layer: { width: 1000, height: 800 },
      }),
    ).toBe(true)

    const pasted = editor.selectedIds.value.map((id) => byId(editor, id))
    expect(pasted.map((item) => ({ x: item?.x, y: item?.y }))).toEqual([
      { x: 500, y: 400 },
      { x: 700, y: 450 },
    ])
  })

  /** 验证落点指定目标层时优先粘入指定容器。 */
  it('落点带目标层：粘进指定容器而不是当前选中', () => {
    const { editor, actions } = setup([
      node('a', { x: 100 }),
      node('c', { moduleType: 'container', zIndex: 1 }),
    ])
    editor.select('a')
    actions.copySelected()
    actions.pasteClipboard({
      parentId: 'c',
      x: 20,
      y: 30,
      layer: { width: 84, height: 34 },
    })

    const pasted = editor.nodes.value.find((item) => item.parentId === 'c')
    expect(pasted).toBeDefined()
  })

  /** 验证落点越界时粘贴结果被限制在目标层内。 */
  it('落点超界时根钳回目标层边界', () => {
    const { editor, actions } = setup([node('a', { x: 100, y: 100 })])
    editor.select('a')
    actions.copySelected()
    editor.select(null)

    actions.pasteClipboard({
      parentId: null,
      x: 950,
      y: 780,
      layer: { width: 1000, height: 800 },
    })

    const pasted = byId(editor, editor.selectedIds.value[0] ?? '')
    expect(pasted?.x).toBe(900)
    expect(pasted?.y).toBe(750)
  })

  /** 验证未提供落点时保留默认递增偏移粘贴行为。 */
  it('不带落点的粘贴行为不变：偏移递增、选中容器时粘入其中', () => {
    const { editor, actions } = setup([node('a', { x: 100, y: 100 })])
    editor.select('a')
    actions.copySelected()
    editor.select(null)

    actions.pasteClipboard()

    expect(byId(editor, editor.selectedIds.value[0] ?? '')?.x).toBe(116)
  })
})

/** 验证空剪贴板粘贴反馈。 */
describe('空剪贴板', () => {
  /** 验证剪贴板为空时返回失败并弹出警告提示。 */
  it('粘贴不出东西时走 toast 提示并返回 false', () => {
    const { actions, notify } = setup([node('a')])

    expect(actions.pasteClipboard()).toBe(false)

    expect(notify).toHaveBeenCalledWith('剪贴板中暂无可粘贴的模块', 'warning')
  })
})

/** 验证统一选中节点尺寸操作。 */
describe('统一尺寸', () => {
  /** 验证等尺寸以末位主选中节点为基准更新其余节点。 */
  it('等尺寸：基准是主选中（选中集末位），只写其余节点的宽高', () => {
    const { editor, actions } = setup([
      node('a', { x: 10, y: 20, w: 100, h: 50 }),
      node('b', { x: 300, y: 40, w: 200, h: 80, zIndex: 1 }),
    ])
    editor.setSelection(['a', 'b'])

    actions.matchSelectedSize('both')

    expect(byId(editor, 'a')).toMatchObject({ x: 10, y: 20, w: 200, h: 80 })
    expect(byId(editor, 'b')).toMatchObject({ x: 300, y: 40, w: 200, h: 80 })
  })

  /** 验证等宽与等高仅更新对应维度。 */
  it('等宽只改 w，等高只改 h', () => {
    const { editor, actions } = setup([
      node('a', { w: 100, h: 50 }),
      node('b', { w: 200, h: 80, zIndex: 1 }),
    ])
    editor.setSelection(['a', 'b'])

    actions.matchSelectedSize('width')
    expect(byId(editor, 'a')).toMatchObject({ w: 200, h: 50 })

    actions.matchSelectedSize('height')
    expect(byId(editor, 'a')).toMatchObject({ w: 200, h: 80 })
  })

  /** 验证统一尺寸支持跨父节点对齐基准宽高。 */
  it('不要求同父：容器里的选中项同样跟基准对齐', () => {
    const { editor, actions } = setup([
      node('c', { moduleType: 'container', zIndex: 0, w: 400, h: 300 }),
      node('c1', { parentId: 'c', w: 50, h: 30 }),
      node('t', { zIndex: 1, w: 120, h: 60 }),
    ])
    editor.setSelection(['c1', 't'])

    actions.matchSelectedSize('both')

    expect(byId(editor, 'c1')).toMatchObject({ w: 120, h: 60 })
  })

  /** 验证批量统一尺寸合并为单次撤销记录。 */
  it('一次落一笔：一步撤销全体回原尺寸', () => {
    const { editor, actions } = setup([
      node('a', { w: 100, h: 50 }),
      node('b', { w: 200, h: 80, zIndex: 1 }),
      node('d', { w: 300, h: 90, zIndex: 2 }),
    ])
    editor.setSelection(['a', 'b', 'd'])

    actions.matchSelectedSize('both')
    editor.undo()

    expect(byId(editor, 'a')).toMatchObject({ w: 100, h: 50 })
    expect(byId(editor, 'b')).toMatchObject({ w: 200, h: 80 })
  })

  /** 验证无选中节点时统一尺寸不产生撤销记录。 */
  it('没选中时什么也不做', () => {
    const { editor, actions } = setup([node('a')])

    actions.matchSelectedSize('both')

    expect(editor.canUndo.value).toBe(false)
  })
})

/** 验证草稿恢复中的编辑器配置回填行为。 */
describe('草稿恢复的 editor 段回灌', () => {
  /** 验证吸附与栅格配置经归一化入口写回。 */
  it('把 snap 与 grid 两段经归一化 setter 写回', () => {
    const { actions, chrome } = setup([])

    actions.restoreEditorSection({
      snap: { mode: 'px', step: 10 },
      grid: { visible: true },
    })

    expect(chrome.setSnap).toHaveBeenCalledWith({ mode: 'px', step: 10 })
    expect(chrome.setGrid).toHaveBeenCalledWith({ visible: true })
  })

  /** 验证非法草稿字段按空补丁安全回填。 */
  it('段不是对象（旧草稿脏数据）时按空补丁写回，不炸', () => {
    const { actions, chrome } = setup([])

    actions.restoreEditorSection('garbage')
    actions.restoreEditorSection(null)
    actions.restoreEditorSection([1, 2])

    expect(chrome.setSnap).toHaveBeenCalledTimes(3)
    expect(chrome.setSnap).toHaveBeenCalledWith({})
    expect(chrome.setGrid).toHaveBeenCalledWith({})
  })
})

/** 验证联动规则随节点复制粘贴同步重映射。 */
describe('联动规则跟着复制粘贴走', () => {
  /** 验证同屏粘贴时追加指向新节点的联动规则。 */
  it('同屏粘贴：规则追加一条，指到新粘出来的那对节点', () => {
    const { editor, actions, chrome } = setup(
      [node('a'), node('b', { zIndex: 1 })],
      [rule('r-1', 'a', ['b'])],
    )
    editor.setSelection(['a', 'b'])
    actions.copySelected()
    editor.select(null)

    actions.pasteClipboard()

    expect(chrome.table.value).toHaveLength(2)
    const added = chrome.table.value[1]
    const pasted = editor.selectedIds.value
    expect(added?.id).not.toBe('r-1')
    expect(added?.source.nodeId).toBe(pasted[0])
    expect(added?.action).toEqual({ type: 'show', targets: [pasted[1]] })
    expect(chrome.table.value[0]).toEqual(rule('r-1', 'a', ['b']))
  })

  /** 验证跨屏粘贴时节点与规则均归属目标大屏。 */
  it('粘到另一张大屏：节点认新大屏，规则落进新大屏的规则表', () => {
    const source = setup(
      [node('a'), node('b', { zIndex: 1 })],
      [rule('r-1', 'a', ['b'])],
    )
    source.editor.setSelection(['a', 'b'])
    source.actions.copySelected()

    const target = setup([], [], 'd-2')
    expect(target.actions.pasteClipboard()).toBe(true)

    expect(
      target.editor.nodes.value.every((item) => item.dashboardId === 'd-2'),
    ).toBe(true)
    expect(target.chrome.table.value).toHaveLength(1)
    const moved = target.chrome.table.value[0]
    expect(moved?.source.nodeId).toBe(target.editor.selectedIds.value[0])
    expect(moved?.action).toEqual({
      type: 'show',
      targets: [target.editor.selectedIds.value[1]],
    })
    expect(source.chrome.table.value).toHaveLength(1)
  })

  /** 验证无随行规则时保持原规则表引用不变。 */
  it('没有规则跟着走时不碰规则表', () => {
    const { editor, actions, chrome } = setup([node('a')])
    const before = chrome.table.value
    editor.select('a')
    actions.copySelected()
    editor.select(null)

    actions.pasteClipboard()

    expect(chrome.table.value).toBe(before)
  })
})

/** 验证层序、微调、全选与删除操作。 */
describe('层序与微调', () => {
  /** 验证置顶与置底调整选中节点的层序极值。 */
  it('置顶置底走最上层选中集', () => {
    const { editor, actions } = setup([
      node('a', { zIndex: 0 }),
      node('b', { zIndex: 1 }),
      node('c', { zIndex: 2 }),
    ])
    editor.select('a')
    actions.bringSelectedToFront()
    expect(byId(editor, 'a')?.zIndex).toBe(2)

    actions.sendSelectedToBack()
    expect(byId(editor, 'a')?.zIndex).toBe(0)
  })

  /** 验证微调仅更新最上层选中节点坐标。 */
  it('微调动根不动子，子树跟根走', () => {
    const { editor, actions } = setup([
      node('c', { moduleType: 'container', x: 100, y: 100 }),
      node('c1', { parentId: 'c', x: 10, y: 10 }),
    ])
    editor.setSelection(['c', 'c1'])
    actions.nudgeSelected(8, 0)

    expect(byId(editor, 'c')?.x).toBe(108)
    expect(byId(editor, 'c1')?.x).toBe(10)
  })

  /** 验证全选仅选中顶层节点。 */
  it('全选只选顶层', () => {
    const { editor, actions } = setup([
      node('a', { zIndex: 0 }),
      node('c', { moduleType: 'container', zIndex: 1 }),
      node('c1', { parentId: 'c' }),
    ])
    actions.selectAllTop()
    expect([...editor.selectedIds.value].sort()).toEqual(['a', 'c'])
  })

  /** 验证锁定节点不受全选、微调与整理影响。 */
  it('锁定节点不被全选、微调与整理误动', () => {
    const { editor, actions } = setup([
      node('bg', {
        x: 0,
        y: 0,
        w: 800,
        h: 600,
        zIndex: 0,
        configJson: { __locked: true },
      }),
      node('free', { x: 10, y: 20, w: 100, h: 50, zIndex: 1 }),
    ])
    actions.selectAllTop()
    expect(editor.selectedIds.value).toEqual(['free'])

    editor.setSelection(['bg', 'free'])
    actions.nudgeSelected(10, 0)
    expect(byId(editor, 'bg')?.x).toBe(0)
    expect(byId(editor, 'free')?.x).toBe(20)

    actions.tidyTopLevel()
    expect(byId(editor, 'bg')?.x).toBe(0)
    expect(byId(editor, 'bg')?.y).toBe(0)
  })

  /** 验证批量删除连带移除子树并支持一次撤销恢复。 */
  it('删除所选：最上层根连各自子树一次删掉，一步撤销全回来', () => {
    const { editor, actions } = setup([
      node('a', { zIndex: 0 }),
      node('c', { moduleType: 'container', zIndex: 1 }),
      node('c1', { parentId: 'c' }),
    ])
    editor.setSelection(['a', 'c', 'c1'])

    actions.removeSelected()
    expect(editor.nodes.value).toEqual([])

    editor.undo()
    expect(editor.nodes.value).toHaveLength(3)
  })

  /** 验证无选中节点时删除操作无副作用。 */
  it('没选中时删除所选什么也不做', () => {
    const { editor, actions } = setup([node('a')])

    actions.removeSelected()

    expect(editor.nodes.value).toHaveLength(1)
    expect(editor.canUndo.value).toBe(false)
  })
})
