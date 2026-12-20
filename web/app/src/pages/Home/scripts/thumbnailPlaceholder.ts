/** @fileoverview 大屏缩略图占位布局生成，按大屏标识确定性生成占位块几何数据。 */

const MIN_BLOCKS = 3 // 占位块最少数量
const BLOCK_SPREAD = 4 // 占位块数量随机浮动范围

/** 占位块的百分比几何信息。 */
export interface PlaceholderBlock {
  key: string
  leftPercent: number
  topPercent: number
  widthPercent: number
  heightPercent: number
}

/**
 * 计算文本的确定性无符号整数散列值。
 * @param text 待散列文本
 */
export function hashString(text: string): number {
  let hash = 2_166_136_261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16_777_619)
  }
  return hash >>> 0
}

/**
 * 创建基于种子的确定性伪随机数生成器，输出区间为 [0, 1)。
 * @param seed 随机种子
 */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

/**
 * 为指定大屏生成确定性的缩略图占位块列表。
 * @param dashboardId 大屏标识
 */
export function placeholderBlocks(dashboardId: string): PlaceholderBlock[] {
  const random = createRandom(hashString(dashboardId))
  const count = MIN_BLOCKS + Math.floor(random() * BLOCK_SPREAD)
  const blocks: PlaceholderBlock[] = []
  for (let index = 0; index < count; index += 1) {
    blocks.push({
      key: `${dashboardId}-${index}`,
      leftPercent: 6 + random() * 56,
      topPercent: 8 + random() * 60,
      widthPercent: 18 + random() * 20,
      heightPercent: 12 + random() * 20,
    })
  }
  return blocks
}
