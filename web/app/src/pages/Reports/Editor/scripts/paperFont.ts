/**
 * @fileoverview 编辑器纸面默认字体配置与中文字体回退栈转换。
 */

export const REPORT_DEFAULT_PAGE = { fontFamily: '宋体', fontSizePt: 12 } // 报告默认正文字体与字号

const GENERIC = new Set(['serif', 'sans-serif']) // CSS 通用字体族集合
// 中文字体回退候选映射
const FALLBACKS: Record<string, string[]> = {
  宋体: ['SimSun', 'Songti SC', 'STSong', 'serif'],
  黑体: ['SimHei', 'Heiti SC', 'PingFang SC', 'sans-serif'],
  仿宋: ['FangSong', 'STFangsong', 'serif'],
  楷体: ['KaiTi', 'Kaiti SC', 'STKaiti', 'serif'],
  微软雅黑: ['Microsoft YaHei', 'PingFang SC', 'sans-serif'],
}

/**
 * 将字体名称转换为 CSS 字体栈。
 * @param family 字体名称
 */
export function paperFontStack(family: string): string {
  const name = family.trim() || REPORT_DEFAULT_PAGE.fontFamily
  const rest = FALLBACKS[name] ?? ['sans-serif']
  return [name, ...rest]
    .map((item) => (GENERIC.has(item) ? item : `"${item}"`))
    .join(', ')
}
