/** @fileoverview 实时卡片订阅上限配置值的解析与校验。 */

/**
 * 解析并校验实时卡片订阅上限配置值，未配置时返回默认值。
 * @param raw 待解析的配置值
 */
export function parseLiveCardLimit(raw: unknown): number {
  if (raw === undefined) return 20
  if (
    typeof raw !== 'string' ||
    !/^[1-9]\d*$/.test(raw) ||
    !Number.isSafeInteger(Number(raw))
  ) {
    throw new Error('VITE_KNOWLEDGE_CHAT_MAX_ACTIVE_LIVE_CARDS 必须是正整数')
  }
  return Number(raw)
}
