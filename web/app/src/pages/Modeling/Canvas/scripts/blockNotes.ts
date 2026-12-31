/** @fileoverview 挂在报告块上的备注读取与分级排序。 */
import { recordOf } from './reportBlocks'

export const NOTE_LEVELS = ['alert', 'hint'] as const // 备注严重级别

/** 备注严重级别。 */
export type NoteLevel = (typeof NOTE_LEVELS)[number]

/** 单条块级备注。 */
export interface BlockNote {
  readonly level: NoteLevel
  readonly text: string
}

/**
 * 将原始级别值归一化为备注级别。
 * @param value 原始级别值
 */
function levelOf(value: unknown): NoteLevel {
  return value === 'alert' ? 'alert' : 'hint'
}

/**
 * 从块载荷提取有效备注列表。
 * @param payload 块载荷数据
 */
export function notesOf(payload: Record<string, unknown>): BlockNote[] {
  const raw = payload['notes']
  const list = Array.isArray(raw) ? raw : []
  const made: BlockNote[] = []
  for (const one of list) {
    if (typeof one === 'string') {
      if (one !== '') made.push({ level: 'hint', text: one })
      continue
    }
    const item = recordOf(one)
    const text = item['text']
    if (typeof text === 'string' && text !== '') {
      made.push({ level: levelOf(item['level']), text })
    }
  }
  return made
}

/**
 * 将告警备注排在提示备注之前，并保持同级顺序。
 * @param notes 原始备注列表
 */
export function sortedNotes(notes: readonly BlockNote[]): BlockNote[] {
  return [
    ...notes.filter((one) => one.level === 'alert'),
    ...notes.filter((one) => one.level === 'hint'),
  ]
}
