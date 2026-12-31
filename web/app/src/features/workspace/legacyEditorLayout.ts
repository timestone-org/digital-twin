/** @fileoverview 将旧版编辑器宽度偏好迁移为新布局配置，并保留旧键以兼容旧版本。 */
/** 旧版编辑器布局迁移参数。 */
interface LegacyEditorLayout {
  previousKey: string
  nextKey: string
  paneIds: readonly [string, string, string]
}

/**
 * 判断值是否为普通键值对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读取有效的正数宽度，否则返回默认值。
 * @param value 原始宽度值
 * @param fallback 无效时的默认宽度
 */
function widthOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback
}

/**
 * 一次性迁移旧版宽度偏好，保留旧键且不覆盖新存档。
 * @param options 旧键、新键与目标区块标识
 */
export function migrateLegacyEditorLayout(options: LegacyEditorLayout): void {
  try {
    const targetKey = `${options.nextKey}.horizontal.${options.paneIds.join(',')}`
    if (localStorage.getItem(targetKey) !== null) return
    const previous = localStorage.getItem(options.previousKey)
    if (previous === null) return
    const raw: unknown = JSON.parse(previous)
    if (!isRecord(raw)) return
    const left = widthOr(raw['left'], 240)
    const right = widthOr(raw['right'], 320)
    const center = Math.max(320, window.innerWidth - left - right - 124)
    localStorage.setItem(
      targetKey,
      JSON.stringify(
        Object.fromEntries(
          options.paneIds.map((id, index) => [
            id,
            [left, center, right][index],
          ]),
        ),
      ),
    )
    // eslint-disable-next-line no-empty
  } catch {}
}
