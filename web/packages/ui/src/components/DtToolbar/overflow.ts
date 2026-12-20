/**
 * @fileoverview 工具栏溢出布局计算工具，提供可见与溢出项划分、分组与提示文本生成。
 */
import type { DtToolbarAttention, DtToolbarItem } from '@dt/contracts'

export const DEFAULT_TOOLBAR_PRIORITY = 50 // 工具项默认优先级
export const DEFAULT_TOOLBAR_ITEM_WIDTH = 36 // 工具项默认宽度（px）
export const DEFAULT_TOOLBAR_TRIGGER_WIDTH = 36 // 溢出触发按钮默认宽度（px）
export const DEFAULT_TOOLBAR_GAP = 4 // 工具项默认间距（px）
export const DEFAULT_TOOLBAR_SEPARATOR_WIDTH = 9 // 分隔线默认占用宽度（px）
export const DEFAULT_TOOLBAR_HYSTERESIS_PX = 4 // 溢出回退迟滞像素阈值

/** 参与溢出布局测量的单个工具项条目。 */
export interface ToolbarMeasureEntry {
  id: string
  priority?: number | undefined
  group?: string | undefined
  pinned?: boolean | undefined
  overflowOnly?: boolean | undefined
  width: number
}

/** 计算工具栏溢出方案所需的宽度与条目输入。 */
export interface ToolbarOverflowInput {
  containerWidth: number
  startWidth: number
  endWidth: number
  hasStart: boolean
  hasEnd: boolean
  overflowTriggerWidth: number
  gap: number
  separatorWidth: number
  hysteresisPx: number
  previousOverflowIds: ReadonlySet<string>
  items: readonly ToolbarMeasureEntry[]
}

/** 工具栏可见项与溢出项的划分结果。 */
export interface ToolbarOverflowPlan {
  visibleIds: readonly string[]
  overflowIds: readonly string[]
  dynamicOverflowCount: number
}

/** 溢出菜单中的单个分组分区。 */
export interface OverflowSection {
  title: string
  items: readonly DtToolbarItem[]
}

// 关注级别权重顺序
const ATTENTION_RANK: Record<DtToolbarAttention, number> = {
  primary: 1,
  warning: 2,
  danger: 3,
}

/**
 * 计算给定可见项集合与常驻区的总占用宽度。
 * @param visible 可见工具项测量条目
 * @param input 布局测量输入参数
 * @param hasOverflowTrigger 是否计入溢出触发按钮宽度
 */
function measureBarWidth(
  visible: readonly ToolbarMeasureEntry[],
  input: ToolbarOverflowInput,
  hasOverflowTrigger: boolean,
): number {
  let total = 0
  let count = 0

  /**
   * 累加单个渲染单元宽度及前序间距。
   * @param width 单元宽度（px）
   */
  const addUnit = (width: number): void => {
    if (count > 0) total += input.gap
    total += width
    count += 1
  }

  if (input.hasStart && input.startWidth > 0) addUnit(input.startWidth)
  if (
    input.hasStart &&
    input.startWidth > 0 &&
    (visible.length > 0 || hasOverflowTrigger)
  ) {
    addUnit(input.separatorWidth)
  }

  for (let index = 0; index < visible.length; index += 1) {
    const entry = visible[index]
    if (entry === undefined) continue
    if (index > 0 && needsToolbarSeparator(visible[index - 1], entry)) {
      addUnit(input.separatorWidth)
    }
    addUnit(entry.width)
  }

  if (hasOverflowTrigger) addUnit(input.overflowTriggerWidth)

  if (input.hasEnd && input.endWidth > 0) {
    if (count > 0) addUnit(input.separatorWidth)
    addUnit(input.endWidth)
  }

  return total
}

/**
 * 判断相邻两个工具项之间是否需要分隔线。
 * @param previous 前一个工具项
 * @param current 当前工具项
 */
export function needsToolbarSeparator(
  previous: Pick<DtToolbarItem, 'group'> | undefined,
  current: Pick<DtToolbarItem, 'group'> | undefined,
): boolean {
  if (previous === undefined || current === undefined) return false
  if (previous.group === undefined && current.group === undefined) return false
  return previous.group !== current.group
}

/**
 * 按可用宽度与优先级计算可见项与溢出项集合。
 * @param input 布局测量输入参数
 */
export function planToolbarOverflow(
  input: ToolbarOverflowInput,
): ToolbarOverflowPlan {
  const staticOverflow = input.items.filter(
    (item) => item.overflowOnly === true,
  )
  const candidates = input.items.filter((item) => item.overflowOnly !== true)

  if (input.containerWidth <= 0) {
    return {
      visibleIds: candidates.map((item) => item.id),
      overflowIds: staticOverflow.map((item) => item.id),
      dynamicOverflowCount: 0,
    }
  }

  const hasStaticOverflow = staticOverflow.length > 0
  const fullWidth = measureBarWidth(candidates, input, hasStaticOverflow)
  const extraBuffer =
    input.previousOverflowIds.size > staticOverflow.length
      ? input.hysteresisPx
      : 0

  if (fullWidth + extraBuffer <= input.containerWidth) {
    return {
      visibleIds: candidates.map((item) => item.id),
      overflowIds: staticOverflow.map((item) => item.id),
      dynamicOverflowCount: 0,
    }
  }

  const chosen = new Set<string>()
  for (const item of candidates) {
    if (item.pinned === true) chosen.add(item.id)
  }

  const flexible = candidates
    .map((item, order) => ({ item, order }))
    .filter(({ item }) => item.pinned !== true)
    .sort((left, right) => {
      const diff =
        (left.item.priority ?? DEFAULT_TOOLBAR_PRIORITY) -
        (right.item.priority ?? DEFAULT_TOOLBAR_PRIORITY)
      return diff !== 0 ? diff : left.order - right.order
    })

  for (const { item } of flexible) {
    const trial = new Set(chosen)
    trial.add(item.id)
    const trialVisible = candidates.filter((entry) => trial.has(entry.id))
    const required = measureBarWidth(trialVisible, input, true)
    const buffer = input.previousOverflowIds.has(item.id)
      ? input.hysteresisPx
      : 0
    if (required + buffer <= input.containerWidth) {
      chosen.add(item.id)
    } else {
      break
    }
  }

  const visibleIds = candidates
    .filter((item) => chosen.has(item.id))
    .map((item) => item.id)
  const dynamicOverflow = candidates.filter((item) => !chosen.has(item.id))
  const overflowIds = [
    ...dynamicOverflow.map((item) => item.id),
    ...staticOverflow.map((item) => item.id),
  ]

  return {
    visibleIds,
    overflowIds,
    dynamicOverflowCount: dynamicOverflow.length,
  }
}

/**
 * 将溢出项按分组名称聚合成有序分区列表。
 * @param items 溢出工具项列表
 */
export function groupOverflowItems(
  items: readonly DtToolbarItem[],
): OverflowSection[] {
  const sections: OverflowSection[] = []
  const byTitle = new Map<string, DtToolbarItem[]>()

  for (const item of items) {
    const title = item.group ?? ''
    const existing = byTitle.get(title)
    if (existing !== undefined) {
      existing.push(item)
    } else {
      const list = [item]
      byTitle.set(title, list)
      sections.push({ title, items: list })
    }
  }

  return sections
}

/**
 * 提取溢出项中的最高关注级别。
 * @param items 溢出工具项列表
 */
export function resolveOverflowAttention(
  items: readonly DtToolbarItem[],
): DtToolbarAttention | undefined {
  let highest: DtToolbarAttention | undefined
  for (const item of items) {
    if (item.attention === undefined) continue
    if (
      highest === undefined ||
      ATTENTION_RANK[item.attention] > ATTENTION_RANK[highest]
    ) {
      highest = item.attention
    }
  }
  return highest
}

/**
 * 生成溢出触发按钮的悬浮提示文本。
 * @param moreLabel 更多操作的基础标签
 * @param items 溢出工具项列表
 * @param maxNames 最多展示的工具项名称数量
 */
export function formatOverflowTooltip(
  moreLabel: string,
  items: readonly DtToolbarItem[],
  maxNames = 4,
): string {
  if (items.length === 0) return moreLabel
  const names = items.slice(0, maxNames).map((item) => item.label)
  const suffix = items.length > maxNames ? '等' : ''
  return `${moreLabel}（${items.length}）：${names.join('、')}${suffix}`
}
