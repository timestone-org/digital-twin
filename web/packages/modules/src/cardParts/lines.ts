/**
 * @fileoverview 卡片部件分行排版工具，按占位规则将扁平部件列表分组为行。
 */
import { CARD_PART_PLACES, type CardPartPlace } from './define'

/** 成行结果中的单个部件项及其原列表索引。 */
export interface CardLineItem<T> {
  index: number
  part: T
}

/** 排版后的单行部件分组，包含独占块或左右簇。 */
export interface CardLine<T> {
  /** 独占整行的部件项。 */
  block: CardLineItem<T> | null
  left: CardLineItem<T>[]
  right: CardLineItem<T>[]
}

/**
 * 解析部件占位方式，无法识别时回落为整行模式。
 * @param raw 原始占位值
 */
export function readPlace(raw: unknown): CardPartPlace {
  return CARD_PART_PLACES.find((one) => one === raw) ?? 'block'
}

/** 创建空的行分组对象。 */
function emptyLine<T>(): CardLine<T> {
  return { block: null, left: [], right: [] }
}

/**
 * 按占位规则将扁平部件列表转换为行数组。
 * @param parts 原始顺序的部件列表
 * @param placeOf 获取单个部件占位方式的函数
 */
export function toCardLines<T>(
  parts: readonly T[],
  placeOf: (part: T) => CardPartPlace,
): CardLine<T>[] {
  const lines: CardLine<T>[] = []
  let current: CardLine<T> | null = null
  parts.forEach((part, index) => {
    const place = placeOf(part)
    if (place === 'block') {
      lines.push({ block: { index, part }, left: [], right: [] })
      current = null
      return
    }
    if (current === null || (place === 'left' && current.right.length > 0)) {
      current = emptyLine<T>()
      lines.push(current)
    }
    current[place].push({ index, part })
  })
  return lines
}
