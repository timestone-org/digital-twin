/** @fileoverview 可调整布局的尺寸分配、相邻区块约束与份额存档。 */
export type LayoutDirection = 'horizontal' | 'vertical'

export interface ResizablePane {
  id: string
  label?: string
  size?: number
  minSize?: number
  maxSize?: number
}

export const HANDLE_SIZE_PX = 12

export function initialShares(panes: readonly ResizablePane[]): number[] {
  return panes.map((pane) => positiveNumber(pane.size, 1))
}

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback
}

function resolveMaxSize(limit: unknown, minSize: number): number {
  const max = positiveNumber(limit, Number.POSITIVE_INFINITY)
  return Math.max(minSize, max)
}

/** 分配可用空间：遵守各区块下限与上限，空间不足时同比收缩下限，超限时把多余空间分给无上限区块。 */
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
  } catch {
    // ⚠ 偏好存储不可用时仍须允许当前页面调整尺寸。
  }
}
