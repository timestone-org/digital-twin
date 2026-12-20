/** @fileoverview 验证编辑器撤销重做历史的单步记录、连续输入合并、容量上限与基线重置行为。 */
import { describe, expect, it } from 'vitest'
import type { DashboardNodePayload } from '@dt/contracts'

import { useEditorHistory } from '@/composables/useEditorHistory'

/**
 * 构造包含单节点标题的测试快照。
 * @param title 节点标题文本
 */
function snapshot(title: string): readonly DashboardNodePayload[] {
  return [
    {
      id: 'n1',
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
      configJson: { title },
      createdAt: '',
      updatedAt: '',
      bindings: [],
    },
  ]
}

/**
 * 读取快照中首个节点的标题字段。
 * @param nodes 节点快照列表
 */
function titleOf(nodes: readonly DashboardNodePayload[]): unknown {
  return nodes[0]?.configJson.title
}

/** 验证无合并键时的单步历史记录与撤销。 */
describe('结构性改动', () => {
  /** 验证每次提交独立成步并可逐级撤销。 */
  it('每一笔各成一步，撤销回到上一步', () => {
    const history = useEditorHistory(snapshot('零'))

    history.commit(snapshot('一'))
    history.commit(snapshot('二'))

    expect(history.canUndo.value).toBe(true)
    history.undo()
    expect(titleOf(history.present.value)).toBe('一')
    history.undo()
    expect(titleOf(history.present.value)).toBe('零')
    expect(history.canUndo.value).toBe(false)
  })

  /** 验证相同引用重复提交不会产生新历史记录。 */
  it('同一份引用再记一次不算一步', () => {
    const initial = snapshot('零')
    const history = useEditorHistory(initial)

    history.commit(initial)

    expect(history.canUndo.value).toBe(false)
  })
})

/** 验证连续输入的合并与窗口关闭行为。 */
describe('连续输入的合并', () => {
  /** 验证相同合并键的连续提交可一次撤销。 */
  it('同一个合并键的几笔并成一笔，一次撤销回到输入之前', () => {
    const history = useEditorHistory(snapshot(''))

    history.commit(snapshot('北'), 'n1:title')
    history.commit(snapshot('北京'), 'n1:title')
    history.commit(snapshot('北京市'), 'n1:title')

    expect(titleOf(history.present.value)).toBe('北京市')
    history.undo()
    expect(titleOf(history.present.value)).toBe('')
  })

  /** 验证切换合并键会创建新的历史步骤。 */
  it('换一个合并键就另起一步', () => {
    const history = useEditorHistory(snapshot(''))

    history.commit(snapshot('甲'), 'n1:title')
    history.commit(snapshot('乙'), 'n2:title')

    history.undo()
    expect(titleOf(history.present.value)).toBe('甲')
  })

  /** 验证刷出合并窗口后相同键会另起一步。 */
  it('flush 之后同一个合并键也另起一步', () => {
    const history = useEditorHistory(snapshot(''))

    history.commit(snapshot('甲'), 'n1:title')
    history.flush()
    history.commit(snapshot('甲乙'), 'n1:title')

    history.undo()
    expect(titleOf(history.present.value)).toBe('甲')
  })

  /** 验证撤销会关闭合并窗口以免后续输入被错误合并。 */
  it('撤销先关掉合并窗口：撤销之后的输入另起一步，不会并进被撤销的那一笔', () => {
    const history = useEditorHistory(snapshot('零'))

    history.commit(snapshot('一'), 'n1:title')
    history.undo()
    expect(titleOf(history.present.value)).toBe('零')

    history.commit(snapshot('二'), 'n1:title')
    history.undo()

    expect(titleOf(history.present.value)).toBe('零')
  })
})

/** 验证历史重做栈行为。 */
describe('重做', () => {
  /** 验证撤销后可通过重做恢复状态。 */
  it('撤销之后能重做回去', () => {
    const history = useEditorHistory(snapshot('零'))

    history.commit(snapshot('一'))
    history.undo()
    expect(history.canRedo.value).toBe(true)
    history.redo()

    expect(titleOf(history.present.value)).toBe('一')
    expect(history.canRedo.value).toBe(false)
  })

  /** 验证提交新步骤会清空重做栈。 */
  it('新的一笔清空重做栈', () => {
    const history = useEditorHistory(snapshot('零'))

    history.commit(snapshot('一'))
    history.undo()
    history.commit(snapshot('二'))

    expect(history.canRedo.value).toBe(false)
  })

  /** 验证重做栈为空时重做不改变当前状态。 */
  it('重做栈空时按重做没有任何变化', () => {
    const history = useEditorHistory(snapshot('零'))

    history.redo()

    expect(titleOf(history.present.value)).toBe('零')
  })
})

/** 验证历史容量限制与基线重置。 */
describe('栈深与重置', () => {
  /** 验证超出上限时丢弃最早的历史记录。 */
  it('超过上限时最早的一笔被挤掉', () => {
    const history = useEditorHistory(snapshot('0'), 2)

    history.commit(snapshot('1'))
    history.commit(snapshot('2'))
    history.commit(snapshot('3'))
    history.undo()
    history.undo()

    expect(titleOf(history.present.value)).toBe('1')
    expect(history.canUndo.value).toBe(false)
  })

  /** 验证重置操作清空历史栈并更新当前基线。 */
  it('reset 丢掉全部历史并换掉基线', () => {
    const history = useEditorHistory(snapshot('零'))

    history.commit(snapshot('一'))
    history.reset(snapshot('新'))

    expect(titleOf(history.present.value)).toBe('新')
    expect(history.canUndo.value).toBe(false)
    expect(history.canRedo.value).toBe(false)
  })
})
