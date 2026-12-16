/**
 * @fileoverview 助手图标的状态推导：把对话运行态、反问态与选模型态
 * 映射为 AiCoreIcon 的四种表情。
 */
import type { ChatEntry } from '@/features/ai/conversationLog'

export const AI_MOODS = ['idle', 'thinking', 'working', 'asking'] as const
export type AiMood = (typeof AI_MOODS)[number]

export interface AiMoodInput {
  isAsking: boolean
  isRunning: boolean
  isPickingModel?: boolean
  entries?: readonly ChatEntry[]
}

/**
 * 按当前交互优先级推导助手图标的表情状态。
 * @param input 对话与面板运行态快照
 */
export function resolveAiMood(input: AiMoodInput): AiMood {
  if (input.isAsking) return 'asking'
  if (input.isPickingModel === true) return 'thinking'
  if (!input.isRunning) return 'idle'
  const last = input.entries?.at(-1)
  if (last === undefined) return 'thinking'
  if (last.role === 'reasoning') return 'thinking'
  if (last.role === 'assistant' && last.isStreaming === true) return 'working'
  if (
    last.step !== undefined &&
    (last.step.state === 'running' || last.step.state === 'awaiting_client')
  ) {
    return 'working'
  }
  return 'thinking'
}
