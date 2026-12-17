/**
 * @fileoverview Umo Editor 11.1.1 的离线安全词典、扩展裁剪与页面尺寸/页眉页脚同步辅助。
 */
import type {
  UmoFontOption,
  UmoLineHeightOption,
  UmoPageSize,
} from '@umoteam/editor'
import type { ReportPage } from '@dt/contracts'
import { PLATFORM_BASE_URL } from '@/config/app'

/**
 * 对传给 Umo Editor `document.title` 的模板名做 HTML 转义，防止内部 `<title>` 拼接引发 XSS。
 * @param title 模板名称
 */
export function escapeUmoDocumentTitle(title: string): string {
  return title
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** 裁剪掉依赖公网、与宿主主题冲突或 Word 无法还原的 Umo 扩展，保留所有正文排版、表格、图片、分页与目录能力。 */
export const UMO_DISABLED_EXTENSIONS: string[] = [
  'share',
  'export-pdf',
  'export-image',
  'export-text',
  'print',
  'preview',
  'diagrams',
  'web-page',
  'embed',
  'video',
  'audio',
  'file',
  'reset',
  'theme',
  'skin',
  'locale',
  'layout-web',
  'template',
  'mention',
  'echarts',
  'math',
  'mermaid',
  'qrcode',
  'barcode',
  'signature',
  'stamp',
  'text-box',
  'columns',
  'details',
  'footnote',
  'bookmark',
  'background',
]

/** 与后端 `PageSettings` 四档预设纸张逐毫米对齐的 Umo 纸张字典。 */
export const UMO_PAGE_SIZES: UmoPageSize[] = [
  { label: 'A4', width: 21, height: 29.7, default: true },
  { label: 'A3', width: 29.7, height: 42 },
  { label: 'Letter', width: 21.59, height: 27.94 },
  { label: 'Legal', width: 21.59, height: 35.56 },
]

/** 离线安全字体列表（去除默认 fonts.gstatic.com 远程字体请求）。 */
export const UMO_FONTS: UmoFontOption[] = [
  { label: { en_US: 'Default Font', zh_CN: '默认字体' }, value: null },
  { label: { en_US: 'Songti', zh_CN: '宋体' }, value: 'SimSun' },
  { label: { en_US: 'Heiti', zh_CN: '黑体' }, value: 'SimHei' },
  {
    label: { en_US: 'Microsoft YaHei', zh_CN: '微软雅黑' },
    value: 'Microsoft YaHei',
  },
  { label: { en_US: 'Fangsong', zh_CN: '仿宋' }, value: 'FangSong' },
  { label: { en_US: 'Kaiti', zh_CN: '楷体' }, value: 'KaiTi' },
  { label: { en_US: 'STSong', zh_CN: '华文宋体' }, value: 'STSong' },
  { label: { en_US: 'Arial', zh_CN: 'Arial' }, value: 'Arial' },
  {
    label: { en_US: 'Times New Roman', zh_CN: 'Times New Roman' },
    value: 'Times New Roman',
  },
  { label: { en_US: 'Consolas', zh_CN: 'Consolas' }, value: 'Consolas' },
]

/** 与后端 `typography.py` 默认 1.65 倍行距对齐的 Umo 行距词典。 */
export const UMO_LINE_HEIGHTS: UmoLineHeightOption[] = [
  { label: { en_US: 'Single', zh_CN: '单倍行距' }, value: 1 },
  { label: { en_US: '1.25×', zh_CN: '1.25 倍行距' }, value: 1.25 },
  { label: { en_US: '1.5×', zh_CN: '1.5 倍行距' }, value: 1.5 },
  {
    label: { en_US: '1.65× (Default)', zh_CN: '1.65 倍（默认）' },
    value: 1.65,
    default: true,
  },
  { label: { en_US: '1.75×', zh_CN: '1.75 倍行距' }, value: 1.75 },
  { label: { en_US: 'Double', zh_CN: '2 倍行距' }, value: 2 },
  { label: { en_US: '2.5×', zh_CN: '2.5 倍行距' }, value: 2.5 },
  { label: { en_US: 'Triple', zh_CN: '3 倍行距' }, value: 3 },
]

export type PresetPageSize = 'A4' | 'A3' | 'Letter' | 'Legal'

const PRESET_DIMENSIONS: Record<PresetPageSize, [number, number]> = {
  A4: [21, 29.7],
  A3: [29.7, 42],
  Letter: [21.59, 27.94],
  Legal: [21.59, 35.56],
}

const SIZE_TOLERANCE_CM = 0.15

/**
 * 把 Umo 回调的纸张宽高回映为标准预设规格，未命中时返回 `custom`。
 * @param widthCm 宽度（厘米）
 * @param heightCm 高度（厘米）
 */
export function matchPresetPageSize(
  widthCm: number,
  heightCm: number,
): PresetPageSize | 'custom' {
  const shortSide = Math.min(widthCm, heightCm)
  const longSide = Math.max(widthCm, heightCm)
  for (const [name, [w, h]] of Object.entries(PRESET_DIMENSIONS)) {
    if (
      Math.abs(shortSide - w) <= SIZE_TOLERANCE_CM &&
      Math.abs(longSide - h) <= SIZE_TOLERANCE_CM
    ) {
      return name as PresetPageSize
    }
  }
  return 'custom'
}

/**
 * 解析当前页面设置对应的实际渲染纸宽（厘米），用于窄视口自动缩放。
 * @param page 报告页面设置
 */
export function resolvePaperWidthCm(page: ReportPage): number {
  const preset =
    page.size && page.size !== 'custom' ? PRESET_DIMENSIONS[page.size] : null
  const baseW = preset ? preset[0] : (page.width_cm ?? 21)
  const baseH = preset ? preset[1] : (page.height_cm ?? 29.7)
  return page.orientation === 'landscape'
    ? Math.max(baseW, baseH)
    : Math.min(baseW, baseH)
}

/**
 * 将页眉/页脚模板文本渲染为编辑器纸面预览的 CSS `content` 字面量。
 * @param template 含 `{{page}}`/`{{total_pages}}`/`{{period}}` 的文案
 * @param period 当前试算报告期
 */
export function formatHeaderFooterCss(
  template: string | undefined,
  period?: string,
): string {
  const raw = (template ?? '').trim()
  if (!raw) return '""'
  const rendered = raw
    .replace(/\{\{\s*page\s*\}\}/g, '1')
    .replace(/\{\{\s*total_pages\s*\}\}/g, '1')
    .replace(/\{\{\s*period\s*\}\}/g, period?.trim() || '当前报告期')
  return JSON.stringify(rendered)
}

const REPORT_ASSET_SUFFIX = '/report-assets/'

/**
 * 从图片 URL 中提取报告内嵌图片的 `asset_key`；非报告内嵌资源返回 null。
 * @param src 图片 `src` 属性
 */
export function extractReportAssetKey(src: string): string | null {
  const trimmed = src.trim()
  if (!trimmed) return null
  const prefixes = [
    `${PLATFORM_BASE_URL}${REPORT_ASSET_SUFFIX}`,
    `/api/v1/platform${REPORT_ASSET_SUFFIX}`,
  ]
  for (const prefix of prefixes) {
    if (trimmed.startsWith(prefix)) {
      const rest = trimmed.slice(prefix.length).split(/[?#]/)[0] ?? ''
      if (rest && !rest.includes('/')) return decodeURIComponent(rest)
    }
  }
  return null
}
