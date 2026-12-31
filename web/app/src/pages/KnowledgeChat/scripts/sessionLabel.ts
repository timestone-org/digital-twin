/** @fileoverview 生成知识库对话在列表与标题栏中的显示名称。 */
import type { KnowledgeChatSession } from '@dt/contracts'

import { formatMinuteStamp } from '@/utils/datetime'

/**
 * 返回对话的标题，未命名时以创建时间兜底。
 * @param one 对话会话摘要
 */
export function sessionLabel(one: KnowledgeChatSession): string {
  if (one.title !== '') return one.title
  return `未命名 · ${formatMinuteStamp(one.created_at)}`
}
