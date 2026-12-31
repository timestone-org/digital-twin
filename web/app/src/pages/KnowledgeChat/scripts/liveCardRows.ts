/** @fileoverview 同一轮对话中实时点位卡片的并排归组。 */
import type { ChatEntry } from '@/features/ai/conversationLog'
import {
  livePointOfStep,
  type LivePoint,
} from '@/features/knowledgeChat/liveTools'

/** 实时点位卡片条目及其点位信息。 */
export interface LiveCard {
  id: string
  point: LivePoint
}

/**
 * 将同一轮对话中的实时点位卡片归并成行，并保留原有展示顺序。
 * @param entries 原始时间线条目列表
 */
export function liveCardRows(entries: readonly ChatEntry[]) {
  const rows = new Map<string, LiveCard[]>()
  const visible: ChatEntry[] = []
  let row: LiveCard[] | undefined
  for (const entry of entries) {
    if (entry.role === 'user') row = undefined
    const point = entry.step ? livePointOfStep(entry.step) : null
    if (!point) {
      visible.push(entry)
      continue
    }
    if (!row) {
      row = []
      rows.set(entry.id, row)
      visible.push(entry)
    }
    row.push({ id: entry.id, point })
  }
  return { entries: visible, rows }
}
