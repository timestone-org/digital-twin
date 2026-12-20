/** @fileoverview 验证编辑器动作层的节点增删、几何与配置合并、批量编辑、绑定维护及钉位约束行为。 */
import { describe, expect, it } from 'vitest'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'

import { useDashboardEditor } from '@/composables/useDashboardEditor'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'

// 普通演示叶子模块清单
const LEAF: ModuleManifest = {
  type: 'demo-leaf',
  displayName: '演示',
  category: '演示',
  defaultSize: { width: 120, height: 60 },
  configSchema: [],
  bindings: [
    {
      key: 'rows',
      label: '多行',
      dataType: 'number',
      isArray: true,
      arrayFields: [
        { key: 'value', label: '数值', dataType: 'number' },
        { key: 'status', label: '状态', dataType: 'string' },
      ],
    },
    { key: 'title', label: '标题', dataType: 'string' },
  ],
  component: () => Promise.resolve({ default: {} }),
}

// 演示容器模块清单
const BOX: ModuleManifest = {
  ...LEAF,
  type: 'demo-box',
  isContainer: true,
  bindings: [],
}

/**
 * 按类型查找演示模块清单。
 * @param moduleType 目标模块类型标识
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === LEAF.type) return LEAF
  if (moduleType === BOX.type) return BOX
  return undefined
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
    moduleType: LEAF.type,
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
 * 初始化编辑器实例与动作集合。
 * @param nodes 初始节点列表
 */
function setup(nodes: DashboardNodePayload[] = []) {
  const editor = useDashboardEditor(getManifest)
  editor.reset(nodes)
  const actions = createEditorActions({
    editor,
    dashboardId: () => 'd1',
    getManifest,
    design: () => ({ width: 1920, height: 1080 }),
  })
  return { editor, actions }
}

/** 验证添加模块时的目标父层选择与前置校验。 */
describe('加模块', () => {
  /** 验证未选中节点时新模块添加到顶层。 */
  it('没选中时落到顶层', () => {
    const { editor, actions } = setup()

    actions.addModule(LEAF)

    expect(editor.nodes.value).toHaveLength(1)
    expect(editor.nodes.value[0]?.parentId).toBeNull()
    expect(editor.selectedId.value).toBe(editor.nodes.value[0]?.id)
  })

  /** 验证选中容器节点时新模块添加到该容器内。 */
  it('选中的是容器时落进它，判据是清单上的 isContainer', () => {
    const { editor, actions } = setup([node('box', { moduleType: BOX.type })])
    editor.select('box')

    actions.addModule(LEAF)

    expect(editor.nodes.value.find((item) => item.id !== 'box')?.parentId).toBe(
      'box',
    )
  })

  /** 验证选中非容器节点时新模块仍添加到顶层。 */
  it('选中的不是容器时仍落到顶层', () => {
    const { editor, actions } = setup([node('leaf')])
    editor.select('leaf')

    actions.addModule(LEAF)

    expect(
      editor.nodes.value.find((item) => item.id !== 'leaf')?.parentId,
    ).toBeNull()
  })

  /** 验证大屏未加载时不创建新节点。 */
  it('还没加载出大屏时不加节点', () => {
    const editor = useDashboardEditor(getManifest)
    editor.reset([])
    const actions = createEditorActions({
      editor,
      dashboardId: () => null,
      getManifest,
      design: () => ({ width: 1920, height: 1080 }),
    })

    actions.addModule(LEAF)

    expect(editor.nodes.value).toEqual([])
  })
})

/** 验证删除节点时的子树清理与选中状态维护。 */
describe('删节点', () => {
  /** 验证删除容器节点会连同子树移除并清空选中。 */
  it('连子树一起删，并清掉选中', () => {
    const { editor, actions } = setup([
      node('box', { moduleType: BOX.type }),
      node('kid', { parentId: 'box' }),
    ])
    editor.select('box')

    actions.removeNode('box')

    expect(editor.nodes.value).toEqual([])
    expect(editor.selectedId.value).toBeNull()
  })

  /** 验证删除非选中节点时当前选中保持不变。 */
  it('删的不是当前选中项时选中不变', () => {
    const { editor, actions } = setup([node('a'), node('b')])
    editor.select('a')

    actions.removeNode('b')

    expect(editor.selectedId.value).toBe('a')
  })
})

/** 验证几何调整与配置编辑的历史合并规则。 */
describe('几何与配置的合并', () => {
  /** 验证同一次拖动中的连续几何更新合并为一步撤销。 */
  it('拖动过程中的几笔并成一笔，一次撤销回到拖动之前', () => {
    const { editor, actions } = setup([node('a')])

    actions.changeGeometry('a', { x: 1, y: 0, w: 10, h: 10 }, true)
    actions.changeGeometry('a', { x: 2, y: 0, w: 10, h: 10 }, true)
    actions.changeGeometry('a', { x: 3, y: 0, w: 10, h: 10 }, false)

    editor.undo()

    expect(editor.nodes.value[0]?.x).toBe(0)
  })

  /** 验证无位移的单击收尾不标记脏状态也不产生撤销记录。 */
  it('按下即抬起（只是点了一下节点）不置脏、不记一笔', () => {
    const { editor, actions } = setup([node('a', { x: 5, y: 6, w: 10, h: 10 })])
    editor.reset(editor.nodes.value)

    actions.changeGeometry('a', { x: 5, y: 6, w: 10, h: 10 }, false)

    expect(editor.isDirty.value).toBe(false)
    expect(editor.canUndo.value).toBe(false)
  })

  /** 验证写入节点的浮点几何值会取整为整数。 */
  it('拖出来的小数落到节点上时已经取整，整树替换才不会被整批拒掉', () => {
    const { editor, actions } = setup([node('a')])

    actions.changeGeometry('a', { x: 12.3, y: 45.7, w: 10.5, h: 10 }, false)

    expect(editor.nodes.value[0]?.x).toBe(12)
    expect(editor.nodes.value[0]?.y).toBe(46)
    expect(editor.nodes.value[0]?.w).toBe(11)
  })

  /** 验证结束拖动后会关闭合并窗口，使后续拖动独立成步。 */
  it('松手那一下关掉合并窗口，下一次拖动另起一步', () => {
    const { editor, actions } = setup([node('a')])

    actions.changeGeometry('a', { x: 1, y: 0, w: 10, h: 10 }, false)
    actions.changeGeometry('a', { x: 2, y: 0, w: 10, h: 10 }, true)
    editor.undo()

    expect(editor.nodes.value[0]?.x).toBe(1)
  })

  /** 验证同一节点同一配置字段的连续输入合并为一步撤销。 */
  it('配置的连续输入按 (节点, 字段) 合并', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')

    actions.changeConfig(['title'], '北', true)
    actions.changeConfig(['title'], '北京', true)
    editor.undo()

    expect(editor.nodes.value[0]?.configJson.title).toBeUndefined()
  })

  /** 验证切换编辑配置字段时会新建撤销步骤。 */
  it('换一个字段就另起一步', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')

    actions.changeConfig(['title'], '甲', true)
    actions.changeConfig(['accent'], '#fff', true)
    editor.undo()

    expect(editor.nodes.value[0]?.configJson).toEqual({ title: '甲' })
  })

  /** 验证未选中节点时修改配置不产生副作用。 */
  it('没选中节点时改配置什么也不做', () => {
    const { editor, actions } = setup([node('a')])

    actions.changeConfig(['title'], '甲', false)

    expect(editor.isDirty.value).toBe(false)
  })

  /** 验证切换显隐独立记录一步撤销。 */
  it('改显隐是结构性改动，各成一笔', () => {
    const { editor, actions } = setup([node('a')])

    actions.toggleVisible('a', false)

    expect(editor.nodes.value[0]?.isVisible).toBe(false)
    expect(editor.canUndo.value).toBe(true)
  })
})

/** 验证按几何维度拆分合并键时的撤销粒度。 */
describe('几何合并键按维度细分', () => {
  /** 验证依次修改不同几何维度会分别记为独立撤销步骤。 */
  it('面板改 X 再改 W 各成一笔：第一次撤销只退 W', () => {
    const { editor, actions } = setup([node('a')])

    actions.changeGeometry('a', { x: 30, y: 0, w: 10, h: 10 }, true, 'x')
    actions.changeGeometry('a', { x: 30, y: 0, w: 80, h: 10 }, true, 'w')

    editor.undo()
    expect(editor.nodes.value[0]).toMatchObject({ x: 30, w: 10 })

    editor.undo()
    expect(editor.nodes.value[0]).toMatchObject({ x: 0, w: 10 })
  })

  /** 验证同一几何维度的连续修改仍合并为一步。 */
  it('同一维的连续输入仍并成一笔', () => {
    const { editor, actions } = setup([node('a')])

    actions.changeGeometry('a', { x: 1, y: 0, w: 10, h: 10 }, true, 'x')
    actions.changeGeometry('a', { x: 2, y: 0, w: 10, h: 10 }, true, 'x')
    editor.undo()

    expect(editor.nodes.value[0]?.x).toBe(0)
  })

  /** 验证未指定维度与指定维度的几何修改互不合并。 */
  it('拖拽路径不传维度用整体键，与面板的维度键互不并笔', () => {
    const { editor, actions } = setup([node('a')])

    actions.changeGeometry('a', { x: 5, y: 0, w: 10, h: 10 }, true, 'x')
    actions.changeGeometry('a', { x: 9, y: 0, w: 10, h: 10 }, true)

    editor.undo()
    expect(editor.nodes.value[0]?.x).toBe(5)
  })
})

/** 验证多选节点的批量配置与显隐更新行为。 */
describe('批量改配置', () => {
  /** 验证批量连续编辑嵌套叶子字段可合并撤销且保留各节点相邻字段。 */
  it('多级叶子连续编辑合并一步，撤销和重做保留各节点独立的相邻字段', () => {
    const original = [
      node('a', { configJson: { title: { text: '甲', size: 14 } } }),
      node('b', { configJson: { title: { text: '乙', size: 21 } } }),
    ]
    const { editor, actions } = setup(original)
    editor.setSelection(['a', 'b'])
    actions.changeConfig(['title', 'text'], '新', true)
    actions.changeConfig(['title', 'text'], '新标题', true)
    const edited = [
      { title: { text: '新标题', size: 14 } },
      { title: { text: '新标题', size: 21 } },
    ]
    expect(editor.nodes.value.map((item) => item.configJson)).toEqual(edited)
    editor.undo()
    expect(editor.nodes.value.map((item) => item.configJson)).toEqual(
      original.map((item) => item.configJson),
    )
    editor.redo()
    expect(editor.nodes.value.map((item) => item.configJson)).toEqual(edited)
  })

  /** 验证同类型多选时批量修改作用于全部选中节点。 */
  it('多选且全同类型：一次写到全部选中节点', () => {
    const { editor, actions } = setup([node('a'), node('b')])
    editor.setSelection(['a', 'b'])

    actions.changeConfig(['title'], '批', false)

    expect(editor.nodes.value[0]?.configJson.title).toBe('批')
    expect(editor.nodes.value[1]?.configJson.title).toBe('批')
  })

  /** 验证批量配置修改可通过一步撤销整体回退。 */
  it('批量写是一次 apply 一步撤销：撤销后全体退回', () => {
    const { editor, actions } = setup([
      node('a', { configJson: { title: '甲' } }),
      node('b', { configJson: { title: '乙' } }),
    ])
    editor.setSelection(['a', 'b'])

    actions.changeConfig(['title'], '批', false)
    editor.undo()

    expect(editor.nodes.value[0]?.configJson.title).toBe('甲')
    expect(editor.nodes.value[1]?.configJson.title).toBe('乙')
  })

  /** 验证混合类型多选时仅更新主选中节点。 */
  it('混合类型多选只写主选中（选中集末位）', () => {
    const { editor, actions } = setup([
      node('a'),
      node('box', { moduleType: BOX.type }),
    ])
    editor.setSelection(['a', 'box'])

    actions.changeConfig(['title'], '主', false)

    expect(editor.nodes.value.find((n) => n.id === 'a')?.configJson).toEqual({})
    expect(
      editor.nodes.value.find((n) => n.id === 'box')?.configJson.title,
    ).toBe('主')
  })

  /** 验证批量连续输入会合并为同一撤销步骤。 */
  it('批量的连续输入按 multi:路径 并成一笔', () => {
    const { editor, actions } = setup([node('a'), node('b')])
    editor.setSelection(['a', 'b'])

    actions.changeConfig(['title'], '北', true)
    actions.changeConfig(['title'], '北京', true)
    editor.undo()

    expect(editor.nodes.value[0]?.configJson.title).toBeUndefined()
    expect(editor.nodes.value[1]?.configJson.title).toBeUndefined()
  })

  /** 验证变更选中集合后新的批量输入会另起撤销步骤。 */
  it('选中集一变合并窗口就关：换选中后的输入另起一步', () => {
    const { editor, actions } = setup([node('a'), node('b')])
    editor.setSelection(['a', 'b'])
    actions.changeConfig(['title'], '一', true)

    editor.setSelection(['b', 'a'])
    actions.changeConfig(['title'], '二', true)
    editor.undo()

    expect(editor.nodes.value[0]?.configJson.title).toBe('一')
  })

  /** 验证批量修改显隐可一步撤销回退全部节点。 */
  it('批量改显隐一次落一笔，撤销一步全体退回', () => {
    const { editor, actions } = setup([node('a'), node('b')])

    actions.setVisibleBatch(['a', 'b'], false)

    expect(editor.nodes.value.every((n) => !n.isVisible)).toBe(true)
    editor.undo()
    expect(editor.nodes.value.every((n) => n.isVisible)).toBe(true)
  })

  /** 验证目标显隐值无变化时不置脏也不记撤销。 */
  it('全体已是目标值时不置脏也不记撤销', () => {
    const { editor, actions } = setup([node('a'), node('b')])

    actions.setVisibleBatch(['a', 'b'], true)

    expect(editor.isDirty.value).toBe(false)
    expect(editor.canUndo.value).toBe(false)
  })
})

/** 验证绑定槽的新增、删除、数组行操作与点位写入。 */
describe('绑定', () => {
  /** 验证绑定单个槽会生成对应的常量绑定记录。 */
  it('绑一个槽会建出一条常量绑定', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')

    actions.bindSlot('title')

    expect(editor.nodes.value[0]?.bindings).toHaveLength(1)
    expect(editor.nodes.value[0]?.bindings[0]?.fieldKey).toBe('title')
  })

  /** 验证解绑仅移除目标槽的绑定。 */
  it('解绑只删那个槽', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')
    actions.bindSlot('title')

    actions.dropSlot('title')

    expect(editor.nodes.value[0]?.bindings).toEqual([])
  })

  /** 验证数组槽新增一行会创建该行的全部子槽绑定。 */
  it('数组槽加一行会把这一行的全部子槽一次建出来', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')

    actions.addBindingRow('rows')

    expect(
      editor.nodes.value[0]?.bindings.map((item) => item.fieldKey),
    ).toEqual(['rows[0].status', 'rows[0].value'])
  })

  /** 验证追加数组槽行时索引依次递增。 */
  it('再加一行时行号紧接现有行', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')

    actions.addBindingRow('rows')
    actions.addBindingRow('rows')

    expect(
      editor.nodes.value[0]?.bindings.map((item) => item.fieldKey),
    ).toContain('rows[1].value')
  })

  /** 验证删除数组槽前序行后剩余行重新连续编号。 */
  it('删中间一行时其后整体前移，行号仍从 0 起且连续', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')
    actions.addBindingRow('rows')
    actions.addBindingRow('rows')

    actions.removeBindingRow('rows', 0)

    expect(
      editor.nodes.value[0]?.bindings.map((item) => item.fieldKey),
    ).toEqual(['rows[0].status', 'rows[0].value'])
  })

  /** 验证针对不存在的数组槽新增行时不发生改动。 */
  it('清单里没有这个数组槽时什么也不做', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')

    actions.addBindingRow('nope')

    expect(editor.nodes.value[0]?.bindings).toEqual([])
  })

  /** 验证实时绑定挑选点位时更新点位键并保留原绑定标识。 */
  it('挑到的点位写进实时绑定的 nodeKey，且沿用原 id', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')
    actions.bindSlot('title')
    const originalId = editor.nodes.value[0]?.bindings[0]?.id
    const current = editor.nodes.value[0]?.bindings[0]
    if (current === undefined) throw new Error('绑定没建出来')
    actions.writeBinding({ ...current, sourceKind: 'opcua' })

    actions.applyPickedPoint('title', 's1:temp')

    expect(editor.nodes.value[0]?.bindings[0]?.nodeKey).toBe('s1:temp')
    expect(editor.nodes.value[0]?.bindings[0]?.id).toBe(originalId)
  })

  /** 验证历史绑定挑选点位时更新目标键并保留现有时间窗。 */
  it('历史绑定挑点写进 detailJson，并保留已配的时间窗', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')
    actions.bindSlot('title')
    const current = editor.nodes.value[0]?.bindings[0]
    if (current === undefined) throw new Error('绑定没建出来')
    actions.writeBinding({
      ...current,
      sourceKind: 'archive',
      detailJson: { nodeKey: '', range: { lastWindow: '7d' } },
    })

    actions.applyPickedPoint('title', 's1:temp')

    expect(editor.nodes.value[0]?.bindings[0]?.detailJson).toEqual({
      nodeKey: 's1:temp',
      range: { lastWindow: '7d' },
    })
  })

  /** 验证槽位尚未绑定时挑选点位不创建记录。 */
  it('槽上还没有绑定时挑点什么也不做', () => {
    const { editor, actions } = setup([node('a')])
    editor.select('a')

    actions.applyPickedPoint('title', 's1:temp')

    expect(editor.nodes.value[0]?.bindings).toEqual([])
  })
})

/** 验证固定区域钉位约束与指定落点添加行为。 */
describe('钉位与落点', () => {
  const PINNED: ModuleManifest = {
    ...LEAF,
    type: 'demo-header',
    region: 'header',
    bindings: [],
  }
  const FOOT: ModuleManifest = {
    ...LEAF,
    type: 'demo-footer',
    region: 'footer',
    bindings: [],
  }
  /**
   * 解析含钉位演示模块在内的清单。
   * @param moduleType 目标模块类型标识
   */
  const resolve = (moduleType: string): ModuleManifest | undefined => {
    if (moduleType === PINNED.type) return PINNED
    if (moduleType === FOOT.type) return FOOT
    return getManifest(moduleType)
  }

  /**
   * 初始化支持钉位模块的编辑器与动作集合。
   * @param nodes 初始节点列表
   */
  function setupPinned(nodes: DashboardNodePayload[] = []) {
    const editor = useDashboardEditor(resolve)
    editor.reset(nodes)
    const actions = createEditorActions({
      editor,
      dashboardId: () => 'd1',
      getManifest: resolve,
      design: () => ({ width: 1920, height: 1080 }),
    })
    return { editor, actions }
  }

  /** 验证顶部钉位模块添加后自动贴顶并铺满画布宽度。 */
  it('钉位模块横向铺满钉在顶上', () => {
    const { editor, actions } = setupPinned()

    expect(actions.addModule(PINNED)).toBe(true)

    const added = editor.nodes.value[0]
    expect(added?.x).toBe(0)
    expect(added?.y).toBe(0)
    expect(added?.w).toBe(1920)
    expect(added?.h).toBe(60)
  })

  /** 验证同一固定区域重复添加钉位模块会被拒绝。 */
  it('同区域第二个被拒并返回 false', () => {
    const { editor, actions } = setupPinned([
      node('h', { moduleType: 'demo-header' }),
    ])

    expect(actions.addModule(PINNED)).toBe(false)
    expect(editor.nodes.value).toHaveLength(1)
  })

  /** 验证页脚钉位模块自动贴合画布底边。 */
  it('页脚落在底边上', () => {
    const { editor, actions } = setupPinned()

    expect(actions.addModule(FOOT)).toBe(true)

    expect(editor.nodes.value[0]).toMatchObject({
      x: 0,
      y: 1020,
      w: 1920,
      h: 60,
    })
  })

  /** 验证调整钉位模块高度时保持所钉边缘位置不变。 */
  it('改高时钉住的那条边不动：页头压着顶、页脚贴着底', () => {
    const { editor, actions } = setupPinned([
      node('h', { moduleType: 'demo-header', x: 0, y: 0, w: 1920, h: 100 }),
      node('f', { moduleType: 'demo-footer', x: 0, y: 1020, w: 1920, h: 60 }),
    ])

    actions.changeGeometry('h', { x: 0, y: 0, w: 1920, h: 160 }, false, 'h')
    actions.changeGeometry('f', { x: 0, y: 1020, w: 1920, h: 200 }, false, 'h')

    /**
     * 按标识查找当前节点。
     * @param id 节点标识
     */
    const byId = (id: string) =>
      editor.nodes.value.find((item) => item.id === id)
    expect(byId('h')).toMatchObject({ y: 0, h: 160 })
    expect(byId('f')).toMatchObject({ y: 880, h: 200 })
  })

  /** 验证钉位模块忽略外部传入的横纵坐标与宽度改动。 */
  it('钉位节点的 x / y / 宽给了也不作数', () => {
    const { editor, actions } = setupPinned([
      node('h', { moduleType: 'demo-header', x: 0, y: 0, w: 1920, h: 100 }),
    ])

    actions.changeGeometry('h', { x: 300, y: 400, w: 600, h: 100 }, false)

    expect(editor.nodes.value[0]).toMatchObject({
      x: 0,
      y: 0,
      w: 1920,
      h: 100,
    })
  })

  /** 验证按指定落点添加节点时正确应用父层与坐标。 */
  it('落点添加落在指定位置与指定父层', () => {
    const { editor, actions } = setupPinned([
      node('box', { moduleType: BOX.type }),
    ])

    expect(actions.addModuleAt(LEAF, { parentId: 'box', x: 40, y: 30 })).toBe(
      true,
    )

    const added = editor.nodes.value.find((item) => item.parentId === 'box')
    expect(added?.x).toBe(40)
    expect(added?.y).toBe(30)
    expect(added?.w).toBe(120)
    expect(editor.selectedId.value).toBe(added?.id)
  })
})
