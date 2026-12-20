/** @fileoverview 大纲行拖入文件夹的悬停校验与落下回调规则测试。 */
import { describe, expect, it, vi } from 'vitest'

import { useOutlineDrag } from '@/pages/TwinEditor/scripts/useOutlineDrag'
import type {
  TwinOutlineFolderView,
  TwinOutlineRow,
} from '@/pages/TwinEditor/scripts/outlineNodes'

/**
 * 构造测试用大纲行数据。
 * @param over 需要覆盖的大纲行字段
 */
function row(over: Partial<TwinOutlineRow> = {}): TwinOutlineRow {
  return {
    key: 'anchors:0:a1',
    id: 'a1',
    kind: 'anchors',
    index: 1,
    label: '进水温度',
    meta: '',
    visible: true,
    flagged: false,
    canMoveUp: false,
    canMoveDown: false,
    ...over,
  }
}

/**
 * 构造测试用文件夹视图数据。
 * @param over 需要覆盖的文件夹视图字段
 */
function folder(
  over: Partial<TwinOutlineFolderView> = {},
): TwinOutlineFolderView {
  return {
    key: 'folder:f1',
    id: 'f1',
    kind: 'anchors',
    label: '温度组',
    rows: [],
    ...over,
  }
}

/** 构造可断言默认行为拦截的拖拽事件。 */
function dragEventOf(): {
  event: DragEvent
  prevent: ReturnType<typeof vi.fn>
} {
  const event = new Event('dragover') as DragEvent
  const prevent = vi.fn()
  event.preventDefault = prevent
  return { event, prevent }
}

/** 测试拖拽悬停合法性判定与高亮状态。 */
describe('悬停', () => {
  /** 验证悬停同类型文件夹时允许放置并设置高亮。 */
  it('同段的夹是合法落点：preventDefault 并亮环', () => {
    const drag = useOutlineDrag(vi.fn())
    const { event, prevent } = dragEventOf()

    drag.start(row(), null)
    drag.over(folder(), event)

    expect(prevent).toHaveBeenCalled()
    expect(drag.dropFolderId.value).toBe('f1')
  })

  /** 验证未开始拖拽时悬停不触发高亮或拦截。 */
  it('没在拖时悬停不亮环', () => {
    const drag = useOutlineDrag(vi.fn())
    const { event, prevent } = dragEventOf()

    drag.over(folder(), event)

    expect(prevent).not.toHaveBeenCalled()
    expect(drag.dropFolderId.value).toBeNull()
  })

  /** 验证悬停不同类型文件夹时拒绝放置。 */
  it('别的段的夹不是落点', () => {
    const drag = useOutlineDrag(vi.fn())
    const { event, prevent } = dragEventOf()

    drag.start(row({ kind: 'parts', id: 'p1' }), null)
    drag.over(folder(), event)

    expect(prevent).not.toHaveBeenCalled()
    expect(drag.dropFolderId.value).toBeNull()
  })

  /** 验证拖回原所属文件夹时不触发高亮或拦截。 */
  it('拖回自己所在的夹是空操作，不亮环', () => {
    const drag = useOutlineDrag(vi.fn())
    const { event, prevent } = dragEventOf()

    drag.start(row(), 'f1')
    drag.over(folder(), event)

    expect(prevent).not.toHaveBeenCalled()
  })
})

/** 测试拖拽放下回调与状态清理。 */
describe('落下', () => {
  /** 验证合法放下触发回调并清空高亮状态。 */
  it('合法落点回调夹 id 与行实体 id，状态清零', () => {
    const onDrop = vi.fn()
    const drag = useOutlineDrag(onDrop)

    drag.start(row(), null)
    drag.over(folder(), dragEventOf().event)
    drag.drop(folder())

    expect(onDrop).toHaveBeenCalledWith('f1', 'a1')
    expect(drag.dropFolderId.value).toBeNull()
  })

  /** 验证跨文件夹拖放触发目标文件夹回调。 */
  it('从一个夹拖进另一个夹也落得下', () => {
    const onDrop = vi.fn()
    const drag = useOutlineDrag(onDrop)

    drag.start(row(), 'f1')
    drag.drop(folder({ key: 'folder:f2', id: 'f2' }))

    expect(onDrop).toHaveBeenCalledWith('f2', 'a1')
  })

  /** 验证拖回原所属文件夹不触发回调。 */
  it('拖回自己所在的夹不回调', () => {
    const onDrop = vi.fn()
    const drag = useOutlineDrag(onDrop)

    drag.start(row(), 'f1')
    drag.drop(folder())

    expect(onDrop).not.toHaveBeenCalled()
  })

  /** 验证重复放下不会复用已完成的拖拽起点。 */
  it('drop 之后再 drop 不借用上一次的起点', () => {
    const onDrop = vi.fn()
    const drag = useOutlineDrag(onDrop)

    drag.start(row(), null)
    drag.drop(folder())
    drag.drop(folder())

    expect(onDrop).toHaveBeenCalledTimes(1)
  })

  /** 验证拖拽结束清空状态并阻止后续放下回调。 */
  it('dragend 清干净拖拽态与高亮', () => {
    const onDrop = vi.fn()
    const drag = useOutlineDrag(onDrop)

    drag.start(row(), null)
    drag.over(folder(), dragEventOf().event)
    drag.end()

    expect(drag.dropFolderId.value).toBeNull()
    drag.drop(folder())
    expect(onDrop).not.toHaveBeenCalled()
  })
})
