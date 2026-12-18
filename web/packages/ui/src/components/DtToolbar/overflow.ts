/**
 * @fileoverview DtToolbar 的纯布局计算：按优先级规划可见/溢出集合、组间分隔线、
 * 溢出分组与告警态透传。不触碰 DOM，供组件与单元测试直接复用。
 */
import type { DtToolbarAttention, DtToolbarItem } from '@dt/contracts'

export const DEFAULT_TOOLBAR_PRIORITY = 50
export const DEFAULT_TOOLBAR_ITEM_WIDTH = 36
export const DEFAULT_TOOLBAR_TRIGGER_WIDTH = 36
export const DEFAULT_TOOLBAR_GAP = 4
export const DEFAULT_TOOLBAR_SEPARATOR_WIDTH = 9
export const DEFAULT_TOOLBAR_HYSTERESIS_PX = 4

export interface ToolbarMeasureEntry {
  id: string
  priority?: number | undefined
  group?: string | undefined
  pinned?: boolean | undefined
  overflowOnly?: boolean | undefined
  width: number
}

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

export interface ToolbarOverflowPlan {
  visibleIds: readonly string[]
  overflowIds: readonly string[]
  dynamicOverflowCount: number
}

export interface OverflowSection {
  title: string
  items: readonly DtToolbarItem[]
}

const ATTENTION_RANK: Record<DtToolbarAttention, number> = {
  primary: 1,
  warning: 2,
  danger: 3,
}

/** 计算一组可见项与前后常驻区拼在一起的总宽度（含间距与组间分隔线）。 */
function measureBarWidth(
  visible: readonly ToolbarMeasureEntry[],
  input: ToolbarOverflowInput,
  hasOverflowTrigger: boolean,
): number {
  let total = 0
  let count = 0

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

/** 相邻两项至少有一方声明了 group 且组名不同时插入竖分隔线。 */
export function needsToolbarSeparator(
  previous: Pick<DtToolbarItem, 'group'> | undefined,
  current: Pick<DtToolbarItem, 'group'> | undefined,
): boolean {
  if (previous === undefined || current === undefined) return false
  if (previous.group === undefined && current.group === undefined) return false
  return previous.group !== current.group
}

/** 按可用宽度与优先级计算可见项与溢出项，保持原声明顺序。 */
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

/** 将溢出项按 group 聚合成有序分区，保持首次出现顺序。 */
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

/** 聚合溢出项里的最高关注级别（danger > warning > primary），供触发器透出提醒。 */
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

/** 构造溢出触发器的悬浮提示，列出前若干个被收纳动作名称。 */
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
