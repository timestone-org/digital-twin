/** @fileoverview 提供中文名称到拼音的按需转写能力，用于生成建议编码。 */
import type { Romanize } from './browseTree'

/** 不可用时返回的空转写函数。 */
const NONE: Romanize = () => ''

/** 获取中文转拼音函数；无法加载时返回空转写函数。 */
export async function loadRomanize(): Promise<Romanize> {
  try {
    const { pinyin } = await import('pinyin-pro')
    return (text) =>
      pinyin(text, { toneType: 'none', type: 'array', v: true }).join('_')
  } catch {
    return NONE
  }
}
