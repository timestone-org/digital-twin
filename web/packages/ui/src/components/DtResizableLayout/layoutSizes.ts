/** @fileoverview 可调整布局的尺寸分配、相邻区块约束与份额存档。 */
/** 布局方向类型。 */
export type LayoutDirection = 'horizontal' | 'vertical'

/** 可调整区块的配置项。 */
export interface ResizablePane {
  id: string
  label?: string
  size?: number
  minSize?: number
  maxSize?: number
}

export const HANDLE_SIZE_PX = 12 // 分隔条默认厚度（像素）。

/**
 * 生成各区块的初始份额。
 * @param panes 区块配置列表
 */
export function initialShares(panes: readonly ResizablePane[]): number[] {
  return panes.map((pane) => positiveNumber(pane.size, 1))
}

/**
 * 返回正数或默认值。
 * @param value 待校验值
 * @param fallback 默认正数
 */
function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback
}

/**
 * 解析不小于下限的最大尺寸。
 * @param limit 上限值
 * @param minSize 下限值
 */
function resolveMaxSize(limit: unknown, minSize: number): number {
  const max = positiveNumber(limit, Number.POSITIVE_INFINITY)
  return Math.max(minSize, max)
}

/**
 * 按份额与上下限分配可用空间。
 * @param shares 各区块份额
 * @param panes 区块配置列表
 * @param availablePx 可用总像素
 */
export function allocateSizes(
  shares: readonly number[],
  panes: readonly ResizablePane[],
  availablePx: number,
): { sizes: number[]; minimums: number[]; maximums: number[] } {
  const available = Math.max(0, availablePx)
  const requested = panes.map((pane) => positiveNumber(pane.minSize, 120))
  const minimumTotal = requested.reduce((total, size) => total + size, 0)
  const scale = minimumTotal > available ? available / minimumTotal : 1
  const maximum = shares.reduce(
    (largest, share) => Math.max(largest, positiveNumber(share, 1)),
    1,
  )
  const entries = panes.map((pane, index) => {
    const min = (requested[index] ?? 0) * scale
    return {
      index,
      min,
      max: resolveMaxSize(pane.maxSize, min),
      weight: positiveNumber(shares[index], 1) / maximum,
    }
  })
  const sizes = panes.map(() => 0)
  let pending = [...entries]
  let remaining = available
  while (pending.length > 0) {
    const weight = pending.reduce((total, item) => total + item.weight, 0)
    const below = pending.filter(
      (item) => (remaining * item.weight) / weight < item.min,
    )
    if (below.length > 0) {
      for (const item of below) {
        sizes[item.index] = item.min
        remaining -= item.min
      }
      pending = pending.filter((item) => !below.includes(item))
      continue
    }
    const above = pending.filter(
      (item) => (remaining * item.weight) / weight > item.max,
    )
    if (above.length > 0 && above.length < pending.length) {
      for (const item of above) {
        sizes[item.index] = item.max
        remaining -= item.max
      }
      pending = pending.filter((item) => !above.includes(item))
      continue
    }
    for (const item of pending) {
      sizes[item.index] = (remaining * item.weight) / weight
    }
    break
  }
  return {
    sizes,
    minimums: entries.map((item) => item.min),
    maximums: entries.map((item) => item.max),
  }
}

/**
 * 计算相邻区块拖动时的允许范围。
 * @param sizes 当前各区块尺寸
 * @param minimums 各区块下限尺寸
 * @param index 分隔条索引
 * @param maximums 各区块上限尺寸
 */
export function pairLimits(
  sizes: readonly number[],
  minimums: readonly number[],
  index: number,
  maximums?: readonly number[],
): { min: number; max: number } {
  const pairTotal = (sizes[index] ?? 0) + (sizes[index + 1] ?? 0)
  const leftMin = minimums[index] ?? 0
  const rightMin = minimums[index + 1] ?? 0
  const leftMax = maximums?.[index] ?? Number.POSITIVE_INFINITY
  const rightMax = maximums?.[index + 1] ?? Number.POSITIVE_INFINITY
  const min = Math.max(leftMin, pairTotal - rightMax)
  const max = Math.max(min, Math.min(leftMax, pairTotal - rightMin))
  return { min, max }
}

/**
 * 在约束范围内调整相邻区块的尺寸。
 * @param sizes 当前各区块尺寸
 * @param minimums 各区块下限尺寸
 * @param index 分隔条索引
 * @param wanted 左侧区块目标尺寸
 * @param maximums 各区块上限尺寸
 */
export function resizePair(
  sizes: readonly number[],
  minimums: readonly number[],
  index: number,
  wanted: number,
  maximums?: readonly number[],
): number[] {
  if (index < 0 || index >= sizes.length - 1 || !Number.isFinite(wanted))
    return [...sizes]
  const limits = pairLimits(sizes, minimums, index, maximums)
  const next = Math.min(limits.max, Math.max(limits.min, wanted))
  return sizes.map((size, at) =>
    at === index
      ? next
      : at === index + 1
        ? (sizes[index] ?? 0) + size - next
        : size,
  )
}

/**
 * 判断值是否为非数组对象。
 * @param value 待校验值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 从本地存储读取区块份额。
 * @param panes 区块配置列表
 * @param key 存储键名
 */
export function readShares(
  panes: readonly ResizablePane[],
  key: string | undefined,
): number[] {
  const defaults = initialShares(panes)
  if (!key) return defaults
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!isRecord(raw)) return defaults
    return panes.map((pane, index) =>
      positiveNumber(raw[pane.id], defaults[index] ?? 1),
    )
  } catch {
    return defaults
  }
}

/**
 * 将区块份额保存到本地存储。
 * @param panes 区块配置列表
 * @param shares 待保存的份额列表
 * @param key 存储键名
 */
export function writeShares(
  panes: readonly ResizablePane[],
  shares: readonly number[],
  key: string | undefined,
): void {
  if (!key) return
  try {
    localStorage.setItem(
      key,
      JSON.stringify(
        Object.fromEntries(
          panes.map((pane, index) => [
            pane.id,
            positiveNumber(shares[index], 1),
          ]),
        ),
      ),
    )
    // eslint-disable-next-line no-empty
  } catch {}
}
