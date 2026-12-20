/**
 * @fileoverview 报告编辑器的标题转义、扩展裁剪、基础排版词典与内嵌资源键解析。
 */
import type {
  UmoFontOption,
  UmoLineHeightOption,
  UmoPageSize,
} from '@umoteam/editor'
import type { ReportPage } from '@dt/contracts'
import { PLATFORM_BASE_URL } from '@/config/app'

/**
 * 对传给编辑器文档标题的模板名称进行 HTML 转义。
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

/** 编辑器禁用的扩展名称清单。 */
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

/** 预设纸张尺寸选项清单。 */
export const UMO_PAGE_SIZES: UmoPageSize[] = [
  { label: 'A4', width: 21, height: 29.7, default: true },
  { label: 'A3', width: 29.7, height: 42 },
  { label: 'Letter', width: 21.59, height: 27.94 },
  { label: 'Legal', width: 21.59, height: 35.56 },
]

/** 编辑器可选字体列表。 */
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

/** 编辑器可选行距列表。 */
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

/** 预设纸张规格名称。 */
export type PresetPageSize = 'A4' | 'A3' | 'Letter' | 'Legal'

// 预设纸张宽高映射（厘米）
const PRESET_DIMENSIONS: Record<PresetPageSize, [number, number]> = {
  A4: [21, 29.7],
  A3: [29.7, 42],
  Letter: [21.59, 27.94],
  Legal: [21.59, 35.56],
}

const SIZE_TOLERANCE_CM = 0.15 // 纸张尺寸匹配容差（厘米）

/**
 * 将纸张宽高映射为预设规格，未命中时返回自定义标记。
 * @param widthCm 纸张宽度（厘米）
 * @param heightCm 纸张高度（厘米）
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
 * 解析当前页面设置对应的实际渲染纸宽（厘米）。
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
 * 将页眉或页脚模板文本格式化为纸面预览文案字面量。
 * @param template 含占位变量的模板文案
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

const REPORT_ASSET_SUFFIX = '/report-assets/' // 报告内嵌资源路径后缀

/**
 * 从图片地址中提取报告内嵌资源键，非报告资源返回空。
 * @param src 图片地址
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
