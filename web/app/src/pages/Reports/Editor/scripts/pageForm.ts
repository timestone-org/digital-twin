/**
 * @fileoverview 页面设置弹窗里数字字段与纸张边距容量的校验；取值范围照服务端的 PageSettings
 * （platform-server apps/report/schemas/document.py），超出的值存模板时会被拒。
 */

/** 正文字号的取值范围，磅。 */
export const FONT_SIZE_RANGE = { min: 6, max: 72 } as const
/** 页边距的取值范围，厘米。 */
export const MARGIN_RANGE = { min: 0, max: 10 } as const
/** 自定义纸张宽度范围，厘米（与后端 `PageSettings.width_cm` 对齐）。 */
export const PAPER_WIDTH_RANGE = { min: 5, max: 60 } as const
/** 自定义纸张高度范围，厘米（与后端 `PageSettings.height_cm` 对齐）。 */
export const PAPER_HEIGHT_RANGE = { min: 5, max: 60 } as const
/** 水印字号范围，磅（与后端 `Watermark.font_size_pt` 对齐）。 */
export const WATERMARK_FONT_RANGE = { min: 8, max: 100 } as const
/** 水印旋转角范围，度。 */
export const WATERMARK_ROTATION_RANGE = { min: -90, max: 90 } as const

export const FONT_FAMILY_OPTIONS = [
  { value: '宋体', label: '宋体（正式汇报默认）' },
  { value: '微软雅黑', label: '微软雅黑（现代无衬线）' },
  { value: '黑体', label: '黑体' },
  { value: '仿宋', label: '仿宋（公文）' },
  { value: '楷体', label: '楷体' },
]

export const HEADER_FOOTER_TOKENS = [
  { label: '当前页码', token: '{{page}}' },
  { label: '总页数', token: '{{total_pages}}' },
  { label: '报告期', token: '{{period}}' },
] as const

const PRESET_CM: Record<string, [number, number]> = {
  A4: [21, 29.7],
  A3: [29.7, 42],
  Letter: [21.59, 27.94],
  Legal: [21.59, 35.56],
}

/**
 * 把一格文本读成范围内的数。
 * ⚠ 空串不算 0：清空字号再应用会把正文排成 0 磅。
 * @param text 输入框里的文本
 * @param range 允许的闭区间
 * @returns 合法时给数，否则给 null
 */
export function boundedNumber(
  text: string,
  range: { min: number; max: number },
): number | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return null
  return value >= range.min && value <= range.max ? value : null
}

/**
 * 一格的报错文案；合法给空串。
 * @param text 输入框里的文本
 * @param range 允许的闭区间
 */
export function boundedError(
  text: string,
  range: { min: number; max: number },
): string {
  return boundedNumber(text, range) === null
    ? `填 ${range.min}～${range.max} 之间的数`
    : ''
}

/**
 * 校验页边距相加是否仍给正文留出至少 4cm 宽与 4cm 高（与后端 `validate_template` 一致）。
 */
export function marginsFitPaperError(
  size: string,
  orientation: 'portrait' | 'landscape',
  widthCm: number,
  heightCm: number,
  margins: { top: number; bottom: number; left: number; right: number },
): string {
  const preset = PRESET_CM[size]
  const baseW = preset ? preset[0] : widthCm
  const baseH = preset ? preset[1] : heightCm
  const paperW =
    orientation === 'landscape'
      ? Math.max(baseW, baseH)
      : Math.min(baseW, baseH)
  const paperH =
    orientation === 'landscape'
      ? Math.min(baseW, baseH)
      : Math.max(baseW, baseH)
  if (margins.left + margins.right >= paperW - 4) {
    return `左右边距之和超过纸张可用宽度（纸宽 ${paperW.toFixed(1)} cm）`
  }
  if (margins.top + margins.bottom >= paperH - 4) {
    return `上下边距之和超过纸张可用高度（纸高 ${paperH.toFixed(1)} cm）`
  }
  return ''
}
