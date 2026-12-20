/**
 * @fileoverview 验证图层树行清单生成、筛选上下文保留、落点分段判定、
 * 拖放落位换算以及祖先链与环路检测契约。
 */
import { describe, expect, it } from 'vitest'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'

import { layoutFrames } from '@/features/dashboard/editorLayout'
import {
  dropPosition,
  filterLayerRows,
  isOwnSubtree,
  layerRows,
  resolveDrop,
} from '@/pages/DashboardEditor/scripts/layerTree'

// 测试用容器模块清单
const BOX: ModuleManifest = {
  type: 'box',
  displayName: '容器',
  category: '布局',
  icon: 'layers',
  isContainer: true,
  defaultSize: { width: 10, height: 10 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 根据模块类型返回测试清单。
 * @param moduleType 模块类型标识
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  return moduleType === 'box' ? BOX : undefined
}

/**
 * 构造测试用大屏节点。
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
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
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
 * 生成图层树行列表。
 * @param nodes 节点列表
 * @param collapsed 已折叠的容器节点标识列表
 */
function rowsOf(nodes: DashboardNodePayload[], collapsed: string[] = []) {
  return layerRows(
    layoutFrames(nodes, getManifest).frames,
    nodes,
    getManifest,
    new Set(collapsed),
  )
}

/** 验证图层树行清单的排序、折叠、隐藏传播与元信息回退。 */
describe('行清单', () => {
  /** 验证同层节点按层级倒序排列。 */
  it('同层按 z 倒序列：排在上面的行就是画布上盖在上面的那个', () => {
    const rows = rowsOf([
      node('bottom', { zIndex: 0 }),
      node('middle', { zIndex: 1 }),
      node('top', { zIndex: 2 }),
    ])

    expect(rows.map((row) => row.id)).toEqual(['top', 'middle', 'bottom'])
  })

  /** 验证子层紧随所属父行排列且父级之间保持倒序。 */
  it('子层跟在自己的父行下面，父与父之间仍是倒序', () => {
    const rows = rowsOf([
      node('low', { moduleType: 'box', zIndex: 0 }),
      node('high', { moduleType: 'box', zIndex: 1 }),
      node('kid', { parentId: 'low' }),
    ])

    expect(rows.map((row) => row.id)).toEqual(['high', 'low', 'kid'])
  })

  /** 验证折叠容器会隐藏其全部后代行。 */
  it('折叠一层会连它的孙层一起收走', () => {
    const nodes = [
      node('box', { moduleType: 'box' }),
      node('kid', { parentId: 'box', moduleType: 'box' }),
      node('grand', { parentId: 'kid' }),
    ]

    expect(rowsOf(nodes).map((row) => row.id)).toEqual(['box', 'kid', 'grand'])
    expect(rowsOf(nodes, ['box']).map((row) => row.id)).toEqual(['box'])
  })

  /** 验证祖先节点隐藏时后代行同步标记为暗淡态。 */
  it('祖先隐藏时后代也标成看不见', () => {
    const rows = rowsOf([
      node('box', { moduleType: 'box', isVisible: false }),
      node('kid', { parentId: 'box' }),
    ])

    expect(rows.map((row) => row.isDimmed)).toEqual([true, true])
  })

  /** 验证容器标记与子节点存在标记如实输出。 */
  it('容器与有无子层都照清单和节点表如实标出', () => {
    const rows = rowsOf([
      node('box', { moduleType: 'box' }),
      node('kid', { parentId: 'box' }),
    ])

    expect(rows[0]).toMatchObject({ isContainer: true, hasChildren: true })
    expect(rows[1]).toMatchObject({ isContainer: false, hasChildren: false })
  })

  /** 验证缺失清单时显示名与图标使用默认值回退。 */
  it('认不出清单时显示名退回模块类型、图标退回缺省', () => {
    const rows = rowsOf([node('a', { moduleType: 'ghost' })])

    expect(rows[0]).toMatchObject({
      label: 'ghost',
      typeLabel: 'ghost',
      icon: 'layout-grid',
    })
  })
})

/** 验证图层行关键字筛选与祖先上下文保留。 */
describe('图层筛选', () => {
  /** 验证空白筛选词返回完整图层行列表。 */
  it('空词原样返回全部行', () => {
    const nodes = [node('a'), node('b')]
    const rows = rowsOf(nodes)

    expect(filterLayerRows(rows, nodes, '   ').map((row) => row.id)).toEqual(
      rows.map((row) => row.id),
    )
  })

  /** 验证命中子层时自动保留其祖先容器行。 */
  it('命中子层时自动保留其祖先容器以维持层级上下文', () => {
    const nodes = [
      node('box', { moduleType: 'box' }),
      node('kid', { parentId: 'box', configJson: { label: 'K1' } }),
      node('other', { configJson: { label: '其他' } }),
    ]
    const rows = rowsOf(nodes)

    expect(filterLayerRows(rows, nodes, 'k1').map((row) => row.id)).toEqual([
      'box',
      'kid',
    ])
  })

  /** 验证支持匹配显示类型名与原始模块类型。 */
  it('支持按本地化类型名或原始 moduleType 匹配，无命中返回空数组', () => {
    const nodes = [
      node('box', { moduleType: 'box' }),
      node('item', { moduleType: 'demo' }),
    ]
    const rows = rowsOf(nodes)

    expect(filterLayerRows(rows, nodes, '容器').map((row) => row.id)).toEqual([
      'box',
    ])
    expect(filterLayerRows(rows, nodes, 'DEMO').map((row) => row.id)).toEqual([
      'item',
    ])
    expect(filterLayerRows(rows, nodes, '不存在')).toEqual([])
  })
})

/** 验证拖放悬停位置的区域划分。 */
describe('落点分段', () => {
  /** 验证容器行按上中下三段划分落点。 */
  it('容器行按三等分，中段是进容器', () => {
    expect(dropPosition(2, 30, true)).toBe('before')
    expect(dropPosition(15, 30, true)).toBe('inside')
    expect(dropPosition(28, 30, true)).toBe('after')
  })

  /** 验证非容器行仅划分上下两段。 */
  it('非容器行只有上下两半', () => {
    expect(dropPosition(2, 30, false)).toBe('before')
    expect(dropPosition(28, 30, false)).toBe('after')
  })
})

/** 验证拖放操作到目标父级与层序下标的换算。 */
describe('落位换算', () => {
  const SIBLINGS = [
    node('a', { zIndex: 0 }),
    node('b', { zIndex: 1 }),
    node('c', { zIndex: 2 }),
  ]

  /** 验证落在目标行上方换算到更高层序位置。 */
  it('落在某行上方 = 压住它：z 序里排到它后面一位', () => {
    expect(
      resolveDrop(SIBLINGS, 'c', { id: 'b', parentId: null }, 'before'),
    ).toEqual({
      parentId: null,
      at: 2,
    })
  })

  /** 验证落在目标行下方按移除自身后的序列计算下标。 */
  it('落在某行下方 = 被它压住，且下标不把自己算进去', () => {
    expect(
      resolveDrop(SIBLINGS, 'a', { id: 'c', parentId: null }, 'after'),
    ).toEqual({
      parentId: null,
      at: 1,
    })
  })

  /** 验证拖入容器内部时置为该层顶部且不指定下标。 */
  it('拖进容器不指定下标，排到该层最上面', () => {
    const nodes = [node('box', { moduleType: 'box' }), node('a', { zIndex: 1 })]

    expect(
      resolveDrop(nodes, 'a', { id: 'box', parentId: null }, 'inside'),
    ).toEqual({
      parentId: 'box',
      at: null,
    })
  })

  /** 验证拖放到自身时忽略操作。 */
  it('拖到自己身上什么都不做', () => {
    expect(
      resolveDrop(SIBLINGS, 'a', { id: 'a', parentId: null }, 'before'),
    ).toBeNull()
  })

  /** 验证拖入自身子树时拒绝执行。 */
  it('拖进自己的子树一律不放行', () => {
    const nodes = [
      node('box', { moduleType: 'box' }),
      node('kid', { parentId: 'box', moduleType: 'box' }),
      node('grand', { parentId: 'kid' }),
    ]

    expect(
      resolveDrop(nodes, 'box', { id: 'kid', parentId: 'box' }, 'inside'),
    ).toBeNull()
    expect(
      resolveDrop(nodes, 'box', { id: 'grand', parentId: 'kid' }, 'before'),
    ).toBeNull()
  })

  /** 验证目标节点不在声明的父层时返回空结果。 */
  it('目标不在它自称的那一层时不猜，直接放弃', () => {
    expect(
      resolveDrop(SIBLINGS, 'a', { id: 'ghost', parentId: null }, 'before'),
    ).toBeNull()
  })
})

/** 验证节点子树判定与循环引用保护。 */
describe('祖先链', () => {
  /** 验证祖先链上的后代节点判定为属于子树。 */
  it('父子链上的任一节点都算在子树里', () => {
    const nodes = [node('box'), node('kid', { parentId: 'box' })]

    expect(isOwnSubtree(nodes, 'kid', 'box')).toBe(true)
    expect(isOwnSubtree(nodes, 'box', 'kid')).toBe(false)
    expect(isOwnSubtree(nodes, null, 'box')).toBe(false)
  })

  /** 验证父子关系成环时判定能正常终止。 */
  it('父子互指成环时也会停下来', () => {
    const nodes = [node('x', { parentId: 'y' }), node('y', { parentId: 'x' })]

    expect(isOwnSubtree(nodes, 'x', 'z')).toBe(false)
  })
})
