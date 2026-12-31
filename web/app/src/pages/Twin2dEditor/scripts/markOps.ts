/**
 * @fileoverview 标注实体的纯变更操作，支持新增、更新、复制、删除、层序调整、平移以及对齐与分布。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Pt, Twin2dConfig, Twin2dMark, Twin2dMarkKind } from '@dt/twin2d'

import { markSnapBox } from './entityBoxes'
import {
  TWIN_2D_NOTHING_REMOVED,
  alignDeltas,
  distributeDeltas,
  freshTwin2dId,
  newTwin2dId,
  orderList,
  twin2dRemoval,
} from './nodeOps'
import type {
  Twin2dAdded,
  Twin2dAlignEdge,
  Twin2dCopied,
  Twin2dDistributeAxis,
  Twin2dIdFactory,
  Twin2dOrderMove,
  Twin2dRemoval,
} from './nodeOps'
import type { Twin2dSnapBox } from './snapping'

export const TWIN_2D_MARK_ID_PREFIX = 'mark' // 标注 id 前缀
const NEW_MARK_SIZE = { w: 120, h: 80 } // 新建标注的默认尺寸
const NEW_MARK_TEXT = '文字' // 新建文字标注的默认文本

/**
 * 构造位于画布中心的新标注初始数据。
 * @param config 当前配置
 * @param kind 标注类型
 */
function markSeed(config: Twin2dConfig, kind: Twin2dMarkKind): object {
  const { width, height } = config.canvas
  const x = Math.round(width / 2 - NEW_MARK_SIZE.w / 2)
  const y = Math.round(height / 2 - NEW_MARK_SIZE.h / 2)
  const mid = Math.round(height / 2)
  if (kind === 'line') {
    return { kind, x, y: mid, x2: x + NEW_MARK_SIZE.w, y2: mid }
  }
  const text = kind === 'text' ? NEW_MARK_TEXT : ''
  return { kind, x, y, ...NEW_MARK_SIZE, text }
}

/**
 * 收集列表中的全部标识集合。
 * @param list 含 id 字段的条目列表
 */
function idsOf(list: readonly { id: string }[]): Set<string> {
  return new Set(list.map((item) => item.id))
}

/**
 * 返回整体平移后的标注副本。
 * @param mark 目标标注
 * @param at 位移量
 */
function movedMark(mark: Twin2dMark, at: Pt): Twin2dMark {
  return {
    ...mark,
    x: mark.x + at.x,
    y: mark.y + at.y,
    x2: mark.x2 + at.x,
    y2: mark.y2 + at.y,
  }
}

/**
 * 提取指定标注的标识与包围盒（保持文档顺序）。
 * @param marks 标注列表
 * @param ids 待筛选的标注 id
 */
function pickedMarkBoxes(
  marks: readonly Twin2dMark[],
  ids: readonly string[],
): { ids: readonly string[]; boxes: readonly Twin2dSnapBox[] } {
  const picked = new Set(ids)
  const inside = marks.filter((mark) => picked.has(mark.id))
  return {
    ids: inside.map((mark) => mark.id),
    boxes: inside.map(markSnapBox),
  }
}

/**
 * 按 id 为对应标注应用位移，无实际移动时返回原配置。
 * @param config 当前配置
 * @param ids 目标标注 id 列表
 * @param deltas 与 ids 一一对应的位移量
 */
function withMarkDeltas(
  config: Twin2dConfig,
  ids: readonly string[],
  deltas: readonly Pt[],
): Twin2dConfig {
  const map = new Map(ids.map((id, index) => [id, deltas[index]]))
  const still = [...map.values()].every(
    (at) => at === undefined || (at.x === 0 && at.y === 0),
  )
  if (still) return config
  return {
    ...config,
    marks: config.marks.map((mark) => {
      const at = map.get(mark.id)
      if (at === undefined || (at.x === 0 && at.y === 0)) return mark
      return movedMark(mark, at)
    }),
  }
}

/**
 * 新增一条标注并追加到末尾。
 * @param config 当前配置
 * @param kind 标注类型
 * @param makeId 可选的 id 生成函数
 */
export function addMark(
  config: Twin2dConfig,
  kind: Twin2dMarkKind,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = freshTwin2dId(TWIN_2D_MARK_ID_PREFIX, idsOf(config.marks), makeId)
  const next = normalizeTwin2dConfig({
    ...config,
    marks: [...config.marks, { ...markSeed(config, kind), id }],
  })
  const landed = next.marks.some((mark) => mark.id === id)
  return landed ? { config: next, id } : { config, id: null }
}

/**
 * 更新指定标注的字段，标注不存在时返回原配置。
 * @param config 当前配置
 * @param id 目标标注 id
 * @param patch 待更新字段
 */
export function updateMark(
  config: Twin2dConfig,
  id: string,
  patch: Partial<Omit<Twin2dMark, 'id'>>,
): Twin2dConfig {
  if (!config.marks.some((mark) => mark.id === id)) return config
  return {
    ...config,
    marks: config.marks.map((mark) =>
      mark.id === id ? { ...mark, ...patch } : mark,
    ),
  }
}

/**
 * 复制指定标注并在各自后方插入偏移副本。
 * @param config 当前配置
 * @param ids 待复制的标注 id 列表
 * @param offset 副本相对原件的位移量
 * @param makeId 可选的 id 生成函数
 */
export function duplicateMarks(
  config: Twin2dConfig,
  ids: readonly string[],
  offset: Pt,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dCopied {
  const picked = new Set(ids)
  const taken = idsOf(config.marks)
  const copies: string[] = []
  const marks: Twin2dMark[] = []
  for (const mark of config.marks) {
    marks.push(mark)
    if (!picked.has(mark.id)) continue
    const id = freshTwin2dId(TWIN_2D_MARK_ID_PREFIX, taken, makeId)
    taken.add(id)
    copies.push(id)
    marks.push({ ...movedMark(mark, offset), id })
  }
  if (copies.length === 0) return { config, ids: [] }
  return { config: normalizeTwin2dConfig({ ...config, marks }), ids: copies }
}

/**
 * 删除指定标注列表。
 * @param config 当前配置
 * @param ids 待删除的标注 id 列表
 */
export function removeMarks(
  config: Twin2dConfig,
  ids: readonly string[],
): Twin2dRemoval {
  const doomed = new Set(ids)
  const kept = config.marks.filter((mark) => !doomed.has(mark.id))
  if (kept.length === config.marks.length) {
    return { config, removed: TWIN_2D_NOTHING_REMOVED }
  }
  return twin2dRemoval(
    config,
    normalizeTwin2dConfig({ ...config, marks: kept }),
  )
}

/**
 * 调整指定标注的层序位置。
 * @param config 当前配置
 * @param ids 目标标注 id 列表
 * @param move 层序移动方式
 */
export function orderMarks(
  config: Twin2dConfig,
  ids: readonly string[],
  move: Twin2dOrderMove,
): Twin2dConfig {
  const marks = orderList(config.marks, ids, move)
  return marks === config.marks ? config : { ...config, marks }
}

/**
 * 整体平移指定标注列表，无有效移动时返回原配置。
 * @param config 当前配置
 * @param ids 目标标注 id 列表
 * @param at 位移量
 */
export function moveMarks(
  config: Twin2dConfig,
  ids: readonly string[],
  at: Pt,
): Twin2dConfig {
  return withMarkDeltas(
    config,
    ids,
    ids.map(() => at),
  )
}

/**
 * 将指定标注对齐到其外接范围的指定边。
 * @param config 当前配置
 * @param ids 目标标注 id 列表
 * @param edge 对齐边类型
 */
export function alignMarks(
  config: Twin2dConfig,
  ids: readonly string[],
  edge: Twin2dAlignEdge,
): Twin2dConfig {
  const picked = pickedMarkBoxes(config.marks, ids)
  return withMarkDeltas(config, picked.ids, alignDeltas(picked.boxes, edge))
}

/**
 * 将指定标注沿指定轴等距分布。
 * @param config 当前配置
 * @param ids 目标标注 id 列表
 * @param axis 分布轴向
 */
export function distributeMarks(
  config: Twin2dConfig,
  ids: readonly string[],
  axis: Twin2dDistributeAxis,
): Twin2dConfig {
  const picked = pickedMarkBoxes(config.marks, ids)
  return withMarkDeltas(
    config,
    picked.ids,
    distributeDeltas(picked.boxes, axis),
  )
}
