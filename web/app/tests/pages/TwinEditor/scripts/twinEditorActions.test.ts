/** @fileoverview 孪生编辑器大纲增删改移、手柄变换、字段合并与文件夹操作的测试。 */
import type { BindingPayload } from '@dt/contracts'
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it, vi } from 'vitest'

import { createTwinDoc } from '@/pages/TwinEditor/scripts/twinDoc'
import { createTwinEditorActions } from '@/pages/TwinEditor/scripts/twinEditorActions'

/**
 * 构造测试用绑定记录。
 * @param fieldKey 绑定字段键
 */
function binding(fieldKey: string): BindingPayload {
  return {
    id: fieldKey,
    nodeId: 'n1',
    fieldKey,
    sourceKind: 'opcua',
    nodeKey: fieldKey,
    staticValueJson: null,
    computeJson: null,
    transformJson: null,
    detailJson: null,
    createdAt: '2026-08-15T00:00:00Z',
    updatedAt: '2026-08-15T00:00:00Z',
  }
}

/**
 * 创建测试用文档态、选中回调与编辑器动作集。
 * @param raw 初始原始配置
 * @param bindings 初始绑定列表
 */
function setup(raw: Record<string, unknown>, bindings: BindingPayload[] = []) {
  const doc = createTwinDoc({
    config: normalizeTwinConfig(raw),
    bindings,
  })
  const select = vi.fn()
  return { doc, select, actions: createTwinEditorActions(doc, select) }
}

/** 测试新增实体行为。 */
describe('新增', () => {
  /** 验证新增实体后自动选中新实体。 */
  it('新增之后选中挪到新实体上', () => {
    const { actions, select, doc } = setup({})

    actions.add('anchors')

    const created = doc.config.value.anchors[0]
    expect(created).toBeDefined()
    expect(select).toHaveBeenCalledWith({ kind: 'anchors', id: created?.id })
  })
})

/** 测试按拾取点新建实体行为。 */
describe.each(['anchors', 'panels'] as const)('按拾取点新建 %s', (kind) => {
  /** 验证新实体落在给定坐标并自动选中。 */
  it('新实体落在给定坐标上，选中挪过去', () => {
    const { actions, select, doc } = setup({})

    actions.addAt(kind, [3, 2, 1])

    const created = doc.config.value[kind][0]
    expect(created?.position).toEqual([3, 2, 1])
    expect(select).toHaveBeenCalledWith({ kind, id: created?.id })
  })

  /** 验证撤销移除新实体、重做恢复拾取位置。 */
  it('撤销一步完全移除新实体，重做恢复拾取位置', () => {
    const { actions, doc } = setup({})

    actions.addAt(kind, [3, 2, 1])
    doc.undo()

    expect(doc.config.value[kind]).toHaveLength(0)
    expect(doc.canUndo.value).toBe(false)
    doc.redo()
    expect(doc.config.value[kind][0]?.position).toEqual([3, 2, 1])
  })

  /** 验证无效文件夹不会创建实体或产生撤销记录。 */
  it('不存在或异类文件夹不产生实体或撤销记录', () => {
    const { actions, select, doc } = setup({
      folders: [{ id: 'other', kind: 'parts', name: '部件组', itemIds: [] }],
    })

    actions.addAt(kind, [1, 2, 3], 'other')
    actions.addAt(kind, [1, 2, 3], 'missing')

    expect(doc.config.value[kind]).toEqual([])
    expect(doc.canUndo.value).toBe(false)
    expect(select).not.toHaveBeenCalled()
  })
})

/** 测试手柄变换提交行为。 */
describe('手柄改动落盘', () => {
  /** 验证信息牌位置与旋转一并保存。 */
  it('信息牌的旋转跟着位置一起落', () => {
    const { actions, doc } = setup({
      panels: [{ id: 'n1', position: [0, 0, 0] }],
    })

    actions.transformEntity({
      kind: 'panels',
      id: 'n1',
      position: [1, 2, 3],
      direction: null,
      rotation: [0, 45, 0],
    })
    actions.endTransform()

    const panel = doc.config.value.panels[0]
    expect(panel?.position).toEqual([1, 2, 3])
    expect(panel?.rotation).toEqual([0, 45, 0])
  })

  /** 验证仅平移时保留原有旋转角度。 */
  it('平移改动不带旋转时，原有旋转不动', () => {
    const { actions, doc } = setup({
      panels: [{ id: 'n1', position: [0, 0, 0], rotation: [0, 30, 0] }],
    })

    actions.transformEntity({
      kind: 'panels',
      id: 'n1',
      position: [5, 0, 0],
      direction: null,
      rotation: null,
    })
    actions.endTransform()

    expect(doc.config.value.panels[0]?.rotation).toEqual([0, 30, 0])
  })
})

/** 测试删除与重排时绑定迁移行为。 */
describe('删除与重排会连带搬绑定', () => {
  /** 验证删除中间锚点后后续绑定索引前移。 */
  it('删中间那个锚点，后面的绑定整体前移', () => {
    const { actions, doc } = setup(
      { anchors: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }] },
      [binding('anchorValues[2].value')],
    )

    actions.remove('anchors', 'a2')

    expect(doc.bindings.value[0]?.fieldKey).toBe('anchorValues[1].value')
  })

  /** 验证上移锚点时对应绑定同步移动。 */
  it('上移一个锚点，绑定跟着它走', () => {
    const { actions, doc } = setup({ anchors: [{ id: 'a1' }, { id: 'a2' }] }, [
      binding('anchorValues[1].value'),
    ])

    actions.move('anchors', 'a2', -1)

    expect(doc.bindings.value[0]?.fieldKey).toBe('anchorValues[0].value')
  })
})

/** 测试复制实体行为。 */
describe('复制', () => {
  /** 验证复制实体后自动选中新副本。 */
  it('复制之后选中挪到副本上', () => {
    const { actions, select, doc } = setup({ anchors: [{ id: 'a1' }] })

    actions.duplicate('anchors', 'a1')

    const copy = doc.config.value.anchors[1]
    expect(copy).toBeDefined()
    expect(select).toHaveBeenCalledWith({ kind: 'anchors', id: copy?.id })
  })

  /** 验证复制不存在的实体不改变文档与选中状态。 */
  it('复制不存在的实体时不动文档、也不改选中', () => {
    const { actions, select, doc } = setup({ anchors: [{ id: 'a1' }] })

    actions.duplicate('anchors', 'nope')

    expect(doc.canUndo.value).toBe(false)
    expect(select).not.toHaveBeenCalled()
  })
})

/** 测试单例配置段更新行为。 */
describe('单例段', () => {
  /** 验证可通过 patchConfig 更新模型配置段。 */
  it('patchConfig 换掉模型那一段', () => {
    const { actions, doc } = setup({})

    actions.patchConfig({
      model: { ...doc.config.value.model, scale: 2 },
    })

    expect(doc.config.value.model.scale).toBe(2)
  })
})

/** 测试检查器连续编辑同一字段时的撤销合并行为。 */
describe('检查器里连续改同一个字段', () => {
  /**
   * 修改第一张信息牌的名称。
   * @param actions 编辑器动作集
   * @param doc 测试文档态
   * @param name 目标名称
   */
  function renamePanel(
    actions: ReturnType<typeof setup>['actions'],
    doc: ReturnType<typeof setup>['doc'],
    name: string,
  ): void {
    actions.patchInspector({
      panels: doc.config.value.panels.map((panel, index) =>
        index === 0 ? { ...panel, name } : panel,
      ),
    })
  }

  /** 验证同一字段连续输入合并为单步撤销。 */
  it('逐字输入合成一次撤销', () => {
    const { actions, doc } = setup({ panels: [{ id: 'p1', name: '' }] })

    renamePanel(actions, doc, '一')
    renamePanel(actions, doc, '一号')
    renamePanel(actions, doc, '一号泵')
    doc.undo()

    expect(doc.config.value.panels[0]?.name).toBe('')
    expect(doc.canUndo.value).toBe(false)
  })

  /** 验证切换编辑字段时另起撤销帧。 */
  it('换了一个字段就另起一帧', () => {
    const { actions, doc } = setup({ panels: [{ id: 'p1', name: '' }] })

    renamePanel(actions, doc, '泵')
    actions.patchInspector({
      panels: doc.config.value.panels.map((panel) => ({
        ...panel,
        position: [1, 2, 3],
      })),
    })
    doc.undo()

    expect(doc.config.value.panels[0]?.name).toBe('泵')
    expect(doc.config.value.panels[0]?.position).toEqual([0, 0, 0])
  })

  /** 验证切换编辑实体时另起撤销帧。 */
  it('换了一个实体就另起一帧', () => {
    const { actions, doc } = setup({
      anchors: [
        { id: 'a1', name: '' },
        { id: 'a2', name: '' },
      ],
    })
    /**
     * 修改指定锚点的名称。
     * @param id 锚点标识
     * @param name 新名称
     */
    const rename = (id: string, name: string): void =>
      actions.patchInspector({
        anchors: doc.config.value.anchors.map((anchor) =>
          anchor.id === id ? { ...anchor, name } : anchor,
        ),
      })

    rename('a1', '甲')
    rename('a2', '乙')
    doc.undo()

    expect(doc.config.value.anchors.map((anchor) => anchor.name)).toEqual([
      '甲',
      '',
    ])
  })

  /** 验证插入其他操作后中断连续编辑合并。 */
  it('中间插了别的操作就不再并进去', () => {
    const { actions, doc } = setup({ panels: [{ id: 'p1', name: '' }] })

    renamePanel(actions, doc, '一')
    actions.add('anchors')
    renamePanel(actions, doc, '一号')
    doc.undo()

    expect(doc.config.value.panels[0]?.name).toBe('一')
  })
})

/** 测试文件夹增删改与成员移动行为。 */
describe('文件夹', () => {
  const FOLDERED = {
    anchors: [{ id: 'a1' }, { id: 'a2' }],
    folders: [{ id: 'f1', kind: 'anchors', name: '温度组', itemIds: ['a1'] }],
  }

  /** 验证新建文件夹返回新标识并记录撤销帧。 */
  it('建夹返回夹 id，供上层立刻进入就地重命名', () => {
    const { actions, doc } = setup({})

    const id = actions.addFolder('anchors')

    expect(doc.config.value.folders[0]?.id).toBe(id)
    expect(doc.canUndo.value).toBe(true)
  })

  /** 验证文件夹重命名支持撤销恢复。 */
  it('重命名走 commit，可撤销', () => {
    const { actions, doc } = setup(FOLDERED)

    actions.renameFolder('f1', '进水段')

    expect(doc.config.value.folders[0]?.name).toBe('进水段')
    doc.undo()
    expect(doc.config.value.folders[0]?.name).toBe('温度组')
  })

  /** 验证名称未变化时不产生撤销记录。 */
  it('名字没变时不记帧', () => {
    const { actions, doc } = setup(FOLDERED)

    actions.renameFolder('f1', ' 温度组 ')

    expect(doc.canUndo.value).toBe(false)
  })

  /** 验证删除文件夹后保留原实体列表。 */
  it('删夹后成员回散行，实体数组不动', () => {
    const { actions, doc } = setup(FOLDERED)

    actions.removeFolder('f1')

    expect(doc.config.value.folders).toEqual([])
    expect(doc.config.value.anchors.map((item) => item.id)).toEqual([
      'a1',
      'a2',
    ])
  })

  /** 验证移入与移出文件夹分别记录撤销步骤。 */
  it('移入与移出各记一步，可分别撤销', () => {
    const { actions, doc } = setup(FOLDERED)

    actions.moveIntoFolder('f1', 'a2')
    expect(doc.config.value.folders[0]?.itemIds).toEqual(['a1', 'a2'])

    actions.removeFromFolder('a1')
    expect(doc.config.value.folders[0]?.itemIds).toEqual(['a2'])

    doc.undo()
    expect(doc.config.value.folders[0]?.itemIds).toEqual(['a1', 'a2'])
  })

  /** 验证建夹并移入成员可单步撤销。 */
  it('建夹并移入是一笔：撤销一步就回到「没这个夹」', () => {
    const { actions, doc } = setup({ anchors: [{ id: 'a1' }] })

    const id = actions.addFolderWithItem('anchors', 'a1')

    expect(doc.config.value.folders[0]).toMatchObject({
      id,
      itemIds: ['a1'],
    })
    doc.undo()
    expect(doc.config.value.folders).toEqual([])
    expect(doc.canUndo.value).toBe(false)
  })

  /** 验证进出文件夹不影响原有绑定索引。 */
  it('进出夹不搬绑定：文档序没变，绑定行原地不动', () => {
    const { actions, doc } = setup(FOLDERED, [binding('anchorValues[1].value')])

    actions.moveIntoFolder('f1', 'a2')

    expect(doc.bindings.value[0]?.fieldKey).toBe('anchorValues[1].value')
  })
})

/** 测试大纲跨夹放置与夹内新建行为。 */
describe('大纲快速操作', () => {
  /** 验证跨夹放置支持单步撤销与重做。 */
  it('跨夹放到指定项后，一次撤销恢复顺序与归属', () => {
    const { doc, actions } = setup({
      anchors: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
      folders: [{ id: 'f', kind: 'anchors', name: '组', itemIds: ['c'] }],
    })
    actions.place({
      kind: 'anchors',
      id: 'a',
      targetId: 'c',
      position: 'after',
    })
    expect(doc.config.value.anchors.map((item) => item.id)).toEqual([
      'b',
      'c',
      'a',
      'd',
    ])
    expect(doc.config.value.folders[0]?.itemIds).toContain('a')
    doc.undo()
    expect(doc.config.value.anchors.map((item) => item.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
    expect(doc.config.value.folders[0]?.itemIds).toEqual(['c'])
    doc.redo()
    actions.place({
      kind: 'anchors',
      id: 'a',
      targetId: 'b',
      position: 'before',
    })
    expect(doc.config.value.anchors.map((item) => item.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
    expect(doc.config.value.folders[0]?.itemIds).toEqual(['c'])
  })
  /** 验证夹内新建实体后自动选中并支持整笔撤销。 */
  it('在夹内新建、选中并整笔撤销', () => {
    const { doc, actions, select } = setup({
      folders: [{ id: 'f', kind: 'anchors', name: '组', itemIds: [] }],
    })
    actions.add('anchors', 'f')
    const id = doc.config.value.anchors[0]?.id
    expect(doc.config.value.folders[0]?.itemIds).toEqual([id])
    expect(select).toHaveBeenCalledWith({ kind: 'anchors', id })
    doc.undo()
    expect(doc.config.value.anchors).toEqual([])
    expect(doc.config.value.folders[0]?.itemIds).toEqual([])
  })
  /** 验证无效文件夹下不会创建新实体。 */
  it('不存在或异类文件夹不产生实体', () => {
    const { doc, actions } = setup({
      folders: [{ id: 'f', kind: 'parts', name: '组', itemIds: [] }],
    })
    actions.add('anchors', 'f')
    actions.add('anchors', 'missing')
    expect(doc.config.value.anchors).toEqual([])
  })
})

/** 验证跨多行放置后绑定跟随原锚点且撤销可恢复。 */
it('跨多行放置后绑定跟随原锚点，撤销恢复原字段', () => {
  const { actions, doc } = setup(
    { anchors: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
    [binding('anchorValues[0].value')],
  )
  actions.place({ kind: 'anchors', id: 'a', targetId: 'c', position: 'after' })
  expect(doc.bindings.value[0]?.fieldKey).toBe('anchorValues[2].value')
  doc.undo()
  expect(doc.bindings.value[0]?.fieldKey).toBe('anchorValues[0].value')
})
